// src/app/api/cron/monid-growth/route.ts
// Job diario automático (01:15 UTC, tras el reset 00:00 UTC de Monid):
// Ejecuta Etapas 1 → 2 → 3 (100% gratis, $0.00) para todas las cuentas TikTok activas.
import { NextResponse } from 'next/server';
import { getSupabase } from '@/lib/supabase';
import { runAccountGrowthCycle } from '@/lib/monid/monidOrchestrator';
import { SupabaseMonidStorage } from '@/lib/monid/monidQuotaStore';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  try {
    const db = getSupabase();
    const { data: tiktokAccounts, error } = await db
      .from('cuentas')
      .select('*')
      .eq('plataforma', 'tiktok')
      .eq('activo', true);

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    if (!tiktokAccounts || tiktokAccounts.length === 0) {
      return NextResponse.json({
        success: true,
        processed: 0,
        message: 'No hay cuentas activas de TikTok registradas.',
      });
    }

    const storage = new SupabaseMonidStorage();
    const summaries: Array<Record<string, any>> = [];

    for (const acc of tiktokAccounts) {
      try {
        const res = await runAccountGrowthCycle({
          cuentaId: acc.id,
          handle: acc.username,
          runAudit: true,
          storage,
        });
        summaries.push({
          cuentaId: acc.id,
          handle: res.handle,
          reelsIngested: res.recent5Reels.length,
          anomaliesDetected: res.anomalies.length,
          updatedPublications: res.updatedPublications,
          confidence: res.auditReport?.confidence || null,
          publishGate: res.auditReport?.publish_gate || null,
          fromDryRun: res.fromDryRun,
        });
      } catch (accErr: any) {
        summaries.push({
          cuentaId: acc.id,
          handle: acc.username,
          error: accErr?.message || 'Error en ciclo diario',
        });
      }
    }

    const quota = await storage.getQuotaSnapshot();
    return NextResponse.json({
      success: true,
      processed: summaries.length,
      quota,
      summaries,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Error en cron monid-growth' },
      { status: 500 }
    );
  }
}
