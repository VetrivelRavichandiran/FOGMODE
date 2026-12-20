/**
 * What-if analysis. Builds a hypothetical copy of a ConnectionInput.
 * It never mutates the caller's input and never touches stored journey state.
 */
import { resolvePolicy } from './engine.js';
import type { ConnectionInput, TrainSnapshot } from './types.js';

export interface WhatIfScenario {
  /** Extra minutes of delay for the incoming (first) train. */
  firstExtraDelayMinutes?: number;
  /** Extra minutes of delay for the connecting (second) train. */
  secondExtraDelayMinutes?: number;
  /** Extra minutes needed to change platforms / walk. */
  extraTransferMinutes?: number;
  /** Assume the platforms differ, even if they are currently reported equal. */
  forcePlatformChange?: boolean;
}

export const WHAT_IF_LIMITS = { maxDelayMinutes: 720, maxTransferExtraMinutes: 180 };

function shift(value: string | null | undefined, minutes: number): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + minutes * 60_000).toISOString();
}

function shiftTrain(train: TrainSnapshot, extraDelay: number, nowIso: string): TrainSnapshot {
  if (extraDelay === 0) return { ...train };
  const next: TrainSnapshot = { ...train, retrievedAt: nowIso, sourceTimestamp: nowIso };
  if (train.actualArrival) {
    // Hypothetical: pretend the actual arrival is unknown and the arrival slips.
    next.actualArrival = null;
    next.predictedArrival = shift(train.actualArrival, extraDelay);
  } else if (train.predictedArrival) {
    next.predictedArrival = shift(train.predictedArrival, extraDelay);
  }
  if (train.actualDeparture) {
    next.actualDeparture = null;
    next.predictedDeparture = shift(train.actualDeparture, extraDelay);
  } else if (train.predictedDeparture) {
    next.predictedDeparture = shift(train.predictedDeparture, extraDelay);
  }
  next.delayMinutes = (train.delayMinutes ?? 0) + extraDelay;
  return next;
}

export function applyWhatIf(base: ConnectionInput, scenario: WhatIfScenario, nowIso?: string): ConnectionInput {
  const policy = resolvePolicy(base.policy);
  const bound = (v: number | undefined, max: number): number => {
    if (v == null || !Number.isFinite(v)) return 0;
    return Math.max(0, Math.min(max, Math.round(v)));
  };
  const d1 = bound(scenario.firstExtraDelayMinutes, WHAT_IF_LIMITS.maxDelayMinutes);
  const d2 = bound(scenario.secondExtraDelayMinutes, WHAT_IF_LIMITS.maxDelayMinutes);
  const xt = bound(scenario.extraTransferMinutes, WHAT_IF_LIMITS.maxTransferExtraMinutes);
  const now = nowIso ?? base.now;

  const first = shiftTrain(base.first, d1, now);
  const second = shiftTrain(base.second, d2, now);

  if (scenario.forcePlatformChange) {
    const a = first.platform?.trim().toUpperCase() ?? null;
    const b = second.platform?.trim().toUpperCase() ?? null;
    if (a && b && a === b) {
      second.platform = `${b}-ALT`;
    } else if (a && !b) {
      second.platform = 'HYPOTHETICAL';
    } else if (!a && b) {
      first.platform = 'HYPOTHETICAL';
    } else if (!a && !b) {
      // Both unknown: unknown-platform extra already applies; make them differ conceptually.
      first.platform = 'HYP-A';
      second.platform = 'HYP-B';
    }
  }

  return {
    ...base,
    now,
    first,
    second,
    transferExtraMinutes: (base.transferExtraMinutes ?? 0) + xt,
    policy: { ...policy, ...(base.policy ?? {}) },
    // A hypothetical change is not real data; keep the real sources/ages untouched.
  };
}
