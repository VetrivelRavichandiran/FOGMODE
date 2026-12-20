/**
 * Alternative journey ranking.
 * Candidates must come from a real provider search (never invented). Ranking is a pure function.
 * Each candidate is assessed with the same connection engine as the actual journey.
 */
import { assessConnection, resolvePolicy } from './engine.js';
import { clamp, round } from './math.js';
import type { ConnectionInput, RiskLevel, TrainSnapshot, VerificationStatus } from './types.js';

export interface AlternativeCandidate {
  trainNumber: string;
  trainName: string;
  /** Expected departure at the interchange (ISO 8601). */
  departureIso: string;
  scheduledDepartureIso?: string | null;
  /** Expected arrival at the final destination (ISO 8601). */
  arrivalIso: string | null;
  durationMinutes?: number | null;
  liveDelayMinutes?: number | null;
  source: string;
  retrievedAt: string;
  verification?: VerificationStatus;
  providerLive?: boolean;
}

export interface AlternativeOption {
  rank: number;
  trainNumber: string;
  trainName: string;
  departure: string;
  arrival: string | null;
  durationMinutes: number | null;
  successProbability: number | null;
  risk: RiskLevel;
  dataConfidence: number;
  bufferMinutes: number | null;
  rankingScore: number;
  recommended: boolean;
  verified: boolean;
  explanation: string[];
}

export interface RejectedAlternative {
  trainNumber: string;
  reason: string;
}

export interface RankAlternativesArgs {
  base: ConnectionInput;
  /** The connecting train on the current journey (excluded from results). */
  currentConnectingTrainNumber: string;
  candidates: AlternativeCandidate[];
  /** Arrival at the final destination on the current journey, if known. */
  originalArrivalIso?: string | null;
  now?: string;
  minProbability?: number;
  maxResults?: number;
  policy?: ConnectionInput['policy'];
}

export interface RankAlternativesResult {
  options: AlternativeOption[];
  rejected: RejectedAlternative[];
}

function parse(v: string | null | undefined): number | null {
  if (!v) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

const MINUTE = 60_000;

export function rankAlternatives(args: RankAlternativesArgs): RankAlternativesResult {
  const nowIso = args.now ?? args.base.now;
  const nowMs = parse(nowIso) ?? Date.now();
  const policy = resolvePolicy(args.policy ?? args.base.policy);
  const minProbability = args.minProbability ?? 0.5;
  const maxResults = args.maxResults ?? 5;
  const originalArrivalMs = parse(args.originalArrivalIso);
  const options: AlternativeOption[] = [];
  const rejected: RejectedAlternative[] = [];
  const seen = new Set<string>();
  const currentKey = args.currentConnectingTrainNumber.trim();

  for (const c of args.candidates) {
    const trainNumber = c.trainNumber.trim();
    if (!trainNumber) { rejected.push({ trainNumber: '(empty)', reason: 'INVALID_TRAIN' }); continue; }
    if (seen.has(trainNumber)) continue;
    seen.add(trainNumber);
    if (trainNumber === currentKey) { rejected.push({ trainNumber, reason: 'CURRENT_SERVICE' }); continue; }
    const depMs = parse(c.departureIso);
    const arrMs = parse(c.arrivalIso);
    if (depMs == null) { rejected.push({ trainNumber, reason: 'MISSING_DEPARTURE' }); continue; }
    if (arrMs == null) { rejected.push({ trainNumber, reason: 'MISSING_DESTINATION_ARRIVAL' }); continue; }
    if (depMs <= nowMs + 2 * MINUTE) { rejected.push({ trainNumber, reason: 'ALREADY_DEPARTED' }); continue; }
    if (arrMs <= depMs) { rejected.push({ trainNumber, reason: 'INVALID_TIMES' }); continue; }

    const retrievedMs = parse(c.retrievedAt);
    const verification: VerificationStatus = c.verification ?? 'unverified';
    const live = verification === 'verified' && c.providerLive !== false && c.liveDelayMinutes != null;
    const second: TrainSnapshot = {
      trainNumber,
      trainName: c.trainName,
      source: c.source,
      sourceTimestamp: c.retrievedAt,
      retrievedAt: c.retrievedAt,
      scheduledDeparture: c.scheduledDepartureIso ?? c.departureIso,
      predictedDeparture: c.departureIso,
      delayMinutes: c.liveDelayMinutes ?? 0,
      platform: null,
      status: 'NOT_STARTED',
      verification,
      providerLive: live,
      positionQuality: 'none',
    };

    const assessment = assessConnection({
      ...args.base,
      now: nowIso,
      second,
      transferExtraMinutes: args.base.transferExtraMinutes ?? 0,
      policy,
      // A timetable-based alternative has no live platform yet; keep the same base transfer model.
    });

    if (assessment.risk === 'UNKNOWN' || assessment.successProbability == null) {
      rejected.push({ trainNumber, reason: 'ASSESSMENT_UNKNOWN' });
      continue;
    }
    if (assessment.successProbability < minProbability) {
      rejected.push({ trainNumber, reason: 'LOW_CONNECTION_PROBABILITY' });
      continue;
    }

    const p = assessment.successProbability;
    const verificationWeight = verification === 'verified' ? 1 : verification === 'estimated' ? 0.6 : 0.3;
    const arrivalScore =
      originalArrivalMs != null && arrMs != null
        ? 1 - clamp((arrMs - originalArrivalMs) / MINUTE / 360, 0, 1)
        : 0.5;
    // Freshness of the alternative search result itself.
    const ageMin = retrievedMs != null ? Math.max(0, (nowMs - retrievedMs) / MINUTE) : policy.staleWarnMinutes;
    const freshScore = ageMin <= policy.staleWarnMinutes ? 1 : ageMin <= policy.staleMaxMinutes ? 0.5 : 0.2;
    const score = 0.55 * p + 0.2 * (assessment.dataConfidence / 100) + 0.1 * verificationWeight + 0.15 * arrivalScore - 0.05 * (1 - freshScore);

    const explanation: string[] = [];
    explanation.push(`Departs ${args.base.interchange.code} later than your current connecting train, giving an estimated ${Math.round(p * 100)}% chance to make the connection.`);
    if (assessment.bufferMinutes != null) {
      explanation.push(`Expected buffer after the required ${assessment.requiredInterchangeMinutes} minute interchange: ${assessment.bufferMinutes > 0 ? '+' : ''}${assessment.bufferMinutes} minutes.`);
    }
    explanation.push(`Reaches your destination at ${new Date(arrMs).toISOString()}${c.durationMinutes != null ? ` (${Math.round(c.durationMinutes)} minute ride)` : ''}.`);
    if (originalArrivalMs != null) {
      const delta = Math.round((arrMs - originalArrivalMs) / MINUTE);
      explanation.push(delta <= 0 ? 'Arrives at or before your original planned arrival time.' : `Arrives about ${delta} minutes later than your original planned arrival.`);
    }
    if (!live) explanation.push('Departure comes from the timetable. Live status for this service is not verified.');
    if (assessment.fogMode) explanation.push('Data for this option is getting old, so the chance is less certain.');

    options.push({
      rank: 0,
      trainNumber,
      trainName: c.trainName,
      departure: new Date(depMs).toISOString(),
      arrival: new Date(arrMs).toISOString(),
      durationMinutes: c.durationMinutes ?? Math.round((arrMs - depMs) / MINUTE),
      successProbability: p,
      risk: assessment.risk,
      dataConfidence: assessment.dataConfidence,
      bufferMinutes: assessment.bufferMinutes,
      rankingScore: round(score, 4),
      recommended: false,
      verified: verification === 'verified' && assessment.dataConfidence >= 50,
      explanation,
    });
  }

  options.sort((a, b) => b.rankingScore - a.rankingScore || a.departure.localeCompare(b.departure));
  const limited = options.slice(0, maxResults).map((o, i) => ({
    ...o,
    rank: i + 1,
    recommended: i === 0 && (o.successProbability ?? 0) >= 0.75,
  }));
  return { options: limited, rejected };
}
