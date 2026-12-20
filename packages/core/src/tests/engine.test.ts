import { describe, expect, it } from 'vitest';
import { assessConnection, DEFAULT_POLICY, resolvePolicy } from '../engine.js';
import { clamp, normalCdf, probNonNegative, seededRng, sampleNormal } from '../math.js';
import { baseInput, firstTrain, NOW, secondTrain } from './fixtures.js';

describe('math helpers', () => {
  it('normalCdf matches known values', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.6448536)).toBeCloseTo(0.95, 5);
    expect(normalCdf(-1.959964)).toBeCloseTo(0.025, 5);
    expect(normalCdf(3)).toBeCloseTo(0.99865, 4);
  });

  it('probNonNegative handles deterministic and uncertain cases', () => {
    expect(probNonNegative(5, 0)).toBe(1);
    expect(probNonNegative(-5, 0)).toBe(0);
    expect(probNonNegative(0, 10)).toBeCloseTo(0.5, 6);
    expect(probNonNegative(100, 5)).toBeGreaterThan(0.999);
  });

  it('analytic probability agrees with Monte Carlo simulation', () => {
    const mu = -6;
    const sigma = 10;
    const analytic = probNonNegative(mu, sigma);
    const rng = seededRng(42);
    let hits = 0;
    const N = 200_000;
    for (let i = 0; i < N; i++) if (sampleNormal(mu, sigma, rng) >= 0) hits++;
    expect(Math.abs(hits / N - analytic)).toBeLessThan(0.005);
  });

  it('clamp works', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
  });
});

describe('assessConnection — baseline scenarios', () => {
  it('gives a SAFE result when there is a one hour buffer', () => {
    const a = assessConnection(baseInput());
    expect(a.risk).toBe('SAFE');
    expect(a.successProbability!).toBeGreaterThan(0.98);
    expect(a.bufferMinutes).toBeGreaterThan(40);
    expect(a.requiredInterchangeMinutes).toBe(14); // 8 walk + 4 platform change + 2 boarding
    expect(a.action.code).toBe('STAY_ON_JOURNEY');
    expect(a.fogMode).toBe(false);
    expect(a.dataConfidence).toBeGreaterThan(60);
  });

  it('gives the same platform fewer required minutes and a higher probability', () => {
    const change = assessConnection(baseInput());
    const same = assessConnection(baseInput({ second: secondTrain({ platform: '3' }) }));
    expect(same.requiredInterchangeMinutes).toBe(10);
    expect(same.successProbability!).toBeGreaterThan(change.successProbability!);
    expect(same.factors.some((f) => f.code === 'SAME_PLATFORM')).toBe(true);
  });

  it('marks a tight connection as AT_RISK or CRITICAL when the first train is delayed', () => {
    // Arrival 10:50 at platform 3, departure 11:00 from platform 5, needs 14 minutes.
    const input = baseInput({
      first: firstTrain({ predictedArrival: '2026-12-20T10:50:00.000Z', delayMinutes: 50 }),
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z', status: 'NOT_STARTED', verification: 'verified', providerLive: true }),
    });
    const a = assessConnection(input);
    expect(['AT_RISK', 'CRITICAL']).toContain(a.risk);
    expect(a.successProbability!).toBeLessThan(0.6);
    expect(a.bufferMinutes).toBeLessThan(0);
    expect(['PREPARE_ALTERNATIVE', 'ACT_NOW']).toContain(a.action.code);
  });

  it('delaying the connecting train improves the probability', () => {
    const base = baseInput({
      first: firstTrain({ predictedArrival: '2026-12-20T10:45:00.000Z', delayMinutes: 45 }),
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z' }),
    });
    const before = assessConnection(base);
    const after = assessConnection({ ...base, second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:30:00.000Z', delayMinutes: 30 }) });
    expect(after.successProbability!).toBeGreaterThan(before.successProbability!);
  });

  it('probability is monotonic in delay', () => {
    let prev = 1.01;
    for (const extra of [0, 5, 10, 15, 20, 30, 40, 60]) {
      const a = assessConnection(
        baseInput({
          first: firstTrain({ predictedArrival: new Date(Date.parse('2026-12-20T10:20:00.000Z') + extra * 60_000).toISOString(), delayMinutes: 20 + extra }),
          second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
        }),
      );
      expect(a.successProbability!).toBeLessThanOrEqual(prev + 1e-9);
      prev = a.successProbability!;
    }
  });

  it('uncertainty grows with reported delay when calibration is absent', () => {
    const low = assessConnection(baseInput({ first: firstTrain({ delayMinutes: 0 }) }));
    const high = assessConnection(baseInput({ first: firstTrain({ predictedArrival: '2026-12-20T10:30:00.000Z', delayMinutes: 30 }) }));
    expect(high.arrivalUncertaintyMinutes!).toBeGreaterThan(low.arrivalUncertaintyMinutes!);
  });

  it('gives a larger probability to a later connecting departure (sorted expectation)', () => {
    const p = (dep: string) =>
      assessConnection(
        baseInput({
          first: firstTrain({ predictedArrival: '2026-12-20T10:40:00.000Z', delayMinutes: 40 }),
          second: secondTrain({ scheduledDeparture: dep, predictedDeparture: dep }),
        }),
      ).successProbability!;
    expect(p('2026-12-20T10:50:00.000Z')).toBeLessThan(p('2026-12-20T11:00:00.000Z'));
    expect(p('2026-12-20T11:00:00.000Z')).toBeLessThan(p('2026-12-20T11:20:00.000Z'));
  });
});

describe('assessConnection — confirmed outcomes', () => {
  it('reports MISSED when the connecting train has departed and the first train has not arrived', () => {
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T11:05:00.000Z',
        first: firstTrain({ sourceTimestamp: '2026-12-20T11:00:00.000Z', actualArrival: null }),
        second: secondTrain({ actualDeparture: '2026-12-20T11:00:00.000Z' }),
      }),
    );
    expect(a.risk).toBe('MISSED');
    expect(a.reasonCode).toBe('CONNECTING_TRAIN_DEPARTED');
    expect(a.successProbability).toBe(0);
    expect(a.action.code).toBe('FIND_NEW_ROUTE');
  });

  it('reports MISSED when the first train arrived too late', () => {
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T11:05:00.000Z',
        first: firstTrain({ actualArrival: '2026-12-20T10:55:00.000Z' }),
        second: secondTrain({ actualDeparture: '2026-12-20T11:00:00.000Z' }),
      }),
    );
    expect(a.risk).toBe('MISSED');
    expect(a.reasonCode).toBe('ARRIVED_TOO_LATE');
  });

  it('treats a connecting train cancellation as MISSED', () => {
    const a = assessConnection(baseInput({ second: secondTrain({ status: 'CANCELLED' }) }));
    expect(a.risk).toBe('MISSED');
    expect(a.reasonCode).toBe('CONNECTING_TRAIN_CANCELLED');
  });

  it('treats first train cancellation as MISSED with the right reason', () => {
    const a = assessConnection(baseInput({ first: firstTrain({ status: 'CANCELLED' }) }));
    expect(a.risk).toBe('MISSED');
    expect(a.reasonCode).toBe('FIRST_TRAIN_CANCELLED');
  });

  it('treats a diverted first train as UNKNOWN', () => {
    const a = assessConnection(baseInput({ first: firstTrain({ status: 'DIVERTED' }) }));
    expect(a.risk).toBe('UNKNOWN');
    expect(a.reasonCode).toBe('FIRST_TRAIN_DIVERTED');
  });

  it('uses actual arrival when available, removes arrival uncertainty and gives a high probability', () => {
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T10:40:00.000Z',
        first: firstTrain({ actualArrival: '2026-12-20T10:30:00.000Z', sourceTimestamp: '2026-12-20T10:35:00.000Z' }),
        second: secondTrain({ predictedDeparture: '2026-12-20T11:00:00.000Z', sourceTimestamp: '2026-12-20T10:35:00.000Z' }),
      }),
    );
    // The connecting train has not started, so departure uncertainty keeps this below a guarantee.
    expect(['SAFE', 'WATCH']).toContain(a.risk);
    expect(a.successProbability!).toBeGreaterThan(0.85);
    expect(a.arrivalUncertaintyMinutes).toBeCloseTo(0.25, 2);
    expect(a.dataConfidence).toBeGreaterThan(80);
  });
});

describe('assessConnection — missing and unknown data', () => {
  it('returns UNKNOWN when arrival data is missing', () => {
    const a = assessConnection(baseInput({ first: firstTrain({ scheduledArrival: null, predictedArrival: null, actualArrival: null }) }));
    expect(a.risk).toBe('UNKNOWN');
    expect(a.reasonCode).toBe('MISSING_ARRIVAL_DATA');
    expect(a.successProbability).toBeNull();
    expect(a.action.code).toBe('CHECK_INFORMATION');
  });

  it('returns UNKNOWN when departure data is missing', () => {
    const a = assessConnection(baseInput({ second: secondTrain({ scheduledDeparture: null, predictedDeparture: null, actualDeparture: null }) }));
    expect(a.risk).toBe('UNKNOWN');
    expect(a.reasonCode).toBe('MISSING_DEPARTURE_DATA');
  });

  it('returns UNKNOWN for data older than the hard stale limit', () => {
    const old = '2026-12-20T06:00:00.000Z'; // 3 hours before NOW
    const a = assessConnection(baseInput({
      first: firstTrain({ sourceTimestamp: old, retrievedAt: old }),
      second: secondTrain({ sourceTimestamp: old, retrievedAt: old }),
    }));
    expect(a.risk).toBe('UNKNOWN');
    expect(a.reasonCode).toBe('DATA_TOO_STALE');
    expect(a.fog.level).toBe('BLIND');
    expect(a.fog.active).toBe(true);
  });
});

describe('assessConnection — fog mode and confidence', () => {
  it('widens uncertainty and lowers confidence for stale data', () => {
    const fresh = assessConnection(baseInput({
      first: firstTrain({ predictedArrival: '2026-12-20T10:35:00.000Z', delayMinutes: 35 }),
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
    }));
    const staleTs = '2026-12-20T08:20:00.000Z'; // 40 min old at NOW
    const stale = assessConnection(baseInput({
      first: firstTrain({ predictedArrival: '2026-12-20T10:35:00.000Z', delayMinutes: 35, sourceTimestamp: staleTs, retrievedAt: staleTs }),
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z', sourceTimestamp: staleTs, retrievedAt: staleTs }),
    }));
    expect(stale.fogMode).toBe(true);
    expect(stale.fog.level).toBe('HAZY');
    expect(stale.arrivalUncertaintyMinutes!).toBeGreaterThan(fresh.arrivalUncertaintyMinutes!);
    expect(stale.totalSigmaMinutes!).toBeGreaterThan(fresh.totalSigmaMinutes!);
    expect(stale.dataConfidence).toBeLessThan(fresh.dataConfidence);
    expect(stale.predictionConfidence).toBeLessThan(fresh.predictionConfidence);
    expect(stale.fog.messages).toContain('Your latest railway update is outdated. Your connection status may have changed.');
  });

  it('caps data confidence when data is fogged and still produces a probability below the hard limit', () => {
    const ts = '2026-12-20T08:05:00.000Z'; // 55 min old
    const a = assessConnection(baseInput({
      first: firstTrain({ sourceTimestamp: ts, retrievedAt: ts }),
      second: secondTrain({ sourceTimestamp: ts, retrievedAt: ts }),
    }));
    expect(a.fog.level).toBe('FOGGED');
    expect(a.dataConfidence).toBeLessThanOrEqual(45);
    expect(a.successProbability).not.toBeNull();
  });

  it('does not apply stale widening to a known actual arrival', () => {
    const ts = '2026-12-20T08:05:00.000Z';
    const a = assessConnection(baseInput({
      now: '2026-12-20T10:30:00.000Z',
      first: firstTrain({ actualArrival: '2026-12-20T10:20:00.000Z', sourceTimestamp: ts, retrievedAt: ts }),
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', sourceTimestamp: '2026-12-20T10:25:00.000Z', retrievedAt: '2026-12-20T10:25:00.000Z' }),
    }));
    expect(a.arrivalUncertaintyMinutes).toBeCloseTo(0.25, 2);
  });

  it('keeps prediction confidence distinct from data confidence', () => {
    const a = assessConnection(baseInput({
      first: firstTrain({ predictedArrival: '2026-12-20T10:35:00.000Z', delayMinutes: 35 }),
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
    }));
    // Same data, wider uncertainty -> lower prediction confidence than data confidence.
    expect(a.predictionConfidence).toBeLessThan(a.dataConfidence);
    expect(a.confidenceBreakdown.source).toBeGreaterThan(0.8);
  });

  it('lowers confidence and records conflicts when providers disagree', () => {
    const clean = assessConnection(baseInput());
    const conflicted = assessConnection(baseInput({ conflicts: ['Provider B reports the first train 25 minutes later than provider A.'] }));
    expect(conflicted.dataConfidence).toBeLessThan(clean.dataConfidence);
    expect(conflicted.dataConfidence).toBeLessThanOrEqual(65);
    expect(conflicted.factors.some((f) => f.code === 'PROVIDER_CONFLICT')).toBe(true);
  });

  it('flags an internally inconsistent delay record', () => {
    const a = assessConnection(baseInput({
      second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:30:00.000Z', delayMinutes: 0 }),
    }));
    expect(a.factors.some((f) => f.code === 'INTERNAL_INCONSISTENCY')).toBe(true);
    expect(a.dataConfidence).toBeLessThanOrEqual(65);
  });

  it('treats an estimated (non-live) provider report as lower quality than a verified one', () => {
    const verified = assessConnection(baseInput());
    const estimated = assessConnection(baseInput({
      first: firstTrain({ verification: 'estimated', providerLive: false }),
      second: secondTrain({ verification: 'estimated', providerLive: false }),
    }));
    expect(estimated.dataConfidence).toBeLessThan(verified.dataConfidence);
    expect(estimated.factors.some((f) => f.code === 'FOG_HAZY' || f.code === 'DEPARTURE_NOT_LIVE')).toBe(true);
  });

  it('unknown platforms add time and reduce confidence', () => {
    const known = assessConnection(baseInput());
    const unknown = assessConnection(baseInput({ second: secondTrain({ platform: null }) }));
    expect(unknown.requiredInterchangeMinutes!).toBeGreaterThan(known.requiredInterchangeMinutes!);
    expect(unknown.dataConfidence).toBeLessThan(known.dataConfidence);
    expect(unknown.factors.some((f) => f.code === 'PLATFORM_UNKNOWN')).toBe(true);
  });

  it('not-started incoming trains carry wider uncertainty', () => {
    const running = assessConnection(baseInput());
    const notStarted = assessConnection(baseInput({ first: firstTrain({ status: 'NOT_STARTED' }) }));
    expect(notStarted.arrivalUncertaintyMinutes!).toBeGreaterThan(running.arrivalUncertaintyMinutes!);
    expect(notStarted.factors.some((f) => f.code === 'NOT_STARTED')).toBe(true);
  });

  it('station complexity changes the walk time', () => {
    const low = assessConnection(baseInput({ interchange: { code: 'X', complexity: 'LOW' } }));
    const high = assessConnection(baseInput({ interchange: { code: 'X', complexity: 'HIGH' } }));
    expect(low.requiredInterchangeMinutes).toBe(11); // 5 + 4 + 2
    expect(high.requiredInterchangeMinutes).toBe(20); // 14 + 4 + 2
    expect(high.successProbability!).toBeLessThan(low.successProbability!);
  });
});

describe('assessConnection — calibration and historical transfer', () => {
  it('uses calibrated arrival uncertainty when enough samples exist', () => {
    const uncal = assessConnection(baseInput({ first: firstTrain({ predictedArrival: '2026-12-20T10:35:00.000Z', delayMinutes: 35 }) }));
    const cal = assessConnection(baseInput({
      first: firstTrain({ predictedArrival: '2026-12-20T10:35:00.000Z', delayMinutes: 35 }),
      calibration: { firstArrivalErrorSdMinutes: 4, secondDepartureErrorSdMinutes: 2, samples: 40 },
    }));
    expect(cal.arrivalUncertaintyMinutes!).toBeLessThan(uncal.arrivalUncertaintyMinutes!);
    expect(cal.confidenceBreakdown.calibration).toBe(1);
    expect(uncal.confidenceBreakdown.calibration).toBeLessThan(1);
  });

  it('ignores calibration below the minimum sample size', () => {
    const a = assessConnection(baseInput({ calibration: { firstArrivalErrorSdMinutes: 1, samples: 3 } }));
    expect(a.confidenceBreakdown.calibration).toBeLessThan(1);
  });

  it('uses historical transfer times when enough observations exist', () => {
    const a = assessConnection(baseInput({ historicalTransfer: { meanMinutes: 22, sdMinutes: 5, samples: 30 } }));
    expect(a.transferMeanMinutes).toBe(22 + 4 + 2); // hist mean + platform change + boarding
    expect(a.factors.some((f) => f.code === 'HISTORICAL_TRANSFER')).toBe(true);
  });

  it('ignores historical transfer below the minimum sample size', () => {
    const a = assessConnection(baseInput({ historicalTransfer: { meanMinutes: 22, sdMinutes: 5, samples: 2 } }));
    expect(a.transferMeanMinutes).toBe(14);
  });
});

describe('policy behaviour', () => {
  it('respects configurable thresholds', () => {
    const input = baseInput();
    const normal = assessConnection(input);
    const strict: typeof DEFAULT_POLICY = resolvePolicy({ thresholds: { safe: 0.99999, watch: 0.9999, atRisk: 0.99, critical: 0.9 } });
    const strictResult = assessConnection({ ...input, policy: strict });
    expect(normal.risk).toBe('SAFE');
    expect(strictResult.risk).not.toBe('SAFE');
    expect(strictResult.policyVersion).toBe(DEFAULT_POLICY.version);
  });

  it('never presents a probability above 1 or below 0', () => {
    for (const delay of [0, 30, 60, 200]) {
      const a = assessConnection(baseInput({ first: firstTrain({ predictedArrival: new Date(Date.parse('2026-12-20T10:00:00.000Z') + delay * 60_000).toISOString(), delayMinutes: delay }) }));
      if (a.successProbability != null) {
        expect(a.successProbability).toBeGreaterThanOrEqual(0);
        expect(a.successProbability).toBeLessThanOrEqual(1);
      }
      expect(a.dataConfidence).toBeGreaterThanOrEqual(0);
      expect(a.dataConfidence).toBeLessThanOrEqual(100);
      expect(a.predictionConfidence).toBeLessThanOrEqual(a.dataConfidence + 1e-9);
    }
  });

  it('is deterministic and does not mutate inputs', () => {
    const input = baseInput();
    const snapshot = JSON.stringify(input);
    const a = assessConnection(input);
    const b = assessConnection(input);
    expect(a).toEqual(b);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('assessConnection does not depend on the wall clock', () => {
    // Use the same explicit now but a far-away real date; output must still use input.now.
    const a = assessConnection(baseInput({ now: NOW }));
    expect(a.computedAt).toBe(NOW);
  });
});
