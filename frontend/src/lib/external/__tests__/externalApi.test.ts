// src/lib/external/__tests__/externalApi.test.ts
// Suite de pruebas unitarias para AutoPublish External API:
// Auth Bearer timing-safe, filtrado sin adelanto + orden ASC, claims idempotentes + 409 + max_retries,
// contrato híbrido de archivos, validación de URLs por plataforma, invariante YouTube y silencio Telegram.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractBearerToken,
  formatExternalScheduleInfo,
  generateExternalApiKey,
  timingSafeTokenMatch,
  validateExternalApiRequest,
  validatePlatformPostUrl,
} from '../externalApiAuth';
import {
  InMemoryExternalStateAdapter,
  claimExternalPublication,
  loadExternalClaims,
  loadExternalLocalPaths,
  normalizeExternalApiConfig,
  recordExternalHeartbeat,
  releaseExternalClaimOnError,
  removeExternalPublicationMetadata,
  resetExternalClaimAndAttempts,
  setExternalLocalPath,
  shouldDeferTelegramToExternalBot,
} from '../externalApiState';
import {
  extractBestLocalPathFromFile,
  extractDriveFileIdPure,
  filterAndSortDuePublications,
  mapPublicationToExternalContract,
} from '../externalPublicationMapper';
import { evaluateExternalStatusTransition } from '../externalStatusValidator';

test('Autenticación Bearer: acepta clave válida y rechaza faltante, incorrecta o API deshabilitada', () => {
  const apiKey = generateExternalApiKey();
  assert.ok(apiKey.startsWith('ap_live_'));
  assert.equal(timingSafeTokenMatch(apiKey, apiKey), true);
  assert.equal(timingSafeTokenMatch(apiKey, `${apiKey}x`), false);
  assert.equal(extractBearerToken(`Bearer   ${apiKey}  `), apiKey);

  const validReq = new Request('https://app.local/api/external/ping', {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  assert.deepEqual(validateExternalApiRequest(validReq, apiKey, true), { ok: true });

  const badReq = new Request('https://app.local/api/external/ping', {
    headers: { Authorization: 'Bearer clave_incorrecta' },
  });
  const badRes = validateExternalApiRequest(badReq, apiKey, true);
  assert.equal(badRes.ok, false);
  if (!badRes.ok) assert.equal(badRes.status, 401);

  const disabledRes = validateExternalApiRequest(validReq, apiKey, false);
  assert.equal(disabledRes.ok, false);
  if (!disabledRes.ok) assert.equal(disabledRes.status, 503);
});

test('Validación de post_url_publica: exige https:// y dominio exacto de plataforma', () => {
  assert.equal(
    validatePlatformPostUrl('https://www.tiktok.com/@cuenta/video/7450000000000000001', 'tiktok').valid,
    true
  );
  assert.equal(
    validatePlatformPostUrl('http://www.tiktok.com/@cuenta/video/7450000000000000001', 'tiktok').valid,
    false
  );
  assert.equal(
    validatePlatformPostUrl('https://www.instagram.com/reel/C12345/', 'tiktok').valid,
    false
  );
  assert.equal(
    validatePlatformPostUrl('https://youtu.be/dQw4w9WgXcQ', 'youtube').valid,
    true
  );
  assert.equal(
    validatePlatformPostUrl('https://fb.watch/abc123xyz/', 'facebook').valid,
    true
  );
});

test('Sin adelanto + Orden ASC + Resolución Híbrida (ruta_archivo_local -> local_folder -> google_drive)', () => {
  const now = new Date('2026-12-29T18:30:00.000Z');
  const accountsById = new Map([
    [
      'acc_tt',
      {
        id: 'acc_tt',
        username: '@kriptotips',
        plataforma: 'tiktok',
        profile_url: 'https://www.tiktok.com/@kriptotips',
      },
    ],
  ]);
  const campaignsById = new Map([
    [
      'camp_1',
      {
        id: 'camp_1',
        nombre: 'Campaña Cripto',
        hashtags_base: '#cripto #bitcoin',
      },
    ],
  ]);

  const pubRows = [
    // Futura (+15 min) -> NO debe aparecer (sin adelanto)
    {
      id: 'pub_futura',
      cuenta_id: 'acc_tt',
      campana_id: 'camp_1',
      titulo: 'clip_futuro',
      descripcion_aprobada_ia: 'Copy futuro #cripto',
      drive_file_url: 'https://drive.google.com/file/d/1FutureFileId123456/view',
      programado_para: '2026-12-29T18:45:00.000Z',
      estado: 'PROGRAMADO',
    },
    // Vencida más reciente (-10 min)
    {
      id: 'pub_reciente',
      cuenta_id: 'acc_tt',
      campana_id: 'camp_1',
      titulo: 'clip_002',
      descripcion_aprobada_ia: '<!--FILE_NAME:clip_002.mp4-->Copy reciente\n#cripto #bitcoin',
      drive_file_url: 'https://drive.google.com/file/d/1DriveFileAbc123456789/view?usp=sharing',
      programado_para: '2026-12-29T18:20:00.000Z',
      estado: 'PROGRAMADO',
    },
    // Vencida más antigua (-60 min) con ruta_archivo_local en fallback
    {
      id: 'pub_antigua',
      cuenta_id: 'acc_tt',
      campana_id: 'camp_1',
      titulo: 'clip_001',
      descripcion_aprobada_ia: 'Copy antiguo\n#cripto #bitcoin',
      drive_file_url: '#',
      programado_para: '2026-12-29T17:30:00.000Z',
      estado: 'PROGRAMADO',
    },
  ];

  const items = filterAndSortDuePublications({
    pubRows,
    accountsById,
    campaignsById,
    claims: {},
    localPaths: { pub_antigua: 'C:\\Videos\\TikTok\\clip_001.mp4' },
    maxRetries: 3,
    now,
  });

  // Solo las 2 vencidas, ordenadas de la más antigua a la más reciente
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'pub_antigua');
  assert.equal(items[1].id, 'pub_reciente');

  // Verificar prioridad híbrida y horario UTC-4 en pub_antigua
  assert.equal(items[0].archivo.ruta_archivo_local, 'C:\\Videos\\TikTok\\clip_001.mp4');
  assert.deepEqual(items[0].archivo.resolucion_sugerida, [
    'ruta_archivo_local',
    'local_folder',
    'google_drive',
  ]);
  assert.equal(items[0].horario.programado_para_local, '2026-12-29 13:30');
  assert.equal(items[0].horario.vencida, true);

  // Verificar Drive download URL y limpieza de tags en pub_reciente
  assert.equal(extractDriveFileIdPure(pubRows[1].drive_file_url), '1DriveFileAbc123456789');
  assert.equal(
    items[1].archivo.drive_download_url,
    'https://drive.google.com/uc?export=download&id=1DriveFileAbc123456789'
  );
  assert.equal(items[1].archivo.nombre_archivo, 'clip_002.mp4');
  assert.equal(items[1].publicacion.descripcion, 'Copy reciente\n#cripto #bitcoin');
});

test('Claim idempotente: renueva mismo worker, devuelve conflict a otro worker y agota max_retries', async () => {
  const adapter = new InMemoryExternalStateAdapter();
  const t0 = new Date('2026-12-29T18:00:00.000Z');

  // 1) Primer reclamo por bot-A -> attempt_count = 1
  const c1 = await claimExternalPublication({
    publicacionId: 'pub_1',
    workerId: 'bot-A',
    ttlMinutes: 15,
    maxRetries: 2,
    now: t0,
    adapter,
  });
  assert.equal(c1.status, 'claimed');
  assert.equal(c1.claim.attempt_count, 1);

  // 2) Mismo bot-A reintenta 5 min después -> renueva TTL SIN subir attempt_count
  const t5 = new Date('2026-12-29T18:05:00.000Z');
  const cRenew = await claimExternalPublication({
    publicacionId: 'pub_1',
    workerId: 'bot-A',
    ttlMinutes: 15,
    maxRetries: 2,
    now: t5,
    adapter,
  });
  assert.equal(cRenew.status, 'renewed');
  assert.equal(cRenew.claim.attempt_count, 1);

  // 3) Otro worker bot-B intenta mientras está vigente -> conflict (409)
  const cConflict = await claimExternalPublication({
    publicacionId: 'pub_1',
    workerId: 'bot-B',
    ttlMinutes: 15,
    maxRetries: 2,
    now: t5,
    adapter,
  });
  assert.equal(cConflict.status, 'conflict');

  // 4) Expira el TTL (25 min después) -> bot-B puede reclamar el intento 2/2
  const t30 = new Date('2026-12-29T18:30:00.000Z');
  const c2 = await claimExternalPublication({
    publicacionId: 'pub_1',
    workerId: 'bot-B',
    ttlMinutes: 15,
    maxRetries: 2,
    now: t30,
    adapter,
  });
  assert.equal(c2.status, 'claimed');
  assert.equal(c2.claim.attempt_count, 2);

  // 5) Fallo reportado libera bloqueo conservando attempt_count = 2 -> siguiente claim da exhausted
  const rel = await releaseExternalClaimOnError({
    publicacionId: 'pub_1',
    errorMessage: 'Timeout de red',
    maxRetries: 2,
    adapter,
  });
  assert.equal(rel.exhausted, true);

  const c3 = await claimExternalPublication({
    publicacionId: 'pub_1',
    workerId: 'bot-B',
    ttlMinutes: 15,
    maxRetries: 2,
    now: new Date('2026-12-29T18:35:00.000Z'),
    adapter,
  });
  assert.equal(c3.status, 'exhausted');

  // 6) Limpieza al reprogramar / eliminar
  await setExternalLocalPath('pub_1', 'C:\\Videos\\a.mp4', adapter);
  await resetExternalClaimAndAttempts('pub_1', adapter);
  assert.equal((await loadExternalClaims(adapter))['pub_1'], undefined);
  await removeExternalPublicationMetadata('pub_1', adapter);
  assert.equal((await loadExternalLocalPaths(adapter))['pub_1'], undefined);
});

test('Transiciones de estado: idempotencia en PUBLICADO y protección de invariante YouTube', () => {
  const now = new Date('2026-12-29T19:00:00.000Z');

  // Si ya está PUBLICADO, un segundo POST PUBLICADO o incluso ERROR_DE_RED es idempotente y no degrada
  const idem1 = evaluateExternalStatusTransition({
    currentEstado: 'PUBLICADO',
    currentPublicadoEn: '2026-12-29T18:50:00.000Z',
    plataforma: 'tiktok',
    body: {
      estado: 'PUBLICADO',
      post_url_publica: 'https://www.tiktok.com/@user/video/7450000000000000001',
    },
    now,
  });
  assert.equal(idem1.action, 'idempotent_already_published');
  if (idem1.action === 'idempotent_already_published') {
    assert.equal(idem1.ignoredDowngrade, false);
  }

  const idem2 = evaluateExternalStatusTransition({
    currentEstado: 'PUBLICADO',
    currentPublicadoEn: '2026-12-29T18:50:00.000Z',
    plataforma: 'tiktok',
    body: { estado: 'ERROR_DE_RED', error_mensaje: 'tardío' },
    now,
  });
  assert.equal(idem2.action, 'idempotent_already_published');
  if (idem2.action === 'idempotent_already_published') {
    assert.equal(idem2.ignoredDowngrade, true);
  }

  // YouTube jamás acepta ENVIADO
  const ytEnviado = evaluateExternalStatusTransition({
    currentEstado: 'PROGRAMADO',
    plataforma: 'youtube',
    body: { estado: 'ENVIADO' },
    now,
  });
  assert.equal(ytEnviado.action, 'reject');
  if (ytEnviado.action === 'reject') assert.equal(ytEnviado.httpStatus, 400);

  // Confirmación válida con file_source
  const okPub = evaluateExternalStatusTransition({
    currentEstado: 'PROGRAMADO',
    plataforma: 'instagram',
    body: {
      estado: 'PUBLICADO',
      post_url_publica: 'https://www.instagram.com/reel/C99887766/',
      file_source: 'ruta_archivo_local',
      worker_id: 'bot-pc',
    },
    now,
  });
  assert.equal(okPub.action, 'apply_publicado');
  if (okPub.action === 'apply_publicado') {
    assert.equal(okPub.fileSource, 'ruta_archivo_local');
    assert.equal(okPub.normalizedPostUrl, 'https://www.instagram.com/reel/C99887766/');
  }
});

test('Convivencia Telegram: silencia dentro de ventana de gracia si el bot tiene heartbeat activo y cae a Telegram si vence', async () => {
  const adapter = new InMemoryExternalStateAdapter();
  const now = new Date('2026-12-29T20:00:00.000Z');
  const cfg = normalizeExternalApiConfig({
    enabled: true,
    api_key: 'ap_live_test',
    silence_telegram_when_active: true,
    telegram_grace_minutes: 20,
    managed_platforms: ['tiktok'],
  });

  const logs = await recordExternalHeartbeat({
    workerId: 'bot-pc',
    now: new Date('2026-12-29T19:55:00.000Z'),
    adapter,
  });

  // 5 min vencido en TikTok con heartbeat fresco -> reservar para bot externo (silenciar Telegram)
  assert.equal(
    shouldDeferTelegramToExternalBot({
      plataforma: 'tiktok',
      minutesOverdue: 5,
      publicacionId: 'pub_tt',
      config: cfg,
      logs,
      claims: {},
      now,
    }),
    true
  );

  // 25 min vencido sin claim (>= 20 min gracia) -> liberar a Telegram como respaldo
  assert.equal(
    shouldDeferTelegramToExternalBot({
      plataforma: 'tiktok',
      minutesOverdue: 25,
      publicacionId: 'pub_tt',
      config: cfg,
      logs,
      claims: {},
      now,
    }),
    false
  );

  // YouTube nunca se silencia/desvía por esta regla
  assert.equal(
    shouldDeferTelegramToExternalBot({
      plataforma: 'youtube',
      minutesOverdue: 2,
      publicacionId: 'pub_yt',
      config: cfg,
      logs,
      claims: {},
      now,
    }),
    false
  );

  // Verificar mapeo YouTube respeta separación nombre_archivo vs titulo_youtube
  const mappedYt = mapPublicationToExternalContract({
    pubRow: {
      id: 'pub_yt',
      cuenta_id: 'acc_yt',
      titulo: 'archivo_interno_01',
      nombre_archivo: 'archivo_interno_01',
      titulo_youtube: 'Título Viral Visible #Shorts',
      descripcion_aprobada_ia: 'Descripción Short',
      programado_para: '2026-12-29T19:58:00.000Z',
      estado: 'PROGRAMADO',
    },
    accountRow: { id: 'acc_yt', username: 'micanal', plataforma: 'youtube' },
    now,
  });
  assert.equal(mappedYt.archivo.nombre_archivo, 'archivo_interno_01');
  assert.equal(mappedYt.publicacion.titulo_youtube, 'Título Viral Visible #Shorts');
  assert.equal(mappedYt.publicacion.nombre_publicacion, 'Título Viral Visible #Shorts');
  assert.equal(formatExternalScheduleInfo('2026-12-29T19:58:00.000Z', now).vencida, true);
});

test('extractBestLocalPathFromFile: usa path real o defaultLocalFolder y nunca guarda solo el nombre', () => {
  assert.deepEqual(
    extractBestLocalPathFromFile({
      name: 'clip_042.mp4',
      path: 'C:\\Videos\\TikTok\\clip_042.mp4',
      webkitRelativePath: 'TikTok/clip_042.mp4',
    }),
    { value: 'C:\\Videos\\TikTok\\clip_042.mp4', isFullPath: true }
  );

  // Con carpeta base Windows: arma ruta exacta completa
  assert.deepEqual(
    extractBestLocalPathFromFile({ name: 'clip_042.mp4' }, 'C:\\Videos\\TikTok\\'),
    { value: 'C:\\Videos\\TikTok\\clip_042.mp4', isFullPath: true }
  );

  // Con carpeta base + webkitRelativePath
  assert.deepEqual(
    extractBestLocalPathFromFile(
      { name: 'clip_042.mp4', webkitRelativePath: 'Lote1/clip_042.mp4' },
      'C:\\Videos'
    ),
    { value: 'C:\\Videos\\Lote1\\clip_042.mp4', isFullPath: true }
  );

  // Sin file.path y sin carpeta base: devuelve vacío (NO contamina con solo el nombre)
  assert.deepEqual(extractBestLocalPathFromFile({ name: 'clip_042.mp4' }), {
    value: '',
    isFullPath: false,
  });
});
