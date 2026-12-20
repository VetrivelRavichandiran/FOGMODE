/**
 * FOG MODE connection intelligence engine.
 *
 * Model (documented in docs/PREDICTION_MODEL.md):
 *   The connection succeeds when  Arrival_A + Transfer <= Departure_B - BoardingCutoff.
 *   Arrival_A, Transfer and Departure_B are treated as independent normal random variables.
 *   Margin M = D - A - T is normal with mean mu and sd sigma = sqrt(sdA^2 + sdD^2 + sdT^2).
 *   P(success) = P(M >= 0) = Phi(mu / sigma).
 *
 * Uncertainty sources are explicit:
 *   - arrival uncertainty: calibrated historical error when enough samples exist,
 *     otherwise a conservative model that grows with reported delay, journey lead time
 *     and "train not started" status;
 *   - departure uncertainty: small when the provider reports live data, larger when
 *     only the timetable is known;
 *   - transfer uncertainty: station complexity, platform change and unknown platforms;
 *   - fog: old information widens uncertainty and lowers confidence.
 *
 * Confidence in the DATA and confidence in the PREDICTION are separate metrics.
 */
import { clamp, normalCdf, probNonNegative, round } from './math.js';
import { estimateTransfer } from './transfer.js';
import type {
  ActionCode,
  ConfidenceBreakdown,
  ConnectionAssessment,
  ConnectionInput,
  EngineFactor,
  RiskLevel,
  RiskPolicy,
  StationComplexity,
  TrainSnapshot,
  VerificationStatus,
} from './types.js';

const MINUTE = 60_000;

export const DEFAULT_POLICY: RiskPolicy = {
  version: '2026.12-1',
  thresholds: { safe: 0.9, watch: 0.72, atRisk: 0.4, critical: 0.03 },
  walkMinutes: { LOW: 5, MEDIUM: 8, HIGH: 14 },
  platformChangeExtraMinutes: 4,
  platformUnknownExtraMinutes: 5,
  boardingCutoffMinutes: 2,
  baseTransferSigmaMinutes: 2.5,
  transferSigmaByComplexity: { LOW: 1, MEDIUM: 2.5, HIGH: 4.5 },
  baseArrivalSigmaMinutes: 6,
  delayUncertaintyFactor: 0.22,
  notStartedSigmaMinutes: 8,
  leadTimeSigmaPerHourMinutes: 1.5,
  maxLeadTimeSigmaMinutes: 15,
  maxArrivalSigmaMinutes: 45,
  baseDepartureSigmaMinutes: 2.5,
  unverifiedDepartureSigmaMinutes: 9,
  minCalibrationSamples: 25,
  minHistoricalTransferSamples: 20,
  staleWarnMinutes: 15,
  staleMaxMinutes: 45,
  staleUnknownMinutes: 120,
  fogWidenMinutes: 14,
  fogSigmaMultiplier: 1.8,
  walkSpeedMetresPerMinute: 60,
  maxMeasuredWalkMetres: 2500,
  accessibilityExtraMinutes: 8,
  accessibilityUnknownExtraMinutes: 5,
  accessibilitySigmaMinutes: 3,
  maxCalibrationBiasMinutes: 20,
  confidenceWeights: { freshness: 0.35, source: 0.15, completeness: 0.2, consistency: 0.15, calibration: 0.15 },
};

export function resolvePolicy(partial?: Partial<RiskPolicy> | null): RiskPolicy {
  if (!partial) return DEFAULT_POLICY;
  return {
    ...DEFAULT_POLICY,
    ...partial,
    thresholds: { ...DEFAULT_POLICY.thresholds, ...(partial.thresholds ?? {}) },
    walkMinutes: { ...DEFAULT_POLICY.walkMinutes, ...(partial.walkMinutes ?? {}) },
    transferSigmaByComplexity: {
      ...DEFAULT_POLICY.transferSigmaByComplexity,
      ...(partial.transferSigmaByComplexity ?? {}),
    },
    confidenceWeights: { ...DEFAULT_POLICY.confidenceWeights, ...(partial.confidenceWeights ?? {}) },
  };
}

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function addMinutes(ms: number, minutes: number): string {
  return new Date(ms + minutes * MINUTE).toISOString();
}

function normalisePlatform(p: string | null | undefined): string | null {
  if (p == null) return null;
  const s = String(p).trim().toUpperCase();
  return s.length ? s : null;
}

/** Extraction of the arrival estimate for the first train. */
function firstArrivalMean(first: TrainSnapshot, policy: RiskPolicy): { ms: number; known: boolean; source: string } | null {
  const actual = parseMs(first.actualArrival);
  if (actual != null) return { ms: actual, known: true, source: 'actual' };
  const predicted = parseMs(first.predictedArrival);
  if (predicted != null) return { ms: predicted, known: false, source: 'predicted' };
  const scheduled = parseMs(first.scheduledArrival);
  if (scheduled != null) {
    const delay = typeof first.delayMinutes === 'number' && Number.isFinite(first.delayMinutes) ? first.delayMinutes : 0;
    return { ms: scheduled + delay * MINUTE, known: false, source: 'scheduled+delay' };
  }
  void policy;
  return null;
}

function secondDepartureMean(second: TrainSnapshot): { ms: number; known: boolean; source: string } | null {
  const actual = parseMs(second.actualDeparture);
  if (actual != null) return { ms: actual, known: true, source: 'actual' };
  const predicted = parseMs(second.predictedDeparture);
  if (predicted != null) return { ms: predicted, known: false, source: 'predicted' };
  const scheduled = parseMs(second.scheduledDeparture);
  if (scheduled != null) {
    const delay = typeof second.delayMinutes === 'number' && Number.isFinite(second.delayMinutes) ? second.delayMinutes : 0;
    return { ms: scheduled + delay * MINUTE, known: false, source: 'scheduled+delay' };
  }
  return null;
}

/** Piece-wise freshness score (1 = just updated, 0 = at/after staleUnknownMinutes). */
export function freshnessScore(ageMinutes: number | null, policy: RiskPolicy): number {
  if (ageMinutes == null) return 0.25;
  if (ageMinutes <= policy.staleWarnMinutes) {
    return 1 - 0.25 * (Math.max(0, ageMinutes) / policy.staleWarnMinutes);
  }
  if (ageMinutes <= policy.staleMaxMinutes) {
    const t = (ageMinutes - policy.staleWarnMinutes) / (policy.staleMaxMinutes - policy.staleWarnMinutes);
    return 0.75 - 0.5 * t;
  }
  if (ageMinutes <= policy.staleUnknownMinutes) {
    const t = (ageMinutes - policy.staleMaxMinutes) / (policy.staleUnknownMinutes - policy.staleMaxMinutes);
    return 0.25 * (1 - t);
  }
  return 0;
}

function sourceScore(s: TrainSnapshot): number {
  const base =
    s.verification === 'verified' ? 1 : s.verification === 'estimated' ? 0.55 : 0.25;
  if (s.providerLive === false) return base * 0.7;
  return base;
}

function verificationOf(s: TrainSnapshot): VerificationStatus {
  return s.verification;
}

interface TrainTiming {
  ageMinutes: number | null;
  missingTimestamp: boolean;
}

function timingOf(s: TrainSnapshot, nowMs: number): TrainTiming {
  const ts = parseMs(s.sourceTimestamp) ?? parseMs(s.retrievedAt);
  const missingTimestamp = parseMs(s.sourceTimestamp) == null;
  if (ts == null) return { ageMinutes: null, missingTimestamp: true };
  return { ageMinutes: Math.max(0, (nowMs - ts) / MINUTE), missingTimestamp };
}

function riskFromProbability(p: number, policy: RiskPolicy): RiskLevel {
  const t = policy.thresholds;
  if (p >= t.safe) return 'SAFE';
  if (p >= t.watch) return 'WATCH';
  if (p >= t.atRisk) return 'AT_RISK';
  return 'CRITICAL';
}

function actionFor(risk: RiskLevel, reasonCode: string): { code: ActionCode; text: string } {
  switch (risk) {
    case 'SAFE':
      return { code: 'STAY_ON_JOURNEY', text: 'Stay on your current journey. Recheck this screen before you reach the interchange.' };
    case 'WATCH':
      return { code: 'MOVE_TO_PLATFORM', text: 'Be ready to move as soon as your train arrives. Keep this screen open and watch for platform updates.' };
    case 'AT_RISK':
      return { code: 'PREPARE_ALTERNATIVE', text: 'Prepare another option now. Move promptly on arrival and check verified alternatives for the next leg.' };
    case 'CRITICAL':
      return { code: 'ACT_NOW', text: 'Act now. Your connection is unlikely to work. Move fast on arrival and review alternatives immediately.' };
    case 'MISSED':
      return { code: 'FIND_NEW_ROUTE', text: 'This connection is not expected to work. Review alternatives and speak to railway staff about the next available service.' };
    default:
      return { code: 'CHECK_INFORMATION', text: 'Live information is not reliable enough to judge this connection. Check the official station display and railway staff before you rely on it.' };
  }
}

function dataQualityFor(confidence: number): 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE' {
  if (confidence >= 80) return 'HIGH';
  if (confidence >= 60) return 'MEDIUM';
  if (confidence >= 35) return 'LOW';
  return 'NONE';
}

function baseSources(input: ConnectionInput, nowMs: number): ConnectionAssessment['sources'] {
  const t1 = timingOf(input.first, nowMs);
  const t2 = timingOf(input.second, nowMs);
  return {
    first: {
      source: input.first.source,
      sourceTimestamp: input.first.sourceTimestamp,
      retrievedAt: input.first.retrievedAt,
      verification: verificationOf(input.first),
      ageMinutes: t1.ageMinutes == null ? null : round(t1.ageMinutes, 1),
    },
    second: {
      source: input.second.source,
      sourceTimestamp: input.second.sourceTimestamp,
      retrievedAt: input.second.retrievedAt,
      verification: verificationOf(input.second),
      ageMinutes: t2.ageMinutes == null ? null : round(t2.ageMinutes, 1),
    },
  };
}

/** Early-exit assessment for UNKNOWN or MISSED outcomes that need no probability. */
function terminalAssessment(args: {
  input: ConnectionInput;
  policy: RiskPolicy;
  nowMs: number;
  risk: 'UNKNOWN' | 'MISSED';
  reasonCode: string;
  summary: string;
  factors: EngineFactor[];
  fogLevel: ConnectionAssessment['fog']['level'];
  fogMessages: string[];
  oldestAge: number | null;
  ages: { first: number | null; second: number | null };
}): ConnectionAssessment {
  const { input, policy, nowMs, risk, reasonCode, summary, factors, fogLevel, fogMessages, oldestAge, ages } = args;
  const action = actionFor(risk, reasonCode);
  return {
    computedAt: new Date(nowMs).toISOString(),
    policyVersion: policy.version,
    risk,
    reasonCode,
    successProbability: risk === 'MISSED' ? 0 : null,
    failureProbability: risk === 'MISSED' ? 1 : null,
    dataConfidence: 0,
    predictionConfidence: 0,
    confidenceBreakdown: { freshness: 0, source: 0, completeness: 0, consistency: 0, calibration: 0 },
    expectedArrival: null,
    arrivalUncertaintyMinutes: null,
    expectedDeparture: null,
    departureUncertaintyMinutes: null,
    connectionDeadline: null,
    requiredInterchangeMinutes: null,
    bufferMinutes: null,
    transferMeanMinutes: null,
    totalSigmaMinutes: null,
    fogMode: fogLevel !== 'CLEAR',
    transferBreakdown: null,
    delayCorrelation: 0,
    fog: {
      active: fogLevel !== 'CLEAR',
      level: fogLevel,
      messages: fogMessages,
      oldestDataAgeMinutes: oldestAge == null ? null : round(oldestAge, 1),
      firstTrainAgeMinutes: ages.first == null ? null : round(ages.first, 1),
      secondTrainAgeMinutes: ages.second == null ? null : round(ages.second, 1),
    },
    action,
    summary,
    factors,
    sources: baseSources(input, nowMs),
    dataQuality: 'NONE',
  };
}

/** Core assessment. Pure function: same input always produces the same output. */
export function assessConnection(input: ConnectionInput): ConnectionAssessment {
  const policy = resolvePolicy(input.policy);
  const nowMs = parseMs(input.now) ?? Date.now();
  const { first, second, interchange } = input;
  const t1 = timingOf(first, nowMs);
  const t2 = timingOf(second, nowMs);
  const ages = { first: t1.ageMinutes, second: t2.ageMinutes };
  const knownAges = [t1.ageMinutes, t2.ageMinutes].filter((a): a is number => a != null);
  const oldestAge = knownAges.length ? Math.max(...knownAges) : null;
  const factors: EngineFactor[] = [];
  const fogMessages: string[] = [];

  const arrivedKnown = parseMs(first.actualArrival) != null;
  const departedKnown = parseMs(second.actualDeparture) != null;

  const effectiveAge = (t: TrainTiming, hasKnownTime: boolean): number => {
    if (hasKnownTime) return 0;
    // A missing update time is never treated as fresh: force at least one minute past the warning threshold.
    if (t.ageMinutes == null) return policy.staleWarnMinutes + 1;
    if (t.missingTimestamp) return Math.max(t.ageMinutes, policy.staleWarnMinutes + 1);
    return t.ageMinutes;
  };
  const ageA = effectiveAge(t1, arrivedKnown);
  const ageD = effectiveAge(t2, departedKnown);
  const maxAge = Math.max(ageA, ageD);

  let fogLevel: ConnectionAssessment['fog']['level'] = 'CLEAR';
  if (maxAge > policy.staleMaxMinutes) fogLevel = 'FOGGED';
  else if (maxAge > policy.staleWarnMinutes) fogLevel = 'HAZY';

  if (t1.missingTimestamp && !arrivedKnown) fogMessages.push('The railway source gave no update time for your first train. FOG MODE treats it as potentially old.');
  if (t2.missingTimestamp && !departedKnown) fogMessages.push('The railway source gave no update time for your connecting train. FOG MODE treats it as potentially old.');
  if (fogLevel === 'HAZY' || fogLevel === 'FOGGED') {
    fogMessages.push('Your latest railway update is outdated. Your connection status may have changed.');
  }

  // --- Hard service outcomes -------------------------------------------------
  if (first.status === 'CANCELLED') {
    factors.push({ code: 'FIRST_TRAIN_CANCELLED', label: 'Incoming train cancelled', impact: 'negative', detail: `${first.trainNumber} is reported as cancelled by ${first.source}.` });
    return terminalAssessment({
      input, policy, nowMs, risk: 'MISSED', reasonCode: 'FIRST_TRAIN_CANCELLED',
      summary: `Train ${first.trainNumber} is cancelled, so this connection cannot be made as planned.`,
      factors, fogLevel, fogMessages, oldestAge, ages,
    });
  }
  if (second.status === 'CANCELLED') {
    factors.push({ code: 'CONNECTING_TRAIN_CANCELLED', label: 'Connecting train cancelled', impact: 'negative', detail: `${second.trainNumber} is reported as cancelled by ${second.source}.` });
    return terminalAssessment({
      input, policy, nowMs, risk: 'MISSED', reasonCode: 'CONNECTING_TRAIN_CANCELLED',
      summary: `Connecting train ${second.trainNumber} is cancelled. You need a different onward service.`,
      factors, fogLevel, fogMessages, oldestAge, ages,
    });
  }
  if (first.status === 'DIVERTED') {
    factors.push({ code: 'FIRST_TRAIN_DIVERTED', label: 'Incoming train diverted', impact: 'negative', detail: `${first.trainNumber} is reported as diverted and may not serve ${interchange.code}.` });
    return terminalAssessment({
      input, policy, nowMs, risk: 'UNKNOWN', reasonCode: 'FIRST_TRAIN_DIVERTED',
      summary: `Train ${first.trainNumber} is diverted. FOG MODE cannot confirm that it will reach ${interchange.code}.`,
      factors, fogLevel: 'FOGGED', fogMessages: [...fogMessages, 'A diverted train may not serve your interchange. Verify with railway staff.'], oldestAge, ages,
    });
  }

  // --- Required data ---------------------------------------------------------
  const arr = firstArrivalMean(first, policy);
  const dep = secondDepartureMean(second);
  if (!arr || !dep) {
    if (!arr) factors.push({ code: 'MISSING_ARRIVAL', label: 'Arrival time missing', impact: 'negative', detail: `No scheduled, predicted or actual arrival time for ${first.trainNumber} at ${interchange.code}.` });
    if (!dep) factors.push({ code: 'MISSING_DEPARTURE', label: 'Departure time missing', impact: 'negative', detail: `No scheduled, predicted or actual departure time for ${second.trainNumber} from ${interchange.code}.` });
    return terminalAssessment({
      input, policy, nowMs, risk: 'UNKNOWN', reasonCode: !arr ? 'MISSING_ARRIVAL_DATA' : 'MISSING_DEPARTURE_DATA',
      summary: 'FOG MODE does not have enough railway information to judge this connection.',
      factors, fogLevel, fogMessages, oldestAge, ages,
    });
  }

  if (!arrivedKnown && !departedKnown && maxAge > policy.staleUnknownMinutes) {
    factors.push({ code: 'DATA_TOO_STALE', label: 'Information too old', impact: 'negative', detail: `The newest railway update is ${Math.round(maxAge)} minutes old. FOG MODE does not produce a probability from data this old.` });
    return terminalAssessment({
      input, policy, nowMs, risk: 'UNKNOWN', reasonCode: 'DATA_TOO_STALE',
      summary: 'Live information is too old to judge this connection. Check official station displays.',
      factors, fogLevel: 'BLIND', fogMessages: [...fogMessages, 'No usable railway update is available. FOG MODE has stopped estimating until fresh data arrives.'], oldestAge, ages,
    });
  }

  // --- Transfer requirement --------------------------------------------------
  const transferEstimate = estimateTransfer({
    platformFirst: first.platform,
    platformSecond: second.platform,
    interchange,
    policy,
    historicalTransfer: input.historicalTransfer,
    transferExtraMinutes: input.transferExtraMinutes,
    firstTrainNumber: first.trainNumber,
    secondTrainNumber: second.trainNumber,
  });
  factors.push(...transferEstimate.factors);
  fogMessages.push(...transferEstimate.fogMessages);
  const pA = normalisePlatform(first.platform);
  const pB = normalisePlatform(second.platform);
  const transferMean = transferEstimate.meanMinutes;
  const transferSigma = transferEstimate.sigmaMinutes;

  // --- Calibration flags and bias correction --------------------------------
  const cal = input.calibration;
  const calibratedA = !arrivedKnown && cal != null && (cal.samples ?? 0) >= policy.minCalibrationSamples && typeof cal.firstArrivalErrorSdMinutes === 'number' && cal.firstArrivalErrorSdMinutes > 0;
  const calibratedD = !departedKnown && cal != null && (cal.samples ?? 0) >= policy.minCalibrationSamples && typeof cal.secondDepartureErrorSdMinutes === 'number' && cal.secondDepartureErrorSdMinutes > 0;
  const biasOf = (value: number | null | undefined, calibrated: boolean): number => {
    if (!calibrated || typeof value !== 'number' || !Number.isFinite(value)) return 0;
    return clamp(value, -policy.maxCalibrationBiasMinutes, policy.maxCalibrationBiasMinutes);
  };
  // error = predicted - actual, so expected actual = predicted - bias.
  const biasA = biasOf(cal?.firstArrivalBiasMinutes, calibratedA);
  const biasD = biasOf(cal?.secondDepartureBiasMinutes, calibratedD);
  const arrMs = arr.ms - biasA * MINUTE;
  const depMs = dep.ms - biasD * MINUTE;

  // --- Departure check: has the connecting train already gone? ---------------
  const departed = nowMs >= depMs;
  if (departed) {
    if (!arrivedKnown) {
      if (fogLevel !== 'CLEAR') {
        // The last report is old and the connecting train is not reported as departed.
        // Never confirm a missed connection from stale information.
        factors.push({ code: 'STALE_AFTER_DEPARTURE', label: 'Cannot confirm the connection yet', impact: 'negative', detail: `${second.trainNumber} was expected to leave ${interchange.code} at ${new Date(depMs).toISOString()}, but the newest railway update is ${Math.round(maxAge)} minutes old and ${first.trainNumber} has not been confirmed as arrived.` });
        return terminalAssessment({
          input, policy, nowMs, risk: 'UNKNOWN', reasonCode: 'STALE_AFTER_DEPARTURE',
          summary: 'The connecting train may have left, but the railway information is too old to confirm it. Check official station displays or ask railway staff now.',
          factors, fogLevel: 'FOGGED', fogMessages: [...fogMessages, 'FOG MODE will not confirm a missed connection from outdated information.'], oldestAge, ages,
        });
      }
      factors.push({ code: 'CONNECTING_TRAIN_DEPARTED', label: 'Connecting train has departed', impact: 'negative', detail: `${second.trainNumber} was due to leave at ${new Date(depMs).toISOString()}, and ${first.trainNumber} has not been reported as arrived.` });
      return terminalAssessment({
        input, policy, nowMs, risk: 'MISSED', reasonCode: 'CONNECTING_TRAIN_DEPARTED',
        summary: `Connecting train ${second.trainNumber} has already departed ${interchange.code}. This connection is missed.`,
        factors, fogLevel, fogMessages, oldestAge, ages,
      });
    }
    const deterministicFeasible = arrMs + transferMean * MINUTE <= depMs;
    if (!deterministicFeasible) {
      factors.push({ code: 'ARRIVED_TOO_LATE', label: 'Arrived after departure', impact: 'negative', detail: `${first.trainNumber} arrived at ${new Date(arrMs).toISOString()} but ${second.trainNumber} departed at ${new Date(depMs).toISOString()}.` });
      return terminalAssessment({
        input, policy, nowMs, risk: 'MISSED', reasonCode: 'ARRIVED_TOO_LATE',
        summary: `Train ${first.trainNumber} arrived too late for ${second.trainNumber}. This connection is missed.`,
        factors, fogLevel, fogMessages, oldestAge, ages,
      });
    }
  }

  // --- Uncertainties ---------------------------------------------------------
  let sigmaA: number;
  if (arrivedKnown) {
    sigmaA = 0.25;
  } else if (calibratedA) {
    sigmaA = cal!.firstArrivalErrorSdMinutes!;
    factors.push({ code: 'CALIBRATED_ARRIVAL', label: 'Calibrated arrival uncertainty', impact: 'neutral', detail: `Arrival uncertainty uses ${cal!.samples} historical prediction errors (sd ${round(sigmaA, 1)} min).` });
    if (biasA !== 0) {
      factors.push({ code: 'CALIBRATED_BIAS', label: 'Calibrated arrival bias corrected', impact: 'neutral', detail: `Historical arrival predictions for ${first.trainNumber} were on average ${biasA > 0 ? 'late' : 'early'} by ${round(Math.abs(biasA), 1)} min. Expected arrival was shifted by ${round(-biasA, 1)} min.` });
    }
  } else {
    const delay = Math.max(0, first.delayMinutes ?? 0);
    const leadHours = Math.max(0, (arrMs - nowMs) / (60 * MINUTE));
    const leadExtra = Math.min(policy.maxLeadTimeSigmaMinutes, leadHours * policy.leadTimeSigmaPerHourMinutes);
    const notStartedExtra = first.status === 'NOT_STARTED' ? policy.notStartedSigmaMinutes : 0;
    sigmaA = Math.min(policy.maxArrivalSigmaMinutes, policy.baseArrivalSigmaMinutes + policy.delayUncertaintyFactor * delay + leadExtra + notStartedExtra);
    if (first.status === 'NOT_STARTED') {
      factors.push({ code: 'NOT_STARTED', label: 'Incoming train has not started', impact: 'negative', detail: `No live running data exists yet for ${first.trainNumber}. Uncertainty is widened by ${policy.notStartedSigmaMinutes} minutes.` });
    }
    if (delay > 0) {
      factors.push({ code: 'ARRIVAL_DELAY', label: `Incoming train delayed ${Math.round(delay)} min`, impact: 'negative', detail: `The reported delay increases arrival uncertainty (${round(sigmaA, 1)} min sd).` });
    }
  }

  let sigmaD: number;
  if (departedKnown) {
    sigmaD = 0.25;
  } else if (calibratedD) {
    sigmaD = cal!.secondDepartureErrorSdMinutes!;
    if (biasD !== 0) {
      factors.push({ code: 'CALIBRATED_BIAS', label: 'Calibrated departure bias corrected', impact: 'neutral', detail: `Historical departure predictions for ${second.trainNumber} were on average ${biasD > 0 ? 'late' : 'early'} by ${round(Math.abs(biasD), 1)} min. Expected departure was shifted by ${round(-biasD, 1)} min.` });
    }
  } else {
    const live = second.verification === 'verified' && second.providerLive !== false && second.status !== 'NOT_STARTED';
    const delay = Math.abs(second.delayMinutes ?? 0);
    sigmaD = policy.baseDepartureSigmaMinutes + delay * 0.15 + (live ? 0 : policy.unverifiedDepartureSigmaMinutes);
    if (!live) {
      factors.push({ code: 'DEPARTURE_NOT_LIVE', label: 'Connecting train status is not live', impact: 'negative', detail: `Departure of ${second.trainNumber} is based on schedule or unverified data. Uncertainty is widened by ${policy.unverifiedDepartureSigmaMinutes} minutes.` });
    }
  }

  // --- Fog: widen uncertainty for old information ----------------------------
  type FogInfo = { fresh: number; level: 'CLEAR' | 'HAZY' | 'FOGGED'; penalty: number };
  const fogOf = (age: number, known: boolean, tsMissing: boolean): FogInfo => {
    if (known) return { fresh: 1, level: 'CLEAR', penalty: 0 };
    const fresh = freshnessScore(tsMissing ? Math.max(age, policy.staleWarnMinutes) + 1 : age, policy);
    const penalty = clamp(1 - fresh / 0.75, 0, 1);
    const level = age > policy.staleMaxMinutes ? 'FOGGED' : age > policy.staleWarnMinutes || tsMissing ? 'HAZY' : 'CLEAR';
    return { fresh, level, penalty };
  };
  const fogA = fogOf(ageA, arrivedKnown, t1.missingTimestamp);
  const fogD = fogOf(ageD, departedKnown, t2.missingTimestamp);

  if (!arrivedKnown) sigmaA = sigmaA * (1 + (policy.fogSigmaMultiplier - 1) * fogA.penalty) + policy.fogWidenMinutes * fogA.penalty;
  if (!departedKnown) sigmaD = sigmaD * (1 + (policy.fogSigmaMultiplier - 1) * fogD.penalty) + policy.fogWidenMinutes * fogD.penalty;
  const maxFogPenalty = Math.max(fogA.penalty, fogD.penalty);
  const sigmaT = transferSigma * (1 + 0.3 * maxFogPenalty);

  if (fogLevel === 'FOGGED') {
    factors.push({ code: 'FOG_WIDENED', label: 'Fog mode active', impact: 'negative', detail: `The newest railway update is ${Math.round(maxAge)} minutes old. Prediction uncertainty was widened by up to ${policy.fogWidenMinutes} minutes.` });
  } else if (fogLevel === 'HAZY') {
    factors.push({ code: 'FOG_HAZY', label: 'Data is getting old', impact: 'negative', detail: `The newest railway update is ${Math.round(maxAge)} minutes old. Prediction uncertainty was widened.` });
  }

  // --- Probability -----------------------------------------------------------
  // M = D - A - T. With correlation rho between the arrival and departure errors:
  //   Var(M) = sigma_A^2 + sigma_D^2 + sigma_T^2 - 2 * rho * sigma_A * sigma_D
  const marginMean = depMs - arrMs - transferMean * MINUTE; // minutes if divided by MINUTE
  const muMinutes = marginMean / MINUTE;
  const rhoRaw = input.arrivalDepartureCorrelation ?? 0;
  const rho = Number.isFinite(rhoRaw) ? clamp(rhoRaw, -0.95, 0.95) : 0;
  const variance = sigmaA * sigmaA + sigmaD * sigmaD + sigmaT * sigmaT - 2 * rho * sigmaA * sigmaD;
  const varianceFloor = Math.max(0.0625, sigmaT * sigmaT);
  const totalSigma = Math.sqrt(Math.max(variance, varianceFloor));
  if (Math.abs(rho) > 0.05) {
    factors.push({ code: 'DELAY_CORRELATION', label: 'Correlated train delays', impact: 'neutral', detail: `Arrival and departure delays are modelled with correlation ${round(rho, 2)}. The margin variance is adjusted so the probability is not double-counted.` });
  }
  const pSuccess = probNonNegative(muMinutes, totalSigma);
  const pFailure = 1 - pSuccess;

  // --- Confidence (data) -----------------------------------------------------
  const fresh = Math.min(fogA.fresh, fogD.fresh);
  const src = (sourceScore(first) + sourceScore(second)) / 2;
  const completeness =
    0.4 * ((pA ? 0.5 : 0) + (pB ? 0.5 : 0)) +
    0.3 * (parseMs(first.predictedArrival) != null || arrivedKnown ? 1 : 0.4) +
    0.3 * (parseMs(second.predictedDeparture) != null || departedKnown ? 1 : 0.3);

  const conflicts = input.conflicts ?? [];
  let consistency = 1;
  if (conflicts.length) consistency -= Math.min(0.6, conflicts.length * 0.2);
  const consistencyNotes: string[] = [];
  // delayMinutes vs (predicted - scheduled) self-consistency
  const depSched = parseMs(second.scheduledDeparture);
  const depPred = parseMs(second.predictedDeparture);
  if (depSched != null && depPred != null && typeof second.delayMinutes === 'number') {
    const implied = (depPred - depSched) / MINUTE;
    if (Math.abs(implied - second.delayMinutes) > 10) {
      consistency -= 0.25;
      consistencyNotes.push(`Reported delay (${Math.round(second.delayMinutes)} min) disagrees with predicted departure shift (${Math.round(implied)} min).`);
    }
  }
  if (typeof first.delayMinutes === 'number' && first.delayMinutes < 0) consistency -= 0.15;
  consistency = clamp(consistency, 0, 1);
  for (const c of conflicts) factors.push({ code: 'PROVIDER_CONFLICT', label: 'Provider disagreement', impact: 'negative', detail: c });
  for (const c of consistencyNotes) factors.push({ code: 'INTERNAL_INCONSISTENCY', label: 'Inconsistent record', impact: 'negative', detail: c });

  const calibrationScore = calibratedA || calibratedD ? 1 : 0.45;
  if (!calibratedA && !calibratedD) {
    factors.push({ code: 'CONSERVATIVE_MODEL', label: 'Conservative uncertainty model', impact: 'neutral', detail: 'Not enough historical prediction errors are available, so a documented conservative model is used.' });
  }
  const w = policy.confidenceWeights;
  const breakdown: ConfidenceBreakdown = {
    freshness: round(fresh, 3),
    source: round(src, 3),
    completeness: round(completeness, 3),
    consistency: round(consistency, 3),
    calibration: round(calibrationScore, 3),
  };
  let dataConfidence = 100 * (w.freshness * fresh + w.source * src + w.completeness * completeness + w.consistency * consistency + w.calibration * calibrationScore);
  if (fogLevel === 'FOGGED') dataConfidence = Math.min(dataConfidence, 45);
  if (conflicts.length || consistencyNotes.length) dataConfidence = Math.min(dataConfidence, 65);
  dataConfidence = clamp(dataConfidence, 0, 100);
  const predictionConfidence = clamp(dataConfidence * (1 / (1 + totalSigma / 25)), 0, 100);

  // --- Risk ------------------------------------------------------------------
  let risk: RiskLevel = riskFromProbability(pSuccess, policy);
  let reasonCode = 'PROBABILITY_BAND';
  if (departed && risk === 'SAFE' && fogLevel !== 'FOGGED') {
    reasonCode = 'CONNECTING_TRAIN_DEPARTED_IN_TIME';
  }
  // A SAFE label needs reasonably fresh information. Old data cannot support a safe call.
  if (fogLevel === 'FOGGED' && risk === 'SAFE') {
    risk = 'WATCH';
    reasonCode = 'FOGGED_DATA_NOT_SAFE';
    factors.push({ code: 'FOGGED_SAFE_DOWNGRADE', label: 'Safe status withheld in fog', impact: 'negative', detail: `The model probability is about ${Math.round(pSuccess * 100)}%, but the newest railway update is ${Math.round(maxAge)} minutes old. FOG MODE does not label the connection SAFE from fogged data.` });
  }

  const expectedArrival = new Date(arrMs).toISOString();
  const expectedDeparture = new Date(depMs).toISOString();
  const bufferMinutes = round(muMinutes, 1);
  const deadlineMs = depMs - transferMean * MINUTE;

  let summary = summaryFor(risk, {
    first: first.trainNumber,
    second: second.trainNumber,
    station: interchange.code,
    pSuccess,
    buffer: bufferMinutes,
    fog: fogLevel,
    departed,
  });
  if (reasonCode === 'FOGGED_DATA_NOT_SAFE') {
    summary = `The railway update is too old to call this connection safe (model estimate about ${Math.round(pSuccess * 100)}%). Treat it as needing attention and check official displays.`;
  }

  const action = actionFor(risk, reasonCode);
  const dataQuality = dataQualityFor(dataConfidence);

  return {
    computedAt: new Date(nowMs).toISOString(),
    policyVersion: policy.version,
    risk,
    reasonCode,
    successProbability: round(pSuccess, 4),
    failureProbability: round(pFailure, 4),
    dataConfidence: round(dataConfidence, 1),
    predictionConfidence: round(predictionConfidence, 1),
    confidenceBreakdown: breakdown,
    expectedArrival,
    arrivalUncertaintyMinutes: round(sigmaA, 2),
    expectedDeparture,
    departureUncertaintyMinutes: round(sigmaD, 2),
    connectionDeadline: new Date(deadlineMs).toISOString(),
    requiredInterchangeMinutes: round(transferMean, 1),
    bufferMinutes,
    transferMeanMinutes: round(transferMean, 1),
    totalSigmaMinutes: round(totalSigma, 2),
    fogMode: fogLevel !== 'CLEAR',
    transferBreakdown: transferEstimate.breakdown,
    delayCorrelation: round(rho, 2),
    fog: {
      active: fogLevel !== 'CLEAR',
      level: fogLevel,
      messages: fogMessages,
      oldestDataAgeMinutes: oldestAge == null ? null : round(oldestAge, 1),
      firstTrainAgeMinutes: ages.first == null ? null : round(ages.first, 1),
      secondTrainAgeMinutes: ages.second == null ? null : round(ages.second, 1),
    },
    action,
    summary,
    factors,
    sources: baseSources(input, nowMs),
    dataQuality,
  };
}

function summaryFor(
  risk: RiskLevel,
  x: { first: string; second: string; station: string; pSuccess: number; buffer: number; fog: string; departed: boolean },
): string {
  const pct = Math.round(x.pSuccess * 100);
  switch (risk) {
    case 'SAFE':
      return x.departed
        ? `Train ${x.first} arrived in time for ${x.second}. This connection should have worked.`
        : `Train ${x.first} should reach ${x.station} in time for ${x.second} (about ${pct}% chance).`;
    case 'WATCH':
      return `Your margin at ${x.station} is getting tight (about ${pct}% chance). Stay alert for changes.`;
    case 'AT_RISK':
      return `Train ${x.first} is at risk of missing ${x.second} at ${x.station} (about ${pct}% chance). Prepare another option.`;
    case 'CRITICAL':
      return `This connection is unlikely to work (about ${pct}% chance). Act now and check alternatives.`;
    case 'MISSED':
      return `This connection is not expected to work.`;
    default:
      return `Connection status is unknown.`;
  }
}

/** Remaining transfer buffer in minutes from "now" (negative = already late). */
export function remainingBufferMinutes(a: ConnectionAssessment, nowIso: string): number | null {
  const dep = parseMs(a.expectedDeparture);
  const now = parseMs(nowIso);
  if (dep == null || now == null || a.requiredInterchangeMinutes == null) return null;
  return round((dep - now) / MINUTE - a.requiredInterchangeMinutes, 1);
}

export { normalCdf };
