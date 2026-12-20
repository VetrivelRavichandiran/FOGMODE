/**
 * FOG MODE — shared domain types.
 * Everything the engine consumes is normalised into these types by a provider adapter.
 */

export type RiskLevel = 'SAFE' | 'WATCH' | 'AT_RISK' | 'CRITICAL' | 'MISSED' | 'UNKNOWN';
export type VerificationStatus = 'verified' | 'estimated' | 'unverified';
export type ServiceStatus =
  | 'RUNNING'
  | 'NOT_STARTED'
  | 'ARRIVED'
  | 'DEPARTED'
  | 'CANCELLED'
  | 'DIVERTED'
  | 'UNKNOWN';
export type StationComplexity = 'LOW' | 'MEDIUM' | 'HIGH';
export type PositionQuality = 'gps' | 'estimated' | 'none';
/** How a piece of transfer information was obtained. */
export type TransferBasis = 'measured' | 'estimated' | 'unavailable';
export type AccessibilityNeed = 'NONE' | 'STEP_FREE' | 'ASSISTANCE';

/** Platform-to-platform transfer time from an authorised station dataset. */
export interface PlatformTransferTime {
  from: string;
  to: string;
  minutes: number;
  basis?: TransferBasis;
  source?: string | null;
}

export interface TransferComponent {
  code: string;
  label: string;
  minutes: number;
  basis: TransferBasis;
  detail: string;
}

export interface TransferBreakdown {
  meanMinutes: number;
  sigmaMinutes: number;
  /** Basis of the base walking time. */
  basis: TransferBasis;
  platformChange: 'SAME' | 'CHANGED' | 'UNKNOWN';
  components: TransferComponent[];
}

/** A normalised snapshot of one train at one station, with full provenance. */
export interface TrainSnapshot {
  trainNumber: string;
  trainName?: string | null;
  /** Provider that produced this snapshot. */
  source: string;
  /** When the provider produced the information (provider timestamp). */
  sourceTimestamp: string | null;
  /** When FOG MODE retrieved the information. */
  retrievedAt: string;
  /** Scheduled time at the relevant station. */
  scheduledArrival?: string | null;
  predictedArrival?: string | null;
  actualArrival?: string | null;
  scheduledDeparture?: string | null;
  predictedDeparture?: string | null;
  actualDeparture?: string | null;
  delayMinutes?: number | null;
  platform?: string | null;
  status: ServiceStatus;
  verification: VerificationStatus;
  positionQuality?: PositionQuality;
  /** Provider declares the report is a live observation (not an estimate). */
  providerLive?: boolean;
}

export interface StationInfo {
  code: string;
  name: string;
  state?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  complexity: StationComplexity;
  /** Minimum minutes between platforms at this station (documented estimate if not from provider). */
  minTransferMinutes?: number | null;
  source: string;
}

export interface InterchangeContext {
  code: string;
  name?: string;
  complexity: StationComplexity;
  /** Provider-supplied minimum transfer time, if any. */
  minTransferMinutes?: number | null;
  /** Measured walking distance between platforms, from an authorised station dataset. */
  walkingDistanceMetres?: number | null;
  /** Measured walk time in minutes, from an authorised station dataset. */
  measuredWalkMinutes?: number | null;
  /** Step-free access confirmed by an authorised dataset. null/undefined = not verified. */
  stepFree?: boolean | null;
  /** Passenger access need. */
  accessibilityNeed?: AccessibilityNeed | null;
  /** Measured or supplied platform-to-platform transfer times. */
  platformTransferMinutes?: PlatformTransferTime[] | null;
  /** Source of station transfer metadata, when supplied. */
  transferSource?: string | null;
}

export interface HistoricalTransfer {
  meanMinutes: number;
  sdMinutes: number;
  samples: number;
}

export interface CalibrationData {
  /** Standard deviation of (predicted arrival - actual arrival) for the first train, in minutes. */
  firstArrivalErrorSdMinutes?: number | null;
  secondDepartureErrorSdMinutes?: number | null;
  /** Mean of (predicted arrival - actual arrival) for the first train, in minutes. Positive = predicts too late. */
  firstArrivalBiasMinutes?: number | null;
  /** Mean of (predicted departure - actual departure) for the connecting train, in minutes. */
  secondDepartureBiasMinutes?: number | null;
  samples?: number;
}

export interface ConnectionInput {
  first: TrainSnapshot;
  second: TrainSnapshot;
  now: string;
  interchange: InterchangeContext;
  policy?: Partial<RiskPolicy>;
  calibration?: CalibrationData | null;
  historicalTransfer?: HistoricalTransfer | null;
  /** Optional provider conflict notes (e.g. two providers disagree). */
  conflicts?: string[];
  /** Extra transfer minutes used by what-if analysis. Never set in live evaluation. */
  transferExtraMinutes?: number;
  /**
   * Correlation between arrival and departure delay errors (-0.95..0.95).
   * 0 (default) keeps the two errors independent. Positive correlation means both
   * trains are delayed together (for example, the same weather or corridor disruption),
   * which reduces the variance of the difference D - A.
   */
  arrivalDepartureCorrelation?: number | null;
}

export interface RiskPolicy {
  version: string;
  thresholds: { safe: number; watch: number; atRisk: number; critical: number };
  /** Default transfer walk time by station complexity (minutes). */
  walkMinutes: Record<StationComplexity, number>;
  /** Extra minutes if the two platforms differ. */
  platformChangeExtraMinutes: number;
  /** Extra minutes when a platform is unknown and must be confirmed on arrival. */
  platformUnknownExtraMinutes: number;
  /** Doors close this many minutes before departure. */
  boardingCutoffMinutes: number;
  baseTransferSigmaMinutes: number;
  transferSigmaByComplexity: Record<StationComplexity, number>;
  /** Conservative arrival uncertainty model (used until calibration has enough samples). */
  baseArrivalSigmaMinutes: number;
  delayUncertaintyFactor: number;
  notStartedSigmaMinutes: number;
  leadTimeSigmaPerHourMinutes: number;
  maxLeadTimeSigmaMinutes: number;
  maxArrivalSigmaMinutes: number;
  /** Departure uncertainty. */
  baseDepartureSigmaMinutes: number;
  unverifiedDepartureSigmaMinutes: number;
  minCalibrationSamples: number;
  minHistoricalTransferSamples: number;
  /** Data age (minutes) at which fog mode starts. */
  staleWarnMinutes: number;
  /** Data age at which confidence is capped and uncertainty widened strongly. */
  staleMaxMinutes: number;
  /** Data age at which the engine refuses to produce a probability. */
  staleUnknownMinutes: number;
  /** Extra sigma (minutes) added when data is fully stale. */
  fogWidenMinutes: number;
  fogSigmaMultiplier: number;
  /** Transfer intelligence. All defaults are documented estimates, not measurements. */
  walkSpeedMetresPerMinute: number;
  maxMeasuredWalkMetres: number;
  accessibilityExtraMinutes: number;
  accessibilityUnknownExtraMinutes: number;
  accessibilitySigmaMinutes: number;
  /** Largest mean calibration bias (minutes) that may be applied to an expected time. */
  maxCalibrationBiasMinutes: number;
  confidenceWeights: {
    freshness: number;
    source: number;
    completeness: number;
    consistency: number;
    calibration: number;
  };
}

export type ActionCode =
  | 'STAY_ON_JOURNEY'
  | 'MOVE_TO_PLATFORM'
  | 'PREPARE_ALTERNATIVE'
  | 'ACT_NOW'
  | 'FIND_NEW_ROUTE'
  | 'CHECK_INFORMATION';

export interface EngineFactor {
  code: string;
  label: string;
  impact: 'positive' | 'negative' | 'neutral';
  detail: string;
}

export interface ConfidenceBreakdown {
  freshness: number;
  source: number;
  completeness: number;
  consistency: number;
  calibration: number;
}

export interface ConnectionAssessment {
  computedAt: string;
  policyVersion: string;
  risk: RiskLevel;
  reasonCode: string;
  successProbability: number | null;
  failureProbability: number | null;
  /** 0..100. Confidence in the available information. */
  dataConfidence: number;
  /** 0..100. Confidence that the probability estimate is precise. Separated from data confidence. */
  predictionConfidence: number;
  confidenceBreakdown: ConfidenceBreakdown;
  expectedArrival: string | null;
  arrivalUncertaintyMinutes: number | null;
  expectedDeparture: string | null;
  departureUncertaintyMinutes: number | null;
  connectionDeadline: string | null;
  requiredInterchangeMinutes: number | null;
  bufferMinutes: number | null;
  transferMeanMinutes: number | null;
  totalSigmaMinutes: number | null;
  fogMode: boolean;
  /** How the required interchange time was built (measured / estimated / unavailable). */
  transferBreakdown: TransferBreakdown | null;
  /** Correlation used between arrival and departure errors (0 = independent). */
  delayCorrelation: number;
  fog: {
    active: boolean;
    level: 'CLEAR' | 'HAZY' | 'FOGGED' | 'BLIND';
    messages: string[];
    oldestDataAgeMinutes: number | null;
    firstTrainAgeMinutes: number | null;
    secondTrainAgeMinutes: number | null;
  };
  action: { code: ActionCode; text: string };
  summary: string;
  factors: EngineFactor[];
  sources: {
    first: { source: string; sourceTimestamp: string | null; retrievedAt: string; verification: VerificationStatus; ageMinutes: number | null };
    second: { source: string; sourceTimestamp: string | null; retrievedAt: string; verification: VerificationStatus; ageMinutes: number | null };
  };
  dataQuality: 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
}
