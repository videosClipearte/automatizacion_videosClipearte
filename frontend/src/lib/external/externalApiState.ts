// src/lib/external/externalApiState.ts
// Persistencia sin migración SQL obligatoria usando `configuracion_app` (alerta_plantilla_mensaje JSON)
// para configuración, bloqueos (claims/reintentos), rutas locales de respaldo y logs/heartbeat del bot externo.

import { getSupabase } from '@/lib/supabase';

export const EXTERNAL_CONFIG_ROW_ID = 'external_api_config';
export const EXTERNAL_CLAIMS_ROW_ID = 'external_api_claims';
export const EXTERNAL_LOCAL_PATHS_ROW_ID = 'external_local_paths';
export const EXTERNAL_LOGS_ROW_ID = 'external_api_logs';

export type ExternalFileSource = 'ruta_archivo_local' | 'local_folder' | 'google_drive';

export interface ExternalApiConfig {
  enabled: boolean;
  api_key: string;
  max_retries: number;
  claim_ttl_minutes: number;
  silence_telegram_when_active: boolean;
  telegram_grace_minutes: number;
  managed_platforms: string[];
  default_local_folder: string;
}

export interface ExternalClaimEntry {
  worker_id: string | null;
  claimed_at: string | null;
  claimed_until: string | null;
  attempt_count: number;
  last_error?: string;
}

export type ExternalClaimsMap = Record<string, ExternalClaimEntry>;
export type ExternalLocalPathsMap = Record<string, string>;

export interface ExternalApiLogEvent {
  timestamp: string;
  action: 'ping' | 'claim' | 'status_publicado' | 'status_enviado' | 'status_error' | 'retries_exhausted';
  status: 'ok' | 'conflict' | 'error';
  publicacion_id?: string;
  worker_id?: string;
  file_source?: ExternalFileSource;
  detail?: string;
}

export interface ExternalApiLogsState {
  last_heartbeat_at: string | null;
  last_worker_id: string | null;
  events: ExternalApiLogEvent[];
}

export interface ExternalStateAdapter {
  readJsonRow<T>(rowId: string, fallback: T): Promise<T>;
  writeJsonRow<T>(rowId: string, payload: T): Promise<void>;
}

export const DEFAULT_EXTERNAL_API_CONFIG: ExternalApiConfig = {
  enabled: true,
  api_key: '',
  max_retries: 3,
  claim_ttl_minutes: 15,
  silence_telegram_when_active: false,
  telegram_grace_minutes: 20,
  managed_platforms: ['tiktok', 'instagram', 'facebook'],
  default_local_folder: '',
};

export const DEFAULT_EXTERNAL_LOGS_STATE: ExternalApiLogsState = {
  last_heartbeat_at: null,
  last_worker_id: null,
  events: [],
};

const MAX_EXTERNAL_LOG_EVENTS = 30;

export class SupabaseExternalStateAdapter implements ExternalStateAdapter {
  async readJsonRow<T>(rowId: string, fallback: T): Promise<T> {
    try {
      const db = getSupabase();
      const { data, error } = await db
        .from('configuracion_app')
        .select('alerta_plantilla_mensaje')
        .eq('id', rowId)
        .maybeSingle();

      if (error || !data?.alerta_plantilla_mensaje) {
        return structuredClone(fallback);
      }
      const parsed = JSON.parse(data.alerta_plantilla_mensaje);
      if (parsed && typeof parsed === 'object') {
        return parsed as T;
      }
      return structuredClone(fallback);
    } catch {
      return structuredClone(fallback);
    }
  }

  async writeJsonRow<T>(rowId: string, payload: T): Promise<void> {
    const db = getSupabase();
    const { error } = await db.from('configuracion_app').upsert(
      {
        id: rowId,
        alerta_plantilla_mensaje: JSON.stringify(payload),
      },
      { onConflict: 'id' }
    );
    if (error) {
      console.warn(`[externalApiState] Error guardando ${rowId} en configuracion_app:`, error.message);
    }
  }
}

export class InMemoryExternalStateAdapter implements ExternalStateAdapter {
  private rows = new Map<string, string>();

  async readJsonRow<T>(rowId: string, fallback: T): Promise<T> {
    const raw = this.rows.get(rowId);
    if (!raw) return structuredClone(fallback);
    try {
      return JSON.parse(raw) as T;
    } catch {
      return structuredClone(fallback);
    }
  }

  async writeJsonRow<T>(rowId: string, payload: T): Promise<void> {
    this.rows.set(rowId, JSON.stringify(payload));
  }
}

const defaultAdapter = new SupabaseExternalStateAdapter();

// ─── Configuración ──────────────────────────────────────────────────────────

export function normalizeExternalApiConfig(raw?: Partial<ExternalApiConfig> | null): ExternalApiConfig {
  const managed = Array.isArray(raw?.managed_platforms)
    ? raw!.managed_platforms.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
    : DEFAULT_EXTERNAL_API_CONFIG.managed_platforms;

  return {
    enabled: raw?.enabled ?? DEFAULT_EXTERNAL_API_CONFIG.enabled,
    api_key: String(raw?.api_key ?? '').trim(),
    max_retries: Math.max(1, Math.min(10, Number(raw?.max_retries ?? DEFAULT_EXTERNAL_API_CONFIG.max_retries) || 3)),
    claim_ttl_minutes: Math.max(
      1,
      Math.min(120, Number(raw?.claim_ttl_minutes ?? DEFAULT_EXTERNAL_API_CONFIG.claim_ttl_minutes) || 15)
    ),
    silence_telegram_when_active: Boolean(
      raw?.silence_telegram_when_active ?? DEFAULT_EXTERNAL_API_CONFIG.silence_telegram_when_active
    ),
    telegram_grace_minutes: Math.max(
      5,
      Math.min(180, Number(raw?.telegram_grace_minutes ?? DEFAULT_EXTERNAL_API_CONFIG.telegram_grace_minutes) || 20)
    ),
    managed_platforms: managed,
    default_local_folder: String(raw?.default_local_folder ?? '').trim(),
  };
}

export async function loadExternalApiConfig(
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<ExternalApiConfig> {
  const raw = await adapter.readJsonRow<Partial<ExternalApiConfig>>(EXTERNAL_CONFIG_ROW_ID, {});
  return normalizeExternalApiConfig(raw);
}

export async function saveExternalApiConfig(
  updates: Partial<ExternalApiConfig>,
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<ExternalApiConfig> {
  const current = await loadExternalApiConfig(adapter);
  const merged = normalizeExternalApiConfig({ ...current, ...updates });
  await adapter.writeJsonRow(EXTERNAL_CONFIG_ROW_ID, merged);
  return merged;
}

// ─── Claims / Bloqueo Anti-Duplicados ────────────────────────────────────────

export function isClaimCurrentlyActive(
  claim: ExternalClaimEntry | undefined | null,
  now: Date = new Date()
): boolean {
  if (!claim || !claim.worker_id || !claim.claimed_until) return false;
  const untilMs = new Date(claim.claimed_until).getTime();
  return !isNaN(untilMs) && untilMs > now.getTime();
}

export async function loadExternalClaims(
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<ExternalClaimsMap> {
  return adapter.readJsonRow<ExternalClaimsMap>(EXTERNAL_CLAIMS_ROW_ID, {});
}

export interface ClaimPublicationOutcome {
  status: 'claimed' | 'renewed' | 'conflict' | 'exhausted';
  claim: ExternalClaimEntry;
  max_retries: number;
}

/**
 * Reclama una publicación de forma idempotente:
 * - Si ya tiene un claim vigente del MISMO `worker_id`, renueva el TTL sin incrementar `attempt_count`.
 * - Si tiene un claim vigente de OTRO `worker_id`, responde `conflict` (HTTP 409).
 * - Si ya alcanzó o superó `max_retries`, responde `exhausted`.
 * - En caso contrario, crea/activa el claim e incrementa `attempt_count`.
 */
export async function claimExternalPublication(params: {
  publicacionId: string;
  workerId?: string;
  ttlMinutes?: number;
  maxRetries?: number;
  now?: Date;
  adapter?: ExternalStateAdapter;
}): Promise<ClaimPublicationOutcome> {
  const adapter = params.adapter ?? defaultAdapter;
  const now = params.now ?? new Date();
  const workerId = (params.workerId || 'default-worker').trim() || 'default-worker';

  const cfg =
    params.ttlMinutes !== undefined && params.maxRetries !== undefined
      ? null
      : await loadExternalApiConfig(adapter);

  const ttlMinutes = Math.max(
    1,
    Math.min(120, Number(params.ttlMinutes ?? cfg?.claim_ttl_minutes ?? 15) || 15)
  );
  const maxRetries = Math.max(1, Math.min(10, Number(params.maxRetries ?? cfg?.max_retries ?? 3) || 3));

  const claims = await loadExternalClaims(adapter);
  const existing = claims[params.publicacionId];
  const untilIso = new Date(now.getTime() + ttlMinutes * 60_000).toISOString();

  if (isClaimCurrentlyActive(existing, now)) {
    if (existing.worker_id === workerId) {
      const renewed: ExternalClaimEntry = {
        ...existing,
        claimed_until: untilIso,
      };
      claims[params.publicacionId] = renewed;
      await adapter.writeJsonRow(EXTERNAL_CLAIMS_ROW_ID, claims);
      return { status: 'renewed', claim: renewed, max_retries: maxRetries };
    }
    return { status: 'conflict', claim: existing, max_retries: maxRetries };
  }

  const prevAttempts = Number(existing?.attempt_count) || 0;
  if (prevAttempts >= maxRetries) {
    const exhaustedEntry: ExternalClaimEntry = existing ?? {
      worker_id: null,
      claimed_at: null,
      claimed_until: null,
      attempt_count: prevAttempts,
    };
    return { status: 'exhausted', claim: exhaustedEntry, max_retries: maxRetries };
  }

  const nextClaim: ExternalClaimEntry = {
    worker_id: workerId,
    claimed_at: now.toISOString(),
    claimed_until: untilIso,
    attempt_count: prevAttempts + 1,
    ...(existing?.last_error ? { last_error: existing.last_error } : {}),
  };

  claims[params.publicacionId] = nextClaim;
  await adapter.writeJsonRow(EXTERNAL_CLAIMS_ROW_ID, claims);
  return { status: 'claimed', claim: nextClaim, max_retries: maxRetries };
}

/**
 * Libera el bloqueo tras un error reportado, conservando `attempt_count` para control de `max_retries`.
 */
export async function releaseExternalClaimOnError(params: {
  publicacionId: string;
  errorMessage?: string;
  maxRetries?: number;
  adapter?: ExternalStateAdapter;
}): Promise<{ attempt_count: number; max_retries: number; exhausted: boolean }> {
  const adapter = params.adapter ?? defaultAdapter;
  const maxRetries =
    params.maxRetries ?? (await loadExternalApiConfig(adapter)).max_retries;
  const claims = await loadExternalClaims(adapter);
  const prev = claims[params.publicacionId];
  const attemptCount = Math.max(1, Number(prev?.attempt_count) || 1);

  claims[params.publicacionId] = {
    worker_id: null,
    claimed_at: null,
    claimed_until: null,
    attempt_count: attemptCount,
    ...(params.errorMessage ? { last_error: params.errorMessage } : {}),
  };

  await adapter.writeJsonRow(EXTERNAL_CLAIMS_ROW_ID, claims);
  return {
    attempt_count: attemptCount,
    max_retries: maxRetries,
    exhausted: attemptCount >= maxRetries,
  };
}

/**
 * Elimina por completo el claim y resetea intentos (al publicar con éxito o al reprogramar a futuro).
 */
export async function resetExternalClaimAndAttempts(
  publicacionId: string,
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<void> {
  if (!publicacionId) return;
  const claims = await loadExternalClaims(adapter);
  if (publicacionId in claims) {
    delete claims[publicacionId];
    await adapter.writeJsonRow(EXTERNAL_CLAIMS_ROW_ID, claims);
  }
}

// ─── Rutas Locales Opcionales (Fallback / Espejo en configuracion_app) ───────

export async function loadExternalLocalPaths(
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<ExternalLocalPathsMap> {
  return adapter.readJsonRow<ExternalLocalPathsMap>(EXTERNAL_LOCAL_PATHS_ROW_ID, {});
}

export async function setExternalLocalPath(
  publicacionId: string,
  localPath: string | null | undefined,
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<void> {
  if (!publicacionId) return;
  const paths = await loadExternalLocalPaths(adapter);
  const clean = (localPath || '').trim();
  if (clean) {
    if (paths[publicacionId] === clean) return;
    paths[publicacionId] = clean;
  } else {
    if (!(publicacionId in paths)) return;
    delete paths[publicacionId];
  }
  await adapter.writeJsonRow(EXTERNAL_LOCAL_PATHS_ROW_ID, paths);
}

/**
 * Limpia tanto el `claim` como la entrada de `external_local_paths` cuando se elimina una publicación.
 */
export async function removeExternalPublicationMetadata(
  publicacionId: string,
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<void> {
  if (!publicacionId) return;
  const [claims, paths] = await Promise.all([
    loadExternalClaims(adapter),
    loadExternalLocalPaths(adapter),
  ]);

  const tasks: Promise<void>[] = [];
  if (publicacionId in claims) {
    delete claims[publicacionId];
    tasks.push(adapter.writeJsonRow(EXTERNAL_CLAIMS_ROW_ID, claims));
  }
  if (publicacionId in paths) {
    delete paths[publicacionId];
    tasks.push(adapter.writeJsonRow(EXTERNAL_LOCAL_PATHS_ROW_ID, paths));
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

// ─── Heartbeat y Logs del Bot Externo ────────────────────────────────────────

export async function loadExternalApiLogs(
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<ExternalApiLogsState> {
  const raw = await adapter.readJsonRow<Partial<ExternalApiLogsState>>(
    EXTERNAL_LOGS_ROW_ID,
    DEFAULT_EXTERNAL_LOGS_STATE
  );
  return {
    last_heartbeat_at: raw?.last_heartbeat_at ?? null,
    last_worker_id: raw?.last_worker_id ?? null,
    events: Array.isArray(raw?.events) ? raw!.events.slice(0, MAX_EXTERNAL_LOG_EVENTS) : [],
  };
}

export async function recordExternalHeartbeat(params: {
  workerId?: string;
  now?: Date;
  logPingEvent?: boolean;
  adapter?: ExternalStateAdapter;
}): Promise<ExternalApiLogsState> {
  const adapter = params.adapter ?? defaultAdapter;
  const nowIso = (params.now ?? new Date()).toISOString();
  const workerId = (params.workerId || '').trim() || 'external-bot';

  const current = await loadExternalApiLogs(adapter);
  const nextEvents = params.logPingEvent
    ? [
        {
          timestamp: nowIso,
          action: 'ping' as const,
          status: 'ok' as const,
          worker_id: workerId,
          detail: 'Heartbeat recibido',
        },
        ...current.events,
      ].slice(0, MAX_EXTERNAL_LOG_EVENTS)
    : current.events;

  const updated: ExternalApiLogsState = {
    last_heartbeat_at: nowIso,
    last_worker_id: workerId,
    events: nextEvents,
  };
  await adapter.writeJsonRow(EXTERNAL_LOGS_ROW_ID, updated);
  return updated;
}

export async function appendExternalApiLog(
  event: Omit<ExternalApiLogEvent, 'timestamp'> & { timestamp?: string },
  adapter: ExternalStateAdapter = defaultAdapter
): Promise<ExternalApiLogsState> {
  const nowIso = event.timestamp ?? new Date().toISOString();
  const current = await loadExternalApiLogs(adapter);
  const fullEvent: ExternalApiLogEvent = {
    ...event,
    timestamp: nowIso,
  };

  const updated: ExternalApiLogsState = {
    last_heartbeat_at: event.worker_id ? nowIso : current.last_heartbeat_at,
    last_worker_id: event.worker_id || current.last_worker_id,
    events: [fullEvent, ...current.events].slice(0, MAX_EXTERNAL_LOG_EVENTS),
  };
  await adapter.writeJsonRow(EXTERNAL_LOGS_ROW_ID, updated);
  return updated;
}

// ─── Convivencia con Telegram (Silencio selectivo cuando el bot externo está vivo) ───

export function shouldDeferTelegramToExternalBot(params: {
  plataforma: string;
  minutesOverdue: number;
  publicacionId: string;
  config: ExternalApiConfig;
  logs: ExternalApiLogsState;
  claims: ExternalClaimsMap;
  now?: Date;
}): boolean {
  const now = params.now ?? new Date();
  const platform = (params.plataforma || '').trim().toLowerCase();

  // YouTube publica directamente vía API oficial de YouTube en AutoPublish
  if (!platform || platform === 'youtube') return false;
  if (!params.config.enabled || !params.config.silence_telegram_when_active) return false;
  if (!params.config.managed_platforms.includes(platform)) return false;

  const claim = params.claims[params.publicacionId];
  // Si el bot tiene un bloqueo activo en este momento, está subiendo el video: no interrumpir con Telegram
  if (isClaimCurrentlyActive(claim, now)) {
    return true;
  }

  // Si ya agotó sus reintentos, dejar que Telegram despache/alerte
  if ((claim?.attempt_count || 0) >= params.config.max_retries) {
    return false;
  }

  // Verificar que el bot haya enviado un heartbeat reciente (ventana = 2 × gracia o mínimo 30 min)
  if (!params.logs.last_heartbeat_at) return false;
  const hbMs = new Date(params.logs.last_heartbeat_at).getTime();
  if (isNaN(hbMs)) return false;

  const maxHeartbeatAgeMs = Math.max(30, params.config.telegram_grace_minutes * 2) * 60_000;
  const isHeartbeatFresh = now.getTime() - hbMs <= maxHeartbeatAgeMs;
  if (!isHeartbeatFresh) return false;

  // Mientras estemos dentro de la ventana de gracia (ej. < 20 min vencido), reservar para el bot externo
  return params.minutesOverdue < params.config.telegram_grace_minutes;
}
