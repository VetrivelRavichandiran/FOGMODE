import { describe, expect, it } from 'vitest';
import { computeAuc, evaluateObservations, parseEvaluationJsonl, type EvaluationObservation } from '../evaluation.js';

function obs(over: Partial<EvaluationObservation>): EvaluationObservation {
  return { outcome: 'CONNECTED', ...over };
}

describe('evaluation JSONL parser', () => {
  it('parses valid records and skips comments and blank lines', () => {
    const text = [
      '# SIMULATED DATASET',
      '',
      '{"outcome":"CONNECTED","predictedSuccessProbability":0.9,"risk":"SAFE"}',
      '{"outcome":"MISSED","predictedSuccessProbability":0.2,"risk":"CRITICAL","alertSeverity":"CRITICAL"}',
    ].join('\n');
    const { observations, errors } = parseEvaluationJsonl(text);
    expect(errors).toEqual([]);
    expect(observations).toHaveLength(2);
    expect(observations[1]).toMatchObject({ outcome: 'MISSED', risk: 'CRITICAL' });
  });

  it('reports invalid lines instead of silently dropping them', () => {
    const text = [
      'not json',
      '[]',
      '{"outcome":"MAYBE"}',
      '{"outcome":"CONNECTED","predictedSuccessProbability":1.5}',
      '{"outcome":"CONNECTED","risk":"SUPER"}',
      '{"outcome":"CONNECTED","arrivalErrorMinutes":"late"}',
      '{"outcome":"CONNECTED","alertSeverity":"LOUD"}',
      '{"outcome":"CONNECTED","predictedSuccessProbability":0.5}',
    ].join('\n');
    const { observations, errors } = parseEvaluationJsonl(text);
    expect(observations).toHaveLength(1);
    expect(errors).toHaveLength(7);
    expect(errors[0]).toContain('line 1');
    expect(errors.every((e) => e.startsWith('line '))).toBe(true);
  });

  it('accepts records with outcome only and scores zero of them', () => {
    const { observations } = parseEvaluationJsonl('{"outcome":"MISSED"}\n{"outcome":"CONNECTED"}');
    const report = evaluateObservations(observations);
    expect(report.totalRecords).toBe(2);
    expect(report.scoredRecords).toBe(0);
    expect(report.brierScore).toBeNull();
    expect(report.ece).toBeNull();
    expect(report.auc).toBeNull();
    expect(report.baseMissRate).toBe(0.5);
  });
});

describe('probability scores', () => {
  it('computes Brier score and log loss for perfect predictions', () => {
    const report = evaluateObservations([
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 1 }),
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0 }),
    ]);
    expect(report.brierScore).toBe(0);
    // Log loss is computed with numerical clamping, so it is near zero, not exactly zero.
    expect(report.logLoss!).toBeLessThan(1e-9);
    expect(report.ece).toBe(0);
  });

  it('computes Brier score by hand for mixed predictions', () => {
    // Brier = mean((p - y)^2) with y = 1 for CONNECTED.
    // (0.9-1)^2=0.01, (0.7-0)^2=0.49, (0.2-0)^2=0.04, (0.6-1)^2=0.16 -> mean 0.175
    const report = evaluateObservations([
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 0.9 }),
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.7 }),
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.2 }),
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 0.6 }),
    ]);
    expect(report.brierScore).toBeCloseTo(0.175, 6);
    expect(report.scoredRecords).toBe(4);
    expect(report.unscoredRecords).toBe(0);
  });

  it('computes log loss by hand', () => {
    const report = evaluateObservations([
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 0.8 }),
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.3 }),
    ]);
    const expected = -(Math.log(0.8) + Math.log(0.7)) / 2;
    expect(report.logLoss).toBeCloseTo(expected, 4);
  });

  it('computes expected calibration error from equal-width bins', () => {
    // 10 bins. Spikes: p=0.95 -> bin [0.9,1): predicted 0.95, observed 1.0, n=1.
    // p=0.15 -> bin [0.1,0.2): predicted 0.15, observed 0.0, n=1.
    // ECE = 0.5*0.05 + 0.5*0.15 = 0.10; MCE = 0.15.
    const report = evaluateObservations([
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 0.95 }),
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.15 }),
    ]);
    expect(report.ece).toBeCloseTo(0.1, 4);
    expect(report.mce).toBeCloseTo(0.15, 4);
    expect(report.calibrationBins).toHaveLength(10);
    expect(report.calibrationBins[9]).toMatchObject({ count: 1, meanPredictedSuccess: 0.95, observedSuccessRate: 1 });
    expect(report.calibrationBins[1]).toMatchObject({ count: 1, meanPredictedSuccess: 0.15, observedSuccessRate: 0 });
  });

  it('computes AUC with ties correctly', () => {
    // Scores for missed vs connected: positive {0.9, 0.4}, negative {0.3, 0.4}. Pairs: 0.9>0.3, 0.9>0.4, 0.4=0.3 (win), 0.4=0.4 (tie 0.5) -> (1+1+1+0.5)/4 = 0.875
    expect(computeAuc([0.9, 0.4, 0.3, 0.4], [true, true, false, false])).toBeCloseTo(0.875, 6);
    expect(computeAuc([0.5, 0.5], [true, false])).toBe(0.5);
    expect(computeAuc([0.1, 0.2], [true, true])).toBeNull();
    expect(computeAuc([0.1, 0.9], [true, false])).toBe(0);
  });

  it('ranks lower success probability as higher missed risk in AUC', () => {
    const report = evaluateObservations([
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.2 }),
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.3 }),
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 0.8 }),
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 0.9 }),
    ]);
    expect(report.auc).toBe(1);
  });
});

describe('risk bands and missed-connection classification', () => {
  it('computes band statistics and confusion counts', () => {
    const records: EvaluationObservation[] = [
      obs({ outcome: 'CONNECTED', risk: 'SAFE', predictedSuccessProbability: 0.98 }),
      obs({ outcome: 'MISSED', risk: 'SAFE', predictedSuccessProbability: 0.93 }), // false safe
      obs({ outcome: 'MISSED', risk: 'CRITICAL', predictedSuccessProbability: 0.1 }), // true positive
      obs({ outcome: 'CONNECTED', risk: 'AT_RISK', predictedSuccessProbability: 0.55 }), // false critical
      obs({ outcome: 'CONNECTED', risk: 'MISSED', predictedSuccessProbability: 0 }),
      obs({ outcome: 'MISSED', risk: 'UNKNOWN' }),
    ];
    const report = evaluateObservations(records);
    expect(report.riskBands.SAFE).toMatchObject({ count: 2, missed: 1, observedMissRate: 0.5 });
    expect(report.riskBands.CRITICAL).toMatchObject({ count: 1, missed: 1, observedMissRate: 1 });
    const c = report.missedClassification;
    expect(c.truePositive).toBe(1);
    expect(c.falsePositive).toBe(2);
    expect(c.falseNegative).toBe(1);
    expect(c.trueNegative).toBe(1);
    expect(c.precision).toBeCloseTo(1 / 3, 4);
    expect(c.recall).toBeCloseTo(1 / 2, 4);
    expect(c.f1).toBeCloseTo((2 * (1 / 3) * 0.5) / (1 / 3 + 0.5), 3);
    // Missed outcomes with a known non-UNKNOWN band: SAFE and CRITICAL -> false safe = 1/2.
    expect(c.falseSafeCount).toBe(1);
    expect(c.falseSafeRate).toBeCloseTo(0.5, 4);
    // Predicted unsafe: CRITICAL (missed), AT_RISK (connected), MISSED (connected) -> 2/3 false critical.
    expect(c.falseCriticalCount).toBe(2);
    expect(c.falseCriticalRate).toBeCloseTo(2 / 3, 4);
    // Risk MISSED labellings: 1, all connected -> 1.0 false missed.
    expect(c.falseMissedCount).toBe(1);
    expect(c.falseMissedRate).toBe(1);
    expect(c.rule).toContain('AT_RISK');
  });

  it('uses probability thresholds when no risk band is present', () => {
    const report = evaluateObservations([
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.2 }),
      obs({ outcome: 'MISSED', predictedSuccessProbability: 0.95 }),
      obs({ outcome: 'CONNECTED', predictedSuccessProbability: 0.5 }),
    ]);
    expect(report.missedClassification.truePositive).toBe(1);
    expect(report.missedClassification.falseNegative).toBe(1);
    expect(report.missedClassification.falsePositive).toBe(1);
    expect(report.missedClassification.falseSafeCount).toBe(1);
  });

  it('returns null metrics for an empty dataset', () => {
    const report = evaluateObservations([]);
    expect(report.totalRecords).toBe(0);
    expect(report.brierScore).toBeNull();
    expect(report.logLoss).toBeNull();
    expect(report.auc).toBeNull();
    expect(report.baseMissRate).toBeNull();
    expect(report.missedClassification.precision).toBeNull();
    expect(report.errorMetrics.arrival).toBeNull();
    expect(report.alertQuality).toBeNull();
  });
});

describe('prediction error and alert quality metrics', () => {
  it('computes error bias, MAE, RMSE and p90', () => {
    // errors: 10, -4, 2, 6, -8
    const report = evaluateObservations([
      obs({ arrivalErrorMinutes: 10 }),
      obs({ arrivalErrorMinutes: -4 }),
      obs({ arrivalErrorMinutes: 2 }),
      obs({ arrivalErrorMinutes: 6 }),
      obs({ arrivalErrorMinutes: -8 }),
    ]);
    const e = report.errorMetrics.arrival!;
    expect(e.n).toBe(5);
    expect(e.meanBiasMinutes).toBeCloseTo(1.2, 4);
    expect(e.maeMinutes).toBeCloseTo((10 + 4 + 2 + 6 + 8) / 5, 4);
    expect(e.rmseMinutes).toBeCloseTo(Math.sqrt((100 + 16 + 4 + 36 + 64) / 5), 4);
    // Sorted absolute errors: 2,4,6,8,10. ceil(0.9*5)-1 = 4 -> 10.
    expect(e.p90AbsoluteMinutes).toBe(10);
    expect(report.errorMetrics.departure).toBeNull();
  });

  it('computes alert precision and missed-outcome coverage', () => {
    const records: EvaluationObservation[] = [
      obs({ outcome: 'MISSED', alertSeverity: 'CRITICAL', alertType: 'RISK_ESCALATED' }),
      obs({ outcome: 'MISSED', alertSeverity: 'WATCH', alertType: 'DELAY_INCREASE' }),
      obs({ outcome: 'MISSED', alertSeverity: null }),
      obs({ outcome: 'CONNECTED', alertSeverity: 'WARNING', alertType: 'RISK_ESCALATED' }),
      obs({ outcome: 'CONNECTED', alertSeverity: 'CRITICAL', alertType: 'RISK_ESCALATED' }),
    ];
    const q = evaluateObservations(records).alertQuality!;
    expect(q.recordsWithAlertData).toBe(4);
    expect(q.actionableAlerts).toBe(3); // CRITICAL + WARNING + CRITICAL
    expect(q.actionableAlertsWithMissedOutcome).toBe(1);
    expect(q.actionableAlertPrecisionForMissed).toBeCloseTo(1 / 3, 4);
    // Only records that carry alert data take part in alert-quality metrics.
    expect(q.realisedMissed).toBe(2);
    expect(q.realisedMissedWithActionableAlert).toBe(1);
    expect(q.missedAlertCoverage).toBeCloseTo(1 / 2, 4);
  });

  it('returns null alert metrics when no records carry alert data', () => {
    const report = evaluateObservations([obs({ outcome: 'MISSED', predictedSuccessProbability: 0.2 })]);
    expect(report.alertQuality).toBeNull();
  });
});

describe('report rounding and validity', () => {
  it('keeps every reported probability metric inside its valid range', () => {
    const records: EvaluationObservation[] = [];
    for (let i = 0; i < 200; i++) {
      const p = (i % 101) / 100;
      const missed = i % 3 === 0;
      records.push(obs({ outcome: missed ? 'MISSED' : 'CONNECTED', predictedSuccessProbability: p, risk: missed ? 'AT_RISK' : 'SAFE' }));
    }
    const r = evaluateObservations(records, { bins: 20 });
    expect(r.brierScore!).toBeGreaterThanOrEqual(0);
    expect(r.brierScore!).toBeLessThanOrEqual(1);
    expect(r.ece!).toBeGreaterThanOrEqual(0);
    expect(r.ece!).toBeLessThanOrEqual(1);
    expect(r.auc!).toBeGreaterThanOrEqual(0);
    expect(r.auc!).toBeLessThanOrEqual(1);
    expect(r.calibrationBins).toHaveLength(20);
    expect(r.calibrationBins.reduce((s, b) => s + b.count, 0)).toBe(200);
  });

  it('does not mutate its input records', () => {
    const records = [obs({ outcome: 'MISSED', predictedSuccessProbability: 0.4, risk: 'AT_RISK' })];
    const copy = JSON.stringify(records);
    evaluateObservations(records);
    expect(JSON.stringify(records)).toBe(copy);
  });
});
