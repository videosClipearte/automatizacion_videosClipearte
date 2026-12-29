// src/app/api/external/publications/[id]/claim/route.ts
// Bloqueo anti-duplicados idempotente con TTL y control de reintentos (max_retries).

import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { loadAppConfig } from '@/lib/services/appConfigService';
import { sendTelegramMessage } from '@/lib/services/telegramService';
import { createNotification } from '@/lib/services/notificationService';
import { validateExternalApiRequest } from '@/lib/external/externalApiAuth';
import {
  appendExternalApiLog,
  claimExternalPublication,
  loadExternalApiConfig,
} from '@/lib/external/externalApiState';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const extCfg = await loadExternalApiConfig();
    const auth = validateExternalApiRequest(request, extCfg.api_key, extCfg.enabled);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!id) {
      return NextResponse.json({ ok: false, error: 'ID de publicación requerido.' }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const workerId = String(
      body?.worker_id || request.headers.get('x-worker-id') || 'external-bot'
    ).trim();
    const ttlMinutes =
      body?.ttl_minutes !== undefined ? Number(body.ttl_minutes) : extCfg.claim_ttl_minutes;

    const db = getSupabase();
    const { data: pubRow, error: pubErr } = await db
      .from('publicaciones')
      .select('id, titulo, estado, cuenta_id')
      .eq('id', id)
      .maybeSingle();

    if (pubErr) {
      return NextResponse.json({ ok: false, error: pubErr.message }, { status: 500 });
    }
    if (!pubRow) {
      return NextResponse.json({ ok: false, error: 'Publicación no encontrada.' }, { status: 404 });
    }

    if (pubRow.estado === 'PUBLICADO' || pubRow.estado === 'CANCELADO') {
      return NextResponse.json(
        {
          ok: false,
          error: `No se puede reclamar una publicación en estado ${pubRow.estado}.`,
          estado: pubRow.estado,
        },
        { status: 409 }
      );
    }

    const outcome = await claimExternalPublication({
      publicacionId: id,
      workerId,
      ttlMinutes,
      maxRetries: extCfg.max_retries,
    });

    if (outcome.status === 'conflict') {
      await appendExternalApiLog({
        action: 'claim',
        status: 'conflict',
        publicacion_id: id,
        worker_id: workerId,
        detail: `Bloqueada por ${outcome.claim.worker_id} hasta ${outcome.claim.claimed_until}`,
      });

      return NextResponse.json(
        {
          ok: false,
          error: 'La publicación ya está reclamada por otro worker activo.',
          claimed_by: outcome.claim.worker_id,
          claimed_until_utc: outcome.claim.claimed_until,
        },
        { status: 409 }
      );
    }

    if (outcome.status === 'exhausted') {
      const nowIso = new Date().toISOString();
      await db
        .from('publicaciones')
        .update({ estado: 'ERROR_DE_RED', ultimo_aviso_en: nowIso, updated_at: nowIso })
        .eq('id', id);

      await appendExternalApiLog({
        action: 'retries_exhausted',
        status: 'error',
        publicacion_id: id,
        worker_id: workerId,
        detail: `Agotados ${outcome.claim.attempt_count}/${outcome.max_retries} intentos. Marcada como ERROR_DE_RED.`,
      });

      try {
        await createNotification({
          tipo: 'error',
          titulo: 'Bot externo agotó reintentos',
          mensaje: `"${pubRow.titulo}" pasó a ERROR_DE_RED tras agotar ${outcome.max_retries} intentos en la API Externa.`,
          video_id: id,
          cuenta_id: pubRow.cuenta_id,
          origen: 'sistema',
        });

        const cfg = await loadAppConfig();
        const botToken = (cfg.telegram_bot_token || process.env.TELEGRAM_BOT_TOKEN || '').trim();
        const targetChat = (
          cfg.telegram_group_id ||
          cfg.telegram_admin_chat_id ||
          process.env.TELEGRAM_GROUP_ID ||
          ''
        ).trim();
        if (botToken && targetChat) {
          await sendTelegramMessage(
            botToken,
            targetChat,
            `🚨 <b>API Externa · Reintentos agotados (${outcome.max_retries}/${outcome.max_retries})</b>\n📺 <b>${pubRow.titulo}</b>\n⚠️ La publicación se marcó en <b>ERROR_DE_RED</b>. Último detalle: ${outcome.claim.last_error || 'Sin respuesta del bot antes de expirar el TTL'}.`,
            'HTML'
          );
        }
      } catch {}

      return NextResponse.json(
        {
          ok: false,
          error: `Se agotó el límite de ${outcome.max_retries} intentos para esta publicación.`,
          estado: 'ERROR_DE_RED',
          attempt_count: outcome.claim.attempt_count,
          max_retries: outcome.max_retries,
        },
        { status: 422 }
      );
    }

    if (outcome.status === 'claimed') {
      await appendExternalApiLog({
        action: 'claim',
        status: 'ok',
        publicacion_id: id,
        worker_id: workerId,
        detail: `Intento ${outcome.claim.attempt_count}/${outcome.max_retries} · TTL hasta ${outcome.claim.claimed_until}`,
      });
    }

    return NextResponse.json({
      ok: true,
      renewed: outcome.status === 'renewed',
      publication_id: id,
      worker_id: outcome.claim.worker_id,
      claimed_at_utc: outcome.claim.claimed_at,
      claimed_until_utc: outcome.claim.claimed_until,
      attempt_count: outcome.claim.attempt_count,
      max_retries: outcome.max_retries,
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno en /api/external/publications/[id]/claim' },
      { status: 500 }
    );
  }
}
