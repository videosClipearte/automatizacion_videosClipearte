// src/lib/services/appConfigService.ts
// Servicio centralizado: lee y escribe TODAS las claves API en Supabase
// Las claves nunca se guardan en código ni en variables de entorno visibles
import { getSupabase } from '@/lib/supabase';

// ─── Tipos ────────────────────────────────────────────────────────────────────
export interface AppConfig {
  // Telegram
  telegram_bot_token: string;
  telegram_group_id: string;
  telegram_admin_chat_id: string;
  // Google Drive
  drive_client_id: string;
  drive_client_secret: string;
  drive_folder_id: string;
  drive_auto_download: boolean;
  drive_auto_delete_after_verify: boolean;
  drive_retention_hours: number;
  // Gemini IA
  gemini_api_key: string;
  gemini_model: string;
  gemini_system_prompt: string;
  gemini_temperature: number;
  // Alertas
  alerta_tolerancia_minutos: number;
  alerta_intervalo_reintento_minutos: number;
  alerta_max_reintentos: number;
  alerta_horario_silencio_activo: boolean;
  alerta_silencio_desde: string;
  alerta_silencio_hasta: string;
  alerta_plantilla_mensaje: string;
  alerta_cuota_diaria_activa: boolean;
  alerta_cuota_hora_envio: string;
  // Scraper
  scraper_intervalo_minutos: number;
  scraper_modo_headless: boolean;
  scraper_timeout_segundos: number;
  // YouTube Data API v3
  youtube_client_id: string;
  youtube_client_secret: string;
  // Horarios automáticos de programación
  auto_schedule_slots_enabled: boolean;
  auto_schedule_first_hour: string;
  auto_schedule_interval_hours: number;
  // Monetización Clipearte (https://clipearte.com/clipper/subir-clip)
  clipearte_auto_monetizar_activo: boolean;
  clipearte_auto_activado_desde: string;
  clipearte_email: string;
  clipearte_password: string;
  clipearte_vistas_min_youtube: number;
  clipearte_vistas_min_otras_redes: number;
  clipearte_horas_limite_auto: number;
  clipearte_excluded_video_ids: string[];
  // Monid Social API & Growth Guardrails
  monid_api_key: string;
  monid_dry_run: boolean;
  monid_max_paid_spend_usd: number;
  monid_max_wallet_cap_usd: number;
  monid_paid_fallback_on_rate_limit: boolean;
  monid_anomaly_window_n: number;
  monid_anomaly_threshold_pct: number;
}

// Config por defecto (vacía - el usuario la llena desde la UI)
const DEFAULT_CONFIG: AppConfig = {
  telegram_bot_token: '',
  telegram_group_id: '',
  telegram_admin_chat_id: '',
  drive_client_id: '',
  drive_client_secret: '',
  drive_folder_id: '',
  drive_auto_download: true,
  drive_auto_delete_after_verify: true,
  drive_retention_hours: 120,
  gemini_api_key: '',
  gemini_model: 'gemini-flash-lite-latest',
  gemini_system_prompt: 'Actúa como un experto en copywriting para redes sociales. Genera descripciones dinámicas y llamativas con hashtags de tendencia.',
  gemini_temperature: 0.7,
  alerta_tolerancia_minutos: 60,
  alerta_intervalo_reintento_minutos: 45,
  alerta_max_reintentos: 3,
  alerta_horario_silencio_activo: true,
  alerta_silencio_desde: '23:00',
  alerta_silencio_hasta: '08:00',
  alerta_plantilla_mensaje: '⚠️ ALERTA: El video "{video_titulo}" de @{cuenta} programado a las {hora_programada} no fue confirmado. Retraso: {minutos_retraso} min.',
  alerta_cuota_diaria_activa: true,
  alerta_cuota_hora_envio: '19:00',
  scraper_intervalo_minutos: 5,
  scraper_modo_headless: true,
  scraper_timeout_segundos: 15,
  // YouTube Data API v3
  youtube_client_id: '',
  youtube_client_secret: '',
  // Horarios automáticos de programación
  auto_schedule_slots_enabled: true,
  auto_schedule_first_hour: '10:00',
  auto_schedule_interval_hours: 5,
  // Monetización Clipearte (desactivado por defecto para no subir videos previos de golpe)
  clipearte_auto_monetizar_activo: false,
  clipearte_auto_activado_desde: '',
  clipearte_email: '',
  clipearte_password: '',
  clipearte_vistas_min_youtube: 1000,
  clipearte_vistas_min_otras_redes: 700,
  clipearte_horas_limite_auto: 48,
  clipearte_excluded_video_ids: [],
  // Monid Social API & Growth Guardrails ($0.00 prioridad 1, $1.00 protegido)
  monid_api_key: '',
  monid_dry_run: false,
  monid_max_paid_spend_usd: 0.15,
  monid_max_wallet_cap_usd: 0.85,
  monid_paid_fallback_on_rate_limit: false,
  monid_anomaly_window_n: 10,
  monid_anomaly_threshold_pct: 40,
};

// Cache en memoria para evitar múltiples fetches
let cachedConfig: AppConfig | null = null;

/**
 * Carga la configuración desde Supabase (tabla configuracion_app).
 * Retorna defaults si Supabase no está conectado o la tabla está vacía.
 */
export async function loadAppConfig(): Promise<AppConfig> {
  try {
    let data: any = null;
    let clipearteDbData: any = {};
    let scheduleSlotsDbData: any = {};
    let monidDbData: any = {};
    let dbError: any = null;
    try {
      const db = getSupabase();
      const [res, clipRes, slotsRes, monidRes] = await Promise.all([
        db.from('configuracion_app').select('*').eq('id', 'singleton').maybeSingle(),
        db.from('configuracion_app').select('alerta_plantilla_mensaje').eq('id', 'clipearte_config').maybeSingle(),
        db.from('configuracion_app').select('alerta_plantilla_mensaje').eq('id', 'schedule_slots_config').maybeSingle(),
        db.from('configuracion_app').select('alerta_plantilla_mensaje').eq('id', 'monid_config').maybeSingle(),
      ]);
      data = res.data;
      dbError = res.error;

      if (clipRes.data?.alerta_plantilla_mensaje) {
        try {
          clipearteDbData = JSON.parse(clipRes.data.alerta_plantilla_mensaje);
        } catch {}
      }
      if (slotsRes.data?.alerta_plantilla_mensaje) {
        try {
          scheduleSlotsDbData = JSON.parse(slotsRes.data.alerta_plantilla_mensaje);
        } catch {}
      }
      if (monidRes.data?.alerta_plantilla_mensaje) {
        try {
          monidDbData = JSON.parse(monidRes.data.alerta_plantilla_mensaje);
        } catch {}
      }

      if (!data) {
        const fallback = await db
          .from('configuracion_app')
          .select('*')
          .not(
            'id',
            'in',
            '("clipearte_config","schedule_slots_config","monid_config","monid_runtime_state","external_api_config","external_api_claims","external_local_paths","external_api_logs")'
          )
          .limit(1)
          .maybeSingle();
        if (fallback.data) {
          data = fallback.data;
          dbError = null;
        }
      }
    } catch (e: any) {
      dbError = e;
      console.warn('appConfigService: Error al consultar Supabase:', e?.message);
    }

    // Respaldo desde localStorage si estamos en el cliente
    let localBackup: any = {};
    if (typeof window !== 'undefined') {
      try {
        localBackup = JSON.parse(localStorage.getItem('autopublish_app_config') || '{}');
      } catch {}
    }

    // Migrar modelos retirados o alias al modelo activo
    const rawModel = data?.gemini_model || localBackup?.gemini_model || 'gemini-flash-lite-latest';
    const retiredModelMap: Record<string, string> = {
      'gemini-1.5-flash':                    'gemini-flash-lite-latest',
      'gemini-1.5-flash-latest':             'gemini-flash-lite-latest',
      'gemini-1.5-pro':                      'gemini-flash-lite-latest',
      'gemini-3.8-flash':                    'gemini-flash-lite-latest',
      'gemini-3.5-flash':                    'gemini-flash-lite-latest',
      'gemini-3.5-flash-lite':               'gemini-flash-lite-latest',
    };
    const activeModel = retiredModelMap[rawModel] ?? rawModel;

    const ytClientId = (
      data?.youtube_client_id ||
      data?.drive_client_id ||
      localBackup?.youtube_client_id ||
      localBackup?.drive_client_id ||
      (typeof window !== 'undefined' ? localStorage.getItem('autopublish_yt_client_id') || localStorage.getItem('autopublish_drive_client_id') : '') ||
      ''
    ).trim();

    const ytClientSecret = (
      data?.youtube_client_secret ||
      data?.drive_client_secret ||
      localBackup?.youtube_client_secret ||
      localBackup?.drive_client_secret ||
      (typeof window !== 'undefined' ? localStorage.getItem('autopublish_yt_client_secret') || localStorage.getItem('autopublish_drive_client_secret') : '') ||
      ''
    ).trim();

    const drvClientId = (
      data?.drive_client_id ||
      data?.youtube_client_id ||
      localBackup?.drive_client_id ||
      localBackup?.youtube_client_id ||
      ytClientId
    ).trim();

    const drvClientSecret = (
      data?.drive_client_secret ||
      data?.youtube_client_secret ||
      localBackup?.drive_client_secret ||
      localBackup?.youtube_client_secret ||
      ytClientSecret
    ).trim();

    const config: AppConfig = {
      telegram_bot_token: data?.telegram_bot_token ?? localBackup?.telegram_bot_token ?? '',
      telegram_group_id: data?.telegram_group_id ?? localBackup?.telegram_group_id ?? '',
      telegram_admin_chat_id: data?.telegram_admin_chat_id ?? localBackup?.telegram_admin_chat_id ?? '',
      drive_client_id: drvClientId,
      drive_client_secret: drvClientSecret,
      drive_folder_id: data?.drive_folder_id ?? localBackup?.drive_folder_id ?? '',
      drive_auto_download: data?.drive_auto_download ?? localBackup?.drive_auto_download ?? true,
      drive_auto_delete_after_verify:
        data?.drive_retention_hours === 24 && data?.drive_auto_delete_after_verify === false && !localBackup?.drive_cleanup_v2_configured
          ? true
          : (data?.drive_auto_delete_after_verify ?? localBackup?.drive_auto_delete_after_verify ?? true),
      drive_retention_hours:
        data?.drive_retention_hours === 24 && data?.drive_auto_delete_after_verify === false && !localBackup?.drive_cleanup_v2_configured
          ? 120
          : (data?.drive_retention_hours ?? localBackup?.drive_retention_hours ?? 120),
      gemini_api_key: data?.gemini_api_key ?? localBackup?.gemini_api_key ?? '',
      gemini_model: activeModel,
      gemini_system_prompt: data?.gemini_system_prompt ?? localBackup?.gemini_system_prompt ?? DEFAULT_CONFIG.gemini_system_prompt,
      gemini_temperature: Number(data?.gemini_temperature ?? localBackup?.gemini_temperature ?? 0.7),
      alerta_tolerancia_minutos: data?.alerta_tolerancia_minutos ?? localBackup?.alerta_tolerancia_minutos ?? 60,
      alerta_intervalo_reintento_minutos: data?.alerta_intervalo_reintento_minutos ?? localBackup?.alerta_intervalo_reintento_minutos ?? 45,
      alerta_max_reintentos: data?.alerta_max_reintentos ?? localBackup?.alerta_max_reintentos ?? 3,
      alerta_horario_silencio_activo: data?.alerta_horario_silencio_activo ?? localBackup?.alerta_horario_silencio_activo ?? true,
      alerta_silencio_desde: data?.alerta_silencio_desde ?? localBackup?.alerta_silencio_desde ?? '23:00',
      alerta_silencio_hasta: data?.alerta_silencio_hasta ?? localBackup?.alerta_silencio_hasta ?? '08:00',
      alerta_plantilla_mensaje: data?.alerta_plantilla_mensaje ?? localBackup?.alerta_plantilla_mensaje ?? DEFAULT_CONFIG.alerta_plantilla_mensaje,
      alerta_cuota_diaria_activa: data?.alerta_cuota_diaria_activa ?? localBackup?.alerta_cuota_diaria_activa ?? true,
      alerta_cuota_hora_envio: data?.alerta_cuota_hora_envio ?? localBackup?.alerta_cuota_hora_envio ?? '19:00',
      scraper_intervalo_minutos: data?.scraper_intervalo_minutos ?? localBackup?.scraper_intervalo_minutos ?? 5,
      scraper_modo_headless: data?.scraper_modo_headless ?? localBackup?.scraper_modo_headless ?? true,
      scraper_timeout_segundos: data?.scraper_timeout_segundos ?? localBackup?.scraper_timeout_segundos ?? 15,
      // YouTube Data API v3
      youtube_client_id: ytClientId,
      youtube_client_secret: ytClientSecret,
      // Horarios automáticos de programación
      auto_schedule_slots_enabled: Boolean(
        scheduleSlotsDbData?.auto_schedule_slots_enabled ??
        localBackup?.auto_schedule_slots_enabled ??
        true
      ),
      auto_schedule_first_hour: String(
        scheduleSlotsDbData?.auto_schedule_first_hour ??
        localBackup?.auto_schedule_first_hour ??
        '10:00'
      ),
      auto_schedule_interval_hours: Math.max(
        1,
        Number(
          scheduleSlotsDbData?.auto_schedule_interval_hours ??
          localBackup?.auto_schedule_interval_hours ??
          5
        )
      ),
      // Clipearte Auto-Monetización (desactivado por defecto)
      clipearte_auto_monetizar_activo: Boolean(
        clipearteDbData?.clipearte_auto_monetizar_activo ??
        data?.clipearte_auto_monetizar_activo ??
        localBackup?.clipearte_auto_monetizar_activo ??
        false
      ),
      clipearte_auto_activado_desde:
        clipearteDbData?.clipearte_auto_activado_desde ??
        data?.clipearte_auto_activado_desde ??
        localBackup?.clipearte_auto_activado_desde ??
        '',
      clipearte_email: (
        clipearteDbData?.clipearte_email ??
        data?.clipearte_email ??
        localBackup?.clipearte_email ??
        ''
      ).trim(),
      clipearte_password:
        clipearteDbData?.clipearte_password ??
        data?.clipearte_password ??
        localBackup?.clipearte_password ??
        '',
      clipearte_vistas_min_youtube: Number(
        clipearteDbData?.clipearte_vistas_min_youtube ??
        data?.clipearte_vistas_min_youtube ??
        localBackup?.clipearte_vistas_min_youtube ??
        1000
      ),
      clipearte_vistas_min_otras_redes: Number(
        clipearteDbData?.clipearte_vistas_min_otras_redes ??
        data?.clipearte_vistas_min_otras_redes ??
        localBackup?.clipearte_vistas_min_otras_redes ??
        700
      ),
      clipearte_horas_limite_auto: Number(
        clipearteDbData?.clipearte_horas_limite_auto ??
        data?.clipearte_horas_limite_auto ??
        localBackup?.clipearte_horas_limite_auto ??
        48
      ),
      clipearte_excluded_video_ids: Array.isArray(clipearteDbData?.clipearte_excluded_video_ids)
        ? clipearteDbData.clipearte_excluded_video_ids
        : Array.isArray(localBackup?.clipearte_excluded_video_ids)
          ? localBackup.clipearte_excluded_video_ids
          : [],
      // Monid Social API & Growth Guardrails
      monid_api_key: String(
        monidDbData?.monid_api_key ??
        localBackup?.monid_api_key ??
        (typeof process !== 'undefined' ? process.env.MONID_API_KEY || '' : '')
      ).trim(),
      monid_dry_run: Boolean(
        monidDbData?.monid_dry_run ??
        localBackup?.monid_dry_run ??
        false
      ),
      monid_max_paid_spend_usd: Math.max(
        0,
        Math.min(
          0.95,
          Number(
            monidDbData?.monid_max_paid_spend_usd ??
            localBackup?.monid_max_paid_spend_usd ??
            0.15
          )
        )
      ),
      monid_max_wallet_cap_usd: Math.max(
        0,
        Math.min(
          0.99,
          Number(
            monidDbData?.monid_max_wallet_cap_usd ??
            localBackup?.monid_max_wallet_cap_usd ??
            0.85
          )
        )
      ),
      monid_paid_fallback_on_rate_limit: Boolean(
        monidDbData?.monid_paid_fallback_on_rate_limit ??
        localBackup?.monid_paid_fallback_on_rate_limit ??
        false
      ),
      monid_anomaly_window_n: Math.max(
        3,
        Number(
          monidDbData?.monid_anomaly_window_n ??
          localBackup?.monid_anomaly_window_n ??
          10
        )
      ),
      monid_anomaly_threshold_pct: Math.max(
        10,
        Math.min(
          200,
          Number(
            monidDbData?.monid_anomaly_threshold_pct ??
            localBackup?.monid_anomaly_threshold_pct ??
            40
          )
        )
      ),
    };

    cachedConfig = config;
    return config;
  } catch (err) {
    console.error('appConfigService: Error inesperado al cargar config:', err);
    return DEFAULT_CONFIG;
  }
}

/**
 * Guarda campos específicos de la config en Supabase y localmente.
 * Usa UPSERT para crear la fila singleton si no existe.
 */
export async function saveAppConfig(updates: Partial<AppConfig>): Promise<{ success: boolean; error?: string }> {
  try {
    // 1. Guardar en localStorage de inmediato para persistencia infalible en el cliente
    if (typeof window !== 'undefined') {
      try {
        const stored = JSON.parse(localStorage.getItem('autopublish_app_config') || '{}');
        const merged = {
          ...stored,
          ...updates,
          ...(updates.drive_retention_hours !== undefined || updates.drive_auto_delete_after_verify !== undefined
            ? { drive_cleanup_v2_configured: true }
            : {}),
        };
        localStorage.setItem('autopublish_app_config', JSON.stringify(merged));
        if (updates.youtube_client_id) {
          localStorage.setItem('autopublish_yt_client_id', updates.youtube_client_id.trim());
          localStorage.setItem('autopublish_drive_client_id', updates.youtube_client_id.trim());
        }
        if (updates.youtube_client_secret) {
          localStorage.setItem('autopublish_yt_client_secret', updates.youtube_client_secret.trim());
          localStorage.setItem('autopublish_drive_client_secret', updates.youtube_client_secret.trim());
        }
        if (updates.drive_client_id) {
          localStorage.setItem('autopublish_drive_client_id', updates.drive_client_id.trim());
          if (!updates.youtube_client_id) localStorage.setItem('autopublish_yt_client_id', updates.drive_client_id.trim());
        }
        if (updates.drive_client_secret) {
          localStorage.setItem('autopublish_drive_client_secret', updates.drive_client_secret.trim());
          if (!updates.youtube_client_secret) localStorage.setItem('autopublish_yt_client_secret', updates.drive_client_secret.trim());
        }
      } catch {}
    }

    // Actualizar cache en memoria
    if (cachedConfig) {
      cachedConfig = { ...cachedConfig, ...updates };
    } else {
      cachedConfig = { ...DEFAULT_CONFIG, ...updates };
    }

    // 2. Preparar payload para Supabase (espejando credenciales para compatibilidad con schemas previos)
    const db = getSupabase();

    // Si se actualizan campos de Clipearte, guardarlos en la fila dedicada 'clipearte_config'
    const clipearteKeys: (keyof AppConfig)[] = [
      'clipearte_auto_monetizar_activo',
      'clipearte_auto_activado_desde',
      'clipearte_email',
      'clipearte_password',
      'clipearte_vistas_min_youtube',
      'clipearte_vistas_min_otras_redes',
      'clipearte_horas_limite_auto',
      'clipearte_excluded_video_ids',
    ];
    const hasClipearteUpdates = clipearteKeys.some((k) => k in updates);
    if (hasClipearteUpdates) {
      const currentClipearteObj: Record<string, any> = {};
      for (const k of clipearteKeys) {
        currentClipearteObj[k] = (cachedConfig as any)?.[k] ?? (DEFAULT_CONFIG as any)[k];
      }
      await db.from('configuracion_app').upsert(
        {
          id: 'clipearte_config',
          alerta_plantilla_mensaje: JSON.stringify(currentClipearteObj),
        },
        { onConflict: 'id' }
      );
    }

    const scheduleSlotKeys: (keyof AppConfig)[] = [
      'auto_schedule_slots_enabled',
      'auto_schedule_first_hour',
      'auto_schedule_interval_hours',
    ];
    const hasScheduleSlotUpdates = scheduleSlotKeys.some((k) => k in updates);
    if (hasScheduleSlotUpdates) {
      const currentSlotsObj: Record<string, any> = {};
      for (const k of scheduleSlotKeys) {
        currentSlotsObj[k] = (cachedConfig as any)?.[k] ?? (DEFAULT_CONFIG as any)[k];
      }
      await db.from('configuracion_app').upsert(
        {
          id: 'schedule_slots_config',
          alerta_plantilla_mensaje: JSON.stringify(currentSlotsObj),
        },
        { onConflict: 'id' }
      );
    }

    const monidKeys: (keyof AppConfig)[] = [
      'monid_api_key',
      'monid_dry_run',
      'monid_max_paid_spend_usd',
      'monid_max_wallet_cap_usd',
      'monid_paid_fallback_on_rate_limit',
      'monid_anomaly_window_n',
      'monid_anomaly_threshold_pct',
    ];
    const hasMonidUpdates = monidKeys.some((k) => k in updates);
    if (hasMonidUpdates) {
      const currentMonidObj: Record<string, any> = {};
      for (const k of monidKeys) {
        currentMonidObj[k] = (cachedConfig as any)?.[k] ?? (DEFAULT_CONFIG as any)[k];
      }
      await db.from('configuracion_app').upsert(
        {
          id: 'monid_config',
          alerta_plantilla_mensaje: JSON.stringify(currentMonidObj),
        },
        { onConflict: 'id' }
      );
    }

    const dbPayload: Record<string, any> = { id: 'singleton', ...updates };
    for (const k of clipearteKeys) {
      delete dbPayload[k];
    }
    for (const k of scheduleSlotKeys) {
      delete dbPayload[k];
    }
    for (const k of monidKeys) {
      delete dbPayload[k];
    }

    // Si solo había campos de Clipearte en updates, no hace falta hacer upsert vacío en singleton
    if (Object.keys(dbPayload).length <= 1) {
      return { success: true };
    }

    if (updates.youtube_client_id && !dbPayload.drive_client_id) {
      dbPayload.drive_client_id = updates.youtube_client_id.trim();
    }
    if (updates.youtube_client_secret && !dbPayload.drive_client_secret) {
      dbPayload.drive_client_secret = updates.youtube_client_secret.trim();
    }
    if (updates.drive_client_id && !dbPayload.youtube_client_id) {
      dbPayload.youtube_client_id = updates.drive_client_id.trim();
    }
    if (updates.drive_client_secret && !dbPayload.youtube_client_secret) {
      dbPayload.youtube_client_secret = updates.drive_client_secret.trim();
    }

    let { error } = await db
      .from('configuracion_app')
      .upsert(dbPayload, { onConflict: 'id' });

    // Si falló (por ejemplo, porque la columna youtube_client_id no existe en la tabla Supabase), reintentar sin ella
    if (error && (dbPayload.youtube_client_id || dbPayload.youtube_client_secret)) {
      const fallbackPayload = { ...dbPayload };
      delete fallbackPayload.youtube_client_id;
      delete fallbackPayload.youtube_client_secret;
      const retry = await db
        .from('configuracion_app')
        .upsert(fallbackPayload, { onConflict: 'id' });
      if (!retry.error) {
        error = null;
      }
    }

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message ?? 'Error desconocido' };
  }
}

/**
 * Retorna la config cacheada en memoria (para acceso síncrono rápido).
 * Llama a loadAppConfig() primero para poblar el cache.
 */
export function getCachedConfig(): AppConfig {
  return cachedConfig ?? DEFAULT_CONFIG;
}

/**
 * Limpia el cache (útil tras cambiar las credenciales de Supabase).
 */
export function clearConfigCache() {
  cachedConfig = null;
}

export interface AutoScheduleSlotResult {
  time: string;
  isFirstOfDay: boolean;
  existingCount: number;
}

/**
 * Calcula la hora automática de programación para un día (`yyyy-MM-dd`) y cuenta opcional:
 * - Si hay 0 publicaciones ese día, asigna `firstHour` (por defecto '10:00').
 * - Si ya existen publicaciones, suma `intervalHours` horas (por defecto 5h) después de la última publicación del día.
 */
export function computeAutoScheduleSlotTime(params: {
  targetDateStr: string;
  videos: Array<{ cuenta_id?: string; estado?: string; programado_para: Date | string }>;
  accountId?: string;
  accounts?: Array<{ id: string; username: string }>;
  firstHour?: string;
  intervalHours?: number;
}): AutoScheduleSlotResult {
  const {
    targetDateStr,
    videos,
    accountId,
    accounts = [],
    firstHour = '10:00',
    intervalHours = 5,
  } = params;

  const cleanFirstHour = /^\d{2}:\d{2}$/.test(firstHour) ? firstHour : '10:00';
  const safeInterval = Math.max(1, Number(intervalHours) || 5);

  let targetUsernameLower = '';
  if (accountId && accounts.length > 0) {
    const matched = accounts.find((a) => a.id === accountId);
    if (matched) targetUsernameLower = matched.username.trim().replace(/^@/, '').toLowerCase();
  }

  const sameDayMinutes: number[] = [];
  for (const v of videos) {
    if (v.estado === 'CANCELADO') continue;

    if (accountId) {
      const vAccRaw = (v.cuenta_id || '').trim().replace(/^@/, '').toLowerCase();
      const matchesAcc =
        v.cuenta_id === accountId ||
        (Boolean(targetUsernameLower) && vAccRaw === targetUsernameLower);
      if (!matchesAcc) continue;
    }

    const d = new Date(v.programado_para);
    if (isNaN(d.getTime())) continue;
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const vDateStr = `${yyyy}-${mm}-${dd}`;
    if (vDateStr !== targetDateStr) continue;

    sameDayMinutes.push(d.getHours() * 60 + d.getMinutes());
  }

  if (sameDayMinutes.length === 0) {
    return {
      time: cleanFirstHour,
      isFirstOfDay: true,
      existingCount: 0,
    };
  }

  const maxMinutes = Math.max(...sameDayMinutes);
  const nextMinutes = Math.min(23 * 60 + 55, maxMinutes + Math.round(safeInterval * 60));
  const hh = String(Math.floor(nextMinutes / 60)).padStart(2, '0');
  const min = String(nextMinutes % 60).padStart(2, '0');

  return {
    time: `${hh}:${min}`,
    isFirstOfDay: false,
    existingCount: sameDayMinutes.length,
  };
}

