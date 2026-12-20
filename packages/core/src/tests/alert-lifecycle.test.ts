import { describe, expect, it } from 'vitest';
import { assessConnection } from '../engine.js';
import { decideAlert, DEFAULT_PREFERENCES, type AlertDecisionInput, type RecentAlert } from '../alerts.js';
import { baseInput, firstTrain, NOW, secondTrain } from './fixtures.js';

const prefs = { ...DEFAULT_PREFERENCES };

const safe = assessConnection(baseInput());

const tight = assessConnection(
  baseInput({
    first: firstTrain({ predictedArrival: '2026-12-20T10:48:00.000Z', delayMinutes: 48 }),
    second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
  }),
);

const staleTs = '2026-12-20T08:20:00.000Z'; // 40 minutes before NOW: HAZY
const foggedTs = '2026-12-20T08:05:00.000Z'; // 55 minutes before NOW: FOGGED

function staleAssessment(ts: string, over: { delay?: number } = {}) {
  const delay = over.delay ?? 0;
  return assessConnection(
    baseInput({
      first: firstTrain({
        sourceTimestamp: ts, retrievedAt: ts,
        predictedArrival: new Date(Date.parse('2026-12-20T10:00:00.000Z') + delay * 60_000).toISOString(),
        delayMinutes: delay,
      }),
      second: secondTrain({ sourceTimestamp: ts, retrievedAt: ts }),
    }),
  );
}

function decide(over: Partial<AlertDecisionInput>) {
  return decideAlert({
    journeyId: 'j1', userId: 'u1', previous: safe, current: tight, preferences: prefs,
    recentAlerts: [], now: NOW, ...over,
  });
}

describe('alert lifecycle — recovery and severity', () => {
  it('sends CONNECTION_RECOVERED even when the passenger chose CRITICAL-only alerts', () => {
    const a = decide({ previous: tight, current: safe, preferences: { ...prefs, minSeverity: 'CRITICAL' } });
    expect(a).not.toBeNull();
    expect(a!.type).toBe('CONNECTION_RECOVERED');
    expect(a!.dedupeKey).toContain('RECOVERED');
  });

  it('sends CONNECTION_RECOVERED when the previous state was MISSED and the current state is safe or watch', () => {
    const missed = assessConnection(baseInput({ second: secondTrain({ status: 'CANCELLED' }) }));
    const a = decide({ previous: missed, current: safe, preferences: { ...prefs, minSeverity: 'WARNING' } });
    expect(a).not.toBeNull();
    expect(a!.type).toBe('CONNECTION_RECOVERED');
  });

  it('escalates severity as risk worsens and uses a new dedupe key per band', () => {
    const atRisk = assessConnection(
      baseInput({
        first: firstTrain({ predictedArrival: '2026-12-20T10:52:00.000Z', delayMinutes: 52 }),
        second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
      }),
    );
    const critical = assessConnection(
      baseInput({
        first: firstTrain({ predictedArrival: '2026-12-20T10:58:00.000Z', delayMinutes: 58 }),
        second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
      }),
    );
    const cancelled = assessConnection(baseInput({ second: secondTrain({ status: 'CANCELLED' }) }));
    expect(atRisk.risk).toBe('AT_RISK');
    expect(critical.risk).toBe('CRITICAL');

    const first = decide({ previous: safe, current: atRisk });
    expect(first).not.toBeNull();
    expect(first!.severity).toBe('WARNING');
    expect(first!.type).toBe('CONNECTION_BECAME_UNSAFE');

    const second = decide({ previous: atRisk, current: critical, recentAlerts: [toRecent(first!)] });
    expect(second).not.toBeNull();
    expect(second!.severity).toBe('CRITICAL');
    expect(second!.type).toBe('RISK_ESCALATED');
    expect(second!.dedupeKey).not.toBe(first!.dedupeKey);

    const third = decide({ previous: critical, current: cancelled, recentAlerts: [toRecent(first!), toRecent(second!)] });
    expect(third).not.toBeNull();
    expect(third!.severity).toBe('CRITICAL');
    expect(third!.type).toBe('CONNECTING_TRAIN_CANCELLED');
  });

  it('does not downgrade urgency: a smaller risk change does not replace a higher-severity alert in the same cycle', () => {
    const a = decide({ previous: safe, current: tight, firstDelayIncreaseMinutes: 40 });
    expect(a).not.toBeNull();
    expect(['CONNECTION_BECAME_UNSAFE', 'RISK_ESCALATED']).toContain(a!.type);
  });
});

describe('alert lifecycle — duplicates and cooldown', () => {
  const firstAlert = (() => {
    const a = decide({ previous: safe, current: tight });
    if (!a) throw new Error('expected an alert');
    return a;
  })();

  it('blocks the same dedupe key inside the cooldown and allows it after', () => {
    const recent: RecentAlert[] = [toRecent(firstAlert)];
    expect(decide({ previous: safe, current: tight, recentAlerts: recent, now: new Date(Date.parse(NOW) + 4 * 60_000).toISOString() })).toBeNull();
    expect(decide({ previous: safe, current: tight, recentAlerts: recent, now: new Date(Date.parse(NOW) + 90 * 60_000).toISOString() })).not.toBeNull();
  });

  it('keeps a CRITICAL cooldown shorter than a WARNING cooldown', () => {
    const missed = assessConnection(baseInput({ second: secondTrain({ status: 'CANCELLED' }) }));
    const critical = decide({ previous: null, current: missed });
    expect(critical!.severity).toBe('CRITICAL');
    const recent = [toRecent(critical!)];
    // CRITICAL alerts may repeat after 8 minutes (min(cooldown, 8)); defaults use 25 -> 8.
    expect(decide({ previous: null, current: missed, recentAlerts: recent, now: new Date(Date.parse(NOW) + 9 * 60_000).toISOString() })).not.toBeNull();
    expect(decide({ previous: null, current: missed, recentAlerts: recent, now: new Date(Date.parse(NOW) + 4 * 60_000).toISOString() })).toBeNull();
  });

  it('sends only one alert per evaluation even when several conditions are true', () => {
    const missed = assessConnection(baseInput({ second: secondTrain({ status: 'CANCELLED' }) }));
    const a = decide({
      previous: tight, current: missed,
      firstDelayIncreaseMinutes: 30,
      platformChange: { trainNumber: '12627', from: '5', to: '2' },
      alternativeAvailable: true,
    });
    expect(a).not.toBeNull();
    expect(a!.severity).toBe('CRITICAL');
    expect(a!.type).toBe('CONNECTING_TRAIN_CANCELLED');
  });
});

describe('alert lifecycle — stale data does not create misleading urgency', () => {
  it('suppresses risk-escalation alerts when the assessment is FOGGED', () => {
    const agedTight = staleAssessment(foggedTs, { delay: 48 });
    expect(agedTight.fog.level).toBe('FOGGED');
    expect(['AT_RISK', 'CRITICAL', 'WATCH']).toContain(agedTight.risk);
    const a = decide({ previous: safe, current: agedTight });
    // No risk escalation. A DATA_STALE note is allowed at WATCH level when data was previously known.
    if (a) {
      expect(a.type).toBe('DATA_STALE');
      expect(a.severity).toBe('WATCH');
    }
  });

  it('sends a DATA_STALE notice instead of an urgency alert for FOGGED data', () => {
    const agedTight = staleAssessment(foggedTs, { delay: 48 });
    const a = decide({ previous: safe, current: agedTight });
    expect(a).not.toBeNull();
    expect(a!.type).toBe('DATA_STALE');
    expect(a!.severity).toBe('WATCH');
    expect(a!.title.toLowerCase()).toContain('outdated');
  });

  it('suppresses delay, departure-change and alternative alerts in fog mode', () => {
    const agedSafe = staleAssessment(staleTs);
    expect(agedSafe.fog.level).toBe('HAZY');
    const a = decide({
      previous: agedSafe, current: agedSafe,
      firstDelayIncreaseMinutes: 30,
      connectingDepartureShiftMinutes: -20,
      alternativeAvailable: true,
    });
    expect(a === null || a.type === 'DATA_STALE').toBe(true);
    expect(['RISK_ESCALATED', 'CONNECTION_BECAME_UNSAFE', 'DELAY_INCREASE', 'CONNECTING_DEPARTURE_CHANGED', 'ALTERNATIVE_AVAILABLE']).not.toContain(a?.type);
  });

  it('still sends a confirmed connecting-train cancellation in fog mode', () => {
    const cancelled = assessConnection(
      baseInput({
        first: firstTrain({ sourceTimestamp: staleTs, retrievedAt: staleTs }),
        second: secondTrain({ status: 'CANCELLED', sourceTimestamp: staleTs, retrievedAt: staleTs }),
      }),
    );
    expect(cancelled.fogMode).toBe(true);
    const a = decide({ previous: safe, current: cancelled });
    expect(a).not.toBeNull();
    expect(a!.type).toBe('CONNECTING_TRAIN_CANCELLED');
    expect(a!.severity).toBe('CRITICAL');
  });

  it('does not create urgency when stale data turns an unsafe connection into UNKNOWN', () => {
    const old = '2026-12-20T09:30:00.000Z';
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T11:05:00.000Z',
        first: firstTrain({ sourceTimestamp: old, retrievedAt: old, actualArrival: null }),
        second: secondTrain({ sourceTimestamp: old, retrievedAt: old, predictedDeparture: '2026-12-20T11:00:00.000Z' }),
      }),
    );
    expect(a.risk).toBe('UNKNOWN');
    expect(decide({ previous: tight, current: a })).toBeNull();
  });
});

describe('alert lifecycle — preferences and channels', () => {
  it('never sends alerts when notifications are disabled', () => {
    expect(decide({ preferences: { ...prefs, enabled: false } })).toBeNull();
  });

  it('respects minimum severity for non-critical alerts', () => {
    expect(decide({ preferences: { ...prefs, minSeverity: 'CRITICAL' } })).toBeNull();
  });

  it('suppresses non-critical alerts in quiet hours but never suppresses CRITICAL', () => {
    const quiet = { ...prefs, quietHours: { startHour: 22, endHour: 7 } };
    expect(decide({ previous: safe, current: tight, preferences: quiet, localHour: 23 })).toBeNull();
    const cancelled = assessConnection(baseInput({ second: secondTrain({ status: 'CANCELLED' }) }));
    const a = decide({ previous: safe, current: cancelled, preferences: quiet, localHour: 23 });
    expect(a!.severity).toBe('CRITICAL');
  });

  it('is disabled for UNKNOWN current state', () => {
    const unknown = assessConnection(baseInput({ first: firstTrain({ scheduledArrival: null, predictedArrival: null, actualArrival: null }) }));
    expect(decide({ previous: tight, current: unknown })).toBeNull();
  });
});

function toRecent(a: { type: string; dedupeKey: string; severity: string; createdAt: string }): RecentAlert {
  return {
    type: a.type as RecentAlert['type'],
    dedupeKey: a.dedupeKey,
    severity: a.severity as RecentAlert['severity'],
    createdAt: a.createdAt,
  };
}
