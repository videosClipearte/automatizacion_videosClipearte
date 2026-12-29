// src/app/api/external/publications/route.ts
// Lista publicaciones estrictamente vencidas (programado_para <= ahora, sin adelanto),
// ordenadas programado_para ASC, excluyendo claims activos y reintentos agotados.

import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { validateExternalApiRequest } from '@/lib/external/externalApiAuth';
import {
  loadExternalApiConfig,
  loadExternalClaims,
  loadExternalLocalPaths,
  recordExternalHeartbeat,
} from '@/lib/external/externalApiState';
import { filterAndSortDuePublications } from '@/lib/external/externalPublicationMapper';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const extCfg = await loadExternalApiConfig();
    const auth = validateExternalApiRequest(request, extCfg.api_key, extCfg.enabled);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }

    const { searchParams } = new URL(request.url);
    const estadoParam = (searchParams.get('estado') || 'PROGRAMADO').trim().toUpperCase();
    const plataformaParam = (searchParams.get('plataforma') || '').trim().toLowerCase();
    const cuentaIdParam = (searchParams.get('cuenta_id') || '').trim();
    const limitParam = Math.max(1, Math.min(100, Number(searchParams.get('limit') || 20) || 20));
    const workerIdHeader = (
      searchParams.get('worker_id') ||
      request.headers.get('x-worker-id') ||
      ''
    ).trim();

    if (workerIdHeader) {
      recordExternalHeartbeat({ workerId: workerIdHeader, logPingEvent: false }).catch(() => {});
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const db = getSupabase();

    let pubQuery = db
      .from('publicaciones')
      .select('*')
      .lte('programado_para', nowIso)
      .order('programado_para', { ascending: true });

    if (estadoParam !== 'ALL') {
      pubQuery = pubQuery.eq('estado', estadoParam);
    }

    const [pubRes, accRes, campRes, claims, localPaths] = await Promise.all([
      pubQuery,
      db.from('cuentas').select('*'),
      db.from('campanas').select('*'),
      loadExternalClaims(),
      loadExternalLocalPaths(),
    ]);

    if (pubRes.error) {
      return NextResponse.json({ ok: false, error: pubRes.error.message }, { status: 500 });
    }

    const accountsById = new Map<string, Record<string, any>>();
    for (const acc of accRes.data ?? []) {
      accountsById.set(String(acc.id), acc);
    }

    const campaignsById = new Map<string, Record<string, any>>();
    for (const camp of campRes.data ?? []) {
      campaignsById.set(String(camp.id), camp);
    }

    const publications = filterAndSortDuePublications({
      pubRows: pubRes.data ?? [],
      accountsById,
      campaignsById,
      claims,
      localPaths,
      maxRetries: extCfg.max_retries,
      estadoFilter: estadoParam,
      plataformaFilter: plataformaParam || undefined,
      cuentaIdFilter: cuentaIdParam || undefined,
      limit: limitParam,
      now,
    });

    return NextResponse.json({
      ok: true,
      server_time_utc: nowIso,
      count: publications.length,
      publications,
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno en /api/external/publications' },
      { status: 500 }
    );
  }
}
