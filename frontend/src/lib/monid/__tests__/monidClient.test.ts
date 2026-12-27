// src/lib/monid/__tests__/monidClient.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MonidClient } from '../monidClient';
import { InMemoryMonidStorage } from '../monidQuotaStore';
import {
  MonidBudgetExceededError,
  MonidPolicyViolationError,
  MonidRateLimitError,
} from '../monidPolicies';
import type { MonidRuntimeConfig } from '../monidTypes';

function makeConfig(overrides?: Partial<MonidRuntimeConfig>): MonidRuntimeConfig {
  return {
    apiKey: 'monid_test_key_123',
    dryRun: false,
    maxPaidSpendUsd: 0.01,
    maxWalletCapUsd: 0.85,
    paidFallbackOnRateLimit: false,
    anomalyWindowN: 10,
    anomalyThresholdPct: 0.4,
    videosPerCall: 10,
    maxMonitorReels: 5,
    ...overrides,
  };
}

describe('MonidClient — Costos, Cuotas (50/h · 200/d UTC), RATE_LIMITED y Presupuesto $1', () => {
  it('1. Bloquea de forma dura Score Buying Intent ($1.0500) y Read Profile Feed ($0.0140)', async () => {
    const storage = new InMemoryMonidStorage();
    const client = new MonidClient({
      storage,
      config: makeConfig(),
      fetchFn: async () => {
        throw new Error('Nunca debería tocar la red en un endpoint bloqueado');
      },
    });

    await assert.rejects(
      () =>
        client.run({
          endpoint: '/catalog/score-buying-intent',
          params: { user: 'abc' },
          runContext: 'NICHE_INTEL_EXPLICIT',
        }),
      (err: any) => err instanceof MonidPolicyViolationError
    );

    await assert.rejects(
      () =>
        client.run({
          endpoint: '/tiktok/read-profile-feed',
          params: { username: 'abc' },
          runContext: 'DAILY_INGEST',
        }),
      (err: any) => err instanceof MonidPolicyViolationError
    );

    assert.equal(storage.ledger.length, 2);
    assert.equal(storage.ledger[0].monid_status, 'BLOCKED_POLICY');
    assert.equal(storage.ledger[1].monid_status, 'BLOCKED_POLICY');
  });

  it('2. Maneja RATE_LIMITED (HTTP 429) haciendo backoff con Retry-After y reintentando con éxito', async () => {
    const storage = new InMemoryMonidStorage();
    let calls = 0;
    const sleptMs: number[] = [];

    const client = new MonidClient({
      storage,
      config: makeConfig(),
      maxBackoffWaitSec: 10,
      sleepFn: async (ms) => {
        sleptMs.push(ms);
      },
      fetchFn: async () => {
        calls++;
        if (calls === 1) {
          return new Response(
            JSON.stringify({ code: 'RATE_LIMITED', retry_after: 3 }),
            { status: 429, headers: { 'Retry-After': '3' } }
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              videos: Array.from({ length: 26 }, (_, i) => ({
                id: `7500000000000000${String(i).padStart(3, '0')}`,
                desc: `Clip #${i}`,
                stats: { playCount: 5000 + i * 100 },
              })),
            },
          }),
          { status: 200 }
        );
      },
    });

    const videos = await client.fetchTikTokAccountVideos('mi_cuenta');
    assert.equal(calls, 2);
    assert.deepEqual(sleptMs, [3000]);
    // Verifica que trae hasta 10 reels juntos en 1 sola llamada (tope real de Monid: limit <= 10)
    assert.equal(videos.length, 10);
    assert.equal(storage.ledger[0].monid_status, 'RATE_LIMITED');
    assert.equal(storage.ledger[1].monid_status, 'OK');
  });

  it('3. Respeta el límite de 50 llamadas/hora y se reinicia al cambiar de hora/día UTC', async () => {
    const storage = new InMemoryMonidStorage();
    let currentNow = new Date('2026-12-27T14:10:00.000Z');

    const client = new MonidClient({
      storage,
      config: makeConfig(),
      nowFn: () => currentNow,
      fetchFn: async () =>
        new Response(JSON.stringify({ data: { user: { uniqueId: 'ok' }, stats: {} } }), {
          status: 200,
        }),
    });

    // Consumir exactamente 50 llamadas en la hora 14 UTC
    for (let i = 0; i < 50; i++) {
      await client.fetchTikTokProfile(`cuenta_${i}`);
    }

    // La llamada #51 en la misma hora UTC debe lanzar MonidRateLimitError sin tocar fetch
    await assert.rejects(
      () => client.fetchTikTokProfile('cuenta_51'),
      (err: any) => err instanceof MonidRateLimitError
    );

    // Al avanzar a la siguiente hora UTC (15:01 UTC), vuelve a permitir llamadas gratuitas
    currentNow = new Date('2026-12-27T15:01:00.000Z');
    const profileAfterReset = await client.fetchTikTokProfile('cuenta_51');
    assert.equal(profileAfterReset.handle, 'cuenta_51');
  });

  it('4. Bloquea catálogo de pago cuando supera MAX_PAID_SPEND_USD o el tope de protección de $1.00', async () => {
    const storage = new InMemoryMonidStorage();
    const client = new MonidClient({
      storage,
      config: makeConfig({ maxPaidSpendUsd: 0.006, maxWalletCapUsd: 0.85 }),
      fetchFn: async () =>
        new Response(JSON.stringify({ data: { users: [{ uniqueId: 'ref1' }] } }), {
          status: 200,
        }),
    });

    // 1ra llamada a /tiktok/following ($0.0040) cabe dentro de $0.0060
    const first = await client.run({
      endpoint: '/tiktok/following',
      params: { username: 'creator' },
      runContext: 'NICHE_INTEL_EXPLICIT',
    });
    assert.equal(first.costUsd, 0.004);

    // 2da llamada proyectaría $0.0080 > $0.0060 -> debe abortar con MonidBudgetExceededError
    await assert.rejects(
      () =>
        client.run({
          endpoint: '/tiktok/following',
          params: { username: 'creator2' },
          runContext: 'NICHE_INTEL_EXPLICIT',
        }),
      (err: any) => err instanceof MonidBudgetExceededError
    );
  });

  it('5. Modo dry_run devuelve 10 reels juntos en 1 llamada con $0.00 gastado y sin hacer peticiones HTTP', async () => {
    const storage = new InMemoryMonidStorage();
    let networkTouched = false;

    const client = new MonidClient({
      storage,
      config: makeConfig({ apiKey: '', dryRun: true }),
      fetchFn: async () => {
        networkTouched = true;
        throw new Error('Red prohibida en dry_run');
      },
    });

    const videos = await client.fetchTikTokAccountVideos('demo_acc');
    assert.equal(networkTouched, false);
    assert.equal(videos.length, 10);
    const quota = await storage.getQuotaSnapshot();
    assert.equal(quota.dailyFreeUsed, 0);
    assert.equal(quota.lifetimePaidSpendUsd, 0);
  });
});
