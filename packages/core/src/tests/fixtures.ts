import type { ConnectionInput, TrainSnapshot } from '../types.js';

export const T0 = '2026-12-20T09:00:00.000Z';
export const NOW = '2026-12-20T09:00:00.000Z';

export function firstTrain(over: Partial<TrainSnapshot> = {}): TrainSnapshot {
  return {
    trainNumber: '12951',
    trainName: 'Mumbai Rajdhani',
    source: 'test-provider',
    sourceTimestamp: NOW,
    retrievedAt: NOW,
    scheduledArrival: '2026-12-20T10:00:00.000Z',
    predictedArrival: '2026-12-20T10:00:00.000Z',
    scheduledDeparture: '2026-12-20T10:05:00.000Z',
    predictedDeparture: '2026-12-20T10:05:00.000Z',
    delayMinutes: 0,
    platform: '3',
    status: 'RUNNING',
    verification: 'verified',
    providerLive: true,
    positionQuality: 'gps',
    ...over,
  };
}

export function secondTrain(over: Partial<TrainSnapshot> = {}): TrainSnapshot {
  return {
    trainNumber: '12627',
    trainName: 'Karnataka Express',
    source: 'test-provider',
    sourceTimestamp: NOW,
    retrievedAt: NOW,
    scheduledDeparture: '2026-12-20T11:00:00.000Z',
    predictedDeparture: '2026-12-20T11:00:00.000Z',
    delayMinutes: 0,
    platform: '5',
    status: 'NOT_STARTED',
    verification: 'verified',
    providerLive: true,
    positionQuality: 'none',
    ...over,
  };
}

export function baseInput(over: Partial<ConnectionInput> = {}): ConnectionInput {
  return {
    first: firstTrain(),
    second: secondTrain(),
    now: NOW,
    interchange: { code: 'BPL', name: 'Bhopal Junction', complexity: 'MEDIUM' },
    ...over,
  };
}
