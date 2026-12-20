/**
 * Railway data service: provider resolution, health tracking, caching, and
 * conversion of provider data into engine snapshots.
 *
 * Honesty rules:
 *  - When no provider is configured, every function raises ProviderError('NOT_CONFIGURED').
 *    Nothing is ever synthesised.
 *  - Cached timetable/live data keeps its provider and retrieval timestamps so the
 *    engine can judge freshness.
 */
import { readFile } from 'node:fs/promises';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import {
  ProviderError,
  RailRadarProvider,
  buildTrainSnapshot,
  classifyError,
  complexityForStation,
  originStartDateFor,
  type ProviderLiveStatus,
  type ProviderStation,
  type ProviderTrainSchedule,
  type ProviderTrainSummary,
  type RailwayProvider,
  type StationInfo,
  type TrainSnapshot,
} from '@fogmode/core';
import type { AppContext } from '../context.js';
import type { ProviderHealthRecord } from '../domain.js';
import type { ProviderHealthRecord as Health } from '../domain.js';

export const PROVIDER_NAME = 'railradar';

/** Optional station transfer metadata from an authorised dataset file (never synthesised). */
export interface StationTransferEntry {
  measuredWalkMinutes?: number | null;
  walkingDistanceMetres?: number | null;
  stepFree?: boolean | null;
  platformTransferMinutes?: { from: string; to: string; minutes: number; basis?: 'measured' | 'estimated'; source?: string | null }[] | null;
  source?: string | null;
}

export interface StationTransferDataset {
  source: string;
  stations: Record<string, StationTransferEntry>;
}

/**
 * Loads the station transfer dataset configured with STATION_TRANSFER_FILE.
 * When the file is absent or unreadable the function returns null: transfer
 * estimates then stay clearly labelled as policy estimates.
 */
export async function loadStationTransferDataset(ctx: AppContext): Promise<StationTransferDataset | null> {
  const file = ctx.config.stationTransferFile;
  if (!file) return null;
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as { source?: unknown; stations?: unknown };
    if (!parsed || typeof parsed !== 'object' || !parsed.stations || typeof parsed.stations !== 'object' || Array.isArray(parsed.stations)) {
      ctx.logger.warn('Station transfer dataset has an invalid shape; ignoring it', { file });
      return null;
    }
    return {
      source: typeof parsed.source === 'string' && parsed.source.trim() ? parsed.source.trim() : 'station transfer dataset',
      stations: parsed.stations as Record<string, StationTransferEntry>,
    };
  } catch (err) {
    ctx.logger.warn('Station transfer dataset could not be read; ignoring it', { file, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

async function resolveApiKey(ctx: AppContext): Promise<string | null> {
  if (ctx.secretCache?.railradarKey !== undefined) return ctx.secretCache.railradarKey;
  let key: string | null = ctx.config.railradarApiKey;
  if (!key && ctx.config.providerSecretId) {
    try {
      const client = new SecretsManagerClient({ region: ctx.config.awsRegion });
      const res = await client.send(new GetSecretValueCommand({ SecretId: ctx.config.providerSecretId }));
      const raw = res.SecretString;
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const candidate = parsed.RAILRADAR_API_KEY ?? parsed.railradarApiKey;
        if (typeof candidate === 'string' && candidate.trim()) key = candidate.trim();
      }
    } catch (err) {
      ctx.logger.error('Failed to read provider secret from Secrets Manager', { error: err instanceof Error ? err.message : String(err) });
      key = null;
    }
  }
  if (ctx.secretCache) ctx.secretCache.railradarKey = key;
  return key;
}

/** Returns the configured provider, or null when no credentials exist. */
export async function getProvider(ctx: AppContext): Promise<RailwayProvider | null> {
  if (ctx.provider) return ctx.provider;
  const key = await resolveApiKey(ctx);
  if (!key) return null;
  // Bounded time per provider call so a slow upstream does not consume the API Lambda timeout.
  return new RailRadarProvider({ apiKey: key, baseUrl: ctx.config.railradarBaseUrl, timeoutMs: 8_000, maxAttempts: 2 });
}

export async function providerStatus(ctx: AppContext): Promise<{ configured: boolean; provider: string; health: ProviderHealthRecord | null }> {
  const provider = await getProvider(ctx);
  const health = (await ctx.store.get(`PROVIDER#${PROVIDER_NAME}`, 'HEALTH')) as unknown as ProviderHealthRecord | null;
  if (provider && !health) {
    return {
      configured: true,
      provider: PROVIDER_NAME,
      health: {
        pk: `PROVIDER#${PROVIDER_NAME}`, sk: 'HEALTH', provider: PROVIDER_NAME, configured: true, status: 'DEGRADED',
        lastSuccessAt: null, lastFailureAt: null, lastErrorKind: null, lastErrorMessage: null, lastLatencyMs: null,
        consecutiveFailures: 0, updatedAt: new Date(ctx.now().getTime()).toISOString(),
      },
    };
  }
  if (!provider && health) return { configured: false, provider: PROVIDER_NAME, health: { ...health, configured: false, status: 'NOT_CONFIGURED' } };
  return { configured: provider != null, provider: PROVIDER_NAME, health };
}

async function saveHealth(ctx: AppContext, patch: Partial<ProviderHealthRecord> & { success?: boolean; errorKind?: string; errorMessage?: string; latencyMs?: number }): Promise<void> {
  const pk = `PROVIDER#${PROVIDER_NAME}`;
  const existing = (await ctx.store.get(pk, 'HEALTH')) as unknown as ProviderHealthRecord | null;
  const nowIso = ctx.now().toISOString();
  const base: ProviderHealthRecord = existing ?? {
    pk, sk: 'HEALTH', provider: PROVIDER_NAME, configured: true, status: 'DEGRADED', lastSuccessAt: null, lastFailureAt: null,
    lastErrorKind: null, lastErrorMessage: null, lastLatencyMs: null, consecutiveFailures: 0, updatedAt: nowIso,
  };
  const next: ProviderHealthRecord = { ...base, ...patch, configured: true, updatedAt: nowIso };
  delete (next as Record<string, unknown>).success;
  delete (next as Record<string, unknown>).errorKind;
  delete (next as Record<string, unknown>).errorMessage;
  delete (next as Record<string, unknown>).latencyMs;
  if (patch.success) {
    next.lastSuccessAt = nowIso;
    next.consecutiveFailures = 0;
    next.status = 'OK';
    next.lastErrorKind = patch.errorKind ?? null;
    next.lastErrorMessage = patch.errorMessage ?? null;
  } else if (patch.errorKind) {
    next.lastFailureAt = nowIso;
    next.consecutiveFailures = base.consecutiveFailures + 1;
    next.lastErrorKind = patch.errorKind;
    next.lastErrorMessage = patch.errorMessage ?? null;
    next.status = next.consecutiveFailures >= 3 ? 'DOWN' : 'DEGRADED';
  }
  if (patch.latencyMs != null) next.lastLatencyMs = patch.latencyMs;
  await ctx.store.put(next);
}

/** Runs a provider call and records success/failure for health monitoring. */
export async function withProvider<T>(ctx: AppContext, operation: string, fn: (provider: RailwayProvider) => Promise<T>): Promise<T> {
  const provider = await getProvider(ctx);
  if (!provider) {
    if (!ctx.provider) await saveHealth(ctx, { success: false, errorKind: 'NOT_CONFIGURED', errorMessage: 'No railway provider credentials are configured.' }).catch(() => undefined);
    throw new ProviderError(PROVIDER_NAME, 'NOT_CONFIGURED', 'No live railway data provider is configured. Add provider credentials to enable live data.');
  }
  const started = Date.now();
  try {
    const result = await fn(provider);
    await saveHealth(ctx, { success: true, latencyMs: Date.now() - started }).catch(() => undefined);
    return result;
  } catch (err) {
    const c = classifyError(err);
    ctx.logger.warn('Provider call failed', { operation, kind: c.kind, message: c.message });
    await saveHealth(ctx, { success: false, errorKind: c.kind, errorMessage: c.message, latencyMs: Date.now() - started }).catch(() => undefined);
    throw err;
  }
}

export function providerErrorResponse(err: unknown): { status: number; code: string; message: string } {
  if (err instanceof ProviderError) {
    switch (err.kind) {
      case 'NOT_CONFIGURED': return { status: 503, code: 'PROVIDER_NOT_CONFIGURED', message: 'Live railway data is not available because no provider credentials are configured. FOG MODE will not show invented data.' };
      case 'AUTH':
      case 'FORBIDDEN': return { status: 502, code: `PROVIDER_${err.kind}`, message: 'The railway data provider refused our credentials. Live data is unavailable until the key is corrected.' };
      case 'RATE_LIMITED': return { status: 429, code: 'PROVIDER_RATE_LIMITED', message: 'The railway data provider rate limit was reached. Try again later.' };
      case 'NOT_FOUND': return { status: 404, code: 'NOT_FOUND', message: err.message };
      case 'TIMEOUT':
      case 'NETWORK':
      case 'UPSTREAM': return { status: 502, code: 'PROVIDER_UNAVAILABLE', message: 'The railway data provider is not responding. Live data is temporarily unavailable.' };
      default: return { status: 502, code: 'PROVIDER_ERROR', message: err.message };
    }
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Unexpected error.' };
}

// ---------------------------------------------------------------------------
// Reference data and caching
// ---------------------------------------------------------------------------

export interface StationView extends StationInfo {
  platforms?: number | null;
}

export async function searchStations(ctx: AppContext, query: string, limit = 15): Promise<StationView[]> {
  const results = await withProvider(ctx, 'search_stations', (p) => p.searchStations(query.slice(0, 100), limit));
  return Promise.all(results.map((s) => stationView(ctx, s)));
}

async function stationView(ctx: AppContext, s: ProviderStation): Promise<StationView> {
  const complexity = complexityForStation(s);
  const view: StationView = {
    code: s.code, name: s.name, state: s.state ?? null, latitude: s.latitude ?? null, longitude: s.longitude ?? null,
    complexity, minTransferMinutes: null, source: s.source, platforms: s.platforms ?? null,
  };
  // Cache station metadata for offline use (no TTL: station list is stable).
  ctx.store.put({ pk: `STATION#${s.code}`, sk: 'META', ...view, updatedAt: ctx.now().toISOString() }).catch(() => undefined);
  return view;
}

export async function searchTrains(ctx: AppContext, query: string, limit = 15): Promise<ProviderTrainSummary[]> {
  return withProvider(ctx, 'search_trains', (p) => p.searchTrains(query.slice(0, 100), limit));
}

const SCHEDULE_TTL_HOURS = 12;

export async function getSchedule(ctx: AppContext, trainNumber: string, opts: { force?: boolean } = {}): Promise<ProviderTrainSchedule | null> {
  const pk = `TRAIN#${trainNumber}`;
  const cached = await ctx.store.get(pk, 'SCHEDULE');
  const nowMs = ctx.now().getTime();
  // Freshness is measured from refreshedAt (12 h), independent of the 30-day storage TTL.
  const refreshedMs = typeof cached?.refreshedAt === 'string' ? Date.parse(cached.refreshedAt) : NaN;
  if (!opts.force && cached?.schedule && Number.isFinite(refreshedMs) && nowMs - refreshedMs < SCHEDULE_TTL_HOURS * 3600_000) {
    return cached.schedule as ProviderTrainSchedule;
  }
  const schedule = await withProvider(ctx, 'get_train_schedule', (p) => p.getTrainSchedule(trainNumber));
  if (schedule) {
    await ctx.store.put({
      pk, sk: 'SCHEDULE', trainNumber, schedule,
      ttl: Math.floor(nowMs / 1000) + 30 * 24 * 3600,
      refreshedAt: new Date(nowMs).toISOString(),
    });
  }
  return schedule;
}

export async function getLiveStatus(ctx: AppContext, trainNumber: string, originStartDate: string, opts: { force?: boolean } = {}): Promise<ProviderLiveStatus | null> {
  const pk = `TRAIN#${trainNumber}`;
  const sk = `LIVE#${originStartDate}`;
  const cached = await ctx.store.get(pk, sk);
  const nowMs = ctx.now().getTime();
  if (!opts.force && cached && typeof cached.retrievedAt === 'string') {
    const age = (nowMs - Date.parse(cached.retrievedAt)) / 1000;
    if (age >= 0 && age < ctx.config.liveRefreshSeconds) return cached.live as ProviderLiveStatus;
  }
  let live: ProviderLiveStatus | null;
  try {
    live = await withProvider(ctx, 'get_live_train_status', (p) => p.getLiveTrainStatus(trainNumber, originStartDate));
  } catch (err) {
    // Return stale cache when the provider fails: the engine will see the old timestamp and enter fog mode.
    if (cached && cached.live) {
      ctx.logger.warn('Returning cached live status after provider failure', { trainNumber, error: err instanceof Error ? err.message : String(err) });
      return cached.live as ProviderLiveStatus;
    }
    throw err;
  }
  if (live) {
    await ctx.store.put({
      pk, sk, live, trainNumber, originStartDate, retrievedAt: live.retrievedAt, source: live.source,
      ttl: Math.floor(nowMs / 1000) + 3 * 24 * 3600,
    });
  }
  return live;
}

/** Builds an engine snapshot for a train at a station on a date. Live data is optional; the engine handles its absence honestly. */
export async function snapshotAtStation(ctx: AppContext, args: { trainNumber: string; stationCode: string; stationDate: string; originStartDate: string; nowIso: string; allowLiveFetch?: boolean; forceLive?: boolean }): Promise<{ snapshot: TrainSnapshot; schedule: ProviderTrainSchedule | null; live: ProviderLiveStatus | null }> {
  const schedule = await getSchedule(ctx, args.trainNumber);
  let live: ProviderLiveStatus | null = null;
  try {
    live = await getLiveStatus(ctx, args.trainNumber, args.originStartDate, { force: args.forceLive });
  } catch (err) {
    ctx.logger.warn('Live status unavailable for snapshot', { trainNumber: args.trainNumber, error: err instanceof Error ? err.message : String(err) });
    // Keep any cached live data so the engine can apply fog mode.
    const cached = await ctx.store.get(`TRAIN#${args.trainNumber}`, `LIVE#${args.originStartDate}`);
    live = (cached?.live as ProviderLiveStatus | undefined) ?? null;
    if (!schedule && !live) throw err;
  }
  const snapshot = buildTrainSnapshot({ trainNumber: args.trainNumber, stationCode: args.stationCode, stationDate: args.stationDate, schedule, live, now: args.nowIso });
  return { snapshot, schedule, live };
}

export { originStartDateFor };
export type { Health };
