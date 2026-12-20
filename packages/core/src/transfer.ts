/**
 * Station transfer intelligence.
 *
 * Builds the required interchange time from explicit, labelled components:
 *  - measured: observed transfer times or an authorised station dataset (walk time,
 *    platform-to-platform time, step-free status);
 *  - estimated: documented policy values (walk time by complexity, platform change
 *    allowance, boarding cut-off, walking speed applied to a measured distance);
 *  - unavailable: information the railway source did not publish (for example a
 *    platform number). An allowance is added and labelled as unavailable, never
 *    presented as a measurement.
 *
 * The function is pure and deterministic. It never invents a measured value.
 */
import { clamp, round } from './math.js';
import type {
  EngineFactor,
  HistoricalTransfer,
  InterchangeContext,
  PlatformTransferTime,
  RiskPolicy,
  TransferBasis,
  TransferBreakdown,
  TransferComponent,
} from './types.js';

export interface TransferEstimateInput {
  platformFirst: string | null | undefined;
  platformSecond: string | null | undefined;
  interchange: InterchangeContext;
  policy: RiskPolicy;
  historicalTransfer?: HistoricalTransfer | null;
  transferExtraMinutes?: number;
  firstTrainNumber: string;
  secondTrainNumber: string;
}

export interface TransferEstimate {
  meanMinutes: number;
  sigmaMinutes: number;
  breakdown: TransferBreakdown;
  factors: EngineFactor[];
  fogMessages: string[];
}

function normPlatform(p: string | null | undefined): string | null {
  if (p == null) return null;
  const s = String(p).trim().toUpperCase();
  return s.length ? s : null;
}

function finitePositive(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function platformEntry(
  list: PlatformTransferTime[] | null | undefined,
  from: string,
  to: string,
): PlatformTransferTime | null {
  if (!Array.isArray(list)) return null;
  const hit = list.find(
    (p) =>
      typeof p?.from === 'string' &&
      typeof p?.to === 'string' &&
      p.from.trim().toUpperCase() === from &&
      p.to.trim().toUpperCase() === to &&
      typeof p.minutes === 'number' &&
      Number.isFinite(p.minutes) &&
      p.minutes >= 0 &&
      p.minutes <= 90,
  );
  return hit ?? null;
}

export function estimateTransfer(input: TransferEstimateInput): TransferEstimate {
  const { interchange, policy } = input;
  const components: TransferComponent[] = [];
  const factors: EngineFactor[] = [];
  const fogMessages: string[] = [];
  const complexity = interchange.complexity;
  const complexitySigma = policy.transferSigmaByComplexity[complexity] ?? policy.transferSigmaByComplexity.MEDIUM;

  // --- Base walking / observed transfer time --------------------------------
  let baseMean: number;
  let baseSd: number;
  let baseBasis: TransferBasis = 'estimated';

  const hist = input.historicalTransfer;
  if (hist && hist.samples >= policy.minHistoricalTransferSamples && finitePositive(hist.meanMinutes)) {
    baseMean = hist.meanMinutes;
    baseSd = Math.max(0.5, Number.isFinite(hist.sdMinutes) ? hist.sdMinutes : 0.5);
    baseBasis = 'measured';
    components.push({
      code: 'HISTORICAL',
      label: 'Observed transfer time',
      minutes: round(baseMean, 1),
      basis: 'measured',
      detail: `${hist.samples} observed transfers at ${interchange.code} (mean ${round(hist.meanMinutes, 1)} min, sd ${round(baseSd, 1)} min).`,
    });
    factors.push({
      code: 'HISTORICAL_TRANSFER',
      label: 'Historical transfer time used',
      impact: 'neutral',
      detail: `Transfer model uses ${hist.samples} observed transfers at ${interchange.code} (mean ${round(hist.meanMinutes, 1)} min).`,
    });
  } else if (finitePositive(interchange.measuredWalkMinutes) && interchange.measuredWalkMinutes <= 90) {
    baseMean = interchange.measuredWalkMinutes;
    baseSd = policy.baseTransferSigmaMinutes + complexitySigma;
    baseBasis = 'measured';
    components.push({
      code: 'WALK',
      label: 'Station walk time',
      minutes: round(baseMean, 1),
      basis: 'measured',
      detail: `Measured walk time at ${interchange.code}${interchange.transferSource ? ` (source: ${interchange.transferSource})` : ''}.`,
    });
    factors.push({
      code: 'MEASURED_WALK',
      label: 'Measured station walk time used',
      impact: 'neutral',
      detail: `Walk time at ${interchange.code} comes from station transfer data (${round(baseMean, 1)} min).`,
    });
  } else if (
    finitePositive(interchange.walkingDistanceMetres) &&
    interchange.walkingDistanceMetres <= policy.maxMeasuredWalkMetres
  ) {
    const minutes = clamp(Math.ceil(interchange.walkingDistanceMetres / policy.walkSpeedMetresPerMinute), 1, 90);
    baseMean = minutes;
    baseSd = policy.baseTransferSigmaMinutes + complexitySigma;
    baseBasis = 'estimated';
    components.push({
      code: 'WALK',
      label: 'Station walk time',
      minutes,
      basis: 'estimated',
      detail: `${Math.round(interchange.walkingDistanceMetres)} m walking distance at ${policy.walkSpeedMetresPerMinute} m/min. The distance is measured; the walking speed is an assumption.`,
    });
    factors.push({
      code: 'WALKING_DISTANCE',
      label: 'Station walking distance used',
      impact: 'neutral',
      detail: `Estimated ${minutes} min walk from ${Math.round(interchange.walkingDistanceMetres)} m at ${policy.walkSpeedMetresPerMinute} m/min.`,
    });
  } else {
    baseMean = interchange.minTransferMinutes ?? policy.walkMinutes[complexity];
    baseSd = policy.baseTransferSigmaMinutes + complexitySigma;
    baseBasis = 'estimated';
    components.push({
      code: 'WALK',
      label: 'Station walk time',
      minutes: round(baseMean, 1),
      basis: 'estimated',
      detail: `Documented estimate for a ${complexity.toLowerCase()} complexity station. No measured walking distance is available for ${interchange.code}.`,
    });
  }

  // --- Platform-to-platform transfer ----------------------------------------
  const pA = normPlatform(input.platformFirst);
  const pB = normPlatform(input.platformSecond);
  let platformExtra = 0;
  let unknownExtra = 0;
  let transferSdExtra = 0;
  let platformChange: TransferBreakdown['platformChange'] = 'UNKNOWN';

  if (pA && pB) {
    if (pA === pB) {
      platformChange = 'SAME';
      components.push({
        code: 'PLATFORM',
        label: `Same platform (${pA})`,
        minutes: 0,
        basis: 'estimated',
        detail: `Provider reports both trains at platform ${pA} at ${interchange.code}. Verify on the station display.`,
      });
      factors.push({
        code: 'SAME_PLATFORM',
        label: `Same platform (${pA})`,
        impact: 'positive',
        detail: `Both trains are reported at platform ${pA} at ${interchange.code}.`,
      });
    } else {
      platformChange = 'CHANGED';
      const measured = platformEntry(interchange.platformTransferMinutes, pA, pB);
      if (measured) {
        platformExtra = measured.minutes;
        const basis = measured.basis ?? 'measured';
        components.push({
          code: 'PLATFORM_CHANGE',
          label: `Platform change ${pA} to ${pB}`,
          minutes: round(platformExtra, 1),
          basis,
          detail: `${basis === 'measured' ? 'Measured' : 'Estimated'} platform-to-platform transfer time${measured.source ? ` (source: ${measured.source})` : ''}.`,
        });
        factors.push({
          code: 'PLATFORM_CHANGE',
          label: `Platform change ${pA} to ${pB}`,
          impact: 'negative',
          detail: `You must change from platform ${pA} to platform ${pB} at ${interchange.code}. ${round(platformExtra, 1)} extra minutes are included (${basis} station data).`,
        });
      } else {
        platformExtra = policy.platformChangeExtraMinutes;
        components.push({
          code: 'PLATFORM_CHANGE',
          label: `Platform change ${pA} to ${pB}`,
          minutes: platformExtra,
          basis: 'estimated',
          detail: `Provider reports different platforms. No measured platform-to-platform time is available, so the documented allowance of ${policy.platformChangeExtraMinutes} min is used.`,
        });
        factors.push({
          code: 'PLATFORM_CHANGE',
          label: `Platform change ${pA} to ${pB}`,
          impact: 'negative',
          detail: `You must change from platform ${pA} to platform ${pB} at ${interchange.code}. ${policy.platformChangeExtraMinutes} extra minutes are included.`,
        });
      }
    }
  } else {
    platformChange = 'UNKNOWN';
    unknownExtra = policy.platformUnknownExtraMinutes;
    transferSdExtra = 2;
    fogMessages.push('Platform information is incomplete. FOG MODE added time to confirm your platform on arrival.');
    components.push({
      code: 'PLATFORM_UNKNOWN',
      label: 'Platform not confirmed',
      minutes: unknownExtra,
      basis: 'unavailable',
      detail: `Platform is unavailable for ${!pA ? `train ${input.firstTrainNumber}` : `train ${input.secondTrainNumber}`}. The ${policy.platformUnknownExtraMinutes} min is a safety allowance, not a measured walk time.`,
    });
    factors.push({
      code: 'PLATFORM_UNKNOWN',
      label: 'Platform not confirmed',
      impact: 'negative',
      detail: `Platform is unknown for ${!pA ? `train ${input.firstTrainNumber}` : `train ${input.secondTrainNumber}`}. ${policy.platformUnknownExtraMinutes} extra minutes are included.`,
    });
  }

  // --- Accessibility ---------------------------------------------------------
  let accessibilityExtra = 0;
  let accessibilitySigma = 0;
  const need = interchange.accessibilityNeed === 'STEP_FREE' || interchange.accessibilityNeed === 'ASSISTANCE'
    ? interchange.accessibilityNeed
    : 'NONE';
  if (need !== 'NONE') {
    const needLabel = need === 'STEP_FREE' ? 'step-free access' : 'boarding assistance';
    const station = interchange.transferSource ? ` (source: ${interchange.transferSource})` : '';
    if (interchange.stepFree === true) {
      components.push({
        code: 'ACCESSIBILITY',
        label: 'Accessibility',
        minutes: 0,
        basis: 'measured',
        detail: `Step-free access is confirmed at ${interchange.code}${station}. No extra time is added for ${needLabel}.`,
      });
      factors.push({
        code: 'ACCESSIBILITY_STEP_FREE',
        label: 'Step-free access confirmed',
        impact: 'positive',
        detail: `Station data confirms step-free access at ${interchange.code}.`,
      });
    } else if (interchange.stepFree === false) {
      accessibilityExtra = policy.accessibilityExtraMinutes;
      accessibilitySigma = policy.accessibilitySigmaMinutes;
      components.push({
        code: 'ACCESSIBILITY',
        label: 'Accessibility',
        minutes: accessibilityExtra,
        basis: 'measured',
        detail: `Station data reports no step-free access at ${interchange.code}${station}. ${accessibilityExtra} extra minutes are added for lifts, stairs or staff assistance.`,
      });
      factors.push({
        code: 'ACCESSIBILITY_EXTRA_TIME',
        label: 'Accessibility extra time added',
        impact: 'negative',
        detail: `Step-free access is not available at ${interchange.code}. ${accessibilityExtra} extra minutes and wider uncertainty are included for ${needLabel}.`,
      });
    } else {
      accessibilityExtra = policy.accessibilityUnknownExtraMinutes;
      accessibilitySigma = policy.accessibilitySigmaMinutes;
      components.push({
        code: 'ACCESSIBILITY',
        label: 'Accessibility',
        minutes: accessibilityExtra,
        basis: 'unavailable',
        detail: `Step-free access is not verified for ${interchange.code}. A ${accessibilityExtra} min allowance and wider uncertainty are added for ${needLabel}.`,
      });
      factors.push({
        code: 'ACCESSIBILITY_UNCONFIRMED',
        label: 'Accessibility not confirmed',
        impact: 'negative',
        detail: `Step-free access at ${interchange.code} is not verified. ${accessibilityExtra} extra minutes and wider uncertainty are included for ${needLabel}.`,
      });
    }
  }

  // --- What-if extra time ----------------------------------------------------
  const extraTransfer = input.transferExtraMinutes ?? 0;
  if (extraTransfer) {
    components.push({
      code: 'WHAT_IF_TRANSFER',
      label: 'Hypothetical transfer time',
      minutes: extraTransfer,
      basis: 'estimated',
      detail: `What-if analysis added ${extraTransfer} minutes to the transfer.`,
    });
    factors.push({
      code: 'WHAT_IF_TRANSFER',
      label: 'Hypothetical transfer time',
      impact: 'neutral',
      detail: `What-if analysis added ${extraTransfer} minutes to the transfer.`,
    });
  }

  // --- Boarding cut-off ------------------------------------------------------
  components.push({
    code: 'BOARDING_CUTOFF',
    label: 'Boarding cut-off',
    minutes: policy.boardingCutoffMinutes,
    basis: 'estimated',
    detail: `Policy allows ${policy.boardingCutoffMinutes} min to board after reaching the platform.`,
  });

  const meanMinutes = baseMean + platformExtra + unknownExtra + accessibilityExtra + extraTransfer + policy.boardingCutoffMinutes;
  const sigmaMinutes = baseSd + transferSdExtra + accessibilitySigma + policy.boardingCutoffMinutes * 0.25;

  return {
    meanMinutes,
    sigmaMinutes,
    breakdown: {
      meanMinutes: round(meanMinutes, 1),
      sigmaMinutes: round(sigmaMinutes, 2),
      basis: baseBasis,
      platformChange,
      components,
    },
    factors,
    fogMessages,
  };
}
