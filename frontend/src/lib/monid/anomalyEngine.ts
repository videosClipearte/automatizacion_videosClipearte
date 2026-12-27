// src/lib/monid/anomalyEngine.ts
import {
  MAX_MONITOR_REELS,
  MONID_VIDEOS_PER_CALL,
  type AgeWindow,
  type VelocitySignalItem,
  type VideoAnomalyRecord,
  type VideoSignalStatus,
  type VideoSnapshotRecord,
} from './monidTypes';

const MIN_MATURITY_HOURS_FOR_DROP = 6;

/**
 * Invariante crítica de AutoPublish: jamás degradar vistas a 0 ni por debajo de un valor positivo previo.
 */
export function applyMonotonicViewsUpdate(previousViews: number, incomingViews: number): number {
  const prev = Math.max(0, Math.round(Number(previousViews) || 0));
  const next = Math.max(0, Math.round(Number(incomingViews) || 0));
  return Math.max(prev, next);
}

/**
 * Calcula un percentil (0..100) con interpolación lineal estándar sobre la muestra.
 * Nunca devuelve un pronóstico puntual aislado: sirve para construir rangos P25–P50–P75–P90.
 */
export function computePercentile(values: number[], percentile: number): number {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].map((v) => Math.max(0, Number(v) || 0)).sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];

  const clampedP = Math.max(0, Math.min(100, percentile));
  const rank = (clampedP / 100) * (sorted.length - 1);
  const lowIdx = Math.floor(rank);
  const highIdx = Math.ceil(rank);
  if (lowIdx === highIdx) return Math.round(sorted[lowIdx]);

  const weight = rank - lowIdx;
  return Math.round(sorted[lowIdx] * (1 - weight) + sorted[highIdx] * weight);
}

export function computeCohortPercentiles(values: number[]): {
  p25: number;
  p50: number;
  p75: number;
  p90: number;
} {
  return {
    p25: computePercentile(values, 25),
    p50: computePercentile(values, 50),
    p75: computePercentile(values, 75),
    p90: computePercentile(values, 90),
  };
}

export function computeMedian(values: number[]): number {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].map((v) => Number(v) || 0).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

export function computeMean(values: number[]): number {
  if (!values || values.length === 0) return 0;
  const sum = values.reduce((acc, v) => acc + (Number(v) || 0), 0);
  return Number((sum / values.length).toFixed(2));
}

export function classifyAgeWindow(
  publishedAt: string | null | undefined,
  now: Date = new Date()
): { ageWindow: AgeWindow; ageHours: number } {
  if (!publishedAt) {
    return { ageWindow: '72h', ageHours: 48 };
  }
  const ts = new Date(publishedAt).getTime();
  if (isNaN(ts)) {
    return { ageWindow: '72h', ageHours: 48 };
  }
  const ageHours = Math.max(0.5, Number(((now.getTime() - ts) / 3_600_000).toFixed(1)));
  if (ageHours <= 6) return { ageWindow: '6h', ageHours };
  if (ageHours <= 24) return { ageWindow: '24h', ageHours };
  if (ageHours <= 72) return { ageWindow: '72h', ageHours };
  return { ageWindow: '7d', ageHours };
}

export function classifyDurationBucket(
  durationSec: number
): VideoAnomalyRecord['durationBucket'] {
  const d = Number(durationSec) || 0;
  if (d <= 15) return 'short_0_15s';
  if (d <= 35) return 'mid_16_35s';
  if (d <= 60) return 'long_36_60s';
  return 'extended_60s_plus';
}

/**
 * Construye las señales cruzadas de velocidad, tracción relativa y escala:
 * - `outlier_winner`: supera P75/P90 de vistas o tiene velocidad en 6h/24h superior al ritmo P75.
 * - `repackage_candidate`: pocas vistas (<= P50) pero alta tracción relativa (engagement, share/view o comment/view >= P75 relativo).
 * - `normal`: resto de la cohorte.
 */
export function buildVelocityAndTractionSignals(params: {
  recentVideos: VideoSnapshotRecord[];
  cohortSnapshots: VideoSnapshotRecord[];
  now?: Date;
}): VelocitySignalItem[] {
  const now = params.now || new Date();
  const active = params.recentVideos.slice(0, MAX_MONITOR_REELS);
  const all = params.cohortSnapshots.length > 0 ? params.cohortSnapshots : active;

  const viewsP = computeCohortPercentiles(all.map((v) => v.views));
  const velocities = all.map((v) => {
    const { ageHours } = classifyAgeWindow(v.publishedAt, now);
    return v.views / Math.max(ageHours, 1);
  });
  const velocityP75 = computePercentile(velocities, 75);
  const velocityP50 = Math.max(1, computePercentile(velocities, 50));

  const engList = all.map(
    (v) => ((v.likes + v.comments + v.shares + v.saves) / Math.max(v.views, 1)) * 100
  );
  const shareList = all.map((v) => (v.shares / Math.max(v.views, 1)) * 100);
  const commentList = all.map((v) => (v.comments / Math.max(v.views, 1)) * 100);

  const engP75 = computePercentile(engList.map((x) => x * 100), 75) / 100;
  const shareP75 = computePercentile(shareList.map((x) => x * 1000), 75) / 1000;
  const commentP75 = computePercentile(commentList.map((x) => x * 1000), 75) / 1000;

  return active.map((v) => {
    const { ageWindow, ageHours } = classifyAgeWindow(v.publishedAt, now);
    const denom = Math.max(v.views, 1);
    const viewsPerHour = Number((v.views / Math.max(ageHours, 1)).toFixed(1));
    const engagementRatePct = Number(
      (((v.likes + v.comments + v.shares + v.saves) / denom) * 100).toFixed(2)
    );
    const commentToViewPct = Number(((v.comments / denom) * 100).toFixed(3));
    const shareToViewPct = Number(((v.shares / denom) * 100).toFixed(3));

    const hasFastEarlyTraction =
      (ageWindow === '6h' || ageWindow === '24h') &&
      viewsPerHour >= Math.max(velocityP75, 10) &&
      v.views >= viewsP.p50;

    const isScaleOutlier =
      (viewsP.p75 > 0 && v.views >= viewsP.p75 && v.views > viewsP.p50) ||
      hasFastEarlyTraction;

    const hasHighRelativeRatios =
      (engP75 > 0 && engagementRatePct >= Math.max(engP75, 6.5)) ||
      (shareP75 > 0 && shareToViewPct >= Math.max(shareP75, 0.6)) ||
      (commentP75 > 0 && commentToViewPct >= Math.max(commentP75, 0.35));

    let status: VideoSignalStatus = 'normal';
    if (isScaleOutlier) {
      status = 'outlier_winner';
    } else if (v.views <= viewsP.p50 && hasHighRelativeRatios && v.views > 0) {
      status = 'repackage_candidate';
    }

    const velRatioPct = Math.round(((viewsPerHour - velocityP50) / velocityP50) * 100);
    const velocityVsCohort =
      velRatioPct >= 0
        ? `+${velRatioPct}% vs ritmo P50 (${ageWindow})`
        : `${velRatioPct}% vs ritmo P50 (${ageWindow})`;

    const cleanTopic =
      v.caption.replace(/#[\p{L}\p{N}_]+/gu, '').trim().slice(0, 64) ||
      `Clip ${v.tiktokVideoId.slice(-6)}`;

    return {
      tiktok_video_id: v.tiktokVideoId,
      topic_or_title: cleanTopic,
      age_window: ageWindow,
      age_hours: ageHours,
      views: v.views,
      views_per_hour: viewsPerHour,
      engagement_rate_pct: engagementRatePct,
      comment_to_view_pct: commentToViewPct,
      share_to_view_pct: shareToViewPct,
      status,
      velocity_vs_cohort: velocityVsCohort,
    };
  });
}

export interface AnomalyEvaluationSummary {
  baselineMedian: number;
  baselineMean: number;
  percentiles: { p25: number; p50: number; p75: number; p90: number };
  windowUsed: number;
  anomalies: VideoAnomalyRecord[];
  velocitySignals: VelocitySignalItem[];
  bestVideo: VideoSnapshotRecord | null;
  worstVideo: VideoSnapshotRecord | null;
}

/**
 * Etapa 2: Filtro de anomalías, percentiles y velocidad sin IA ni llamadas API adicionales.
 */
export function evaluateAccountAnomalies(params: {
  cuentaId: string;
  recentVideos: VideoSnapshotRecord[];
  historicalSnapshots: VideoSnapshotRecord[];
  windowN?: number;
  thresholdRatio?: number; // ej. 0.40 para ±40%
  now?: Date;
  cycleDate?: string;
}): AnomalyEvaluationSummary {
  const now = params.now || new Date();
  const windowN = Math.max(3, params.windowN ?? 10);
  const threshold = Math.max(0.1, params.thresholdRatio ?? 0.4);
  const cycleDate = params.cycleDate || now.toISOString().slice(0, 10);

  const activeBatch = params.recentVideos.slice(0, MONID_VIDEOS_PER_CALL);

  const byId = new Map<string, VideoSnapshotRecord>();
  for (const s of [...params.historicalSnapshots, ...activeBatch]) {
    const prev = byId.get(s.tiktokVideoId);
    if (!prev) {
      byId.set(s.tiktokVideoId, s);
    } else {
      byId.set(s.tiktokVideoId, {
        ...s,
        views: applyMonotonicViewsUpdate(prev.views, s.views),
      });
    }
  }

  const allUnique = Array.from(byId.values()).sort((a, b) => {
    const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
    const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
    return tb - ta;
  });

  const matureCohort = allUnique.filter((v) => {
    if (!v.publishedAt) return true;
    const ageHours = (now.getTime() - new Date(v.publishedAt).getTime()) / 3_600_000;
    return ageHours >= MIN_MATURITY_HOURS_FOR_DROP || v.views > 0;
  });

  const baselineSample = (matureCohort.length >= 2 ? matureCohort : allUnique).slice(0, windowN);
  const baselineViews = baselineSample.map((v) => v.views);
  const baselineMedian = computeMedian(baselineViews);
  const baselineMean = computeMean(baselineViews);
  const percentiles = computeCohortPercentiles(baselineViews);
  const safeDenominator = Math.max(baselineMedian, 1);

  const anomalies: VideoAnomalyRecord[] = [];

  for (const video of activeBatch) {
    const ageHours = video.publishedAt
      ? (now.getTime() - new Date(video.publishedAt).getTime()) / 3_600_000
      : 24;

    const deviationPct = Number(((video.views - baselineMedian) / safeDenominator).toFixed(4));

    if (deviationPct >= threshold) {
      anomalies.push({
        cuentaId: params.cuentaId,
        tiktokVideoId: video.tiktokVideoId,
        publicacionId: video.publicacionId || null,
        cycleDate,
        direction: 'POSITIVE_SPIKE',
        severity: deviationPct >= 1.0 ? 'CRITICAL' : 'MODERATE',
        videoViews: video.views,
        baselineMedian,
        baselineMean,
        deviationPct,
        windowSize: baselineSample.length,
        durationBucket: classifyDurationBucket(video.durationSec),
      });
    } else if (deviationPct <= -threshold && ageHours >= MIN_MATURITY_HOURS_FOR_DROP) {
      anomalies.push({
        cuentaId: params.cuentaId,
        tiktokVideoId: video.tiktokVideoId,
        publicacionId: video.publicacionId || null,
        cycleDate,
        direction: 'NEGATIVE_DROP',
        severity: deviationPct <= -0.65 ? 'CRITICAL' : 'MODERATE',
        videoViews: video.views,
        baselineMedian,
        baselineMean,
        deviationPct,
        windowSize: baselineSample.length,
        durationBucket: classifyDurationBucket(video.durationSec),
      });
    }
  }

  const velocitySignals = buildVelocityAndTractionSignals({
    recentVideos: activeBatch,
    cohortSnapshots: baselineSample,
    now,
  });

  let bestVideo: VideoSnapshotRecord | null = null;
  let worstVideo: VideoSnapshotRecord | null = null;

  if (activeBatch.length > 0) {
    const sortedByViewsDesc = [...activeBatch].sort((a, b) => b.views - a.views);
    bestVideo = sortedByViewsDesc[0];

    const matureCandidatesForWorst = sortedByViewsDesc.filter((v) => {
      if (v.tiktokVideoId === bestVideo?.tiktokVideoId) return false;
      if (!v.publishedAt) return true;
      const ageHours = (now.getTime() - new Date(v.publishedAt).getTime()) / 3_600_000;
      return ageHours >= MIN_MATURITY_HOURS_FOR_DROP;
    });

    if (matureCandidatesForWorst.length > 0) {
      worstVideo = matureCandidatesForWorst[matureCandidatesForWorst.length - 1];
    } else if (sortedByViewsDesc.length > 1) {
      worstVideo = sortedByViewsDesc[sortedByViewsDesc.length - 1];
    }
  }

  return {
    baselineMedian,
    baselineMean,
    percentiles,
    windowUsed: baselineSample.length,
    anomalies,
    velocitySignals,
    bestVideo,
    worstVideo,
  };
}
