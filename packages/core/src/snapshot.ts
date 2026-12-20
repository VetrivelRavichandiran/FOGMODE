/**
 * Builds a normalised TrainSnapshot at one station from a timetable and (when
 * available) a live running status. Pure and deterministic.
 *
 * Rules:
 *  - Timetable times are converted from IST wall-clock times using the stop's day number.
 *  - "verified" means the provider declared the report live (isLive === true).
 *  - A provider that declares isLive === false is labelled "estimated", never "live".
 *  - When no live report exists, predicted times come from scheduled time + reported delay,
 *    and the verification is "unverified".
 */
import type { ProviderLiveStatus, ProviderTrainSchedule } from './providers/types.js';
import { ProviderError } from './providers/types.js';
import type { PositionQuality, ServiceStatus, TrainSnapshot, VerificationStatus } from './types.js';

const IST_OFFSET = '+05:30';
const MINUTE = 60_000;

export interface SnapshotRequest {
  trainNumber: string;
  stationCode: string;
  /** Calendar date (YYYY-MM-DD, IST) on which the train is at this station. */
  stationDate: string;
  schedule: ProviderTrainSchedule | null;
  live: ProviderLiveStatus | null;
  now: string;
  /** Provider that produced the live status. */
  source?: string;
}

function istTimeToMs(date: string, time: string, dayOffsetDays = 0): number | null {
  if (!/^\d{2}:\d{2}$/.test(time)) return null;
  const base = Date.parse(`${date}T00:00:00${IST_OFFSET}`);
  if (!Number.isFinite(base)) return null;
  const [h, m] = time.split(':').map(Number);
  return base + (h * 60 + m) * MINUTE + dayOffsetDays * 1440 * MINUTE;
}

function iso(ms: number | null): string | null {
  return ms == null ? null : new Date(ms).toISOString();
}

function parseIso(v: string | null | undefined): number | null {
  if (!v) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function shift(isoTime: string | null, minutes: number | null): string | null {
  const ms = parseIso(isoTime);
  if (ms == null) return null;
  return new Date(ms + (minutes ?? 0) * MINUTE).toISOString();
}

function normStation(code: string): string {
  return code.trim().toUpperCase();
}

function mapStatus(status: string): ServiceStatus {
  const s = status.toLowerCase();
  if (s === 'cancelled' || s === 'canceled') return 'CANCELLED';
  if (s === 'diverted') return 'DIVERTED';
  if (s === 'departed') return 'DEPARTED';
  if (s === 'arrived' || s === 'at-station' || s === 'reached') return 'ARRIVED';
  if (s === 'upcoming' || s === 'pending' || s === 'not-started' || s === 'yet-to-start') return 'NOT_STARTED';
  if (s === 'running' || s === 'in-transit' || s === 'moving') return 'RUNNING';
  return 'UNKNOWN';
}

function positionQualityOf(live: ProviderLiveStatus | null): PositionQuality {
  if (!live) return 'none';
  if (live.isLive && live.trackingMode === 'real-time') return 'gps';
  if (live.isLive || live.route.some((s) => s.provenance === 'observed')) return 'estimated';
  return 'none';
}

/**
 * @param req.stationCode station at which we need arrival/departure information
 * @param req.stationDate date (IST) the train is at that station
 * @param req.originStartDate date (YYYY-MM-DD, IST) the train left its origin; needed to ask the provider
 */
export function buildTrainSnapshot(req: SnapshotRequest, originStartDate?: string): TrainSnapshot {
  void originStartDate;
  const station = normStation(req.stationCode);
  const schedule = req.schedule;
  const live = req.live;
  const schedStop = schedule?.stops.find((s) => normStation(s.code) === station) ?? null;
  const liveStop = live?.route.find((s) => normStation(s.code) === station) ?? null;
  const rawExceptions = live?.exceptions ?? [];
  const cancelled = live?.status === 'CANCELLED' || rawExceptions.some((e) => e.type === 'CANCELLED');
  const divertedAll = rawExceptions.some((e) => e.type === 'DIVERTED');

  // --- Timetable times (converted from IST wall-clock times on stationDate) ---
  // stationDate is the calendar date (IST) on which the train is at this station,
  // so the wall-clock arrival/departure times apply directly to that date.
  const schedArr = schedStop?.arrivalTime ? iso(istTimeToMs(req.stationDate, schedStop.arrivalTime)) : null;
  const schedDep = schedStop?.departureTime ? iso(istTimeToMs(req.stationDate, schedStop.departureTime)) : null;

  const scheduledArrival = liveStop?.scheduledArrival ?? schedArr;
  const scheduledDeparture = liveStop?.scheduledDeparture ?? schedDep;
  const actualArrival = liveStop?.actualArrival ?? null;
  const actualDeparture = liveStop?.actualDeparture ?? null;

  const delay = live?.delayMinutes ?? null;
  const basePlatform = liveStop?.platform ?? schedStop?.platform ?? null;

  let predictedArrival: string | null = null;
  let predictedDeparture: string | null = null;
  let platform: string | null = basePlatform;
  let status: ServiceStatus = 'UNKNOWN';
  let verification: VerificationStatus = 'unverified';
  let providerLive = false;
  let sourceTimestamp: string | null = null;
  let delayMinutes: number | null = delay;

  if (cancelled) {
    status = 'CANCELLED';
    sourceTimestamp = live?.lastUpdatedAt ?? live?.retrievedAt ?? null;
    verification = live ? 'verified' : 'unverified';
    providerLive = live?.isLive === true;
  } else if (live) {
    providerLive = live.isLive === true;
    sourceTimestamp = live.lastUpdatedAt ?? live.retrievedAt;
    verification = providerLive ? 'verified' : 'estimated';

    const liveStopStatus = liveStop?.status?.toLowerCase() ?? '';
    const passed = liveStopStatus === 'departed' || liveStopStatus === 'arrived' || liveStopStatus === 'at-station';
    const isSchedStop = !!liveStop;

    if (live.status === 'NOT_STARTED') {
      status = 'NOT_STARTED';
    } else if (divertedAll) {
      status = 'DIVERTED';
    } else if (liveStopStatus === 'departed') {
      status = actualDeparture ? 'DEPARTED' : 'RUNNING';
    } else if (liveStopStatus === 'arrived' || liveStopStatus === 'at-station') {
      status = live.status === 'COMPLETED' && !liveStop?.actualDeparture ? 'ARRIVED' : 'ARRIVED';
    } else if (live.status === 'COMPLETED') {
      status = passed ? 'DEPARTED' : 'ARRIVED';
    } else if (live.status === 'RUNNING') {
      status = passed ? 'DEPARTED' : 'RUNNING';
    } else {
      status = 'UNKNOWN';
    }

    if (!isSchedStop && live.status === 'RUNNING') {
      // The live route does not list this station (e.g. it is a pass-through halt not returned).
      // Fall back to timetable + reported delay, and do not claim live precision for this stop.
      verification = 'estimated';
    }

    const stopDelayArr = liveStop?.delayArrivalMinutes ?? delay;
    const stopDelayDep = liveStop?.delayDepartureMinutes ?? delay;

    if (actualArrival) {
      predictedArrival = actualArrival;
    } else if (scheduledArrival) {
      // Only apply delay when the train has not yet passed the stop.
      predictedArrival = shift(scheduledArrival, passed ? 0 : stopDelayArr);
    }
    if (actualDeparture) {
      predictedDeparture = actualDeparture;
    } else if (scheduledDeparture) {
      predictedDeparture = shift(scheduledDeparture, passed && liveStopStatus === 'departed' ? 0 : stopDelayDep);
    }
    if (liveStop && (actualArrival || actualDeparture)) {
      delayMinutes = stopDelayDep ?? stopDelayArr ?? delay;
    }
  } else {
    // Timetable only.
    sourceTimestamp = schedule?.retrievedAt ?? null;
    verification = 'unverified';
    predictedArrival = null;
    predictedDeparture = null;
    if (schedule && schedStop) {
      const nowMs = parseIso(req.now) ?? Date.now();
      const schedMs = parseIso(schedDep) ?? parseIso(schedArr);
      if (schedMs != null && nowMs >= schedMs + 15 * MINUTE) status = 'DEPARTED';
      else status = 'NOT_STARTED';
    }
  }

  if (live && cancelled) {
    // keep CANCELLED
  } else if (live && (divertedAll || liveStop?.status?.toLowerCase() === 'diverted')) {
    status = 'DIVERTED';
  }

  return {
    trainNumber: req.trainNumber,
    trainName: live?.trainName ?? schedule?.trainName ?? null,
    source: live?.source ?? schedule?.source ?? req.source ?? 'unknown',
    sourceTimestamp,
    retrievedAt: live?.retrievedAt ?? req.now,
    scheduledArrival,
    predictedArrival,
    actualArrival,
    scheduledDeparture,
    predictedDeparture,
    actualDeparture,
    delayMinutes,
    platform,
    status,
    verification,
    positionQuality: positionQualityOf(live),
    providerLive,
  };
}

/** Compute the origin start date (YYYY-MM-DD IST) for a train at `stationDate` at a stop with day number `day`. */
export function originStartDateFor(stationDate: string, stopDay: number | null | undefined): string {
  return addIstDays(stationDate, -((stopDay ?? 1) - 1));
}

export function addIstDays(date: string, days: number): string {
  const base = Date.parse(`${date}T00:00:00${IST_OFFSET}`);
  if (!Number.isFinite(base)) return date;
  const shifted = new Date(base + days * 1440 * MINUTE + 5.5 * 3600_000);
  return shifted.toISOString().slice(0, 10);
}

/** Heuristic station complexity from provider metadata (documented in docs/PREDICTION_MODEL.md). */
export function complexityForStation(s: { platforms?: number | null; haltCount?: number | null; name?: string }): 'LOW' | 'MEDIUM' | 'HIGH' {
  const p = s.platforms ?? null;
  const h = s.haltCount ?? null;
  if ((p != null && p >= 8) || (h != null && h >= 100)) return 'HIGH';
  if ((p != null && p >= 4) || (h != null && h >= 24)) return 'MEDIUM';
  if (p != null || h != null) return 'LOW';
  // No metadata: use a conservative MEDIUM so we never under-estimate a major junction.
  return 'MEDIUM';
}

export { ProviderError };
