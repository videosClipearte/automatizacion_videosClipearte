// src/app/api/external/accounts/route.ts
// Lista cuentas configuradas para que el programa externo identifique exactamente qué cuenta publica.

import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { validateExternalApiRequest } from '@/lib/external/externalApiAuth';
import { loadExternalApiConfig } from '@/lib/external/externalApiState';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const extCfg = await loadExternalApiConfig();
    const auth = validateExternalApiRequest(request, extCfg.api_key, extCfg.enabled);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }

    const { searchParams } = new URL(request.url);
    const plataformaParam = (searchParams.get('plataforma') || '').trim().toLowerCase();
    const activoParam = (searchParams.get('activo') ?? 'true').trim().toLowerCase();

    const db = getSupabase();
    const { data, error } = await db
      .from('cuentas')
      .select('id, username, plataforma, profile_url, activo, publicaciones_estimadas_diarias')
      .order('created_at', { ascending: true });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    const filtered = (data ?? []).filter((acc: any) => {
      if (plataformaParam && String(acc.plataforma || '').toLowerCase() !== plataformaParam) {
        return false;
      }
      if (activoParam === 'true' && acc.activo === false) return false;
      if (activoParam === 'false' && acc.activo !== false) return false;
      return true;
    });

    const accounts = filtered.map((acc: any) => ({
      id: String(acc.id),
      username: String(acc.username || '').replace(/^@/, ''),
      plataforma: String(acc.plataforma || '').toLowerCase(),
      profile_url: String(acc.profile_url || ''),
      activo: Boolean(acc.activo ?? true),
      publicaciones_estimadas_diarias: Number(acc.publicaciones_estimadas_diarias ?? 3),
    }));

    return NextResponse.json({
      ok: true,
      count: accounts.length,
      accounts,
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno en /api/external/accounts' },
      { status: 500 }
    );
  }
}
