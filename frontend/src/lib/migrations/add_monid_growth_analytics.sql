-- =============================================================================
-- MIGRACIÓN IDEMPOTENTE: MÓDULO MONID GROWTH ANALYTICS & AI AUDIT
-- Ejecuta este script en: Supabase Dashboard → SQL Editor → New Query
-- Seguro de re-ejecutar (IF NOT EXISTS en tablas e índices).
-- Nota: Si aún no se ejecuta este SQL, el sistema usa automáticamente el fallback
-- en `configuracion_app` (`monid_config`, `monid_quota_ledger`, `monid_runtime_cache`).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.monid_account_profiles (
  cuenta_id TEXT PRIMARY KEY REFERENCES public.cuentas(id) ON DELETE CASCADE,
  tiktok_handle TEXT NOT NULL,
  tiktok_sec_uid TEXT DEFAULT '',
  nickname TEXT DEFAULT '',
  bio TEXT DEFAULT '',
  avatar_url TEXT DEFAULT '',
  followers_count BIGINT DEFAULT 0,
  hearts_count BIGINT DEFAULT 0,
  videos_count BIGINT DEFAULT 0,
  rolling_median_views NUMERIC(14,2) DEFAULT 0,
  rolling_mean_views NUMERIC(14,2) DEFAULT 0,
  anomaly_window_n INT DEFAULT 10,
  anomaly_threshold_pct NUMERIC(6,4) DEFAULT 0.4000,
  last_ingested_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.monid_metric_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id TEXT NOT NULL REFERENCES public.cuentas(id) ON DELETE CASCADE,
  publicacion_id TEXT,
  tiktok_video_id TEXT NOT NULL,
  snapshot_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  post_url TEXT NOT NULL,
  caption TEXT DEFAULT '',
  cover_url TEXT DEFAULT '',
  duration_sec INT DEFAULT 0,
  published_at TIMESTAMPTZ,
  views BIGINT DEFAULT 0,
  likes BIGINT DEFAULT 0,
  comments BIGINT DEFAULT 0,
  shares BIGINT DEFAULT 0,
  saves BIGINT DEFAULT 0,
  engagement_rate NUMERIC(10,6) DEFAULT 0,
  source_endpoint TEXT DEFAULT '/free/tiktok/videos',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tiktok_video_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_monid_snapshots_cuenta_date
  ON public.monid_metric_snapshots (cuenta_id, snapshot_date DESC);

CREATE TABLE IF NOT EXISTS public.monid_anomalies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id TEXT NOT NULL REFERENCES public.cuentas(id) ON DELETE CASCADE,
  tiktok_video_id TEXT NOT NULL,
  publicacion_id TEXT,
  cycle_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  detected_at TIMESTAMPTZ DEFAULT NOW(),
  direction TEXT NOT NULL CHECK (direction IN ('POSITIVE_SPIKE', 'NEGATIVE_DROP')),
  severity TEXT NOT NULL CHECK (severity IN ('MODERATE', 'CRITICAL')),
  video_views BIGINT NOT NULL DEFAULT 0,
  baseline_median NUMERIC(14,2) NOT NULL DEFAULT 0,
  baseline_mean NUMERIC(14,2) NOT NULL DEFAULT 0,
  deviation_pct NUMERIC(10,4) NOT NULL DEFAULT 0,
  window_size INT NOT NULL DEFAULT 10,
  audit_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (audit_status IN ('PENDING', 'AUDITED', 'SKIPPED')),
  UNIQUE (tiktok_video_id, cycle_date)
);

CREATE INDEX IF NOT EXISTS idx_monid_anomalies_cuenta_cycle
  ON public.monid_anomalies (cuenta_id, cycle_date DESC);

CREATE TABLE IF NOT EXISTS public.monid_video_intel_cache (
  tiktok_video_id TEXT PRIMARY KEY,
  cuenta_id TEXT REFERENCES public.cuentas(id) ON DELETE SET NULL,
  transcript_segments JSONB DEFAULT '[]'::JSONB,
  top_comments JSONB DEFAULT '[]'::JSONB,
  transcript_fetched_at TIMESTAMPTZ,
  comments_fetched_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.monid_ai_audit_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id TEXT NOT NULL REFERENCES public.cuentas(id) ON DELETE CASCADE,
  tiktok_video_id TEXT,
  publicacion_id TEXT,
  anomaly_id UUID,
  cycle_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  role_in_cycle TEXT NOT NULL DEFAULT 'ACCOUNT_BATCH'
    CHECK (role_in_cycle IN ('BEST', 'WORST', 'CRITICAL_ANOMALY', 'ACCOUNT_BATCH')),
  model_used TEXT DEFAULT 'gemini-flash-lite-latest',
  executive_verdict TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT 'low' CHECK (confidence IN ('low', 'medium', 'high')),
  publish_gate TEXT NOT NULL DEFAULT 'needs_review' CHECK (publish_gate IN ('auto_ok', 'needs_review')),
  sample_audit JSONB NOT NULL DEFAULT '{}'::JSONB,
  observed_facts JSONB NOT NULL DEFAULT '{}'::JSONB,
  layer_diagnosis JSONB NOT NULL DEFAULT '{}'::JSONB,
  hypotheses JSONB NOT NULL DEFAULT '[]'::JSONB,
  do_not_change JSONB NOT NULL DEFAULT '[]'::JSONB,
  next_batch_adjustments JSONB NOT NULL DEFAULT '[]'::JSONB,
  missing_data_for_higher_certainty JSONB NOT NULL DEFAULT '[]'::JSONB,
  cohort_stats JSONB NOT NULL DEFAULT '{}'::JSONB,
  velocity_signals JSONB NOT NULL DEFAULT '[]'::JSONB,
  batch_plan JSONB NOT NULL DEFAULT '{}'::JSONB,
  missing_private_telemetry JSONB NOT NULL DEFAULT '[]'::JSONB,
  applied_to_publicacion_id TEXT,
  status TEXT NOT NULL DEFAULT 'NEEDS_HUMAN_REVIEW'
    CHECK (status IN ('READY', 'NEEDS_HUMAN_REVIEW', 'APPLIED')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_monid_ai_reports_cuenta_created
  ON public.monid_ai_audit_reports (cuenta_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.monid_quota_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  utc_day DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  utc_hour INT NOT NULL DEFAULT EXTRACT(HOUR FROM (NOW() AT TIME ZONE 'UTC'))::INT,
  provider TEXT NOT NULL DEFAULT 'sft',
  endpoint TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('FREE', 'PAID_CATALOG')),
  cost_usd NUMERIC(10,6) NOT NULL DEFAULT 0,
  http_status INT NOT NULL DEFAULT 200,
  monid_status TEXT NOT NULL
    CHECK (monid_status IN ('OK', 'RATE_LIMITED', 'BLOCKED_POLICY', 'DRY_RUN', 'CACHED', 'ERROR')),
  dedup_key TEXT DEFAULT '',
  retry_after_sec INT,
  run_context TEXT NOT NULL DEFAULT 'DAILY_INGEST',
  error_message TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_monid_ledger_utc_day_hour
  ON public.monid_quota_ledger (utc_day, utc_hour);

CREATE TABLE IF NOT EXISTS public.monid_niche_benchmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id TEXT REFERENCES public.cuentas(id) ON DELETE CASCADE,
  run_month TEXT NOT NULL,
  source_endpoint TEXT NOT NULL,
  query_or_target TEXT NOT NULL,
  insights_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  spend_usd NUMERIC(10,6) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
