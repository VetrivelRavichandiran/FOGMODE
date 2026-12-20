import type {
  AlternativeOption,
  ConnectionAssessment,
  NotificationPreferences,
  RiskLevel,
  ServiceStatus,
  StationComplexity,
  VerificationStatus,
  WhatIfScenario,
} from '@fogmode/core';

export type { AlternativeOption, ConnectionAssessment, NotificationPreferences, RiskLevel, ServiceStatus, StationComplexity, VerificationStatus, WhatIfScenario };

export interface Station {
  code: string;
  name: string;
  state?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  complexity: StationComplexity;
  platforms?: number | null;
  source: string;
}

export interface TrainSummary {
  number: string;
  name: string;
  type?: string | null;
  sourceStation?: string | null;
  destinationStation?: string | null;
  runDays: string[];
  source: string;
}

export interface BetweenTrain {
  trainNumber: string;
  trainName: string;
  fromCode: string;
  toCode: string;
  departureIso: string | null;
  scheduledDepartureIso: string | null;
  arrivalIso: string | null;
  durationMinutes: number | null;
  runDays: string[];
  liveDelayMinutes: number | null;
  liveStatus: string | null;
  source: string;
}

export interface JourneyLeg {
  legIndex: 0 | 1;
  role: 'INCOMING' | 'CONNECTING';
  trainNumber: string;
  trainName: string;
  source: string;
  board: { code: string; name: string; time: string | null; day: number | null };
  alight: { code: string; name: string; time: string | null; day: number | null };
  travelDate: string;
  monitorStationCode: string;
  monitorDate: string;
  originStartDate: string;
}

export interface AlternativesState {
  supported: boolean;
  retrievedAt: string;
  options: AlternativeOption[];
  rejectedCount: number;
  message: string;
}

export interface Journey {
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
  accessibilityNeed?: 'NONE' | 'STEP_FREE' | 'ASSISTANCE';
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
  previous: {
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
  } | null;
  alternatives: AlternativesState | null;
  lastError: { at: string; message: string } | null;
}

export interface AlertItem {
  id: string;
  journeyId: string;
  userId: string;
  type: string;
  severity: 'INFO' | 'WATCH' | 'WARNING' | 'CRITICAL';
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

export interface JourneyDetail {
  journey: Journey;
  legs: JourneyLeg[];
  alerts: AlertItem[];
  preferences: NotificationPreferences;
}

export interface JourneyPreview {
  accessibilityNeed?: 'NONE' | 'STEP_FREE' | 'ASSISTANCE';
  originCode: string;
  originName: string;
  destinationCode: string;
  destinationName: string;
  interchangeCode: string;
  interchangeName: string;
  travelDate: string;
  firstTrain: { number: string; name: string; boardCode: string; boardName: string; boardTime: string | null; alightCode: string; alightName: string; alightTime: string | null; alightDate: string; runDays: string[] };
  secondTrain: { number: string; name: string; boardCode: string; boardName: string; boardTime: string | null; boardDate: string; alightCode: string; alightName: string; alightTime: string | null; alightDate: string; runDays: string[] };
  scheduledArrivalAtInterchange: string | null;
  scheduledDepartureFromInterchange: string | null;
  scheduledConnectionMinutes: number | null;
  overnight: boolean;
  notes: string[];
  provider: string;
  previewedAt: string;
}

export interface ProviderHealth {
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

export interface HealthResponse {
  status: string;
  service: string;
  time: string;
  provider: { configured: boolean; provider: string; health: ProviderHealth | null };
}

export interface WhatIfResponse {
  baseline: ConnectionAssessment;
  hypothetical: ConnectionAssessment;
  scenario: WhatIfScenario;
  computedAt: string;
  notice: string;
}

export interface MeResponse {
  user: { id: string; email: string; createdAt: string };
  preferences: NotificationPreferences;
}

export interface AdminOverview {
  generatedAt: string;
  provider: { configured: boolean; provider: string; health: ProviderHealth | null };
  policy: { version: string; thresholds: { safe: number; watch: number; atRisk: number; critical: number } };
  journeys: {
    active: number;
    byRisk: Record<string, number>;
    staleEvaluations: number;
    errors: { journeyId: string; name: string; at: string; message: string }[];
    rows: { id: string; name: string; status: string; firstTrainNumber: string; secondTrainNumber: string; interchangeCode: string; travelDate: string; risk: string; successProbability: number | null; dataConfidence: number | null; lastEvaluatedAt: string | null; nextCheckAt: string | null; lastError: { at: string; message: string } | null }[];
  };
  recentAlerts: { journeyId: string; type: string; severity: string; title: string; createdAt: string; delivery: string }[];
  recentErrors: { journeyId: string; message: string; createdAt: string }[];
}
