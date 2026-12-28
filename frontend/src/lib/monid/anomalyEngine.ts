// src/lib/monid/anomalyEngine.ts
import {
  ANALYSIS_COHORT_SIZE,
  type AccountStageDiagnosis,
  type AgeWindow,
  type BatchDecisionRules,
  type BatchMemory,
  type BatchPieceSlot,
  type CadenceAudit,
  type ScheduledQueueAudit,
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
  const active = params.recentVideos.slice(0, ANALYSIS_COHORT_SIZE);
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

    const strippedText = v.caption.replace(/#[\p{L}\p{N}_]+/gu, '').trim();
    const firstTag = v.caption.match(/#[\p{L}\p{N}_]+/u)?.[0];
  const cleanDate = (() => {
      const ts = resolveTikTokPublishTimestampMs(v);
      return ts !== null
        ? new Date(ts).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' })
        : '';
    })();
    const cleanTopic =
      strippedText.slice(0, 64) ||
      (firstTag ? `${firstTag}${cleanDate ? ` (${cleanDate})` : ''}` : '') ||
      `Video ${cleanDate ? `del ${cleanDate}` : 'reciente'}${v.durationSec ? ` · ${v.durationSec}s` : ''}`;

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
 * Resuelve el timestamp real de publicación de un video TikTok.
 * Si `publishedAt` viene nulo o inválido desde el API/BD, decodifica los 32 bits superiores
 * del Snowflake ID de TikTok (`BigInt(id) >> 32n`), que contienen la fecha exacta al segundo.
 */
export function resolveTikTokPublishTimestampMs(video: {
  tiktokVideoId?: string;
  publishedAt?: string | null;
}): number | null {
  if (video.publishedAt) {
    const parsed = new Date(video.publishedAt).getTime();
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  const cleanId = String(video.tiktokVideoId || '').trim();
  if (/^\d{15,22}$/.test(cleanId)) {
    try {
      const unixSec = Number(BigInt(cleanId) >> BigInt(32));
      const minValidSec = 1451606400; // 2016-01-01
      const maxValidSec = Math.floor(Date.now() / 1000) + 86400;
      if (unixSec >= minValidSec && unixSec <= maxValidSec) {
        return unixSec * 1000;
      }
    } catch {}
  }
  return null;
}

/**
 * Analiza la frecuencia exacta de publicación entre videos consecutivos y detecta señales
 * de riesgo de penalización por actividad similar a un robot (100% local, 0 llamadas a Monid).
 */
export function computePostingCadenceAndRobotRisk(
  videos: VideoSnapshotRecord[],
  tzOffsetHours = -4
): CadenceAudit {
  const dated = videos
    .map((v) => {
      const ts = resolveTikTokPublishTimestampMs(v);
      return ts !== null ? { video: v, ts } : null;
    })
    .filter((x): x is { video: VideoSnapshotRecord; ts: number } => x !== null)
    .sort((a, b) => b.ts - a.ts);

  // Detectar captions casi idénticos (plantilla rígida tipo bot)
  const normalizedCaptions = videos
    .map((v) =>
      v.caption
        .toLowerCase()
        .replace(/#[\p{L}\p{N}_]+/gu, '')
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .trim()
        .slice(0, 60)
    )
    .filter((c) => c.length >= 12);
  const uniqueCaptions = new Set(normalizedCaptions);
  const repeatedCaptionRatioPct =
    normalizedCaptions.length >= 3
      ? Number(
          (((normalizedCaptions.length - uniqueCaptions.size) / normalizedCaptions.length) * 100).toFixed(1)
        )
      : 0;

  if (dated.length < 2) {
    return {
      analyzed_posts: dated.length,
      posts_per_week: dated.length,
      median_gap_hours: 0,
      min_gap_hours: 0,
      max_gap_hours: 0,
      gap_std_dev_hours: 0,
      regularity_cv: 0,
      burst_count_under_2h: 0,
      exact_minute_cluster_count: 0,
      repeated_caption_ratio_pct: repeatedCaptionRatioPct,
      dominant_local_hour_utc4: 'N/A',
      best_performing_hour_utc4: 'N/A',
      robot_like_risk_level: 'low',
      robot_risk_signals: ['Se necesitan al menos 2 publicaciones con fecha exacta para medir cadencia.'],
      anti_bot_recommendations: ['Mantener variación natural de ±15–40 min al programar cada video.'],
    };
  }

  // Calcular intervalos exactos (en horas) entre publicaciones consecutivas
  const gapsHours: number[] = [];
  let burstCountUnder2h = 0;
  for (let i = 0; i < dated.length - 1; i++) {
    const gapH = Math.max(0.05, (dated[i].ts - dated[i + 1].ts) / 3_600_000);
    gapsHours.push(Number(gapH.toFixed(2)));
    if (gapH < 2) burstCountUnder2h++;
  }

  const medianGapHours = Number(computeMedian(gapsHours).toFixed(1));
  const minGapHours = Number(Math.min(...gapsHours).toFixed(1));
  const maxGapHours = Number(Math.max(...gapsHours).toFixed(1));
  const meanGap = computeMean(gapsHours);
  const variance =
    gapsHours.reduce((sum, g) => sum + Math.pow(g - meanGap, 2), 0) / gapsHours.length;
  const gapStdDevHours = Number(Math.sqrt(variance).toFixed(2));
  const regularityCv = meanGap > 0 ? Number((gapStdDevHours / meanGap).toFixed(2)) : 0;

  const totalSpanDays = Math.max(
    1,
    (dated[0].ts - dated[dated.length - 1].ts) / 86_400_000
  );
  const postsPerWeek = Number(((dated.length / totalSpanDays) * 7).toFixed(1));

  // Analizar hora local (UTC-4) y si los posts caen exactamente en :00 / :30 (patrón de scheduler rígido)
  const hourCounts = new Map<number, number>();
  const viewsByHour = new Map<number, number[]>();
  let exactMinuteClusterCount = 0;

  for (const item of dated) {
    const shifted = new Date(item.ts + tzOffsetHours * 3_600_000);
    const localHour = shifted.getUTCHours();
    const localMin = shifted.getUTCMinutes();
    if (localMin <= 2 || localMin >= 58 || (localMin >= 28 && localMin <= 32)) {
      exactMinuteClusterCount++;
    }
    hourCounts.set(localHour, (hourCounts.get(localHour) || 0) + 1);
    const arr = viewsByHour.get(localHour) || [];
    arr.push(item.video.views);
    viewsByHour.set(localHour, arr);
  }

  const dominantHourEntry = Array.from(hourCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  const dominantLocalHour = dominantHourEntry
    ? `${String(dominantHourEntry[0]).padStart(2, '0')}:00`
    : 'N/A';

  const bestHourEntry = Array.from(viewsByHour.entries())
    .map(([h, vs]) => ({ hour: h, medianViews: computeMedian(vs) }))
    .sort((a, b) => b.medianViews - a.medianViews)[0];
  const bestPerformingHour = bestHourEntry
    ? `${String(bestHourEntry.hour).padStart(2, '0')}:00 (${Math.round(bestHourEntry.medianViews).toLocaleString()} mediana)`
    : 'N/A';

  // Evaluar señales concretas de riesgo de penalización por comportamiento tipo robot
  const signals: string[] = [];
  const recommendations: string[] = [];
  let riskScore = 0;

  if (burstCountUnder2h > 0) {
    riskScore += burstCountUnder2h >= 2 ? 2 : 1;
    signals.push(
      `Ráfaga detectada: ${burstCountUnder2h} par(es) de publicaciones con menos de 2h de diferencia (mín: ${minGapHours}h).`
    );
    recommendations.push('Espaciar al menos 3–4 horas entre publicaciones consecutivas en la misma cuenta.');
  }

  if (gapsHours.length >= 4 && regularityCv < 0.15) {
    riskScore += 2;
    signals.push(
      `Intervalo demasiado exacto/metronómico (CV ${regularityCv}): todas las publicaciones salen casi cada ${medianGapHours}h fijas.`
    );
    recommendations.push('Aplicar jitter humano aleatorio de ±15 a ±45 min en cada hora programada.');
  }

  if (dated.length >= 4 && exactMinuteClusterCount / dated.length >= 0.6) {
    riskScore += 1;
    signals.push(
      `${exactMinuteClusterCount}/${dated.length} publicaciones caen en minuto exacto (:00 o :30), típico de auto-publicadores rígidos.`
    );
    recommendations.push('Evitar minutos redondos exactos (:00/:30); usar minutos orgánicos (ej. 10:17, 15:43, 20:09).');
  }

  if (repeatedCaptionRatioPct >= 30) {
    riskScore += 2;
    signals.push(
      `${repeatedCaptionRatioPct}% de captions/copys muy repetitivos en la muestra (riesgo de filtro spam/contenido duplicado).`
    );
    recommendations.push('Variar la primera línea del copy y rotar los hashtags secundarios (dejando solo los obligatorios de campaña).');
  }

  if (postsPerWeek > 28) {
    riskScore += 1;
    signals.push(
      `Cadencia muy alta (${postsPerWeek} posts/semana): más de 4 videos diarios puede reducir distribución por saturación.`
    );
    recommendations.push('Priorizar 1–3 publicaciones/día de mayor retención y agrupar pruebas en lotes.');
  }

  const riskLevel: CadenceAudit['robot_like_risk_level'] =
    riskScore >= 3 ? 'high' : riskScore >= 1 ? 'medium' : 'low';

  if (signals.length === 0) {
    signals.push('Cadencia saludable y orgánica: sin ráfagas (<2h), intervalos naturales y baja repetición de texto.');
  }
  if (recommendations.length === 0) {
    recommendations.push('Mantener variación natural de minutos y espaciado >= 4h entre videos.');
  }

  return {
    analyzed_posts: dated.length,
    posts_per_week: postsPerWeek,
    median_gap_hours: medianGapHours,
    min_gap_hours: minGapHours,
    max_gap_hours: maxGapHours,
    gap_std_dev_hours: gapStdDevHours,
    regularity_cv: regularityCv,
    burst_count_under_2h: burstCountUnder2h,
    exact_minute_cluster_count: exactMinuteClusterCount,
    repeated_caption_ratio_pct: repeatedCaptionRatioPct,
    dominant_local_hour_utc4: dominantLocalHour,
    best_performing_hour_utc4: bestPerformingHour,
    robot_like_risk_level: riskLevel,
    robot_risk_signals: signals,
    anti_bot_recommendations: recommendations,
  };
}

/**
 * 1. Diagnóstico de Etapa de la Cuenta ("¿Cuál es la misión estratégica de este lote?")
 */
export function diagnoseAccountStage(params: {
  percentiles: { p25: number; p50: number; p75: number; p90: number };
  hasSevereDropVsP25: boolean;
  robotRiskLevel: CadenceAudit['robot_like_risk_level'];
}): AccountStageDiagnosis {
  const { percentiles: p, hasSevereDropVsP25, robotRiskLevel } = params;
  const spreadRatio = p.p90 / Math.max(p.p25, 1);

  if (p.p50 < 1200 || robotRiskLevel === 'high' || hasSevereDropVsP25) {
    return {
      stage: 'RESCUE_FLOOR',
      stage_label: 'Fase Rescate · Subir y Proteger el Piso (P25/P50)',
      strategic_mission:
        robotRiskLevel === 'high'
          ? `Misión del lote: eliminar señales de automatización rígida (riesgo robot ALTO) y fricción temprana para destrabar la distribución base (P50 actual: ${p.p50.toLocaleString()} vistas) antes de buscar virales.`
          : `Misión del lote: sacar a la cuenta del piso bajo/caída reciente (P25: ${p.p25.toLocaleString()} · P50: ${p.p50.toLocaleString()} vistas) asegurando retención limpia en los primeros 3 segundos.`,
    };
  }

  if (spreadRatio >= 3.5) {
    return {
      stage: 'STABILIZE_CONSISTENCY',
      stage_label: 'Fase Consistencia · Cerrar Brecha entre Picos y Caídas',
      strategic_mission: `Misión del lote: la cuenta ya demostró techo alto (P90: ${p.p90.toLocaleString()} vistas) pero tiene alta dispersión frente a P25 (${p.p25.toLocaleString()} vistas, ${spreadRatio.toFixed(1)}×). Estandarizar el molde del outlier ganador para volver predecible la mediana.`,
    };
  }

  return {
    stage: 'SCALE_OUTLIERS',
    stage_label: 'Fase Escalado · Romper Techo hacia P75–P90',
    strategic_mission: `Misión del lote: base saludable y consistente (P50: ${p.p50.toLocaleString()} vistas). El objetivo es desplazar el lote hacia el rango superior (${p.p75.toLocaleString()}–${p.p90.toLocaleString()} vistas) intensificando la promesa inicial y re-empacando los temas con mejor share/comment.`,
  };
}

/**
 * 2. Meta Numérica de Éxito a 72h y Regla de Aborto Temprano (Kill-Switch a 24h)
 */
export function buildBatchDecisionRules(params: {
  batchSize: number;
  percentiles: { p25: number; p50: number; p75: number; p90: number };
  currentAxis: string;
}): BatchDecisionRules {
  const { batchSize, percentiles: p, currentAxis } = params;
  const requiredWins = Math.max(3, Math.ceil(batchSize * 0.65));
  const fallbackAxis = currentAxis === 'HOOK' ? 'PACKAGING_SAFE_ZONE o DURATION' : 'HOOK (0-3s)';

  return {
    win_target_72h: `Meta de éxito (72h): al menos ${requiredWins} de las ${batchSize} piezas superan ${p.p50.toLocaleString()} vistas (P50) y al menos 1 pieza alcanza ≥ ${p.p75.toLocaleString()} vistas (P75).`,
    kill_switch_24h: `Kill-Switch / Aborto (24h): si las primeras 3 piezas publicadas del lote quedan por debajo de ${p.p25.toLocaleString()} vistas (P25) cumplidas 24h, DETENER el lote sin quemar las ${Math.max(1, batchSize - 3)} piezas restantes y pivotar a ${fallbackAxis}.`,
    min_views_to_continue_p25: p.p25,
    target_views_to_scale_p50: p.p50,
    stretch_views_p75: p.p75,
  };
}

/**
 * 4. Composición Interna del Lote (Receta exacta de las 6–10 piezas manteniendo 1 sola variable experimental)
 */
export function buildBatchPieceRecipe(params: {
  batchSize: number;
  variableAxis: string;
  velocitySignals: VelocitySignalItem[];
  bestVideo?: VideoSnapshotRecord | null;
}): BatchPieceSlot[] {
  const total = Math.max(6, Math.min(10, Math.round(params.batchSize || 6)));
  const repackCandidates = params.velocitySignals.filter((s) => s.status === 'repackage_candidate');
  const outlierWinner =
    params.velocitySignals.find((s) => s.status === 'outlier_winner') || null;
  const winnerRefTitle =
    outlierWinner?.topic_or_title ||
    params.bestVideo?.caption?.replace(/#[\p{L}\p{N}_]+/gu, '').trim().slice(0, 55) ||
    'clip de mayor alcance de la cuenta';
  const winnerId = outlierWinner?.tiktok_video_id || params.bestVideo?.tiktokVideoId || null;

  const slots: BatchPieceSlot[] = [];
  let cursor = 1;

  const rescueCount = repackCandidates.length > 0 ? Math.min(2, repackCandidates.length) : 0;
  const exploreCount = total >= 8 ? 2 : 1;
  const exploitCount = Math.max(2, total - rescueCount - exploreCount);

  if (rescueCount > 0) {
    const end = cursor + rescueCount - 1;
    const refCand = repackCandidates[0];
    slots.push({
      slot_label: cursor === end ? `Pieza ${cursor}` : `Piezas ${cursor}–${end}`,
      role: 'REPACKAGE_RESCUE',
      count: rescueCount,
      source_video_id: refCand.tiktok_video_id,
      execution_brief: `Re-empaque directo de "${refCand.topic_or_title.slice(0, 50)}" (${refCand.engagement_rate_pct}% eng, ${refCand.views.toLocaleString()} vistas): conservar cuerpo/idea validada aplicando el ajuste de ${params.variableAxis}.`,
    });
    cursor = end + 1;
  }

  {
    const end = cursor + exploitCount - 1;
    slots.push({
      slot_label: cursor === end ? `Pieza ${cursor}` : `Piezas ${cursor}–${end}`,
      role: 'WINNER_EXPLOIT',
      count: exploitCount,
      source_video_id: winnerId,
      execution_brief: `Explotación del formato ganador ("${winnerRefTitle}"): mantener su ritmo y duración, aplicando de forma uniforme la variable única (${params.variableAxis}).`,
    });
    cursor = end + 1;
  }

  if (cursor <= total) {
    slots.push({
      slot_label: cursor === total ? `Pieza ${cursor}` : `Piezas ${cursor}–${total}`,
      role: 'CONTROLLED_EXPLORE',
      count: total - cursor + 1,
      source_video_id: null,
      execution_brief: `Exploración controlada: probar 1 sub-ángulo fresco del mismo nicho respetando la misma variable única (${params.variableAxis}) para descubrir el próximo outlier.`,
    });
  }

  return slots;
}

/**
 * 5. Memoria entre Lotes (Compara el reporte anterior guardado en BD contra la cohorte actual)
 */
export function computeBatchMemoryComparison(params: {
  currentP50: number;
  previousReport?: {
    cycleDate?: string | null;
    p50?: number | null;
    variableAxis?: string | null;
  } | null;
}): BatchMemory {
  const curr = Math.max(0, Math.round(params.currentP50 || 0));
  const prev = params.previousReport;
  const prevP50 =
    prev && typeof prev.p50 === 'number' && prev.p50 > 0 ? Math.round(prev.p50) : null;

  if (!prev || prevP50 === null) {
    return {
      has_previous_batch: false,
      previous_cycle_date: null,
      previous_variable_axis: null,
      previous_p50: null,
      current_p50: curr,
      p50_delta_pct: null,
      verdict: 'FIRST_BASELINE',
      learning_summary: `Línea base inicial registrada (P50 = ${curr.toLocaleString()} vistas). El próximo ciclo comparará automáticamente si este lote subió o bajó la mediana.`,
    };
  }

  const deltaPct = Number((((curr - prevP50) / Math.max(prevP50, 1)) * 100).toFixed(1));
  const axisLabel = prev.variableAxis || 'HOOK';
  const dateLabel = prev.cycleDate || 'ciclo previo';

  if (deltaPct >= 10) {
    return {
      has_previous_batch: true,
      previous_cycle_date: prev.cycleDate || null,
      previous_variable_axis: axisLabel,
      previous_p50: prevP50,
      current_p50: curr,
      p50_delta_pct: deltaPct,
      verdict: 'IMPROVED_CONSOLIDATE',
      learning_summary: `Progreso positivo (+${deltaPct}% vs ${dateLabel}): tras trabajar ${axisLabel}, la mediana P50 subió de ${prevP50.toLocaleString()} a ${curr.toLocaleString()} vistas. Congela ese aprendizaje como constante y avanza al siguiente cuello de botella.`,
    };
  }

  if (deltaPct <= -10) {
    return {
      has_previous_batch: true,
      previous_cycle_date: prev.cycleDate || null,
      previous_variable_axis: axisLabel,
      previous_p50: prevP50,
      current_p50: curr,
      p50_delta_pct: deltaPct,
      verdict: 'REGRESSED_PIVOT',
      learning_summary: `Retroceso detectado (${deltaPct}% vs ${dateLabel}): con el eje previo (${axisLabel}) la mediana pasó de ${prevP50.toLocaleString()} a ${curr.toLocaleString()} vistas. Prohibido repetir el mismo ajuste: este lote pivota de variable para recuperar el piso.`,
    };
  }

  return {
    has_previous_batch: true,
    previous_cycle_date: prev.cycleDate || null,
    previous_variable_axis: axisLabel,
    previous_p50: prevP50,
    current_p50: curr,
    p50_delta_pct: deltaPct,
    verdict: 'FLAT_ITERATE',
    learning_summary: `Mediana estable (${deltaPct >= 0 ? '+' : ''}${deltaPct}% vs ${dateLabel}, P50 ${prevP50.toLocaleString()} → ${curr.toLocaleString()} vistas tras probar ${axisLabel}). El cambio previo no movió la aguja: se requiere mayor contraste en la variable de este lote.`,
  };
}

export interface QueuedPublicationCandidate {
  id: string;
  titulo: string;
  descripcion: string;
  programadoPara: string; // ISO
  estado: string;
}

/**
 * 6. Auditoría de la Cola Futura que YA está programada/borrador en el Calendario
 */
export function auditUpcomingScheduledQueue(
  upcomingVideos: QueuedPublicationCandidate[],
  tzOffsetHours = -4
): ScheduledQueueAudit {
  if (!upcomingVideos || upcomingVideos.length === 0) {
    return {
      queued_count: 0,
      exact_round_minute_count: 0,
      too_close_under_3h_count: 0,
      repeated_opening_count: 0,
      queue_health: 'EMPTY',
      findings: [
        'No hay videos futuros en cola (PROGRAMADO/BORRADOR) para esta cuenta; agenda un lote de 6 piezas siguiendo la receta superior.',
      ],
    };
  }

  const sorted = [...upcomingVideos]
    .map((v) => ({ ...v, ts: new Date(v.programadoPara).getTime() }))
    .filter((v) => !isNaN(v.ts))
    .sort((a, b) => a.ts - b.ts);

  let exactRoundMinuteCount = 0;
  let tooCloseUnder3hCount = 0;
  const openings: string[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    const shifted = new Date(item.ts + tzOffsetHours * 3_600_000);
    const min = shifted.getUTCMinutes();
    if (min === 0 || min === 30 || min === 1 || min === 59 || min === 29 || min === 31) {
      exactRoundMinuteCount++;
    }
    if (i > 0) {
      const gapH = (item.ts - sorted[i - 1].ts) / 3_600_000;
      if (gapH < 3) tooCloseUnder3hCount++;
    }
    const opening = (item.descripcion || item.titulo || '')
      .toLowerCase()
      .replace(/#[\p{L}\p{N}_]+/gu, '')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .trim()
      .slice(0, 45);
    if (opening.length >= 10) openings.push(opening);
  }

  const uniqueOpenings = new Set(openings);
  const repeatedOpeningCount = Math.max(0, openings.length - uniqueOpenings.size);

  const findings: string[] = [];
  if (exactRoundMinuteCount > 0) {
    findings.push(
      `${exactRoundMinuteCount} de ${sorted.length} video(s) en cola están agendados en minuto redondo (:00 o :30): aplica Jitter Humano para evitar huella de bot.`
    );
  }
  if (tooCloseUnder3hCount > 0) {
    findings.push(
      `${tooCloseUnder3hCount} par(es) en cola futura tienen menos de 3h de separación entre sí (riesgo de canibalización/ráfaga).`
    );
  }
  if (repeatedOpeningCount > 0) {
    findings.push(
      `${repeatedOpeningCount} video(s) en cola repiten la misma apertura de texto/copy.`
    );
  }
  if (sorted.length < 6) {
    findings.push(
      `Tienes ${sorted.length} video(s) en cola: faltan ${6 - sorted.length} para completar el tamaño mínimo de lote experimental (6 piezas).`
    );
  }

  const hasIssues =
    exactRoundMinuteCount > 0 || tooCloseUnder3hCount > 0 || repeatedOpeningCount > 0;

  if (!hasIssues && findings.length === 0) {
    findings.push(
      `Cola futura saludable (${sorted.length} piezas): horarios orgánicos sin minutos rígidos, separación >= 3h y aperturas variadas.`
    );
  }

  return {
    queued_count: sorted.length,
    exact_round_minute_count: exactRoundMinuteCount,
    too_close_under_3h_count: tooCloseUnder3hCount,
    repeated_opening_count: repeatedOpeningCount,
    queue_health: hasIssues ? 'NEEDS_JITTER_OR_EDIT' : 'CLEAN',
    findings,
  };
}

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

  const activeBatch = params.recentVideos.slice(0, ANALYSIS_COHORT_SIZE);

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
