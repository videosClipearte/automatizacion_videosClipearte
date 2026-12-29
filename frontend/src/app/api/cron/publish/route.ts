// src/app/api/cron/publish/route.ts
// Endpoint para ejecucion automatica en Vercel Cron o disparador externo.
// NOTA: El PublicationScheduler del frontend es el disparador principal.
// Este cron actúa como respaldo para cuando la app no está abierta en el navegador.
import { NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { sendPublicationAlert, sendConfirmationPoll, isWithinSilenceHours, stripDescriptionTags } from '@/lib/services/telegramService';
import { loadAppConfig } from '@/lib/services/appConfigService';
import {
  loadExternalApiConfig,
  loadExternalApiLogs,
  loadExternalClaims,
  shouldDeferTelegramToExternalBot,
} from '@/lib/external/externalApiState';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// UTC offset local: -4 (Venezuela / Bolivia / Chile / Caribe)
const TZ_OFFSET = -4;

/** Formatea una fecha ISO a 'yyyy-MM-dd HH:mm' en UTC-4 (sin dependencias de date-fns) */
function formatLocalDateTime(isoOrDate: string | Date): string {
  const d = new Date(isoOrDate);
  const shifted = new Date(d.getTime() + TZ_OFFSET * 3_600_000);
  const yyyy = shifted.getUTCFullYear();
  const MM = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${MM}-${dd} ${hh}:${mm}`;
}

export async function GET(request: Request) {
  // Verificar que la llamada viene de Vercel Cron o es interna autorizada
  const authHeader = request.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  try {
    const db = getSupabase();

    // 1. Obtener configuracion de Telegram desde Supabase (tabla configuracion_app)
    const cfg = await loadAppConfig();

    const botToken = cfg.telegram_bot_token || process.env.TELEGRAM_BOT_TOKEN;
    const targetChat = (cfg.telegram_group_id || cfg.telegram_admin_chat_id || process.env.TELEGRAM_GROUP_ID || '').trim();

    // 2. Buscar videos listos para publicar (solo los que siguen en PROGRAMADO)
    const nowIso = new Date().toISOString();
    const { data: dueVideos, error: vidErr } = await db
      .from('publicaciones')
      .select('*')
      .eq('estado', 'PROGRAMADO')
      .lte('programado_para', nowIso);

    if (vidErr) {
      return NextResponse.json({ success: false, error: vidErr.message }, { status: 500 });
    }

    if (!dueVideos || dueVideos.length === 0) {
      return NextResponse.json({ success: true, processed: 0, message: 'No hay videos pendientes por publicar.' });
    }

    // Ordenar cronológicamente para mantener el orden exacto de envío
    dueVideos.sort((a: any, b: any) => new Date(a.programado_para).getTime() - new Date(b.programado_para).getTime());

    // Cargar cuentas, campañas y estado de API Externa
    const nowObj = new Date();
    const [{ data: cuentas }, { data: campanas }, extCfg, extLogs, extClaims] = await Promise.all([
      db.from('cuentas').select('*'),
      db.from('campanas').select('*'),
      loadExternalApiConfig(),
      loadExternalApiLogs(),
      loadExternalClaims(),
    ]);

    const results = [];

    for (let i = 0; i < dueVideos.length; i++) {
      const video = dueVideos[i];

      const account = cuentas?.find((c: any) => c.id === video.cuenta_id);
      const isYoutube = account?.plataforma === 'youtube';
      const platformLower = String(account?.plataforma || 'tiktok').toLowerCase();
      const minutesOverdue =
        (nowObj.getTime() - new Date(video.programado_para).getTime()) / 60_000;

      if (
        shouldDeferTelegramToExternalBot({
          plataforma: platformLower,
          minutesOverdue,
          publicacionId: video.id,
          config: extCfg,
          logs: extLogs,
          claims: extClaims,
          now: nowObj,
        })
      ) {
        results.push({
          id: video.id,
          titulo: video.titulo,
          skipped: true,
          reason: `Reservado para Bot Externo (${Math.round(minutesOverdue)}/${extCfg.telegram_grace_minutes} min gracia)`,
        });
        continue;
      }

      const hasValidDrive = Boolean(video.drive_file_url && video.drive_file_url !== '#' && video.drive_file_url.trim().length > 5);

      // Si es plataforma manual (Instagram/TikTok) y no tiene enlace de Google Drive, registrar advertencia pero no bloquear el despacho
      if (!isYoutube && !hasValidDrive) {
        console.warn(`[Cron/Publish] Video "${video.titulo}" sin enlace de Google Drive confirmado. Despachando a Telegram con aviso.`);
      }

      // ── Actualización atómica: solo procesar si el video SIGUE en PROGRAMADO ──
      // Esto evita el doble envío si el PublicationScheduler del frontend ya lo tomó.
      const { data: updatedRows } = await db
        .from('publicaciones')
        .update({ estado: 'ENVIADO', enviado_en: new Date().toISOString() })
        .eq('id', video.id)
        .eq('estado', 'PROGRAMADO') // condición atómica
        .select('id');

      // Si no retornó filas significa que otro proceso ya lo cambió → saltar
      if (!updatedRows || updatedRows.length === 0) {
        results.push({ id: video.id, titulo: video.titulo, skipped: true, reason: 'Ya procesado por otro mecanismo' });
        continue;
      }
      const campaign = campanas?.find((c: any) => c.id === video.campana_id);
      const inSilence = isWithinSilenceHours(cfg);
      const horaLocal = formatLocalDateTime(video.programado_para);

      let sentTelegram = false;
      let confirmationMessageId: number | undefined;

      // ── Para plataformas manuales (Instagram, TikTok): Despachar a Telegram y enviar encuesta ──
      if (!isYoutube && botToken && targetChat) {
        const cleanDesc = stripDescriptionTags(video.descripcion_aprobada_ia, video.nombre_archivo || video.titulo);

        // Si la descripción en la BD contenía etiquetas o prefijo de archivo, limpiarla en Supabase
        if (cleanDesc !== (video.descripcion_aprobada_ia || '').trim()) {
          db.from('publicaciones')
            .update({ descripcion_aprobada_ia: cleanDesc })
            .eq('id', video.id)
            .then(() => {});
        }

        // Paso 1: Enviar ficha del video + descripción (2 mensajes)
        const sendRes = await sendPublicationAlert(botToken, targetChat, {
          videoTitle: video.titulo,
          accountUsername: account?.username || 'cuenta',
          platform: account?.plataforma || 'red',
          campaignName: campaign?.nombre,
          driveFileUrl: video.drive_file_url,
          descripcion: cleanDesc,
          programadoPara: horaLocal,
        });
        sentTelegram = sendRes.success;

        if (sentTelegram) {
          // Pausa para garantizar orden de llegada en Telegram
          await new Promise((r) => setTimeout(r, 600));

          // Paso 2: Enviar encuesta de confirmación Sí/No (inline keyboard)
          const pollRes = await sendConfirmationPoll(botToken, targetChat, {
            publicacionId: video.id,
            videoTitle: video.titulo,
            accountUsername: account?.username || 'cuenta',
            platform: account?.plataforma || 'red',
            programadoPara: horaLocal,
          });

          if (pollRes.success && pollRes.messageId) {
            confirmationMessageId = pollRes.messageId;

            // Guardar registro de confirmación pendiente en la BD
            await db.from('confirmaciones_telegram').insert({
              publicacion_id: video.id,
              chat_id: String(targetChat),
              message_id: confirmationMessageId,
              estado: 'PENDIENTE',
            });
          }
        } else {
          console.warn(`[Cron/Publish] Falló Telegram para "${video.titulo}": ${sendRes.message}. Revirtiendo a PROGRAMADO.`);
          // ❗ Revertir a PROGRAMADO en la BD para no dejarlo como falso ENVIADO ni que pase a ERROR_DE_RED
          await db
            .from('publicaciones')
            .update({ estado: 'PROGRAMADO', enviado_en: null })
            .eq('id', video.id);
        }
      } else if (!isYoutube) {
        console.warn(`[Cron/Publish] Bot token o Chat ID no configurados. Revirtiendo "${video.titulo}" a PROGRAMADO.`);
        await db
          .from('publicaciones')
          .update({ estado: 'PROGRAMADO', enviado_en: null })
          .eq('id', video.id);
      }

      let youtubeResult: any = null;

      // ── Si la cuenta es YouTube: subir el video directamente a YouTube ──
      if (isYoutube && video.drive_file_url) {
        try {
          const host = request instanceof Request
            ? new URL(request.url).origin
            : 'https://automatizacion-clipearte.vercel.app';

          let effectiveYtTitle = video.titulo_youtube;
          if (!effectiveYtTitle && video.descripcion_aprobada_ia) {
            const match = video.descripcion_aprobada_ia.match(/<!--YT_TITLE:(.*?)-->/);
            if (match) effectiveYtTitle = match[1];
          }

          const ytRes = await fetch(`${host}/api/youtube/publish`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              publicacion_id: video.id,
              canal_id: account?.username,
              video_url: video.drive_file_url,
              titulo: effectiveYtTitle || video.titulo,
              titulo_youtube: effectiveYtTitle,
              descripcion: video.descripcion_aprobada_ia ? video.descripcion_aprobada_ia.replace(/<!--.*?-->\s*/g, '').trim() : video.titulo,
              thumbnail_url: video.thumbnail_url,
              tags: video.hashtags ? String(video.hashtags).split(' ').filter(Boolean).map((t: string) => t.replace('#', '')) : [],
              privacidad: 'public',
              made_for_kids: false,
              client_id: cfg.youtube_client_id || cfg.drive_client_id || undefined,
              client_secret: cfg.youtube_client_secret || cfg.drive_client_secret || undefined,
            }),
          });

          youtubeResult = await ytRes.json();

          if (youtubeResult.success) {
            // Marcar como PUBLICADO con la URL de YouTube
            await db.from('publicaciones')
              .update({
                estado: 'PUBLICADO',
                publicado_en: new Date().toISOString(),
                post_url_publica: youtubeResult.video_url,
              })
              .eq('id', video.id);

            // Limpiar confirmaciones pendientes en Telegram
            await db.from('confirmaciones_telegram')
              .delete()
              .eq('publicacion_id', video.id);

            // Notificar éxito en Telegram respetando horario de silencio
            if (!inSilence && botToken && targetChat) {
              await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chat_id: targetChat,
                  text: `✅ *Video publicado en YouTube*\n\n📺 *${video.titulo}*\n🔗 ${youtubeResult.video_url}`,
                  parse_mode: 'Markdown',
                }),
              }).catch(() => {});
            }
          } else {
            console.warn(`[Cron/Publish] YouTube upload falló para ${video.id}:`, youtubeResult.error);

            // Actualizar estado del video a ERROR_DE_RED en Supabase
            await db.from('publicaciones')
              .update({ estado: 'ERROR_DE_RED' })
              .eq('id', video.id);

            // Respetar tiempos y tolerancia de alertas antes de avisar a Telegram
            const progDate = new Date(video.programado_para);
            const delayMinutes = Math.floor((Date.now() - progDate.getTime()) / 60000);
            const toleranciaMinutos = cfg.alerta_tolerancia_minutos ?? 60;

            if (delayMinutes >= toleranciaMinutos && !inSilence && botToken && targetChat) {
              const errorMsg = youtubeResult.error || 'Error desconocido';
              const needsReauth = youtubeResult.needs_reauth || youtubeResult.needs_auth;
              let alertText = `❌ *Falló la publicación en YouTube*\n\n📺 *${video.titulo}*\n👤 Canal: @${account?.username || 'canal'}\n\n🚨 *Error:* ${errorMsg}\n⏱️ *Retraso:* ${delayMinutes} min (superó tolerancia de ${toleranciaMinutos} min)`;
              if (needsReauth) {
                alertText += `\n\n⚠️ *Acción requerida:* Ve a Configuración → Cuentas → Conectar YouTube y vuelve a generar los tokens con el scope \`youtube.upload\`.`;
              }
              await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chat_id: targetChat,
                  text: alertText,
                  parse_mode: 'Markdown',
                }),
              }).catch(() => {});
            } else if (delayMinutes < toleranciaMinutos) {
              console.log(`[Cron/Publish] Subida a YouTube falló pero dentro del margen de tolerancia (${delayMinutes}/${toleranciaMinutos} min). Alerta pospuesta.`);
            } else if (inSilence) {
              console.log(`[Cron/Publish] Subida a YouTube falló pero horario de silencio activo. Alerta silenciada.`);
            }
          }
        } catch (ytErr: any) {
          console.error(`[Cron/Publish] Error al publicar en YouTube:`, ytErr.message);
          youtubeResult = { success: false, error: ytErr.message };

          // Respetar tiempos y tolerancia de alertas
          const progDate = new Date(video.programado_para);
          const delayMinutes = Math.floor((Date.now() - progDate.getTime()) / 60000);
          const toleranciaMinutos = cfg.alerta_tolerancia_minutos ?? 60;

          if (delayMinutes >= toleranciaMinutos && !inSilence && botToken && targetChat) {
            await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: targetChat,
                text: `❌ *Error inesperado al publicar en YouTube*\n\n📺 *${video.titulo}*\n👤 Canal: @${account?.username || 'canal'}\n\n🚨 *Error:* ${ytErr.message}\n⏱️ *Retraso:* ${delayMinutes} min`,
                parse_mode: 'Markdown',
              }),
            }).catch(() => {});
          }
        }
      }

      results.push({
        id: video.id,
        titulo: video.titulo,
        enviadoTelegram: sentTelegram,
        confirmationMessageId,
        youtube: youtubeResult,
        skipped: false,
      });

      // Pausa entre videos para evitar colisiones y asegurar el orden en Telegram
      if (i < dueVideos.length - 1) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    return NextResponse.json({
      success: true,
      processed: results.filter((r: any) => !r.skipped).length,
      skipped: results.filter((r: any) => r.skipped).length,
      videos: results,
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || 'Error en cron' }, { status: 500 });
  }
}
