// src/lib/external/externalApiAuth.ts
// Autenticación Bearer timing-safe, validación estricta de URLs públicas por plataforma
// y formateo horario UTC / UTC-4 para AutoPublish External API.

export type SupportedExternalPlatform = 'tiktok' | 'instagram' | 'facebook' | 'youtube';

export interface AuthValidationSuccess {
  ok: true;
}

export interface AuthValidationFailure {
  ok: false;
  status: 401 | 503;
  error: string;
}

export type AuthValidationResult = AuthValidationSuccess | AuthValidationFailure;

export interface PlatformUrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  error?: string;
}

export interface ExternalScheduleInfo {
  programado_para_utc: string;
  programado_para_local: string;
  timezone: 'UTC-4';
  vencida: boolean;
}

const TZ_OFFSET_HOURS = -4;

const PLATFORM_ALLOWED_DOMAINS: Record<SupportedExternalPlatform, string[]> = {
  tiktok: ['tiktok.com'],
  instagram: ['instagram.com', 'instagr.am'],
  facebook: ['facebook.com', 'fb.watch', 'fb.com'],
  youtube: ['youtube.com', 'youtu.be'],
};

/**
 * Extrae el token de un header `Authorization: Bearer <token>`.
 */
export function extractBearerToken(authHeader?: string | null): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  const match = trimmed.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Comparación en tiempo constante (sin depender de `node:crypto` para compatibilidad cliente/servidor/tests).
 */
export function timingSafeTokenMatch(
  provided: string | null | undefined,
  expected: string | null | undefined
): boolean {
  const cleanExpected = (expected || '').trim();
  const cleanProvided = (provided || '').trim();
  if (!cleanExpected || !cleanProvided) return false;

  const encoder = new TextEncoder();
  const expectedBytes = encoder.encode(cleanExpected);
  const providedBytes = encoder.encode(cleanProvided);

  let diff = expectedBytes.length ^ providedBytes.length;
  for (let i = 0; i < expectedBytes.length; i++) {
    const pByte = i < providedBytes.length ? providedBytes[i] : 0;
    diff |= expectedBytes[i] ^ pByte;
  }

  return expectedBytes.length > 0 && diff === 0;
}

/**
 * Resuelve la clave activa priorizando `configuracion_app` (`external_api_config.api_key`)
 * sobre la variable de entorno `EXTERNAL_API_KEY`.
 */
export function resolveEffectiveExternalApiKey(configuredApiKey?: string | null): string {
  const fromConfig = (configuredApiKey || '').trim();
  if (fromConfig) return fromConfig;
  if (typeof process !== 'undefined' && process.env?.EXTERNAL_API_KEY) {
    return process.env.EXTERNAL_API_KEY.trim();
  }
  return '';
}

/**
 * Valida la petición HTTP entrante contra la `EXTERNAL_API_KEY` configurada.
 */
export function validateExternalApiRequest(
  request: Request,
  configuredApiKey?: string | null,
  apiEnabled: boolean = true
): AuthValidationResult {
  if (!apiEnabled) {
    return {
      ok: false,
      status: 503,
      error: 'La API Externa de Publicación está deshabilitada en Ajustes → Integraciones.',
    };
  }

  const effectiveKey = resolveEffectiveExternalApiKey(configuredApiKey);
  if (!effectiveKey) {
    return {
      ok: false,
      status: 503,
      error:
        'EXTERNAL_API_KEY no configurada. Genérala en Ajustes → Integraciones → API Externa o define EXTERNAL_API_KEY en el entorno.',
    };
  }

  const token = extractBearerToken(request.headers.get('authorization'));
  if (!token || !timingSafeTokenMatch(token, effectiveKey)) {
    return {
      ok: false,
      status: 401,
      error: 'No autorizado. Envía el header Authorization: Bearer <EXTERNAL_API_KEY>.',
    };
  }

  return { ok: true };
}

/**
 * Genera una nueva API key aleatoria con prefijo `ap_live_`.
 */
export function generateExternalApiKey(): string {
  const bytes = new Uint8Array(24);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `ap_live_${hex}`;
}

/**
 * Valida que `post_url_publica` sea `https://` válido y pertenezca al dominio oficial de la plataforma destino.
 */
export function validatePlatformPostUrl(
  rawUrl: string | undefined | null,
  plataforma: string
): PlatformUrlValidationResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'post_url_publica es obligatoria para confirmar estado PUBLICADO.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: 'post_url_publica no tiene un formato de URL válido.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      error: 'post_url_publica debe usar protocolo seguro https://.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  const normPlatform = (plataforma || '').trim().toLowerCase() as SupportedExternalPlatform;
  const allowedDomains = PLATFORM_ALLOWED_DOMAINS[normPlatform];

  if (allowedDomains && allowedDomains.length > 0) {
    const matchesDomain = allowedDomains.some(
      (domain) => host === domain || host.endsWith(`.${domain}`)
    );
    if (!matchesDomain) {
      return {
        valid: false,
        error: `El dominio "${host}" no coincide con la plataforma destino (${normPlatform}). Dominios permitidos: ${allowedDomains.join(', ')}.`,
      };
    }
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
  };
}

/**
 * Formatea la fecha programada en UTC e ISO local `UTC-4` y calcula si ya está vencida (`programado_para <= now`).
 */
export function formatExternalScheduleInfo(
  programadoPara: string | Date,
  now: Date = new Date()
): ExternalScheduleInfo {
  const progDate = programadoPara instanceof Date ? programadoPara : new Date(programadoPara);
  const safeProg = isNaN(progDate.getTime()) ? new Date(0) : progDate;

  const shifted = new Date(safeProg.getTime() + TZ_OFFSET_HOURS * 3_600_000);
  const yyyy = shifted.getUTCFullYear();
  const MM = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');

  return {
    programado_para_utc: safeProg.toISOString(),
    programado_para_local: `${yyyy}-${MM}-${dd} ${hh}:${mm}`,
    timezone: 'UTC-4',
    vencida: safeProg.getTime() <= now.getTime(),
  };
}
