// src/lib/external/externalStatusValidator.ts
// Validación pura e idempotente de reportes de estado desde el bot externo
// respetando la máquina de estados e invariantes de AutoPublish.

import { validatePlatformPostUrl } from './externalApiAuth';
import {
  isClaimCurrentlyActive,
  type ExternalClaimEntry,
  type ExternalFileSource,
} from './externalApiState';

export type AllowedExternalReportStatus = 'PUBLICADO' | 'ENVIADO' | 'ERROR_DE_RED';

export interface ExternalStatusRequestBody {
  estado?: string;
  post_url_publica?: string;
  error_mensaje?: string;
  publicado_en?: string;
  file_source?: string;
  worker_id?: string;
  retryable?: boolean;
}

export type StatusValidationDecision =
  | {
      action: 'reject';
      httpStatus: 400 | 409;
      error: string;
    }
  | {
      action: 'idempotent_already_published';
      httpStatus: 200;
      ignoredDowngrade: boolean;
    }
  | {
      action: 'apply_publicado';
      normalizedPostUrl: string;
      publicadoEnIso: string;
      fileSource?: ExternalFileSource;
      workerId?: string;
    }
  | {
      action: 'apply_enviado';
      fileSource?: ExternalFileSource;
      workerId?: string;
    }
  | {
      action: 'apply_error';
      errorMessage: string;
      retryable: boolean;
      fileSource?: ExternalFileSource;
      workerId?: string;
    };

const VALID_STATUSES = new Set<AllowedExternalReportStatus>([
  'PUBLICADO',
  'ENVIADO',
  'ERROR_DE_RED',
]);

const VALID_FILE_SOURCES = new Set<ExternalFileSource>([
  'ruta_archivo_local',
  'local_folder',
  'google_drive',
]);

export function evaluateExternalStatusTransition(params: {
  currentEstado: string;
  currentPublicadoEn?: string | null;
  plataforma: string;
  activeClaim?: ExternalClaimEntry | null;
  body: ExternalStatusRequestBody;
  now?: Date;
}): StatusValidationDecision {
  const now = params.now ?? new Date();
  const rawStatus = String(params.body?.estado || '').trim().toUpperCase() as AllowedExternalReportStatus;

  if (!VALID_STATUSES.has(rawStatus)) {
    return {
      action: 'reject',
      httpStatus: 400,
      error: 'Estado inválido. Valores permitidos: PUBLICADO, ENVIADO, ERROR_DE_RED.',
    };
  }

  let fileSource: ExternalFileSource | undefined;
  if (params.body?.file_source !== undefined && params.body.file_source !== null && params.body.file_source !== '') {
    const rawSource = String(params.body.file_source).trim() as ExternalFileSource;
    if (!VALID_FILE_SOURCES.has(rawSource)) {
      return {
        action: 'reject',
        httpStatus: 400,
        error: 'file_source inválido. Valores permitidos: ruta_archivo_local, local_folder, google_drive.',
      };
    }
    fileSource = rawSource;
  }

  const workerId = (params.body?.worker_id || '').trim() || undefined;

  // Si existe un bloqueo vigente de OTRO worker distinto al que reporta, proteger contra condición de carrera
  if (
    workerId &&
    isClaimCurrentlyActive(params.activeClaim, now) &&
    params.activeClaim!.worker_id !== workerId
  ) {
    return {
      action: 'reject',
      httpStatus: 409,
      error: `La publicación tiene un bloqueo activo perteneciente a otro worker (${params.activeClaim!.worker_id}).`,
    };
  }

  const currentUpper = String(params.currentEstado || '').trim().toUpperCase();
  const normPlatform = String(params.plataforma || '').trim().toLowerCase();

  // Idempotencia estricta: nunca pisar ni degradar una publicación ya confirmada como PUBLICADO
  if (currentUpper === 'PUBLICADO') {
    return {
      action: 'idempotent_already_published',
      httpStatus: 200,
      ignoredDowngrade: rawStatus !== 'PUBLICADO',
    };
  }

  // Invariante crítica: YouTube nunca se degrada ni pasa a estado ENVIADO manual
  if (normPlatform === 'youtube' && rawStatus === 'ENVIADO') {
    return {
      action: 'reject',
      httpStatus: 400,
      error: 'Invariante protegida: las publicaciones de YouTube nunca se marcan como ENVIADO.',
    };
  }

  if (rawStatus === 'PUBLICADO') {
    const urlValidation = validatePlatformPostUrl(params.body.post_url_publica, normPlatform);
    if (!urlValidation.valid || !urlValidation.normalizedUrl) {
      return {
        action: 'reject',
        httpStatus: 400,
        error: urlValidation.error || 'post_url_publica inválida.',
      };
    }

    let publicadoEnIso = params.currentPublicadoEn || now.toISOString();
    if (params.body.publicado_en) {
      const parsedDate = new Date(params.body.publicado_en);
      if (isNaN(parsedDate.getTime())) {
        return {
          action: 'reject',
          httpStatus: 400,
          error: 'publicado_en debe ser una fecha ISO 8601 válida.',
        };
      }
      publicadoEnIso = parsedDate.toISOString();
    }

    return {
      action: 'apply_publicado',
      normalizedPostUrl: urlValidation.normalizedUrl,
      publicadoEnIso,
      fileSource,
      workerId,
    };
  }

  if (rawStatus === 'ENVIADO') {
    return {
      action: 'apply_enviado',
      fileSource,
      workerId,
    };
  }

  const errorMessage =
    String(params.body.error_mensaje || '').trim() || 'Error reportado por programa externo';

  return {
    action: 'apply_error',
    errorMessage,
    retryable: Boolean(params.body.retryable),
    fileSource,
    workerId,
  };
}
