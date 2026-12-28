// src/lib/monid/monidTypes.ts
import { z } from 'zod';

// Cantidad máxima de reels permitida por Monid en 1 SOLA llamada gratuita a `/free/tiktok/videos` (limit <= 10)
export const MONID_VIDEOS_PER_CALL = 10;

// Cantidad objetivo de últimos videos de la cuenta que analiza el motor estadístico e IA (2 páginas × 10 + historial BD)
export const ANALYSIS_COHORT_SIZE = 20;

// Máximo estricto de tarjetas de reels mostradas en la vista de Monitor del Scraper para no saturar la UI
export const MAX_MONITOR_REELS = 5;

export type MonidTier = 'FREE' | 'PAID_CATALOG';

export type MonidRunContext =
  | 'DAILY_INGEST'
  | 'SELECTIVE_AUDIT'
  | 'NICHE_INTEL_EXPLICIT'
  | 'MANUAL_RESCAN';

export type MonidCallStatus =
  | 'OK'
  | 'RATE_LIMITED'
  | 'BLOCKED_POLICY'
  | 'DRY_RUN'
  | 'CACHED'
  | 'ERROR';

export interface MonidRuntimeConfig {
  apiKey: string;
  dryRun: boolean;
  maxPaidSpendUsd: number; // Tope por ejecución bajo demanda (ej. 0.15)
  maxWalletCapUsd: number; // Tope histórico acumulado para proteger el $1.00 (ej. 0.85)
  paidFallbackOnRateLimit: boolean; // false por defecto
  anomalyWindowN: number; // Ventana móvil desde BD histórica (ej. 10)
  anomalyThresholdPct: number; // 0.40 (±40%)
  videosPerCall: number; // 20 reels en 1 sola llamada gratuita
  maxMonitorReels: number; // 5 mostrados en UI
}

export interface MonidLedgerEntry {
  id: string;
  executed_at: string;
  utc_day: string; // YYYY-MM-DD
  utc_hour: number; // 0..23
  provider: string;
  endpoint: string;
  tier: MonidTier;
  cost_usd: number;
  http_status: number;
  monid_status: MonidCallStatus;
  dedup_key: string;
  retry_after_sec?: number | null;
  run_context: MonidRunContext;
  error_message?: string;
}

export interface MonidQuotaSnapshot {
  utcDay: string;
  utcHour: number;
  hourlyFreeUsed: number;
  hourlyFreeLimit: number; // 50
  dailyFreeUsed: number;
  dailyFreeLimit: number; // 200
  lifetimePaidSpendUsd: number;
  walletProtectedCapUsd: number; // <= 0.85 de $1.00
  rateLimitedUntilUtc: string | null;
}

export interface NormalizedTikTokProfile {
  handle: string;
  nickname: string;
  bio: string;
  avatarUrl: string;
  secUid?: string;
  followerCount: number;
  heartCount: number;
  videoCount: number;
}

export interface NormalizedTikTokVideo {
  tiktokVideoId: string;
  postUrl: string;
  caption: string;
  coverUrl: string;
  durationSec: number;
  publishedAt: string | null; // ISO
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
}

export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface TopLevelComment {
  id: string;
  author: string;
  text: string;
  likes: number;
  createdAt?: string;
}

export interface VideoSnapshotRecord extends NormalizedTikTokVideo {
  cuentaId: string;
  publicacionId?: string | null;
  snapshotDate: string; // YYYY-MM-DD UTC
  engagementRate: number;
  sourceEndpoint: string;
}

export type AnomalyDirection = 'POSITIVE_SPIKE' | 'NEGATIVE_DROP';
export type AnomalySeverity = 'MODERATE' | 'CRITICAL';

export interface VideoAnomalyRecord {
  cuentaId: string;
  tiktokVideoId: string;
  publicacionId?: string | null;
  cycleDate: string;
  direction: AnomalyDirection;
  severity: AnomalySeverity;
  videoViews: number;
  baselineMedian: number;
  baselineMean: number;
  deviationPct: number; // ej. +0.65 (+65%) o -0.48 (-48%)
  windowSize: number;
  durationBucket: 'short_0_15s' | 'mid_16_35s' | 'long_36_60s' | 'extended_60s_plus';
}

// ─── Contrato Zod: Estimación de Vistas (Percentiles) y Optimización de Lotes ─

export const ConfidenceLevelSchema = z.enum(['low', 'medium', 'high']);
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;

export const PublishGateSchema = z.enum(['auto_ok', 'needs_review']);
export type PublishGate = z.infer<typeof PublishGateSchema>;

export const AgeWindowSchema = z.enum(['6h', '24h', '72h', '7d']);
export type AgeWindow = z.infer<typeof AgeWindowSchema>;

export const VideoSignalStatusSchema = z.enum([
  'outlier_winner',
  'repackage_candidate',
  'normal',
]);
export type VideoSignalStatus = z.infer<typeof VideoSignalStatusSchema>;

export const CadenceAuditSchema = z.object({
  analyzed_posts: z.number().int().nonnegative(),
  posts_per_week: z.number().nonnegative(),
  median_gap_hours: z.number().nonnegative(),
  min_gap_hours: z.number().nonnegative(),
  max_gap_hours: z.number().nonnegative(),
  gap_std_dev_hours: z.number().nonnegative(),
  regularity_cv: z.number().nonnegative(), // < 0.15 = cadencia muy rígida/metronómica
  burst_count_under_2h: z.number().int().nonnegative(),
  exact_minute_cluster_count: z.number().int().nonnegative(),
  repeated_caption_ratio_pct: z.number().nonnegative(),
  dominant_local_hour_utc4: z.string(),
  best_performing_hour_utc4: z.string(),
  robot_like_risk_level: z.enum(['low', 'medium', 'high']),
  robot_risk_signals: z.array(z.string()).default([]),
  anti_bot_recommendations: z.array(z.string()).default([]),
});
export type CadenceAudit = z.infer<typeof CadenceAuditSchema>;

export const CohortStatsSchema = z.object({
  sample_size: z.number().int().nonnegative(),
  is_truncated: z.boolean(),
  age_window: AgeWindowSchema,
  time_window_label: z.string().min(1),
  secondary_signals_scarcity: z.string().min(1),
  certainty_cap: z.enum(['low', 'medium']),
  percentiles: z.object({
    p25: z.number().nonnegative(),
    p50: z.number().nonnegative(),
    p75: z.number().nonnegative(),
    p90: z.number().nonnegative(),
  }),
  forecast_next_post_range: z.object({
    low_p25: z.number().nonnegative(),
    median_p50: z.number().nonnegative(),
    high_p75: z.number().nonnegative(),
    stretch_p90: z.number().nonnegative(),
    horizon_window: AgeWindowSchema,
    velocity_note: z.string().min(1),
  }),
  niche_search_signal: z.object({
    query_used: z.string(),
    demand_verdict: z.enum(['hot_topic', 'steady_topic', 'cold_topic', 'unverified']),
    reference_median_views: z.number().nonnegative(),
    diagnosis: z.string(),
  }),
  posting_cadence_audit: CadenceAuditSchema.optional(),
});
export type CohortStats = z.infer<typeof CohortStatsSchema>;

export const VelocitySignalItemSchema = z.object({
  tiktok_video_id: z.string(),
  topic_or_title: z.string(),
  age_window: AgeWindowSchema,
  age_hours: z.number().nonnegative(),
  views: z.number().nonnegative(),
  views_per_hour: z.number().nonnegative(),
  engagement_rate_pct: z.number().nonnegative(),
  comment_to_view_pct: z.number().nonnegative(),
  share_to_view_pct: z.number().nonnegative(),
  status: VideoSignalStatusSchema,
  velocity_vs_cohort: z.string(),
});
export type VelocitySignalItem = z.infer<typeof VelocitySignalItemSchema>;

export const SampleAuditSchema = z.object({
  sample_size: z.number().int().nonnegative(),
  is_truncated: z.boolean(),
  time_window: z.string().min(1),
  secondary_signals_scarcity: z.string().min(1),
  cohorts_compared: z.array(z.string()).default([]),
  certainty_cap: z.enum(['low', 'medium']),
});

export const CohortAnomalyFactSchema = z.object({
  tiktok_video_id: z.string(),
  role: z.enum(['BEST', 'WORST', 'ANOMALY']),
  views: z.number().nonnegative(),
  deviation_vs_cohort_pct: z.number(),
  duration_bucket: z.string(),
  note: z.string(),
});

export const ObservedFactsSchema = z.object({
  median_views: z.number().nonnegative(),
  views_range: z.object({
    min: z.number().nonnegative(),
    max: z.number().nonnegative(),
  }),
  reach_metrics_summary: z.string().min(1),
  relative_interaction_summary: z.string().min(1),
  cohort_anomalies: z.array(CohortAnomalyFactSchema).default([]),
  explicit_limits: z.array(z.string()).default([]),
});

export const LayerDiagnosisSchema = z.object({
  packaging_and_safe_zone: z.string().min(1),
  hook_and_script: z.string().min(1),
  conversation_and_audience: z.string().min(1),
});

export const HypothesisItemSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1),
  confidence: ConfidenceLevelSchema,
  supporting_evidence: z.array(z.string()).default([]),
  falsifiable_test: z.string().min(1),
  target_window: AgeWindowSchema,
});

export const PackagingCheckItemSchema = z.object({
  check: z.string().min(1),
  area: z.enum(['SAFE_ZONE', 'CONTRAST', 'TYPOGRAPHY', 'DURATION']),
  passed_or_required: z.boolean(),
});

export const AccountStageDiagnosisSchema = z.object({
  stage: z.enum(['RESCUE_FLOOR', 'STABILIZE_CONSISTENCY', 'SCALE_OUTLIERS']),
  stage_label: z.string().min(1),
  strategic_mission: z.string().min(1),
});
export type AccountStageDiagnosis = z.infer<typeof AccountStageDiagnosisSchema>;

export const BatchDecisionRulesSchema = z.object({
  win_target_72h: z.string().min(1),
  kill_switch_24h: z.string().min(1),
  min_views_to_continue_p25: z.number().nonnegative(),
  target_views_to_scale_p50: z.number().nonnegative(),
  stretch_views_p75: z.number().nonnegative(),
});
export type BatchDecisionRules = z.infer<typeof BatchDecisionRulesSchema>;

export const BatchPieceSlotSchema = z.object({
  slot_label: z.string().min(1),
  role: z.enum(['REPACKAGE_RESCUE', 'WINNER_EXPLOIT', 'CONTROLLED_EXPLORE']),
  count: z.number().int().positive(),
  source_video_id: z.string().nullable().optional(),
  execution_brief: z.string().min(1),
});
export type BatchPieceSlot = z.infer<typeof BatchPieceSlotSchema>;

export const BatchMemorySchema = z.object({
  has_previous_batch: z.boolean(),
  previous_cycle_date: z.string().nullable(),
  previous_variable_axis: z.string().nullable(),
  previous_p50: z.number().nonnegative().nullable(),
  current_p50: z.number().nonnegative(),
  p50_delta_pct: z.number().nullable(),
  verdict: z.enum([
    'FIRST_BASELINE',
    'IMPROVED_CONSOLIDATE',
    'FLAT_ITERATE',
    'REGRESSED_PIVOT',
  ]),
  learning_summary: z.string().min(1),
});
export type BatchMemory = z.infer<typeof BatchMemorySchema>;

export const ScheduledQueueAuditSchema = z.object({
  queued_count: z.number().int().nonnegative(),
  exact_round_minute_count: z.number().int().nonnegative(),
  too_close_under_3h_count: z.number().int().nonnegative(),
  repeated_opening_count: z.number().int().nonnegative(),
  queue_health: z.enum(['EMPTY', 'CLEAN', 'NEEDS_JITTER_OR_EDIT']),
  findings: z.array(z.string()).default([]),
});
export type ScheduledQueueAudit = z.infer<typeof ScheduledQueueAuditSchema>;

export const BatchPlanSchema = z.object({
  batch_size_pieces: z.number().int().min(6).max(10).default(6),
  keep_constant: z.array(z.string()).min(1),
  single_variable_test: z.object({
    variable_axis: z.enum(['HOOK', 'PACKAGING_SAFE_ZONE', 'DURATION', 'CTA', 'TOPIC_ANGLE']),
    hypothesis_ref: z.string().default('H1'),
    exact_change: z.string().min(1),
    recommended_title_or_hook: z.string().optional(),
  }),
  account_stage: AccountStageDiagnosisSchema.optional(),
  decision_rules: BatchDecisionRulesSchema.optional(),
  piece_recipe: z.array(BatchPieceSlotSchema).optional(),
  batch_memory: BatchMemorySchema.optional(),
  scheduled_queue_audit: ScheduledQueueAuditSchema.optional(),
  packaging_checks: z.array(PackagingCheckItemSchema).default([]),
  publish_gate: PublishGateSchema,
  gate_reason: z.string().min(1),
});
export type BatchPlan = z.infer<typeof BatchPlanSchema>;

export const NextBatchAdjustmentSchema = z.object({
  change: z.string().min(1),
  area: z.enum(['PACKAGING', 'HOOK', 'SCRIPT', 'CTA', 'FORMAT', 'TOPIC']),
  recommended_title_or_hook: z.string().optional(),
});

export const GrowthAuditOutputSchema = z.object({
  executive_verdict: z.string().min(1),
  confidence: ConfidenceLevelSchema,
  publish_gate: PublishGateSchema,
  cohort_stats: CohortStatsSchema,
  velocity_signals: z.array(VelocitySignalItemSchema).default([]),
  sample_audit: SampleAuditSchema,
  observed_facts: ObservedFactsSchema,
  layer_diagnosis: LayerDiagnosisSchema,
  hypotheses: z.array(HypothesisItemSchema).max(3),
  batch_plan: BatchPlanSchema,
  do_not_change: z.array(z.string()).default([]),
  next_batch_adjustments: z.array(NextBatchAdjustmentSchema).default([]),
  missing_private_telemetry: z.array(z.string()).default([]),
  missing_data_for_higher_certainty: z.array(z.string()).default([]),
});

export type GrowthAuditOutput = z.infer<typeof GrowthAuditOutputSchema>;

export interface StoredAuditReport extends GrowthAuditOutput {
  id: string;
  cuentaId: string;
  cycleDate: string;
  bestVideoId?: string | null;
  worstVideoId?: string | null;
  modelUsed: string;
  status: 'READY' | 'NEEDS_HUMAN_REVIEW' | 'APPLIED';
  appliedToPublicacionId?: string | null;
  createdAt: string;
}

export interface NicheBenchmarkReport {
  id: string;
  cuentaId: string;
  runMonth: string;
  queryOrTarget: string;
  sourceEndpoints: string[];
  trendingHooks: string[];
  referenceCreators: Array<{ handle: string; reason: string }>;
  contentIdeas: string[];
  spendUsd: number;
  createdAt: string;
}
