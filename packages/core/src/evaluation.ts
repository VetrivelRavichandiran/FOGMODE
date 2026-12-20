/**
 * Prediction evaluation framework.
 *
 * Pure metrics for historical railway observations. The framework accepts real
 * observation records (JSONL). It does not generate data and never reports a
 * score without data.
 *
 * Required fields per observation:
 *   outcome: 'CONNECTED' | 'MISSED'
 * Optional fields:
 *   predictedSuccessProbability (0..1), risk (risk band), dataConfidence, fogLevel,
 *   arrivalErrorMinutes (predicted - actual), departureErrorMinutes, alertSeverity, alertType,
 *   predictedAt, observedAt.
 *
 * Metric definitions are documented in docs/EVALUATION.md.
 */
import { clamp } from './math.js';
import type { RiskLevel, RiskPolicy } from './types.js';
import { DEFAULT_POLICY } from './engine.js';

export interface EvaluationObservation {
  id?: string;
  outcome: 'CONNECTED' | 'MISSED';
  predictedSuccessProbability?: number | null;
  risk?: RiskLevel | null;
  dataConfidence?: number | null;
  fogLevel?: 'CLEAR' | 'HAZY' | 'FOGGED' | 'BLIND' | null;
  arrivalErrorMinutes?: number | null;
  departureErrorMinutes?: number | null;
  alertType?: string | null;
  alertSeverity?: 'INFO' | 'WATCH' | 'WARNING' | 'CRITICAL' | null;
  predictedAt?: string | null;
  observedAt?: string | null;
}

export interface CalibrationBin {
  lower: number;
  upper: number;
  count: number;
  meanPredictedSuccess: number | null;
  observedSuccessRate: number | null;
}

export interface RiskBandStats {
  count: number;
  missed: number;
  observedMissRate: number | null;
  meanPredictedFailure: number | null;
}

export interface ErrorStats {
  n: number;
  meanBiasMinutes: number;
  maeMinutes: number;
  rmseMinutes: number;
  p90AbsoluteMinutes: number;
}

export interface EvaluationReport {
  totalRecords: number;
  scoredRecords: number;
  unscoredRecords: number;
  brierScore: number | null;
  logLoss: number | null;
  ece: number | null;
  mce: number | null;
  auc: number | null;
  baseMissRate: number | null;
  calibrationBins: CalibrationBin[];
  riskBands: Record<string, RiskBandStats>;
  missedClassification: {
    rule: string;
    truePositive: number;
    falsePositive: number;
    trueNegative: number;
    falseNegative: number;
    precision: number | null;
    recall: number | null;
    f1: number | null;
    /** Share of realised missed connections that were labelled SAFE. */
    falseSafeRate: number | null;
    falseSafeCount: number;
    /** Share of "at risk or worse" predictions where the connection was actually made. */
    falseCriticalRate: number | null;
    falseCriticalCount: number;
    /** Share of confirmed MISSED labellings where the connection was actually made. */
    falseMissedRate: number | null;
    falseMissedCount: number;
  };
  errorMetrics: { arrival: ErrorStats | null; departure: ErrorStats | null };
  alertQuality: {
    recordsWithAlertData: number;
    actionableAlerts: number;
    actionableAlertsWithMissedOutcome: number;
    actionableAlertPrecisionForMissed: number | null;
    realisedMissed: number;
    realisedMissedWithActionableAlert: number;
    missedAlertCoverage: number | null;
  } | null;
}

const VALID_RISKS: RiskLevel[] = ['SAFE', 'WATCH', 'AT_RISK', 'CRITICAL', 'MISSED', 'UNKNOWN'];
const VALID_SEVERITIES = ['INFO', 'WATCH', 'WARNING', 'CRITICAL'] as const;

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Parses JSONL text. Invalid lines are reported, not silently dropped. */
export function parseEvaluationJsonl(text: string): { observations: EvaluationObservation[]; errors: string[] } {
  const observations: EvaluationObservation[] = [];
  const errors: string[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const lineNo = idx + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      errors.push(`line ${lineNo}: invalid JSON`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      errors.push(`line ${lineNo}: record must be an object`);
      return;
    }
    const r = parsed as Record<string, unknown>;
    const outcome = r.outcome;
    if (outcome !== 'CONNECTED' && outcome !== 'MISSED') {
      errors.push(`line ${lineNo}: outcome must be CONNECTED or MISSED`);
      return;
    }
    const rec: EvaluationObservation = { outcome };
    if (typeof r.id === 'string') rec.id = r.id;
    if (r.predictedSuccessProbability != null) {
      if (!isFiniteNumber(r.predictedSuccessProbability) || r.predictedSuccessProbability < 0 || r.predictedSuccessProbability > 1) {
        errors.push(`line ${lineNo}: predictedSuccessProbability must be a number between 0 and 1`);
        return;
      }
      rec.predictedSuccessProbability = r.predictedSuccessProbability;
    }
    if (r.risk != null) {
      if (typeof r.risk !== 'string' || !VALID_RISKS.includes(r.risk as RiskLevel)) {
        errors.push(`line ${lineNo}: risk is not a valid band`);
        return;
      }
      rec.risk = r.risk as RiskLevel;
    }
    if (r.dataConfidence != null) {
      if (!isFiniteNumber(r.dataConfidence) || r.dataConfidence < 0 || r.dataConfidence > 100) {
        errors.push(`line ${lineNo}: dataConfidence must be between 0 and 100`);
        return;
      }
      rec.dataConfidence = r.dataConfidence;
    }
    if (r.fogLevel != null) {
      if (!['CLEAR', 'HAZY', 'FOGGED', 'BLIND'].includes(String(r.fogLevel))) {
        errors.push(`line ${lineNo}: fogLevel is not valid`);
        return;
      }
      rec.fogLevel = r.fogLevel as EvaluationObservation['fogLevel'];
    }
    for (const field of ['arrivalErrorMinutes', 'departureErrorMinutes'] as const) {
      if (r[field] != null) {
        if (!isFiniteNumber(r[field])) {
          errors.push(`line ${lineNo}: ${field} must be a finite number`);
          return;
        }
        rec[field] = r[field] as number;
      }
    }
    if (r.alertSeverity != null) {
      if (!VALID_SEVERITIES.includes(r.alertSeverity as (typeof VALID_SEVERITIES)[number])) {
        errors.push(`line ${lineNo}: alertSeverity is not valid`);
        return;
      }
      rec.alertSeverity = r.alertSeverity as EvaluationObservation['alertSeverity'];
    }
    if (typeof r.alertType === 'string') rec.alertType = r.alertType;
    if (typeof r.predictedAt === 'string') rec.predictedAt = r.predictedAt;
    if (typeof r.observedAt === 'string') rec.observedAt = r.observedAt;
    observations.push(rec);
  });
  return { observations, errors };
}

function bandFromProbability(p: number, policy: RiskPolicy): RiskLevel {
  const t = policy.thresholds;
  if (p >= t.safe) return 'SAFE';
  if (p >= t.watch) return 'WATCH';
  if (p >= t.atRisk) return 'AT_RISK';
  if (p >= t.critical) return 'CRITICAL';
  return 'CRITICAL';
}

function riskOf(rec: EvaluationObservation, policy: RiskPolicy): RiskLevel | null {
  if (rec.risk) return rec.risk;
  if (isFiniteNumber(rec.predictedSuccessProbability)) return bandFromProbability(rec.predictedSuccessProbability, policy);
  return null;
}

function averageRanks(values: number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k].i] = avg;
    i = j + 1;
  }
  return ranks;
}

/** AUC for ranking missed connections above connected ones. Ties count 0.5. */
export function computeAuc(scores: number[], labels: boolean[]): number | null {
  const n = scores.length;
  const positives = labels.filter(Boolean).length;
  const negatives = n - positives;
  if (positives === 0 || negatives === 0) return null;
  const ranks = averageRanks(scores);
  let rankSumPos = 0;
  for (let i = 0; i < n; i++) if (labels[i]) rankSumPos += ranks[i];
  return clamp((rankSumPos - (positives * (positives + 1)) / 2) / (positives * negatives), 0, 1);
}

function errorStats(values: number[]): ErrorStats | null {
  if (!values.length) return null;
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const abs = values.map(Math.abs).sort((a, b) => a - b);
  const mae = abs.reduce((a, b) => a + b, 0) / n;
  const rmse = Math.sqrt(values.reduce((a, b) => a + b * b, 0) / n);
  const p90Idx = Math.min(n - 1, Math.max(0, Math.ceil(0.9 * n) - 1));
  const r = (v: number) => Math.round(v * 10_000) / 10_000;
  return { n, meanBiasMinutes: r(mean), maeMinutes: r(mae), rmseMinutes: r(rmse), p90AbsoluteMinutes: r(abs[p90Idx]) };
}

export interface EvaluateOptions {
  bins?: number;
  policy?: RiskPolicy;
  /** Probability below which a connection is called unsafe when no risk band is present. */
  missedProbabilityThreshold?: number;
}

export function evaluateObservations(records: EvaluationObservation[], opts: EvaluateOptions = {}): EvaluationReport {
  const policy = opts.policy ?? DEFAULT_POLICY;
  const binCount = Math.max(1, Math.min(50, Math.floor(opts.bins ?? 10)));
  const threshold = opts.missedProbabilityThreshold ?? policy.thresholds.atRisk;

  const scored = records.filter(
    (r): r is EvaluationObservation & { predictedSuccessProbability: number } =>
      isFiniteNumber(r.predictedSuccessProbability) && r.predictedSuccessProbability >= 0 && r.predictedSuccessProbability <= 1,
  );
  const realisedMissed = records.filter((r) => r.outcome === 'MISSED').length;
  const baseMissRate = records.length ? realisedMissed / records.length : null;
  const r4 = (v: number | null) => (v == null ? null : Math.round(v * 10_000) / 10_000);

  // --- Probability scores -----------------------------------------------------
  let brier: number | null = null;
  let logLoss: number | null = null;
  if (scored.length) {
    brier = scored.reduce((sum, r) => {
      const y = r.outcome === 'CONNECTED' ? 1 : 0;
      return sum + (r.predictedSuccessProbability - y) ** 2;
    }, 0) / scored.length;
    logLoss = scored.reduce((sum, r) => {
      const pSuccess = clamp(r.predictedSuccessProbability, 1e-15, 1 - 1e-15);
      return sum - (r.outcome === 'CONNECTED' ? Math.log(pSuccess) : Math.log(1 - pSuccess));
    }, 0) / scored.length;
  }

  // --- Calibration bins on predicted success probability ---------------------
  const bins: CalibrationBin[] = [];
  for (let b = 0; b < binCount; b++) {
    bins.push({ lower: b / binCount, upper: (b + 1) / binCount, count: 0, meanPredictedSuccess: null, observedSuccessRate: null });
  }
  const binSums = bins.map(() => ({ predicted: 0, success: 0 }));
  for (const r of scored) {
    const idx = Math.min(binCount - 1, Math.floor(r.predictedSuccessProbability * binCount));
    bins[idx].count++;
    binSums[idx].predicted += r.predictedSuccessProbability;
    binSums[idx].success += r.outcome === 'CONNECTED' ? 1 : 0;
  }
  let ece: number | null = null;
  let mce: number | null = null;
  if (scored.length) {
    let eceSum = 0;
    let mceVal = 0;
    bins.forEach((bin, i) => {
      if (bin.count === 0) return;
      const mp = binSums[i].predicted / bin.count;
      const obs = binSums[i].success / bin.count;
      bin.meanPredictedSuccess = Math.round(mp * 10_000) / 10_000;
      bin.observedSuccessRate = Math.round(obs * 10_000) / 10_000;
      const gap = Math.abs(mp - obs);
      eceSum += (bin.count / scored.length) * gap;
      mceVal = Math.max(mceVal, gap);
    });
    ece = eceSum;
    mce = mceVal;
  }

  // --- AUC for missed-connection ranking -------------------------------------
  const auc = scored.length
    ? computeAuc(
        scored.map((r) => 1 - r.predictedSuccessProbability),
        scored.map((r) => r.outcome === 'MISSED'),
      )
    : null;

  // --- Risk band statistics --------------------------------------------------
  const riskBands: Record<string, RiskBandStats> = {};
  for (const risk of VALID_RISKS) {
    const rows = records.filter((r) => riskOf(r, policy) === risk);
    if (!rows.length) continue;
    const missed = rows.filter((r) => r.outcome === 'MISSED').length;
    const probs = rows.filter((r) => isFiniteNumber(r.predictedSuccessProbability));
    riskBands[risk] = {
      count: rows.length,
      missed,
      observedMissRate: Math.round((missed / rows.length) * 10_000) / 10_000,
      meanPredictedFailure: probs.length
        ? Math.round((probs.reduce((s, r) => s + (1 - (r.predictedSuccessProbability as number)), 0) / probs.length) * 10_000) / 10_000
        : null,
    };
  }

  // --- Missed-connection classification --------------------------------------
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let falseSafeCount = 0;
  let falseSafeDenominator = 0;
  let falseCriticalCount = 0;
  let falseCriticalDenominator = 0;
  let falseMissedCount = 0;
  let falseMissedDenominator = 0;

  for (const rec of records) {
    const risk = riskOf(rec, policy);
    if (risk == null || risk === 'UNKNOWN') continue;
    const p = isFiniteNumber(rec.predictedSuccessProbability) ? rec.predictedSuccessProbability : null;
    const predictedPositive =
      risk === 'AT_RISK' || risk === 'CRITICAL' || risk === 'MISSED' ? true : p != null ? p < threshold : false;
    const actuallyMissed = rec.outcome === 'MISSED';
    if (predictedPositive && actuallyMissed) tp++;
    else if (predictedPositive && !actuallyMissed) fp++;
    else if (!predictedPositive && actuallyMissed) fn++;
    else tn++;

    if (actuallyMissed) {
      falseSafeDenominator++;
      if (risk === 'SAFE' || (risk !== 'WATCH' && p != null && p >= policy.thresholds.safe)) falseSafeCount++;
    }
    if (predictedPositive) {
      falseCriticalDenominator++;
      if (!actuallyMissed) falseCriticalCount++;
    }
    if (risk === 'MISSED') {
      falseMissedDenominator++;
      if (!actuallyMissed) falseMissedCount++;
    }
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : null;
  const recall = tp + fn > 0 ? tp / (tp + fn) : null;
  const f1 = precision != null && recall != null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;

  // --- Prediction error metrics ----------------------------------------------
  const arrivalErrors = records.map((r) => r.arrivalErrorMinutes).filter(isFiniteNumber);
  const departureErrors = records.map((r) => r.departureErrorMinutes).filter(isFiniteNumber);

  // --- Alert quality ---------------------------------------------------------
  const alertRows = records.filter((r) => r.alertSeverity != null || r.alertType != null);
  let alertQuality: EvaluationReport['alertQuality'] = null;
  if (alertRows.length) {
    const actionable = alertRows.filter((r) => r.alertSeverity === 'WARNING' || r.alertSeverity === 'CRITICAL');
    const actionableMissed = actionable.filter((r) => r.outcome === 'MISSED').length;
    const missedRows = alertRows.filter((r) => r.outcome === 'MISSED');
    const missedWithAlert = missedRows.filter((r) => r.alertSeverity === 'WARNING' || r.alertSeverity === 'CRITICAL').length;
    alertQuality = {
      recordsWithAlertData: alertRows.length,
      actionableAlerts: actionable.length,
      actionableAlertsWithMissedOutcome: actionableMissed,
      actionableAlertPrecisionForMissed: actionable.length ? Math.round((actionableMissed / actionable.length) * 10_000) / 10_000 : null,
      realisedMissed: missedRows.length,
      realisedMissedWithActionableAlert: missedWithAlert,
      missedAlertCoverage: missedRows.length ? Math.round((missedWithAlert / missedRows.length) * 10_000) / 10_000 : null,
    };
  }

  return {
    totalRecords: records.length,
    scoredRecords: scored.length,
    unscoredRecords: records.length - scored.length,
    brierScore: r4(brier),
    logLoss: r4(logLoss),
    ece: r4(ece),
    mce: r4(mce),
    auc: r4(auc),
    baseMissRate: r4(baseMissRate),
    calibrationBins: bins,
    riskBands,
    missedClassification: {
      rule: `predicted unsafe when risk is AT_RISK/CRITICAL/MISSED, or probability < ${threshold} when no band is present`,
      truePositive: tp,
      falsePositive: fp,
      trueNegative: tn,
      falseNegative: fn,
      precision: r4(precision),
      recall: r4(recall),
      f1: r4(f1),
      falseSafeRate: falseSafeDenominator ? Math.round((falseSafeCount / falseSafeDenominator) * 10_000) / 10_000 : null,
      falseSafeCount,
      falseCriticalRate: falseCriticalDenominator ? Math.round((falseCriticalCount / falseCriticalDenominator) * 10_000) / 10_000 : null,
      falseCriticalCount,
      falseMissedRate: falseMissedDenominator ? Math.round((falseMissedCount / falseMissedDenominator) * 10_000) / 10_000 : null,
      falseMissedCount,
    },
    errorMetrics: {
      arrival: errorStats(arrivalErrors),
      departure: errorStats(departureErrors),
    },
    alertQuality,
  };
}
