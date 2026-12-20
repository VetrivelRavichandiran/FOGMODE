import { describe, expect, it } from 'vitest';
import { assessConnection } from '../engine.js';
import { applyWhatIf, WHAT_IF_LIMITS } from '../whatif.js';
import { decideAlert, DEFAULT_PREFERENCES, type AlertDecisionInput } from '../alerts.js';
import { rankAlternatives, type AlternativeCandidate } from '../alternatives.js';
import { baseInput, firstTrain, NOW, secondTrain } from './fixtures.js';

const tightBase = () =>
  baseInput({
    first: firstTrain({ predictedArrival: '2026-12-20T10:45:00.000Z', delayMinutes: 45 }),
    second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z', platform: '5' }),
  });

describe('what-if analysis', () => {
  it('extra delay of the first train lowers the probability', () => {
    const base = tightBase();
    const before = assessConnection(base);
    const scenario = applyWhatIf(base, { firstExtraDelayMinutes: 10 });
    const after = assessConnection(scenario);
    expect(after.successProbability!).toBeLessThan(before.successProbability!);
    expect(after.expectedArrival).not.toBe(before.expectedArrival);
  });

  it('a delayed connecting train raises the probability', () => {
    const base = tightBase();
    const before = assessConnection(base);
    const after = assessConnection(applyWhatIf(base, { secondExtraDelayMinutes: 20 }));
    expect(after.successProbability!).toBeGreaterThan(before.successProbability!);
  });

  it('a longer transfer lowers the probability', () => {
    const base = tightBase();
    const before = assessConnection(base);
    const after = assessConnection(applyWhatIf(base, { extraTransferMinutes: 8 }));
    expect(after.requiredInterchangeMinutes).toBe(before.requiredInterchangeMinutes! + 8);
    expect(after.successProbability!).toBeLessThan(before.successProbability!);
  });

  it('a forced platform change lowers the probability for same-platform trains', () => {
    const base = baseInput({ second: secondTrain({ platform: '3' }) });
    const before = assessConnection(base);
    const after = assessConnection(applyWhatIf(base, { forcePlatformChange: true }));
    expect(after.successProbability!).toBeLessThanOrEqual(before.successProbability!);
    expect(after.requiredInterchangeMinutes!).toBeGreaterThan(before.requiredInterchangeMinutes!);
  });

  it('does not mutate the input and does not change stored source identity', () => {
    const base = tightBase();
    const copy = JSON.stringify(base);
    const out = applyWhatIf(base, { firstExtraDelayMinutes: 15, extraTransferMinutes: 5 });
    expect(JSON.stringify(base)).toBe(copy);
    expect(out.first.source).toBe(base.first.source);
    expect(out.second.source).toBe(base.second.source);
  });

  it('bounds extreme scenario values', () => {
    const out = applyWhatIf(tightBase(), { firstExtraDelayMinutes: 99999, extraTransferMinutes: 99999 });
    expect(out.transferExtraMinutes).toBe(WHAT_IF_LIMITS.maxTransferExtraMinutes);
    const shifted = Date.parse(out.first.predictedArrival!);
    expect(shifted - Date.parse('2026-12-20T10:45:00.000Z')).toBe(WHAT_IF_LIMITS.maxDelayMinutes * 60_000);
  });

  it('negative scenario values are treated as zero', () => {
    const base = tightBase();
    const out = applyWhatIf(base, { firstExtraDelayMinutes: -30, extraTransferMinutes: -20 });
    expect(out.transferExtraMinutes).toBe(0);
    expect(out.first.predictedArrival).toBe(base.first.predictedArrival);
  });
});

describe('alert decision engine', () => {
  const prefs = { ...DEFAULT_PREFERENCES };
  const safe = assessConnection(baseInput());
  const tight = assessConnection(
    baseInput({
      first: firstTrain({ predictedArrival: '2026-12-20T10:48:00.000Z', delayMinutes: 48 }),
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
    }),
  );

  it('does not alert when nothing meaningful changed', () => {
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: safe, preferences: prefs, recentAlerts: [], now: NOW });
    expect(a).toBeNull();
  });

  it('does not alert on the first safe observation', () => {
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: null, current: safe, preferences: prefs, recentAlerts: [], now: NOW });
    expect(a).toBeNull();
  });

  it('alerts when the connection becomes unsafe', () => {
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: prefs, recentAlerts: [], now: NOW });
    expect(a).not.toBeNull();
    expect(['CONNECTION_BECAME_UNSAFE', 'RISK_ESCALATED']).toContain(a!.type);
    expect(a!.severity).toBe('WARNING');
    expect(a!.what.length).toBeGreaterThan(0);
    expect(a!.why.length).toBeGreaterThan(0);
    expect(a!.action.length).toBeGreaterThan(0);
    expect(a!.verified.length).toBeGreaterThan(0);
    expect(a!.estimated.length).toBeGreaterThan(0);
    expect(a!.dedupeKey).toContain('j1');
  });

  it('deduplicates repeated alerts inside the cooldown window', () => {
    const first = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: prefs, recentAlerts: [], now: NOW });
    expect(first).not.toBeNull();
    const again = decideAlert({
      journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: prefs,
      recentAlerts: [{ type: first!.type, dedupeKey: first!.dedupeKey, severity: first!.severity, createdAt: NOW }],
      now: new Date(Date.parse(NOW) + 5 * 60_000).toISOString(),
    });
    expect(again).toBeNull();
  });

  it('allows the same alert again after the cooldown', () => {
    const first = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: prefs, recentAlerts: [], now: NOW });
    const later = decideAlert({
      journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: prefs,
      recentAlerts: [{ type: first!.type, dedupeKey: first!.dedupeKey, severity: first!.severity, createdAt: NOW }],
      now: new Date(Date.parse(NOW) + 60 * 60_000).toISOString(),
    });
    expect(later).not.toBeNull();
  });

  it('escalates severity when risk moves from AT_RISK to MISSED', () => {
    const missed = assessConnection(
      baseInput({ second: secondTrain({ status: 'CANCELLED' }) }),
    );
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: tight, current: missed, preferences: prefs, recentAlerts: [], now: NOW });
    expect(a).not.toBeNull();
    expect(a!.severity).toBe('CRITICAL');
    expect(['CONNECTING_TRAIN_CANCELLED', 'CONNECTION_BECAME_UNSAFE', 'RISK_ESCALATED']).toContain(a!.type);
  });

  it('alerts when a connection recovers', () => {
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: tight, current: safe, preferences: prefs, recentAlerts: [], now: NOW });
    expect(a).not.toBeNull();
    expect(a!.type).toBe('CONNECTION_RECOVERED');
    expect(a!.severity).toBe('WATCH');
  });

  it('respects disabled preferences', () => {
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: { ...prefs, enabled: false }, recentAlerts: [], now: NOW });
    expect(a).toBeNull();
  });

  it('respects the minimum severity preference', () => {
    const staleOnly = assessConnection(
      baseInput({
        first: firstTrain({ sourceTimestamp: '2026-12-20T08:20:00.000Z', retrievedAt: '2026-12-20T08:20:00.000Z', predictedArrival: '2026-12-20T10:45:00.000Z', delayMinutes: 45 }),
        second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z', sourceTimestamp: '2026-12-20T08:20:00.000Z', retrievedAt: '2026-12-20T08:20:00.000Z' }),
      }),
    );
    // Only a WATCH-level stale alert is possible; minimum WARNING suppresses it.
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: staleOnly, current: staleOnly, preferences: { ...prefs, minSeverity: 'WARNING' }, recentAlerts: [], now: NOW });
    expect(a).toBeNull();
  });

  it('triggers a delay alert for a significant delay increase', () => {
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: safe, preferences: prefs, recentAlerts: [], now: NOW, firstDelayIncreaseMinutes: 18 });
    expect(a).not.toBeNull();
    expect(a!.type).toBe('DELAY_INCREASE');
  });

  it('ignores a small delay increase', () => {
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: safe, preferences: prefs, recentAlerts: [], now: NOW, firstDelayIncreaseMinutes: 4 });
    expect(a).toBeNull();
  });

  it('triggers a platform change alert', () => {
    const a = decideAlert({
      journeyId: 'j1', userId: 'u1', previous: safe, current: safe, preferences: prefs, recentAlerts: [], now: NOW,
      platformChange: { trainNumber: '12627', from: '5', to: '2' },
    });
    expect(a).not.toBeNull();
    expect(a!.type).toBe('PLATFORM_CHANGED');
    expect(a!.what).toContain('5');
    expect(a!.what).toContain('2');
  });

  it('does not alert on a stale-warning when preferences exclude WATCH', () => {
    const stale = assessConnection(
      baseInput({
        first: firstTrain({ sourceTimestamp: '2026-12-20T08:20:00.000Z', retrievedAt: '2026-12-20T08:20:00.000Z' }),
        second: secondTrain({ sourceTimestamp: '2026-12-20T08:20:00.000Z', retrievedAt: '2026-12-20T08:20:00.000Z' }),
      }),
    );
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: stale, current: stale, preferences: { ...prefs, minSeverity: 'CRITICAL' }, recentAlerts: [], now: NOW });
    expect(a).toBeNull();
  });

  it('still sends a critical alert during quiet hours', () => {
    const missed = assessConnection(baseInput({ second: secondTrain({ status: 'CANCELLED' }) }));
    const a = decideAlert({
      journeyId: 'j1', userId: 'u1', previous: null, current: missed,
      preferences: { ...prefs, quietHours: { startHour: 22, endHour: 7 } }, recentAlerts: [], now: NOW, localHour: 23,
    });
    expect(a).not.toBeNull();
    expect(a!.severity).toBe('CRITICAL');
  });

  it('suppresses non-critical alerts during quiet hours', () => {
    const a = decideAlert({
      journeyId: 'j1', userId: 'u1', previous: safe, current: tight,
      preferences: { ...prefs, quietHours: { startHour: 22, endHour: 7 } }, recentAlerts: [], now: NOW, localHour: 23,
    });
    expect(a).toBeNull();
  });

  it('does not alert on UNKNOWN state', () => {
    const unknown = assessConnection(baseInput({ first: firstTrain({ scheduledArrival: null, predictedArrival: null }) }));
    const a = decideAlert({ journeyId: 'j1', userId: 'u1', previous: safe, current: unknown, preferences: prefs, recentAlerts: [], now: NOW });
    expect(a).toBeNull();
  });

  it('is pure: same input gives same alert id', () => {
    const input: AlertDecisionInput = { journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: prefs, recentAlerts: [], now: NOW };
    expect(decideAlert(input)).toEqual(decideAlert(input));
  });
});

describe('alternative ranking', () => {
  const base = tightBase();
  const now = NOW;
  const candidate = (over: Partial<AlternativeCandidate>): AlternativeCandidate => ({
    trainNumber: '99999',
    trainName: 'Test Alternative',
    departureIso: '2026-12-20T11:30:00.000Z',
    scheduledDepartureIso: '2026-12-20T11:30:00.000Z',
    arrivalIso: '2026-12-20T16:30:00.000Z',
    durationMinutes: 300,
    liveDelayMinutes: 0,
    source: 'test-provider',
    retrievedAt: now,
    verification: 'verified',
    providerLive: true,
    ...over,
  });

  it('excludes the current connecting train', () => {
    const res = rankAlternatives({ base, currentConnectingTrainNumber: '12627', candidates: [candidate({ trainNumber: '12627' })] });
    expect(res.options).toHaveLength(0);
    expect(res.rejected[0].reason).toBe('CURRENT_SERVICE');
  });

  it('rejects already departed and incomplete candidates', () => {
    const res = rankAlternatives({
      base, currentConnectingTrainNumber: '12627',
      candidates: [
        candidate({ trainNumber: '11111', departureIso: '2026-12-20T08:00:00.000Z', scheduledDepartureIso: '2026-12-20T08:00:00.000Z' }),
        candidate({ trainNumber: '22222', arrivalIso: null }),
        candidate({ trainNumber: '33333', departureIso: 'bad' }),
      ],
    });
    expect(res.options).toHaveLength(0);
    expect(res.rejected.map((r) => r.reason).sort()).toEqual(['ALREADY_DEPARTED', 'INVALID_TIMES', 'MISSING_DEPARTURE', 'MISSING_DESTINATION_ARRIVAL'].filter((x) => x !== 'INVALID_TIMES').sort());
  });

  it('ranks a comfortable later departure above a tight one and marks the best as recommended', () => {
    const res = rankAlternatives({
      base, currentConnectingTrainNumber: '12627',
      candidates: [
        candidate({ trainNumber: '40001', departureIso: '2026-12-20T11:08:00.000Z', scheduledDepartureIso: '2026-12-20T11:08:00.000Z', arrivalIso: '2026-12-20T15:00:00.000Z' }),
        candidate({ trainNumber: '40002', departureIso: '2026-12-20T11:40:00.000Z', scheduledDepartureIso: '2026-12-20T11:40:00.000Z', arrivalIso: '2026-12-20T17:00:00.000Z', durationMinutes: 320 }),
      ],
      originalArrivalIso: '2026-12-20T16:30:00.000Z',
    });
    expect(res.options).toHaveLength(2);
    expect(res.options[0].trainNumber).toBe('40002');
    expect(res.options[0].rank).toBe(1);
    expect(res.options[0].recommended).toBe(true);
    expect(res.options[0].successProbability!).toBeGreaterThan(res.options[1].successProbability!);
    expect(res.options[0].explanation.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects options below the minimum connection probability', () => {
    const res = rankAlternatives({
      base, currentConnectingTrainNumber: '12627',
      candidates: [candidate({ trainNumber: '50001', departureIso: '2026-12-20T10:48:00.000Z', scheduledDepartureIso: '2026-12-20T10:48:00.000Z' })],
      minProbability: 0.5,
    });
    expect(res.options).toHaveLength(0);
    expect(res.rejected[0].reason).toBe('LOW_CONNECTION_PROBABILITY');
  });

  it('prefers verified data over unverified data with the same times', () => {
    const res = rankAlternatives({
      base, currentConnectingTrainNumber: '12627',
      candidates: [
        candidate({ trainNumber: '60001', verification: 'unverified', providerLive: false, liveDelayMinutes: null }),
        candidate({ trainNumber: '60002', verification: 'verified' }),
      ],
    });
    expect(res.options[0].trainNumber).toBe('60002');
    expect(res.options[0].verified).toBe(true);
    expect(res.options[1].verified).toBe(false);
  });

  it('explains that unverified candidates use timetable data only', () => {
    const res = rankAlternatives({
      base, currentConnectingTrainNumber: '12627',
      candidates: [candidate({ trainNumber: '70001', verification: 'unverified', providerLive: false, liveDelayMinutes: null })],
    });
    expect(res.options[0].explanation.join(' ')).toContain('timetable');
  });

  it('deduplicates candidates by train number and limits results', () => {
    const res = rankAlternatives({
      base, currentConnectingTrainNumber: '12627',
      candidates: [candidate({ trainNumber: '80001' }), candidate({ trainNumber: '80001' }), candidate({ trainNumber: '80002' }), candidate({ trainNumber: '80003' })],
      maxResults: 2,
    });
    expect(res.options).toHaveLength(2);
    expect(new Set(res.options.map((o) => o.trainNumber)).size).toBe(2);
  });

  it('never invents options from an empty candidate list', () => {
    const res = rankAlternatives({ base, currentConnectingTrainNumber: '12627', candidates: [] });
    expect(res.options).toEqual([]);
    expect(res.rejected).toEqual([]);
  });
});
