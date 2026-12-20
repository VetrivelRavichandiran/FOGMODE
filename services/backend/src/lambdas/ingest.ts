/**
 * Ingestion Lambda — scheduled by Amazon EventBridge (every 3 minutes).
 *
 * 1. Finds ACTIVE journeys whose nextCheckAt is due (GSI2, no table scan).
 * 2. Refreshes live running status for each unique train (bounded by MAX_TRAINS_PER_RUN).
 * 3. Emits "TrainUpdateIngested" events on the FOG MODE EventBridge bus.
 *    The evaluate Lambda fans each event out to the journeys that watch that train.
 *
 * When the bus is not configured (local development), due journeys are evaluated inline.
 */
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { AppContext } from '../context.js';
import { createRuntime } from '../runtime.js';
import { dueJourneys, evaluateJourney, getJourneyLegs, journeysWatchingTrain } from '../services/journey.js';
import { getLiveStatus } from '../services/rail.js';

export interface IngestSummary {
  dueJourneys: number;
  uniqueTrains: number;
  refreshed: number;
  failed: number;
  eventsEmitted: number;
  evaluatedInline: number;
  skippedByBudget: number;
}

async function emit(ctx: AppContext, detailType: string, detail: Record<string, unknown>): Promise<void> {
  if (ctx.emitEvent) return ctx.emitEvent(detailType, detail);
  if (!ctx.config.eventBusName) return;
  const client = new EventBridgeClient({ region: ctx.config.awsRegion });
  await client.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: ctx.config.eventBusName,
          Source: 'fogmode.journeys',
          DetailType: detailType,
          Detail: JSON.stringify(detail),
          Time: ctx.now(),
        },
      ],
    }),
  );
}

export async function runIngestion(ctx: AppContext): Promise<IngestSummary> {
  const summary: IngestSummary = { dueJourneys: 0, uniqueTrains: 0, refreshed: 0, failed: 0, eventsEmitted: 0, evaluatedInline: 0, skippedByBudget: 0 };
  const nowIso = ctx.now().toISOString();
  const due = await dueJourneys(ctx, 200);
  summary.dueJourneys = due.length;
  if (due.length === 0) return summary;

  const trains = new Map<string, { trainNumber: string; originStartDate: string }>();
  for (const j of due) {
    const legs = await getJourneyLegs(ctx, j.id);
    for (const leg of legs) {
      const key = `${leg.trainNumber}|${leg.originStartDate}`;
      if (!trains.has(key)) trains.set(key, { trainNumber: leg.trainNumber, originStartDate: leg.originStartDate });
    }
    // Push the next check forward immediately so a crash does not cause a hot loop.
    j.nextCheckAt = new Date(ctx.now().getTime() + ctx.config.evaluationIntervalMinutes * 60_000).toISOString();
    j.gsi2sk = j.nextCheckAt;
    await ctx.store.put(j);
  }
  summary.uniqueTrains = trains.size;

  let budget = ctx.config.maxTrainsPerRun;
  const emittedTrains = new Set<string>();
  for (const t of trains.values()) {
    if (budget <= 0) { summary.skippedByBudget++; continue; }
    budget--;
    try {
      const live = await getLiveStatus(ctx, t.trainNumber, t.originStartDate, { force: true });
      if (live) summary.refreshed++;
      else summary.failed++;
    } catch (err) {
      summary.failed++;
      ctx.logger.warn('Live refresh failed for train', { trainNumber: t.trainNumber, error: err instanceof Error ? err.message : String(err) });
    }
    // Emit even after a failure so journeys are re-evaluated with stale data (fog mode).
    try {
      await emit(ctx, 'TrainUpdateIngested', { trainNumber: t.trainNumber, originStartDate: t.originStartDate, at: nowIso });
      summary.eventsEmitted++;
      emittedTrains.add(t.trainNumber);
    } catch (err) {
      ctx.logger.error('Failed to emit TrainUpdateIngested', { trainNumber: t.trainNumber, error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (!ctx.config.eventBusName && !ctx.emitEvent) {
    // Local mode: evaluate inline.
    for (const j of due) {
      try {
        await evaluateJourney(ctx, j);
        summary.evaluatedInline++;
      } catch (err) {
        ctx.logger.error('Inline evaluation failed', { journeyId: j.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  ctx.logger.info('Ingestion run complete', { ...summary });
  return summary;
}

let cached: AppContext | null = null;

export async function handler(): Promise<IngestSummary> {
  const ctx = cached ??= createRuntime(process.env);
  return runIngestion(ctx);
}

export { journeysWatchingTrain };
