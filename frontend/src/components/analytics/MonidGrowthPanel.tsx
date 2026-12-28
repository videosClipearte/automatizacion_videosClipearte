'use client';
// src/components/analytics/MonidGrowthPanel.tsx
// Módulo de Estimación de Vistas (en rango de percentiles P25–P50–P75–P90) y Optimización de Lotes (IA).
// Se renderiza directamente DENTRO de Monitor del Scraper, justo debajo de los 5 reels.

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Sparkles,
  ShieldCheck,
  AlertTriangle,
  TrendingUp,
  Layers,
  FlaskConical,
  CheckCircle2,
  Lock,
  Search,
  Loader2,
  RefreshCw,
  HelpCircle,
  Compass,
  Wand2,
  Gauge,
  Repeat,
  Target,
  OctagonAlert,
  History,
  CalendarClock,
  LayoutList,
  ExternalLink,
} from 'lucide-react';
import { Account, useAppStore } from '@/store/useAppStore';
import { assembleDescriptionWithCampaignHashtags } from '@/lib/services/geminiService';
import { formatViews } from '@/lib/utils';
import { auditUpcomingScheduledQueue } from '@/lib/monid/anomalyEngine';
import type {
  MonidQuotaSnapshot,
  NicheBenchmarkReport,
  StoredAuditReport,
  VideoSignalStatus,
} from '@/lib/monid/monidTypes';

interface MonidGrowthPanelProps {
  account?: Account;
  refreshSignal?: number;
  onAfterCycle?: () => void;
}

export function MonidGrowthPanel({
  account,
  refreshSignal = 0,
  onAfterCycle,
}: MonidGrowthPanelProps) {
  const { videos, campaigns, updateVideo } = useAppStore();

  const [activeTab, setActiveTab] = useState<'diagnosis' | 'niche'>('diagnosis');
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [runningCycle, setRunningCycle] = useState(false);
  const [dryRunMode, setDryRunMode] = useState(false);
  const [hasMonidKey, setHasMonidKey] = useState(false);

  const [quota, setQuota] = useState<MonidQuotaSnapshot | null>(null);
  const [audit, setAudit] = useState<StoredAuditReport | null>(null);
  const [nicheBenchmarks, setNicheBenchmarks] = useState<NicheBenchmarkReport[]>([]);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Etapa 4: Inteligencia de nicho bajo demanda
  const [nicheQuery, setNicheQuery] = useState('');
  const [includePaidFollowing, setIncludePaidFollowing] = useState(false);
  const [maxPaidSpendInput, setMaxPaidSpendInput] = useState('0.05');
  const [runningNiche, setRunningNiche] = useState(false);

  // Aplicación controlada al próximo borrador/programado y Jitter humano a la cola
  const [confirmManualReviewOverride, setConfirmManualReviewOverride] = useState(false);
  const [applyingDraft, setApplyingDraft] = useState(false);
  const [applyingJitter, setApplyingJitter] = useState(false);

  const cuentaId = account?.id || '';
  const isTikTok = (account?.plataforma || '').toLowerCase() === 'tiktok';
  const activeCuentaIdRef = useRef(cuentaId);
  activeCuentaIdRef.current = cuentaId;

  const loadSummaryFromDb = useCallback(async () => {
    if (!cuentaId) return;
    const requestedId = cuentaId;
    setLoadingSummary(true);
    try {
      const res = await fetch(
        `/api/analytics/monid/summary?cuenta_id=${encodeURIComponent(requestedId)}`
      );
      const data = await res.json();
      if (activeCuentaIdRef.current !== requestedId) return;
      if (res.ok && data.success) {
        setQuota(data.quota || null);
        setAudit(data.latestAudit || null);
        setNicheBenchmarks(Array.isArray(data.nicheBenchmarks) ? data.nicheBenchmarks : []);
        setHasMonidKey(Boolean(data.hasMonidKey));
        setDryRunMode(Boolean(data.dryRunConfigured || !data.hasMonidKey));
      }
    } catch {
      // Silenciar carga inicial
    } finally {
      if (activeCuentaIdRef.current === requestedId) {
        setLoadingSummary(false);
      }
    }
  }, [cuentaId]);

  useEffect(() => {
    setFeedback(null);
    setConfirmManualReviewOverride(false);
    loadSummaryFromDb();
  }, [loadSummaryFromDb, refreshSignal]);

  const handleRunGrowthAudit = async () => {
    if (!account) return;
    setRunningCycle(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/analytics/monid/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'account_cycle',
          cuentaId: account.id,
          handle: account.username,
          dryRun: dryRunMode,
          runAudit: true,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setQuota(data.quota || null);
        setAudit(data.auditReport || null);
        setActiveTab('diagnosis');
        const analyzedCount =
          data.auditReport?.cohort_stats?.sample_size ?? data.recent5Reels?.length ?? 0;
        setFeedback({
          ok: true,
          msg: data.rateLimitNotice
            ? `⚠️ ${data.rateLimitNotice} — Diagnóstico y pronóstico P25–P75 generados con ${analyzedCount} video(s) guardados en BD.`
            : data.fromDryRun
            ? `Simulación Dry Run ($0.00): pronóstico P25–P75 y plan de lote generados (${analyzedCount} videos analizados).`
            : `Pronóstico P25–P75 y plan de lote completados ($0.00 vía Monid Free Social API): ${analyzedCount} videos analizados.`,
        });
        onAfterCycle?.();
      } else {
        setFeedback({
          ok: false,
          msg: data.error || 'No se pudo completar el diagnóstico de la cuenta.',
        });
      }
    } catch (err: any) {
      setFeedback({ ok: false, msg: `Error de red: ${err?.message}` });
    } finally {
      setRunningCycle(false);
    }
  };

  const handleRunNicheIntel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!account) return;
    setRunningNiche(true);
    setFeedback(null);
    try {
      const cap = Math.max(0, Math.min(0.5, Number(maxPaidSpendInput) || 0.05));
      const res = await fetch('/api/analytics/monid/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'niche_intel',
          cuentaId: account.id,
          handle: account.username,
          nicheQuery: nicheQuery.trim() || account.username,
          includePaidFollowing,
          maxPaidSpendUsd: cap,
          dryRun: dryRunMode,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.benchmark) {
          setNicheBenchmarks((prev) => [data.benchmark, ...prev].slice(0, 4));
        }
        if (data.quota) setQuota(data.quota);
        setFeedback({
          ok: true,
          msg: `Inteligencia de nicho generada (gasto catálogo: $${Number(
            data.benchmark?.spendUsd || 0
          ).toFixed(4)} USD).`,
        });
      } else {
        setFeedback({
          ok: false,
          msg: data.error || 'Bloqueado por política o presupuesto.',
        });
      }
    } catch (err: any) {
      setFeedback({ ok: false, msg: `Error: ${err?.message}` });
    } finally {
      setRunningNiche(false);
    }
  };

  const upcomingQueueVideos = useMemo(() => {
    const cutoff = Date.now() - 3_600_000;
    return videos
      .filter(
        (v) =>
          v.cuenta_id === cuentaId &&
          (v.estado === 'BORRADOR' || v.estado === 'PROGRAMADO') &&
          new Date(v.programado_para).getTime() >= cutoff
      )
      .sort((a, b) => new Date(a.programado_para).getTime() - new Date(b.programado_para).getTime());
  }, [videos, cuentaId]);

  const nextEditableVideo = upcomingQueueVideos[0];

  // Auditoría reactiva en vivo de la cola futura ya programada en el calendario (0 llamadas a Monid)
  const liveQueueAudit = useMemo(() => {
    return auditUpcomingScheduledQueue(
      upcomingQueueVideos.map((v) => ({
        id: v.id,
        titulo: v.titulo,
        descripcion: v.descripcion_aprobada_ia || '',
        programadoPara: new Date(v.programado_para).toISOString(),
        estado: v.estado,
      })),
      -4
    );
  }, [upcomingQueueVideos]);

  const handleApplyHumanJitterToQueue = async () => {
    if (upcomingQueueVideos.length === 0) return;
    setApplyingJitter(true);
    try {
      const jitterOffsetsMin = [13, -17, 22, -11, 19, -23, 16, -14, 27, -19];
      let adjustedCount = 0;
      const nowPlus5Min = Date.now() + 5 * 60_000;

      for (let i = 0; i < upcomingQueueVideos.length; i++) {
        const v = upcomingQueueVideos[i];
        const ts = new Date(v.programado_para).getTime();
        const shiftedUtc4 = new Date(ts - 4 * 3_600_000);
        const min = shiftedUtc4.getUTCMinutes();
        const isRoundMin = min === 0 || min === 30 || min === 1 || min === 59 || min === 29 || min === 31;
        if (!isRoundMin) continue;

        const offsetMin = jitterOffsetsMin[i % jitterOffsetsMin.length];
        let candidateTs = ts + offsetMin * 60_000;
        if (candidateTs < nowPlus5Min) {
          candidateTs = ts + Math.abs(offsetMin) * 60_000;
        }
        await updateVideo(v.id, { programado_para: new Date(candidateTs) });
        adjustedCount++;
      }

      setFeedback({
        ok: true,
        msg:
          adjustedCount > 0
            ? `Jitter humano aplicado a ${adjustedCount} publicación(es) en cola para eliminar minutos rígidos (:00 / :30).`
            : 'Todos los videos en cola ya tienen minutos orgánicos.',
      });
    } catch (err: any) {
      setFeedback({ ok: false, msg: `Error aplicando jitter a la cola: ${err?.message}` });
    } finally {
      setApplyingJitter(false);
    }
  };

  const handleApplyToNextDraft = async () => {
    if (!audit || !nextEditableVideo || !account) return;
    const effectiveGate = audit.batch_plan?.publish_gate || audit.publish_gate;
    if (effectiveGate === 'needs_review' && !confirmManualReviewOverride) return;

    setApplyingDraft(true);
    try {
      const singleTest = audit.batch_plan?.single_variable_test;
      const hookAdj =
        audit.next_batch_adjustments.find((a) => a.recommended_title_or_hook) ||
        audit.next_batch_adjustments[0];
      const recommendedLine =
        singleTest?.recommended_title_or_hook ||
        hookAdj?.recommended_title_or_hook ||
        singleTest?.exact_change ||
        nextEditableVideo.titulo;

      const camp =
        campaigns.find((c) => c.id === nextEditableVideo.campana_id) ||
        campaigns.find((c) => c.cuentas_ids?.includes(account.id));

      // Invariante AutoPublish: hashtags_base obligatorios de campaña siempre van primero
      const assembledCopy = assembleDescriptionWithCampaignHashtags(
        `${recommendedLine}\n\n${nextEditableVideo.descripcion_aprobada_ia || ''}`.trim(),
        camp?.hashtags_base,
        account.plataforma
      );

      await updateVideo(nextEditableVideo.id, {
        descripcion_aprobada_ia: assembledCopy,
      });

      setFeedback({
        ok: true,
        msg: `Variable única del lote aplicada a "${nextEditableVideo.titulo}" respetando los hashtags obligatorios de campaña.`,
      });
    } catch (err: any) {
      setFeedback({ ok: false, msg: `No se pudo aplicar al borrador: ${err?.message}` });
    } finally {
      setApplyingDraft(false);
    }
  };

  const confidenceBadge = (level?: string) => {
    if (level === 'medium') {
      return (
        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
          CONFIANZA: MEDIA
        </span>
      );
    }
    if (level === 'high') {
      return (
        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
          CONFIANZA: ALTA (TELEMETRÍA)
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 border border-amber-500/30 text-amber-300">
        CONFIANZA: BAJA
      </span>
    );
  };

  const statusPill = (status: VideoSignalStatus) => {
    if (status === 'outlier_winner') {
      return (
        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 inline-flex items-center gap-1 whitespace-nowrap">
          <TrendingUp size={10} /> OUTLIER WINNER
        </span>
      );
    }
    if (status === 'repackage_candidate') {
      return (
        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 inline-flex items-center gap-1 whitespace-nowrap">
          <Repeat size={10} /> REPACKAGE CANDIDATE
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-white/5 border border-white/10 text-zinc-400 whitespace-nowrap">
        NORMAL
      </span>
    );
  };

  const effectiveGate = audit?.batch_plan?.publish_gate || audit?.publish_gate || 'needs_review';
  const forecast = audit?.cohort_stats?.forecast_next_post_range;
  const percentiles = audit?.cohort_stats?.percentiles;
  const nicheSig = audit?.cohort_stats?.niche_search_signal;
  const cadence = audit?.cohort_stats?.posting_cadence_audit;

  return (
    <div className="pt-4 border-t border-white/10 space-y-4">
      {/* ── Barra Superior: Salud de Cuotas Monid + Disparo de Estimación y Lotes ── */}
      <div className="p-4 rounded-2xl bg-gradient-to-r from-orange-500/[0.07] via-amber-500/[0.04] to-transparent border border-orange-500/25 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Sparkles size={15} className="text-orange-400" />
              <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                Estimación de Vistas (P25–P75) y Optimización de Lotes (IA)
              </h4>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                Free Social API $0.00
              </span>
              {!hasMonidKey && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 border border-amber-500/30 text-amber-300">
                  Sin Monid Key · Modo Dry Run
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-400">
              Pronostica rangos reales por percentiles (nunca números fijos), mide velocidad vs. antigüedad, detecta candidatos a re-empaque y diseña experimentos de 1 sola variable por lote (6–10 piezas).
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/30 border border-white/10 text-[11px] text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dryRunMode}
                onChange={(e) => setDryRunMode(e.target.checked)}
                className="accent-orange-500 rounded"
              />
              <span>Dry Run ($0.00)</span>
            </label>

            <button
              type="button"
              onClick={handleRunGrowthAudit}
              disabled={runningCycle || !isTikTok}
              title={
                isTikTok
                  ? 'Ejecutar estimación por percentiles + cruce de señales + plan de lote ($0.00)'
                  : 'Monid Free Social API opera sobre cuentas TikTok'
              }
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/40 text-orange-200 text-xs font-bold transition-all active:scale-95 disabled:opacity-40"
            >
              {runningCycle ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  <span>Calculando pronóstico...</span>
                </>
              ) : (
                <>
                  <RefreshCw size={13} />
                  <span>Estimar Vistas y Auditar Lote ($0.00)</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Medidores de cuota 50/h · 200/d UTC · $1.00 protegido */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
          <div className="px-3 py-2 rounded-xl bg-black/35 border border-white/10 flex items-center justify-between">
            <span className="text-[10px] text-zinc-400 uppercase">Cuota Hora UTC</span>
            <span className="text-xs font-mono font-bold text-white">
              {quota?.hourlyFreeUsed ?? 0} / {quota?.hourlyFreeLimit ?? 50}
            </span>
          </div>
          <div className="px-3 py-2 rounded-xl bg-black/35 border border-white/10 flex items-center justify-between">
            <span className="text-[10px] text-zinc-400 uppercase">Cuota Día (00:00 UTC)</span>
            <span className="text-xs font-mono font-bold text-white">
              {quota?.dailyFreeUsed ?? 0} / {quota?.dailyFreeLimit ?? 200}
            </span>
          </div>
          <div className="px-3 py-2 rounded-xl bg-black/35 border border-emerald-500/20 flex items-center justify-between">
            <span className="text-[10px] text-emerald-300/90 uppercase flex items-center gap-1">
              <ShieldCheck size={11} /> Crédito $1 Protegido
            </span>
            <span className="text-xs font-mono font-bold text-emerald-300">
              ${(quota?.lifetimePaidSpendUsd ?? 0).toFixed(4)} / $
              {(quota?.walletProtectedCapUsd ?? 0.85).toFixed(2)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setActiveTab('diagnosis')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
              activeTab === 'diagnosis'
                ? 'bg-orange-500/20 border border-orange-500/40 text-orange-300'
                : 'bg-white/5 border border-white/10 text-zinc-400 hover:text-white'
            }`}
          >
            Pronóstico en Rango y Plan de Lote
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('niche')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
              activeTab === 'niche'
                ? 'bg-violet-500/20 border border-violet-500/40 text-violet-300'
                : 'bg-white/5 border border-white/10 text-zinc-400 hover:text-white'
            }`}
          >
            <Compass size={12} />
            <span>Inteligencia de Nicho (Bajo Demanda)</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            feedback.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />
          ) : (
            <AlertTriangle size={14} className="shrink-0 text-amber-400" />
          )}
          <span>{feedback.msg}</span>
        </div>
      )}

      {!isTikTok ? (
        <div className="p-4 rounded-2xl bg-white/[0.02] border border-dashed border-white/10 text-center text-xs text-zinc-400">
          Selecciona una cuenta de <b className="text-white">TikTok</b> arriba para ejecutar el módulo de estimación por percentiles y optimización de lotes con Monid Free Social API.
        </div>
      ) : activeTab === 'niche' ? (
        /* ── Pestaña Etapa 4: Inteligencia de Nicho Bajo Demanda ── */
        <div className="p-4 rounded-2xl bg-violet-500/[0.05] border border-violet-500/20 space-y-4">
          <form onSubmit={handleRunNicheIntel} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="text-[11px] font-bold text-violet-200 block mb-1">
                  Keyword o Tema del Nicho (`/free/tiktok/search` · $0.00)
                </label>
                <input
                  type="text"
                  value={nicheQuery}
                  onChange={(e) => setNicheQuery(e.target.value)}
                  placeholder="Ej. clips podcast español, edición retención, historias fútbol..."
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-violet-500/50"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-violet-200 block mb-1">
                  Tope Gasto (`MAX_PAID_SPEND_USD`)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="0.50"
                  value={maxPaidSpendInput}
                  onChange={(e) => setMaxPaidSpendInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs font-mono text-white focus:outline-none focus:border-violet-500/50"
                />
              </div>
            </div>

            <div className="flex items-center justify-between flex-wrap gap-2">
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePaidFollowing}
                  onChange={(e) => setIncludePaidFollowing(e.target.checked)}
                  className="accent-violet-500 rounded"
                />
                <span>
                  Incluir mapeo de catálogo `/tiktok/following` (~$0.004 USD · protegido por tope)
                </span>
              </label>

              <button
                type="submit"
                disabled={runningNiche}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-500/25 hover:bg-violet-500/35 border border-violet-500/40 text-violet-200 text-xs font-bold transition-all disabled:opacity-50"
              >
                {runningNiche ? (
                  <>
                    <Loader2 size={12} className="animate-spin" />
                    <span>Explorando nicho...</span>
                  </>
                ) : (
                  <>
                    <Search size={12} />
                    <span>Ejecutar Inteligencia de Nicho</span>
                  </>
                )}
              </button>
            </div>
          </form>

          {nicheBenchmarks.length > 0 && (
            <div className="space-y-2.5 pt-2 border-t border-white/10">
              {nicheBenchmarks.map((nb) => (
                <div
                  key={nb.id}
                  className="p-3.5 rounded-xl bg-black/35 border border-white/10 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="font-bold text-violet-300">
                      Nicho: «{nb.queryOrTarget}» ({nb.runMonth})
                    </span>
                    <span className="font-mono text-[10px] text-emerald-300">
                      Gasto: ${nb.spendUsd.toFixed(4)} USD · {nb.sourceEndpoints.join(' + ')}
                    </span>
                  </div>
                  {nb.contentIdeas.length > 0 && (
                    <ul className="list-disc list-inside space-y-1 text-[11px] text-zinc-300">
                      {nb.contentIdeas.map((idea, i) => (
                        <li key={i}>{idea}</li>
                      ))}
                    </ul>
                  )}
                  {nb.referenceCreators.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {nb.referenceCreators.map((ref, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded-md bg-violet-500/10 border border-violet-500/25 text-[10px] text-violet-200"
                        >
                          <b>{ref.handle}</b> · {ref.reason}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : loadingSummary ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-zinc-400">
          <Loader2 size={15} className="animate-spin text-orange-400" />
          <span>Cargando pronóstico y plan de lote guardado...</span>
        </div>
      ) : !audit ? (
        <div className="p-6 rounded-2xl bg-white/[0.02] border border-dashed border-white/15 text-center space-y-2">
          <p className="text-xs font-semibold text-white">
            Aún no hay estimación generada para @{account?.username.replace(/^@/, '')}
          </p>
          <p className="text-[11px] text-zinc-400 max-w-lg mx-auto">
            Pulsa <b>«Estimar Vistas y Auditar Lote ($0.00)»</b> o <b>«Re-escanear perfil en vivo»</b> arriba para calcular percentiles `P25–P75`, velocidad de tracción y el plan del siguiente lote.
          </p>
        </div>
      ) : (
        /* ── ESTRUCTURA OBLIGATORIA DE 4 BLOQUES OPERATIVOS ── */
        <div className="space-y-4">
          {/* 1. RESUMEN Y PRONÓSTICO EN RANGO (P25 – P50 – P75 + P90) */}
          <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-orange-300 flex items-center gap-1.5">
                <Gauge size={13} /> 1. Resumen y Pronóstico de Vistas en Rango (Cohorte{' '}
                {audit.cohort_stats?.age_window || '72h'})
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                {confidenceBadge(audit.confidence)}
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold border flex items-center gap-1 ${
                    effectiveGate === 'auto_ok'
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                  }`}
                >
                  {effectiveGate === 'auto_ok' ? (
                    <CheckCircle2 size={10} />
                  ) : (
                    <Lock size={10} />
                  )}
                  GATE: {effectiveGate.toUpperCase()}
                </span>
                <span className="text-[10px] font-mono text-zinc-400">
                  Muestra: {audit.cohort_stats?.sample_size ?? audit.sample_audit.sample_size} ·
                  Truncada:{' '}
                  {(audit.cohort_stats?.is_truncated ?? audit.sample_audit.is_truncated)
                    ? 'Sí'
                    : 'No'}
                </span>
              </div>
            </div>

            {/* Tarjetas de Percentiles P25 / P50 / P75 / P90 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl bg-black/40 border border-white/10">
                <p className="text-[10px] text-zinc-400 uppercase font-semibold">
                  Piso Esperado (P25)
                </p>
                <p className="text-base font-black font-mono text-zinc-200 mt-0.5">
                  {formatViews(forecast?.low_p25 ?? percentiles?.p25 ?? 0)}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/30">
                <p className="text-[10px] text-orange-300 uppercase font-bold">
                  Mediana Base (P50)
                </p>
                <p className="text-base font-black font-mono text-white mt-0.5">
                  {formatViews(forecast?.median_p50 ?? percentiles?.p50 ?? 0)}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
                <p className="text-[10px] text-emerald-300 uppercase font-bold">
                  Rango Alto (P75)
                </p>
                <p className="text-base font-black font-mono text-emerald-200 mt-0.5">
                  {formatViews(forecast?.high_p75 ?? percentiles?.p75 ?? 0)}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30">
                <p className="text-[10px] text-cyan-300 uppercase font-bold">
                  Techo Outlier (P90)
                </p>
                <p className="text-base font-black font-mono text-cyan-200 mt-0.5">
                  {formatViews(forecast?.stretch_p90 ?? percentiles?.p90 ?? 0)}
                </p>
              </div>
            </div>

            <p className="text-xs text-white leading-relaxed">{audit.executive_verdict}</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px]">
              {forecast?.velocity_note && (
                <div className="p-2.5 rounded-xl bg-black/30 border border-white/5 text-zinc-300">
                  <b className="text-orange-300">Velocidad observada ({forecast.horizon_window}):</b>{' '}
                  {forecast.velocity_note}
                </div>
              )}
              {nicheSig && (
                <div className="p-2.5 rounded-xl bg-black/30 border border-white/5 text-zinc-300">
                  <b className="text-violet-300">
                    Demanda Nicho ({nicheSig.demand_verdict.toUpperCase()}):
                  </b>{' '}
                  {nicheSig.diagnosis}
                </div>
              )}
            </div>

            {/* Cadencia exacta de publicación y Riesgo de penalización tipo robot (0 llamadas extra) */}
            {cadence && (
              <div
                className={`p-3 rounded-xl border space-y-2 ${
                  cadence.robot_like_risk_level === 'high'
                    ? 'bg-rose-500/10 border-rose-500/30'
                    : cadence.robot_like_risk_level === 'medium'
                    ? 'bg-amber-500/10 border-amber-500/30'
                    : 'bg-emerald-500/[0.06] border-emerald-500/20'
                }`}
              >
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="text-[11px] font-bold text-white flex items-center gap-1.5">
                    <ShieldCheck size={13} className="text-orange-300" />
                    Frecuencia Exacta y Riesgo Anti-Bot ({cadence.analyzed_posts} posts analizados)
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                      cadence.robot_like_risk_level === 'high'
                        ? 'bg-rose-500/20 border-rose-500/40 text-rose-200'
                        : cadence.robot_like_risk_level === 'medium'
                        ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                        : 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                    }`}
                  >
                    RIESGO ROBOT: {cadence.robot_like_risk_level.toUpperCase()}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/5">
                    <span className="text-[9px] text-zinc-400 uppercase block">Intervalo mediano</span>
                    <span className="font-mono font-bold text-white">cada {cadence.median_gap_hours}h</span>
                  </div>
                  <div className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/5">
                    <span className="text-[9px] text-zinc-400 uppercase block">Mín – Máx</span>
                    <span className="font-mono font-bold text-white">
                      {cadence.min_gap_hours}h – {cadence.max_gap_hours}h
                    </span>
                  </div>
                  <div className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/5">
                    <span className="text-[9px] text-zinc-400 uppercase block">Cadencia</span>
                    <span className="font-mono font-bold text-white">{cadence.posts_per_week}/semana</span>
                  </div>
                  <div className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/5">
                    <span className="text-[9px] text-zinc-400 uppercase block">Mejor hora (UTC-4)</span>
                    <span className="font-mono font-bold text-orange-300 truncate block">
                      {cadence.best_performing_hour_utc4}
                    </span>
                  </div>
                </div>

                <ul className="list-disc list-inside text-[11px] text-zinc-200 space-y-0.5">
                  {cadence.robot_risk_signals.map((sig, i) => (
                    <li key={i}>{sig}</li>
                  ))}
                </ul>

                {cadence.anti_bot_recommendations.length > 0 && (
                  <p className="text-[10px] text-zinc-300 pt-1 border-t border-white/10">
                    <b className="text-orange-300">Mitigación sugerida:</b>{' '}
                    {cadence.anti_bot_recommendations.join(' · ')}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* 2. SEÑALES CRUZADAS (Tabla corta: Video/Tema, Ventana, Vistas/Velocidad, Ratios, Estado) */}
          <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/10 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                <Layers size={13} /> 2. Señales Cruzadas (Velocidad vs. Tracción Relativa)
              </span>
              <span className="text-[10px] text-zinc-400">
                Separa `outlier_winner` (escala) de `repackage_candidate` (buen ratio + pocas vistas)
              </span>
            </div>

            {audit.velocity_signals && audit.velocity_signals.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-white/10 bg-black/40 text-[10px] uppercase text-zinc-400">
                      <th className="text-left px-3 py-2">Video / Tema</th>
                      <th className="text-left px-3 py-2">Antigüedad</th>
                      <th className="text-right px-3 py-2">Vistas / Ritmo</th>
                      <th
                        className="text-right px-3 py-2 cursor-help"
                        title="(Likes + Comentarios + Compartidos + Guardados) ÷ Vistas. Meta sana en TikTok: 4% – 8%+"
                      >
                        Interacción
                      </th>
                      <th
                        className="text-right px-3 py-2 cursor-help"
                        title="Porcentaje de espectadores que comentan. Buena señal: ≥ 0.35%"
                      >
                        Coment. / Vista
                      </th>
                      <th
                        className="text-right px-3 py-2 cursor-help"
                        title="Porcentaje de espectadores que comparten el video. Señal muy fuerte: ≥ 0.60%"
                      >
                        Compart. / Vista
                      </th>
                      <th className="text-left px-3 py-2">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.velocity_signals.map((sig) => {
                      const cleanHandle = (account?.username || '').replace(/^@/, '').trim();
                      const isRealTikTokId = /^\d{15,22}$/.test(String(sig.tiktok_video_id || ''));
                      const isDryFixture = String(sig.tiktok_video_id || '').startsWith('7490000000000000');
                      const videoUrl =
                        !isDryFixture && isRealTikTokId && cleanHandle
                          ? `https://www.tiktok.com/@${cleanHandle}/video/${sig.tiktok_video_id}`
                          : null;

                      return (
                        <tr
                          key={sig.tiktok_video_id}
                          className="border-b border-white/5 hover:bg-white/[0.04] transition-colors"
                        >
                          <td className="px-3 py-2.5 max-w-[230px]">
                            {videoUrl ? (
                              <a
                                href={videoUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-semibold text-white hover:text-orange-300 transition-colors inline-flex items-center gap-1 max-w-full group"
                                title="Abrir video en TikTok"
                              >
                                <span className="truncate group-hover:underline">
                                  {sig.topic_or_title}
                                </span>
                                <ExternalLink size={11} className="shrink-0 text-orange-400/80 group-hover:text-orange-300" />
                              </a>
                            ) : (
                              <p className="font-semibold text-white truncate">
                                {sig.topic_or_title}
                              </p>
                            )}
                            <p className="text-[10px] text-zinc-500 font-mono">
                              {sig.velocity_vs_cohort}
                            </p>
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-300 whitespace-nowrap">
                            {sig.age_window}{' '}
                            <span className="text-zinc-500">({sig.age_hours}h)</span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap">
                            <span className="font-bold text-white">{formatViews(sig.views)}</span>
                            <span className="text-[10px] text-orange-300 block">
                              {sig.views_per_hour}/h
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] whitespace-nowrap">
                            <span
                              className={`font-bold ${
                                sig.engagement_rate_pct >= 4
                                  ? 'text-emerald-300'
                                  : sig.engagement_rate_pct >= 2
                                  ? 'text-amber-300'
                                  : 'text-zinc-400'
                              }`}
                            >
                              {sig.engagement_rate_pct}%
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] whitespace-nowrap">
                            <span
                              className={
                                sig.comment_to_view_pct >= 0.35
                                  ? 'text-cyan-300 font-bold'
                                  : 'text-zinc-300'
                              }
                            >
                              {sig.comment_to_view_pct}%
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] whitespace-nowrap">
                            <span
                              className={
                                sig.share_to_view_pct >= 0.6
                                  ? 'text-emerald-300 font-bold'
                                  : 'text-zinc-300'
                              }
                            >
                              {sig.share_to_view_pct}%
                            </span>
                          </td>
                          <td className="px-3 py-2.5">{statusPill(sig.status)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Diagnóstico cruzado de las 3 capas */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
              <div className="p-3 rounded-xl bg-black/30 border border-white/5 space-y-1">
                <p className="text-[11px] font-bold text-amber-300">Empaque y Safe-Zone</p>
                <p className="text-[11px] text-zinc-300 leading-relaxed">
                  {audit.layer_diagnosis.packaging_and_safe_zone}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-black/30 border border-white/5 space-y-1">
                <p className="text-[11px] font-bold text-orange-300">Guion (0-3s) vs. Retención</p>
                <p className="text-[11px] text-zinc-300 leading-relaxed">
                  {audit.layer_diagnosis.hook_and_script}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-black/30 border border-white/5 space-y-1">
                <p className="text-[11px] font-bold text-cyan-300">Nicho y Conversación</p>
                <p className="text-[11px] text-zinc-300 leading-relaxed">
                  {audit.layer_diagnosis.conversation_and_audience}
                </p>
              </div>
            </div>
          </div>

          {/* 3. HIPÓTESIS PRIORIZADAS (Máx. 3) */}
          {audit.hypotheses.length > 0 && (
            <div className="space-y-2.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <FlaskConical size={13} /> 3. Hipótesis Priorizadas (Máx. 3 · Cero Causalidad sin Control)
              </span>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {audit.hypotheses.map((h) => (
                  <div
                    key={h.id}
                    className="p-3.5 rounded-2xl bg-emerald-500/[0.04] border border-emerald-500/20 space-y-2 flex flex-col justify-between"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono text-[10px] font-bold">
                          {h.id} · Ventana {h.target_window}
                        </span>
                        {confidenceBadge(h.confidence)}
                      </div>
                      <p className="text-xs font-semibold text-white leading-snug">
                        {h.statement}
                      </p>
                      {h.supporting_evidence.length > 0 && (
                        <ul className="list-disc list-inside text-[10px] text-zinc-400 space-y-0.5">
                          {h.supporting_evidence.map((ev, i) => (
                            <li key={i}>{ev}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="p-2.5 rounded-xl bg-black/40 border border-white/5 text-[11px] text-emerald-200/90">
                      <b>Prueba falsable:</b> {h.falsifiable_test}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 4. PLAN DEL SIGUIENTE LOTE (1 Variable por Lote de 6–10 Piezas + 5 Perspectivas Estratégicas) */}
          <div className="p-4 rounded-2xl bg-orange-500/[0.05] border border-orange-500/25 space-y-3.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-orange-300">
                4. Plan del Siguiente Lote ({audit.batch_plan?.batch_size_pieces || 6} piezas · 1 Sola Variable Aislada)
              </span>
              <span className="text-[10px] font-mono text-zinc-300 bg-black/40 px-2.5 py-0.5 rounded-lg border border-white/10">
                Eje experimental: {audit.batch_plan?.single_variable_test?.variable_axis || 'HOOK'}
              </span>
            </div>

            {/* 4.A — Diagnóstico de Etapa de la Cuenta + Memoria entre Lotes */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {audit.batch_plan?.account_stage && (
                <div className="p-3 rounded-xl bg-black/40 border border-orange-500/25 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-orange-300 flex items-center gap-1">
                      <Target size={12} /> Etapa y Misión Estratégica del Lote
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                        audit.batch_plan.account_stage.stage === 'SCALE_OUTLIERS'
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                          : audit.batch_plan.account_stage.stage === 'STABILIZE_CONSISTENCY'
                          ? 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300'
                          : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                      }`}
                    >
                      {audit.batch_plan.account_stage.stage_label}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-200 leading-relaxed">
                    {audit.batch_plan.account_stage.strategic_mission}
                  </p>
                </div>
              )}

              {audit.batch_plan?.batch_memory && (
                <div className="p-3 rounded-xl bg-black/40 border border-white/10 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-violet-300 flex items-center gap-1">
                      <History size={12} /> Memoria: Lote Anterior vs. Actual
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                        audit.batch_plan.batch_memory.verdict === 'IMPROVED_CONSOLIDATE'
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                          : audit.batch_plan.batch_memory.verdict === 'REGRESSED_PIVOT'
                          ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                          : 'bg-white/5 border-white/15 text-zinc-300'
                      }`}
                    >
                      {audit.batch_plan.batch_memory.p50_delta_pct !== null
                        ? `${audit.batch_plan.batch_memory.p50_delta_pct >= 0 ? '+' : ''}${
                            audit.batch_plan.batch_memory.p50_delta_pct
                          }% P50`
                        : 'BASE INICIAL'}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    {audit.batch_plan.batch_memory.learning_summary}
                  </p>
                </div>
              )}
            </div>

            {/* 4.B — Mantener Constante vs. Única Variable a Modificar */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-black/35 border border-white/10 space-y-1.5">
                <p className="text-xs font-bold text-zinc-200">
                  Mantener Constante (`keep_constant`)
                </p>
                <ul className="list-disc list-inside text-[11px] text-zinc-300 space-y-1">
                  {(audit.batch_plan?.keep_constant || audit.do_not_change).map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>

              <div className="p-3 rounded-xl bg-black/35 border border-orange-500/20 space-y-1.5">
                <p className="text-xs font-bold text-orange-300">
                  Única Variable a Modificar (`single_variable_test`)
                </p>
                <p className="text-[11px] text-zinc-200 leading-relaxed">
                  {audit.batch_plan?.single_variable_test?.exact_change ||
                    audit.next_batch_adjustments[0]?.change}
                </p>
                {audit.batch_plan?.single_variable_test?.recommended_title_or_hook && (
                  <p className="mt-1 px-2.5 py-1.5 rounded-lg bg-white/5 text-[11px] text-orange-200 font-medium italic">
                    Hook/Título modelo: «
                    {audit.batch_plan.single_variable_test.recommended_title_or_hook}»
                  </p>
                )}
              </div>
            </div>

            {/* 4.C — Meta Numérica de Éxito (72h) y Regla de Aborto / Kill-Switch (24h) */}
            {audit.batch_plan?.decision_rules && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-emerald-500/[0.06] border border-emerald-500/25 space-y-1">
                  <p className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 size={12} /> Condición de Victoria del Lote (72h)
                  </p>
                  <p className="text-[11px] text-zinc-200 leading-relaxed">
                    {audit.batch_plan.decision_rules.win_target_72h}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-rose-500/[0.06] border border-rose-500/25 space-y-1">
                  <p className="text-[11px] font-bold text-rose-300 flex items-center gap-1.5">
                    <OctagonAlert size={12} /> Kill-Switch / Regla de Aborto (24h)
                  </p>
                  <p className="text-[11px] text-zinc-200 leading-relaxed">
                    {audit.batch_plan.decision_rules.kill_switch_24h}
                  </p>
                </div>
              </div>
            )}

            {/* 4.D — Composición Interna del Lote (Receta exacta de las 6–10 piezas) */}
            {audit.batch_plan?.piece_recipe && audit.batch_plan.piece_recipe.length > 0 && (
              <div className="p-3 rounded-xl bg-black/35 border border-white/10 space-y-2">
                <p className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5">
                  <LayoutList size={13} /> Composición Interna del Lote (Receta de Producción)
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {audit.batch_plan.piece_recipe.map((slot, idx) => (
                    <div
                      key={`${slot.slot_label}_${idx}`}
                      className="p-2.5 rounded-xl bg-white/[0.02] border border-white/10 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[11px] font-bold text-white">
                          {slot.slot_label} ({slot.count})
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold ${
                            slot.role === 'REPACKAGE_RESCUE'
                              ? 'bg-cyan-500/20 text-cyan-300'
                              : slot.role === 'WINNER_EXPLOIT'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-violet-500/20 text-violet-300'
                          }`}
                        >
                          {slot.role === 'REPACKAGE_RESCUE'
                            ? 'RE-EMPAQUE'
                            : slot.role === 'WINNER_EXPLOIT'
                            ? 'EXPLOTAR GANADOR'
                            : 'EXPLORAR'}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-300 leading-snug">
                        {slot.execution_brief}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 4.E — Auditoría en Vivo de la Cola Futura que YA tienes Programada en el Calendario */}
            <div
              className={`p-3 rounded-xl border space-y-2 ${
                liveQueueAudit.queue_health === 'NEEDS_JITTER_OR_EDIT'
                  ? 'bg-amber-500/[0.07] border-amber-500/30'
                  : liveQueueAudit.queue_health === 'CLEAN'
                  ? 'bg-emerald-500/[0.05] border-emerald-500/25'
                  : 'bg-black/30 border-white/10'
              }`}
            >
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-[11px] font-bold text-white flex items-center gap-1.5">
                  <CalendarClock size={13} className="text-orange-300" />
                  Auditoría de tu Cola Futura en Calendario ({liveQueueAudit.queued_count} en cola)
                </span>

                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                      liveQueueAudit.queue_health === 'CLEAN'
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                        : liveQueueAudit.queue_health === 'NEEDS_JITTER_OR_EDIT'
                        ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                        : 'bg-white/5 border-white/15 text-zinc-400'
                    }`}
                  >
                    {liveQueueAudit.queue_health === 'CLEAN'
                      ? 'COLA ORGÁNICA'
                      : liveQueueAudit.queue_health === 'NEEDS_JITTER_OR_EDIT'
                      ? 'AJUSTAR HORARIOS / COPY'
                      : 'COLA VACÍA'}
                  </span>

                  {liveQueueAudit.exact_round_minute_count > 0 && (
                    <button
                      type="button"
                      onClick={handleApplyHumanJitterToQueue}
                      disabled={applyingJitter}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[10px] font-bold transition-all disabled:opacity-50"
                    >
                      {applyingJitter ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <RefreshCw size={11} />
                      )}
                      <span>
                        Humanizar {liveQueueAudit.exact_round_minute_count} horario(s) :00/:30 (Jitter)
                      </span>
                    </button>
                  )}
                </div>
              </div>

              <ul className="list-disc list-inside text-[11px] text-zinc-200 space-y-0.5">
                {liveQueueAudit.findings.map((f, idx) => (
                  <li key={idx}>{f}</li>
                ))}
              </ul>
            </div>

            {/* Checklist de Empaque previo al Upload */}
            {audit.batch_plan?.packaging_checks && audit.batch_plan.packaging_checks.length > 0 && (
              <div className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-1.5">
                <p className="text-[11px] font-bold text-zinc-200">
                  Auditoría de Empaque Previa al Upload (`packaging_checks`)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {audit.batch_plan.packaging_checks.map((chk, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-1.5 text-[11px] text-zinc-300"
                    >
                      {chk.passed_or_required ? (
                        <CheckCircle2 size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle size={13} className="text-amber-400 shrink-0 mt-0.5" />
                      )}
                      <span>
                        <b className="text-zinc-200">[{chk.area}]</b> {chk.check}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Publish Gate + Botón de aplicación */}
            <div className="pt-2 border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                {effectiveGate === 'needs_review' ? (
                  <label className="flex items-center gap-2 text-[11px] text-amber-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmManualReviewOverride}
                      onChange={(e) => setConfirmManualReviewOverride(e.target.checked)}
                      className="accent-amber-500 rounded"
                    />
                    <span>
                      <b>Gate `needs_review` ({audit.batch_plan?.gate_reason}):</b> confirmo revisión humana para aplicar la variable al próximo borrador.
                    </span>
                  </label>
                ) : (
                  <p className="text-[11px] text-emerald-300">
                    Gate `auto_ok`: safe-zone y confianza validadas ({audit.batch_plan?.gate_reason}).
                  </p>
                )}
                <p className="text-[10px] text-zinc-400">
                  {nextEditableVideo
                    ? `Próximo video elegible en cola: "${nextEditableVideo.titulo}" (${nextEditableVideo.estado})`
                    : 'No hay borradores o videos programados futuros en cola para esta cuenta.'}
                </p>
              </div>

              <button
                type="button"
                onClick={handleApplyToNextDraft}
                disabled={
                  !nextEditableVideo ||
                  applyingDraft ||
                  (effectiveGate === 'needs_review' && !confirmManualReviewOverride)
                }
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-orange-500/25 hover:bg-orange-500/35 border border-orange-500/40 text-orange-100 text-xs font-bold transition-all disabled:opacity-40 shrink-0"
              >
                {applyingDraft ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Wand2 size={12} />
                )}
                <span>Aplicar variable al próximo borrador</span>
              </button>
            </div>

            {(audit.missing_private_telemetry?.length > 0 ||
              audit.missing_data_for_higher_certainty?.length > 0) && (
              <div className="pt-2 border-t border-white/5 text-[10px] text-zinc-400 flex items-start gap-1.5">
                <HelpCircle size={12} className="text-zinc-500 shrink-0 mt-0.5" />
                <div>
                  <b className="text-zinc-300">Telemetría privada faltante (`missing_private_telemetry`):</b>{' '}
                  {(audit.missing_private_telemetry?.length
                    ? audit.missing_private_telemetry
                    : audit.missing_data_for_higher_certainty
                  ).join(' · ')}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
