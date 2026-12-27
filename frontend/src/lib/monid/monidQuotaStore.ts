// src/lib/monid/monidQuotaStore.ts
import { getSupabase } from '@/lib/supabase';
import {
  getUtcDayAndHour,
  MONID_DAILY_FREE_LIMIT,
  MONID_HOURLY_FREE_LIMIT,
} from './monidPolicies';
import type {
  MonidLedgerEntry,
  MonidQuotaSnapshot,
  NicheBenchmarkReport,
  NormalizedTikTokProfile,
  StoredAuditReport,
  TopLevelComment,
  TranscriptSegment,
  VideoAnomalyRecord,
  VideoSnapshotRecord,
} from './monidTypes';

export interface CachedVideoIntel {
  tiktokVideoId: string;
  cuentaId?: string;
  transcriptSegments: TranscriptSegment[];
  topComments: TopLevelComment[];
  transcriptFetchedAt?: string | null;
  commentsFetchedAt?: string | null;
  expiresAt?: string | null;
}

export interface AccountProfileSummary extends NormalizedTikTokProfile {
  cuentaId: string;
  rollingMedianViews: number;
  rollingMeanViews: number;
  lastIngestedAt: string;
}

export interface IMonidStorageAdapter {
  getQuotaSnapshot(now?: Date, walletCapUsd?: number): Promise<MonidQuotaSnapshot>;
  recordLedger(entry: Omit<MonidLedgerEntry, 'id'>): Promise<MonidLedgerEntry>;
  setRateLimitedUntil(untilIso: string | null): Promise<void>;
  hasDedupHit(dedupKey: string, now?: Date): Promise<boolean>;
  getAccountProfile(cuentaId: string): Promise<AccountProfileSummary | null>;
  saveAccountProfile(profile: AccountProfileSummary): Promise<void>;
  getSnapshotsByAccount(cuentaId: string, limit?: number): Promise<VideoSnapshotRecord[]>;
  saveVideoSnapshots(snapshots: VideoSnapshotRecord[]): Promise<void>;
  getAnomaliesByAccount(cuentaId: string, limit?: number): Promise<VideoAnomalyRecord[]>;
  saveAnomalies(anomalies: VideoAnomalyRecord[]): Promise<void>;
  getVideoIntelCache(tiktokVideoId: string, now?: Date): Promise<CachedVideoIntel | null>;
  saveVideoIntelCache(cache: CachedVideoIntel): Promise<void>;
  getLatestAuditReport(cuentaId: string): Promise<StoredAuditReport | null>;
  saveAuditReport(report: Omit<StoredAuditReport, 'id' | 'createdAt'>): Promise<StoredAuditReport>;
  getLatestNicheBenchmarks(cuentaId: string, limit?: number): Promise<NicheBenchmarkReport[]>;
  saveNicheBenchmark(report: Omit<NicheBenchmarkReport, 'id' | 'createdAt'>): Promise<NicheBenchmarkReport>;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `monid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

// ─── 1. Adaptador en Memoria (Tests unitarios + caché rápido) ────────────────

export class InMemoryMonidStorage implements IMonidStorageAdapter {
  public ledger: MonidLedgerEntry[] = [];
  public rateLimitedUntilUtc: string | null = null;
  public profiles = new Map<string, AccountProfileSummary>();
  public snapshots: VideoSnapshotRecord[] = [];
  public anomalies: VideoAnomalyRecord[] = [];
  public intelCache = new Map<string, CachedVideoIntel>();
  public auditReports: StoredAuditReport[] = [];
  public nicheReports: NicheBenchmarkReport[] = [];

  async getQuotaSnapshot(now: Date = new Date(), walletCapUsd = 0.85): Promise<MonidQuotaSnapshot> {
    const { utcDay, utcHour } = getUtcDayAndHour(now);

    // Contabilizar llamadas reales a los endpoints gratuitos de Monid (OK o RATE_LIMITED consumieron intento)
    const freeBillableCalls = this.ledger.filter(
      (e) =>
        e.tier === 'FREE' &&
        (e.monid_status === 'OK' || e.monid_status === 'ERROR') &&
        e.utc_day === utcDay
    );

    const dailyFreeUsed = freeBillableCalls.length;
    const hourlyFreeUsed = freeBillableCalls.filter((e) => e.utc_hour === utcHour).length;

    const lifetimePaidSpendUsd = Number(
      this.ledger
        .filter((e) => e.tier === 'PAID_CATALOG' && e.monid_status === 'OK')
        .reduce((acc, e) => acc + Number(e.cost_usd || 0), 0)
        .toFixed(6)
    );

    let activeRateLimit = this.rateLimitedUntilUtc;
    if (activeRateLimit && new Date(activeRateLimit).getTime() <= now.getTime()) {
      activeRateLimit = null;
      this.rateLimitedUntilUtc = null;
    }

    return {
      utcDay,
      utcHour,
      hourlyFreeUsed,
      hourlyFreeLimit: MONID_HOURLY_FREE_LIMIT,
      dailyFreeUsed,
      dailyFreeLimit: MONID_DAILY_FREE_LIMIT,
      lifetimePaidSpendUsd,
      walletProtectedCapUsd: walletCapUsd,
      rateLimitedUntilUtc: activeRateLimit,
    };
  }

  async recordLedger(entry: Omit<MonidLedgerEntry, 'id'>): Promise<MonidLedgerEntry> {
    const full: MonidLedgerEntry = { id: makeUuid(), ...entry };
    this.ledger.push(full);
    return full;
  }

  async setRateLimitedUntil(untilIso: string | null): Promise<void> {
    this.rateLimitedUntilUtc = untilIso;
  }

  async hasDedupHit(dedupKey: string, now: Date = new Date()): Promise<boolean> {
    if (!dedupKey) return false;
    const { utcDay } = getUtcDayAndHour(now);
    return this.ledger.some(
      (e) => e.dedup_key === dedupKey && e.utc_day === utcDay && e.monid_status === 'OK'
    );
  }

  async getAccountProfile(cuentaId: string): Promise<AccountProfileSummary | null> {
    return this.profiles.get(cuentaId) || null;
  }

  async saveAccountProfile(profile: AccountProfileSummary): Promise<void> {
    this.profiles.set(profile.cuentaId, profile);
  }

  async getSnapshotsByAccount(cuentaId: string, limit = 30): Promise<VideoSnapshotRecord[]> {
    return this.snapshots
      .filter((s) => s.cuentaId === cuentaId)
      .sort((a, b) => {
        const da = a.publishedAt || a.snapshotDate;
        const db = b.publishedAt || b.snapshotDate;
        return db.localeCompare(da);
      })
      .slice(0, limit);
  }

  async saveVideoSnapshots(snapshots: VideoSnapshotRecord[]): Promise<void> {
    for (const snap of snapshots) {
      const idx = this.snapshots.findIndex(
        (s) => s.tiktokVideoId === snap.tiktokVideoId && s.snapshotDate === snap.snapshotDate
      );
      if (idx >= 0) {
        // Nunca degradar vistas a 0 (Math.max)
        this.snapshots[idx] = {
          ...snap,
          views: Math.max(this.snapshots[idx].views, snap.views),
        };
      } else {
        this.snapshots.push(snap);
      }
    }
  }

  async getAnomaliesByAccount(cuentaId: string, limit = 15): Promise<VideoAnomalyRecord[]> {
    return this.anomalies
      .filter((a) => a.cuentaId === cuentaId)
      .sort((a, b) => b.cycleDate.localeCompare(a.cycleDate))
      .slice(0, limit);
  }

  async saveAnomalies(anomalies: VideoAnomalyRecord[]): Promise<void> {
    for (const anom of anomalies) {
      const idx = this.anomalies.findIndex(
        (a) => a.tiktokVideoId === anom.tiktokVideoId && a.cycleDate === anom.cycleDate
      );
      if (idx >= 0) {
        this.anomalies[idx] = anom;
      } else {
        this.anomalies.push(anom);
      }
    }
  }

  async getVideoIntelCache(tiktokVideoId: string, now: Date = new Date()): Promise<CachedVideoIntel | null> {
    const cached = this.intelCache.get(tiktokVideoId);
    if (!cached) return null;
    if (cached.expiresAt && new Date(cached.expiresAt).getTime() <= now.getTime()) {
      return null;
    }
    return cached;
  }

  async saveVideoIntelCache(cache: CachedVideoIntel): Promise<void> {
    this.intelCache.set(cache.tiktokVideoId, cache);
  }

  async getLatestAuditReport(cuentaId: string): Promise<StoredAuditReport | null> {
    const list = this.auditReports
      .filter((r) => r.cuentaId === cuentaId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return list[0] || null;
  }

  async saveAuditReport(
    report: Omit<StoredAuditReport, 'id' | 'createdAt'>
  ): Promise<StoredAuditReport> {
    const stored: StoredAuditReport = {
      ...report,
      id: makeUuid(),
      createdAt: new Date().toISOString(),
    };
    this.auditReports.unshift(stored);
    return stored;
  }

  async getLatestNicheBenchmarks(cuentaId: string, limit = 5): Promise<NicheBenchmarkReport[]> {
    return this.nicheReports
      .filter((r) => r.cuentaId === cuentaId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async saveNicheBenchmark(
    report: Omit<NicheBenchmarkReport, 'id' | 'createdAt'>
  ): Promise<NicheBenchmarkReport> {
    const stored: NicheBenchmarkReport = {
      ...report,
      id: makeUuid(),
      createdAt: new Date().toISOString(),
    };
    this.nicheReports.unshift(stored);
    return stored;
  }
}

// ─── 2. Adaptador Supabase Resiliente (Tablas SQL + Fallback en configuracion_app) ──

interface FallbackRuntimeBlob {
  rateLimitedUntilUtc: string | null;
  ledger: MonidLedgerEntry[];
  profiles: Record<string, AccountProfileSummary>;
  snapshots: VideoSnapshotRecord[];
  anomalies: VideoAnomalyRecord[];
  intelCache: Record<string, CachedVideoIntel>;
  auditReports: StoredAuditReport[];
  nicheReports: NicheBenchmarkReport[];
}

const EMPTY_BLOB: FallbackRuntimeBlob = {
  rateLimitedUntilUtc: null,
  ledger: [],
  profiles: {},
  snapshots: [],
  anomalies: [],
  intelCache: {},
  auditReports: [],
  nicheReports: [],
};

function isMissingTableError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || err.details || '').toLowerCase();
  const code = String(err.code || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

export class SupabaseMonidStorage implements IMonidStorageAdapter {
  private rateLimitedUntilMemory: string | null = null;

  private async loadFallbackBlob(): Promise<FallbackRuntimeBlob> {
    try {
      const db = getSupabase();
      const { data } = await db
        .from('configuracion_app')
        .select('alerta_plantilla_mensaje')
        .eq('id', 'monid_runtime_state')
        .maybeSingle();
      if (data?.alerta_plantilla_mensaje) {
        const parsed = JSON.parse(data.alerta_plantilla_mensaje);
        return { ...EMPTY_BLOB, ...parsed };
      }
    } catch {}
    return { ...EMPTY_BLOB };
  }

  private async saveFallbackBlob(blob: FallbackRuntimeBlob): Promise<void> {
    try {
      const trimmed: FallbackRuntimeBlob = {
        rateLimitedUntilUtc: blob.rateLimitedUntilUtc,
        ledger: blob.ledger.slice(-260),
        profiles: blob.profiles,
        snapshots: blob.snapshots.slice(-150),
        anomalies: blob.anomalies.slice(-80),
        intelCache: blob.intelCache,
        auditReports: blob.auditReports.slice(0, 25),
        nicheReports: blob.nicheReports.slice(0, 15),
      };
      const db = getSupabase();
      await db.from('configuracion_app').upsert(
        {
          id: 'monid_runtime_state',
          alerta_plantilla_mensaje: JSON.stringify(trimmed),
        },
        { onConflict: 'id' }
      );
    } catch {}
  }

  async setRateLimitedUntil(untilIso: string | null): Promise<void> {
    this.rateLimitedUntilMemory = untilIso;
    const blob = await this.loadFallbackBlob();
    blob.rateLimitedUntilUtc = untilIso;
    await this.saveFallbackBlob(blob);
  }

  async getQuotaSnapshot(now: Date = new Date(), walletCapUsd = 0.85): Promise<MonidQuotaSnapshot> {
    const { utcDay, utcHour } = getUtcDayAndHour(now);
    const db = getSupabase();

    const blob = await this.loadFallbackBlob();
    let rateLimitIso = this.rateLimitedUntilMemory || blob.rateLimitedUntilUtc;
    if (rateLimitIso && new Date(rateLimitIso).getTime() <= now.getTime()) {
      rateLimitIso = null;
      this.rateLimitedUntilMemory = null;
    }

    const { data, error } = await db
      .from('monid_quota_ledger')
      .select('utc_day, utc_hour, tier, cost_usd, monid_status')
      .or(`utc_day.eq.${utcDay},tier.eq.PAID_CATALOG`);

    if (!error && Array.isArray(data)) {
      const freeToday = data.filter(
        (r: any) =>
          r.tier === 'FREE' &&
          r.utc_day === utcDay &&
          (r.monid_status === 'OK' || r.monid_status === 'ERROR')
      );
      const dailyFreeUsed = freeToday.length;
      const hourlyFreeUsed = freeToday.filter((r: any) => Number(r.utc_hour) === utcHour).length;
      const lifetimePaidSpendUsd = Number(
        data
          .filter((r: any) => r.tier === 'PAID_CATALOG' && r.monid_status === 'OK')
          .reduce((acc: number, r: any) => acc + Number(r.cost_usd || 0), 0)
          .toFixed(6)
      );

      return {
        utcDay,
        utcHour,
        hourlyFreeUsed,
        hourlyFreeLimit: MONID_HOURLY_FREE_LIMIT,
        dailyFreeUsed,
        dailyFreeLimit: MONID_DAILY_FREE_LIMIT,
        lifetimePaidSpendUsd,
        walletProtectedCapUsd: walletCapUsd,
        rateLimitedUntilUtc: rateLimitIso,
      };
    }

    // Fallback a configuracion_app si la tabla SQL aún no fue creada
    const freeToday = blob.ledger.filter(
      (e) =>
        e.tier === 'FREE' &&
        e.utc_day === utcDay &&
        (e.monid_status === 'OK' || e.monid_status === 'ERROR')
    );
    return {
      utcDay,
      utcHour,
      hourlyFreeUsed: freeToday.filter((e) => e.utc_hour === utcHour).length,
      hourlyFreeLimit: MONID_HOURLY_FREE_LIMIT,
      dailyFreeUsed: freeToday.length,
      dailyFreeLimit: MONID_DAILY_FREE_LIMIT,
      lifetimePaidSpendUsd: Number(
        blob.ledger
          .filter((e) => e.tier === 'PAID_CATALOG' && e.monid_status === 'OK')
          .reduce((acc, e) => acc + Number(e.cost_usd || 0), 0)
          .toFixed(6)
      ),
      walletProtectedCapUsd: walletCapUsd,
      rateLimitedUntilUtc: rateLimitIso,
    };
  }

  async recordLedger(entry: Omit<MonidLedgerEntry, 'id'>): Promise<MonidLedgerEntry> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_quota_ledger')
      .insert({
        executed_at: entry.executed_at,
        utc_day: entry.utc_day,
        utc_hour: entry.utc_hour,
        provider: entry.provider,
        endpoint: entry.endpoint,
        tier: entry.tier,
        cost_usd: entry.cost_usd,
        http_status: entry.http_status,
        monid_status: entry.monid_status,
        dedup_key: entry.dedup_key,
        retry_after_sec: entry.retry_after_sec ?? null,
        run_context: entry.run_context,
        error_message: entry.error_message || '',
      })
      .select('*')
      .maybeSingle();

    if (!error && data) {
      return {
        id: String(data.id),
        ...entry,
      };
    }

    const full: MonidLedgerEntry = { id: makeUuid(), ...entry };
    if (isMissingTableError(error) || error) {
      const blob = await this.loadFallbackBlob();
      blob.ledger.push(full);
      await this.saveFallbackBlob(blob);
    }
    return full;
  }

  async hasDedupHit(dedupKey: string, now: Date = new Date()): Promise<boolean> {
    if (!dedupKey) return false;
    const { utcDay } = getUtcDayAndHour(now);
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_quota_ledger')
      .select('id')
      .eq('dedup_key', dedupKey)
      .eq('utc_day', utcDay)
      .eq('monid_status', 'OK')
      .limit(1);

    if (!error) {
      return Array.isArray(data) && data.length > 0;
    }

    const blob = await this.loadFallbackBlob();
    return blob.ledger.some(
      (e) => e.dedup_key === dedupKey && e.utc_day === utcDay && e.monid_status === 'OK'
    );
  }

  async getAccountProfile(cuentaId: string): Promise<AccountProfileSummary | null> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_account_profiles')
      .select('*')
      .eq('cuenta_id', cuentaId)
      .maybeSingle();

    if (!error && data) {
      return {
        cuentaId: data.cuenta_id,
        handle: data.tiktok_handle,
        nickname: data.nickname || data.tiktok_handle,
        bio: data.bio || '',
        avatarUrl: data.avatar_url || '',
        secUid: data.tiktok_sec_uid || '',
        followerCount: Number(data.followers_count) || 0,
        heartCount: Number(data.hearts_count) || 0,
        videoCount: Number(data.videos_count) || 0,
        rollingMedianViews: Number(data.rolling_median_views) || 0,
        rollingMeanViews: Number(data.rolling_mean_views) || 0,
        lastIngestedAt: data.last_ingested_at || data.updated_at || new Date().toISOString(),
      };
    }

    const blob = await this.loadFallbackBlob();
    return blob.profiles[cuentaId] || null;
  }

  async saveAccountProfile(profile: AccountProfileSummary): Promise<void> {
    const db = getSupabase();
    const { error } = await db.from('monid_account_profiles').upsert(
      {
        cuenta_id: profile.cuentaId,
        tiktok_handle: profile.handle,
        tiktok_sec_uid: profile.secUid || '',
        nickname: profile.nickname || profile.handle,
        bio: profile.bio || '',
        avatar_url: profile.avatarUrl || '',
        followers_count: profile.followerCount,
        hearts_count: profile.heartCount,
        videos_count: profile.videoCount,
        rolling_median_views: profile.rollingMedianViews,
        rolling_mean_views: profile.rollingMeanViews,
        last_ingested_at: profile.lastIngestedAt,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'cuenta_id' }
    );

    if (error) {
      const blob = await this.loadFallbackBlob();
      blob.profiles[profile.cuentaId] = profile;
      await this.saveFallbackBlob(blob);
    }
  }

  async getSnapshotsByAccount(cuentaId: string, limit = 30): Promise<VideoSnapshotRecord[]> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_metric_snapshots')
      .select('*')
      .eq('cuenta_id', cuentaId)
      .order('published_at', { ascending: false, nullsFirst: false })
      .order('snapshot_date', { ascending: false })
      .limit(limit);

    if (!error && Array.isArray(data)) {
      // Deduplicar dejando el snapshot más reciente por tiktok_video_id
      const byVideo = new Map<string, VideoSnapshotRecord>();
      for (const row of data) {
        const vid = String(row.tiktok_video_id);
        const mapped: VideoSnapshotRecord = {
          cuentaId: row.cuenta_id,
          publicacionId: row.publicacion_id || null,
          tiktokVideoId: vid,
          snapshotDate: String(row.snapshot_date),
          postUrl: row.post_url || '',
          caption: row.caption || '',
          coverUrl: row.cover_url || '',
          durationSec: Number(row.duration_sec) || 0,
          publishedAt: row.published_at || null,
          views: Number(row.views) || 0,
          likes: Number(row.likes) || 0,
          comments: Number(row.comments) || 0,
          shares: Number(row.shares) || 0,
          saves: Number(row.saves) || 0,
          engagementRate: Number(row.engagement_rate) || 0,
          sourceEndpoint: row.source_endpoint || '/free/tiktok/videos',
        };
        const prev = byVideo.get(vid);
        if (!prev || mapped.views > prev.views) {
          byVideo.set(vid, mapped);
        }
      }
      return Array.from(byVideo.values()).slice(0, limit);
    }

    const blob = await this.loadFallbackBlob();
    const byVideo = new Map<string, VideoSnapshotRecord>();
    for (const s of blob.snapshots) {
      if (s.cuentaId !== cuentaId) continue;
      const prev = byVideo.get(s.tiktokVideoId);
      if (!prev || s.views > prev.views) {
        byVideo.set(s.tiktokVideoId, s);
      }
    }
    return Array.from(byVideo.values())
      .sort((a, b) => {
        const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
        const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
        if (tb !== ta) return tb - ta;
        return b.snapshotDate.localeCompare(a.snapshotDate);
      })
      .slice(0, limit);
  }

  async saveVideoSnapshots(snapshots: VideoSnapshotRecord[]): Promise<void> {
    if (snapshots.length === 0) return;
    const db = getSupabase();
    const rows = snapshots.map((s) => ({
      cuenta_id: s.cuentaId,
      publicacion_id: s.publicacionId || null,
      tiktok_video_id: s.tiktokVideoId,
      snapshot_date: s.snapshotDate,
      post_url: s.postUrl,
      caption: s.caption,
      cover_url: s.coverUrl,
      duration_sec: s.durationSec,
      published_at: s.publishedAt,
      views: s.views,
      likes: s.likes,
      comments: s.comments,
      shares: s.shares,
      saves: s.saves,
      engagement_rate: s.engagementRate,
      source_endpoint: s.sourceEndpoint,
    }));

    const { error } = await db
      .from('monid_metric_snapshots')
      .upsert(rows, { onConflict: 'tiktok_video_id,snapshot_date' });

    if (error) {
      const blob = await this.loadFallbackBlob();
      for (const snap of snapshots) {
        const idx = blob.snapshots.findIndex(
          (s) => s.tiktokVideoId === snap.tiktokVideoId && s.snapshotDate === snap.snapshotDate
        );
        if (idx >= 0) {
          blob.snapshots[idx] = {
            ...snap,
            views: Math.max(blob.snapshots[idx].views, snap.views),
          };
        } else {
          blob.snapshots.push(snap);
        }
      }
      await this.saveFallbackBlob(blob);
    }
  }

  async getAnomaliesByAccount(cuentaId: string, limit = 15): Promise<VideoAnomalyRecord[]> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_anomalies')
      .select('*')
      .eq('cuenta_id', cuentaId)
      .order('cycle_date', { ascending: false })
      .limit(limit);

    if (!error && Array.isArray(data)) {
      return data.map((r: any) => ({
        cuentaId: r.cuenta_id,
        tiktokVideoId: r.tiktok_video_id,
        publicacionId: r.publicacion_id || null,
        cycleDate: String(r.cycle_date),
        direction: r.direction,
        severity: r.severity,
        videoViews: Number(r.video_views) || 0,
        baselineMedian: Number(r.baseline_median) || 0,
        baselineMean: Number(r.baseline_mean) || 0,
        deviationPct: Number(r.deviation_pct) || 0,
        windowSize: Number(r.window_size) || 10,
        durationBucket: 'mid_16_35s',
      }));
    }

    const blob = await this.loadFallbackBlob();
    return blob.anomalies.filter((a) => a.cuentaId === cuentaId).slice(0, limit);
  }

  async saveAnomalies(anomalies: VideoAnomalyRecord[]): Promise<void> {
    if (anomalies.length === 0) return;
    const db = getSupabase();
    const rows = anomalies.map((a) => ({
      cuenta_id: a.cuentaId,
      tiktok_video_id: a.tiktokVideoId,
      publicacion_id: a.publicacionId || null,
      cycle_date: a.cycleDate,
      direction: a.direction,
      severity: a.severity,
      video_views: a.videoViews,
      baseline_median: a.baselineMedian,
      baseline_mean: a.baselineMean,
      deviation_pct: a.deviationPct,
      window_size: a.windowSize,
    }));

    const { error } = await db
      .from('monid_anomalies')
      .upsert(rows, { onConflict: 'tiktok_video_id,cycle_date' });

    if (error) {
      const blob = await this.loadFallbackBlob();
      for (const anom of anomalies) {
        const idx = blob.anomalies.findIndex(
          (x) => x.tiktokVideoId === anom.tiktokVideoId && x.cycleDate === anom.cycleDate
        );
        if (idx >= 0) blob.anomalies[idx] = anom;
        else blob.anomalies.push(anom);
      }
      await this.saveFallbackBlob(blob);
    }
  }

  async getVideoIntelCache(tiktokVideoId: string, now: Date = new Date()): Promise<CachedVideoIntel | null> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_video_intel_cache')
      .select('*')
      .eq('tiktok_video_id', tiktokVideoId)
      .maybeSingle();

    if (!error && data) {
      if (data.expires_at && new Date(data.expires_at).getTime() <= now.getTime()) {
        return null;
      }
      return {
        tiktokVideoId: data.tiktok_video_id,
        cuentaId: data.cuenta_id || undefined,
        transcriptSegments: Array.isArray(data.transcript_segments) ? data.transcript_segments : [],
        topComments: Array.isArray(data.top_comments) ? data.top_comments : [],
        transcriptFetchedAt: data.transcript_fetched_at,
        commentsFetchedAt: data.comments_fetched_at,
        expiresAt: data.expires_at,
      };
    }

    const blob = await this.loadFallbackBlob();
    const cached = blob.intelCache[tiktokVideoId];
    if (!cached) return null;
    if (cached.expiresAt && new Date(cached.expiresAt).getTime() <= now.getTime()) return null;
    return cached;
  }

  async saveVideoIntelCache(cache: CachedVideoIntel): Promise<void> {
    const db = getSupabase();
    const { error } = await db.from('monid_video_intel_cache').upsert(
      {
        tiktok_video_id: cache.tiktokVideoId,
        cuenta_id: cache.cuentaId || null,
        transcript_segments: cache.transcriptSegments,
        top_comments: cache.topComments,
        transcript_fetched_at: cache.transcriptFetchedAt || new Date().toISOString(),
        comments_fetched_at: cache.commentsFetchedAt || new Date().toISOString(),
        expires_at: cache.expiresAt || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'tiktok_video_id' }
    );

    if (error) {
      const blob = await this.loadFallbackBlob();
      blob.intelCache[cache.tiktokVideoId] = cache;
      await this.saveFallbackBlob(blob);
    }
  }

  async getLatestAuditReport(cuentaId: string): Promise<StoredAuditReport | null> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_ai_audit_reports')
      .select('*')
      .eq('cuenta_id', cuentaId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!error && data) {
      const medianFallback = Number(data.observed_facts?.median_views) || 0;
      const defaultCohortStats = {
        sample_size: Number(data.sample_audit?.sample_size) || 0,
        is_truncated: Boolean(data.sample_audit?.is_truncated ?? true),
        age_window: '72h' as const,
        time_window_label: String(data.sample_audit?.time_window || 'N/A'),
        secondary_signals_scarcity: String(data.sample_audit?.secondary_signals_scarcity || 'Sin datos'),
        certainty_cap: (data.sample_audit?.certainty_cap === 'medium' ? 'medium' : 'low') as 'low' | 'medium',
        percentiles: {
          p25: Number(data.observed_facts?.views_range?.min) || 0,
          p50: medianFallback,
          p75: Number(data.observed_facts?.views_range?.max) || medianFallback,
          p90: Number(data.observed_facts?.views_range?.max) || medianFallback,
        },
        forecast_next_post_range: {
          low_p25: Number(data.observed_facts?.views_range?.min) || 0,
          median_p50: medianFallback,
          high_p75: Number(data.observed_facts?.views_range?.max) || medianFallback,
          stretch_p90: Number(data.observed_facts?.views_range?.max) || medianFallback,
          horizon_window: '72h' as const,
          velocity_note: 'Rango reconstruido desde cohorte guardada.',
        },
        niche_search_signal: {
          query_used: '',
          demand_verdict: 'unverified' as const,
          reference_median_views: 0,
          diagnosis: 'Ejecuta un nuevo análisis para cruzar con /free/tiktok/search.',
        },
      };

      const storedCohortStats =
        data.cohort_stats && data.cohort_stats.percentiles
          ? data.cohort_stats
          : data.observed_facts?._cohort_stats || defaultCohortStats;

      const storedVelocitySignals = Array.isArray(data.velocity_signals) && data.velocity_signals.length > 0
        ? data.velocity_signals
        : Array.isArray(data.observed_facts?._velocity_signals)
        ? data.observed_facts._velocity_signals
        : [];

      const storedBatchPlan =
        data.batch_plan && data.batch_plan.single_variable_test
          ? data.batch_plan
          : data.observed_facts?._batch_plan || {
              batch_size_pieces: 6,
              keep_constant: Array.isArray(data.do_not_change) && data.do_not_change.length > 0 ? data.do_not_change : ['Mantener formato actual'],
              single_variable_test: {
                variable_axis: 'HOOK' as const,
                hypothesis_ref: 'H1',
                exact_change: data.next_batch_adjustments?.[0]?.change || 'Ajustar gancho 0-3s',
                recommended_title_or_hook: data.next_batch_adjustments?.[0]?.recommended_title_or_hook,
              },
              packaging_checks: [],
              publish_gate: (data.publish_gate === 'auto_ok' ? 'auto_ok' : 'needs_review') as 'auto_ok' | 'needs_review',
              gate_reason: 'Cargado de reporte previo',
            };

      const missingPriv = Array.isArray(data.missing_private_telemetry) && data.missing_private_telemetry.length > 0
        ? data.missing_private_telemetry
        : Array.isArray(data.missing_data_for_higher_certainty)
        ? data.missing_data_for_higher_certainty
        : [];

      return {
        id: String(data.id),
        cuentaId: data.cuenta_id,
        cycleDate: String(data.cycle_date),
        bestVideoId: data.tiktok_video_id || null,
        worstVideoId: null,
        modelUsed: data.model_used || 'gemini-flash-lite-latest',
        executive_verdict: data.executive_verdict || '',
        confidence: data.confidence || 'low',
        publish_gate: data.publish_gate || 'needs_review',
        cohort_stats: storedCohortStats,
        velocity_signals: storedVelocitySignals,
        sample_audit: data.sample_audit || {
          sample_size: 0,
          is_truncated: true,
          time_window: 'N/A',
          secondary_signals_scarcity: 'Sin datos',
          cohorts_compared: [],
          certainty_cap: 'low',
        },
        observed_facts: data.observed_facts || {
          median_views: 0,
          views_range: { min: 0, max: 0 },
          reach_metrics_summary: '',
          relative_interaction_summary: '',
          cohort_anomalies: [],
          explicit_limits: [],
        },
        layer_diagnosis: data.layer_diagnosis || {
          packaging_and_safe_zone: '',
          hook_and_script: '',
          conversation_and_audience: '',
        },
        hypotheses: Array.isArray(data.hypotheses) ? data.hypotheses : [],
        batch_plan: storedBatchPlan,
        do_not_change: Array.isArray(data.do_not_change) ? data.do_not_change : [],
        next_batch_adjustments: Array.isArray(data.next_batch_adjustments)
          ? data.next_batch_adjustments
          : [],
        missing_private_telemetry: missingPriv,
        missing_data_for_higher_certainty: missingPriv,
        status: data.status || 'NEEDS_HUMAN_REVIEW',
        appliedToPublicacionId: data.applied_to_publicacion_id || null,
        createdAt: data.created_at || new Date().toISOString(),
      };
    }

    const blob = await this.loadFallbackBlob();
    return blob.auditReports.find((r) => r.cuentaId === cuentaId) || null;
  }

  async saveAuditReport(
    report: Omit<StoredAuditReport, 'id' | 'createdAt'>
  ): Promise<StoredAuditReport> {
    const db = getSupabase();
    const enrichedObservedFacts = {
      ...report.observed_facts,
      _cohort_stats: report.cohort_stats,
      _velocity_signals: report.velocity_signals,
      _batch_plan: report.batch_plan,
    };

    const basePayload = {
      cuenta_id: report.cuentaId,
      tiktok_video_id: report.bestVideoId || report.worstVideoId || null,
      cycle_date: report.cycleDate,
      role_in_cycle: 'ACCOUNT_BATCH',
      model_used: report.modelUsed,
      executive_verdict: report.executive_verdict,
      confidence: report.confidence,
      publish_gate: report.publish_gate,
      sample_audit: report.sample_audit,
      observed_facts: enrichedObservedFacts,
      layer_diagnosis: report.layer_diagnosis,
      hypotheses: report.hypotheses,
      do_not_change: report.do_not_change,
      next_batch_adjustments: report.next_batch_adjustments,
      missing_data_for_higher_certainty: report.missing_private_telemetry,
      applied_to_publicacion_id: report.appliedToPublicacionId || null,
      status: report.status,
    };

    let { data, error } = await db
      .from('monid_ai_audit_reports')
      .insert({
        ...basePayload,
        cohort_stats: report.cohort_stats,
        velocity_signals: report.velocity_signals,
        batch_plan: report.batch_plan,
        missing_private_telemetry: report.missing_private_telemetry,
      })
      .select('*')
      .maybeSingle();

    // Si la tabla existe de una versión previa sin las 4 columnas nuevas, reintentar con basePayload (que las embebe en observed_facts)
    if (error && String(error.message || '').includes('column')) {
      const retry = await db
        .from('monid_ai_audit_reports')
        .insert(basePayload)
        .select('*')
        .maybeSingle();
      data = retry.data;
      error = retry.error;
    }

    const stored: StoredAuditReport = {
      ...report,
      id: data?.id ? String(data.id) : makeUuid(),
      createdAt: data?.created_at || new Date().toISOString(),
    };

    if (error) {
      const blob = await this.loadFallbackBlob();
      blob.auditReports.unshift(stored);
      await this.saveFallbackBlob(blob);
    }

    return stored;
  }

  async getLatestNicheBenchmarks(cuentaId: string, limit = 5): Promise<NicheBenchmarkReport[]> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_niche_benchmarks')
      .select('*')
      .eq('cuenta_id', cuentaId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (!error && Array.isArray(data)) {
      return data.map((r: any) => ({
        id: String(r.id),
        cuentaId: r.cuenta_id,
        runMonth: r.run_month,
        queryOrTarget: r.query_or_target,
        sourceEndpoints: Array.isArray(r.insights_json?.sourceEndpoints)
          ? r.insights_json.sourceEndpoints
          : [r.source_endpoint],
        trendingHooks: Array.isArray(r.insights_json?.trendingHooks)
          ? r.insights_json.trendingHooks
          : [],
        referenceCreators: Array.isArray(r.insights_json?.referenceCreators)
          ? r.insights_json.referenceCreators
          : [],
        contentIdeas: Array.isArray(r.insights_json?.contentIdeas)
          ? r.insights_json.contentIdeas
          : [],
        spendUsd: Number(r.spend_usd) || 0,
        createdAt: r.created_at,
      }));
    }

    const blob = await this.loadFallbackBlob();
    return blob.nicheReports.filter((r) => r.cuentaId === cuentaId).slice(0, limit);
  }

  async saveNicheBenchmark(
    report: Omit<NicheBenchmarkReport, 'id' | 'createdAt'>
  ): Promise<NicheBenchmarkReport> {
    const db = getSupabase();
    const { data, error } = await db
      .from('monid_niche_benchmarks')
      .insert({
        cuenta_id: report.cuentaId,
        run_month: report.runMonth,
        source_endpoint: report.sourceEndpoints.join(','),
        query_or_target: report.queryOrTarget,
        insights_json: {
          sourceEndpoints: report.sourceEndpoints,
          trendingHooks: report.trendingHooks,
          referenceCreators: report.referenceCreators,
          contentIdeas: report.contentIdeas,
        },
        spend_usd: report.spendUsd,
      })
      .select('*')
      .maybeSingle();

    const stored: NicheBenchmarkReport = {
      ...report,
      id: data?.id ? String(data.id) : makeUuid(),
      createdAt: data?.created_at || new Date().toISOString(),
    };

    if (error) {
      const blob = await this.loadFallbackBlob();
      blob.nicheReports.unshift(stored);
      await this.saveFallbackBlob(blob);
    }

    return stored;
  }
}
