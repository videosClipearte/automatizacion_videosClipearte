// src/lib/monid/monidClient.ts
import {
  evaluateMonidPolicy,
  getUtcDayAndHour,
  MONID_DAILY_FREE_LIMIT,
  MONID_HOURLY_FREE_LIMIT,
  MonidRateLimitError,
} from './monidPolicies';
import type { IMonidStorageAdapter } from './monidQuotaStore';
import {
  MONID_VIDEOS_PER_CALL,
  type MonidRunContext,
  type MonidRuntimeConfig,
  type NormalizedTikTokProfile,
  type NormalizedTikTokVideo,
  type TopLevelComment,
  type TranscriptSegment,
} from './monidTypes';

export const MONID_RUN_URL = 'https://api.monid.ai/v1/run';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type SleepFn = (ms: number) => Promise<void>;

export interface MonidClientDeps {
  storage: IMonidStorageAdapter;
  config: MonidRuntimeConfig;
  fetchFn?: FetchLike;
  sleepFn?: SleepFn;
  nowFn?: () => Date;
  maxBackoffWaitSec?: number; // Máx segundos que espera inline antes de lanzar o usar fallback
}

export interface MonidRunCallOptions {
  endpoint: string;
  provider?: string;
  params: Record<string, any>;
  runContext: MonidRunContext;
  dedupKey?: string;
  triggeredByFreeRateLimit?: boolean;
  paidFallbackEndpoint?: string;
}

export interface MonidRunResult<T = any> {
  data: T;
  usedEndpoint: string;
  tier: 'FREE' | 'PAID_CATALOG';
  costUsd: number;
  fromDryRun: boolean;
  retriedAfterRateLimit: boolean;
}

function parseRetryAfterSeconds(res: Response, body: any): number {
  const headerVal = res.headers?.get?.('retry-after');
  if (headerVal) {
    const num = Number(headerVal);
    if (!isNaN(num) && num > 0) return Math.ceil(num);
    const asDate = Date.parse(headerVal);
    if (!isNaN(asDate)) {
      const diffSec = Math.ceil((asDate - Date.now()) / 1000);
      if (diffSec > 0) return diffSec;
    }
  }
  const bodyRetry =
    body?.retry_after ??
    body?.retryAfter ??
    body?.retry_after_sec ??
    body?.error?.retry_after ??
    body?.details?.retry_after;
  if (typeof bodyRetry === 'number' && bodyRetry > 0) {
    return Math.ceil(bodyRetry);
  }
  return 20;
}

function isRateLimitedPayload(status: number, body: any): boolean {
  if (status === 429) return true;
  const code = String(body?.code || body?.error?.code || body?.status || '').toUpperCase();
  const msg = String(body?.message || body?.error?.message || body?.error || '').toUpperCase();
  return code === 'RATE_LIMITED' || msg.includes('RATE_LIMITED') || msg.includes('TOO MANY REQUESTS');
}

export class MonidClient {
  private readonly storage: IMonidStorageAdapter;
  private readonly config: MonidRuntimeConfig;
  private readonly fetchFn: FetchLike;
  private readonly sleepFn: SleepFn;
  private readonly nowFn: () => Date;
  private readonly maxBackoffWaitSec: number;
  private currentRunPaidSpendUsd = 0;

  constructor(deps: MonidClientDeps) {
    this.storage = deps.storage;
    this.config = deps.config;
    this.fetchFn = deps.fetchFn || ((url, init) => fetch(url, init));
    this.sleepFn = deps.sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.nowFn = deps.nowFn || (() => new Date());
    this.maxBackoffWaitSec = deps.maxBackoffWaitSec ?? 15;
  }

  public getRunPaidSpendUsd(): number {
    return this.currentRunPaidSpendUsd;
  }

  /**
   * Ejecuta una llamada gobernada a `POST https://api.monid.ai/v1/run`
   * aplicando allowlist/denylist, límites 50/h y 200/d UTC, backoff en RATE_LIMITED,
   * fallback controlado por presupuesto y modo `dry_run`.
   */
  public async run<T = any>(opts: MonidRunCallOptions): Promise<MonidRunResult<T>> {
    const now = this.nowFn();
    const { utcDay, utcHour } = getUtcDayAndHour(now);
    const quota = await this.storage.getQuotaSnapshot(now, this.config.maxWalletCapUsd);

    // 1. Evaluar política estricta de costos y lista blanca/negra
    let spec;
    try {
      spec = evaluateMonidPolicy({
        endpoint: opts.endpoint,
        provider: opts.provider,
        runContext: opts.runContext,
        triggeredByFreeRateLimit: opts.triggeredByFreeRateLimit,
        paidFallbackEnabled: this.config.paidFallbackOnRateLimit,
        currentRunPaidSpendUsd: this.currentRunPaidSpendUsd,
        lifetimePaidSpendUsd: quota.lifetimePaidSpendUsd,
        maxPaidSpendUsd: this.config.maxPaidSpendUsd,
        maxWalletCapUsd: this.config.maxWalletCapUsd,
      });
    } catch (policyErr: any) {
      await this.storage.recordLedger({
        executed_at: now.toISOString(),
        utc_day: utcDay,
        utc_hour: utcHour,
        provider: opts.provider || 'sft',
        endpoint: opts.endpoint,
        tier: opts.endpoint.startsWith('/free/') ? 'FREE' : 'PAID_CATALOG',
        cost_usd: 0,
        http_status: 403,
        monid_status: 'BLOCKED_POLICY',
        dedup_key: opts.dedupKey || '',
        run_context: opts.runContext,
        error_message: policyErr?.message || 'Bloqueado por política',
      });
      throw policyErr;
    }

    // 2. Modo Dry Run (0 costo, 0 consumo de cuota real)
    if (this.config.dryRun) {
      await this.storage.recordLedger({
        executed_at: now.toISOString(),
        utc_day: utcDay,
        utc_hour: utcHour,
        provider: spec.provider,
        endpoint: spec.endpoint,
        tier: spec.tier,
        cost_usd: 0,
        http_status: 200,
        monid_status: 'DRY_RUN',
        dedup_key: opts.dedupKey || '',
        run_context: opts.runContext,
      });
      return {
        data: this.buildDryRunFixture(spec.endpoint, opts.params) as T,
        usedEndpoint: spec.endpoint,
        tier: spec.tier,
        costUsd: 0,
        fromDryRun: true,
        retriedAfterRateLimit: false,
      };
    }

    // 3. Verificar límites locales de cuota gratuita (50/hora y 200/día con reinicio 00:00 UTC)
    if (spec.tier === 'FREE') {
      if (quota.rateLimitedUntilUtc) {
        const waitMs = new Date(quota.rateLimitedUntilUtc).getTime() - now.getTime();
        if (waitMs > 0) {
          const waitSec = Math.ceil(waitMs / 1000);
          return this.handleRateLimitReaction<T>(opts, waitSec, utcDay, utcHour);
        } else {
          // Ya expiró el backoff: limpiar explícitamente en BD para que ningún otro worker lo siga viendo
          await this.storage.setRateLimitedUntil(null);
        }
      }

      if (quota.dailyFreeUsed >= MONID_DAILY_FREE_LIMIT) {
        // Segundos hasta las 00:00 UTC del día siguiente
        const nextUtcMidnight = Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate() + 1,
          0,
          0,
          0
        );
        const waitSec = Math.max(1, Math.ceil((nextUtcMidnight - now.getTime()) / 1000));
        return this.handleRateLimitReaction<T>(opts, waitSec, utcDay, utcHour);
      }

      if (quota.hourlyFreeUsed >= MONID_HOURLY_FREE_LIMIT) {
        const nextUtcHour = Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate(),
          now.getUTCHours() + 1,
          0,
          0
        );
        const waitSec = Math.max(1, Math.ceil((nextUtcHour - now.getTime()) / 1000));
        return this.handleRateLimitReaction<T>(opts, waitSec, utcDay, utcHour);
      }
    }

    // 4. Validar API key
    const apiKey = (this.config.apiKey || '').trim();
    if (!apiKey) {
      throw new Error(
        'Falta MONID_API_KEY. Configúrala en Ajustes → Integraciones o activa el modo Dry Run.'
      );
    }

    // 5. Ejecutar llamada HTTP a Monid (con soporte de backoff si devuelve RATE_LIMITED)
    return this.executeHttpRun<T>(spec.provider, spec.endpoint, spec.tier, spec.estimatedCostUsd, opts);
  }

  private async executeHttpRun<T>(
    provider: string,
    endpoint: string,
    tier: 'FREE' | 'PAID_CATALOG',
    estimatedCostUsd: number,
    opts: MonidRunCallOptions,
    isRetry = false,
    inputMode: 'body' | 'queryParams' = 'body'
  ): Promise<MonidRunResult<T>> {
    const now = this.nowFn();
    const { utcDay, utcHour } = getUtcDayAndHour(now);

    const maxCost =
      tier === 'FREE'
        ? 0
        : Number(Math.max(0, Math.min(estimatedCostUsd, this.config.maxPaidSpendUsd)).toFixed(6));

    // Monid /v1/run exige `input` (no `params`) y `maxCost` para proteger el saldo.
    // Los endpoints /free/tiktok/* suelen usar `queryParams` o `body`; soportamos fallback automático si devuelve 400/422.
    const requestPayload = {
      provider,
      endpoint,
      maxCost,
      input:
        inputMode === 'queryParams'
          ? { queryParams: opts.params }
          : { body: opts.params },
    };

    const response = await this.fetchFn(MONID_RUN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.apiKey.trim()}`,
      },
      body: JSON.stringify(requestPayload),
    });

    const rawText = await response.text();
    let parsed: any = {};
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch {
      parsed = { raw: rawText };
    }

    // Reintentar una sola vez alternando `queryParams` <-> `body` si Monid rechaza la ubicación de entrada (400/422)
    if (!isRetry && (response.status === 400 || response.status === 422)) {
      const altMode: 'body' | 'queryParams' = inputMode === 'queryParams' ? 'body' : 'queryParams';
      const errHint = String(parsed?.error?.message || parsed?.message || rawText || '').toLowerCase();
      if (
        errHint.includes('input') ||
        errHint.includes('body') ||
        errHint.includes('query') ||
        errHint.includes('required') ||
        errHint.includes('invalid') ||
        errHint.includes('schema') ||
        response.status === 422
      ) {
        return this.executeHttpRun<T>(
          provider,
          endpoint,
          tier,
          estimatedCostUsd,
          opts,
          true,
          altMode
        );
      }
    }

    // Caso RATE_LIMITED desde Monid
    if (isRateLimitedPayload(response.status, parsed)) {
      const retryAfterSec = parseRetryAfterSeconds(response, parsed);
      const untilIso = new Date(now.getTime() + retryAfterSec * 1000).toISOString();
      await this.storage.setRateLimitedUntil(untilIso);
      await this.storage.recordLedger({
        executed_at: now.toISOString(),
        utc_day: utcDay,
        utc_hour: utcHour,
        provider,
        endpoint,
        tier,
        cost_usd: 0,
        http_status: response.status || 429,
        monid_status: 'RATE_LIMITED',
        dedup_key: opts.dedupKey || '',
        retry_after_sec: retryAfterSec,
        run_context: opts.runContext,
        error_message: `RATE_LIMITED (espera ${retryAfterSec}s)`,
      });

      if (!isRetry && retryAfterSec <= this.maxBackoffWaitSec) {
        await this.sleepFn(retryAfterSec * 1000);
        await this.storage.setRateLimitedUntil(null);
        return this.executeHttpRun<T>(provider, endpoint, tier, estimatedCostUsd, opts, true);
      }

      // Intentar fallback controlado al catálogo de bajo costo si aplica
      if (
        tier === 'FREE' &&
        this.config.paidFallbackOnRateLimit &&
        opts.paidFallbackEndpoint
      ) {
        return this.run<T>({
          ...opts,
          endpoint: opts.paidFallbackEndpoint,
          provider: undefined,
          triggeredByFreeRateLimit: true,
          paidFallbackEndpoint: undefined,
        });
      }

      throw new MonidRateLimitError(
        `Cuota gratuita Monid en RATE_LIMITED. Reintentar en ${retryAfterSec}s.`,
        retryAfterSec
      );
    }

    if (!response.ok) {
      const detail =
        parsed?.error?.message ||
        parsed?.error ||
        parsed?.message ||
        (rawText ? rawText.slice(0, 240) : '');
      const errMsg = `Monid HTTP ${response.status} en ${endpoint}${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`;
      await this.storage.recordLedger({
        executed_at: now.toISOString(),
        utc_day: utcDay,
        utc_hour: utcHour,
        provider,
        endpoint,
        tier,
        cost_usd: 0,
        http_status: response.status,
        monid_status: 'ERROR',
        dedup_key: opts.dedupKey || '',
        run_context: opts.runContext,
        error_message: errMsg,
      });
      const err: any = new Error(errMsg);
      err.httpStatus = response.status;
      throw err;
    }

    const billedUsd =
      tier === 'FREE'
        ? 0
        : typeof parsed?.cost_usd === 'number'
        ? parsed.cost_usd
        : estimatedCostUsd;

    if (tier === 'PAID_CATALOG') {
      this.currentRunPaidSpendUsd = Number((this.currentRunPaidSpendUsd + billedUsd).toFixed(6));
    }

    await this.storage.recordLedger({
      executed_at: now.toISOString(),
      utc_day: utcDay,
      utc_hour: utcHour,
      provider,
      endpoint,
      tier,
      cost_usd: billedUsd,
      http_status: response.status,
      monid_status: 'OK',
      dedup_key: opts.dedupKey || '',
      run_context: opts.runContext,
    });

    const payload =
      parsed?.data !== undefined
        ? parsed.data
        : parsed?.output !== undefined
        ? parsed.output
        : parsed?.result !== undefined
        ? parsed.result
        : parsed?.response !== undefined
        ? parsed.response
        : parsed;

    return {
      data: payload as T,
      usedEndpoint: endpoint,
      tier,
      costUsd: billedUsd,
      fromDryRun: false,
      retriedAfterRateLimit: isRetry,
    };
  }

  private async handleRateLimitReaction<T>(
    opts: MonidRunCallOptions,
    waitSec: number,
    utcDay: string,
    utcHour: number
  ): Promise<MonidRunResult<T>> {
    const now = this.nowFn();
    await this.storage.recordLedger({
      executed_at: now.toISOString(),
      utc_day: utcDay,
      utc_hour: utcHour,
      provider: opts.provider || 'sft',
      endpoint: opts.endpoint,
      tier: 'FREE',
      cost_usd: 0,
      http_status: 429,
      monid_status: 'RATE_LIMITED',
      dedup_key: opts.dedupKey || '',
      retry_after_sec: waitSec,
      run_context: opts.runContext,
      error_message: `Guardián local de cuota activado (espera ${waitSec}s)`,
    });

    if (this.config.paidFallbackOnRateLimit && opts.paidFallbackEndpoint) {
      return this.run<T>({
        ...opts,
        endpoint: opts.paidFallbackEndpoint,
        provider: undefined,
        triggeredByFreeRateLimit: true,
        paidFallbackEndpoint: undefined,
      });
    }

    throw new MonidRateLimitError(
      `Límite de cuota gratuita alcanzado (50/h · 200/d UTC). Espera ${waitSec}s.`,
      waitSec
    );
  }

  // ─── Métodos de Alto Nivel Normalizados (TikTok Free Social API) ──────────

  public async fetchTikTokProfile(
    handle: string,
    runContext: MonidRunContext = 'DAILY_INGEST'
  ): Promise<NormalizedTikTokProfile> {
    const cleanHandle = handle.replace(/^@/, '').trim();
    const res = await this.run<any>({
      endpoint: '/free/tiktok/profile',
      provider: 'sft',
      params: { handle: cleanHandle },
      runContext,
      dedupKey: `profile:${cleanHandle.toLowerCase()}`,
    });

    const u = res.data?.user || res.data?.profile || res.data || {};
    const stats = res.data?.stats || u?.stats || {};
    return {
      handle: cleanHandle,
      nickname: String(u.nickname || u.displayName || u.uniqueId || cleanHandle),
      bio: String(u.signature || u.bio || ''),
      avatarUrl: String(u.avatarMedium || u.avatarThumb || u.avatar || ''),
      secUid: String(u.secUid || ''),
      followerCount: Number(stats.followerCount ?? u.followerCount ?? u.followers ?? 0) || 0,
      heartCount: Number(stats.heartCount ?? stats.heart ?? u.heartCount ?? u.likes ?? 0) || 0,
      videoCount: Number(stats.videoCount ?? u.videoCount ?? u.videos ?? 0) || 0,
    };
  }

  /**
   * Obtiene hasta `limit` reels recientes de la cuenta (Monid exige `limit <= 10` por llamada).
   * Si se solicita más de 10 (ej. 20) y Monid devuelve `cursor`/`nextCursor`, pagina automáticamente
   * con una pausa de 350ms para traer los últimos 20 videos reales ordenados del más nuevo al más viejo.
   */
  public async fetchTikTokAccountVideos(
    handle: string,
    runContext: MonidRunContext = 'DAILY_INGEST',
    limit = MONID_VIDEOS_PER_CALL
  ): Promise<NormalizedTikTokVideo[]> {
    const cleanHandle = handle.replace(/^@/, '').trim();
    const targetTotal = Math.max(1, Math.min(20, limit));
    const pageLimit = Math.min(MONID_VIDEOS_PER_CALL, targetTotal);

    const extractItems = (data: any): any[] => {
      if (Array.isArray(data)) return data;
      if (!data || typeof data !== 'object') return [];
      const direct =
        data.videos ||
        data.items ||
        data.itemList ||
        data.aweme_list ||
        data.list ||
        data.results;
      if (Array.isArray(direct)) return direct;
      if (data.data) return extractItems(data.data);
      if (data.output) return extractItems(data.output);
      if (data.result) return extractItems(data.result);
      return [];
    };

    const extractCursor = (data: any): string | number | null => {
      const c =
        data?.nextCursor ??
        data?.next_cursor ??
        data?.cursor ??
        data?.maxCursor ??
        data?.max_cursor ??
        null;
      if (c === null || c === undefined || c === '' || c === 0 || c === '0') return null;
      return c;
    };

    const page1 = await this.run<any>({
      endpoint: '/free/tiktok/videos',
      provider: 'sft',
      params: { handle: cleanHandle, limit: pageLimit },
      runContext,
      dedupKey: `videos:${cleanHandle.toLowerCase()}`,
    });

    const collected: NormalizedTikTokVideo[] = extractItems(page1.data)
      .map((item) => this.normalizeVideoItem(item, cleanHandle))
      .filter((v) => Boolean(v.tiktokVideoId));

    // Si se pidieron >10 (ej. 20) y hay cursor de paginación, traer página 2 respetando RATE_LIMITED
    const cursor = extractCursor(page1.data);
    if (targetTotal > pageLimit && collected.length < targetTotal && cursor !== null && !this.config.dryRun) {
      try {
        await this.sleepFn(350);
        const page2 = await this.run<any>({
          endpoint: '/free/tiktok/videos',
          provider: 'sft',
          params: { handle: cleanHandle, limit: Math.min(MONID_VIDEOS_PER_CALL, targetTotal - collected.length), cursor },
          runContext,
          dedupKey: `videos:${cleanHandle.toLowerCase()}:p2`,
        });
        const seen = new Set(collected.map((v) => v.tiktokVideoId));
        for (const item of extractItems(page2.data)) {
          const norm = this.normalizeVideoItem(item, cleanHandle);
          if (norm.tiktokVideoId && !seen.has(norm.tiktokVideoId)) {
            seen.add(norm.tiktokVideoId);
            collected.push(norm);
          }
        }
      } catch {
        // Si el endpoint no soporta `cursor` o entra en RATE_LIMITED, conservar página 1 limpia
      }
    }

    // Ordenar estrictamente del más reciente al más antiguo por fecha real de publicación
    return collected
      .sort((a, b) => {
        const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
        const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
        return tb - ta;
      })
      .slice(0, targetTotal);
  }

  public async fetchSingleTikTokVideo(
    videoIdOrUrl: string,
    handleHint = 'tiktok',
    runContext: MonidRunContext = 'MANUAL_RESCAN'
  ): Promise<NormalizedTikTokVideo> {
    const res = await this.run<any>({
      endpoint: '/free/tiktok/video',
      provider: 'sft',
      params: videoIdOrUrl.startsWith('http')
        ? { url: videoIdOrUrl }
        : { video_id: videoIdOrUrl },
      runContext,
      dedupKey: `video:${videoIdOrUrl}`,
      paidFallbackEndpoint: '/tiktok/video',
    });

    const item = res.data?.video || res.data?.item || res.data || {};
    return this.normalizeVideoItem(item, handleHint);
  }

  public async fetchVideoTranscript(
    tiktokVideoId: string,
    postUrl?: string
  ): Promise<TranscriptSegment[]> {
    const res = await this.run<any>({
      endpoint: '/free/tiktok/transcript',
      provider: 'sft',
      params: postUrl ? { url: postUrl } : { video_id: tiktokVideoId },
      runContext: 'SELECTIVE_AUDIT',
      dedupKey: `transcript:${tiktokVideoId}`,
    });

    const rawSegs: any[] = Array.isArray(res.data?.segments)
      ? res.data.segments
      : Array.isArray(res.data?.transcript)
      ? res.data.transcript
      : Array.isArray(res.data)
      ? res.data
      : typeof res.data?.text === 'string' && res.data.text.trim()
      ? [{ start_ms: 0, end_ms: 15000, text: res.data.text }]
      : [];

    return rawSegs
      .map((s) => ({
        startMs: Number(s.start_ms ?? (s.start !== undefined ? Number(s.start) * 1000 : 0)) || 0,
        endMs: Number(s.end_ms ?? (s.end !== undefined ? Number(s.end) * 1000 : 3000)) || 3000,
        text: String(s.text || s.content || '').trim(),
      }))
      .filter((s) => s.text.length > 0);
  }

  public async fetchVideoComments(
    tiktokVideoId: string,
    postUrl?: string,
    limit = 20
  ): Promise<TopLevelComment[]> {
    const safeLimit = Math.max(1, Math.min(25, limit));
    const res = await this.run<any>({
      endpoint: '/free/tiktok/comments',
      provider: 'sft',
      params: {
        ...(postUrl ? { url: postUrl } : { video_id: tiktokVideoId }),
        limit: safeLimit,
      },
      runContext: 'SELECTIVE_AUDIT',
      dedupKey: `comments:${tiktokVideoId}`,
    });

    const rawComments: any[] = Array.isArray(res.data?.comments)
      ? res.data.comments
      : Array.isArray(res.data)
      ? res.data
      : [];

    return rawComments
      .slice(0, limit)
      .map((c, idx) => ({
        id: String(c.id || c.cid || `c_${idx}`),
        author: String(c.user?.uniqueId || c.user?.nickname || c.author || 'user'),
        text: String(c.text || c.comment || '').trim(),
        likes: Number(c.diggCount ?? c.likes ?? c.like_count ?? 0) || 0,
        createdAt: c.createTime
          ? new Date(Number(c.createTime) * 1000).toISOString()
          : undefined,
      }))
      .filter((c) => c.text.length > 0);
  }

  public async searchTikTokTrends(
    query: string,
    limit = 5
  ): Promise<NormalizedTikTokVideo[]> {
    const safeLimit = Math.max(1, Math.min(10, limit));
    const res = await this.run<any>({
      endpoint: '/free/tiktok/search',
      provider: 'sft',
      params: { query, limit: safeLimit },
      runContext: 'NICHE_INTEL_EXPLICIT',
      dedupKey: `search:${query.toLowerCase().trim()}`,
    });

    const items: any[] = Array.isArray(res.data?.videos)
      ? res.data.videos
      : Array.isArray(res.data?.items)
      ? res.data.items
      : Array.isArray(res.data)
      ? res.data
      : [];

    return items.slice(0, limit).map((item) => this.normalizeVideoItem(item, 'trend'));
  }

  private normalizeVideoItem(item: any, fallbackHandle: string): NormalizedTikTokVideo {
    const id = String(item?.id || item?.video_id || item?.aweme_id || item?.video?.id || '').trim();
    const author = String(
      item?.author?.uniqueId || item?.author?.username || item?.username || fallbackHandle
    ).replace(/^@/, '');
    const stats = item?.stats || item?.statistics || item?.statsV2 || {};
    const createTs =
      item?.createTime ??
      item?.create_time ??
      item?.createdAt ??
      item?.created_at ??
      item?.publishedAt ??
      item?.published_at ??
      item?.publishTime ??
      item?.publish_time ??
      item?.timestamp ??
      item?.date ??
      item?.video?.createTime ??
      null;
    let publishedAt: string | null = null;
    if (typeof createTs === 'number' && createTs > 0) {
      publishedAt = new Date(createTs > 1e12 ? createTs : createTs * 1000).toISOString();
    } else if (typeof createTs === 'string' && createTs.trim()) {
      const asNum = Number(createTs.trim());
      if (!isNaN(asNum) && asNum > 1e9) {
        publishedAt = new Date(asNum > 1e12 ? asNum : asNum * 1000).toISOString();
      } else {
        const d = new Date(createTs.trim());
        if (!isNaN(d.getTime())) publishedAt = d.toISOString();
      }
    }

    // Fallback exacto al segundo para TikTok: los 32 bits superiores del Snowflake ID son el Unix timestamp
    if (!publishedAt && /^\d{15,22}$/.test(id)) {
      try {
        const unixSec = Number(BigInt(id) >> BigInt(32));
        const minValidSec = 1451606400; // 2016-01-01
        const maxValidSec = Math.floor(Date.now() / 1000) + 86400;
        if (unixSec >= minValidSec && unixSec <= maxValidSec) {
          publishedAt = new Date(unixSec * 1000).toISOString();
        }
      } catch {}
    }

    const rawUrl = String(
      item?.url ||
        item?.video_url ||
        item?.share_url ||
        item?.webVideoUrl ||
        item?.permalink ||
        item?.link ||
        ''
    ).trim();

    const cleanAuthor = author.trim();
    const isValidNumericId = /^\d{15,22}$/.test(id);
    const postUrl =
      rawUrl && /^https?:\/\//i.test(rawUrl)
        ? rawUrl
        : isValidNumericId && cleanAuthor
        ? `https://www.tiktok.com/@${cleanAuthor}/video/${id}`
        : '';

    return {
      tiktokVideoId: id,
      postUrl,
      caption: String(item?.desc || item?.description || item?.caption || item?.title || ''),
      coverUrl: String(
        item?.video?.cover || item?.cover || item?.thumbnail || item?.video?.originCover || ''
      ),
      durationSec: Number(item?.video?.duration ?? item?.duration ?? item?.duration_sec ?? 0) || 0,
      publishedAt,
      views: Number(stats.playCount ?? stats.viewCount ?? item?.views ?? item?.play_count ?? 0) || 0,
      likes: Number(stats.diggCount ?? stats.likeCount ?? item?.likes ?? item?.digg_count ?? 0) || 0,
      comments:
        Number(stats.commentCount ?? item?.comments ?? item?.comment_count ?? 0) || 0,
      shares: Number(stats.shareCount ?? item?.shares ?? item?.share_count ?? 0) || 0,
      saves: Number(stats.collectCount ?? stats.saveCount ?? item?.saves ?? 0) || 0,
    };
  }

  private buildDryRunFixture(endpoint: string, params: Record<string, any>): any {
    const handle = String(params?.username || params?.handle || 'demo_creator').replace(/^@/, '');
    const nowSec = Math.floor(this.nowFn().getTime() / 1000);

    if (endpoint === '/free/tiktok/profile') {
      return {
        user: {
          uniqueId: handle,
          nickname: `${handle} (Dry Run)`,
          signature: 'Perfil simulado en modo Dry Run ($0.00 sin llamadas de red)',
        },
        stats: {
          followerCount: 14800,
          heartCount: 215400,
          videoCount: 42,
        },
      };
    }

    if (endpoint === '/free/tiktok/videos') {
      const requestedCount = Math.max(
        1,
        Math.min(MONID_VIDEOS_PER_CALL, Number(params?.limit || params?.count || MONID_VIDEOS_PER_CALL))
      );
      const sampleViews = [
        28500, 11200, 10800, 12100, 3900, 14300, 9800, 11500, 10400, 16200,
        8900, 11100, 10700, 13400, 9200, 10900, 12600, 9500, 11800, 4600,
      ];
      return {
        videos: sampleViews.slice(0, requestedCount).map((views, i) => ({
          id: `7490000000000000${String(i + 1).padStart(3, '0')}`,
          desc:
            i === 0
              ? `Lo que nadie te dice antes de editar clips virales #clips #growth`
              : i === 4
              ? `Parte ${i + 1} hablando de actualizaciones generales #update`
              : `3 ajustes rápidos de edición para retener más #edicion #shorts`,
          createTime: nowSec - (i + 1) * 86400,
          video: { duration: i === 4 ? 48 : 22 },
          stats: {
            playCount: views,
            diggCount: Math.round(views * (i === 0 ? 0.09 : 0.045)),
            commentCount: Math.round(views * (i === 0 ? 0.006 : 0.0015)),
            shareCount: Math.round(views * (i === 0 ? 0.014 : 0.002)),
            collectCount: Math.round(views * (i === 0 ? 0.019 : 0.004)),
          },
        })),
      };
    }

    if (endpoint === '/free/tiktok/transcript') {
      const isWorst = String(params?.video_id || '').endsWith('5');
      return {
        segments: isWorst
          ? [
              { start_ms: 0, end_ms: 4200, text: 'Hola a todos, bienvenidos a un nuevo video donde vamos a comentar varias cosas...' },
              { start_ms: 4200, end_ms: 20000, text: 'Antes de empezar quería recordarles lo que subimos la semana pasada...' },
              { start_ms: 20000, end_ms: 45000, text: 'Y bueno, déjenme en comentarios qué opinan.' },
            ]
          : [
              { start_ms: 0, end_ms: 2600, text: 'Si tus subtítulos pisan esta zona inferior, estás perdiendo la mitad de tus compartidos.' },
              { start_ms: 2600, end_ms: 14500, text: 'Mira la diferencia al subir el bloque central 180 píxeles y cortar silencios mayores a 0.25s.' },
              { start_ms: 14500, end_ms: 22000, text: 'Guárdalo para tu próximo lote y comenta PLANTILLA si quieres la guía.' },
            ],
      };
    }

    if (endpoint === '/free/tiktok/comments') {
      const isWorst = String(params?.video_id || '').endsWith('5');
      return {
        comments: isWorst
          ? [
              { id: 'c1', author: 'viewer1', text: 'El texto de abajo queda tapado por la descripción de TikTok', diggCount: 19 },
              { id: 'c2', author: 'viewer2', text: '¿De qué trata exactamente? Tardó mucho en arrancar', diggCount: 11 },
            ]
          : [
              { id: 'c3', author: 'creator_pro', text: 'PLANTILLA! ¿También aplica para clips de 35 segundos?', diggCount: 64 },
              { id: 'c4', author: 'editor_mx', text: '¿Qué fuente y tamaño usas para que no se corte en pantallas chicas?', diggCount: 38 },
              { id: 'c5', author: 'clipper_latam', text: 'Haz uno comparando ganchos con pregunta vs afirmación directa', diggCount: 27 },
            ],
      };
    }

    if (endpoint === '/free/tiktok/search') {
      return {
        videos: [
          {
            id: '7499990000000000001',
            author: { uniqueId: 'top_niche_ref' },
            desc: `Comparativa visual antes/después en los primeros 2 segundos (${params?.query || 'nicho'})`,
            video: { duration: 24 },
            stats: { playCount: 185000, diggCount: 16200, commentCount: 410, shareCount: 2900 },
          },
        ],
      };
    }

    return { items: [], ok: true };
  }
}
