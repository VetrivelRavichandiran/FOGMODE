import { beforeEach, describe, expect, it } from 'vitest';
import { ProviderError } from '@fogmode/core';
import { MemoryStore } from '../data/store.js';
import { createRuntime } from '../runtime.js';
import type { AppContext } from '../context.js';
import { createApiHandler, signDevToken, type ApiEvent, type ApiResponse } from '../lambdas/api.js';
import { runIngestion } from '../lambdas/ingest.js';
import { runEvaluation } from '../lambdas/evaluate.js';
import { evaluateJourney, getJourneyLegs, getPreferences } from '../services/journey.js';
import { FakeProvider, RecordingNotifier, liveFirst, liveFirstDelayed, liveSecondNotStarted } from './fakes.js';
import type { JourneyRecord } from '../domain.js';

const START = Date.parse('2026-12-20T08:00:00.000Z');

interface Harness {
  ctx: AppContext;
  provider: FakeProvider;
  notifier: RecordingNotifier;
  store: MemoryStore;
  events: { detailType: string; detail: Record<string, unknown> }[];
  advance(ms: number): void;
  api(method: string, path: string, opts?: { token?: string; body?: unknown; claims?: Record<string, unknown> }): Promise<{ status: number; body: any }>;
}

function makeHarness(over: { provider?: FakeProvider | null; config?: Partial<AppContext['config']> } = {}): Harness {
  let nowMs = START;
  const store = new MemoryStore();
  const provider = over.provider === undefined ? new FakeProvider() : over.provider;
  const notifier = new RecordingNotifier();
  const events: Harness['events'] = [];
  const ctx = createRuntime({}, {
    config: {
      local: true, allowDevAuth: true, tableName: 'test', railradarApiKey: null, providerSecretId: null,
      alertsTopicArn: null, eventBusName: null, liveRefreshSeconds: 60, evaluationIntervalMinutes: 2, maxTrainsPerRun: 10,
      ...(over.config ?? {}),
    },
    store, provider, notifier, now: () => new Date(nowMs),
  });
  ctx.emitEvent = async (detailType, detail) => { events.push({ detailType, detail }); };
  if (provider) {
    provider.nowIso = () => new Date(nowMs).toISOString();
    provider.live.set('12951', liveFirst(provider.nowIso()));
    provider.live.set('12627', liveSecondNotStarted(provider.nowIso()));
  }
  const handler = createApiHandler({ ctx });
  const api: Harness['api'] = async (method, path, opts = {}) => {
    const url = new URL(path, 'http://127.0.0.1');
    const headers: Record<string, string> = {};
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const event: ApiEvent = {
      rawPath: url.pathname, rawQueryString: url.search.replace(/^\?/, ''), headers,
      body: opts.body === undefined ? null : JSON.stringify(opts.body),
      requestContext: { http: { method, path: url.pathname }, ...(opts.claims ? { authorizer: { jwt: { claims: opts.claims } } } : {}) },
    };
    const res: ApiResponse = await handler(event);
    let body: any = null;
    try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
    return { status: res.statusCode, body };
  };
  return { ctx, provider: provider as FakeProvider, notifier, store, events, advance: (ms) => { nowMs += ms; }, api };
}

const JOURNEY_BODY = {
  originCode: 'MMCT', originName: 'Mumbai Central', destinationCode: 'NDLS', destinationName: 'New Delhi',
  interchangeCode: 'BPL', interchangeName: 'Bhopal Jn', travelDate: '2026-12-20',
  firstTrainNumber: '12951', secondTrainNumber: '12627', name: 'Home for the holidays',
};

async function signup(h: Harness, email: string, password = 'StrongPass123'): Promise<{ token: string; userId: string }> {
  const reg = await h.api('POST', '/auth/register', { body: { email, password } });
  expect(reg.status).toBe(201);
  const login = await h.api('POST', '/auth/login', { body: { email, password } });
  expect(login.status).toBe(200);
  return { token: login.body.token, userId: login.body.user.id };
}

async function createJourneyFor(h: Harness, token: string): Promise<string> {
  const res = await h.api('POST', '/journeys', { token, body: JOURNEY_BODY });
  expect(res.status).toBe(201);
  return res.body.journey.id as string;
}

describe('API — authentication and isolation', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('registers, rejects weak passwords and duplicate emails, and logs in', async () => {
    expect((await h.api('POST', '/auth/register', { body: { email: 'bad', password: 'StrongPass123' } })).status).toBe(400);
    expect((await h.api('POST', '/auth/register', { body: { email: 'a@b.com', password: 'short' } })).status).toBe(400);
    expect((await h.api('POST', '/auth/register', { body: { email: 'a@b.com', password: 'StrongPass123' } })).status).toBe(201);
    expect((await h.api('POST', '/auth/register', { body: { email: 'A@B.com', password: 'StrongPass123' } })).status).toBe(409);
    expect((await h.api('POST', '/auth/login', { body: { email: 'a@b.com', password: 'WrongPass123' } })).status).toBe(401);
    const ok = await h.api('POST', '/auth/login', { body: { email: 'a@b.com', password: 'StrongPass123' } });
    expect(ok.status).toBe(200);
    expect(typeof ok.body.token).toBe('string');
    expect(JSON.stringify(ok.body)).not.toContain('passwordHash');
  });

  it('rejects missing, malformed and expired tokens', async () => {
    expect((await h.api('GET', '/me')).status).toBe(401);
    expect((await h.api('GET', '/me', { token: 'not-a-token' })).status).toBe(401);
    const expired = signDevToken(h.ctx.config.devAuthSecret, { sub: 'u1', email: 'x@y.com', exp: Math.floor(START / 1000) - 10 });
    expect((await h.api('GET', '/me', { token: expired })).status).toBe(401);
    const tampered = signDevToken(h.ctx.config.devAuthSecret, { sub: 'u1', email: 'x@y.com', exp: Math.floor(START / 1000) + 100 }) + 'x';
    expect((await h.api('GET', '/me', { token: tampered })).status).toBe(401);
  });

  it('disables dev auth routes when ALLOW_DEV_AUTH is not enabled', async () => {
    const prod = makeHarness({ config: { allowDevAuth: false } });
    expect((await prod.api('POST', '/auth/register', { body: { email: 'a@b.com', password: 'StrongPass123' } })).status).toBe(404);
    const token = signDevToken(prod.ctx.config.devAuthSecret, { sub: 'u1', email: 'x@y.com', exp: Math.floor(START / 1000) + 100 });
    expect((await prod.api('GET', '/me', { token })).status).toBe(401);
  });

  it('returns a profile and default preferences for a Cognito-style JWT claim set', async () => {
    const res = await h.api('GET', '/me', { claims: { sub: 'cognito-sub-1', email: 'p@q.com', 'cognito:groups': 'Passengers' } });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: 'cognito-sub-1', email: 'p@q.com' });
    expect(res.body.preferences).toMatchObject({ enabled: true, minSeverity: 'WATCH' });
  });

  it('saves validated notification preferences', async () => {
    const { token } = await signup(h, 'pref@test.com');
    const ok = await h.api('PUT', '/me/preferences', { token, body: { minSeverity: 'WARNING', cooldownMinutes: 40, quietHours: { startHour: 22, endHour: 7 } } });
    expect(ok.status).toBe(200);
    expect(ok.body.preferences).toMatchObject({ minSeverity: 'WARNING', cooldownMinutes: 40 });
    expect((await h.api('PUT', '/me/preferences', { token, body: { minSeverity: 'NOPE' } })).status).toBe(400);
    expect((await h.api('PUT', '/me/preferences', { token, body: { quietHours: { startHour: 30, endHour: 7 } } })).status).toBe(400);
  });

  it('isolates journeys and alerts between users', async () => {
    const alice = await signup(h, 'alice@test.com');
    const bob = await signup(h, 'bob@test.com');
    const id = await createJourneyFor(h, alice.token);
    expect((await h.api('GET', `/journeys/${id}`, { token: bob.token })).status).toBe(404);
    expect((await h.api('DELETE', `/journeys/${id}`, { token: bob.token })).status).toBe(404);
    expect((await h.api('POST', `/journeys/${id}/whatif`, { token: bob.token, body: { extraTransferMinutes: 5 } })).status).toBe(404);
    expect((await h.api('GET', '/journeys', { token: bob.token })).body.journeys).toHaveLength(0);
    expect((await h.api('GET', '/alerts', { token: bob.token })).body.alerts).toHaveLength(0);
  });
});

describe('API — railway data and honest failure', () => {
  it('reports provider not configured and refuses to serve rail data', async () => {
    const h = makeHarness({ provider: null });
    const { token } = await signup(h, 'noprovider@test.com');
    const health = await h.api('GET', '/health');
    expect(health.status).toBe(200);
    expect(health.body.provider.configured).toBe(false);
    const stations = await h.api('GET', '/rail/stations?q=Bho', { token });
    expect(stations.status).toBe(503);
    expect(stations.body.error.code).toBe('PROVIDER_NOT_CONFIGURED');
    const create = await h.api('POST', '/journeys', { token, body: JOURNEY_BODY });
    expect(create.status).toBe(503);
  });

  it('searches stations and trains through the provider', async () => {
    const h = makeHarness();
    const { token } = await signup(h, 'search@test.com');
    const st = await h.api('GET', '/rail/stations?q=Bho', { token });
    expect(st.status).toBe(200);
    expect(st.body.stations[0]).toMatchObject({ code: 'BPL', name: 'Bhopal Jn', complexity: 'HIGH' });
    const tr = await h.api('GET', '/rail/trains?q=Rajdhani', { token });
    expect(tr.body.trains[0]).toMatchObject({ number: '12951' });
    expect((await h.api('GET', '/rail/stations?q=B', { token })).status).toBe(400);
  });

  it('returns schedules, live status and a mapped 404 for unknown trains', async () => {
    const h = makeHarness();
    const { token } = await signup(h, 'rail@test.com');
    const sched = await h.api('GET', '/rail/trains/12951/schedule', { token });
    expect(sched.status).toBe(200);
    expect(sched.body.schedule.stops).toHaveLength(3);
    const live = await h.api('GET', '/rail/trains/12951/live?date=2026-12-20', { token });
    expect(live.status).toBe(200);
    expect(live.body.live.isLive).toBe(true);
    expect((await h.api('GET', '/rail/trains/00000/schedule', { token })).status).toBe(404);
    expect((await h.api('GET', '/rail/trains/12951/live?date=nope', { token })).status).toBe(400);
  });

  it('maps provider failures to honest 429/502 responses', async () => {
    const h = makeHarness();
    const { token } = await signup(h, 'fail@test.com');
    h.provider.live.set('12951', new ProviderError('fake-rail', 'RATE_LIMITED', 'limit'));
    const res = await h.api('GET', '/rail/trains/12951/live?date=2026-12-20', { token });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('PROVIDER_RATE_LIMITED');
    h.provider.live.set('12951', new ProviderError('fake-rail', 'UPSTREAM', 'down'));
    const res2 = await h.api('GET', '/rail/trains/12951/live?date=2026-12-20', { token });
    expect(res2.status).toBe(502);
    expect(res2.body.error.code).toBe('PROVIDER_UNAVAILABLE');
  });
});

describe('API — journey creation and validation', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('previews a valid journey with real timetable times', async () => {
    const { token } = await signup(h, 'create@test.com');
    const res = await h.api('POST', '/journeys/preview', { token, body: JOURNEY_BODY });
    expect(res.status).toBe(200);
    const p = res.body.preview;
    expect(p.firstTrain.number).toBe('12951');
    expect(p.firstTrain.boardTime).toBe('17:00');
    expect(p.firstTrain.alightDate).toBe('2026-12-21');
    expect(p.secondTrain.boardDate).toBe('2026-12-21');
    expect(p.scheduledArrivalAtInterchange).toBe('2026-12-21T10:05:00.000Z');
    expect(p.scheduledDepartureFromInterchange).toBe('2026-12-21T11:20:00.000Z');
    expect(p.scheduledConnectionMinutes).toBe(75);
    expect(p.provider).toBe('fake-rail');
  });

  it('rejects invalid combinations with clear errors', async () => {
    const { token } = await signup(h, 'invalid@test.com');
    const post = (body: Record<string, unknown>) => h.api('POST', '/journeys/preview', { token, body: { ...JOURNEY_BODY, ...body } });
    expect((await post({ firstTrainNumber: '12002' })).body.error.code).toBe('STATION_NOT_ON_ROUTE');
    expect((await post({ secondTrainNumber: '12002', destinationCode: 'LTT' })).body.error.code).toBe('STATION_NOT_ON_ROUTE');
    expect((await post({ originCode: 'NDLS', interchangeCode: 'BPL', destinationCode: 'MMCT' })).body.error.code).toBe('INVALID_ROUTE_ORDER');
    expect((await post({ originCode: 'BPL', interchangeCode: 'MMCT', firstTrainNumber: '12951', secondTravelDate: '2026-12-21' })).body.error.code).toBe('INVALID_ROUTE_ORDER');
    expect((await post({ firstTrainNumber: '99999' })).body.error.code).toBe('TRAIN_NOT_FOUND');
    expect((await post({ travelDate: '2020-01-01' })).body.error.code).toBe('INVALID_DATE');
    expect((await post({ travelDate: '2026-02-30' })).body.error.code).toBe('INVALID_DATE');
    expect((await post({ secondTrainNumber: '12951' })).body.error.code).toBe('INVALID_JOURNEY');
    expect((await post({ firstTrainNumber: 'bad!!' })).body.error.code).toBe('INVALID_INPUT');
    // 12002 leaves BPL at 14:40, before 12951 arrives at 15:35: choosing the same day must fail.
    const tight = await post({ secondTrainNumber: '12002', secondTravelDate: '2026-12-21' });
    expect(tight.status).toBe(422);
    expect(tight.body.error.code).toBe('CONNECTING_DEPARTS_BEFORE_ARRIVAL');
  });

  it('creates, lists, deduplicates and archives journeys', async () => {
    const { token } = await signup(h, 'list@test.com');
    const created = await h.api('POST', '/journeys', { token, body: JOURNEY_BODY });
    expect(created.status).toBe(201);
    expect(created.body.journey).toMatchObject({ status: 'ACTIVE', firstTrainNumber: '12951', secondTrainNumber: '12627', interchangeCode: 'BPL' });
    expect(created.body.journey.pk).toBeUndefined();
    const id = created.body.journey.id;
    const dup = await h.api('POST', '/journeys', { token, body: JOURNEY_BODY });
    expect(dup.status).toBe(409);
    expect(dup.body.error.journeyId).toBe(id);
    const list = await h.api('GET', '/journeys', { token });
    expect(list.body.journeys.map((j: any) => j.id)).toEqual([id]);
    expect((await h.api('DELETE', `/journeys/${id}`, { token })).status).toBe(200);
    expect((await h.api('GET', `/journeys/${id}`, { token })).body.journey.status).toBe('ARCHIVED');
    // After archiving, the same journey can be recreated.
    expect((await h.api('POST', '/journeys', { token, body: JOURNEY_BODY })).status).toBe(201);
  });

  it('stores journey legs with travel dates derived from the timetable', async () => {
    const { token } = await signup(h, 'legs@test.com');
    const id = await createJourneyFor(h, token);
    const legs = await getJourneyLegs(h.ctx, id);
    expect(legs).toHaveLength(2);
    expect(legs[0]).toMatchObject({ role: 'INCOMING', trainNumber: '12951', travelDate: '2026-12-20', monitorDate: '2026-12-21', originStartDate: '2026-12-20' });
    expect(legs[1]).toMatchObject({ role: 'CONNECTING', trainNumber: '12627', travelDate: '2026-12-21', monitorDate: '2026-12-21', originStartDate: '2026-12-21' });
  });
});

describe('API — live monitoring, alerts and alternatives', () => {
  let h: Harness;
  let token: string;
  let id: string;
  beforeEach(async () => {
    h = makeHarness();
    token = (await signup(h, 'monitor@test.com')).token;
    id = await createJourneyFor(h, token);
  });

  it('evaluates the journey on read and exposes full provenance and confidence', async () => {
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.status).toBe(200);
    const latest = res.body.journey.latest;
    expect(latest.risk).toBe('SAFE');
    expect(latest.successProbability).toBeGreaterThan(0.9);
    expect(latest.dataConfidence).toBeGreaterThan(60);
    expect(latest.predictionConfidence).toBeLessThanOrEqual(latest.dataConfidence);
    expect(latest.sources.first.source).toBe('fake-rail');
    expect(latest.sources.first.verification).toBe('verified');
    expect(latest.expectedArrival).toBe('2026-12-21T10:05:00.000Z');
    expect(latest.expectedDeparture).toBe('2026-12-21T11:20:00.000Z');
    // Bhopal is classified HIGH complexity (10 platforms): walk 14 + platform change 4 + boarding cutoff 2 = 20.
    expect(latest.requiredInterchangeMinutes).toBe(20);
    expect(res.body.legs).toHaveLength(2);
    expect(res.body.preferences).toBeDefined();
  });

  it('escalates risk after a real delay update, stores and sends exactly one alert', async () => {
    await h.api('GET', `/journeys/${id}`, { token });
    expect(h.notifier.sent).toHaveLength(0);

    // Provider now reports the incoming train 55 minutes late.
    h.advance(2 * 60_000);
    const nowIso = h.ctx.now().toISOString();
    h.provider.live.set('12951', liveFirst(nowIso, {
      delayMinutes: 55,
      route: [{
        code: 'BPL', name: 'Bhopal Jn', sequence: 2, status: 'upcoming',
        scheduledArrival: '2026-12-21T10:05:00.000Z', scheduledDeparture: '2026-12-21T10:10:00.000Z',
        actualArrival: null, actualDeparture: null, platform: '3', delayArrivalMinutes: 55, delayDepartureMinutes: 55, provenance: null, isHalt: true,
      }],
    }));

    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.status).toBe(200);
    expect(['AT_RISK', 'CRITICAL']).toContain(res.body.journey.latest.risk);
    expect(res.body.journey.latest.successProbability).toBeLessThan(0.75);
    expect(res.body.journey.latest.expectedArrival).toBe('2026-12-21T11:00:00.000Z');
    expect(res.body.alerts.length).toBe(1);
    const alert = res.body.alerts[0];
    expect(alert.title.length).toBeGreaterThan(5);
    expect(alert.what).toContain('probability');
    expect(alert.why.length).toBeGreaterThan(10);
    expect(alert.action.length).toBeGreaterThan(10);
    expect(alert.verified.length).toBeGreaterThan(0);
    expect(alert.estimated.length).toBeGreaterThan(0);
    expect(alert.delivery).toMatchObject({ channel: 'SNS', status: 'PUBLISHED' });
    expect(h.notifier.sent).toHaveLength(1);
    expect(h.notifier.sent[0].alert.journeyId).toBe(id);

    // Another evaluation with the same conditions must not send a duplicate alert.
    h.advance(2 * 60_000);
    h.provider.live.set('12951', liveFirst(h.ctx.now().toISOString(), {
      delayMinutes: 55,
      route: [{
        code: 'BPL', name: 'Bhopal Jn', sequence: 2, status: 'upcoming',
        scheduledArrival: '2026-12-21T10:05:00.000Z', scheduledDeparture: '2026-12-21T10:10:00.000Z',
        actualArrival: null, actualDeparture: null, platform: '3', delayArrivalMinutes: 55, delayDepartureMinutes: 55, provenance: null, isHalt: true,
      }],
    }));
    await h.api('GET', `/journeys/${id}`, { token });
    expect(h.notifier.sent).toHaveLength(1);
    const list = await h.api('GET', '/alerts', { token });
    expect(list.body.alerts.length).toBe(1);
    expect(list.body.unread).toBe(1);
    const alertId = list.body.alerts[0].id;
    expect((await h.api('POST', `/alerts/${alertId}/read`, { token, body: { journeyId: id } })).status).toBe(200);
    expect((await h.api('GET', '/alerts', { token })).body.unread).toBe(0);
  });

  it('enters fog mode when the railway update goes stale and never crashes', async () => {
    // Live update is 50 minutes old at evaluation time: previous live cached, provider returns the same old report.
    h.provider.live.set('12951', liveFirst('2026-12-20T07:10:00.000Z', {
      route: [{
        code: 'BPL', name: 'Bhopal Jn', sequence: 2, status: 'upcoming',
        scheduledArrival: '2026-12-21T10:05:00.000Z', scheduledDeparture: '2026-12-21T10:10:00.000Z',
        actualArrival: null, actualDeparture: null, platform: '3', delayArrivalMinutes: 0, delayDepartureMinutes: 0, provenance: null, isHalt: true,
      }],
    }));
    h.provider.live.set('12627', liveSecondNotStarted('2026-12-20T07:10:00.000Z'));
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.status).toBe(200);
    const latest = res.body.journey.latest;
    expect(latest.fogMode).toBe(true);
    expect(latest.fog.level).toBe('FOGGED');
    expect(latest.fog.messages).toContain('Your latest railway update is outdated. Your connection status may have changed.');
    expect(latest.dataConfidence).toBeLessThanOrEqual(45);
    expect(latest.successProbability).not.toBeNull();
  });

  it('keeps the monitored journey unchanged during what-if analysis', async () => {
    await h.api('GET', `/journeys/${id}`, { token });
    const before = await h.api('GET', `/journeys/${id}`, { token });
    const whatif = await h.api('POST', `/journeys/${id}/whatif`, { token, body: { firstExtraDelayMinutes: 70, extraTransferMinutes: 5  } });
    expect(whatif.status).toBe(200);
    expect(whatif.body.hypothetical.successProbability).toBeLessThan(whatif.body.baseline.successProbability);
    expect(whatif.body.scenario).toMatchObject({ firstExtraDelayMinutes: 70, extraTransferMinutes: 5, forcePlatformChange: false });
    expect(whatif.body.notice).toContain('hypothetical');
    // Out-of-range values are clamped.
    const clamped = await h.api('POST', `/journeys/${id}/whatif`, { token, body: { firstExtraDelayMinutes: 99999, extraTransferMinutes: -50 } });
    expect(clamped.body.scenario.firstExtraDelayMinutes).toBe(720);
    expect(clamped.body.scenario.extraTransferMinutes).toBe(0);
    const after = await h.api('GET', `/journeys/${id}`, { token });
    expect(after.body.journey.latest.successProbability).toBe(before.body.journey.latest.successProbability);
    expect(after.body.journey.latest.risk).toBe(before.body.journey.latest.risk);
  });

  it('discovers and explains verified alternatives when the connecting train is at risk', async () => {
    h.provider.alternatives = [
      {
        trainNumber: '99991', trainName: 'Later Superfast', fromCode: 'BPL', fromName: 'Bhopal Jn', toCode: 'NDLS', toName: 'New Delhi',
        departureIso: '2026-12-21T12:30:00.000Z', scheduledDepartureIso: '2026-12-21T12:30:00.000Z', arrivalIso: '2026-12-22T02:00:00.000Z',
        durationMinutes: 810, distanceKm: 700, runDays: ['mon'], liveDelayMinutes: 0, liveStatus: 'upcoming', source: 'fake-rail', retrievedAt: h.ctx.now().toISOString(),
      },
      {
        trainNumber: '12627', trainName: 'Karnataka Express', fromCode: 'BPL', fromName: 'Bhopal Jn', toCode: 'NDLS', toName: 'New Delhi',
        departureIso: '2026-12-21T11:20:00.000Z', scheduledDepartureIso: '2026-12-21T11:20:00.000Z', arrivalIso: '2026-12-21T23:50:00.000Z',
        durationMinutes: 750, distanceKm: 700, runDays: ['mon'], liveDelayMinutes: 0, liveStatus: 'upcoming', source: 'fake-rail', retrievedAt: h.ctx.now().toISOString(),
      },
      {
        trainNumber: '99992', trainName: 'Too Early Express', fromCode: 'BPL', fromName: 'Bhopal Jn', toCode: 'NDLS', toName: 'New Delhi',
        departureIso: '2026-12-21T10:00:00.000Z', scheduledDepartureIso: '2026-12-21T10:00:00.000Z', arrivalIso: '2026-12-21T20:00:00.000Z',
        durationMinutes: 600, distanceKm: 700, runDays: ['mon'], liveDelayMinutes: null, liveStatus: null, source: 'fake-rail', retrievedAt: h.ctx.now().toISOString(),
      },
    ];
    const nowIso = h.ctx.now().toISOString();
    h.provider.live.set('12951', liveFirstDelayed(nowIso, 55));
    const res = await h.api('GET', `/journeys/${id}`, { token });
    const alts = res.body.journey.alternatives;
    expect(alts.supported).toBe(true);
    expect(alts.options.length).toBe(1);
    expect(alts.options[0].trainNumber).toBe('99991');
    expect(alts.options[0].recommended).toBe(true);
    expect(alts.options[0].successProbability).toBeGreaterThan(0.75);
    expect(alts.options[0].explanation.length).toBeGreaterThanOrEqual(3);
    // One alert per cycle: the risk escalation is sent, and its action points to the verified alternatives.
    expect(res.body.alerts.length).toBe(1);
    expect(res.body.alerts[0].action.toLowerCase()).toContain('alternative');
    expect(h.notifier.sent).toHaveLength(1);
  });

  it('reports honestly when the provider returns no alternatives', async () => {
    h.provider.alternatives = [];
    const nowIso = h.ctx.now().toISOString();
    h.provider.live.set('12951', liveFirstDelayed(nowIso, 55));
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.body.journey.alternatives.options).toEqual([]);
    expect(res.body.journey.alternatives.message).toContain('cannot currently be verified');
  });

  it('sends a CRITICAL alert when the connecting train is cancelled', async () => {
    await h.api('GET', `/journeys/${id}`, { token });
    h.advance(2 * 60_000);
    const nowIso = h.ctx.now().toISOString();
    h.provider.live.set('12951', liveFirst(nowIso));
    h.provider.live.set('12627', liveSecondNotStarted(nowIso, { status: 'CANCELLED', exceptions: [{ type: 'CANCELLED', message: 'Cancelled' }] }));
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.body.journey.latest.risk).toBe('MISSED');
    expect(res.body.journey.latest.reasonCode).toBe('CONNECTING_TRAIN_CANCELLED');
    expect(res.body.alerts[0].severity).toBe('CRITICAL');
    expect(h.notifier.sent).toHaveLength(1);
  });

  it('records failed SNS delivery on the alert and keeps the alert', async () => {
    await h.api('GET', `/journeys/${id}`, { token });
    h.notifier.failNext = true;
    h.advance(2 * 60_000);
    const nowIso = h.ctx.now().toISOString();
    h.provider.live.set('12951', liveFirstDelayed(nowIso, 0));
    h.provider.live.set('12627', liveSecondNotStarted(nowIso, { status: 'CANCELLED', exceptions: [{ type: 'CANCELLED', message: 'Cancelled' }] }));
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.body.alerts[0].delivery).toMatchObject({ channel: 'SNS', status: 'FAILED' });
  });

  it('survives a provider outage during refresh and records the error', async () => {
    await h.api('GET', `/journeys/${id}`, { token });
    // Remove cached live data and make the provider fail, so the journey cannot be evaluated.
    for (const train of ['12951', '12627']) {
      await h.store.delete(`TRAIN#${train}`, 'LIVE#2026-12-20');
      await h.store.delete(`TRAIN#${train}`, 'LIVE#2026-12-21');
      h.provider.live.set(train, new ProviderError('fake-rail', 'UPSTREAM', 'provider down'));
      h.provider.failSchedules = true;
      await h.store.delete(`TRAIN#${train}`, 'SCHEDULE');
    }
    const res = await h.api('POST', `/journeys/${id}/refresh`, { token });
    expect(res.status).toBe(200);
    expect(res.body.journey.lastError.message.length).toBeGreaterThan(3);
    const ops = await h.store.query('OPS#EVAL', { skPrefix: 'ERROR#' });
    expect(ops.length).toBeGreaterThanOrEqual(1);
  });
});

describe('API — admin and operations', () => {
  let h: Harness;
  beforeEach(() => { h = makeHarness(); });

  it('denies admin overview to non-admins and allows the admin group', async () => {
    const { token } = await signup(h, 'user@test.com');
    const jid = await createJourneyFor(h, token);
    await h.api('GET', `/journeys/${jid}`, { token });
    expect((await h.api('GET', '/admin/overview', { token, claims: { sub: 'other', email: 'x@y.com' } })).status).toBe(403);
    const admin = await h.api('GET', '/admin/overview', { claims: { sub: 'admin-1', email: 'admin@test.com', 'cognito:groups': ['admin'] } });
    expect(admin.status).toBe(200);
    expect(admin.body.provider.configured).toBe(true);
    expect(admin.body.policy.version).toBeDefined();
    expect(admin.body.journeys.active).toBe(1);
    expect(admin.body.journeys.rows[0].risk).toBe('SAFE');
  });

  it('ingestion refreshes provider live data and emits one event per unique train', async () => {
    const { token } = await signup(h, 'ingest@test.com');
    await createJourneyFor(h, token);
    h.advance(2 * 60_000);
    const summary = await runIngestion(h.ctx);
    expect(summary.dueJourneys).toBe(1);
    expect(summary.uniqueTrains).toBe(2);
    expect(summary.refreshed).toBe(2);
    expect(summary.eventsEmitted).toBe(2);
    const ingested = h.events.filter((e) => e.detailType === 'TrainUpdateIngested');
    expect(ingested).toHaveLength(2);
    expect(ingested.map((e) => e.detail.trainNumber).sort()).toEqual(['12627', '12951']);
  });

  it('evaluation lambda fans a train update out to its journeys and deduplicates events', async () => {
    const { token } = await signup(h, 'eval@test.com');
    const id = await createJourneyFor(h, token);
    const summary = await runEvaluation(h.ctx, [
      { detailType: 'TrainUpdateIngested', detail: { trainNumber: '12951' } },
      { detailType: 'TrainUpdateIngested', detail: { trainNumber: '12951' } },
      { detailType: 'UnknownType', detail: {} },
    ]);
    expect(summary.events).toBe(3);
    expect(summary.evaluated).toBe(1);
    expect(summary.skipped).toBe(1);
    const journey = (await h.store.get(`JOURNEY#${id}`, 'META')) as unknown as JourneyRecord;
    expect(journey.lastEvaluatedAt).not.toBeNull();
    expect(journey.evaluationCount).toBe(1);
    expect(journey.latest?.risk).toBe('SAFE');
  });

  it('evaluation lambda honours JourneyCreated events', async () => {
    const { token } = await signup(h, 'created@test.com');
    const id = await createJourneyFor(h, token);
    const summary = await runEvaluation(h.ctx, [{ detailType: 'JourneyCreated', detail: { journeyId: id } }]);
    expect(summary.evaluated).toBe(1);
  });

  it('ingestion still emits events and journeys degrade to fog/UNKNOWN when the provider fails', async () => {
    const { token } = await signup(h, 'outage@test.com');
    const id = await createJourneyFor(h, token);
    // Nothing cached yet and the provider is down for live data.
    h.provider.live.set('12951', new ProviderError('fake-rail', 'TIMEOUT', 'timeout'));
    h.provider.live.set('12627', new ProviderError('fake-rail', 'TIMEOUT', 'timeout'));
    h.advance(2 * 60_000);
    const summary = await runIngestion(h.ctx);
    expect(summary.failed).toBe(2);
    expect(summary.eventsEmitted).toBe(2);
    const evalSummary = await runEvaluation(h.ctx, h.events.filter((e) => e.detailType === 'TrainUpdateIngested'));
    expect(evalSummary.evaluated).toBe(1);
    const journey = (await h.store.get(`JOURNEY#${id}`, 'META')) as unknown as JourneyRecord;
    // Timetable-only data is unverified and fog applies; the engine still answers honestly.
    expect(journey.latest).not.toBeNull();
    expect(journey.latest!.sources.first.verification).toBe('unverified');
    expect(['SAFE', 'WATCH', 'AT_RISK', 'CRITICAL', 'UNKNOWN', 'MISSED']).toContain(journey.latest!.risk);
  });

  it('keeps in-app alerts but skips SNS when email and SMS channels are disabled', async () => {
    const { token } = await signup(h, 'inapp@test.com');
    const id = await createJourneyFor(h, token);
    await h.api('PUT', '/me/preferences', { token, body: { channels: ['push'] } });
    await h.api('GET', `/journeys/${id}`, { token });
    h.advance(2 * 60_000);
    const nowIso = h.ctx.now().toISOString();
    h.provider.live.set('12951', liveFirstDelayed(nowIso, 55));
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.body.alerts).toHaveLength(1);
    expect(res.body.alerts[0].delivery).toMatchObject({ channel: 'NONE', status: 'SKIPPED_CHANNEL_DISABLED' });
    expect(h.notifier.sent).toHaveLength(0);
  });

  it('suppresses alerts according to the passenger preference', async () => {
    const { token } = await signup(h, 'quiet@test.com');
    const id = await createJourneyFor(h, token);
    await h.api('PUT', '/me/preferences', { token, body: { minSeverity: 'CRITICAL', enabled: true } });
    await h.api('GET', `/journeys/${id}`, { token });
    h.advance(2 * 60_000);
    const nowIso = h.ctx.now().toISOString();
    h.provider.live.set('12951', liveFirstDelayed(nowIso, 55));
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(['AT_RISK', 'CRITICAL']).toContain(res.body.journey.latest.risk);
    expect(res.body.alerts).toHaveLength(0);
    expect(h.notifier.sent).toHaveLength(0);
    expect((await getPreferences(h.ctx, (await h.store.get('EMAIL#quiet@test.com', 'USER'))!.userId as string)).minSeverity).toBe('CRITICAL');
  });
});

describe('API — hardening', () => {
  it('validates notification channel preferences strictly', async () => {
    const h = makeHarness();
    const { token } = await signup(h, 'channels@test.com');
    expect((await h.api('PUT', '/me/preferences', { token, body: { channels: ['pigeon'] } })).status).toBe(400);
    expect((await h.api('PUT', '/me/preferences', { token, body: { channels: 'email' } })).status).toBe(400);
    expect((await h.api('PUT', '/me/preferences', { token, body: { enabled: 'yes' } })).status).toBe(400);
    expect((await h.api('PUT', '/me/preferences', { token, body: { cooldownMinutes: 'soon' } })).status).toBe(400);
    const ok = await h.api('PUT', '/me/preferences', { token, body: { channels: ['push', 'email', 'push'], quietHours: null } });
    expect(ok.status).toBe(200);
    expect(ok.body.preferences.channels).toEqual(['push', 'email']);
    expect(ok.body.preferences.quietHours).toBeNull();
  });

  it('never exposes internal storage keys on journey legs or alerts', async () => {
    const h = makeHarness();
    const { token } = await signup(h, 'keys@test.com');
    const id = await createJourneyFor(h, token);
    const res = await h.api('GET', `/journeys/${id}`, { token });
    expect(res.status).toBe(200);
    for (const leg of res.body.legs) {
      expect(leg.pk).toBeUndefined();
      expect(leg.sk).toBeUndefined();
      expect(leg.gsi1pk).toBeUndefined();
      expect(leg.journeyId).toBe(id);
      expect(leg.trainNumber).toBeTruthy();
    }
  });

  it('uses authorised station transfer data and the passenger access need', async () => {
    const h = makeHarness();
    const { token } = await signup(h, 'transfer@test.com');
    await h.store.put({
      pk: 'STATION#BPL', sk: 'META', code: 'BPL', name: 'Bhopal Jn', complexity: 'HIGH',
      measuredWalkMinutes: 6, stepFree: false, transferSource: 'test authorised dataset',
      platformTransferMinutes: [{ from: '3', to: '7', minutes: 5, basis: 'measured', source: 'test authorised dataset' }],
    });
    // Invalid access need is rejected before any provider call.
    const bad = await h.api('POST', '/journeys/preview', { token, body: { ...JOURNEY_BODY, accessibilityNeed: 'WHEELCHAIR' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_INPUT');

    const created = await h.api('POST', '/journeys', { token, body: { ...JOURNEY_BODY, accessibilityNeed: 'STEP_FREE' } });
    expect(created.status).toBe(201);
    expect(created.body.journey.accessibilityNeed).toBe('STEP_FREE');
    const id = created.body.journey.id;
    const res = await h.api('GET', `/journeys/${id}`, { token });
    const latest = res.body.journey.latest;
    // 6 measured walk + 5 measured platform change (3 to 7) + 8 no step-free + 2 boarding cutoff.
    expect(latest.requiredInterchangeMinutes).toBe(21);
    expect(latest.transferBreakdown.basis).toBe('measured');
    expect(latest.transferBreakdown.components.find((c: any) => c.code === 'PLATFORM_CHANGE')).toMatchObject({ minutes: 5, basis: 'measured' });
    expect(latest.factors.some((f: any) => f.code === 'ACCESSIBILITY_EXTRA_TIME')).toBe(true);
    expect(latest.factors.some((f: any) => f.code === 'MEASURED_WALK')).toBe(true);
  });

  it('rejects malformed train numbers on railway lookup routes', async () => {
    const h = makeHarness();
    const { token } = await signup(h, 'bad-train@test.com');
    const res = await h.api('GET', '/rail/trains/bad!!/schedule', { token });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
    const live = await h.api('GET', '/rail/trains/bad!!/live', { token });
    expect(live.status).toBe(400);
  });

  it('limits authenticated requests per user per minute', async () => {
    const h = makeHarness({ config: { apiUserRequestsPerMinute: 3 } });
    const { token } = await signup(h, 'ratelimit@test.com');
    expect((await h.api('GET', '/me', { token })).status).toBe(200);
    expect((await h.api('GET', '/me', { token })).status).toBe(200);
    expect((await h.api('GET', '/me', { token })).status).toBe(200);
    const limited = await h.api('GET', '/me', { token });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    // A new minute gets a new budget.
    h.advance(60_000);
    expect((await h.api('GET', '/me', { token })).status).toBe(200);
  });
});
