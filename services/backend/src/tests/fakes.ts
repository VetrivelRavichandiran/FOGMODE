import { ProviderError } from '@fogmode/core';
import type { AlternativeQuery, ProviderAlternativeTrain, ProviderException, ProviderLiveStatus, ProviderScheduleStop, ProviderStation, ProviderTrainSchedule, ProviderTrainSummary, RailwayProvider } from '@fogmode/core';
import type { Notifier } from '../context.js';
import type { AlertRecord, NotificationPreferences } from '@fogmode/core';
import type { JourneyRecord } from '../domain.js';

/** Test-only fake provider. Never used in a deployed environment. */
export class FakeProvider implements RailwayProvider {
  readonly name = 'fake-rail';
  nowIso: () => string = () => new Date().toISOString();
  live = new Map<string, ProviderLiveStatus | Error>();
  alternatives: ProviderAlternativeTrain[] = [];
  failSchedules = false;
  calls: string[] = [];

  isConfigured(): boolean { return true; }

  async searchStations(query: string): Promise<ProviderStation[]> {
    const all: ProviderStation[] = [
      { code: 'MMCT', name: 'Mumbai Central', state: 'Maharashtra', platforms: 5, haltCount: 60, source: 'fake-rail' },
      { code: 'BPL', name: 'Bhopal Jn', state: 'Madhya Pradesh', platforms: 10, haltCount: 240, source: 'fake-rail' },
      { code: 'NDLS', name: 'New Delhi', state: 'Delhi', platforms: 16, haltCount: 400, source: 'fake-rail' },
    ];
    const q = query.toLowerCase();
    return all.filter((s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
  }

  async searchTrains(query: string): Promise<ProviderTrainSummary[]> {
    const all: ProviderTrainSummary[] = [
      { number: '12951', name: 'Mumbai Rajdhani', type: 'Rajdhani', runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], source: 'fake-rail' },
      { number: '12627', name: 'Karnataka Express', type: 'Superfast', runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], source: 'fake-rail' },
      { number: '12002', name: 'Bhopal Shatabdi', type: 'Shatabdi', runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], source: 'fake-rail' },
    ];
    return all.filter((t) => t.number.includes(query) || t.name.toLowerCase().includes(query.toLowerCase()));
  }

  private schedules(): Record<string, ProviderTrainSchedule> {
    const rs = this.nowIso();
    const stop = (code: string, name: string, sequence: number, arrivalTime: string | null, arrivalDay: number | null, departureTime: string | null, departureDay: number | null, platform: string | null): ProviderScheduleStop => ({ code, name, sequence, arrivalTime, arrivalDay, departureTime, departureDay, platform, distanceKm: null, isHalt: true });
    return {
      '12951': {
        trainNumber: '12951', trainName: 'Mumbai Rajdhani', source: 'fake-rail', retrievedAt: rs, runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        stops: [
          stop('MMCT', 'Mumbai Central', 1, null, null, '17:00', 1, null),
          stop('BPL', 'Bhopal Jn', 2, '15:35', 2, '15:40', 2, '3'),
          stop('NDLS', 'New Delhi', 3, '05:55', 3, null, null, '9'),
        ],
      },
      '12627': {
        trainNumber: '12627', trainName: 'Karnataka Express', source: 'fake-rail', retrievedAt: rs, runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        stops: [
          stop('BPL', 'Bhopal Jn', 1, null, null, '16:50', 1, '7'),
          stop('NDLS', 'New Delhi', 2, '05:20', 2, null, null, '1'),
        ],
      },
      '12002': {
        trainNumber: '12002', trainName: 'Bhopal Shatabdi', source: 'fake-rail', retrievedAt: rs, runDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
        stops: [
          stop('BPL', 'Bhopal Jn', 1, null, null, '14:40', 1, '5'),
          stop('NDLS', 'New Delhi', 2, '22:30', 1, null, null, '1'),
        ],
      },
    };
  }

  async getTrainSchedule(trainNumber: string): Promise<ProviderTrainSchedule | null> {
    this.calls.push(`schedule:${trainNumber}`);
    if (this.failSchedules) throw new ProviderError(this.name, 'UPSTREAM', 'fake outage');
    return this.schedules()[trainNumber] ?? null;
  }

  async getLiveTrainStatus(trainNumber: string): Promise<ProviderLiveStatus | null> {
    this.calls.push(`live:${trainNumber}`);
    const v = this.live.get(trainNumber);
    if (v instanceof Error) throw v;
    return v ?? null;
  }

  async getTrainRunningStatus(trainNumber: string) {
    return this.getLiveTrainStatus(trainNumber);
  }

  async getStationInformation(code: string): Promise<ProviderStation | null> {
    const list = await this.searchStations(code);
    return list.find((s) => s.code === code.toUpperCase()) ?? null;
  }

  async getServiceDisruptions(): Promise<ProviderException[]> {
    return [];
  }

  async getAlternativeServices(query: AlternativeQuery): Promise<ProviderAlternativeTrain[]> {
    this.calls.push(`alternatives:${query.from}:${query.to}:${query.date}`);
    return this.alternatives;
  }
}

export class RecordingNotifier implements Notifier {
  sent: { alert: AlertRecord; journey: JourneyRecord; preferences: NotificationPreferences }[] = [];
  failNext = false;
  async publish(args: { alert: AlertRecord; journey: JourneyRecord; preferences: NotificationPreferences }) {
    if (this.failNext) {
      this.failNext = false;
      return { status: 'FAILED' as const, messageId: null, error: 'SNS unavailable (test)' };
    }
    this.sent.push(args);
    return { status: 'PUBLISHED' as const, messageId: `msg-${this.sent.length}`, error: null };
  }
}

export function liveFirst(nowIso: string, over: Partial<ProviderLiveStatus> = {}): ProviderLiveStatus {
  return {
    trainNumber: '12951', trainName: 'Mumbai Rajdhani', source: 'fake-rail',
    retrievedAt: nowIso, lastUpdatedAt: nowIso, startDate: '2026-12-20',
    status: 'RUNNING', isLive: true, trackingMode: 'real-time', delayMinutes: 0,
    currentStationCode: 'RTM', nextStationCode: 'BPL',
    route: [{
      code: 'BPL', name: 'Bhopal Jn', sequence: 2, status: 'upcoming',
      scheduledArrival: '2026-12-21T10:05:00.000Z', scheduledDeparture: '2026-12-21T10:10:00.000Z',
      actualArrival: null, actualDeparture: null, platform: '3', delayArrivalMinutes: 0, delayDepartureMinutes: 0,
      provenance: null, isHalt: true,
    }],
    exceptions: [],
    ...over,
  };
}

/** Incoming train reported `delay` minutes late at the interchange. */
export function liveFirstDelayed(nowIso: string, delay: number, platform = '3'): ProviderLiveStatus {
  const d = delay;
  return liveFirst(nowIso, {
    delayMinutes: d,
    route: [{
      code: 'BPL', name: 'Bhopal Jn', sequence: 2, status: 'upcoming',
      scheduledArrival: '2026-12-21T10:05:00.000Z', scheduledDeparture: '2026-12-21T10:10:00.000Z',
      actualArrival: null, actualDeparture: null, platform, delayArrivalMinutes: d, delayDepartureMinutes: d,
      provenance: null, isHalt: true,
    }],
  });
}

export function liveSecondNotStarted(nowIso: string, over: Partial<ProviderLiveStatus> = {}): ProviderLiveStatus {
  return {
    trainNumber: '12627', trainName: 'Karnataka Express', source: 'fake-rail',
    retrievedAt: nowIso, lastUpdatedAt: nowIso, startDate: '2026-12-21',
    status: 'NOT_STARTED', isLive: false, trackingMode: null, delayMinutes: 0,
    currentStationCode: null, nextStationCode: 'BPL', route: [], exceptions: [],
    ...over,
  };
}
