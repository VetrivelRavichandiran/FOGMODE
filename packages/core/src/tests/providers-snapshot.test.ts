import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTrainSnapshot, complexityForStation, originStartDateFor, addIstDays } from '../snapshot.js';
import { RailRadarProvider, istClockToIso } from '../providers/railradar.js';
import { classifyError, parseRetryAfter } from '../providers/http.js';
import { ProviderError, type ProviderLiveStatus, type ProviderTrainSchedule } from '../providers/types.js';

const NOW = '2026-12-20T09:00:00.000Z';

const schedule: ProviderTrainSchedule = {
  trainNumber: '12951',
  trainName: 'Mumbai Rajdhani',
  source: 'railradar',
  retrievedAt: '2026-12-20T08:00:00.000Z',
  runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
  stops: [
    { code: 'MMCT', name: 'Mumbai Central', sequence: 1, arrivalTime: null, arrivalDay: null, departureTime: '17:00', departureDay: 1, platform: null, distanceKm: 0, isHalt: true },
    { code: 'BPL', name: 'Bhopal Jn', sequence: 12, arrivalTime: '15:35', arrivalDay: 2, departureTime: '15:40', departureDay: 2, platform: '3', distanceKm: 840, isHalt: true },
    { code: 'NDLS', name: 'New Delhi', sequence: 20, arrivalTime: '05:55', arrivalDay: 3, departureTime: null, departureDay: null, platform: '9', distanceKm: 1384, isHalt: true },
  ],
};

function liveStatus(over: Partial<ProviderLiveStatus> = {}): ProviderLiveStatus {
  return {
    trainNumber: '12951',
    trainName: 'Mumbai Rajdhani',
    source: 'railradar',
    retrievedAt: '2026-12-20T08:59:00.000Z',
    lastUpdatedAt: '2026-12-20T08:57:00.000Z',
    startDate: '2026-12-19',
    status: 'RUNNING',
    isLive: true,
    trackingMode: 'real-time',
    delayMinutes: 12,
    currentStationCode: 'RTM',
    nextStationCode: 'BPL',
    route: [
      {
        code: 'BPL', name: 'Bhopal Jn', sequence: 12, status: 'upcoming',
        scheduledArrival: '2026-12-20T10:05:00.000Z', scheduledDeparture: '2026-12-20T10:10:00.000Z',
        actualArrival: null, actualDeparture: null, platform: '4', delayArrivalMinutes: 12, delayDepartureMinutes: 12,
        provenance: null, isHalt: true,
      },
    ],
    exceptions: [],
    ...over,
  };
}

describe('train snapshot builder', () => {
  it('converts IST timetable times into UTC for the station date', () => {
    const s = buildTrainSnapshot({ trainNumber: '12951', stationCode: 'BPL', stationDate: '2026-12-20', schedule, live: null, now: NOW });
    // 15:35 IST on 2026-12-20 is 10:05 UTC
    expect(s.scheduledArrival).toBe('2026-12-20T10:05:00.000Z');
    expect(s.scheduledDeparture).toBe('2026-12-20T10:10:00.000Z');
    expect(s.platform).toBe('3');
    expect(s.verification).toBe('unverified');
    expect(s.predictedArrival).toBeNull();
    expect(s.status).toBe('NOT_STARTED');
  });

  it('uses provider live times, delay and platform and marks them verified', () => {
    const s = buildTrainSnapshot({ trainNumber: '12951', stationCode: 'BPL', stationDate: '2026-12-20', schedule, live: liveStatus(), now: NOW });
    expect(s.scheduledArrival).toBe('2026-12-20T10:05:00.000Z');
    expect(s.predictedArrival).toBe('2026-12-20T10:17:00.000Z');
    expect(s.predictedDeparture).toBe('2026-12-20T10:22:00.000Z');
    expect(s.platform).toBe('4');
    expect(s.verification).toBe('verified');
    expect(s.providerLive).toBe(true);
    expect(s.status).toBe('RUNNING');
    expect(s.sourceTimestamp).toBe('2026-12-20T08:57:00.000Z');
    expect(s.positionQuality).toBe('gps');
  });

  it('does not label an estimated provider report as verified or live', () => {
    const s = buildTrainSnapshot({ trainNumber: '12951', stationCode: 'BPL', stationDate: '2026-12-20', schedule, live: liveStatus({ isLive: false, trackingMode: 'estimated' }), now: NOW });
    expect(s.verification).toBe('estimated');
    expect(s.providerLive).toBe(false);
    expect(s.positionQuality).not.toBe('gps');
  });

  it('uses actual times for a stop that has already been passed', () => {
    const passed = liveStatus({
      route: [{
        code: 'BPL', name: 'Bhopal Jn', sequence: 12, status: 'departed',
        scheduledArrival: '2026-12-20T10:05:00.000Z', scheduledDeparture: '2026-12-20T10:10:00.000Z',
        actualArrival: '2026-12-20T10:19:00.000Z', actualDeparture: '2026-12-20T10:24:00.000Z', platform: '4',
        delayArrivalMinutes: 14, delayDepartureMinutes: 14, provenance: 'observed', isHalt: true,
      }],
    });
    const s = buildTrainSnapshot({ trainNumber: '12951', stationCode: 'BPL', stationDate: '2026-12-20', schedule, live: passed, now: NOW });
    expect(s.actualArrival).toBe('2026-12-20T10:19:00.000Z');
    expect(s.actualDeparture).toBe('2026-12-20T10:24:00.000Z');
    expect(s.verification).toBe('verified');
  });

  it('marks a cancelled run as CANCELLED', () => {
    const s = buildTrainSnapshot({
      trainNumber: '12951', stationCode: 'BPL', stationDate: '2026-12-20', schedule,
      live: liveStatus({ status: 'CANCELLED', exceptions: [{ type: 'CANCELLED', message: 'Cancelled' }] }), now: NOW,
    });
    expect(s.status).toBe('CANCELLED');
  });

  it('falls back to timetable + delay when the live route does not list the station', () => {
    const s = buildTrainSnapshot({ trainNumber: '12951', stationCode: 'BPL', stationDate: '2026-12-20', schedule, live: liveStatus({ route: [] }), now: NOW });
    expect(s.scheduledArrival).toBe('2026-12-20T10:05:00.000Z');
    expect(s.predictedArrival).toBe('2026-12-20T10:17:00.000Z');
    expect(s.verification).toBe('estimated');
    expect(s.platform).toBe('3');
  });

  it('returns UNKNOWN-class information when neither schedule nor live data exists', () => {
    const s = buildTrainSnapshot({ trainNumber: '00000', stationCode: 'BPL', stationDate: '2026-12-20', schedule: null, live: null, now: NOW });
    expect(s.scheduledArrival).toBeNull();
    expect(s.predictedArrival).toBeNull();
    expect(s.status).toBe('UNKNOWN');
    expect(s.verification).toBe('unverified');
    expect(s.sourceTimestamp).toBeNull();
  });

  it('treats an old timetable-only train as DEPARTED', () => {
    const s = buildTrainSnapshot({ trainNumber: '12951', stationCode: 'BPL', stationDate: '2026-12-20', schedule, live: null, now: '2026-12-20T12:00:00.000Z' });
    expect(s.status).toBe('DEPARTED');
  });

  it('handles station codes case-insensitively', () => {
    const s = buildTrainSnapshot({ trainNumber: '12951', stationCode: 'bpl', stationDate: '2026-12-20', schedule, live: liveStatus(), now: NOW });
    expect(s.platform).toBe('4');
  });
});

describe('snapshot helpers', () => {
  it('addIstDays and originStartDateFor work in IST', () => {
    expect(addIstDays('2026-12-20', 1)).toBe('2026-12-21');
    expect(addIstDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addIstDays('2026-12-20', -1)).toBe('2026-12-19');
    expect(originStartDateFor('2026-12-20', 2)).toBe('2026-12-19');
    expect(originStartDateFor('2026-12-20', 1)).toBe('2026-12-20');
  });

  it('classifies station complexity from provider metadata, defaulting to MEDIUM', () => {
    expect(complexityForStation({ platforms: 12, haltCount: 200 })).toBe('HIGH');
    expect(complexityForStation({ platforms: 5, haltCount: 30 })).toBe('MEDIUM');
    expect(complexityForStation({ platforms: 2, haltCount: 5 })).toBe('LOW');
    expect(complexityForStation({})).toBe('MEDIUM');
  });

  it('istClockToIso converts wall-clock times', () => {
    expect(istClockToIso('2026-12-20', '15:35', 1)).toBe('2026-12-20T10:05:00.000Z');
    expect(istClockToIso('2026-12-20', null, 1)).toBeNull();
  });
});

describe('RailRadar adapter (mocked HTTP)', () => {
  afterEach(() => vi.unstubAllGlobals());

  function mockFetch(responses: { status: number; body: unknown; headers?: Record<string, string> }[]) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const r = responses[Math.min(calls.length - 1, responses.length - 1)];
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
    });
    vi.stubGlobal('fetch', fn);
    return calls;
  }

  const provider = (over: { maxAttempts?: number; apiKey?: string | null } = {}) =>
    new RailRadarProvider({ apiKey: over.apiKey === undefined ? 'test-key' : over.apiKey, maxAttempts: over.maxAttempts ?? 3, retry: { sleep: async () => {}, baseDelayMs: 1, maxDelayMs: 2 }, now: () => '2026-12-20T09:00:00.000Z' });

  it('is not configured without an API key and refuses to call', async () => {
    const p = provider({ apiKey: null });
    expect(p.isConfigured()).toBe(false);
    await expect(p.searchStations('BPL')).rejects.toMatchObject({ kind: 'NOT_CONFIGURED' });
  });

  it('sends the bearer token to the documented station search endpoint and normalises results', async () => {
    const calls = mockFetch([{ status: 200, body: { success: true, data: [{ code: 'bpl', name: 'Bhopal Jn', city: 'Bhopal', state: 'Madhya Pradesh', lat: 23.26, lng: 77.41, platforms: 10, haltCount: 250 }] } }]);
    const stations = await provider().searchStations('Bhopal', 5);
    expect(calls[0].url).toContain('https://api.railradar.in/v1/lookup/search/stations?q=Bhopal&limit=5');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
    expect(stations[0]).toMatchObject({ code: 'BPL', name: 'Bhopal Jn', platforms: 10, source: 'railradar' });
  });

  it('maps 401 to an AUTH error without retrying', async () => {
    const calls = mockFetch([{ status: 401, body: { success: false, error: { message: 'bad key' } } }]);
    await expect(provider().searchTrains('Rajdhani')).rejects.toMatchObject({ kind: 'AUTH' });
    expect(calls).toHaveLength(1);
  });

  it('retries 429 and succeeds, honouring Retry-After', async () => {
    const calls = mockFetch([
      { status: 429, body: { success: false }, headers: { 'retry-after': '0' } },
      { status: 200, body: { success: true, data: [{ number: '12951', name: 'Mumbai Rajdhani', type: 'Rajdhani', source: 'MMCT', dest: 'NDLS', runDays: ['mon', 'wed'] }] } },
    ]);
    const trains = await provider().searchTrains('12951');
    expect(calls).toHaveLength(2);
    expect(trains[0]).toMatchObject({ number: '12951', name: 'Mumbai Rajdhani', runDays: ['mon', 'wed'] });
  });

  it('classifies exhausted rate limits and upstream failures', async () => {
    mockFetch([{ status: 429, body: {} }]);
    await expect(provider({ maxAttempts: 2 }).searchStations('X')).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
    mockFetch([{ status: 503, body: {} }]);
    await expect(provider({ maxAttempts: 2 }).searchStations('X')).rejects.toMatchObject({ kind: 'UPSTREAM' });
  });

  it('does not retry a 429 when the monthly quota or per-minute limit is exhausted', async () => {
    const quotaCalls = mockFetch([{ status: 429, body: { success: false }, headers: { 'x-ratelimit-remaining-month': '0', 'x-ratelimit-remaining-min': '29' } }]);
    await expect(provider().searchStations('BPL')).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
    expect(quotaCalls).toHaveLength(1);
    const minuteCalls = mockFetch([{ status: 429, body: { success: false }, headers: { 'x-ratelimit-remaining-month': '100', 'x-ratelimit-remaining-min': '0' } }]);
    await expect(provider().searchStations('BPL')).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
    expect(minuteCalls).toHaveLength(1);
  });

  it('sends the requested limit to train search and treats 422 TRAIN_NOT_RUNNING as no live run', async () => {
    const calls = mockFetch([
      { status: 200, body: { success: true, data: [{ number: '12951', name: 'Mumbai Rajdhani', type: 'Rajdhani', source: 'MMCT', sourceName: 'Mumbai Central', dest: 'NDLS', destName: 'New Delhi', runDays: ['mon'] }] } },
      { status: 422, body: { success: false, error: { code: 'TRAIN_NOT_RUNNING', message: 'Train does not run on this date' } } },
    ]);
    const trains = await provider().searchTrains('Rajdhani', 25);
    expect(calls[0].url).toContain('/v1/lookup/search/trains?q=Rajdhani&limit=25');
    expect(trains[0]).toMatchObject({ number: '12951', sourceStation: 'MMCT', destinationStation: 'NDLS' });
    expect(await provider().getLiveTrainStatus('12951', '2026-12-20')).toBeNull();
  });

  it('returns null for an unknown train (404) on schedule and live', async () => {
    mockFetch([{ status: 404, body: { success: false, error: { code: 'TRAIN_NOT_FOUND' } } }]);
    expect(await provider().getTrainSchedule('00000')).toBeNull();
    mockFetch([{ status: 404, body: { success: false } }]);
    expect(await provider().getLiveTrainStatus('00000')).toBeNull();
  });

  it('rejects a success envelope with no data', async () => {
    mockFetch([{ status: 200, body: { success: true } }]);
    await expect(provider().searchStations('BPL')).rejects.toMatchObject({ kind: 'UPSTREAM' });
  });

  it('parses the documented live status response', async () => {
    const body = {
      success: true,
      data: {
        trainNumber: '12919', trainName: 'Malwa SF Express', startDate: '2026-11-02',
        lastUpdatedAt: '2026-11-02T14:01:51+05:30', status: 'running', isLive: true, trackingMode: 'real-time',
        delayMinutes: 4, currentLocation: { stationCode: 'UJN' }, nextHalt: { stationCode: 'MKC' },
        route: [{ sequence: 14, stationCode: 'BPL', stationName: 'Bhopal Jn', status: 'upcoming', scheduledArrival: '2026-11-02T17:35:00+05:30', scheduledDeparture: '2026-11-02T17:40:00+05:30', platform: '2', delayArrival: 6, delayDeparture: 6, isHalt: true }],
        exceptions: [],
      },
    };
    const calls = mockFetch([{ status: 200, body }]);
    const live = await provider().getLiveTrainStatus('12919', '2026-11-02');
    expect(calls[0].url).toContain('/v1/trains/12919/live');
    expect(calls[0].url).toContain('date=2026-11-02');
    expect(live).not.toBeNull();
    expect(live!.isLive).toBe(true);
    expect(live!.status).toBe('RUNNING');
    expect(live!.lastUpdatedAt).toBe('2026-11-02T08:31:51.000Z');
    expect(live!.route[0]).toMatchObject({ code: 'BPL', platform: '2', delayArrivalMinutes: 6, status: 'upcoming' });
    expect(live!.route[0].scheduledArrival).toBe('2026-11-02T12:05:00.000Z');
  });

  it('detects cancellation and diversion exceptions in live status', async () => {
    mockFetch([{ status: 200, body: { success: true, data: { trainNumber: '12345', status: 'running', isLive: true, route: [], exceptions: [{ type: 'CANCELLED', message: 'Cancelled' }] } } }]);
    const cancelled = await provider().getLiveTrainStatus('12345');
    expect(cancelled!.status).toBe('CANCELLED');
    expect(cancelled!.exceptions[0].type).toBe('CANCELLED');
    mockFetch([{ status: 200, body: { success: true, data: { trainNumber: '12345', status: 'running', isLive: true, route: [], exceptions: [{ type: 'DIVERTED', message: 'Diverted' }] } } }]);
    const diverted = await provider().getTrainRunningStatus('12345');
    expect(diverted!.exceptions[0].type).toBe('DIVERTED');
    expect(diverted!.status).toBe('RUNNING');
  });

  it('maps an unknown status to UNKNOWN and missing lastUpdatedAt to null', async () => {
    mockFetch([{ status: 200, body: { success: true, data: { trainNumber: '12345', status: 'weird', route: [] } } }]);
    const live = await provider().getLiveTrainStatus('12345');
    expect(live!.status).toBe('UNKNOWN');
    expect(live!.lastUpdatedAt).toBeNull();
    expect(live!.isLive).toBe(false);
  });

  it('parses trains-between-stations into alternative candidates with IST times', async () => {
    const body = {
      success: true,
      data: {
        from: { code: 'BPL', name: 'Bhopal Jn' }, to: { code: 'NDLS', name: 'New Delhi' },
        trains: [
          {
            train: { number: '12002', name: 'Bhopal Shatabdi', runDays: ['mon', 'tue'] },
            from: { code: 'BPL', name: 'Bhopal Jn', departure: '14:40', day: 1 },
            to: { code: 'NDLS', name: 'New Delhi', arrival: '22:30', day: 1 },
            distance: 707, duration: 470,
            live: { type: 'upcoming', expectedDepartureTime: '2026-12-20T14:55:00+05:30', expectedArrivalTime: '2026-12-20T22:45:00+05:30', delayMinutes: 15 },
          },
          {
            train: { number: '12627', name: 'Karnataka Express' },
            from: { code: 'BPL', departure: '23:50', day: 1 },
            to: { code: 'NDLS', arrival: '05:20', day: 2 },
            duration: 330, live: {},
          },
        ],
      },
    };
    const calls = mockFetch([{ status: 200, body }]);
    const alts = await provider().getAlternativeServices({ from: 'bpl', to: 'NDLS', date: '2026-12-20' });
    expect(calls[0].url).toContain('/v1/trains/between/BPL/NDLS?date=2026-12-20&live=true');
    expect(alts).toHaveLength(2);
    expect(alts[0]).toMatchObject({ trainNumber: '12002', departureIso: '2026-12-20T09:25:00.000Z', scheduledDepartureIso: '2026-12-20T09:10:00.000Z', liveDelayMinutes: 15, liveStatus: 'upcoming' });
    expect(alts[0].arrivalIso).toBe('2026-12-20T17:15:00.000Z');
    // Overnight train: arrival must roll to the next day (05:20 IST on 21 Dec = 23:50 UTC on 20 Dec).
    expect(alts[1].departureIso).toBe('2026-12-20T18:20:00.000Z');
    expect(alts[1].arrivalIso).toBe('2026-12-20T23:50:00.000Z');
    expect(alts[1].liveStatus).toBeNull();
  });

  it('classifies errors and retry headers', () => {
    expect(classifyError(new ProviderError('railradar', 'TIMEOUT', 'slow'))).toMatchObject({ kind: 'TIMEOUT', retryable: true });
    expect(classifyError(new ProviderError('railradar', 'AUTH', 'no')).retryable).toBe(false);
    expect(classifyError(new Error('x')).kind).toBe('UNKNOWN');
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});
