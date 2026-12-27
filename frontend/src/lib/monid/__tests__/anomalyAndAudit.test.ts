// src/lib/monid/__tests__/anomalyAndAudit.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMonotonicViewsUpdate,
  buildVelocityAndTractionSignals,
  computeCohortPercentiles,
  computeMedian,
  computePostingCadenceAndRobotRisk,
  evaluateAccountAnomalies,
} from '../anomalyEngine';
import {
  buildDeterministicFallbackAudit,
  enforceEpistemicGuardrails,
  precomputeSampleFacts,
} from '../aiGrowthAuditor';
import type { VideoSnapshotRecord } from '../monidTypes';

function makeSnap(
  id: string,
  views: number,
  hoursAgo = 48,
  overrides?: Partial<VideoSnapshotRecord>
): VideoSnapshotRecord {
  const pubDate = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  return {
    cuentaId: 'acc_1',
    tiktokVideoId: id,
    snapshotDate: '2026-12-27',
    postUrl: `https://www.tiktok.com/@test/video/${id}`,
    caption: `Video ${id} #clips`,
    coverUrl: '',
    durationSec: 24,
    publishedAt: pubDate,
    views,
    likes: Math.round(views * 0.05),
    comments: Math.round(views * 0.003),
    shares: Math.round(views * 0.005),
    saves: Math.round(views * 0.008),
    engagementRate: 0.066,
    sourceEndpoint: '/free/tiktok/videos',
    ...overrides,
  };
}

describe('Estimación en Percentiles (P25–P90), Velocidad y Optimización de Lotes (IA)', () => {
  it('1. Nunca degrada vistas a 0 ni por debajo del valor registrado (invariante Math.max)', () => {
    assert.equal(applyMonotonicViewsUpdate(14500, 0), 14500);
    assert.equal(applyMonotonicViewsUpdate(14500, 9200), 14500);
    assert.equal(applyMonotonicViewsUpdate(14500, 18900), 18900);
  });

  it('2. Calcula percentiles P25/P50/P75/P90 y clasifica outlier_winner vs. repackage_candidate', () => {
    const cohort: VideoSnapshotRecord[] = [
      makeSnap('v1_winner', 32000, 20), // Alta velocidad en 24h y > P75 -> outlier_winner
      makeSnap('v2_mid', 12000, 48),
      makeSnap('v3_mid', 10000, 60),
      // Pocas vistas (<= P50) pero altísimos shares y comments relativos -> repackage_candidate
      makeSnap('v4_repackage', 4500, 70, {
        likes: 480,
        comments: 65, // 1.44% comment/view
        shares: 110, // 2.44% share/view
        saves: 95,
      }),
      makeSnap('v5_low', 3500, 96),
    ];

    const p = computeCohortPercentiles(cohort.map((c) => c.views));
    assert.equal(p.p25, 4500);
    assert.equal(p.p50, 10000);
    assert.equal(p.p75, 12000);
    assert.ok(p.p90 > p.p75);

    const signals = buildVelocityAndTractionSignals({
      recentVideos: cohort,
      cohortSnapshots: cohort,
    });

    const winner = signals.find((s) => s.tiktok_video_id === 'v1_winner');
    const repack = signals.find((s) => s.tiktok_video_id === 'v4_repackage');
    const normal = signals.find((s) => s.tiktok_video_id === 'v3_mid');

    assert.equal(winner?.status, 'outlier_winner');
    assert.equal(winner?.age_window, '24h');
    assert.equal(repack?.status, 'repackage_candidate');
    assert.equal(normal?.status, 'normal');

    assert.equal(computeMedian([10000, 12000, 4500]), 10000);
    const evalRes = evaluateAccountAnomalies({
      cuentaId: 'acc_1',
      recentVideos: cohort,
      historicalSnapshots: cohort,
      windowN: 10,
      thresholdRatio: 0.4,
    });
    assert.equal(evalRes.bestVideo?.tiktokVideoId, 'v1_winner');
    assert.equal(evalRes.worstVideo?.tiktokVideoId, 'v5_low');
  });

  it('3. Sanitiza causalidad, degrada high -> low en muestra truncada y fuerza publish_gate = needs_review', () => {
    const smallSample = [makeSnap('s1', 12000), makeSnap('s2', 4000)];
    const facts = precomputeSampleFacts(smallSample, smallSample, null, null);
    assert.equal(facts.isTruncated, true);
    assert.equal(facts.certaintyCap, 'low');

    const fallback = buildDeterministicFallbackAudit(
      {
        accountHandle: 'test_acc',
        recentVideos: smallSample,
        historicalSnapshots: smallSample,
        anomalies: [],
        bestEvidence: null,
        worstEvidence: null,
      },
      facts
    );

    const rawAttemptWithHighAndCausal = {
      ...fallback,
      executive_verdict: 'El cambio de música causó una caída del 60% en el segundo video.',
      confidence: 'high',
      publish_gate: 'auto_ok',
      hypotheses: [
        {
          id: 'H1',
          statement: 'El saludo largo causó abandono en 0-3s.',
          confidence: 'high',
          supporting_evidence: ['0-3s saludo'],
          falsifiable_test: 'Probar apertura directa en 6 piezas.',
          target_window: '72h',
        },
      ],
      batch_plan: {
        ...fallback.batch_plan,
        batch_size_pieces: 8,
        publish_gate: 'auto_ok',
      },
    };

    const guarded = enforceEpistemicGuardrails(rawAttemptWithHighAndCausal, facts, false);
    assert.equal(guarded.confidence, 'low');
    assert.equal(guarded.publish_gate, 'needs_review');
    assert.equal(guarded.batch_plan.publish_gate, 'needs_review');
    assert.equal(guarded.batch_plan.batch_size_pieces, 8);
    assert.equal(guarded.hypotheses[0].confidence, 'low');
    assert.equal(guarded.executive_verdict.includes('causó'), false);
    assert.equal(guarded.hypotheses[0].statement.includes('causó'), false);
    // Verifica que el pronóstico siempre sea un rango P25 <= P50 <= P75 <= P90
    const rng = guarded.cohort_stats.forecast_next_post_range;
    assert.ok(rng.low_p25 <= rng.median_p50);
    assert.ok(rng.median_p50 <= rng.high_p75);
    assert.ok(rng.high_p75 <= rng.stretch_p90);
  });

  it('4. Con cohorte estable (5 reels + demanda de búsqueda + safe-zone limpia) habilita confidence "medium" y publish_gate "auto_ok"', () => {
    const fullRecent = [
      makeSnap('r1', 25000, 20),
      makeSnap('r2', 11000, 44),
      makeSnap('r3', 10500, 50),
      makeSnap('r4', 9900, 62),
      makeSnap('r5', 7500, 70),
    ];
    const facts = precomputeSampleFacts(
      fullRecent,
      fullRecent,
      {
        role: 'BEST',
        video: fullRecent[0],
        transcriptSegments: [{ startMs: 0, endMs: 2500, text: 'Gancho directo sin rodeo' }],
        topComments: [{ id: 'c1', author: 'u1', text: '¿Cómo hiciste ese corte?', likes: 30 }],
      },
      null,
      {
        queryUsed: 'clips',
        results: [makeSnap('ext1', 85000, 24), makeSnap('ext2', 62000, 24)],
      }
    );

    assert.equal(facts.isTruncated, false);
    assert.equal(facts.certaintyCap, 'medium');
    assert.equal(facts.nicheDemandSignal.demand_verdict, 'hot_topic');

    const base = buildDeterministicFallbackAudit(
      {
        accountHandle: 'pro_acc',
        recentVideos: fullRecent,
        historicalSnapshots: fullRecent,
        anomalies: [],
        bestEvidence: null,
        worstEvidence: null,
      },
      facts
    );

    const candidateLlm = {
      ...base,
      confidence: 'high',
      publish_gate: 'auto_ok',
      batch_plan: {
        ...base.batch_plan,
        batch_size_pieces: 7,
        publish_gate: 'auto_ok',
        gate_reason: 'Safe-zone limpia y cohorte estable.',
      },
    };

    const guarded = enforceEpistemicGuardrails(candidateLlm, facts, false);
    assert.equal(guarded.confidence, 'medium');
    assert.equal(guarded.publish_gate, 'auto_ok');
    assert.equal(guarded.batch_plan.publish_gate, 'auto_ok');
    assert.equal(guarded.batch_plan.batch_size_pieces, 7);
  });

  it('5. Detecta frecuencia exacta, ráfagas (<2h), minutos rígidos (:00) y captions repetidos como riesgo tipo robot', () => {
    const baseTime = Date.UTC(2026, 11, 20, 14, 0, 0); // 10:00 UTC-4 exacto
    const roboticVideos: VideoSnapshotRecord[] = [0, 1, 2, 3, 4].map((i) => ({
      ...makeSnap(`bot_${i}`, 8000, 24),
      publishedAt: new Date(baseTime + i * 5 * 3_600_000).toISOString(), // Exactamente cada 5.0h en punto
      caption: 'Mira este clip increible de hoy antes de que lo borren #clips',
    }));

    const audit = computePostingCadenceAndRobotRisk(roboticVideos, -4);
    assert.equal(audit.median_gap_hours, 5);
    assert.equal(audit.regularity_cv, 0);
    assert.equal(audit.exact_minute_cluster_count, 5);
    assert.ok(audit.repeated_caption_ratio_pct >= 60);
    assert.equal(audit.robot_like_risk_level, 'high');

    // Con ráfaga (<2h) entre dos publicaciones también debe subir el riesgo
    const burstVideos: VideoSnapshotRecord[] = [
      makeSnap('b1', 9000, 1),
      makeSnap('b2', 7000, 2),
      makeSnap('b3', 8500, 19),
      makeSnap('b4', 11000, 46),
    ];
    const burstAudit = computePostingCadenceAndRobotRisk(burstVideos, -4);
    assert.equal(burstAudit.burst_count_under_2h, 1);
    assert.notEqual(burstAudit.robot_like_risk_level, 'low');
  });
});
