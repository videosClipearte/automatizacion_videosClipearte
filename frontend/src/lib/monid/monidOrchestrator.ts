// src/lib/monid/monidOrchestrator.ts
import { getSupabase } from '@/lib/supabase';
import { loadAppConfig } from '@/lib/services/appConfigService';
import { extractTikTokVideoId } from '@/lib/services/publicationConfirmationService';
import { runGrowthAiAudit, type PreviousBatchReference, type VideoDeepEvidence } from './aiGrowthAuditor';
import {
  applyMonotonicViewsUpdate,
  evaluateAccountAnomalies,
  type QueuedPublicationCandidate,
} from './anomalyEngine';
import { MonidClient } from './monidClient';
import { getUtcDayAndHour } from './monidPolicies';
import {
  SupabaseMonidStorage,
  type AccountProfileSummary,
  type IMonidStorageAdapter,
} from './monidQuotaStore';
import {
  ANALYSIS_COHORT_SIZE,
  MAX_MONITOR_REELS,
  MONID_VIDEOS_PER_CALL,
  type MonidQuotaSnapshot,
  type MonidRuntimeConfig,
  type NicheBenchmarkReport,
  type NormalizedTikTokVideo,
  type StoredAuditReport,
  type VideoAnomalyRecord,
  type VideoSnapshotRecord,
} from './monidTypes';

const SYNC_COOLDOWN_MS = 4 * 3_600_000; // 4 horas entre syncs automáticos por cuenta (~30 llamadas/día para 5 cuentas)
const COMMENTS_CACHE_TTL_MS = 7 * 86_400_000; // 7 días

export async function buildMonidRuntimeConfig(overrides?: Partial<MonidRuntimeConfig>): Promise<{
  monidConfig: MonidRuntimeConfig;
  geminiApiKey: string;
  geminiModel: string;
}> {
  const cfg = await loadAppConfig();
  return {
    monidConfig: {
      apiKey: overrides?.apiKey ?? cfg.monid_api_key ?? '',
      dryRun: overrides?.dryRun ?? cfg.monid_dry_run ?? false,
      maxPaidSpendUsd: overrides?.maxPaidSpendUsd ?? cfg.monid_max_paid_spend_usd ?? 0.15,
      maxWalletCapUsd: overrides?.maxWalletCapUsd ?? cfg.monid_max_wallet_cap_usd ?? 0.85,
      paidFallbackOnRateLimit:
        overrides?.paidFallbackOnRateLimit ?? cfg.monid_paid_fallback_on_rate_limit ?? false,
      anomalyWindowN: overrides?.anomalyWindowN ?? cfg.monid_anomaly_window_n ?? 10,
      anomalyThresholdPct:
        overrides?.anomalyThresholdPct ?? (cfg.monid_anomaly_threshold_pct ?? 40) / 100,
      videosPerCall: overrides?.videosPerCall ?? MONID_VIDEOS_PER_CALL,
      maxMonitorReels: MAX_MONITOR_REELS,
    },
    geminiApiKey: cfg.gemini_api_key || process.env.GEMINI_API_KEY || '',
    geminiModel: cfg.gemini_model || 'gemini-flash-lite-latest',
  };
}

function resolveCampaignRpm(camp: any, platform: string): number {
  if (!camp) return 0;
  const perNet = camp.reglas_por_red?.rpm_por_red?.[platform];
  if (typeof perNet === 'number' && perNet >= 0) return perNet;
  return Number(camp.tasa_pago_por_mil_vistas) || 0;
}

/**
 * Sincroniza los 5 reels obtenidos de Monid hacia `publicaciones`, `reels_rastreados` y
 * `metricas_extraidas_scraper` respetando siempre `Math.max` (nunca degradar vistas a 0).
 */
async function syncMonidVideosToCoreTables(params: {
  cuentaId: string;
  platform: string;
  videos: NormalizedTikTokVideo[];
  fromDryRun: boolean;
}): Promise<{ matchedPubByTikTokId: Map<string, string>; updatedPublications: number }> {
  const matchedPubByTikTokId = new Map<string, string>();
  if (params.fromDryRun || params.videos.length === 0) {
    return { matchedPubByTikTokId, updatedPublications: 0 };
  }

  const db = getSupabase();
  const nowIso = new Date().toISOString();

  const [{ data: pubs }, { data: campanas }, { data: tracked }, { data: prevMetrics }] =
    await Promise.all([
      db.from('publicaciones').select('*').eq('cuenta_id', params.cuentaId),
      db.from('campanas').select('*'),
      db.from('reels_rastreados').select('*').eq('cuenta_id', params.cuentaId),
      db.from('metricas_extraidas_scraper').select('*').eq('cuenta_id', params.cuentaId),
    ]);

  const campaignMap = new Map<string, any>();
  (campanas || []).forEach((c: any) => campaignMap.set(c.id, c));

  const metricByPubId = new Map<string, any>();
  (prevMetrics || []).forEach((m: any) => {
    if (m.publicacion_id) metricByPubId.set(m.publicacion_id, m);
  });

  // Indexar publicaciones de la cuenta por TikTok video ID en post_url_publica o en reels_rastreados
  const pubByTikTokId = new Map<string, any>();
  for (const pub of pubs || []) {
    const tid = extractTikTokVideoId(pub.post_url_publica || '');
    if (tid) pubByTikTokId.set(tid, pub);
  }
  for (const tr of tracked || []) {
    const tid = extractTikTokVideoId(tr.url || '');
    if (tid && tr.publicacion_id && !pubByTikTokId.has(tid)) {
      const pub = (pubs || []).find((p: any) => p.id === tr.publicacion_id);
      if (pub) pubByTikTokId.set(tid, pub);
    }
  }

  let updatedPublications = 0;

  for (const vid of params.videos) {
    const matchedPub = pubByTikTokId.get(vid.tiktokVideoId);
    if (matchedPub) {
      matchedPubByTikTokId.set(vid.tiktokVideoId, matchedPub.id);
      const prevMetric = metricByPubId.get(matchedPub.id);
      const prevRawViews = Math.max(
        Number(matchedPub.vistas_obtenidas) || 0,
        Number(prevMetric?.vistas) || 0
      );
      // Autosanación: si la BD tenía el falso pico contaminado de Instagram (169200000), sobrescribir con el dato real de Monid
      const isPoisonedValue = prevRawViews === 169200000 && vid.views > 0 && vid.views !== 169200000;
      const safeViews = isPoisonedValue
        ? vid.views
        : applyMonotonicViewsUpdate(prevRawViews, vid.views);
      const safeLikes = applyMonotonicViewsUpdate(Number(prevMetric?.likes) || 0, vid.likes);
      const safeComments = applyMonotonicViewsUpdate(
        Number(prevMetric?.comentarios) || 0,
        vid.comments
      );
      const safeShares = applyMonotonicViewsUpdate(
        Number(prevMetric?.compartidos) || 0,
        vid.shares
      );
      const safeSaves = applyMonotonicViewsUpdate(Number(prevMetric?.guardados) || 0, vid.saves);

      const camp = campaignMap.get(matchedPub.campana_id);
      const rpm = resolveCampaignRpm(camp, params.platform);
      const earnings =
        rpm > 0
          ? Number(((safeViews / 1000) * rpm).toFixed(2))
          : Number(matchedPub.ganancias_estimadas) || 0;

      await db
        .from('publicaciones')
        .update({
          vistas_obtenidas: safeViews,
          ganancias_estimadas: earnings,
          post_url_publica: matchedPub.post_url_publica || vid.postUrl,
          updated_at: nowIso,
        })
        .eq('id', matchedPub.id);

      await db.from('metricas_extraidas_scraper').upsert(
        {
          publicacion_id: matchedPub.id,
          cuenta_id: params.cuentaId,
          vistas: safeViews,
          likes: safeLikes,
          comentarios: safeComments,
          compartidos: safeShares,
          guardados: safeSaves,
          post_url: vid.postUrl,
          fuente: 'monid_free',
          estado_confirmado: true,
          fecha_extraccion: nowIso,
        },
        { onConflict: 'publicacion_id' }
      );

      updatedPublications++;
    }

    // Actualizar o registrar en reels_rastreados (solo últimos 5 reales) respetando Math.max
    const existingTracked = (tracked || []).find(
      (t: any) =>
        extractTikTokVideoId(t.url || '') === vid.tiktokVideoId || t.url === vid.postUrl
    );
    const prevTrackedViews = Number(existingTracked?.vistas) || 0;
    const isPoisonedTracked = prevTrackedViews === 169200000 && vid.views > 0 && vid.views !== 169200000;
    const trackedViews = isPoisonedTracked
      ? vid.views
      : applyMonotonicViewsUpdate(prevTrackedViews, vid.views);

    if (vid.postUrl) {
      await db.from('reels_rastreados').upsert(
        {
          cuenta_id: params.cuentaId,
          url: vid.postUrl,
          titulo: vid.caption.slice(0, 90) || `TikTok ${vid.tiktokVideoId}`,
          descripcion: vid.caption,
          vistas: trackedViews,
          likes: applyMonotonicViewsUpdate(Number(existingTracked?.likes) || 0, vid.likes),
          comentarios: applyMonotonicViewsUpdate(
            Number(existingTracked?.comentarios) || 0,
            vid.comments
          ),
          plataforma: 'tiktok',
          fecha_publicacion: vid.publishedAt || nowIso,
          fecha_registro: existingTracked?.fecha_registro || nowIso,
          fecha_actualizacion: nowIso,
          publicacion_id: matchedPub?.id || existingTracked?.publicacion_id || null,
        },
        { onConflict: 'cuenta_id,url', ignoreDuplicates: false }
      );
    }
  }

  return { matchedPubByTikTokId, updatedPublications };
}

async function resolveSelectiveVideoEvidence(
  client: MonidClient,
  storage: IMonidStorageAdapter,
  cuentaId: string,
  role: 'BEST' | 'WORST',
  video: VideoSnapshotRecord | null,
  now: Date
): Promise<VideoDeepEvidence | null> {
  if (!video) return null;

  const cached = await storage.getVideoIntelCache(video.tiktokVideoId, now);
  if (
    cached &&
    cached.transcriptSegments.length > 0 &&
    cached.topComments.length > 0
  ) {
    return {
      role,
      video,
      transcriptSegments: cached.transcriptSegments,
      topComments: cached.topComments,
    };
  }

  const transcriptSegments =
    cached && cached.transcriptSegments.length > 0
      ? cached.transcriptSegments
      : await client.fetchVideoTranscript(video.tiktokVideoId, video.postUrl).catch(() => []);

  // Pausa breve secuencial para no disparar RATE_LIMITED por llamadas simultáneas
  if (!cached || cached.topComments.length === 0) {
    await pauseMs(300);
  }

  const topComments =
    cached && cached.topComments.length > 0
      ? cached.topComments
      : await client.fetchVideoComments(video.tiktokVideoId, video.postUrl, 20).catch(() => []);

  // Solo cachear con TTL de 7 días si realmente se obtuvo al menos 1 dato.
  // Si ambos fallaron (ej. RATE_LIMITED temporal), NO envenenar la caché con arrays vacíos.
  if (transcriptSegments.length > 0 || topComments.length > 0) {
    await storage.saveVideoIntelCache({
      tiktokVideoId: video.tiktokVideoId,
      cuentaId,
      transcriptSegments,
      topComments,
      transcriptFetchedAt: now.toISOString(),
      commentsFetchedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + COMMENTS_CACHE_TTL_MS).toISOString(),
    });
  }

  return {
    role,
    video,
    transcriptSegments,
    topComments,
  };
}

export interface AccountGrowthCycleResult {
  cuentaId: string;
  handle: string;
  profile: AccountProfileSummary;
  recent5Reels: VideoSnapshotRecord[];
  anomalies: VideoAnomalyRecord[];
  auditReport: StoredAuditReport | null;
  updatedPublications: number;
  quota: MonidQuotaSnapshot;
  fromDryRun: boolean;
  rateLimitNotice?: string | null;
}

const pauseMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ejecuta el pipeline completo de Etapas 1 → 2 → 3 para una cuenta TikTok:
 * 1. Ingesta económica (perfil + máx. 5 reels por cuenta, $0.00) y sync Math.max a publicaciones.
 * 2. Filtro estadístico de anomalías sobre ventana N=10 en BD (0 llamadas API, 0 IA).
 * 3. Auditoría profunda selectiva ($0.00): transcript + comentarios SOLO del mejor y peor reel + diagnóstico IA.
 */
export async function runAccountGrowthCycle(params: {
  cuentaId: string;
  handle: string;
  runAudit?: boolean;
  dryRunOverride?: boolean;
  storage?: IMonidStorageAdapter;
}): Promise<AccountGrowthCycleResult> {
  const storage = params.storage || new SupabaseMonidStorage();
  const { monidConfig, geminiApiKey, geminiModel } = await buildMonidRuntimeConfig(
    params.dryRunOverride !== undefined ? { dryRun: params.dryRunOverride } : undefined
  );

  // Si no hay API key configurada y no se forzó explícitamente false, activar dryRun seguro para no romper la UI
  const effectiveDryRun =
    params.dryRunOverride !== undefined
      ? params.dryRunOverride
      : monidConfig.dryRun || !monidConfig.apiKey;

  const client = new MonidClient({
    storage,
    config: { ...monidConfig, dryRun: effectiveDryRun },
  });

  const now = new Date();
  const { utcDay } = getUtcDayAndHour(now);
  const cleanHandle = params.handle.replace(/^@/, '').trim();
  let rateLimitNotice: string | null = null;

  // Cargar historial previo en BD para respaldo inmediato si Monid devuelve RATE_LIMITED
  const historicalSnapshots = await storage.getSnapshotsByAccount(
    params.cuentaId,
    Math.max(15, monidConfig.anomalyWindowN * 2)
  );
  const cachedProfile = await storage.getAccountProfile(params.cuentaId);

  // Etapa 1: Llamadas SECUENCIALES (no ráfaga paralela) para no activar RATE_LIMITED en Monid
  let profileRaw = cachedProfile || {
    handle: cleanHandle,
    nickname: cleanHandle,
    bio: '',
    avatarUrl: '',
    followerCount: 0,
    heartCount: 0,
    videoCount: 0,
  };

  let batch20Videos: NormalizedTikTokVideo[] = [];
  let gotFreshVideos = false;

  try {
    const fetchedVideos = await client.fetchTikTokAccountVideos(
      cleanHandle,
      'DAILY_INGEST',
      ANALYSIS_COHORT_SIZE
    );
    batch20Videos = fetchedVideos.slice(0, ANALYSIS_COHORT_SIZE);
    gotFreshVideos = batch20Videos.length > 0;
  } catch (vidErr: any) {
    if (vidErr?.code === 'RATE_LIMITED') {
      rateLimitNotice =
        vidErr?.message ||
        'Monid en RATE_LIMITED temporal. Se usaron datos guardados en BD (0 llamadas extra).';
    } else {
      throw vidErr;
    }
  }

  // Solo pedir perfil si no estamos en RATE_LIMITED (1 llamada extra con respiro)
  if (!rateLimitNotice) {
    try {
      await pauseMs(350);
      profileRaw = await client.fetchTikTokProfile(cleanHandle, 'DAILY_INGEST');
    } catch (profErr: any) {
      if (profErr?.code === 'RATE_LIMITED') {
        rateLimitNotice =
          profErr?.message ||
          'Perfil en caché por RATE_LIMITED temporal de Monid.';
      }
    }
  }

  let matchedPubByTikTokId = new Map<string, string>();
  let updatedPublications = 0;
  let recentSnapshots: VideoSnapshotRecord[] = [];

  if (gotFreshVideos) {
    const syncRes = await syncMonidVideosToCoreTables({
      cuentaId: params.cuentaId,
      platform: 'tiktok',
      videos: batch20Videos,
      fromDryRun: effectiveDryRun,
    });
    matchedPubByTikTokId = syncRes.matchedPubByTikTokId;
    updatedPublications = syncRes.updatedPublications;

    recentSnapshots = batch20Videos.map((v) => {
      const denom = Math.max(v.views, 1);
      return {
        ...v,
        cuentaId: params.cuentaId,
        publicacionId: matchedPubByTikTokId.get(v.tiktokVideoId) || null,
        snapshotDate: utcDay,
        engagementRate: Number(
          ((v.likes + v.comments + v.shares + v.saves) / denom).toFixed(6)
        ),
        sourceEndpoint: '/free/tiktok/videos',
      };
    });

    if (!effectiveDryRun) {
      await storage.saveVideoSnapshots(recentSnapshots);
    }
  } else if (historicalSnapshots.length > 0) {
    // Respaldo 1: usar snapshots ya guardados en Supabase (0 llamadas extra a Monid)
    recentSnapshots = historicalSnapshots.slice(0, MONID_VIDEOS_PER_CALL);
  } else {
    // Respaldo 2: usar reels_rastreados de la cuenta si aún no hay snapshots de Monid
    try {
      const db = getSupabase();
      const { data: trackedRows } = await db
        .from('reels_rastreados')
        .select('*')
        .eq('cuenta_id', params.cuentaId)
        .order('fecha_publicacion', { ascending: false, nullsFirst: false })
        .limit(MONID_VIDEOS_PER_CALL);
      if (Array.isArray(trackedRows) && trackedRows.length > 0) {
        recentSnapshots = trackedRows.map((tr: any) => {
          const views = Number(tr.vistas) || 0;
          const likes = Number(tr.likes) || 0;
          const comments = Number(tr.comentarios) || 0;
          const tid = extractTikTokVideoId(tr.url || '') || String(tr.id);
          return {
            cuentaId: params.cuentaId,
            publicacionId: tr.publicacion_id || null,
            tiktokVideoId: tid,
            snapshotDate: utcDay,
            postUrl: tr.url || '',
            caption: tr.descripcion || tr.titulo || '',
            coverUrl: '',
            durationSec: 24,
            publishedAt: tr.fecha_publicacion || tr.fecha_registro || null,
            views,
            likes,
            comments,
            shares: 0,
            saves: 0,
            engagementRate: Number(((likes + comments) / Math.max(views, 1)).toFixed(6)),
            sourceEndpoint: 'reels_rastreados_fallback',
          };
        });
      }
    } catch {}
  }

  // Si seguimos sin ningún dato real ni cacheado y Monid sigue en RATE_LIMITED, devolver error claro
  if (recentSnapshots.length === 0 && rateLimitNotice) {
    const err: any = new Error(rateLimitNotice);
    err.code = 'RATE_LIMITED';
    throw err;
  }

  // Etapa 2: Filtro estadístico de anomalías sobre cohorte real de hasta 20 últimos videos (0 llamadas extra)
  // Unimos los videos frescos recibidos + historial en BD (deduplicados y ordenados por publishedAt descendente)
  const cohortById = new Map<string, VideoSnapshotRecord>();
  for (const s of [...historicalSnapshots, ...recentSnapshots]) {
    const prev = cohortById.get(s.tiktokVideoId);
    if (!prev) {
      cohortById.set(s.tiktokVideoId, s);
    } else {
      const poisoned = prev.views === 169200000 && s.views > 0 && s.views !== 169200000;
      cohortById.set(s.tiktokVideoId, {
        ...s,
        views: poisoned ? s.views : applyMonotonicViewsUpdate(prev.views, s.views),
      });
    }
  }
  const analysisCohort20 = Array.from(cohortById.values())
    .sort((a, b) => {
      const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
      const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
      return tb - ta;
    })
    .slice(0, ANALYSIS_COHORT_SIZE);

  const anomalyEval = evaluateAccountAnomalies({
    cuentaId: params.cuentaId,
    recentVideos: analysisCohort20,
    historicalSnapshots: analysisCohort20,
    windowN: Math.max(monidConfig.anomalyWindowN, ANALYSIS_COHORT_SIZE),
    thresholdRatio: monidConfig.anomalyThresholdPct,
    now,
    cycleDate: utcDay,
  });

  if (!effectiveDryRun && anomalyEval.anomalies.length > 0) {
    await storage.saveAnomalies(anomalyEval.anomalies);
  }

  const profileSummary: AccountProfileSummary = {
    ...profileRaw,
    cuentaId: params.cuentaId,
    rollingMedianViews: anomalyEval.baselineMedian,
    rollingMeanViews: anomalyEval.baselineMean,
    lastIngestedAt: now.toISOString(),
  };

  if (!effectiveDryRun) {
    await storage.saveAccountProfile(profileSummary);
  }

  // Etapa 3: Auditoría profunda selectiva (solo Mejor y Peor reel + 1 búsqueda gratuita de demanda de nicho)
  let auditReport: StoredAuditReport | null = null;
  if (params.runAudit !== false && recentSnapshots.length > 0) {
    // Extraer keyword/hashtag principal de los 5 reels para cruzar con /free/tiktok/search ($0.00)
    const tagMatch = recentSnapshots
      .map((s) => s.caption)
      .join(' ')
      .match(/#([\p{L}\p{N}_]{3,24})/u);
    const derivedTopicQuery = tagMatch
      ? tagMatch[1]
      : recentSnapshots[0].caption
          .replace(/#[\p{L}\p{N}_]+/gu, '')
          .trim()
          .split(/\s+/)
          .slice(0, 4)
          .join(' ') || cleanHandle;

    const searchDedupKey = `audit_search:${derivedTopicQuery.toLowerCase()}`;
    const searchCacheKey = `__search__:${derivedTopicQuery.toLowerCase()}`;

    let bestEvidence: VideoDeepEvidence | null = null;
    let worstEvidence: VideoDeepEvidence | null = null;
    let searchResults: NormalizedTikTokVideo[] = [];

    // Recuperar búsqueda de nicho cacheada del día (para nunca devolver [] en la 2da corrida del mismo día)
    const cachedSearch = await storage.getVideoIntelCache(searchCacheKey, now);
    if (cachedSearch && Array.isArray(cachedSearch.topComments) && cachedSearch.topComments.length > 0) {
      searchResults = cachedSearch.topComments.map((item) => {
        try {
          return JSON.parse(item.text) as NormalizedTikTokVideo;
        } catch {
          return null;
        }
      }).filter((x): x is NormalizedTikTokVideo => Boolean(x && x.views >= 0));
    }

    // Ejecutar Etapa 3 de forma SECUENCIAL con pausa corta para evitar disparar RATE_LIMITED por ráfaga
    if (!rateLimitNotice) {
      bestEvidence = await resolveSelectiveVideoEvidence(
        client,
        storage,
        params.cuentaId,
        'BEST',
        anomalyEval.bestVideo,
        now
      ).catch(() => null);

      if (
        anomalyEval.worstVideo &&
        anomalyEval.worstVideo.tiktokVideoId !== anomalyEval.bestVideo?.tiktokVideoId
      ) {
        await pauseMs(350);
        worstEvidence = await resolveSelectiveVideoEvidence(
          client,
          storage,
          params.cuentaId,
          'WORST',
          anomalyEval.worstVideo,
          now
        ).catch(() => null);
      }

      if (searchResults.length === 0) {
        await pauseMs(350);
        searchResults = await client
          .run<any>({
            endpoint: '/free/tiktok/search',
            provider: 'sft',
            params: { query: derivedTopicQuery, limit: 5 },
            runContext: 'SELECTIVE_AUDIT',
            dedupKey: searchDedupKey,
          })
          .then((r) => {
            const arr: any[] = Array.isArray(r.data?.videos)
              ? r.data.videos
              : Array.isArray(r.data)
              ? r.data
              : [];
            return arr.map((it) => ({
              tiktokVideoId: String(it?.id || ''),
              postUrl: String(it?.url || ''),
              caption: String(it?.desc || ''),
              coverUrl: '',
              durationSec: Number(it?.video?.duration ?? 0) || 0,
              publishedAt: null,
              views: Number(it?.stats?.playCount ?? it?.views ?? 0) || 0,
              likes: Number(it?.stats?.diggCount ?? 0) || 0,
              comments: Number(it?.stats?.commentCount ?? 0) || 0,
              shares: Number(it?.stats?.shareCount ?? 0) || 0,
              saves: 0,
            }));
          })
          .catch(() => []);

        if (searchResults.length > 0 && !effectiveDryRun) {
          await storage.saveVideoIntelCache({
            tiktokVideoId: searchCacheKey,
            cuentaId: params.cuentaId,
            transcriptSegments: [],
            topComments: searchResults.map((sr, idx) => ({
              id: sr.tiktokVideoId || `sr_${idx}`,
              author: 'search_cache',
              text: JSON.stringify(sr),
              likes: sr.views,
            })),
            transcriptFetchedAt: now.toISOString(),
            commentsFetchedAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + 86_400_000).toISOString(),
          });
        }
      }
    } else {
      // Si Monid está en RATE_LIMITED, usar cualquier evidencia ya cacheada en BD sin gastar llamadas
      bestEvidence = anomalyEval.bestVideo
        ? await storage.getVideoIntelCache(anomalyEval.bestVideo.tiktokVideoId, now).then((c) =>
            c
              ? {
                  role: 'BEST' as const,
                  video: anomalyEval.bestVideo!,
                  transcriptSegments: c.transcriptSegments,
                  topComments: c.topComments,
                }
              : null
          )
        : null;
      worstEvidence = anomalyEval.worstVideo
        ? await storage.getVideoIntelCache(anomalyEval.worstVideo.tiktokVideoId, now).then((c) =>
            c
              ? {
                  role: 'WORST' as const,
                  video: anomalyEval.worstVideo!,
                  transcriptSegments: c.transcriptSegments,
                  topComments: c.topComments,
                }
              : null
          )
        : null;
    }

    // Leer reporte previo (memoria entre lotes) y cola futura ya programada en Supabase (0 llamadas a Monid)
    const prevStoredReport = await storage.getLatestAuditReport(params.cuentaId).catch(() => null);
    let previousBatch: PreviousBatchReference | null = null;
    if (prevStoredReport) {
      const prevP50 =
        prevStoredReport.cohort_stats?.percentiles?.p50 ??
        prevStoredReport.observed_facts?.median_views ??
        null;
      // Solo comparar como "lote anterior" si proviene de una fecha previa o si la mediana P50 cambió realmente
      if (
        prevStoredReport.cycleDate !== utcDay ||
        (typeof prevP50 === 'number' && prevP50 !== anomalyEval.percentiles.p50)
      ) {
        previousBatch = {
          cycleDate: prevStoredReport.cycleDate,
          p50: prevP50,
          variableAxis:
            prevStoredReport.batch_plan?.single_variable_test?.variable_axis ||
            prevStoredReport.next_batch_adjustments?.[0]?.area ||
            'HOOK',
        };
      }
    }

    let upcomingScheduledQueue: QueuedPublicationCandidate[] = [];
    try {
      const db = getSupabase();
      const oneHourAgoIso = new Date(now.getTime() - 3_600_000).toISOString();
      const { data: futurePubs } = await db
        .from('publicaciones')
        .select('id, titulo, descripcion_aprobada_ia, programado_para, estado')
        .eq('cuenta_id', params.cuentaId)
        .in('estado', ['PROGRAMADO', 'BORRADOR'])
        .gte('programado_para', oneHourAgoIso)
        .order('programado_para', { ascending: true })
        .limit(15);
      if (Array.isArray(futurePubs)) {
        upcomingScheduledQueue = futurePubs.map((fp: any) => ({
          id: String(fp.id),
          titulo: String(fp.titulo || ''),
          descripcion: String(fp.descripcion_aprobada_ia || ''),
          programadoPara: String(fp.programado_para || ''),
          estado: String(fp.estado || 'PROGRAMADO'),
        }));
      }
    } catch {}

    const aiRes = await runGrowthAiAudit({
      accountHandle: cleanHandle,
      recentVideos: analysisCohort20,
      historicalSnapshots: analysisCohort20,
      anomalies: anomalyEval.anomalies,
      bestEvidence,
      worstEvidence,
      nicheSearch:
        searchResults.length > 0
          ? { queryUsed: derivedTopicQuery, results: searchResults }
          : null,
      previousBatch,
      upcomingScheduledQueue,
      hasPrivateTelemetry: false,
      geminiApiKey,
      geminiModel,
      now,
    });

    auditReport = await storage.saveAuditReport({
      cuentaId: params.cuentaId,
      cycleDate: utcDay,
      bestVideoId: anomalyEval.bestVideo?.tiktokVideoId || null,
      worstVideoId: anomalyEval.worstVideo?.tiktokVideoId || null,
      modelUsed: aiRes.modelUsed,
      status: aiRes.output.publish_gate === 'auto_ok' ? 'READY' : 'NEEDS_HUMAN_REVIEW',
      appliedToPublicacionId: null,
      ...aiRes.output,
    });
  } else {
    auditReport = await storage.getLatestAuditReport(params.cuentaId);
  }

  const quota = await storage.getQuotaSnapshot(now, monidConfig.maxWalletCapUsd);

  return {
    cuentaId: params.cuentaId,
    handle: cleanHandle,
    profile: profileSummary,
    recent5Reels: analysisCohort20.slice(0, MAX_MONITOR_REELS),
    anomalies: anomalyEval.anomalies,
    auditReport,
    updatedPublications,
    quota,
    fromDryRun: effectiveDryRun,
    rateLimitNotice,
  };
}

/**
 * Sincronización ligera para `syncPublishedVideosViews` (cron/scheduler):
 * actualiza vistas de cuentas TikTok activas en lote (1 llamada /free/tiktok/videos por cuenta)
 * respetando un enfriamiento de 4 horas para distribuir de sobra las 200 llamadas/día.
 */
export async function syncTikTokAccountsViewsViaMonid(options?: {
  cuentaId?: string;
  forceAll?: boolean;
}): Promise<{ accountsChecked: number; publicationsUpdated: number }> {
  const { monidConfig } = await buildMonidRuntimeConfig();
  if (!monidConfig.apiKey && !monidConfig.dryRun) {
    return { accountsChecked: 0, publicationsUpdated: 0 };
  }

  const db = getSupabase();
  let query = db.from('cuentas').select('*').eq('plataforma', 'tiktok').eq('activo', true);
  if (options?.cuentaId) query = query.eq('id', options.cuentaId);

  const { data: tiktokAccounts } = await query;
  if (!tiktokAccounts || tiktokAccounts.length === 0) {
    return { accountsChecked: 0, publicationsUpdated: 0 };
  }

  const storage = new SupabaseMonidStorage();
  let accountsChecked = 0;
  let publicationsUpdated = 0;

  for (const acc of tiktokAccounts) {
    if (!options?.forceAll) {
      const existingProfile = await storage.getAccountProfile(acc.id);
      if (existingProfile?.lastIngestedAt) {
        const elapsed = Date.now() - new Date(existingProfile.lastIngestedAt).getTime();
        if (elapsed < SYNC_COOLDOWN_MS) continue;
      }
    }

    try {
      const res = await runAccountGrowthCycle({
        cuentaId: acc.id,
        handle: acc.username,
        runAudit: false, // El sync periódico ligero solo actualiza métricas (1-2 llamadas/cuenta)
        storage,
      });
      accountsChecked++;
      publicationsUpdated += res.updatedPublications;
    } catch (err: any) {
      console.warn(`[MonidSync] Cuenta @${acc.username} omitida:`, err?.message);
    }
  }

  return { accountsChecked, publicationsUpdated };
}

/**
 * Etapa 4: Inteligencia de Nicho Bajo Demanda (protege el $1.00 inicial).
 * Combina `/free/tiktok/search` ($0.00) y opcionalmente `/tiktok/following` o `/tiktok/collection-videos`
 * únicamente si el operador lo solicita explícitamente y cabe dentro de `maxPaidSpendUsd`.
 */
export async function runNicheIntelligenceOnDemand(params: {
  cuentaId: string;
  handle: string;
  nicheQuery: string;
  includePaidFollowing?: boolean;
  maxPaidSpendOverrideUsd?: number;
  dryRunOverride?: boolean;
  storage?: IMonidStorageAdapter;
}): Promise<{ benchmark: NicheBenchmarkReport; quota: MonidQuotaSnapshot }> {
  const storage = params.storage || new SupabaseMonidStorage();
  const { monidConfig } = await buildMonidRuntimeConfig({
    ...(params.maxPaidSpendOverrideUsd !== undefined
      ? { maxPaidSpendUsd: params.maxPaidSpendOverrideUsd }
      : {}),
    ...(params.dryRunOverride !== undefined ? { dryRun: params.dryRunOverride } : {}),
  });

  const effectiveDryRun =
    params.dryRunOverride !== undefined
      ? params.dryRunOverride
      : monidConfig.dryRun || !monidConfig.apiKey;

  const client = new MonidClient({
    storage,
    config: { ...monidConfig, dryRun: effectiveDryRun },
  });

  const now = new Date();
  const runMonth = now.toISOString().slice(0, 7);
  const cleanHandle = params.handle.replace(/^@/, '').trim();
  const cleanQuery = params.nicheQuery.trim() || cleanHandle;

  const sourceEndpoints: string[] = ['/free/tiktok/search'];
  const trendVideos = await client.searchTikTokTrends(cleanQuery, 5);

  const referenceCreators: Array<{ handle: string; reason: string }> = [];

  if (params.includePaidFollowing) {
    const paidRes = await client.run<any>({
      endpoint: '/tiktok/following',
      params: { username: cleanHandle, limit: 10 },
      runContext: 'NICHE_INTEL_EXPLICIT',
      dedupKey: `following:${cleanHandle}:${runMonth}`,
    });
    sourceEndpoints.push(paidRes.usedEndpoint);
    const list: any[] = Array.isArray(paidRes.data?.users)
      ? paidRes.data.users
      : Array.isArray(paidRes.data)
      ? paidRes.data
      : [];
    for (const u of list.slice(0, 5)) {
      const h = String(u?.uniqueId || u?.username || '').trim();
      if (h) {
        referenceCreators.push({
          handle: `@${h.replace(/^@/, '')}`,
          reason: 'Referencia mapeada en red de seguidos del nicho',
        });
      }
    }
  }

  for (const tv of trendVideos) {
    const m = tv.postUrl.match(/tiktok\.com\/@([^/]+)/i);
    const h = m ? `@${m[1]}` : '@referencia_tendencia';
    if (!referenceCreators.some((r) => r.handle === h)) {
      referenceCreators.push({
        handle: h,
        reason: `${tv.views.toLocaleString()} vistas · formato ${tv.durationSec || 22}s`,
      });
    }
  }

  const trendingHooks = trendVideos
    .map((v) => v.caption.trim())
    .filter(Boolean)
    .slice(0, 5);

  const contentIdeas = trendVideos.slice(0, 3).map((v, i) => {
    const sharePct = ((v.shares / Math.max(v.views, 1)) * 100).toFixed(2);
    return `Idea #${i + 1}: Adaptar estructura de ${v.durationSec || 24}s ("${v.caption.slice(
      0,
      75
    )}") — señal observada: ${v.views.toLocaleString()} vistas y ${sharePct}% share/view.`;
  });

  const benchmark = await storage.saveNicheBenchmark({
    cuentaId: params.cuentaId,
    runMonth,
    queryOrTarget: cleanQuery,
    sourceEndpoints,
    trendingHooks,
    referenceCreators: referenceCreators.slice(0, 6),
    contentIdeas,
    spendUsd: client.getRunPaidSpendUsd(),
  });

  const quota = await storage.getQuotaSnapshot(now, monidConfig.maxWalletCapUsd);
  return { benchmark, quota };
}

/**
 * Obtiene el estado consolidado de una cuenta sin gastar llamadas a Monid (100% lectura de BD).
 */
export async function getAccountGrowthSummaryFromDb(cuentaId: string): Promise<{
  profile: AccountProfileSummary | null;
  recent5Reels: VideoSnapshotRecord[];
  anomalies: VideoAnomalyRecord[];
  latestAudit: StoredAuditReport | null;
  nicheBenchmarks: NicheBenchmarkReport[];
  quota: MonidQuotaSnapshot;
  dryRunConfigured: boolean;
  hasMonidKey: boolean;
}> {
  const storage = new SupabaseMonidStorage();
  const { monidConfig } = await buildMonidRuntimeConfig();
  const [profile, snapshots, anomalies, latestAudit, nicheBenchmarks, quota] = await Promise.all([
    storage.getAccountProfile(cuentaId),
    storage.getSnapshotsByAccount(cuentaId, MAX_MONITOR_REELS),
    storage.getAnomaliesByAccount(cuentaId, 10),
    storage.getLatestAuditReport(cuentaId),
    storage.getLatestNicheBenchmarks(cuentaId, 3),
    storage.getQuotaSnapshot(new Date(), monidConfig.maxWalletCapUsd),
  ]);

  return {
    profile,
    recent5Reels: snapshots.slice(0, MAX_MONITOR_REELS),
    anomalies,
    latestAudit,
    nicheBenchmarks,
    quota,
    dryRunConfigured: monidConfig.dryRun,
    hasMonidKey: Boolean(monidConfig.apiKey),
  };
}
