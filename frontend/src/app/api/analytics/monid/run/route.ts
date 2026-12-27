// src/app/api/analytics/monid/run/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import {
  runAccountGrowthCycle,
  runNicheIntelligenceOnDemand,
} from '@/lib/monid/monidOrchestrator';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const {
      action = 'account_cycle',
      cuentaId,
      handle,
      dryRun,
      runAudit = true,
      nicheQuery,
      includePaidFollowing = false,
      maxPaidSpendUsd,
    } = body;

    if (!cuentaId && !handle) {
      return NextResponse.json(
        { success: false, error: 'Se requiere cuentaId o handle' },
        { status: 400 }
      );
    }

    let resolvedHandle = String(handle || '').trim();
    let resolvedCuentaId = String(cuentaId || 'temp_account').trim();

    if (cuentaId && !resolvedHandle) {
      const db = getSupabase();
      const { data: acc } = await db
        .from('cuentas')
        .select('id, username, plataforma')
        .eq('id', cuentaId)
        .maybeSingle();
      if (!acc) {
        return NextResponse.json(
          { success: false, error: 'Cuenta no encontrada en Supabase' },
          { status: 404 }
        );
      }
      resolvedHandle = acc.username || '';
      resolvedCuentaId = acc.id;
    }

    if (action === 'niche_intel') {
      const nicheRes = await runNicheIntelligenceOnDemand({
        cuentaId: resolvedCuentaId,
        handle: resolvedHandle,
        nicheQuery: String(nicheQuery || resolvedHandle),
        includePaidFollowing: Boolean(includePaidFollowing),
        maxPaidSpendOverrideUsd:
          typeof maxPaidSpendUsd === 'number' ? maxPaidSpendUsd : undefined,
        dryRunOverride: typeof dryRun === 'boolean' ? dryRun : undefined,
      });

      return NextResponse.json({
        success: true,
        action: 'niche_intel',
        ...nicheRes,
      });
    }

    const cycleRes = await runAccountGrowthCycle({
      cuentaId: resolvedCuentaId,
      handle: resolvedHandle,
      runAudit: Boolean(runAudit),
      dryRunOverride: typeof dryRun === 'boolean' ? dryRun : undefined,
    });

    return NextResponse.json({
      success: true,
      action: 'account_cycle',
      ...cycleRes,
    });
  } catch (err: any) {
    const status =
      err?.code === 'RATE_LIMITED'
        ? 429
        : err?.code === 'BLOCKED_POLICY' || err?.code === 'BUDGET_EXCEEDED'
        ? 403
        : 500;
    return NextResponse.json(
      {
        success: false,
        code: err?.code || 'ERROR',
        retryAfterSec: err?.retryAfterSec ?? null,
        error: err?.message || 'Error ejecutando pipeline Monid',
      },
      { status }
    );
  }
}
