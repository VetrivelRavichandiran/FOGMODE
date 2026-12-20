/**
 * Evaluation Lambda — triggered by the EventBridge rules
 * FogModeTrainUpdateRule (TrainUpdateIngested) and FogModeJourneyCreatedRule (JourneyCreated).
 *
 * It recalculates each affected journey's connection risk, stores a prediction record,
 * refreshes alternatives when the connection is at risk, and sends at most one meaningful alert.
 */
import type { EventBridgeEvent } from 'aws-lambda';
import type { AppContext } from '../context.js';
import { createRuntime } from '../runtime.js';
import type { JourneyRecord } from '../domain.js';
import { evaluateJourney, journeysWatchingTrain } from '../services/journey.js';

export interface EvaluateSummary {
  events: number;
  evaluated: number;
  alerts: number;
  failed: number;
  skipped: number;
}

interface FogDetail {
  trainNumber?: string;
  journeyId?: string;
  userId?: string;
}

export async function runEvaluation(ctx: AppContext, events: { detailType: string; detail: FogDetail }[]): Promise<EvaluateSummary> {
  const summary: EvaluateSummary = { events: events.length, evaluated: 0, alerts: 0, failed: 0, skipped: 0 };
  const seen = new Set<string>();

  for (const ev of events) {
    const targets: JourneyRecord[] = [];
    if (ev.detailType === 'TrainUpdateIngested' && ev.detail.trainNumber) {
      targets.push(...(await journeysWatchingTrain(ctx, ev.detail.trainNumber)));
    } else if (ev.detailType === 'JourneyCreated' && ev.detail.journeyId) {
      const j = (await ctx.store.get(`JOURNEY#${ev.detail.journeyId}`, 'META')) as unknown as JourneyRecord | null;
      if (j) targets.push(j);
    } else {
      summary.skipped++;
      continue;
    }
    for (const j of targets) {
      // One event batch can reference the same journey several times (two trains): evaluate once.
      const key = `${j.id}|${ev.detailType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const result = await evaluateJourney(ctx, j);
        summary.evaluated++;
        if (result.alert) summary.alerts++;
        if (result.error) summary.failed++;
      } catch (err) {
        summary.failed++;
        ctx.logger.error('Evaluation failed', { journeyId: j.id, error: err instanceof Error ? err.stack ?? err.message : String(err) });
      }
    }
  }
  ctx.logger.info('Evaluation run complete', { ...summary });
  return summary;
}

let cached: AppContext | null = null;

export async function handler(event: EventBridgeEvent<string, FogDetail> | { entries?: { detailType: string; detail: FogDetail }[] }): Promise<EvaluateSummary> {
  const ctx = cached ??= createRuntime(process.env);
  if (event && typeof event === 'object' && 'entries' in event && Array.isArray(event.entries)) {
    return runEvaluation(ctx, event.entries);
  }
  const e = event as EventBridgeEvent<string, FogDetail>;
  return runEvaluation(ctx, [{ detailType: e['detail-type'] ?? '', detail: e.detail ?? {} }]);
}
