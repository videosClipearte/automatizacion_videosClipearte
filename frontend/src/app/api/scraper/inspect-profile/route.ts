// src/app/api/scraper/inspect-profile/route.ts
// Inspección limpia de perfil y reels:
// - TikTok: delega 100% a Monid Free Social API ($0.00, máx. 5 reels por cuenta) — eliminado todo el scraping HTML legacy roto.
// - Instagram / otras redes: mantiene lectura ligera de metadatos OpenGraph y URL puntual.

import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { MonidClient } from '@/lib/monid/monidClient';
import { buildMonidRuntimeConfig } from '@/lib/monid/monidOrchestrator';
import { SupabaseMonidStorage } from '@/lib/monid/monidQuotaStore';
import { MAX_MONITOR_REELS, MONID_VIDEOS_PER_CALL } from '@/lib/monid/monidTypes';
import { applyMonotonicViewsUpdate } from '@/lib/monid/anomalyEngine';

export const dynamic = 'force-dynamic';

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
  'Cache-Control': 'no-cache',
};

interface ReelItem {
  id: string;
  url: string;
  desc: string;
  views: number;
  likes: number;
  comments: number;
  shares?: number;
  timestamp?: number;
  coverUrl?: string;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { username, platform = 'tiktok', postUrl, videoId } = body;

    const cleanUser = String(username || '').replace(/^@/, '').trim();
    const normPlatform = String(platform || 'tiktok').toLowerCase();

    if (!cleanUser && !postUrl) {
      return NextResponse.json(
        { error: 'Usuario o URL de publicación requerida' },
        { status: 400 }
      );
    }

    // ── Ruta 1: TikTok a través de Monid Free Social API (máx. 5 reels) ──────
    if (normPlatform === 'tiktok' || (postUrl && String(postUrl).includes('tiktok.com'))) {
      const storage = new SupabaseMonidStorage();
      const { monidConfig } = await buildMonidRuntimeConfig();
      const effectiveDryRun = monidConfig.dryRun || !monidConfig.apiKey;
      const client = new MonidClient({
        storage,
        config: { ...monidConfig, dryRun: effectiveDryRun },
      });

      const result: any = {
        success: true,
        platform: 'tiktok',
        username: cleanUser,
        profileUrl: `https://www.tiktok.com/@${cleanUser}`,
        videoCount: 0,
        heartCount: 0,
        followerCount: 0,
        recentReels: [] as ReelItem[],
        htmlOk: true,
        httpStatus: 200,
        fromDryRun: effectiveDryRun,
        message: '',
      };

      if (cleanUser) {
        const [profile, videos] = await Promise.all([
          client.fetchTikTokProfile(cleanUser, 'MANUAL_RESCAN'),
          client.fetchTikTokAccountVideos(cleanUser, 'MANUAL_RESCAN', MONID_VIDEOS_PER_CALL),
        ]);

        result.nickname = profile.nickname;
        result.bio = profile.bio;
        result.avatarUrl = profile.avatarUrl;
        result.videoCount = profile.videoCount;
        result.heartCount = profile.heartCount;
        result.followerCount = profile.followerCount;
        result.recentReels = videos.slice(0, MAX_MONITOR_REELS).map((v) => ({
          id: v.tiktokVideoId,
          url: v.postUrl,
          desc: v.caption,
          views: v.views,
          likes: v.likes,
          comments: v.comments,
          shares: v.shares,
          timestamp: v.publishedAt ? Math.floor(new Date(v.publishedAt).getTime() / 1000) : undefined,
          coverUrl: v.coverUrl,
        }));
      }

      if (postUrl && String(postUrl).startsWith('http')) {
        const single = await client.fetchSingleTikTokVideo(String(postUrl), cleanUser || 'tiktok');
        result.extractedReel = {
          url: single.postUrl || postUrl,
          id: single.tiktokVideoId,
          desc: single.caption || 'Reel verificado vía Monid',
          views: single.views,
          likes: single.likes,
          comments: single.comments,
        };

        if (videoId && !effectiveDryRun) {
          const db = getSupabase();
          const { data: curr } = await db
            .from('publicaciones')
            .select('vistas_obtenidas')
            .eq('id', videoId)
            .maybeSingle();
          const safeViews = applyMonotonicViewsUpdate(
            Number(curr?.vistas_obtenidas) || 0,
            single.views
          );
          await db
            .from('publicaciones')
            .update({
              post_url_publica: single.postUrl || postUrl,
              vistas_obtenidas: safeViews,
            })
            .eq('id', videoId);
        }
      }

      result.message = effectiveDryRun
        ? `Simulación Dry Run de @${cleanUser}: ${MONID_VIDEOS_PER_CALL} reels leídos en 1 llamada ($0.00, mostrando ${result.recentReels.length}).`
        : `Monid Free API (@${cleanUser}): hasta ${MONID_VIDEOS_PER_CALL} reels leídos en 1 llamada ($0.00, mostrando ${result.recentReels.length}).`;

      return NextResponse.json(result);
    }

    // ── Ruta 2: Instagram / YouTube / Facebook (metadatos OpenGraph ligeros) ──
    const profileUrl =
      normPlatform === 'youtube'
        ? `https://www.youtube.com/@${cleanUser}`
        : normPlatform === 'facebook'
        ? `https://www.facebook.com/${cleanUser}`
        : `https://www.instagram.com/${cleanUser}/`;

    const result: any = {
      success: true,
      platform: normPlatform,
      username: cleanUser,
      profileUrl,
      videoCount: 0,
      heartCount: 0,
      followerCount: 0,
      recentReels: [],
      htmlOk: false,
      httpStatus: null,
      message: '',
    };

    if (cleanUser) {
      try {
        const res = await fetch(profileUrl, {
          headers: BROWSER_HEADERS,
          signal: AbortSignal.timeout(12000),
        });
        result.httpStatus = res.status;
        result.htmlOk = res.ok;
        if (res.ok) {
          const html = await res.text();
          const title = html.match(/<title>(.*?)<\/title>/i);
          if (title) result.nickname = title[1].replace(/• Instagram.*/i, '').trim();
          const metaDesc = html.match(/<meta property="og:description" content="([^"]+)"/i);
          if (metaDesc) result.bio = metaDesc[1];
        }
      } catch {}
    }

    result.message = result.htmlOk
      ? `Perfil @${cleanUser} verificado en ${normPlatform.toUpperCase()}.`
      : `Respuesta HTTP ${result.httpStatus ?? 'N/A'} en ${normPlatform.toUpperCase()}.`;

    return NextResponse.json(result);
  } catch (err: any) {
    const status =
      err?.code === 'RATE_LIMITED'
        ? 429
        : err?.httpStatus && err.httpStatus >= 400 && err.httpStatus < 600
        ? err.httpStatus
        : 500;
    return NextResponse.json(
      { success: false, code: err?.code || 'MONID_ERROR', error: err?.message || 'Error inspeccionando perfil' },
      { status }
    );
  }
}
