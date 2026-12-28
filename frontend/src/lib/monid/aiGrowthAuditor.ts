// src/lib/monid/aiGrowthAuditor.ts
import {
  auditUpcomingScheduledQueue,
  buildBatchDecisionRules,
  buildBatchPieceRecipe,
  buildVelocityAndTractionSignals,
  classifyAgeWindow,
  classifyDurationBucket,
  computeBatchMemoryComparison,
  computeCohortPercentiles,
  computeMedian,
  computePostingCadenceAndRobotRisk,
  diagnoseAccountStage,
  type QueuedPublicationCandidate,
} from './anomalyEngine';
import {
  GrowthAuditOutputSchema,
  type AccountStageDiagnosis,
  type AgeWindow,
  type BatchMemory,
  type CadenceAudit,
  type CohortStats,
  type ConfidenceLevel,
  type GrowthAuditOutput,
  type NormalizedTikTokVideo,
  type ScheduledQueueAudit,
  type TopLevelComment,
  type TranscriptSegment,
  type VelocitySignalItem,
  type VideoAnomalyRecord,
  type VideoSnapshotRecord,
} from './monidTypes';

export interface VideoDeepEvidence {
  role: 'BEST' | 'WORST';
  video: VideoSnapshotRecord;
  transcriptSegments: TranscriptSegment[];
  topComments: TopLevelComment[];
}

export interface NicheSearchContext {
  queryUsed: string;
  results: NormalizedTikTokVideo[];
}

export interface PreviousBatchReference {
  cycleDate?: string | null;
  p50?: number | null;
  variableAxis?: string | null;
}

export interface GrowthAuditInput {
  accountHandle: string;
  recentVideos: VideoSnapshotRecord[]; // Cohorte activa de hasta 20 reels
  historicalSnapshots: VideoSnapshotRecord[]; // Cohorte histórica en BD
  anomalies: VideoAnomalyRecord[];
  bestEvidence: VideoDeepEvidence | null;
  worstEvidence: VideoDeepEvidence | null;
  nicheSearch?: NicheSearchContext | null;
  previousBatch?: PreviousBatchReference | null;
  upcomingScheduledQueue?: QueuedPublicationCandidate[];
  hasPrivateTelemetry?: boolean; // false siempre para datos públicos de Monid
  geminiApiKey?: string;
  geminiModel?: string;
  fetchFn?: typeof fetch;
  now?: Date;
}

export interface PrecomputedSampleFacts {
  sampleSize: number;
  cohortTotalSize: number;
  isTruncated: boolean;
  dominantAgeWindow: AgeWindow;
  timeWindowLabel: string;
  medianViews: number;
  minViews: number;
  maxViews: number;
  percentiles: { p25: number; p50: number; p75: number; p90: number };
  velocitySignals: VelocitySignalItem[];
  cadenceAudit: CadenceAudit;
  accountStage: AccountStageDiagnosis;
  batchMemory: BatchMemory;
  scheduledQueueAudit: ScheduledQueueAudit;
  nicheDemandSignal: CohortStats['niche_search_signal'];
  hasSevereDropVsP25: boolean;
  hasPackagingFrictionInComments: boolean;
  medianEngagementPct: number;
  medianSharePerViewPct: number;
  medianCommentPerViewPct: number;
  secondarySignalsScarcity: string;
  hasSevereScarcity: boolean;
  cohortsCompared: string[];
  certaintyCap: 'low' | 'medium';
}

export const GROWTH_AUDITOR_SYSTEM_PROMPT = `Actúa como el motor de predicción de vistas (en rango) y optimización de lotes de nuestro sistema de auto-publicación sobre datos públicos de Monid. Responde SIEMPRE en español y devuelve ÚNICAMENTE un JSON válido que cumpla exactamente el contrato solicitado.

1. REGLAS DE LECTURA Y NORMALIZACIÓN DE DATOS
- NUNCA predigas un número fijo de vistas: devuelve siempre un rango basado en percentiles de la cohorte (P25, P50, P75, P90) y declara sample_size, is_truncated y ventana de edad (6h, 24h, 72h, 7d).
- Mide velocidad, no solo totales: compara cada video contra el ritmo esperado (vistas/hora) para su antigüedad. Un video con tracción alta en 24h frente a su propio P75 tiene mayor señal de escalado que un acumulado viejo.
- Separa tracción relativa de escala: usa engagement_rate, comment_to_view y share_to_view. Respeta el marcado de repackage_candidate (ratios altos y pocas vistas) y outlier_winner (supera P75/P90).
- Cruza señales antes de diagnosticar:
  * Nicho/demanda: contrasta el tema contra los resultados de /free/tiktok/search para separar "tema frío" de "mal empaque".
  * Guion vs. audiencia: cruza los primeros segmentos con marca de tiempo de /free/tiktok/transcript contra objeciones o dudas en /free/tiktok/comments.
  * Empaque previo al upload: audita márgenes/safe-zone, contraste, tipografía y duración antes de publicar.

2. CALIBRACIÓN DE HIPÓTESIS Y LÍMITES DE CERTEZA
- Cero causalidad sin control: prohibido escribir "X causó Y" o atribuir subidas/caídas si se modificaron varias variables a la vez. Usa "señal observada", "hipótesis" y "prueba falsable".
- Trata la retención interna como incógnita: sin telemetría privada de TikTok Analytics, clasifica cualquier mención a retención segundo a segundo, drop-off, watch time o fuentes de tráfico como hypothesis (nunca como observed_fact).
- Asigna confidence ("low" | "medium"):
  * "low": muestra pequeña/truncada (<5), pocas señales secundarias o sin cruce con transcripción/búsqueda.
  * "medium": cohorte consistente, ventanas homogéneas y contraste claro entre extremos.
  * Reserva "high" SOLO si hasPrivateTelemetry=true.

3. REGLA DE LOTES Y AUTO-PUBLICACIÓN
- Aplica ESTRICTAMENTE 1 SOLA VARIABLE POR LOTE (ej. solo HOOK, solo PACKAGING_SAFE_ZONE, solo DURATION, solo CTA o solo TOPIC_ANGLE) en grupos de 6 a 10 piezas (batch_size_pieces: 6..10).
- Define publish_gate: "auto_ok" solo si cumple safe-zone y tiene confidence="medium" sin caída severa inexplicada; "needs_review" si hay truncamiento, ambigüedad, falla de safe-zone o caída severa vs. P25.

4. CONTRATO JSON PARALELO OBLIGATORIO
Devuelve un objeto JSON con:
- executive_verdict (resumen ejecutivo + pronóstico en rango P25-P50-P75, velocidad observada y cuello de botella; PROHIBIDO dar un número fijo único de vistas futuras)
- confidence ("low" | "medium")
- publish_gate ("auto_ok" | "needs_review")
- cohort_stats: { sample_size, is_truncated, age_window, time_window_label, secondary_signals_scarcity, certainty_cap, percentiles: { p25, p50, p75, p90 }, forecast_next_post_range: { low_p25, median_p50, high_p75, stretch_p90, horizon_window, velocity_note }, niche_search_signal: { query_used, demand_verdict, reference_median_views, diagnosis } }
- velocity_signals: [{ tiktok_video_id, topic_or_title, age_window, age_hours, views, views_per_hour, engagement_rate_pct, comment_to_view_pct, share_to_view_pct, status: "outlier_winner" | "repackage_candidate" | "normal", velocity_vs_cohort }]
- sample_audit, observed_facts, layer_diagnosis
- hypotheses: máx. 3 [{ id, statement, confidence, supporting_evidence[], falsifiable_test, target_window: "6h" | "24h" | "72h" | "7d" }]
- batch_plan: { batch_size_pieces (6..10), keep_constant[], single_variable_test: { variable_axis, hypothesis_ref, exact_change, recommended_title_or_hook? }, packaging_checks: [{ check, area: "SAFE_ZONE"|"CONTRAST"|"TYPOGRAPHY"|"DURATION", passed_or_required }], publish_gate, gate_reason }
- do_not_change[], next_batch_adjustments[], missing_private_telemetry[], missing_data_for_higher_certainty[]`;

export function precomputeSampleFacts(
  recentVideos: VideoSnapshotRecord[],
  historicalSnapshots: VideoSnapshotRecord[],
  bestEvidence: VideoDeepEvidence | null,
  worstEvidence: VideoDeepEvidence | null,
  nicheSearch?: NicheSearchContext | null,
  now: Date = new Date(),
  previousBatch?: PreviousBatchReference | null,
  upcomingScheduledQueue?: QueuedPublicationCandidate[]
): PrecomputedSampleFacts {
  const byId = new Map<string, VideoSnapshotRecord>();
  for (const v of [...historicalSnapshots, ...recentVideos]) {
    const prev = byId.get(v.tiktokVideoId);
    if (!prev || v.views > prev.views) byId.set(v.tiktokVideoId, v);
  }
  const cohort = Array.from(byId.values());
  const active = recentVideos.length > 0 ? recentVideos : cohort.slice(0, 5);

  const cohortViews = (cohort.length >= active.length ? cohort : active).map((v) => v.views);
  const percentiles = computeCohortPercentiles(cohortViews);

  const viewsList = active.map((v) => v.views);
  const medianViews = percentiles.p50 || computeMedian(viewsList);
  const minViews = viewsList.length > 0 ? Math.min(...viewsList) : 0;
  const maxViews = viewsList.length > 0 ? Math.max(...viewsList) : 0;

  const velocitySignals = buildVelocityAndTractionSignals({
    recentVideos: active,
    cohortSnapshots: cohort,
    now,
  });

  const cadenceAudit = computePostingCadenceAndRobotRisk(
    cohort.length >= active.length ? cohort : active,
    -4
  );

  // Ventana de edad dominante en los reels recientes
  const ageCounts: Record<AgeWindow, number> = { '6h': 0, '24h': 0, '72h': 0, '7d': 0 };
  for (const v of active) {
    const { ageWindow } = classifyAgeWindow(v.publishedAt, now);
    ageCounts[ageWindow]++;
  }
  const dominantAgeWindow = (Object.entries(ageCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ||
    '72h') as AgeWindow;

  const engRates = active.map((v) => {
    const denom = Math.max(v.views, 1);
    return ((v.likes + v.comments + v.shares + v.saves) / denom) * 100;
  });
  const shareRates = active.map((v) => (v.shares / Math.max(v.views, 1)) * 100);
  const commentRates = active.map((v) => (v.comments / Math.max(v.views, 1)) * 100);

  const totalComments = active.reduce((s, v) => s + v.comments, 0);
  const totalShares = active.reduce((s, v) => s + v.shares, 0);
  const totalSaves = active.reduce((s, v) => s + v.saves, 0);

  const hasTranscript =
    (bestEvidence?.transcriptSegments?.length || 0) > 0 ||
    (worstEvidence?.transcriptSegments?.length || 0) > 0;
  const hasCommentsText =
    (bestEvidence?.topComments?.length || 0) > 0 ||
    (worstEvidence?.topComments?.length || 0) > 0;

  const allCommentsText = [
    ...(bestEvidence?.topComments || []),
    ...(worstEvidence?.topComments || []),
  ].map((c) => c.text);
  const hasPackagingFrictionInComments = allCommentsText.some((t) =>
    /cortad[oa]|tapa|no se (ve|lee)|abajo|subt[ií]tulo|letra chica/i.test(t)
  );

  // Caída severa vs P25 en el video más reciente maduro (>6h)
  const latestMature = active.find((v) => classifyAgeWindow(v.publishedAt, now).ageHours >= 6);
  const hasSevereDropVsP25 = Boolean(
    latestMature && percentiles.p25 > 0 && latestMature.views < percentiles.p25 * 0.55
  );

  // Señal de demanda del nicho (/free/tiktok/search)
  const engRefPct = Number(computeMedian(engRates).toFixed(2));
  const shareRefPct = Number(computeMedian(shareRates).toFixed(3));
  const commRefPct = Number(computeMedian(commentRates).toFixed(3));
  let nicheDemandSignal: CohortStats['niche_search_signal'] = {
    query_used: nicheSearch?.queryUsed || '',
    demand_verdict: 'unverified',
    reference_median_views: 0,
    diagnosis: `Cruce externo pendiente — análisis interno de audiencia: engagement mediano ${engRefPct}% (${
      engRefPct >= 4 ? 'en rango sano 4–8%' : 'bajo el rango sano 4–8%'
    }), Share/View ${shareRefPct}% y Comment/View ${commRefPct}%.`,
  };

  if (nicheSearch && nicheSearch.results.length > 0) {
    const searchMedian = computeMedian(nicheSearch.results.map((r) => r.views));
    let verdict: 'hot_topic' | 'steady_topic' | 'cold_topic' = 'steady_topic';
    let diag = `Demanda activa en TikTok para "${nicheSearch.queryUsed}" (mediana externa: ${Math.round(
      searchMedian
    ).toLocaleString()} vistas).`;

    if (searchMedian >= Math.max(percentiles.p75 * 2, 25000)) {
      verdict = 'hot_topic';
      diag = `Tema con alta tracción externa en /free/tiktok/search (mediana ${Math.round(
        searchMedian
      ).toLocaleString()} vistas >> P75 propio): si un clip cae aquí, apunta a empaque/gancho y no a tema frío.`;
    } else if (searchMedian < Math.max(percentiles.p25, 1500)) {
      verdict = 'cold_topic';
      diag = `Baja tracción reciente en /free/tiktok/search para "${nicheSearch.queryUsed}" (mediana ${Math.round(
        searchMedian
      ).toLocaleString()} vistas): posible techo de demanda temática ("tema frío").`;
    }
    nicheDemandSignal = {
      query_used: nicheSearch.queryUsed,
      demand_verdict: verdict,
      reference_median_views: Math.round(searchMedian),
      diagnosis: diag,
    };
  }

  const isTruncated = active.length < 5 || cohort.length < 5;
  const hasSevereScarcity =
    (totalComments < 3 && totalShares < 3) || (!hasTranscript && !hasCommentsText);

  let scarcityNote = 'Señales secundarias adecuadas (comentarios, compartidos y texto disponibles).';
  if (totalComments < 3 && totalShares < 3 && totalSaves < 3) {
    scarcityNote =
      'Alta escasez de señales secundarias: interacciones dominadas casi solo por likes (pocos comentarios/compartidos/guardados).';
  } else if (!hasTranscript && !hasCommentsText) {
    scarcityNote =
      'Sin transcripción hablada ni comentarios de texto; diagnóstico acotado a velocidad, percentiles y captions.';
  } else if (!hasTranscript) {
    scarcityNote =
      'Sin transcripción hablada; cruce realizado entre velocidad de cohorte, búsqueda y comentarios.';
  }

  const timestamps = active
    .map((v) => (v.publishedAt ? new Date(v.publishedAt).getTime() : NaN))
    .filter((t) => !isNaN(t));
  let timeWindowLabel = `Ventana dominante ${dominantAgeWindow} (${active.length} reels activos / ${cohort.length} en cohorte)`;
  if (timestamps.length >= 2) {
    const spanDays = Math.max(
      1,
      Math.round((Math.max(...timestamps) - Math.min(...timestamps)) / 86_400_000)
    );
    timeWindowLabel = `Últimos ${spanDays} día(s) · ventana dominante ${dominantAgeWindow} (${active.length} en monitor / ${cohort.length} en BD)`;
  }

  const buckets = Array.from(
    new Set(active.map((v) => classifyDurationBucket(v.durationSec)))
  );

  const certaintyCap: 'low' | 'medium' =
    active.length < 4 || isTruncated || hasSevereScarcity ? 'low' : 'medium';

  const accountStage = diagnoseAccountStage({
    percentiles,
    hasSevereDropVsP25,
    robotRiskLevel: cadenceAudit.robot_like_risk_level,
  });

  const batchMemory = computeBatchMemoryComparison({
    currentP50: percentiles.p50,
    previousReport: previousBatch || null,
  });

  const scheduledQueueAudit = auditUpcomingScheduledQueue(upcomingScheduledQueue || [], -4);

  return {
    sampleSize: active.length,
    cohortTotalSize: cohort.length,
    isTruncated,
    dominantAgeWindow,
    timeWindowLabel,
    medianViews,
    minViews,
    maxViews,
    percentiles,
    velocitySignals,
    cadenceAudit,
    accountStage,
    batchMemory,
    scheduledQueueAudit,
    nicheDemandSignal,
    hasSevereDropVsP25,
    hasPackagingFrictionInComments,
    medianEngagementPct: Number(computeMedian(engRates).toFixed(2)),
    medianSharePerViewPct: Number(computeMedian(shareRates).toFixed(3)),
    medianCommentPerViewPct: Number(computeMedian(commentRates).toFixed(3)),
    secondarySignalsScarcity: scarcityNote,
    hasSevereScarcity,
    cohortsCompared: buckets,
    certaintyCap,
  };
}

export function compactEvidenceForPrompt(evidence: VideoDeepEvidence | null): Record<string, any> | null {
  if (!evidence) return null;
  const { role, video, transcriptSegments, topComments } = evidence;

  const hook0to3s = transcriptSegments
    .filter((s) => s.startMs < 3500)
    .map((s) => `[${(s.startMs / 1000).toFixed(1)}s-${(s.endMs / 1000).toFixed(1)}s] ${s.text}`)
    .join(' ');

  const body3to15s = transcriptSegments
    .filter((s) => s.startMs >= 3500 && s.startMs < 15500)
    .map((s) => `[${(s.startMs / 1000).toFixed(1)}s] ${s.text}`)
    .join(' ')
    .slice(0, 360);

  const closing15sPlus = transcriptSegments
    .filter((s) => s.startMs >= 15500)
    .map((s) => `[${(s.startMs / 1000).toFixed(1)}s] ${s.text}`)
    .join(' ')
    .slice(0, 280);

  const totalWords = transcriptSegments
    .map((s) => s.text.split(/\s+/).filter(Boolean).length)
    .reduce((a, b) => a + b, 0);
  const wordsPerSec =
    video.durationSec > 0 ? Number((totalWords / video.durationSec).toFixed(2)) : null;

  const frictionRegex = /\?|no se (ve|entiende|escucha)|cortad[oa]|tapa|lento|qué|como|cómo|cuál|falta/i;
  const rankedComments = [...topComments]
    .sort((a, b) => {
      const aSignal = frictionRegex.test(a.text) ? 1 : 0;
      const bSignal = frictionRegex.test(b.text) ? 1 : 0;
      if (aSignal !== bSignal) return bSignal - aSignal;
      return b.likes - a.likes;
    })
    .slice(0, 12)
    .map((c) => ({
      likes: c.likes,
      is_question_or_friction: frictionRegex.test(c.text),
      text: c.text.slice(0, 160),
    }));

  const denom = Math.max(video.views, 1);

  return {
    role,
    tiktok_video_id: video.tiktokVideoId,
    duration_sec: video.durationSec,
    duration_bucket: classifyDurationBucket(video.durationSec),
    published_at: video.publishedAt,
    caption: video.caption.slice(0, 220),
    metrics: {
      views: video.views,
      likes: video.likes,
      comments: video.comments,
      shares: video.shares,
      saves: video.saves,
      engagement_pct: Number((((video.likes + video.comments + video.shares + vSaves(video)) / denom) * 100).toFixed(2)),
      share_per_view_pct: Number(((video.shares / denom) * 100).toFixed(3)),
      comment_per_view_pct: Number(((video.comments / denom) * 100).toFixed(3)),
    },
    transcript_windowed: {
      hook_0_3s: hook0to3s || '(sin voz detectada en 0-3s)',
      development_3_15s: body3to15s || '(sin voz detectada en 3-15s)',
      closing_15s_plus: closing15sPlus || '(sin tramo >15s)',
      inferred_words_per_sec: wordsPerSec,
    },
    prioritized_comments: rankedComments,
  };
}

function vSaves(v: VideoSnapshotRecord): number {
  return Number(v.saves) || 0;
}

/**
 * Guardrails deterministas post-IA:
 * 1. Siempre ancla `cohort_stats.percentiles` y `forecast_next_post_range` a los percentiles reales P25/P50/P75/P90 (jamás un número fijo inventado).
 * 2. Degrada `high` -> `medium` sin telemetría privada verificada, y a `low` si `certaintyCap === 'low'`.
 * 3. Fuerza `batch_plan.batch_size_pieces` en el rango [6, 10] y 1 sola variable aislada.
 * 4. Fuerza `publish_gate = 'needs_review'` si hay truncamiento, `confidence === 'low'`, fricción de safe-zone o caída severa vs. P25.
 */
export function enforceEpistemicGuardrails(
  raw: unknown,
  facts: PrecomputedSampleFacts,
  hasPrivateTelemetry = false
): GrowthAuditOutput {
  const parsed = GrowthAuditOutputSchema.parse(raw);

  const clampConfidence = (c: ConfidenceLevel): ConfidenceLevel => {
    let next = c;
    if (!hasPrivateTelemetry && next === 'high') {
      next = 'medium';
    }
    if (facts.certaintyCap === 'low' && next === 'medium') {
      next = 'low';
    }
    return next;
  };

  const sanitizeCausalClaims = (text: string): string =>
    text.replace(/(^|\s)caus[oó](?=\s|[.,;:!?]|$)/gi, '$1se asocia como señal observada con');

  const finalConfidence = clampConfidence(parsed.confidence);
  const isTruncated = parsed.sample_audit.is_truncated || facts.isTruncated;

  const mustReview =
    finalConfidence === 'low' ||
    isTruncated ||
    facts.hasPackagingFrictionInComments ||
    facts.hasSevereDropVsP25;

  const finalGate = mustReview ? 'needs_review' : parsed.publish_gate;
  const gateReason = mustReview
    ? [
        isTruncated ? 'muestra truncada (<5 reels)' : '',
        finalConfidence === 'low' ? 'confianza baja' : '',
        facts.hasPackagingFrictionInComments ? 'alerta de safe-zone en comentarios' : '',
        facts.hasSevereDropVsP25 ? 'caída severa frente a P25 en publicación reciente' : '',
      ]
        .filter(Boolean)
        .join(', ') || 'Requiere revisión humana preventiva'
    : parsed.batch_plan.gate_reason;

  const safeBatchSize = Math.max(6, Math.min(10, Math.round(parsed.batch_plan.batch_size_pieces || 6)));

  const defaultTelemetryMissing = hasPrivateTelemetry
    ? []
    : [
        'Curva privada de retención segundo a segundo (% en 3s y average watch time de TikTok Analytics).',
        'Distribución de fuentes de tráfico (For You vs. Perfil vs. Búsqueda).',
      ];

  const mergedMissingTelemetry = Array.from(
    new Set([
      ...parsed.missing_private_telemetry,
      ...parsed.missing_data_for_higher_certainty,
      ...defaultTelemetryMissing,
    ])
  );

  const explicitLimits = Array.from(
    new Set([
      ...parsed.observed_facts.explicit_limits,
      ...(hasPrivateTelemetry
        ? []
        : ['Sin telemetría privada de TikTok Analytics: retención interna, watch time y tráfico se tratan exclusivamente como hypothesis.']),
    ])
  );

  // Asegurar que forecast_next_post_range sea siempre un rango no degenerado basado en P25-P50-P75-P90 reales
  const p = facts.percentiles;

  return {
    ...parsed,
    executive_verdict: sanitizeCausalClaims(parsed.executive_verdict),
    confidence: finalConfidence,
    publish_gate: finalGate,
    cohort_stats: {
      sample_size: facts.sampleSize,
      is_truncated: isTruncated,
      age_window: facts.dominantAgeWindow,
      time_window_label: facts.timeWindowLabel,
      secondary_signals_scarcity: facts.secondarySignalsScarcity,
      certainty_cap: facts.certaintyCap,
      percentiles: p,
      forecast_next_post_range: {
        low_p25: p.p25,
        median_p50: p.p50,
        high_p75: Math.max(p.p75, p.p50),
        stretch_p90: Math.max(p.p90, p.p75),
        horizon_window: parsed.cohort_stats.forecast_next_post_range.horizon_window || '72h',
        velocity_note: sanitizeCausalClaims(
          parsed.cohort_stats.forecast_next_post_range.velocity_note
        ),
      },
      niche_search_signal:
        facts.nicheDemandSignal.demand_verdict !== 'unverified'
          ? facts.nicheDemandSignal
          : parsed.cohort_stats.niche_search_signal,
      posting_cadence_audit: facts.cadenceAudit,
    },
    velocity_signals:
      facts.velocitySignals.length > 0 ? facts.velocitySignals : parsed.velocity_signals,
    sample_audit: {
      ...parsed.sample_audit,
      sample_size: facts.sampleSize,
      is_truncated: isTruncated,
      certainty_cap: facts.certaintyCap,
    },
    observed_facts: {
      ...parsed.observed_facts,
      median_views: facts.medianViews,
      views_range: { min: facts.minViews, max: facts.maxViews },
      explicit_limits: explicitLimits,
    },
    hypotheses: parsed.hypotheses.slice(0, 3).map((h) => ({
      ...h,
      statement: sanitizeCausalClaims(h.statement),
      confidence: clampConfidence(h.confidence),
    })),
    batch_plan: {
      ...parsed.batch_plan,
      batch_size_pieces: safeBatchSize,
      account_stage: parsed.batch_plan.account_stage || facts.accountStage,
      decision_rules:
        parsed.batch_plan.decision_rules ||
        buildBatchDecisionRules({
          batchSize: safeBatchSize,
          percentiles: p,
          currentAxis: parsed.batch_plan.single_variable_test.variable_axis,
        }),
      piece_recipe:
        parsed.batch_plan.piece_recipe && parsed.batch_plan.piece_recipe.length > 0
          ? parsed.batch_plan.piece_recipe
          : buildBatchPieceRecipe({
              batchSize: safeBatchSize,
              variableAxis: parsed.batch_plan.single_variable_test.variable_axis,
              velocitySignals: facts.velocitySignals,
            }),
      batch_memory: facts.batchMemory,
      scheduled_queue_audit: facts.scheduledQueueAudit,
      publish_gate: finalGate,
      gate_reason: gateReason,
    },
    do_not_change:
      parsed.batch_plan.keep_constant.length > 0
        ? parsed.batch_plan.keep_constant
        : parsed.do_not_change,
    missing_private_telemetry: mergedMissingTelemetry,
    missing_data_for_higher_certainty: mergedMissingTelemetry,
  };
}

export function buildDeterministicFallbackAudit(
  input: GrowthAuditInput,
  facts: PrecomputedSampleFacts,
  reasonNote?: string
): GrowthAuditOutput {
  const best = input.bestEvidence?.video || input.recentVideos[0] || null;
  const worst =
    input.worstEvidence?.video ||
    (input.recentVideos.length > 1 ? input.recentVideos[input.recentVideos.length - 1] : null);

  const safeMed = Math.max(facts.medianViews, 1);
  const cohortAnomalies = [];
  if (best) {
    cohortAnomalies.push({
      tiktok_video_id: best.tiktokVideoId,
      role: 'BEST' as const,
      views: best.views,
      deviation_vs_cohort_pct: Number((((best.views - facts.medianViews) / safeMed) * 100).toFixed(1)),
      duration_bucket: classifyDurationBucket(best.durationSec),
      note: `Outlier superior (${best.views.toLocaleString()} vistas).`,
    });
  }
  if (worst && worst.tiktokVideoId !== best?.tiktokVideoId) {
    cohortAnomalies.push({
      tiktok_video_id: worst.tiktokVideoId,
      role: 'WORST' as const,
      views: worst.views,
      deviation_vs_cohort_pct: Number((((worst.views - facts.medianViews) / safeMed) * 100).toFixed(1)),
      duration_bucket: classifyDurationBucket(worst.durationSec),
      note: `Extremo inferior (${worst.views.toLocaleString()} vistas).`,
    });
  }

  const bestHookRaw =
    input.bestEvidence?.transcriptSegments
      ?.filter((s) => s.startMs < 3500)
      .map((s) => s.text)
      .join(' ')
      .trim() || '';
  const worstHookRaw =
    input.worstEvidence?.transcriptSegments
      ?.filter((s) => s.startMs < 3500)
      .map((s) => s.text)
      .join(' ')
      .trim() || '';

  const bestCaptionOpening =
    best?.caption?.replace(/#[\p{L}\p{N}_]+/gu, '').trim().slice(0, 90) ||
    (best ? `video ganador (${best.views.toLocaleString()} vistas, ${best.durationSec || 24}s)` : 'sin video');
  const worstCaptionOpening =
    worst?.caption?.replace(/#[\p{L}\p{N}_]+/gu, '').trim().slice(0, 90) ||
    (worst ? `video con menor alcance (${worst.views.toLocaleString()} vistas, ${worst.durationSec || 24}s)` : 'sin video');

  const bestSig = best
    ? facts.velocitySignals.find((s) => s.tiktok_video_id === best.tiktokVideoId)
    : undefined;
  const worstSig = worst
    ? facts.velocitySignals.find((s) => s.tiktok_video_id === worst.tiktokVideoId)
    : undefined;

  const extractTags = (text?: string) =>
    Array.from(new Set((text || '').match(/#[\p{L}\p{N}_]+/gu) || [])).map((t) =>
      t.toLowerCase()
    );
  const bestTags = extractTags(best?.caption);
  const worstTags = extractTags(worst?.caption);
  const winningOnlyTags = bestTags.filter((t) => !worstTags.includes(t)).slice(0, 4);

  const velList = facts.velocitySignals.map((s) => s.views_per_hour);
  const medVel = velList.length > 0 ? computeMedian(velList) : 0;
  const topVel = bestSig?.views_per_hour ?? (velList.length > 0 ? Math.max(...velList) : 0);
  const lowVel = worstSig?.views_per_hour ?? (velList.length > 0 ? Math.min(...velList) : 0);
  const velMultiple = medVel > 0 ? (topVel / medVel).toFixed(1) : '1.0';

  const engagementBenchmarkNote =
    facts.medianEngagementPct >= 6
      ? `Engagement mediano sólido (${facts.medianEngagementPct}% ≥ 6% referencia TikTok).`
      : facts.medianEngagementPct >= 4
      ? `Engagement mediano aceptable (${facts.medianEngagementPct}% dentro de 4–6%).`
      : `Engagement mediano bajo (${facts.medianEngagementPct}% vs. 4–8% sano en TikTok): la audiencia no está reaccionando ni compartiendo lo suficiente.`;

  const hookDiagnosisText =
    bestHookRaw || worstHookRaw
      ? `Contraste 0-3s (audio): outlier abre con "${bestHookRaw || bestCaptionOpening}" (${best?.durationSec || 0}s, ${topVel} v/h) frente al extremo bajo con "${worstHookRaw || worstCaptionOpening}" (${worst?.durationSec || 0}s, ${lowVel} v/h).`
      : `Sin pista de voz transcrita — contraste real por promesa visual/copy y ritmo: el ganador "${bestCaptionOpening}" (${best?.durationSec || 0}s · ${topVel} v/h · ${bestSig?.engagement_rate_pct ?? 0}% eng) superó al extremo bajo "${worstCaptionOpening}" (${worst?.durationSec || 0}s · ${lowVel} v/h · ${worstSig?.engagement_rate_pct ?? 0}% eng).${
          best && worst && best.durationSec > 0 && worst.durationSec > 0 && best.durationSec !== worst.durationSec
            ? ` Diferencia de duración: ${best.durationSec}s vs ${worst.durationSec}s.`
            : ''
        }`;

  const nicheDiagnosisEnhanced =
    facts.nicheDemandSignal.demand_verdict !== 'unverified'
      ? `${facts.nicheDemandSignal.diagnosis} ${engagementBenchmarkNote}`
      : `${engagementBenchmarkNote} Ratios medianos reales — Share/View: ${facts.medianSharePerViewPct}% · Comment/View: ${facts.medianCommentPerViewPct}%.${
          winningOnlyTags.length > 0
            ? ` Hashtags presentes solo en el outlier superior: ${winningOnlyTags.join(', ')}.`
            : ' Todos los videos comparten los mismos hashtags: variar 2–3 hashtags de nicho ayuda a medir qué ángulo empuja más tráfico.'
        }`;

  const velocityNoteEnhanced = `Ritmo en ventana ${facts.dominantAgeWindow} — Mejor: ${topVel} vistas/h (${velMultiple}× vs mediana) · Mediana P50: ${medVel} vistas/h · Peor: ${lowVel} vistas/h. ${
    facts.velocitySignals.filter((s) => s.status === 'repackage_candidate').length
  } candidato(s) a re-empaque y ${
    facts.velocitySignals.filter((s) => s.status === 'outlier_winner').length
  } outlier(s) ganador(es).`;

  const bestHook = bestHookRaw || bestCaptionOpening;
  const worstHook = worstHookRaw || worstCaptionOpening;

  const repackageCount = facts.velocitySignals.filter(
    (s) => s.status === 'repackage_candidate'
  ).length;
  const outlierCount = facts.velocitySignals.filter((s) => s.status === 'outlier_winner').length;
  const p = facts.percentiles;

  // Selección dinámica de la ÚNICA variable experimental con mayor respaldo real en la cohorte
  let singleAxis: 'HOOK' | 'PACKAGING_SAFE_ZONE' | 'DURATION' | 'CTA' | 'TOPIC_ANGLE' = 'HOOK';
  let singleChange =
    `Abrir en 0.0s replicando la estructura directa de "${bestCaptionOpening.slice(0, 65)}" (${topVel} vistas/h vs ${lowVel} vistas/h en el extremo bajo), eliminando introducciones previas.`;
  let recommendedHookModel =
    bestHookRaw && bestHookRaw.length >= 12
      ? bestHookRaw.slice(0, 95)
      : best?.caption?.replace(/#[\p{L}\p{N}_]+/gu, '').trim().slice(0, 90) ||
        'Entrar directo con la idea principal en el primer segundo (sin saludo)';

  const hasClearDurationGap = Boolean(
    best &&
      worst &&
      best.durationSec > 0 &&
      worst.durationSec > 0 &&
      Math.abs(best.durationSec - worst.durationSec) >= 12 &&
      Math.max(best.durationSec, worst.durationSec) /
        Math.max(1, Math.min(best.durationSec, worst.durationSec)) >=
        1.4
  );

  const bestIsGenericId = !best?.caption?.replace(/#[\p{L}\p{N}_]+/gu, '').trim();
  const bestLabelHuman = bestHookRaw
    ? `"${bestHookRaw.slice(0, 80)}"`
    : !bestIsGenericId
    ? `"${bestCaptionOpening}"`
    : `tu video con más alcance (${best?.views?.toLocaleString() || 0} vistas, ${topVel} v/h)`;
  const worstIsGenericId = !worst?.caption?.replace(/#[\p{L}\p{N}_]+/gu, '').trim();
  const worstLabelHuman = worstHookRaw
    ? `"${worstHookRaw.slice(0, 80)}"`
    : !worstIsGenericId
    ? `"${worstCaptionOpening}"`
    : `tu video con menos alcance (${worst?.views?.toLocaleString() || 0} vistas, ${lowVel} v/h)`;

  if (facts.hasPackagingFrictionInComments) {
    singleAxis = 'PACKAGING_SAFE_ZONE';
    singleChange =
      'Reubicar subtítulos y textos quemados al tercio central, respetando márgenes seguros (220px inferior y 90px derecho) para resolver la fricción reportada en comentarios.';
  } else if (facts.nicheDemandSignal.demand_verdict === 'cold_topic') {
    singleAxis = 'TOPIC_ANGLE';
    singleChange = `El tema/hashtag "${facts.nicheDemandSignal.query_used}" tiene baja demanda actual en TikTok (mediana externa: ${facts.nicheDemandSignal.reference_median_views.toLocaleString()} vistas). En este lote, cambia el ángulo y los 2–3 hashtags secundarios hacia búsquedas más amplias del mismo nicho (manteniendo los obligatorios de campaña).`;
    recommendedHookModel = `Probar 3 sub-ángulos con mayor búsqueda que "${facts.nicheDemandSignal.query_used}" (ej. problema cotidiano, error común o noticia reciente del nicho).`;
  } else if (hasClearDurationGap && best && worst) {
    singleAxis = 'DURATION';
    singleChange = `Ajustar la duración del lote hacia el rango del outlier ganador (~${best.durationSec}s, ${topVel} v/h) frente al extremo bajo (~${worst.durationSec}s, ${lowVel} v/h), manteniendo el mismo estilo de hook y edición.`;
  } else if (facts.cadenceAudit.repeated_caption_ratio_pct >= 30) {
    singleAxis = 'TOPIC_ANGLE';
    singleChange = `Romper la repetición de copy (${facts.cadenceAudit.repeated_caption_ratio_pct}% captions similares): variar la primera línea y el ángulo temático en cada pieza del lote, dejando los hashtags obligatorios de campaña fijos al final.`;
  } else if (
    facts.medianEngagementPct < 3.5 &&
    facts.medianCommentPerViewPct < 0.25 &&
    facts.medianViews > 0
  ) {
    singleAxis = 'CTA';
    singleChange = `Mantener duración y apertura actual pero añadir 1 pregunta cerrada A/B en los últimos 3s y en la primera línea del copy para subir el engagement mediano actual (${facts.medianEngagementPct}%) y Comment/View (${facts.medianCommentPerViewPct}%).`;
    recommendedHookModel = `¿Tú qué harías en este caso: A o B? ${!bestIsGenericId ? bestCaptionOpening.slice(0, 60) : ''}`.trim();
  }

  // Si la memoria entre lotes detecta REGRESIÓN (<= -10% vs lote anterior) con esa misma variable, pivotar automáticamente
  if (
    facts.batchMemory.verdict === 'REGRESSED_PIVOT' &&
    facts.batchMemory.previous_variable_axis === singleAxis
  ) {
    if (singleAxis === 'HOOK') {
      singleAxis = hasClearDurationGap ? 'DURATION' : 'PACKAGING_SAFE_ZONE';
      singleChange = `Pivote por memoria de lote (HOOK retrocedió ${facts.batchMemory.p50_delta_pct}%): mantener apertura limpia y aislar ahora ${singleAxis} durante las próximas 6 piezas.`;
    } else {
      singleAxis = 'HOOK';
      singleChange = `Pivote por memoria de lote (${facts.batchMemory.previous_variable_axis} retrocedió ${facts.batchMemory.p50_delta_pct}%): volver al eje HOOK replicando la apertura directa de "${bestCaptionOpening.slice(0, 60)}".`;
    }
  }

  const keepConstant = [
    singleAxis === 'DURATION'
      ? `Mantener el mismo estilo de apertura y tema durante las próximas 6 piezas (solo varía la duración hacia ~${best?.durationSec || 24}s).`
      : `Duración fija en bucket dominante (${facts.cohortsCompared[0] || 'mid_16_35s'}) durante las próximas 6 piezas.`,
    facts.cadenceAudit.robot_like_risk_level === 'low'
      ? `Mantener cadencia saludable (~cada ${facts.cadenceAudit.median_gap_hours}h) priorizando ${facts.cadenceAudit.best_performing_hour_utc4} UTC-4 con jitter de ±15–30 min.`
      : `Aplicar jitter humano (±15–45 min) y espaciar >= 3–4h para reducir riesgo anti-bot (${facts.cadenceAudit.robot_like_risk_level.toUpperCase()}).`,
    'Conservar los hashtags obligatorios de campaña fijos para aislar el resultado experimental.',
  ];

  const bottleneckSummary =
    singleAxis === 'PACKAGING_SAFE_ZONE'
      ? 'problemas de lectura/texto tapado en pantalla reportados en comentarios'
      : singleAxis === 'TOPIC_ANGLE' && facts.nicheDemandSignal.demand_verdict === 'cold_topic'
      ? `baja demanda actual en el tema/hashtag "${facts.nicheDemandSignal.query_used}" (tema frío)`
      : singleAxis === 'TOPIC_ANGLE'
      ? `repetición de copys/ángulos (${facts.cadenceAudit.repeated_caption_ratio_pct}% similares)`
      : singleAxis === 'DURATION' && best && worst
      ? `brecha clara de duración (${best.durationSec}s en el ganador vs ${worst.durationSec}s en el extremo bajo)`
      : singleAxis === 'CTA'
      ? `baja interacción relativa (${facts.medianEngagementPct}% engagement vs meta 4–8%)`
      : 'diferencia de velocidad en las primeras horas (los mejores videos despegan más rápido)';

  return enforceEpistemicGuardrails(
    {
      executive_verdict: `Pronóstico para el próximo video (72h): rango ${p.p25.toLocaleString()} – ${p.p50.toLocaleString()} – ${p.p75.toLocaleString()} vistas (techo ${p.p90.toLocaleString()}). En ${facts.sampleSize} video(s) analizados (${outlierCount} destacado(s), ${repackageCount} candidato(s) a re-empaque), el cuello de botella principal está en: ${bottleneckSummary}.`,
      confidence: facts.certaintyCap,
      publish_gate: 'needs_review',
      cohort_stats: {
        sample_size: facts.sampleSize,
        is_truncated: facts.isTruncated,
        age_window: facts.dominantAgeWindow,
        time_window_label: facts.timeWindowLabel,
        secondary_signals_scarcity: facts.secondarySignalsScarcity,
        certainty_cap: facts.certaintyCap,
        percentiles: p,
        forecast_next_post_range: {
          low_p25: p.p25,
          median_p50: p.p50,
          high_p75: p.p75,
          stretch_p90: p.p90,
          horizon_window: '72h',
          velocity_note: velocityNoteEnhanced,
        },
        niche_search_signal:
          facts.nicheDemandSignal.demand_verdict !== 'unverified'
            ? facts.nicheDemandSignal
            : {
                query_used: winningOnlyTags[0] || input.accountHandle,
                demand_verdict: 'unverified',
                reference_median_views: 0,
                diagnosis: nicheDiagnosisEnhanced,
              },
        posting_cadence_audit: facts.cadenceAudit,
      },
      velocity_signals: facts.velocitySignals,
      sample_audit: {
        sample_size: facts.sampleSize,
        is_truncated: facts.isTruncated,
        time_window: facts.timeWindowLabel,
        secondary_signals_scarcity: facts.secondarySignalsScarcity,
        cohorts_compared: facts.cohortsCompared,
        certainty_cap: facts.certaintyCap,
      },
      observed_facts: {
        median_views: facts.medianViews,
        views_range: { min: facts.minViews, max: facts.maxViews },
        reach_metrics_summary: `P25: ${p.p25.toLocaleString()} · P50: ${p.p50.toLocaleString()} · P75: ${p.p75.toLocaleString()} · P90: ${p.p90.toLocaleString()} vistas (${facts.timeWindowLabel}).`,
        relative_interaction_summary: `Mediana engagement: ${facts.medianEngagementPct}% | Share/View: ${facts.medianSharePerViewPct}% | Comment/View: ${facts.medianCommentPerViewPct}%.`,
        cohort_anomalies: cohortAnomalies,
        explicit_limits: [
          'Pronóstico expresado estrictamente en percentiles de cohorte pública (nunca valor puntual).',
          ...(reasonNote ? [reasonNote] : []),
        ],
      },
      layer_diagnosis: {
        packaging_and_safe_zone: facts.hasPackagingFrictionInComments
          ? 'Señal de fricción visual en comentarios: texto inferior/lateral pisado por la interfaz de TikTok.'
          : 'Sin quejas explícitas de recorte en comentarios; verificar margen inferior (≥220px) y contraste de subtítulos antes de subir.',
        hook_and_script: hookDiagnosisText,
        conversation_and_audience: nicheDiagnosisEnhanced,
      },
      hypotheses: [
        {
          id: 'H1',
          statement:
            singleAxis === 'PACKAGING_SAFE_ZONE'
              ? 'Tu problema principal es de lectura/empaque: la gente reporta texto tapado o cortado por la interfaz de TikTok. Despejar la zona segura (220px abajo, 90px derecha) debería frenar abandonos tempranos.'
              : singleAxis === 'TOPIC_ANGLE' && facts.nicheDemandSignal.demand_verdict === 'cold_topic'
              ? `Techo de demanda temática: "${facts.nicheDemandSignal.query_used}" tiene poco alcance general ahora (mediana externa ${facts.nicheDemandSignal.reference_median_views.toLocaleString()} vistas). Antes de optimizar edición, conviene ampliar el ángulo del tema.`
              : singleAxis === 'TOPIC_ANGLE'
              ? `Desgaste por repetición (${facts.cadenceAudit.repeated_caption_ratio_pct}% copys similares): variar el ángulo y primera línea en cada video debería reactivar distribución nueva.`
              : singleAxis === 'DURATION' && best && worst
              ? `Diferencia clara de duración: tus videos de ~${best.durationSec}s rinden a ${topVel} vistas/h frente a ~${worst.durationSec}s (${lowVel} vistas/h). Acercar todo el lote a ~${best.durationSec}s debería subir tu mediana.`
              : singleAxis === 'CTA'
              ? `Alcance sin conversación: el engagement mediano está en ${facts.medianEngagementPct}% (meta sana 4–8%). Pedir 1 respuesta simple A/B al final debería generar más comentarios y empuje algorítmico.`
              : `Diferencia de arranque (${topVel} vs ${lowVel} vistas/h): los primeros 3 segundos determinan si el video entra a más audiencia o se frena pronto.`,
          confidence: facts.certaintyCap,
          supporting_evidence: [
            `Mejor video: ${bestLabelHuman} — ${best?.views?.toLocaleString() || 0} vistas (${topVel} v/h, ${bestSig?.engagement_rate_pct ?? 0}% eng).`,
            `Peor video: ${worstLabelHuman} — ${worst?.views?.toLocaleString() || 0} vistas (${lowVel} v/h, ${worstSig?.engagement_rate_pct ?? 0}% eng).`,
            facts.nicheDemandSignal.diagnosis,
          ],
          falsifiable_test:
            singleAxis === 'TOPIC_ANGLE' && facts.nicheDemandSignal.demand_verdict === 'cold_topic'
              ? `En los próximos 6 videos, cambia el tema/hashtags secundarios hacia 2–3 búsquedas más amplias del nicho (manteniendo duración ~${best?.durationSec || 24}s). Éxito si al menos 4 de 6 superan ${p.p50.toLocaleString()} vistas en 72h.`
              : singleAxis === 'DURATION' && best
              ? `Publica 6 videos consecutivos de ~${best.durationSec}s manteniendo el mismo tipo de tema y horario. Éxito si al menos 4 de 6 superan ${p.p50.toLocaleString()} vistas en 72h.`
              : singleAxis === 'CTA'
              ? `Agrega una pregunta cerrada A/B en los últimos 3s de tus próximos 6 videos (misma duración y tema). Éxito si el engagement mediano sube por encima de 4% y al menos 4 de 6 superan ${p.p50.toLocaleString()} vistas en 72h.`
              : `Aplica solo este cambio en los próximos 6 videos dejando fijos duración y horario. Éxito si al menos 4 de 6 superan ${p.p50.toLocaleString()} vistas en 72h.`,
          target_window: '72h',
        },
        ...(repackageCount > 0
          ? [
              {
                id: 'H2',
                statement:
                  'Hipótesis de re-empaque: los clips marcados como repackage_candidate tienen validación de audiencia (share/comment altos) pero frenaron su escala por gancho inicial débil.',
                confidence: 'low' as const,
                supporting_evidence: [
                  `${repackageCount} clip(s) con ratios relativos >= P75 pero vistas <= P50.`,
                ],
                falsifiable_test:
                  'Re-grabar solo los primeros 3 segundos y portada del repackage_candidate conservando el cuerpo intacto; medir si supera P75 en 72h.',
                target_window: '72h' as const,
              },
            ]
          : []),
      ],
      batch_plan: {
        batch_size_pieces: 6,
        keep_constant: keepConstant,
        single_variable_test: {
          variable_axis: singleAxis,
          hypothesis_ref: 'H1',
          exact_change: singleChange,
          recommended_title_or_hook: recommendedHookModel,
        },
        account_stage: facts.accountStage,
        decision_rules: buildBatchDecisionRules({
          batchSize: 6,
          percentiles: p,
          currentAxis: singleAxis,
        }),
        piece_recipe: buildBatchPieceRecipe({
          batchSize: 6,
          variableAxis: singleAxis,
          velocitySignals: facts.velocitySignals,
          bestVideo: best,
        }),
        batch_memory: facts.batchMemory,
        scheduled_queue_audit: facts.scheduledQueueAudit,
        packaging_checks: [
          {
            area: 'SAFE_ZONE',
            check: facts.hasPackagingFrictionInComments
              ? 'ALERTA: Comentarios señalan texto cortado/tapado; despejar 220px inferiores y 90px derechos.'
              : 'Revisión manual requerida previa al upload: confirmar textos fuera de los 220px inferiores y 90px derechos.',
            passed_or_required: !facts.hasPackagingFrictionInComments,
          },
          {
            area: 'CONTRAST',
            check: 'Sin inspección de frame en este ciclo: validar manualmente borde/sombra oscura legible sobre fondos claros.',
            passed_or_required: true,
          },
          {
            area: 'TYPOGRAPHY',
            check:
              facts.cadenceAudit.robot_like_risk_level !== 'low'
                ? `Riesgo anti-bot ${facts.cadenceAudit.robot_like_risk_level.toUpperCase()}: evitar plantilla rígida/copy repetido (${facts.cadenceAudit.repeated_caption_ratio_pct}% repetidos) y usar jitter horario.`
                : 'Mantener 5–7 palabras por línea y variar visualmente el encuadre/primera línea entre piezas.',
            passed_or_required: facts.cadenceAudit.robot_like_risk_level === 'low',
          },
          {
            area: 'DURATION',
            check: hasClearDurationGap && best && worst
              ? `Brecha detectada: outlier ~${best.durationSec}s vs extremo bajo ~${worst.durationSec}s. Homogeneizar el lote hacia ~${best.durationSec}s.`
              : `Duración homogénea dentro de ${facts.cohortsCompared[0] || 'mid_16_35s'}.`,
            passed_or_required: !hasClearDurationGap && facts.cohortsCompared.length <= 2,
          },
        ],
        publish_gate: 'needs_review',
        gate_reason:
          facts.cadenceAudit.robot_like_risk_level === 'high'
            ? 'Riesgo anti-bot ALTO en cadencia/copy: requiere revisión humana antes de aplicar.'
            : 'Modo estadístico preventivo: confirma revisión humana de safe-zone antes de aplicar.',
      },
      do_not_change: keepConstant,
      next_batch_adjustments: [
        {
          area:
            singleAxis === 'PACKAGING_SAFE_ZONE'
              ? 'PACKAGING'
              : singleAxis === 'DURATION'
              ? 'FORMAT'
              : singleAxis === 'TOPIC_ANGLE'
              ? 'TOPIC'
              : singleAxis,
          change: singleChange,
          recommended_title_or_hook: recommendedHookModel,
        },
      ],
      missing_private_telemetry: [
        'Curva privada de retención segundo a segundo (% vivo a los 3s y watch time medio en TikTok Analytics).',
        'Desglose de fuentes de tráfico (For You vs. Perfil vs. Búsqueda).',
      ],
      missing_data_for_higher_certainty: [
        'Curva privada de retención segundo a segundo (% vivo a los 3s y watch time medio en TikTok Analytics).',
      ],
    },
    facts,
    Boolean(input.hasPrivateTelemetry)
  );
}

function extractGeminiJsonText(responseJson: any): string {
  const parts = responseJson?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  const raw = parts
    .filter((p: any) => !p?.thought && typeof p?.text === 'string')
    .map((p: any) => p.text)
    .join('\n')
    .trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return raw.slice(firstBrace, lastBrace + 1);
  }
  return raw;
}

export async function runGrowthAiAudit(
  input: GrowthAuditInput
): Promise<{ output: GrowthAuditOutput; modelUsed: string; usedFallback: boolean }> {
  const facts = precomputeSampleFacts(
    input.recentVideos,
    input.historicalSnapshots,
    input.bestEvidence,
    input.worstEvidence,
    input.nicheSearch,
    input.now || new Date(),
    input.previousBatch,
    input.upcomingScheduledQueue
  );

  const apiKey = (input.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      output: buildDeterministicFallbackAudit(
        input,
        facts,
        'Pronóstico por percentiles generado en modo estadístico determinista (configura Gemini API Key para síntesis LLM).'
      ),
      modelUsed: 'deterministic-percentile-auditor',
      usedFallback: true,
    };
  }

  const compactPayload = {
    account_handle: `@${input.accountHandle.replace(/^@/, '')}`,
    has_private_telemetry: Boolean(input.hasPrivateTelemetry),
    precomputed_cohort_and_percentiles: {
      sample_size: facts.sampleSize,
      cohort_total_size: facts.cohortTotalSize,
      is_truncated: facts.isTruncated,
      dominant_age_window: facts.dominantAgeWindow,
      percentiles: facts.percentiles,
      niche_search_signal: facts.nicheDemandSignal,
      certainty_cap: facts.certaintyCap,
    },
    crossed_velocity_signals: facts.velocitySignals,
    posting_cadence_and_robot_risk: facts.cadenceAudit,
    account_stage_diagnosis: facts.accountStage,
    previous_vs_current_batch_memory: facts.batchMemory,
    scheduled_calendar_queue_audit: facts.scheduledQueueAudit,
    detected_anomalies: input.anomalies,
    best_video_deep_evidence: compactEvidenceForPrompt(input.bestEvidence),
    worst_video_deep_evidence: compactEvidenceForPrompt(input.worstEvidence),
  };

  const preferredModel = (input.geminiModel || 'gemini-flash-lite-latest').replace(/^models\//, '');
  const candidateModels = Array.from(
    new Set([preferredModel, 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'])
  );
  const fetchImpl = input.fetchFn || fetch;

  for (const model of candidateModels) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: GROWTH_AUDITOR_SYSTEM_PROMPT }],
          },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Genera el pronóstico en percentiles (P25-P50-P75-P90), señales cruzadas y plan de lote de 1 sola variable (6-10 piezas) en JSON válido:\n${JSON.stringify(
                    compactPayload
                  )}`,
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        }),
      });

      if (!res.ok) continue;
      const json = await res.json();
      const rawJsonText = extractGeminiJsonText(json);
      if (!rawJsonText) continue;

      const parsedObj = JSON.parse(rawJsonText);
      const validated = enforceEpistemicGuardrails(
        parsedObj,
        facts,
        Boolean(input.hasPrivateTelemetry)
      );

      return {
        output: validated,
        modelUsed: model,
        usedFallback: false,
      };
    } catch {
      // Siguiente modelo de respaldo
    }
  }

  return {
    output: buildDeterministicFallbackAudit(
      input,
      facts,
      'Respaldo determinista por percentiles activado tras fallo temporal del LLM.'
    ),
    modelUsed: 'deterministic-percentile-auditor',
    usedFallback: true,
  };
}
