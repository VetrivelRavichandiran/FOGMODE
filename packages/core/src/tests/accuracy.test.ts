import { describe, expect, it } from 'vitest';
import { assessConnection, DEFAULT_POLICY, freshnessScore, resolvePolicy } from '../engine.js';
import { normalCdf, probNonNegative, round } from '../math.js';
import { baseInput, firstTrain, NOW, secondTrain } from './fixtures.js';

const TIGHT = () =>
  baseInput({
    first: firstTrain({ predictedArrival: '2026-12-20T10:42:00.000Z', delayMinutes: 42 }),
    second: secondTrain({ scheduledDeparture: '2026-12-20T11:00:00.000Z', predictedDeparture: '2026-12-20T11:00:00.000Z' }),
  });

describe('normal distribution mathematics', () => {
  it('normalCdf is accurate across the range used by the engine', () => {
    // Reference values from standard normal tables.
    const refs: [number, number][] = [
      [-3.0902, 0.001],
      [-2.3263, 0.01],
      [-1.6449, 0.05],
      [-1.2816, 0.1],
      [-0.6745, 0.25],
      [0, 0.5],
      [0.6745, 0.75],
      [1.2816, 0.9],
      [1.6449, 0.95],
      [2.3263, 0.99],
      [3.0902, 0.999],
    ];
    for (const [z, expected] of refs) {
      expect(Math.abs(normalCdf(z) - expected)).toBeLessThan(2e-4);
    }
  });

  it('normalCdf has symmetry and monotonicity', () => {
    for (let z = 0; z <= 4; z += 0.25) {
      expect(Math.abs(normalCdf(z) + normalCdf(-z) - 1)).toBeLessThan(1e-7);
      expect(normalCdf(z + 0.25)).toBeGreaterThan(normalCdf(z));
    }
  });

  it('probNonNegative matches a direct Monte Carlo for several (mu, sigma) pairs', () => {
    const pairs: [number, number][] = [
      [0, 10],
      [-6, 10],
      [12, 8],
      [-25, 15],
      [30, 5],
    ];
    let seed = 7;
    const rng = () => {
      // Deterministic LCG for this test.
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const sample = (mu: number, sd: number) => {
      const u = Math.max(rng(), 1e-12);
      const v = rng();
      return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    for (const [mu, sigma] of pairs) {
      let hits = 0;
      const N = 60_000;
      for (let i = 0; i < N; i++) if (sample(mu, sigma) >= 0) hits++;
      expect(Math.abs(hits / N - probNonNegative(mu, sigma))).toBeLessThan(0.006);
    }
  });

  it('freshness score decreases monotonically and reaches zero at the blind threshold', () => {
    const p = DEFAULT_POLICY;
    const ages = [0, 5, 15, 25, 45, 60, 90, 120, 200];
    let prev = Infinity;
    for (const age of ages) {
      const s = freshnessScore(age, p);
      expect(s).toBeLessThanOrEqual(prev + 1e-12);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
      prev = s;
    }
    expect(freshnessScore(120, p)).toBe(0);
    expect(freshnessScore(200, p)).toBe(0);
    expect(freshnessScore(null, p)).toBeLessThan(0.5);
  });
});

describe('arrival and departure uncertainty', () => {
  it('arrival sigma grows linearly with reported delay up to the cap', () => {
    const sigmas = [0, 10, 20, 40, 80, 200].map(
      (delay) =>
        assessConnection(
          baseInput({ first: firstTrain({ delayMinutes: delay, predictedArrival: new Date(Date.parse('2026-12-20T10:00:00.000Z') + delay * 60_000).toISOString() }) }),
        ).arrivalUncertaintyMinutes!,
    );
    expect(sigmas[1]).toBeGreaterThan(sigmas[0]);
    expect(sigmas[2]).toBeGreaterThan(sigmas[1]);
    expect(sigmas[3]).toBeGreaterThan(sigmas[2]);
    for (let i = 1; i < sigmas.length; i++) expect(sigmas[i]).toBeGreaterThanOrEqual(sigmas[i - 1]);
    expect(Math.max(...sigmas)).toBeLessThanOrEqual(DEFAULT_POLICY.maxArrivalSigmaMinutes);
  });

  it('arrival sigma grows with lead time and is capped', () => {
    const early = assessConnection(
      baseInput({ now: '2026-12-20T05:00:00.000Z', first: firstTrain({ sourceTimestamp: '2026-12-20T05:00:00.000Z', retrievedAt: '2026-12-20T05:00:00.000Z', status: 'RUNNING' }), second: secondTrain({ sourceTimestamp: '2026-12-20T05:00:00.000Z', retrievedAt: '2026-12-20T05:00:00.000Z' }) }),
    );
    const near = assessConnection(
      baseInput({ now: '2026-12-20T09:50:00.000Z', first: firstTrain({ sourceTimestamp: '2026-12-20T09:50:00.000Z', retrievedAt: '2026-12-20T09:50:00.000Z', status: 'RUNNING' }), second: secondTrain({ sourceTimestamp: '2026-12-20T09:50:00.000Z', retrievedAt: '2026-12-20T09:50:00.000Z' }) }),
    );
    expect(early.arrivalUncertaintyMinutes!).toBeGreaterThan(near.arrivalUncertaintyMinutes!);
    expect(early.arrivalUncertaintyMinutes!).toBeLessThanOrEqual(DEFAULT_POLICY.maxArrivalSigmaMinutes);
  });

  it('not-started incoming trains have wider arrival uncertainty than running trains', () => {
    const running = assessConnection(baseInput({ first: firstTrain({ status: 'RUNNING' }) }));
    const notStarted = assessConnection(baseInput({ first: firstTrain({ status: 'NOT_STARTED' }) }));
    expect(notStarted.arrivalUncertaintyMinutes! - running.arrivalUncertaintyMinutes!).toBeGreaterThan(0);
  });

  it('live connecting trains have smaller departure uncertainty than timetable-only trains', () => {
    const live = assessConnection(baseInput({ second: secondTrain({ verification: 'verified', providerLive: true, status: 'RUNNING' }) }));
    const timetable = assessConnection(baseInput({ second: secondTrain({ verification: 'unverified', providerLive: false, status: 'RUNNING' }) }));
    expect(timetable.departureUncertaintyMinutes!).toBeGreaterThan(live.departureUncertaintyMinutes!);
    expect(timetable.factors.some((f) => f.code === 'DEPARTURE_NOT_LIVE')).toBe(true);
  });

  it('known actual times remove most uncertainty (0.25 min floor)', () => {
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T10:40:00.000Z',
        first: firstTrain({ actualArrival: '2026-12-20T10:04:00.000Z', sourceTimestamp: '2026-12-20T10:35:00.000Z' }),
        second: secondTrain({ actualDeparture: '2026-12-20T11:00:00.000Z', sourceTimestamp: '2026-12-20T10:35:00.000Z' }),
      }),
    );
    expect(a.arrivalUncertaintyMinutes).toBe(0.25);
    expect(a.departureUncertaintyMinutes).toBe(0.25);
  });
});

describe('delay correlation', () => {
  it('positive correlation reduces the variance of the margin by 2*rho*sigmaA*sigmaD', () => {
    const base = TIGHT();
    const a0 = assessConnection({ ...base, arrivalDepartureCorrelation: 0 });
    const aPos = assessConnection({ ...base, arrivalDepartureCorrelation: 0.6 });
    expect(a0.totalSigmaMinutes).not.toBeNull();
    expect(aPos.totalSigmaMinutes).not.toBeNull();
    const expectedDiff = 2 * 0.6 * a0.arrivalUncertaintyMinutes! * a0.departureUncertaintyMinutes!;
    // Reported sigmas are rounded to 2 decimals, so allow 1 min^2 for rounding.
    expect(Math.abs(a0.totalSigmaMinutes! ** 2 - aPos.totalSigmaMinutes! ** 2 - expectedDiff)).toBeLessThan(1);
    expect(aPos.factors.some((f) => f.code === 'DELAY_CORRELATION')).toBe(true);
    expect(aPos.delayCorrelation).toBe(0.6);
    expect(aPos.successProbability!).toBeGreaterThan(a0.successProbability!);
  });

  it('negative correlation increases the variance and pulls the probability toward one half', () => {
    const base = TIGHT();
    const a0 = assessConnection({ ...base, arrivalDepartureCorrelation: 0 });
    const aNeg = assessConnection({ ...base, arrivalDepartureCorrelation: -0.5 });
    expect(aNeg.totalSigmaMinutes!).toBeGreaterThan(a0.totalSigmaMinutes!);
    expect(Math.abs(aNeg.successProbability! - 0.5)).toBeLessThan(Math.abs(a0.successProbability! - 0.5));
  });

  it('clamps the correlation to a valid range and never produces a non-positive variance', () => {
    const base = baseInput({
      first: firstTrain({ actualArrival: '2026-12-20T10:55:00.000Z', sourceTimestamp: '2026-12-20T10:58:00.000Z' }),
      second: secondTrain({ actualDeparture: '2026-12-20T11:30:00.000Z', sourceTimestamp: '2026-12-20T10:58:00.000Z' }),
      now: '2026-12-20T10:58:00.000Z',
    });
    for (const rho of [-100, -1, -0.95, 0, 0.95, 1, 100, Number.NaN]) {
      const a = assessConnection({ ...base, arrivalDepartureCorrelation: rho });
      expect(a.totalSigmaMinutes).not.toBeNull();
      expect(a.totalSigmaMinutes!).toBeGreaterThan(0);
      expect(Number.isFinite(a.totalSigmaMinutes!)).toBe(true);
      expect(Math.abs(a.delayCorrelation)).toBeLessThanOrEqual(0.95);
      if (a.successProbability != null) {
        expect(a.successProbability).toBeGreaterThanOrEqual(0);
        expect(a.successProbability).toBeLessThanOrEqual(1);
      }
    }
  });

  it('zero correlation is the default and adds no correlation factor', () => {
    const a = assessConnection(TIGHT());
    expect(a.delayCorrelation).toBe(0);
    expect(a.factors.some((f) => f.code === 'DELAY_CORRELATION')).toBe(false);
  });
});

describe('calibration', () => {
  const tightFirst = () => firstTrain({ predictedArrival: '2026-12-20T10:42:00.000Z', delayMinutes: 42 });

  it('uses the calibrated sd for arrival and departure uncertainty', () => {
    const a = assessConnection(
      baseInput({
        first: tightFirst(),
        calibration: { firstArrivalErrorSdMinutes: 9, secondDepartureErrorSdMinutes: 4, samples: 30 },
      }),
    );
    expect(a.arrivalUncertaintyMinutes).toBeCloseTo(9, 2);
    expect(a.departureUncertaintyMinutes).toBeCloseTo(4, 2);
    expect(a.arrivalUncertaintyMinutes!).toBeLessThan(24);
  });

  it('corrects arrival bias when historical predictions were systematically late', () => {
    // Predictions are on average 10 min late, so the expected actual arrival is 10 min earlier.
    const biased = assessConnection(
      baseInput({
        first: tightFirst(),
        calibration: { firstArrivalErrorSdMinutes: 8, firstArrivalBiasMinutes: 10, samples: 40 },
      }),
    );
    const unbiased = assessConnection(baseInput({ first: tightFirst(), calibration: { firstArrivalErrorSdMinutes: 8, samples: 40 } }));
    expect(Date.parse(biased.expectedArrival!)).toBeLessThan(Date.parse(unbiased.expectedArrival!));
    expect((Date.parse(unbiased.expectedArrival!) - Date.parse(biased.expectedArrival!)) / 60_000).toBeCloseTo(10, 3);
    expect(biased.successProbability!).toBeGreaterThan(unbiased.successProbability!);
    expect(biased.factors.some((f) => f.code === 'CALIBRATED_BIAS')).toBe(true);
  });

  it('corrects departure bias in the opposite direction when predictions were early', () => {
    // error = predicted - actual = -12: trains left 12 min later than predicted, so expected departure shifts later.
    const a = assessConnection(
      baseInput({
        calibration: { secondDepartureErrorSdMinutes: 4, secondDepartureBiasMinutes: -12, samples: 40 },
      }),
    );
    const ref = assessConnection(baseInput({ calibration: { secondDepartureErrorSdMinutes: 4, samples: 40 } }));
    expect((Date.parse(a.expectedDeparture!) - Date.parse(ref.expectedDeparture!)) / 60_000).toBeCloseTo(12, 3);
  });

  it('caps the calibration bias and ignores bias below the minimum sample size', () => {
    const capped = assessConnection(
      baseInput({ first: tightFirst(), calibration: { firstArrivalErrorSdMinutes: 8, firstArrivalBiasMinutes: 999, samples: 40 } }),
    );
    const ref = assessConnection(baseInput({ first: tightFirst(), calibration: { firstArrivalErrorSdMinutes: 8, samples: 40 } }));
    expect((Date.parse(ref.expectedArrival!) - Date.parse(capped.expectedArrival!)) / 60_000).toBeCloseTo(DEFAULT_POLICY.maxCalibrationBiasMinutes, 3);

    const tooFew = assessConnection(
      baseInput({ first: tightFirst(), calibration: { firstArrivalErrorSdMinutes: 8, firstArrivalBiasMinutes: 10, samples: 3 } }),
    );
    expect(Date.parse(tooFew.expectedArrival!)).toBe(Date.parse('2026-12-20T10:42:00.000Z'));
    expect(tooFew.factors.some((f) => f.code === 'CALIBRATED_BIAS')).toBe(false);
  });

  it('does not apply bias to a confirmed actual time', () => {
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T10:40:00.000Z',
        first: firstTrain({ actualArrival: '2026-12-20T10:05:00.000Z', sourceTimestamp: '2026-12-20T10:35:00.000Z' }),
        calibration: { firstArrivalErrorSdMinutes: 8, firstArrivalBiasMinutes: 15, secondDepartureErrorSdMinutes: 4, samples: 40 },
      }),
    );
    expect(a.expectedArrival).toBe('2026-12-20T10:05:00.000Z');
    expect(a.factors.some((f) => f.code === 'CALIBRATED_BIAS')).toBe(false);
  });
});

describe('fog mode and stale confidence', () => {
  it('treats a missing provider timestamp as at least HAZY', () => {
    const a = assessConnection(
      baseInput({
        first: firstTrain({ sourceTimestamp: null, retrievedAt: NOW }),
        second: secondTrain({ sourceTimestamp: null, retrievedAt: NOW }),
      }),
    );
    expect(a.fogMode).toBe(true);
    expect(['HAZY', 'FOGGED']).toContain(a.fog.level);
    expect(a.factors.some((f) => f.code === 'FOG_HAZY' || f.code === 'FOG_WIDENED')).toBe(true);
  });

  it('degrades data confidence and prediction confidence monotonically with data age', () => {
    const agesMin = [0, 10, 20, 30, 44, 46, 70, 100, 119];
    let prevData = Infinity;
    let prevPrediction = Infinity;
    for (const age of agesMin) {
      const ts = new Date(Date.parse(NOW) - age * 60_000).toISOString();
      const a = assessConnection(
        baseInput({
          first: firstTrain({ sourceTimestamp: ts, retrievedAt: ts, predictedArrival: '2026-12-20T10:42:00.000Z', delayMinutes: 42 }),
          second: secondTrain({ sourceTimestamp: ts, retrievedAt: ts }),
        }),
      );
      if (a.risk === 'UNKNOWN') continue;
      expect(a.dataConfidence).toBeLessThanOrEqual(prevData + 1e-9);
      expect(a.predictionConfidence).toBeLessThanOrEqual(prevPrediction + 1e-9);
      prevData = a.dataConfidence;
      prevPrediction = a.predictionConfidence;
    }
    // At 46 minutes the data is FOGGED and the confidence caps apply.
    const ts = new Date(Date.parse(NOW) - 46 * 60_000).toISOString();
    const fogged = assessConnection(baseInput({ first: firstTrain({ sourceTimestamp: ts, retrievedAt: ts }), second: secondTrain({ sourceTimestamp: ts, retrievedAt: ts }) }));
    expect(fogged.fog.level).toBe('FOGGED');
    expect(fogged.dataConfidence).toBeLessThanOrEqual(45);
    expect(fogged.predictionConfidence).toBeLessThanOrEqual(fogged.dataConfidence);
  });

  it('refuses to label a connection SAFE when the data is FOGGED', () => {
    const ts = '2026-12-20T08:05:00.000Z'; // 55 minutes old
    const a = assessConnection(
      baseInput({
        first: firstTrain({ sourceTimestamp: ts, retrievedAt: ts, predictedArrival: '2026-12-20T10:00:00.000Z', delayMinutes: 0 }),
        second: secondTrain({ sourceTimestamp: ts, retrievedAt: ts, scheduledDeparture: '2026-12-20T12:30:00.000Z', predictedDeparture: '2026-12-20T12:30:00.000Z' }),
      }),
    );
    expect(a.successProbability!).toBeGreaterThan(0.9);
    expect(a.fog.level).toBe('FOGGED');
    expect(a.risk).toBe('WATCH');
    expect(a.reasonCode).toBe('FOGGED_DATA_NOT_SAFE');
    expect(a.factors.some((f) => f.code === 'FOGGED_SAFE_DOWNGRADE')).toBe(true);
    expect(a.action.code).not.toBe('STAY_ON_JOURNEY');
  });

  it('does not confirm a missed connection from stale data after the connecting departure', () => {
    const old = '2026-12-20T09:30:00.000Z';
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T11:05:00.000Z',
        first: firstTrain({ sourceTimestamp: old, retrievedAt: old, actualArrival: null }),
        second: secondTrain({ sourceTimestamp: old, retrievedAt: old, actualDeparture: null, predictedDeparture: '2026-12-20T11:00:00.000Z' }),
      }),
    );
    // The old snapshot is more than 15 minutes old at 11:05: the engine must not declare MISSED.
    expect(a.risk).toBe('UNKNOWN');
    expect(a.reasonCode).toBe('STALE_AFTER_DEPARTURE');
    expect(a.reasonCode).not.toBe('CONNECTING_TRAIN_DEPARTED');
    expect(a.factors.some((f) => f.code === 'STALE_AFTER_DEPARTURE')).toBe(true);
    expect(a.successProbability).toBeNull();
  });

  it('confirms a missed connection when the departure report is fresh', () => {
    const fresh = '2026-12-20T11:03:00.000Z';
    const a = assessConnection(
      baseInput({
        now: '2026-12-20T11:05:00.000Z',
        first: firstTrain({ sourceTimestamp: fresh, retrievedAt: fresh, actualArrival: null }),
        second: secondTrain({ sourceTimestamp: fresh, retrievedAt: fresh, actualDeparture: null, predictedDeparture: '2026-12-20T11:00:00.000Z' }),
      }),
    );
    expect(a.risk).toBe('MISSED');
    expect(a.reasonCode).toBe('CONNECTING_TRAIN_DEPARTED');
  });

  it('keeps MISSED terminal for cancelled trains even with stale timestamps', () => {
    const old = '2026-12-20T06:00:00.000Z';
    const a = assessConnection(
      baseInput({
        first: firstTrain({ sourceTimestamp: old, retrievedAt: old }),
        second: secondTrain({ status: 'CANCELLED', sourceTimestamp: old, retrievedAt: old }),
      }),
    );
    expect(a.risk).toBe('MISSED');
    expect(a.reasonCode).toBe('CONNECTING_TRAIN_CANCELLED');
  });
});

describe('false-safe and false-critical safety properties', () => {
  it('more uncertainty never increases the probability of a positive margin', () => {
    const strict = resolvePolicy({ baseArrivalSigmaMinutes: 4 });
    const loose = resolvePolicy({ baseArrivalSigmaMinutes: 20 });
    const input = TIGHT();
    const base = assessConnection({ ...input, policy: strict });
    const uncertain = assessConnection({ ...input, policy: loose });
    // Same positive mean margin: extra uncertainty can only lower P(M >= 0).
    expect(base.bufferMinutes!).toBeGreaterThan(0);
    expect(uncertain.successProbability!).toBeLessThan(base.successProbability!);
  });

  it('a connection is MISSED only with confirmed evidence (cancel or known arrival/departure)', () => {
    // No actual data and nothing stale: probability is computed, not a MISSED label.
    const probabilistic = assessConnection(TIGHT());
    expect(probabilistic.risk).not.toBe('MISSED');
    // Predictions from the model do not create MISSED; only terminal evidence does.
    for (const delay of [30, 60, 120]) {
      const a = assessConnection(
        baseInput({
          first: firstTrain({ predictedArrival: new Date(Date.parse('2026-12-20T10:00:00.000Z') + delay * 60_000).toISOString(), delayMinutes: delay }),
        }),
      );
      expect(a.risk).not.toBe('MISSED');
    }
  });

  it('keeps rounded probabilities consistent with the risk band boundaries', () => {
    for (const arrival of ['2026-12-20T10:20:00.000Z', '2026-12-20T10:40:00.000Z', '2026-12-20T10:52:00.000Z', '2026-12-20T10:56:00.000Z']) {
      const a = assessConnection(baseInput({ first: firstTrain({ predictedArrival: arrival, delayMinutes: 20 }) }));
      if (a.successProbability == null) continue;
      const p = a.successProbability;
      const t = DEFAULT_POLICY.thresholds;
      const expected = p >= t.safe ? 'SAFE' : p >= t.watch ? 'WATCH' : p >= t.atRisk ? 'AT_RISK' : 'CRITICAL';
      // Rounding to 4 decimals can move a value exactly on a boundary by 0.00005; allow that tolerance.
      if (a.risk !== expected) {
        const nearBoundary = [t.safe, t.watch, t.atRisk, t.critical].some((b) => Math.abs(p - b) < 1e-3);
        expect(nearBoundary).toBe(true);
      }
    }
  });

  it('reports transfer provenance and correlation fields for every probabilistic assessment', () => {
    const a = assessConnection(TIGHT());
    expect(a.transferBreakdown).not.toBeNull();
    expect(a.transferBreakdown!.components.length).toBeGreaterThanOrEqual(3);
    expect(a.transferBreakdown!.meanMinutes).toBe(round(a.requiredInterchangeMinutes!, 1));
    expect(typeof a.delayCorrelation).toBe('number');
  });
});
