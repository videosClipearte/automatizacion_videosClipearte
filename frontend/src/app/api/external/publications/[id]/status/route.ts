// src/app/api/external/publications/[id]/status/route.ts
// Callback idempotente del programa externo para confirmar PUBLICADO, ENVIADO o ERROR_DE_RED,
// liberando el bloqueo (claim), validando post_url_publica y registrando el origen del archivo.

import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { loadAppConfig } from '@/lib/services/appConfigService';
import { sendTelegramMessage } from '@/lib/services/telegramService';
import { createNotification } from '@/lib/services/notificationService';
import { confirmPublicationAndProcessMetrics } from '@/lib/services/publicationConfirmationService';
import { validateExternalApiRequest } from '@/lib/external/externalApiAuth';
import {
  appendExternalApiLog,
  loadExternalApiConfig,
  loadExternalClaims,
  releaseExternalClaimOnError,
  resetExternalClaimAndAttempts,
} from '@/lib/external/externalApiState';
import {
  evaluateExternalStatusTransition,
  type ExternalStatusRequestBody,
} from '@/lib/external/externalStatusValidator';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const extCfg = await loadExternalApiConfig();
    const auth = validateExternalApiRequest(request, extCfg.api_key, extCfg.enabled);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!id) {
      return NextResponse.json({ ok: false, error: 'ID de publicación requerido.' }, { status: 400 });
    }

    const body = (await request.json().catch(() => ({}))) as ExternalStatusRequestBody;
    const db = getSupabase();

    const [pubRes, claims] = await Promise.all([
      db.from('publicaciones').select('*').eq('id', id).maybeSingle(),
      loadExternalClaims(),
    ]);

    if (pubRes.error) {
      return NextResponse.json({ ok: false, error: pubRes.error.message }, { status: 500 });
    }
    if (!pubRes.data) {
      return NextResponse.json({ ok: false, error: 'Publicación no encontrada.' }, { status: 404 });
    }

    const pubRow = pubRes.data;
    const { data: accRow } = pubRow.cuenta_id
      ? await db.from('cuentas').select('*').eq('id', pubRow.cuenta_id).maybeSingle()
      : { data: null };

    const plataforma = String(accRow?.plataforma || 'tiktok').toLowerCase();
    const accountUsername = String(accRow?.username || 'cuenta').replace(/^@/, '');

    const decision = evaluateExternalStatusTransition({
      currentEstado: pubRow.estado,
      currentPublicadoEn: pubRow.publicado_en,
      plataforma,
      activeClaim: claims[id] ?? null,
      body,
    });

    if (decision.action === 'reject') {
      return NextResponse.json(
        { ok: false, error: decision.error },
        { status: decision.httpStatus }
      );
    }

    // Idempotencia: si ya está en PUBLICADO, liberar claim residual y responder 200 OK sin pisar publicado_en ni duplicar logs
    if (decision.action === 'idempotent_already_published') {
      await resetExternalClaimAndAttempts(id);
      return NextResponse.json({
        ok: true,
        idempotent: true,
        ...(decision.ignoredDowngrade ? { ignored_downgrade: true } : {}),
        publication_id: id,
        estado: 'PUBLICADO',
        publicado_en: pubRow.publicado_en,
        post_url_publica: pubRow.post_url_publica,
      });
    }

    const nowIso = new Date().toISOString();

    if (decision.action === 'apply_publicado') {
      // Pre-fijar publicado_en y post_url_publica antes de procesar métricas para respetar el timestamp exacto
      await db
        .from('publicaciones')
        .update({
          estado: 'PUBLICADO',
          publicado_en: decision.publicadoEnIso,
          post_url_publica: decision.normalizedPostUrl,
          confirmado_manualmente: true,
          updated_at: nowIso,
        })
        .eq('id', id);

      // Ejecutar flujo centralizado para sincronizar metricas_extraidas_scraper, reels_rastreados y confirmaciones_telegram
      const confirmRes = await confirmPublicationAndProcessMetrics({
        publicacionId: id,
        postUrl: decision.normalizedPostUrl,
        cuentaId: pubRow.cuenta_id,
        fuente: 'manual',
      });

      // Garantizar limpieza de encuestas pendientes de Telegram para que initializeStore nunca degrade a ENVIADO
      try {
        await db
          .from('confirmaciones_telegram')
          .update({
            estado: 'CONFIRMADO',
            post_url: decision.normalizedPostUrl,
            respondido_en: nowIso,
            updated_at: nowIso,
          })
          .eq('publicacion_id', id)
          .in('estado', ['PENDIENTE', 'ESPERANDO_LINK']);
      } catch {}

      await resetExternalClaimAndAttempts(id);

      await appendExternalApiLog({
        action: 'status_publicado',
        status: 'ok',
        publicacion_id: id,
        worker_id: decision.workerId,
        file_source: decision.fileSource,
        detail: `${decision.normalizedPostUrl}${decision.fileSource ? ` (${decision.fileSource})` : ''}`,
      });

      return NextResponse.json({
        ok: true,
        idempotent: false,
        publication_id: id,
        estado: 'PUBLICADO',
        publicado_en: decision.publicadoEnIso,
        post_url_publica: decision.normalizedPostUrl,
        file_source: decision.fileSource ?? null,
        vistas_obtenidas: confirmRes.metrics?.vistas ?? pubRow.vistas_obtenidas ?? 0,
      });
    }

    if (decision.action === 'apply_enviado') {
      const enviadoEnIso = pubRow.enviado_en || nowIso;
      await db
        .from('publicaciones')
        .update({
          estado: 'ENVIADO',
          enviado_en: enviadoEnIso,
          updated_at: nowIso,
        })
        .eq('id', id);

      await resetExternalClaimAndAttempts(id);

      await appendExternalApiLog({
        action: 'status_enviado',
        status: 'ok',
        publicacion_id: id,
        worker_id: decision.workerId,
        file_source: decision.fileSource,
        detail: `Marcada como ENVIADO${decision.fileSource ? ` (${decision.fileSource})` : ''}`,
      });

      return NextResponse.json({
        ok: true,
        idempotent: false,
        publication_id: id,
        estado: 'ENVIADO',
        enviado_en: enviadoEnIso,
      });
    }

    // decision.action === 'apply_error'
    const releaseInfo = await releaseExternalClaimOnError({
      publicacionId: id,
      errorMessage: decision.errorMessage,
      maxRetries: extCfg.max_retries,
    });

    const shouldKeepScheduledForRetry = decision.retryable && !releaseInfo.exhausted;
    const finalEstado = shouldKeepScheduledForRetry ? 'PROGRAMADO' : 'ERROR_DE_RED';

    await db
      .from('publicaciones')
      .update({
        estado: finalEstado,
        ultimo_aviso_en: nowIso,
        updated_at: nowIso,
      })
      .eq('id', id);

    await appendExternalApiLog({
      action: releaseInfo.exhausted ? 'retries_exhausted' : 'status_error',
      status: 'error',
      publicacion_id: id,
      worker_id: decision.workerId,
      file_source: decision.fileSource,
      detail: `${decision.errorMessage} (intento ${releaseInfo.attempt_count}/${releaseInfo.max_retries})`,
    });

    if (finalEstado === 'ERROR_DE_RED') {
      try {
        await createNotification({
          tipo: 'error',
          titulo: 'Error en publicación automática externa',
          mensaje: `"${pubRow.titulo}" (@${accountUsername} · ${plataforma.toUpperCase()}): ${decision.errorMessage}`,
          video_id: id,
          cuenta_id: pubRow.cuenta_id,
          origen: 'sistema',
        });

        const cfg = await loadAppConfig();
        const botToken = (cfg.telegram_bot_token || process.env.TELEGRAM_BOT_TOKEN || '').trim();
        const targetChat = (
          cfg.telegram_group_id ||
          cfg.telegram_admin_chat_id ||
          process.env.TELEGRAM_GROUP_ID ||
          ''
        ).trim();
        if (botToken && targetChat) {
          await sendTelegramMessage(
            botToken,
            targetChat,
            `🚨 <b>Fallo en API Externa de Publicación</b>\n📺 <b>${pubRow.titulo}</b> · @${accountUsername} (${plataforma.toUpperCase()})\n❌ <b>Motivo:</b> ${decision.errorMessage}\n🔁 <b>Intentos:</b> ${releaseInfo.attempt_count}/${releaseInfo.max_retries}`,
            'HTML'
          );
        }
      } catch {}
    }

    return NextResponse.json({
      ok: true,
      idempotent: false,
      publication_id: id,
      estado: finalEstado,
      retries_exhausted: releaseInfo.exhausted,
      attempt_count: releaseInfo.attempt_count,
      max_retries: releaseInfo.max_retries,
      error_mensaje: decision.errorMessage,
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno en /api/external/publications/[id]/status' },
      { status: 500 }
    );
  }
}
