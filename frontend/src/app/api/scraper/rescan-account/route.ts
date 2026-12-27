// src/app/api/scraper/rescan-account/route.ts
// Re-escaneo de cuenta en Analítica:
// - Para TikTok: ejecuta el ciclo completo Monid (Etapas 1 → 2 → 3: perfil + máx. 5 reels + anomalías + auditoría IA)
//   y sincroniza vistas con Math.max en publicaciones y reels_rastreados.
// - Para YouTube / otras redes: mantiene sincronización por lote (YouTube Batch API / OpenGraph) acotada a máx. 5 reels.

import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import {
  scrapePostUrl,
  syncPublishedVideosViews,
} from '@/lib/services/publicationConfirmationService';
import { runAccountGrowthCycle } from '@/lib/monid/monidOrchestrator';
import { MAX_MONITOR_REELS } from '@/lib/monid/monidTypes';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
  'Cache-Control': 'no-cache',
};

function parseViewsFromText(text: string): number {
  if (!text) return 0;
  const clean = text.trim().toLowerCase().replace(/,/g, '');
  const mult = clean.endsWith('m') ? 1_000_000 : clean.endsWith('k') ? 1_000 : 1;
  const num = parseFloat(clean.replace(/[km]/g, ''));
  return isNaN(num) ? 0 : Math.round(num * mult);
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { cuenta_id, dry_run } = body;

    if (!cuenta_id) {
      return NextResponse.json(
        { success: false, error: 'cuenta_id es requerido' },
        { status: 400 }
      );
    }

    const db = getSupabase();
    const now = new Date().toISOString();

    const { data: cuenta, error: accErr } = await db
      .from('cuentas')
      .select('*')
      .eq('id', cuenta_id)
      .single();

    if (accErr || !cuenta) {
      return NextResponse.json(
        { success: false, error: 'Cuenta no encontrada' },
        { status: 404 }
      );
    }

    const cleanUser = String(cuenta.username || '').replace(/^@/, '').trim();
    const platform = String(cuenta.plataforma || 'tiktok').toLowerCase();

    // ── Flujo TikTok unificado con Monid + Auditoría IA (máx. 5 reels en UI, 20 en 1 llamada) ──
    if (platform === 'tiktok') {
      try {
        const cycle = await runAccountGrowthCycle({
          cuentaId: cuenta_id,
          handle: cleanUser,
          runAudit: true,
          dryRunOverride: typeof dry_run === 'boolean' ? dry_run : undefined,
        });

        const totalVistas = cycle.recent5Reels.reduce((s, v) => s + (v.views || 0), 0);
        const { data: updatedTracked } = await db
          .from('reels_rastreados')
          .select('*')
          .eq('cuenta_id', cuenta_id)
          .order('fecha_publicacion', { ascending: false })
          .limit(MAX_MONITOR_REELS);

        return NextResponse.json({
          success: true,
          profileData: {
            nickname: cycle.profile.nickname,
            bio: cycle.profile.bio,
            avatarUrl: cycle.profile.avatarUrl,
            profileUrl: `https://www.tiktok.com/@${cleanUser}`,
            videoCount: cycle.profile.videoCount,
            heartCount: cycle.profile.heartCount,
            followerCount: cycle.profile.followerCount,
            htmlOk: true,
            httpStatus: 200,
            message: cycle.fromDryRun
              ? `Dry Run activo ($0.00): reels simulados y análisis generado.`
              : `Monid Free API ($0.00): reels sincronizados y cuenta auditada.`,
          },
          monidCycle: cycle,
          reelsActualizados: cycle.recent5Reels.length,
          totalVistas,
          trackedReels: (updatedTracked || []).slice(0, MAX_MONITOR_REELS),
          message: cycle.fromDryRun
            ? `🧪 Simulación Dry Run completada para @${cleanUser} (${cycle.recent5Reels.length} reels mostrados · $0.00).`
            : `✅ @${cleanUser}: reels sincronizados vía Monid ($0.00) y análisis IA actualizado.`,
        });
      } catch (monidErr: any) {
        const status =
          monidErr?.code === 'RATE_LIMITED'
            ? 429
            : monidErr?.httpStatus && monidErr.httpStatus >= 400 && monidErr.httpStatus < 600
            ? monidErr.httpStatus
            : 502;
        return NextResponse.json(
          {
            success: false,
            code: monidErr?.code || 'MONID_ERROR',
            error: monidErr?.message || 'Error consultando Monid API para TikTok',
          },
          { status }
        );
      }
    }

    // ── Flujo YouTube / Instagram / Facebook (acotado a máx. 5 reels) ─────────
    const profileUrl =
      platform === 'youtube'
        ? `https://www.youtube.com/@${cleanUser}`
        : platform === 'facebook'
        ? `https://www.facebook.com/${cleanUser}`
        : `https://www.instagram.com/${cleanUser}/`;

    const profileData = {
      nickname: cleanUser,
      bio: '',
      avatarUrl: '',
      profileUrl,
      videoCount: 0,
      heartCount: 0,
      followerCount: 0,
      htmlOk: false,
      httpStatus: 0 as number | null,
      message: '',
    };

    try {
      const pRes = await fetch(profileUrl, {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(12000),
      });
      profileData.httpStatus = pRes.status;
      profileData.htmlOk = pRes.ok;

      if (pRes.ok) {
        const pHtml = await pRes.text();
        const ogTitle = pHtml.match(/<meta property="og:title" content="([^"]+)"/i);
        const ogDesc = pHtml.match(/<meta property="og:description" content="([^"]+)"/i);
        const ogImg = pHtml.match(/<meta property="og:image" content="([^"]+)"/i);
        if (ogTitle) profileData.nickname = ogTitle[1].replace(/• Instagram.*/i, '').trim();
        if (ogDesc) {
          profileData.bio = ogDesc[1].trim();
          const folMatch = ogDesc[1].match(/([\d,.]+[kKmM]?)\s*(?:followers|seguidores)/i);
          if (folMatch) profileData.followerCount = parseViewsFromText(folMatch[1]);
        }
        if (ogImg) profileData.avatarUrl = ogImg[1];
      }
    } catch {}

    const syncRes = await syncPublishedVideosViews({
      forceAll: true,
      cuentaId: cuenta_id,
      maxSocialBatch: MAX_MONITOR_REELS,
    });

    let reelsActualizados = syncRes.updated;
    let totalVistas = syncRes.details.reduce((sum, d) => sum + (d.newViews || 0), 0);

    const { data: standaloneReels } = await db
      .from('reels_rastreados')
      .select('*')
      .eq('cuenta_id', cuenta_id)
      .is('publicacion_id', null)
      .limit(MAX_MONITOR_REELS);

    if (standaloneReels && standaloneReels.length > 0) {
      for (const tr of standaloneReels) {
        if (!tr.url || !tr.url.startsWith('http') || tr.url.includes('#pub_')) continue;
        const scrapeRes = await scrapePostUrl(tr.url, { bypassCache: true });
        const newViews = Math.max(Number(tr.vistas) || 0, scrapeRes.metrics.vistas || 0);
        await db
          .from('reels_rastreados')
          .update({
            vistas: newViews,
            likes: Math.max(Number(tr.likes) || 0, scrapeRes.metrics.likes || 0),
            comentarios: Math.max(
              Number(tr.comentarios) || 0,
              scrapeRes.metrics.comentarios || 0
            ),
            titulo: scrapeRes.metrics.titulo || tr.titulo || '',
            descripcion: scrapeRes.metrics.descripcion || tr.descripcion || '',
            fecha_actualizacion: now,
          })
          .eq('id', tr.id);
        reelsActualizados++;
        totalVistas += newViews;
      }
    }

    const { data: updatedTracked } = await db
      .from('reels_rastreados')
      .select('*')
      .eq('cuenta_id', cuenta_id)
      .order('fecha_registro', { ascending: false })
      .limit(MAX_MONITOR_REELS);

    if (profileData.videoCount === 0 && updatedTracked) {
      profileData.videoCount = updatedTracked.length;
    }

    return NextResponse.json({
      success: true,
      profileData,
      reelsActualizados,
      totalVistas,
      trackedReels: updatedTracked || [],
      message: `✅ Perfil y ${reelsActualizados} publicación(es) actualizadas (${totalVistas.toLocaleString()} vistas).`,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Error al re-escanear' },
      { status: 500 }
    );
  }
}
