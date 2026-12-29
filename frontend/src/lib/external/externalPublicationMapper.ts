// src/lib/external/externalPublicationMapper.ts
// Mapeador puro (sin dependencias de DOM/React) hacia el contrato JSON oficial
// de AutoPublish External API, incluyendo resolución híbrida de archivos y filtrado sin adelanto.

import { formatExternalScheduleInfo, type ExternalScheduleInfo } from './externalApiAuth';
import {
  isClaimCurrentlyActive,
  type ExternalClaimEntry,
  type ExternalClaimsMap,
  type ExternalFileSource,
  type ExternalLocalPathsMap,
} from './externalApiState';

export interface ExternalPublicationPayload {
  id: string;
  estado: string;
  horario: ExternalScheduleInfo;
  destino: {
    cuenta_id: string;
    plataforma: string;
    username: string;
    profile_url: string;
  };
  publicacion: {
    nombre_publicacion: string;
    titulo_youtube: string | null;
    descripcion: string;
    thumbnail_url: string | null;
    post_url_publica: string | null;
  };
  archivo: {
    nombre_archivo: string;
    ruta_archivo_local: string | null;
    resolucion_sugerida: ExternalFileSource[];
    drive_file_id: string | null;
    drive_file_url: string | null;
    drive_download_url: string | null;
  };
  bloqueo: {
    claimed_by: string | null;
    claimed_until_utc: string | null;
    attempt_count: number;
  };
  campana: {
    id: string;
    nombre: string;
    hashtags_base: string;
  } | null;
}

/**
 * Une una carpeta base local (ej. `C:\Videos\TikTok` o `/Users/x/Videos`) con un nombre de archivo o ruta relativa
 * preservando el separador de la carpeta base (`\` en Windows, `/` en POSIX).
 */
export function joinLocalFolderAndFile(folder: string, fileOrRelativePath: string): string {
  const cleanFolder = folder.trim().replace(/[\\/]+$/, '');
  const cleanRel = fileOrRelativePath.trim().replace(/^[\\/]+/, '');
  if (!cleanFolder) return '';
  if (!cleanRel) return cleanFolder;

  const isWindows = cleanFolder.includes('\\') || /^[a-zA-Z]:/.test(cleanFolder);
  const sep = isWindows ? '\\' : '/';
  const normalizedRel = cleanRel.replace(/[\\/]+/g, sep);
  return `${cleanFolder}${sep}${normalizedRel}`;
}

/**
 * Obtiene la ubicación local EXACTA disponible de un `File` sin contaminar con el nombre solo:
 * 1. `file.path` (si la app corre en Electron/Tauri/desktop wrapper).
 * 2. `defaultLocalFolder` + (`file.webkitRelativePath` o `file.name`), si el usuario configuró su carpeta base.
 * 3. Vacío (`''`) en navegadores web estándar sin carpeta base (nunca guarda solo `clip.mp4`).
 */
export function extractBestLocalPathFromFile(
  file: {
    name?: string | null;
    path?: string | null;
    webkitRelativePath?: string | null;
  },
  defaultLocalFolder?: string | null
): { value: string; isFullPath: boolean } {
  const desktopPath = typeof file?.path === 'string' ? file.path.trim() : '';
  if (desktopPath) {
    return { value: desktopPath, isFullPath: true };
  }

  const baseFolder = typeof defaultLocalFolder === 'string' ? defaultLocalFolder.trim() : '';
  const relativePath =
    typeof file?.webkitRelativePath === 'string' ? file.webkitRelativePath.trim() : '';
  const fileName = typeof file?.name === 'string' ? file.name.trim() : '';

  if (baseFolder && (relativePath || fileName)) {
    return {
      value: joinLocalFolderAndFile(baseFolder, relativePath || fileName),
      isFullPath: true,
    };
  }

  return { value: '', isFullPath: false };
}

/**
 * Extrae el File ID de Google Drive desde enlaces `/file/d/ID`, `?id=ID` o IDs directos.
 */
export function extractDriveFileIdPure(urlOrId?: string | null): string | null {
  if (!urlOrId || typeof urlOrId !== 'string') return null;
  const trimmed = urlOrId.trim();
  if (!trimmed || trimmed === '#' || trimmed.length < 5) return null;

  const matchView = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (matchView && matchView[1]) return matchView[1];

  const matchId = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (matchId && matchId[1]) return matchId[1];

  if (!trimmed.includes('/') && !trimmed.includes('?') && /^[a-zA-Z0-9_-]{15,60}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

/**
 * Limpia comentarios técnicos `<!--FILE_NAME:...-->` / `<!--YT_TITLE:...-->` de `descripcion_aprobada_ia`.
 */
export function cleanExternalDescription(rawDesc?: string | null): string {
  if (!rawDesc) return '';
  return rawDesc
    .replace(/<!--FILE_NAME:.*?-->\s*/g, '')
    .replace(/<!--YT_TITLE:.*?-->\s*/g, '')
    .trim();
}

/**
 * Construye el contrato JSON completo de una publicación para el programa externo.
 */
export function mapPublicationToExternalContract(params: {
  pubRow: Record<string, any>;
  accountRow?: Record<string, any> | null;
  campaignRow?: Record<string, any> | null;
  claim?: ExternalClaimEntry | null;
  fallbackLocalPath?: string | null;
  now?: Date;
}): ExternalPublicationPayload {
  const { pubRow, accountRow, campaignRow, claim, fallbackLocalPath } = params;
  const now = params.now ?? new Date();

  const rawDesc = String(pubRow.descripcion_aprobada_ia ?? '');
  const tagFileMatch = rawDesc.match(/<!--FILE_NAME:(.*?)-->/);
  const tagYtMatch = rawDesc.match(/<!--YT_TITLE:(.*?)-->/);

  const tagFileName = tagFileMatch ? tagFileMatch[1].trim() : '';
  const tagYtTitle = tagYtMatch ? tagYtMatch[1].trim() : '';

  const plataforma = String(accountRow?.plataforma || 'tiktok').toLowerCase();
  const isYouTube = plataforma === 'youtube';

  // Solo `nombre_archivo` identifica el archivo para búsqueda en carpeta local y anti-duplicados
  const canonicalFileName = (
    pubRow.nombre_archivo ||
    tagFileName ||
    pubRow.titulo ||
    ''
  ).trim();

  const youtubeTitle = (pubRow.titulo_youtube || tagYtTitle || '').trim() || null;
  const publicationDisplayName = isYouTube
    ? youtubeTitle || String(pubRow.titulo || canonicalFileName)
    : String(pubRow.titulo || canonicalFileName);

  const rawDriveUrl = String(pubRow.drive_file_url || '').trim();
  const validDriveUrl = rawDriveUrl && rawDriveUrl !== '#' ? rawDriveUrl : null;
  const driveFileId = extractDriveFileIdPure(validDriveUrl);
  const driveFileUrl = validDriveUrl
    ? validDriveUrl.startsWith('http')
      ? validDriveUrl
      : driveFileId
      ? `https://drive.google.com/file/d/${driveFileId}/view`
      : null
    : null;
  const driveDownloadUrl = driveFileId
    ? `https://drive.google.com/uc?export=download&id=${driveFileId}`
    : null;

  const resolvedLocalPath =
    String(pubRow.ruta_archivo_local ?? fallbackLocalPath ?? '').trim() || null;

  const rawThumb = String(pubRow.thumbnail_url || '').trim();
  const fallbackThumbColor = String(pubRow.thumbnail_color || '').trim();
  const thumbnailUrl = rawThumb
    ? rawThumb
    : fallbackThumbColor.startsWith('http') || fallbackThumbColor.startsWith('data:image')
    ? fallbackThumbColor
    : null;

  const activeClaim = isClaimCurrentlyActive(claim, now);

  return {
    id: String(pubRow.id),
    estado: String(pubRow.estado || 'PROGRAMADO'),
    horario: formatExternalScheduleInfo(pubRow.programado_para, now),
    destino: {
      cuenta_id: String(accountRow?.id || pubRow.cuenta_id || ''),
      plataforma,
      username: String(accountRow?.username || '').replace(/^@/, ''),
      profile_url: String(accountRow?.profile_url || ''),
    },
    publicacion: {
      nombre_publicacion: publicationDisplayName,
      titulo_youtube: youtubeTitle,
      descripcion: cleanExternalDescription(rawDesc),
      thumbnail_url: thumbnailUrl,
      post_url_publica:
        pubRow.post_url_publica && pubRow.post_url_publica !== '#'
          ? String(pubRow.post_url_publica).trim()
          : null,
    },
    archivo: {
      nombre_archivo: canonicalFileName,
      ruta_archivo_local: resolvedLocalPath,
      resolucion_sugerida: ['ruta_archivo_local', 'local_folder', 'google_drive'],
      drive_file_id: driveFileId,
      drive_file_url: driveFileUrl,
      drive_download_url: driveDownloadUrl,
    },
    bloqueo: {
      claimed_by: activeClaim ? claim!.worker_id : null,
      claimed_until_utc: activeClaim ? claim!.claimed_until : null,
      attempt_count: Number(claim?.attempt_count) || 0,
    },
    campana: campaignRow
      ? {
          id: String(campaignRow.id),
          nombre: String(campaignRow.nombre || ''),
          hashtags_base: String(campaignRow.hashtags_base || ''),
        }
      : null,
  };
}

/**
 * Filtra publicaciones estrictamente vencidas (`programado_para <= now`, SIN adelanto),
 * excluye bloqueos vigentes y reintentos agotados, y ordena `programado_para ASC`.
 */
export function filterAndSortDuePublications(params: {
  pubRows: Array<Record<string, any>>;
  accountsById: Map<string, Record<string, any>>;
  campaignsById: Map<string, Record<string, any>>;
  claims: ExternalClaimsMap;
  localPaths: ExternalLocalPathsMap;
  maxRetries: number;
  estadoFilter?: string;
  plataformaFilter?: string;
  cuentaIdFilter?: string;
  limit?: number;
  now?: Date;
}): ExternalPublicationPayload[] {
  const now = params.now ?? new Date();
  const targetEstado = (params.estadoFilter || 'PROGRAMADO').trim().toUpperCase();
  const targetPlatform = (params.plataformaFilter || '').trim().toLowerCase();
  const targetCuentaId = (params.cuentaIdFilter || '').trim();
  const limit = Math.max(1, Math.min(100, Number(params.limit ?? 20) || 20));

  const eligibleRows = params.pubRows.filter((row) => {
    if (!row || !row.id) return false;
    const rowEstado = String(row.estado || '').toUpperCase();
    if (targetEstado !== 'ALL' && rowEstado !== targetEstado) return false;

    // Sin adelanto: solo publicaciones cuya hora ya se cumplió (programado_para <= ahora)
    const progTime = new Date(row.programado_para).getTime();
    if (isNaN(progTime) || progTime > now.getTime()) return false;

    const account = params.accountsById.get(String(row.cuenta_id));
    if (targetCuentaId) {
      const cleanFilter = targetCuentaId.replace(/^@/, '').toLowerCase();
      const rowAccUsername = String(account?.username || '').replace(/^@/, '').toLowerCase();
      if (String(row.cuenta_id) !== targetCuentaId && rowAccUsername !== cleanFilter) {
        return false;
      }
    }

    if (targetPlatform) {
      const rowPlatform = String(account?.plataforma || '').toLowerCase();
      if (rowPlatform !== targetPlatform) return false;
    }

    const claim = params.claims[String(row.id)];
    if (isClaimCurrentlyActive(claim, now)) return false;
    if (rowEstado === 'PROGRAMADO' && (Number(claim?.attempt_count) || 0) >= params.maxRetries) {
      return false;
    }

    return true;
  });

  // Orden cronológico estricto: de la más antigua vencida a la más reciente
  eligibleRows.sort((a, b) => {
    const diff = new Date(a.programado_para).getTime() - new Date(b.programado_para).getTime();
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });

  return eligibleRows.slice(0, limit).map((pubRow) =>
    mapPublicationToExternalContract({
      pubRow,
      accountRow: params.accountsById.get(String(pubRow.cuenta_id)) ?? null,
      campaignRow: params.campaignsById.get(String(pubRow.campana_id)) ?? null,
      claim: params.claims[String(pubRow.id)] ?? null,
      fallbackLocalPath: params.localPaths[String(pubRow.id)] ?? null,
      now,
    })
  );
}
