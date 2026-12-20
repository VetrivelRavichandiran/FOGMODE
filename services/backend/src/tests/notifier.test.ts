import { describe, expect, it, vi } from 'vitest';
import type { AlertRecord } from '@fogmode/core';
import type { JourneyRecord } from '../domain.js';
import { createEmailNotifier, type MailTransport } from '../services/notifier.js';

function makeAlert(): AlertRecord {
  return {
    id: 'a1', journeyId: 'j1', userId: 'u1', type: 'CONNECTION_AT_RISK', severity: 'WARNING',
    title: 'Risk rising', what: 'Train late', why: 'Delay', action: 'Run', verified: ['x'], estimated: ['y'],
    dedupeKey: 'k', risk: 'HIGH', successProbability: 0.4, createdAt: '2026-12-20T08:00:00.000Z',
  };
}

function makeJourney(): JourneyRecord {
  return {
    pk: 'J#j1', sk: 'META', id: 'j1', userId: 'u1', name: 'Trip', status: 'ACTIVE',
    originCode: 'BPL', originName: 'Bhopal', destinationCode: 'NDLS', destinationName: 'Delhi',
    interchangeCode: 'BPL', interchangeName: 'Bhopal Jn', interchangeComplexity: 'MEDIUM',
    travelDate: '2026-12-20', firstTrainNumber: '12951', firstTrainName: 'Rajdhani',
    secondTrainNumber: '12627', secondTrainName: 'Karnataka Exp', departAtInterchangeDate: '2026-12-21T10:00:00.000Z',
    createdAt: '2026-12-20T07:00:00.000Z', updatedAt: '2026-12-20T07:00:00.000Z',
    lastEvaluatedAt: null, lastEvaluatedRisk: null, lastEvaluatedProbability: null, nextCheckAt: null,
    evaluationCount: 0, latest: null, previous: null, alternatives: null, lastError: null,
  } as unknown as JourneyRecord;
}

const prefs = { enabled: true, minSeverity: 'WATCH' as const, channels: ['email'] as any };

describe('createEmailNotifier', () => {
  it('sends an email with subject and body and returns PUBLISHED', async () => {
    const send = vi.fn(async () => ({ messageId: 'msg-1' }));
    const transport: MailTransport = { send };
    const notifier = createEmailNotifier({
      transport,
      from: 'FOG MODE <alerts@example.com>',
      appBaseUrl: 'https://app.example.com',
      resolveRecipient: async () => 'user@example.com',
    });
    const result = await notifier.publish({ alert: makeAlert(), journey: makeJourney(), preferences: prefs as any });
    expect(result.status).toBe('PUBLISHED');
    expect(result.messageId).toBe('msg-1');
    expect(send).toHaveBeenCalledTimes(1);
    const msg = send.mock.calls[0][0];
    expect(msg.to).toBe('user@example.com');
    expect(msg.from).toBe('FOG MODE <alerts@example.com>');
    expect(msg.subject).toContain('Risk rising');
    expect(msg.text).toContain('Train late');
    expect(msg.text).toContain('https://app.example.com/journeys/j1');
  });

  it('returns FAILED when transport throws', async () => {
    const send = vi.fn(async () => { throw new Error('boom'); });
    const transport: MailTransport = { send };
    const notifier = createEmailNotifier({
      transport,
      from: 'a@b.com',
      appBaseUrl: null,
      resolveRecipient: async () => 'user@example.com',
    });
    const result = await notifier.publish({ alert: makeAlert(), journey: makeJourney(), preferences: prefs as any });
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('boom');
  });

  it('returns FAILED when no recipient email', async () => {
    const send = vi.fn(async () => ({ messageId: 'x' }));
    const transport: MailTransport = { send };
    const notifier = createEmailNotifier({
      transport,
      from: 'a@b.com',
      appBaseUrl: null,
      resolveRecipient: async () => null,
    });
    const result = await notifier.publish({ alert: makeAlert(), journey: makeJourney(), preferences: prefs as any });
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('No recipient');
    expect(send).not.toHaveBeenCalled();
  });
});