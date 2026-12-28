// src/lib/monid/__tests__/anomalyAndAudit.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMonotonicViewsUpdate,
  auditUpcomingScheduledQueue,
  buildBatchDecisionRules,
  buildBatchPieceRecipe,
  buildVelocityAndTractionSignals,
  computeBatchMemoryComparison,
  computeCohortPercentiles,
  computeMedian,
  computePostingCadenceAndRobotRisk,
  diagnoseAccountStage,
  evaluateAccountAnomalies,
  resolveTikTokPublishTimestampMs,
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

    // Decodificación exacta de Snowflake ID de TikTok cuando publishedAt viene null
    const baseSec = Math.floor(Date.UTC(2026, 11, 15, 16, 0, 0) / 1000);
    const makeSnowflake = (sec: number) => String((BigInt(sec) << BigInt(32)) + BigInt(12345));
    const snowflakeVideos: VideoSnapshotRecord[] = [0, 1, 2, 3].map((i) => ({
      ...makeSnap(makeSnowflake(baseSec + i * 12 * 3600), 9000, 24),
      publishedAt: null,
    }));
    assert.ok(resolveTikTokPublishTimestampMs(snowflakeVideos[0]) !== null);
    const sfAudit = computePostingCadenceAndRobotRisk(snowflakeVideos, -4);
    assert.equal(sfAudit.analyzed_posts, 4);
    assert.equal(sfAudit.median_gap_hours, 12);
  });

  it('6. Calcula las 5 perspectivas estratégicas del Plan del Siguiente Lote (Etapa, Kill-Switch, Receta, Memoria con pivote y Cola futura)', () => {
    // 1) Etapa de cuenta
    const rescueStage = diagnoseAccountStage({
      percentiles: { p25: 300, p50: 850, p75: 1400, p90: 2100 },
      hasSevereDropVsP25: false,
      robotRiskLevel: 'low',
    });
    assert.equal(rescueStage.stage, 'RESCUE_FLOOR');

    const consistencyStage = diagnoseAccountStage({
      percentiles: { p25: 2000, p50: 9500, p75: 18000, p90: 42000 },
      hasSevereDropVsP25: false,
      robotRiskLevel: 'low',
    });
    assert.equal(consistencyStage.stage, 'STABILIZE_CONSISTENCY');

    const scaleStage = diagnoseAccountStage({
      percentiles: { p25: 8000, p50: 12000, p75: 17000, p90: 22000 },
      hasSevereDropVsP25: false,
      robotRiskLevel: 'low',
    });
    assert.equal(scaleStage.stage, 'SCALE_OUTLIERS');

    // 2) Meta de éxito 72h y Kill-Switch 24h
    const rules = buildBatchDecisionRules({
      batchSize: 6,
      percentiles: { p25: 4500, p50: 10000, p75: 16000, p90: 25000 },
      currentAxis: 'HOOK',
    });
    assert.equal(rules.min_views_to_continue_p25, 4500);
    assert.equal(rules.target_views_to_scale_p50, 10000);
    assert.ok(rules.kill_switch_24h.includes('Kill-Switch'));

    // 4) Composición interna de 6 piezas (suma exacta = 6 con rescate + explotación + exploración)
    const cohort: VideoSnapshotRecord[] = [
      makeSnap('w1', 30000, 20),
      makeSnap('m2', 11000, 40),
      makeSnap('m3', 10000, 50),
      makeSnap('rep1', 4200, 65, { likes: 500, comments: 70, shares: 120, saves: 90 }),
      makeSnap('l5', 3100, 85),
    ];
    const signals = buildVelocityAndTractionSignals({
      recentVideos: cohort,
      cohortSnapshots: cohort,
    });
    const recipe = buildBatchPieceRecipe({
      batchSize: 6,
      variableAxis: 'HOOK',
      velocitySignals: signals,
      bestVideo: cohort[0],
    });
    const totalPieces = recipe.reduce((acc, s) => acc + s.count, 0);
    assert.equal(totalPieces, 6);
    assert.ok(recipe.some((s) => s.role === 'REPACKAGE_RESCUE'));
    assert.ok(recipe.some((s) => s.role === 'WINNER_EXPLOIT'));
    assert.ok(recipe.some((s) => s.role === 'CONTROLLED_EXPLORE'));

    // 5) Memoria entre lotes + Pivote automático si el eje previo cayó <= -10%
    const regressedMem = computeBatchMemoryComparison({
      currentP50: 10000,
      previousReport: { cycleDate: '2026-12-20', p50: 15000, variableAxis: 'HOOK' },
    });
    assert.equal(regressedMem.verdict, 'REGRESSED_PIVOT');

    // 6) Auditoría de la cola futura programada en el calendario (detecta :00/:30 y < 3h)
    const t1 = new Date(Date.UTC(2026, 11, 28, 14, 0, 0)).toISOString(); // 10:00 UTC-4 (:00 redondo)
    const t2 = new Date(Date.UTC(2026, 11, 28, 15, 30, 0)).toISOString(); // 11:30 UTC-4 (:30 redondo y a 1.5h < 3h)
    const queueAudit = auditUpcomingScheduledQueue(
      [
        { id: 'q1', titulo: 'Clip A', descripcion: 'Misma apertura exacta para ambos clips', programadoPara: t1, estado: 'PROGRAMADO' },
        { id: 'q2', titulo: 'Clip B', descripcion: 'Misma apertura exacta para ambos clips', programadoPara: t2, estado: 'PROGRAMADO' },
      ],
      -4
    );
    assert.equal(queueAudit.queued_count, 2);
    assert.equal(queueAudit.exact_round_minute_count, 2);
    assert.equal(queueAudit.too_close_under_3h_count, 1);
    assert.equal(queueAudit.repeated_opening_count, 1);
    assert.equal(queueAudit.queue_health, 'NEEDS_JITTER_OR_EDIT');

    // Verificar que el auditor pivota automáticamente de HOOK cuando el lote anterior en HOOK tuvo REGRESSED_PIVOT
    const factsWithRegression = precomputeSampleFacts(
      cohort,
      cohort,
      null,
      null,
      null,
      new Date(),
      { cycleDate: '2026-12-20', p50: 18000, variableAxis: 'HOOK' },
      [{ id: 'q1', titulo: 'Clip A', descripcion: 'Texto', programadoPara: t1, estado: 'PROGRAMADO' }]
    );
    const fullFallback = buildDeterministicFallbackAudit(
      {
        accountHandle: 'pivot_acc',
        recentVideos: cohort,
        historicalSnapshots: cohort,
        anomalies: [],
        bestEvidence: null,
        worstEvidence: null,
      },
      factsWithRegression
    );
    assert.notEqual(fullFallback.batch_plan.single_variable_test.variable_axis, 'HOOK');
    assert.ok(fullFallback.batch_plan.account_stage);
    assert.ok(fullFallback.batch_plan.decision_rules);
    assert.ok(fullFallback.batch_plan.piece_recipe && fullFallback.batch_plan.piece_recipe.length >= 2);
    assert.equal(fullFallback.batch_plan.batch_memory?.verdict, 'REGRESSED_PIVOT');
    assert.equal(fullFallback.batch_plan.scheduled_queue_audit?.queued_count, 1);
  });
});
