/**
 * Provider-independent railway integration interface.
 * Every adapter normalises its upstream data into these types.
 */

export type ProviderErrorKind =
  | 'NOT_CONFIGURED'
  | 'AUTH'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'UPSTREAM'
  | 'VALIDATION'
  | 'UNSUPPORTED';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly provider: string;

  constructor(provider: string, kind: ProviderErrorKind, message: string, opts?: { status?: number; retryAfterMs?: number; cause?: unknown }) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.kind = kind;
    this.status = opts?.status;
    this.retryAfterMs = opts?.retryAfterMs;
    if (opts?.cause !== undefined) (this as { cause?: unknown }).cause = opts.cause;
  }
}

export interface ProviderStation {
  code: string;
  name: string;
  city?: string | null;
  state?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** Number of platforms, when the provider reports it. */
  platforms?: number | null;
  /** Daily halts, when the provider reports it. Used for complexity classification. */
  haltCount?: number | null;
  source: string;
}

export interface ProviderTrainSummary {
  number: string;
  name: string;
  type?: string | null;
  sourceStation?: string | null;
  destinationStation?: string | null;
  runDays: string[];
  source: string;
}

export interface ProviderScheduleStop {
  code: string;
  name: string;
  sequence: number;
  /** Wall-clock HH:MM in IST, or null at origin/destination. */
  arrivalTime: string | null;
  arrivalDay: number | null;
  departureTime: string | null;
  departureDay: number | null;
  platform: string | null;
  distanceKm: number | null;
  isHalt: boolean;
}

export interface ProviderTrainSchedule {
  trainNumber: string;
  trainName: string;
  source: string;
  retrievedAt: string;
  runDays: string[];
  stops: ProviderScheduleStop[];
}

export interface ProviderLiveStop {
  code: string;
  name: string;
  sequence: number;
  /** Provider stop status, e.g. "departed", "upcoming", "at-station". */
  status: string;
  scheduledArrival: string | null;
  scheduledDeparture: string | null;
  actualArrival: string | null;
  actualDeparture: string | null;
  platform: string | null;
  delayArrivalMinutes: number | null;
  delayDepartureMinutes: number | null;
  provenance: string | null;
  isHalt: boolean;
}

export type ProviderServiceStatus = 'RUNNING' | 'NOT_STARTED' | 'COMPLETED' | 'CANCELLED' | 'UNKNOWN';

export interface ProviderException {
  type: 'CANCELLED' | 'DIVERTED' | 'RESCHEDULED' | 'PARTIAL_CANCELLATION' | 'OTHER';
  message: string;
}

export interface ProviderLiveStatus {
  trainNumber: string;
  trainName: string;
  source: string;
  retrievedAt: string;
  /** Provider's own update time, if it gives one. */
  lastUpdatedAt: string | null;
  /** Date the run started from its origin (YYYY-MM-DD), if known. */
  startDate: string | null;
  status: ProviderServiceStatus;
  /** True only when the provider declares the report as live / observed. */
  isLive: boolean;
  trackingMode: string | null;
  delayMinutes: number | null;
  currentStationCode: string | null;
  nextStationCode: string | null;
  route: ProviderLiveStop[];
  exceptions: ProviderException[];
}

export interface AlternativeQuery {
  from: string;
  to: string;
  /** Date (YYYY-MM-DD, IST) at which the train departs `from`. */
  date: string;
  /** Optional: ignore departures before this ISO time. */
  notBeforeIso?: string;
}

export interface ProviderAlternativeTrain {
  trainNumber: string;
  trainName: string;
  fromCode: string;
  fromName: string;
  /** Expected departure at `from` (ISO with offset) when live data exists, else scheduled. */
  departureIso: string | null;
  /** Timetable departure at `from` (ISO with offset). */
  scheduledDepartureIso: string | null;
  toCode: string;
  toName: string;
  arrivalIso: string | null;
  durationMinutes: number | null;
  distanceKm: number | null;
  runDays: string[];
  liveDelayMinutes: number | null;
  liveStatus: string | null;
  source: string;
  retrievedAt: string;
}

/**
 * The common railway provider contract.
 * All operations are read-only. Adapters raise ProviderError on failure.
 */
export interface RailwayProvider {
  readonly name: string;
  /** True when credentials and configuration are present. */
  isConfigured(): boolean;
  searchStations(query: string, limit?: number): Promise<ProviderStation[]>;
  searchTrains(query: string, limit?: number): Promise<ProviderTrainSummary[]>;
  getTrainSchedule(trainNumber: string): Promise<ProviderTrainSchedule | null>;
  getLiveTrainStatus(trainNumber: string, originStartDate?: string): Promise<ProviderLiveStatus | null>;
  getTrainRunningStatus(trainNumber: string, originStartDate?: string): Promise<ProviderLiveStatus | null>;
  getStationInformation(code: string): Promise<ProviderStation | null>;
  getServiceDisruptions(trainNumber: string, originStartDate?: string): Promise<ProviderException[]>;
  getAlternativeServices(query: AlternativeQuery): Promise<ProviderAlternativeTrain[]>;
}
