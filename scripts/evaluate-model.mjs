#!/usr/bin/env node
/**
 * FOG MODE — prediction evaluation CLI.
 *
 * Usage:
 *   node scripts/evaluate-model.mjs <observations.jsonl> [--json] [--bins N]
 *
 * The input must contain historical railway observations (one JSON object per line).
 * The CLI never generates data. It prints calibration, probability scores,
 * missed-connection classification metrics, prediction-error metrics and alert
 * quality. Exit code 1 means the file had invalid lines or no scored records.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = await import(pathToFileURL(path.join(root, 'packages', 'core', 'dist', 'index.js')).href);
const { parseEvaluationJsonl, evaluateObservations } = core;

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const asJson = args.includes('--json');
const binsIdx = args.indexOf('--bins');
const bins = binsIdx >= 0 ? Number(args[binsIdx + 1]) : undefined;

if (!file) {
  console.error('Usage: node scripts/evaluate-model.mjs <observations.jsonl> [--json] [--bins N]');
  process.exit(2);
}

let text;
try {
  text = await readFile(file, 'utf8');
} catch (err) {
  console.error(`Cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}

const { observations, errors } = parseEvaluationJsonl(text);
if (errors.length) {
  console.error(`Invalid lines (${errors.length}):`);
  for (const e of errors.slice(0, 20)) console.error(`  ${e}`);
  if (errors.length > 20) console.error(`  ... and ${errors.length - 20} more`);
  process.exit(1);
}

const report = evaluateObservations(observations, Number.isFinite(bins) ? { bins } : {});
if (report.scoredRecords === 0) {
  console.error('No records with a numeric predictedSuccessProbability: nothing to score.');
  process.exit(1);
}

const out = { dataset: file, generatedAt: new Date().toISOString(), ...report };
if (asJson) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const f = (v, digits = 3) => (v == null ? 'n/a' : Number(v).toFixed(digits));
  console.log(`FOG MODE model evaluation`);
  console.log(`Dataset: ${file}`);
  console.log(`Records: ${report.totalRecords} total, ${report.scoredRecords} scored, ${report.unscoredRecords} without probability`);
  console.log(`Base missed rate: ${f(report.baseMissRate)}`);
  console.log('');
  console.log('Probability quality');
  console.log(`  Brier score (lower is better): ${f(report.brierScore, 4)}`);
  console.log(`  Log loss (lower is better):    ${f(report.logLoss, 4)}`);
  console.log(`  Expected calibration error:    ${f(report.ece, 4)}`);
  console.log(`  Maximum calibration error:     ${f(report.mce, 4)}`);
  console.log(`  AUC (missed ranking):          ${f(report.auc, 4)}`);
  console.log('');
  console.log('Calibration (predicted success vs observed success)');
  console.log('  bin             n   predicted  observed');
  for (const b of report.calibrationBins) {
    if (!b.count) continue;
    console.log(`  ${b.lower.toFixed(1)}-${b.upper.toFixed(1)}  ${String(b.count).padStart(5)}     ${f(b.meanPredictedSuccess)}     ${f(b.observedSuccessRate)}`);
  }
  console.log('');
  console.log('Risk bands');
  for (const [band, s] of Object.entries(report.riskBands)) {
    console.log(`  ${band.padEnd(8)} n=${String(s.count).padStart(5)}  missed=${String(s.missed).padStart(4)}  observedMissRate=${f(s.observedMissRate)}  meanPredictedFailure=${f(s.meanPredictedFailure)}`);
  }
  console.log('');
  console.log('Missed-connection classification');
  const c = report.missedClassification;
  console.log(`  Rule: ${c.rule}`);
  console.log(`  TP=${c.truePositive} FP=${c.falsePositive} TN=${c.trueNegative} FN=${c.falseNegative}`);
  console.log(`  Precision=${f(c.precision)} Recall=${f(c.recall)} F1=${f(c.f1)}`);
  console.log(`  False-safe rate (missed but labelled SAFE):       ${f(c.falseSafeRate)} (${c.falseSafeCount})`);
  console.log(`  False-critical rate (unsafe call but connected):  ${f(c.falseCriticalRate)} (${c.falseCriticalCount})`);
  console.log(`  False-missed rate (MISSED but connected):         ${f(c.falseMissedRate)} (${c.falseMissedCount})`);
  console.log('');
  console.log('Prediction error (predicted - actual, minutes)');
  for (const [role, e] of Object.entries(report.errorMetrics)) {
    if (!e) continue;
    console.log(`  ${role.padEnd(9)} n=${e.n} bias=${f(e.meanBiasMinutes, 2)} MAE=${f(e.maeMinutes, 2)} RMSE=${f(e.rmseMinutes, 2)} p90|e|=${f(e.p90AbsoluteMinutes, 2)}`);
  }
  if (!report.errorMetrics.arrival && !report.errorMetrics.departure) console.log('  No error fields in this dataset.');
  console.log('');
  console.log('Alert quality');
  if (!report.alertQuality) {
    console.log('  No alert fields in this dataset.');
  } else {
    const q = report.alertQuality;
    console.log(`  Records with alert data: ${q.recordsWithAlertData}`);
    console.log(`  Actionable alerts: ${q.actionableAlerts}, with missed outcome: ${q.actionableAlertsWithMissedOutcome}`);
    console.log(`  Actionable alert precision for missed connections: ${f(q.actionableAlertPrecisionForMissed)}`);
    console.log(`  Realised missed with actionable alert: ${q.realisedMissedWithActionableAlert}/${q.realisedMissed} (coverage ${f(q.missedAlertCoverage)})`);
  }
}
