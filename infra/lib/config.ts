export type StageName = 'dev' | 'staging' | 'prod';

export interface StageConfig {
  stage: StageName;
  /** AWS account and region. Empty string means "use the CDK default from credentials/env". */
  account: string;
  region: string;
  /** Remove data when the stack is destroyed. Never true in prod. */
  destroyableData: boolean;
  pointInTimeRecovery: boolean;
  lambdaMemoryMb: number;
  lambdaTimeoutSeconds: number;
  /** Reserved concurrency for ingestion/evaluation (protects provider quota and DynamoDB). */
  reservedConcurrency: { api: number | null; ingest: number; evaluate: number };
  cognitoDeletionProtection: boolean;
  cognitoMfa: 'OFF' | 'OPTIONAL' | 'REQUIRED';
  logRetentionDays: number;
  xrayTracing: boolean;
  ingestionRateMinutes: number;
  maxTrainsPerRun: number;
  liveRefreshSeconds: number;
  evaluationIntervalMinutes: number;
  /** Per-user request budget per minute for authenticated API calls. */
  userRequestsPerMinute: number;
}

export const STAGES: Record<StageName, StageConfig> = {
  dev: {
    stage: 'dev', account: '', region: 'ap-south-1',
    destroyableData: true, pointInTimeRecovery: false,
    lambdaMemoryMb: 512, lambdaTimeoutSeconds: 30,
    reservedConcurrency: { api: null, ingest: 2, evaluate: 5 },
    cognitoDeletionProtection: false, cognitoMfa: 'OPTIONAL', logRetentionDays: 14, xrayTracing: false,
    ingestionRateMinutes: 3, maxTrainsPerRun: 15, liveRefreshSeconds: 90, evaluationIntervalMinutes: 3,
    userRequestsPerMinute: 60,
  },
  staging: {
    stage: 'staging', account: '', region: 'ap-south-1',
    destroyableData: true, pointInTimeRecovery: true,
    lambdaMemoryMb: 1024, lambdaTimeoutSeconds: 45,
    reservedConcurrency: { api: 20, ingest: 4, evaluate: 10 },
    cognitoDeletionProtection: false, cognitoMfa: 'OPTIONAL', logRetentionDays: 30, xrayTracing: true,
    ingestionRateMinutes: 3, maxTrainsPerRun: 40, liveRefreshSeconds: 90, evaluationIntervalMinutes: 3,
    userRequestsPerMinute: 90,
  },
  prod: {
    stage: 'prod', account: '', region: 'ap-south-1',
    destroyableData: false, pointInTimeRecovery: true,
    lambdaMemoryMb: 1024, lambdaTimeoutSeconds: 45,
    reservedConcurrency: { api: 50, ingest: 8, evaluate: 20 },
    cognitoDeletionProtection: true, cognitoMfa: 'OPTIONAL', logRetentionDays: 90, xrayTracing: true,
    ingestionRateMinutes: 3, maxTrainsPerRun: 60, liveRefreshSeconds: 90, evaluationIntervalMinutes: 3,
    userRequestsPerMinute: 120,
  },
};

export function parseStage(value: string | undefined): StageName {
  if (value === 'prod' || value === 'staging' || value === 'dev') return value;
  throw new Error(`Unknown stage "${value ?? ''}". Use dev, staging or prod.`);
}
