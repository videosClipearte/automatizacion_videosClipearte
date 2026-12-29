// src/app/api/external/ping/route.ts
// Health check & Heartbeat del programa externo (AutoPublish External API).

import { NextRequest, NextResponse } from 'next/server';
import { validateExternalApiRequest } from '@/lib/external/externalApiAuth';
import { loadExternalApiConfig, recordExternalHeartbeat } from '@/lib/external/externalApiState';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const extCfg = await loadExternalApiConfig();
    const auth = validateExternalApiRequest(request, extCfg.api_key, extCfg.enabled);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }

    const { searchParams } = new URL(request.url);
    const workerId =
      (searchParams.get('worker_id') || request.headers.get('x-worker-id') || 'external-bot').trim();
    const verbose = searchParams.get('verbose') === 'true';

    const logs = await recordExternalHeartbeat({
      workerId,
      logPingEvent: verbose,
    });

    return NextResponse.json({
      ok: true,
      service: 'AutoPublish External API',
      server_time_utc: new Date().toISOString(),
      worker_id: workerId,
      last_heartbeat_at: logs.last_heartbeat_at,
      config: {
        max_retries: extCfg.max_retries,
        claim_ttl_minutes: extCfg.claim_ttl_minutes,
        managed_platforms: extCfg.managed_platforms,
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno en /api/external/ping' },
      { status: 500 }
    );
  }
}
