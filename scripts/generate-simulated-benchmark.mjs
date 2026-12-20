#!/usr/bin/env node
/**
 * Generates a SIMULATED benchmark dataset for the evaluation framework.
 *
 * IMPORTANT: These are synthetic observations produced by a small generative
 * process. They are NOT real railway observations and MUST NOT be reported as
 * evidence of real-world accuracy. They exist only to check that the evaluation
 * pipeline, the metrics and the engine behave sensibly from end to end.
 *
 * Real observations must be captured from the live product (provider records
 * and realised arrivals/departures) and passed to scripts/evaluate-model.mjs.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = await import(pathToFileURL(path.join(root, 'packages', 'core', 'dist', 'index.js')).href);
const { assessConnection, seededRng, sampleNormal } = core;

const N = Number(process.argv[2]) || 1500;
const SEED = 20261220;
const rng = seededRng(SEED);
const MINUTE = 60_000;

// Fixed timetable day: scheduled arrival 10:00, connecting departure varies by scenario.
const BASE_ARRIVAL = Date.parse('2026-12-20T10:00:00.000Z');
const NOW = '2026-12-20T09:00:00.000Z';

function uniform(a, b) {
  return a + (b - a) * rng();
}
function iso(ms) {
  return new Date(ms).toISOString();
}

function stationComplexity() {
  const r = rng();
  if (r < 0.35) return 'LOW';
  if (r < 0.8) return 'MEDIUM';
  return 'HIGH';
}
const TRANSFER_MEAN = { LOW: 5, MEDIUM: 8, HIGH: 14 };

const records = [];
let seedCounter = 0;

for (let i = 0; i < N; i++) {
  seedCounter++;
  const complexity = stationComplexity();
  // Scheduled buffer: 20 to 120 minutes between scheduled arrival and connecting departure.
  const scheduledBuffer = Math.round(uniform(20, 120));
  const scheduledDeparture = BASE_ARRIVAL + scheduledBuffer * MINUTE;

  // --- Synthetic "truth" (a simple generative process, not the engine's model) ---
  // Incoming train delay: mostly small, sometimes large (mixture).
  const bigDelay = rng() < 0.15;
  const actualArrivalDelay = Math.max(0, bigDelay ? sampleNormal(55, 25, rng) : sampleNormal(6, 6, rng));
  // Connecting train delay is correlated with the incoming delay (same corridor disruption).
  const depNoise = sampleNormal(0, 7, rng);
  const actualDepartureDelay = Math.max(0, 0.25 * actualArrivalDelay + depNoise);
  // Actual transfer time: lognormal-ish around station walking time, plus platform change.
  const samePlatform = rng() < 0.15;
  const transferBase = TRANSFER_MEAN[complexity] + (samePlatform ? 0 : uniform(1, 5)) + 2;
  const actualTransfer = Math.max(1, transferBase + sampleNormal(0, 2.5, rng));

  const actualArrival = BASE_ARRIVAL + actualArrivalDelay * MINUTE;
  const actualDeparture = scheduledDeparture + actualDepartureDelay * MINUTE;
  const cutoff = 2 * MINUTE;
  const connected = actualArrival + actualTransfer * MINUTE <= actualDeparture - cutoff;

  // --- What the engine sees: a noisy prediction made at NOW ---
  // Prediction error grows with delay size and lead time (deliberately different from engine assumptions).
  const arrivalPredSd = 7 + 0.16 * actualArrivalDelay;
  const predictedArrivalDelay = Math.max(0, actualArrivalDelay + sampleNormal(0, arrivalPredSd, rng));
  const predictedDepartureDelay = Math.max(0, actualDepartureDelay + sampleNormal(0, 5, rng));

  // Platform report: sometimes missing, sometimes the same.
  const firstPlatform = rng() < 0.1 ? null : String(1 + Math.floor(rng() * 8));
  let secondPlatform;
  if (samePlatform) secondPlatform = firstPlatform;
  else if (rng() < 0.1) secondPlatform = null;
  else {
    secondPlatform = String(1 + Math.floor(rng() * 8));
    if (secondPlatform === firstPlatform) secondPlatform = String((Number(secondPlatform) % 8) + 1);
  }

  const first = {
    trainNumber: '12951',
    trainName: 'Simulated Incoming',
    source: 'SIMULATED',
    sourceTimestamp: NOW,
    retrievedAt: NOW,
    scheduledArrival: iso(BASE_ARRIVAL),
    predictedArrival: iso(BASE_ARRIVAL + predictedArrivalDelay * MINUTE),
    delayMinutes: Math.round(predictedArrivalDelay),
    platform: firstPlatform,
    status: 'RUNNING',
    verification: 'verified',
    providerLive: true,
    positionQuality: 'gps',
  };
  const second = {
    trainNumber: '12627',
    trainName: 'Simulated Connecting',
    source: 'SIMULATED',
    sourceTimestamp: NOW,
    retrievedAt: NOW,
    scheduledDeparture: iso(scheduledDeparture),
    predictedDeparture: iso(scheduledDeparture + predictedDepartureDelay * MINUTE),
    delayMinutes: Math.round(predictedDepartureDelay),
    platform: secondPlatform,
    status: 'NOT_STARTED',
    verification: 'verified',
    providerLive: true,
    positionQuality: 'none',
  };

  const assessment = assessConnection({
    first,
    second,
    now: NOW,
    interchange: { code: 'SIM', complexity },
    // The synthetic truth has positively correlated delays, but the engine is evaluated with its default model.
  });

  records.push({
    id: `sim-${String(seedCounter).padStart(5, '0')}`,
    predictedAt: NOW,
    outcome: connected ? 'CONNECTED' : 'MISSED',
    predictedSuccessProbability: assessment.successProbability,
    risk: assessment.risk,
    dataConfidence: assessment.dataConfidence,
    fogLevel: assessment.fog.level,
    arrivalErrorMinutes: Math.round((predictedArrivalDelay - actualArrivalDelay) * 100) / 100,
    departureErrorMinutes: Math.round((predictedDepartureDelay - actualDepartureDelay) * 100) / 100,
    scheduledBufferMinutes: scheduledBuffer,
    actualTransferMinutes: Math.round(actualTransfer * 100) / 100,
    complexity,
  });
}

const outDir = path.join(root, 'evaluation');
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `simulated-benchmark.jsonl`);
const header = [
  '# SIMULATED SYNTHETIC BENCHMARK — NOT real railway observations.',
  '# Generated by scripts/generate-simulated-benchmark.mjs for evaluation-pipeline validation only.',
  '# Do not report these scores as measured real-world accuracy.',
  `# seed=${SEED} records=${N} generated=${new Date().toISOString()}`,
];
await writeFile(outFile, `${header.concat(records.map((r) => JSON.stringify(r))).join('\n')}\n`, 'utf8');
console.log(`Wrote ${records.length} simulated records to ${path.relative(root, outFile)}`);
console.log(`Simulated missed rate: ${(records.filter((r) => r.outcome === 'MISSED').length / records.length * 100).toFixed(1)}%`);
