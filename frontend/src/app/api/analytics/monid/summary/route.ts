// src/app/api/analytics/monid/summary/route.ts
// Lectura 100% desde BD (0 llamadas a Monid API, $0.00).
import { NextRequest, NextResponse } from 'next/server';
import { getAccountGrowthSummaryFromDb } from '@/lib/monid/monidOrchestrator';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const cuentaId = req.nextUrl.searchParams.get('cuenta_id') || '';
    if (!cuentaId) {
      return NextResponse.json(
        { success: false, error: 'Parámetro cuenta_id requerido' },
        { status: 400 }
      );
    }

    const summary = await getAccountGrowthSummaryFromDb(cuentaId);
    return NextResponse.json({
      success: true,
      ...summary,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error cargando resumen Monid' },
      { status: 500 }
    );
  }
}
