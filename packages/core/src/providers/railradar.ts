/**
 * RailRadar adapter — https://railradar.in/docs
 *
 * RailRadar is an independent Indian Railways data platform (not affiliated with
 * Indian Railways, CRIS or IRCTC). Live positions come from anonymised GPS shared
 * by RailRadar users and are validated against the mapped route. Timetables,
 * stations and route data come from RailRadar's compiled railway dataset.
 *
 * Endpoints used (all GET, envelope { success, data, meta }):
 *   /v1/lookup/search/stations?q=&limit=
 *   /v1/lookup/search/trains?q=
 *   /v1/trains/{number}?haltsOnly=true
 *   /v1/trains/{number}/live?haltsOnly=true&includeCoordinates=true[&date=YYYY-MM-DD]
 *   /v1/trains/between/{from}/{to}?date=YYYY-MM-DD&live=true
 */
import { requestJson, type RetryConfig } from './http.js';
import {
  ProviderError,
  type AlternativeQuery,
  type ProviderAlternativeTrain,
  type ProviderException,
  type ProviderLiveStatus,
  type ProviderLiveStop,
  type ProviderScheduleStop,
  type ProviderServiceStatus,
  type ProviderStation,
  type ProviderTrainSchedule,
  type ProviderTrainSummary,
  type RailwayProvider,
} from './types.js';

const NAME = 'railradar';
export const RAILRADAR_DEFAULT_BASE_URL = 'https://api.railradar.in';
const IST_OFFSET = '+05:30';

type Raw = Record<string, unknown>;

function obj(v: unknown): Raw {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {};
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}
function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function iso(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function platform(v: unknown): string | null {
  const s = str(v);
  return s ? s.toUpperCase() : null;
}
function runDays(v: unknown): string[] {
  return arr(v).map((d) => str(d)).filter((d): d is string => !!d).map((d) => d.toLowerCase().slice(0, 3));
}

/** Convert HH:MM + day number into an ISO timestamp in IST. */
export function istClockToIso(dateAtStation: string, time: string | null, dayOffset: number): string | null {
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return null;
  const base = new Date(`${dateAtStation}T00:00:00${IST_OFFSET}`);
  if (!Number.isFinite(base.getTime())) return null;
  const [h, m] = time.split(':').map(Number);
  const ms = base.getTime() + (h * 60 + m) * 60_000;
  void dayOffset;
  return new Date(ms).toISOString();
}

function mapLiveStatus(raw: unknown): ProviderServiceStatus {
  const s = (str(raw) ?? '').toLowerCase();
  if (s === 'not-started' || s === 'yet-to-start' || s === 'not_started') return 'NOT_STARTED';
  if (s === 'completed' || s === 'arrived' || s === 'terminated' || s === 'finished') return 'COMPLETED';
  if (s === 'cancelled' || s === 'canceled') return 'CANCELLED';
  if (s === 'running' || s === 'in-transit' || s === 'delayed' || s === 'on-time') return 'RUNNING';
  return 'UNKNOWN';
}

function mapExceptionType(raw: unknown): ProviderException['type'] {
  const s = (str(raw) ?? '').toUpperCase();
  if (s.includes('PARTIAL')) return 'PARTIAL_CANCELLATION';
  if (s.includes('CANCEL')) return 'CANCELLED';
  if (s.includes('DIVERT')) return 'DIVERTED';
  if (s.includes('RESCHED')) return 'RESCHEDULED';
  return 'OTHER';
}

function mapExceptions(list: unknown): ProviderException[] {
  return arr(list).map((e) => {
    const r = obj(e);
    const type = r.type ?? r.primaryType ?? r.status ?? r.code;
    return { type: mapExceptionType(type), message: str(r.message) ?? str(r.description) ?? str(r.title) ?? str(type) ?? 'Service exception' };
  });
}

export interface RailRadarOptions {
  apiKey: string | null;
  baseUrl?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  retry?: RetryConfig;
  /** Override for tests. */
  now?: () => string;
}

export class RailRadarProvider implements RailwayProvider {
  readonly name = NAME;
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retry?: RetryConfig;
  private readonly now: () => string;

  constructor(opts: RailRadarOptions) {
    this.apiKey = opts.apiKey?.trim() || null;
    this.baseUrl = opts.baseUrl?.trim() || RAILRADAR_DEFAULT_BASE_URL;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.retry = opts.retry;
    this.now = opts.now ?? (() => new Date().toISOString());
  }

  isConfigured(): boolean {
    return this.apiKey != null;
  }

  private async get<T>(path: string, query?: Record<string, string | number | boolean | undefined>, allowNotFound = false): Promise<T | null> {
    const res = await requestJson<T>(this.name, this.baseUrl, path, this.apiKey, { query, timeoutMs: this.timeoutMs, maxAttempts: this.maxAttempts, allowNotFound }, this.retry);
    return res ? res.data : null;
  }

  async searchStations(query: string, limit = 15): Promise<ProviderStation[]> {
    const q = query.trim().slice(0, 100);
    if (q.length < 1) return [];
    const data = await this.get<unknown>('/v1/lookup/search/stations', { q, limit: Math.max(1, Math.min(limit, 50)) });
    return arr(data)
      .map((item): ProviderStation | null => {
        const r = obj(item);
        const code = str(r.code);
        const name = str(r.name);
        if (!code || !name) return null;
        return {
          code: code.toUpperCase(),
          name,
          city: str(r.city),
          state: str(r.state),
          latitude: num(r.lat),
          longitude: num(r.lng ?? r.lon),
          platforms: num(r.platforms),
          haltCount: num(r.haltCount),
          source: NAME,
        };
      })
      .filter((s): s is ProviderStation => s != null);
  }

  async searchTrains(query: string, limit = 15): Promise<ProviderTrainSummary[]> {
    const q = query.trim().slice(0, 100);
    if (q.length < 1) return [];
    const data = await this.get<unknown>('/v1/lookup/search/trains', { q, limit: Math.max(1, Math.min(limit, 50)) });
    return arr(data)
      .slice(0, limit)
      .map((item): ProviderTrainSummary | null => {
        const r = obj(item);
        const number = str(r.number);
        const name = str(r.name);
        if (!number || !name) return null;
        return { number, name, type: str(r.type), sourceStation: str(r.source), destinationStation: str(r.dest), runDays: runDays(r.runDays), source: NAME };
      })
      .filter((t): t is ProviderTrainSummary => t != null);
  }

  async getTrainSchedule(trainNumber: string): Promise<ProviderTrainSchedule | null> {
    const tn = encodeURIComponent(trainNumber.trim());
    const data = await this.get<Raw>(`/v1/trains/${tn}`, { haltsOnly: 'true' }, true);
    if (!data) return null;
    const train = obj(data.train);
    const stops: ProviderScheduleStop[] = arr(data.route)
      .map((item, idx): ProviderScheduleStop | null => {
        const r = obj(item);
        const station = obj(r.station);
        const code = str(station.code) ?? str(r.stationCode);
        if (!code) return null;
        return {
          code: code.toUpperCase(),
          name: str(station.name) ?? str(r.stationName) ?? code,
          sequence: num(r.sequence) ?? idx + 1,
          arrivalTime: str(r.arrival),
          arrivalDay: num(r.arrivalDay),
          departureTime: str(r.departure),
          departureDay: num(r.departureDay),
          platform: platform(r.platform),
          distanceKm: num(r.distance),
          isHalt: true,
        };
      })
      .filter((s): s is ProviderScheduleStop => s != null);
    const number = str(train.number) ?? trainNumber;
    const name = str(train.name) ?? number;
    if (!stops.length) return null;
    return { trainNumber: number, trainName: name, source: NAME, retrievedAt: this.now(), runDays: runDays(train.runDays), stops };
  }

  async getLiveTrainStatus(trainNumber: string, originStartDate?: string): Promise<ProviderLiveStatus | null> {
    const tn = encodeURIComponent(trainNumber.trim());
    let data: Raw | null;
    try {
      data = await this.get<Raw>(`/v1/trains/${tn}/live`, { haltsOnly: 'true', date: originStartDate }, true);
    } catch (err) {
      // 422 TRAIN_NOT_RUNNING means the train does not depart its origin on this date: there is no live run to report.
      if (err instanceof ProviderError && err.status === 422) return null;
      throw err;
    }
    if (!data) return null;
    const train = obj(data.train);
    const current = obj(data.currentLocation);
    const next = obj(data.nextHalt);
    const exceptions = mapExceptions(data.exceptions);
    let status = mapLiveStatus(data.status);
    if (exceptions.some((e) => e.type === 'CANCELLED')) status = 'CANCELLED';
    const route: ProviderLiveStop[] = arr(data.route)
      .map((item, idx): ProviderLiveStop | null => {
        const r = obj(item);
        const code = str(r.stationCode);
        if (!code) return null;
        return {
          code: code.toUpperCase(),
          name: str(r.stationName) ?? code,
          sequence: num(r.sequence) ?? idx + 1,
          status: str(r.status) ?? 'unknown',
          scheduledArrival: iso(r.scheduledArrival),
          scheduledDeparture: iso(r.scheduledDeparture),
          actualArrival: iso(r.actualArrival),
          actualDeparture: iso(r.actualDeparture),
          platform: platform(r.platform),
          delayArrivalMinutes: num(r.delayArrival),
          delayDepartureMinutes: num(r.delayDeparture),
          provenance: str(r.provenance),
          isHalt: r.isHalt !== false,
        };
      })
      .filter((s): s is ProviderLiveStop => s != null);

    return {
      trainNumber: str(data.trainNumber) ?? trainNumber,
      trainName: str(data.trainName) ?? str(train.name) ?? trainNumber,
      source: NAME,
      retrievedAt: this.now(),
      lastUpdatedAt: iso(data.lastUpdatedAt),
      startDate: str(data.startDate),
      status,
      isLive: data.isLive === true,
      trackingMode: str(data.trackingMode),
      delayMinutes: num(data.delayMinutes),
      currentStationCode: str(current.stationCode),
      nextStationCode: str(next.stationCode),
      route,
      exceptions,
    };
  }

  async getTrainRunningStatus(trainNumber: string, originStartDate?: string): Promise<ProviderLiveStatus | null> {
    return this.getLiveTrainStatus(trainNumber, originStartDate);
  }

  async getStationInformation(code: string): Promise<ProviderStation | null> {
    const wanted = code.trim().toUpperCase();
    if (!wanted) return null;
    const results = await this.searchStations(wanted, 10);
    return results.find((s) => s.code === wanted) ?? results[0] ?? null;
  }

  async getServiceDisruptions(trainNumber: string, originStartDate?: string): Promise<ProviderException[]> {
    const live = await this.getLiveTrainStatus(trainNumber, originStartDate);
    return live?.exceptions ?? [];
  }

  async getAlternativeServices(query: AlternativeQuery): Promise<ProviderAlternativeTrain[]> {
    const from = encodeURIComponent(query.from.trim().toUpperCase());
    const to = encodeURIComponent(query.to.trim().toUpperCase());
    const data = await this.get<Raw>(`/v1/trains/between/${from}/${to}`, { date: query.date, live: 'true' }, true);
    if (!data) return [];
    const retrievedAt = this.now();
    const out: ProviderAlternativeTrain[] = [];
    for (const item of arr(data.trains)) {
      const r = obj(item);
      const train = obj(r.train);
      const f = obj(r.from);
      const t = obj(r.to);
      const live = obj(r.live);
      const liveStatusRaw = str(live.status) ?? str(live.type);
      const liveDelayRaw = num(live.delayMinutes) ?? num(live.departureDelayMinutes);
      const number = str(train.number);
      const fromCode = str(f.code) ?? query.from.toUpperCase();
      const toCode = str(t.code) ?? query.to.toUpperCase();
      const fromDay = num(f.day) ?? 1;
      const toDay = num(t.day) ?? fromDay;
      const dateAtFrom = str(f.date) ?? query.date;
      const scheduledDepartureIso = istClockToIso(dateAtFrom, str(f.departure), 0);
      const liveExpected = iso(live.expectedDepartureTime);
      const arrivalDate = addDays(dateAtFrom, Math.max(0, toDay - fromDay));
      let arrivalIso = iso(live.expectedArrivalTime) ?? istClockToIso(arrivalDate, str(t.arrival), 0);
      // If the timetable arrival falls before the departure in clock time, it lands the next day.
      if (!iso(live.expectedArrivalTime) && scheduledDepartureIso && arrivalIso && Date.parse(arrivalIso) < Date.parse(scheduledDepartureIso)) {
        arrivalIso = istClockToIso(addDays(arrivalDate, 1), str(t.arrival), 0);
      }
      if (!number) continue;
      out.push({
        trainNumber: number,
        trainName: str(train.name) ?? number,
        fromCode: fromCode.toUpperCase(),
        fromName: str(f.name) ?? fromCode,
        departureIso: liveExpected ?? scheduledDepartureIso,
        scheduledDepartureIso,
        toCode: toCode.toUpperCase(),
        toName: str(t.name) ?? toCode,
        arrivalIso,
        durationMinutes: num(r.duration),
        distanceKm: num(r.distance),
        runDays: runDays(train.runDays),
        liveDelayMinutes: liveDelayRaw,
        liveStatus: liveStatusRaw,
        source: NAME,
        retrievedAt,
      });
    }
    if (!out.length && data && obj(data.from).code == null && obj(data.to).code == null) return out;
    return out;
  }
}

export function addDays(date: string, days: number): string {
  const base = new Date(`${date}T00:00:00${IST_OFFSET}`);
  if (!Number.isFinite(base.getTime())) return date;
  base.setUTCDate(base.getUTCDate() + days);
  // Format in IST
  const shifted = new Date(base.getTime() + 5.5 * 3600_000);
  return shifted.toISOString().slice(0, 10);
}

export { ProviderError };
