import type { AccessibilityNeed, AlternativeOption, ConnectionAssessment, NotificationPreferences, RiskLevel, RiskPolicy, ServiceStatus, StationComplexity, VerificationStatus } from '@fogmode/core';
import type { StoredItem } from './data/store.js';

export interface JourneyLeg extends StoredItem {
  journeyId: string;
  legIndex: 0 | 1;
  role: 'INCOMING' | 'CONNECTING';
  trainNumber: string;
  trainName: string;
  source: string;
  board: { code: string; name: string; time: string | null; day: number | null };
  alight: { code: string; name: string; time: string | null; day: number | null };
  /** Date (YYYY-MM-DD, IST) at the boarding station. */
  travelDate: string;
  /** Station monitored by the engine and the date the train is there. */
  monitorStationCode: string;
  monitorDate: string;
  /** Date the run starts from its origin (YYYY-MM-DD, IST). */
  originStartDate: string;
  createdAt: string;
}

export interface LastSnapshotState {
  risk: RiskLevel | null;
  successProbability: number | null;
  reasonCode: string | null;
  firstDelayMinutes: number | null;
  secondDelayMinutes: number | null;
  firstPlatform: string | null;
  secondPlatform: string | null;
  secondPredictedDeparture: string | null;
  firstActualArrival: string | null;
  firstStatus: ServiceStatus | null;
  secondStatus: ServiceStatus | null;
}

export interface AlternativesState {
  supported: boolean;
  retrievedAt: string;
  options: AlternativeOption[];
  rejectedCount: number;
  message: string;
}

export interface JourneyRecord extends StoredItem {
  id: string;
  userId: string;
  name: string;
  status: 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  originCode: string;
  originName: string;
  destinationCode: string;
  destinationName: string;
  interchangeCode: string;
  interchangeName: string;
  interchangeComplexity: StationComplexity;
  /** Passenger access need at the interchange. Optional; defaults to NONE. */
  accessibilityNeed?: AccessibilityNeed;
  travelDate: string;
  firstTrainNumber: string;
  firstTrainName: string;
  secondTrainNumber: string;
  secondTrainName: string;
  departAtInterchangeDate: string;
  createdAt: string;
  updatedAt: string;
  lastEvaluatedAt: string | null;
  lastEvaluatedRisk: RiskLevel | null;
  lastEvaluatedProbability: number | null;
  nextCheckAt: string | null;
  evaluationCount: number;
  latest: ConnectionAssessment | null;
  previous: LastSnapshotState | null;
  alternatives: AlternativesState | null;
  lastError: { at: string; message: string } | null;
}

export interface UserRecord extends StoredItem {
  id: string;
  email: string;
  /** Local development only. Absent for Cognito users. */
  passwordHash?: string;
  passwordSalt?: string;
  createdAt: string;
}

export interface AlertHistoryItem extends StoredItem {
  id: string;
  journeyId: string;
  userId: string;
  type: string;
  severity: string;
  title: string;
  what: string;
  why: string;
  action: string;
  verified: string[];
  estimated: string[];
  dedupeKey: string;
  risk: RiskLevel;
  successProbability: number | null;
  createdAt: string;
  readAt: string | null;
  delivery: { channel: 'SNS' | 'NONE'; status: string; messageId?: string | null; error?: string | null };
}

export interface ProviderHealthRecord extends StoredItem {
  provider: string;
  configured: boolean;
  status: 'OK' | 'DEGRADED' | 'DOWN' | 'NOT_CONFIGURED';
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorKind: string | null;
  lastErrorMessage: string | null;
  lastLatencyMs: number | null;
  consecutiveFailures: number;
  updatedAt: string;
}

export interface CalibrationSample extends StoredItem {
  trainNumber: string;
  role: 'arrival' | 'departure';
  /** predicted minus actual, in minutes (positive = predicted later than actual). */
  errorMinutes: number;
  observedAt: string;
}

export interface CalibrationData {
  firstArrivalErrorSdMinutes?: number | null;
  secondDepartureErrorSdMinutes?: number | null;
  samples?: number;
}

export type { NotificationPreferences, RiskPolicy, VerificationStatus };
