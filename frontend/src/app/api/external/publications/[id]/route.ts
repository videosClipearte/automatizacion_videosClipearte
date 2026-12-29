// src/app/api/external/publications/[id]/route.ts
// Devuelve el contrato JSON completo de una publicación específica por su ID.

import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { validateExternalApiRequest } from '@/lib/external/externalApiAuth';
import {
  loadExternalApiConfig,
  loadExternalClaims,
  loadExternalLocalPaths,
} from '@/lib/external/externalApiState';
import { mapPublicationToExternalContract } from '@/lib/external/externalPublicationMapper';

export const dynamic = 'force-dynamic';

export async function GET(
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

    const db = getSupabase();
    const [pubRes, claims, localPaths] = await Promise.all([
      db.from('publicaciones').select('*').eq('id', id).maybeSingle(),
      loadExternalClaims(),
      loadExternalLocalPaths(),
    ]);

    if (pubRes.error) {
      return NextResponse.json({ ok: false, error: pubRes.error.message }, { status: 500 });
    }
    if (!pubRes.data) {
      return NextResponse.json({ ok: false, error: 'Publicación no encontrada.' }, { status: 404 });
    }

    const pubRow = pubRes.data;
    const [accRes, campRes] = await Promise.all([
      pubRow.cuenta_id
        ? db.from('cuentas').select('*').eq('id', pubRow.cuenta_id).maybeSingle()
        : Promise.resolve({ data: null }),
      pubRow.campana_id
        ? db.from('campanas').select('*').eq('id', pubRow.campana_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    const publication = mapPublicationToExternalContract({
      pubRow,
      accountRow: accRes.data ?? null,
      campaignRow: campRes.data ?? null,
      claim: claims[id] ?? null,
      fallbackLocalPath: localPaths[id] ?? null,
      now: new Date(),
    });

    return NextResponse.json({
      ok: true,
      publication,
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno en /api/external/publications/[id]' },
      { status: 500 }
    );
  }
}
