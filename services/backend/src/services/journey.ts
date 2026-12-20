/**
 * Journey lifecycle: validation, creation, evaluation, alternatives and what-if.
 */
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_POLICY,
  DEFAULT_PREFERENCES,
  ProviderError,
  applyWhatIf,
  assessConnection,
  decideAlert,
  rankAlternatives,
  resolvePolicy,
  type AccessibilityNeed,
  type AlternativeCandidate,
  type CalibrationData,
  type ConnectionAssessment,
  type ConnectionInput,
  type InterchangeContext,
  type NotificationPreferences,
  type ProviderLiveStatus,
  type ProviderScheduleStop,
  type RailwayProvider,
  type StationComplexity,
  type TrainSnapshot,
  type VerificationStatus,
  type WhatIfScenario,
} from '@fogmode/core';
import type { AppContext } from '../context.js';
import type { AlertHistoryItem, AlternativesState, CalibrationSample, JourneyLeg, JourneyRecord, LastSnapshotState, UserRecord } from '../domain.js';
import { getProvider, getSchedule, loadStationTransferDataset, providerErrorResponse, snapshotAtStation, withProvider } from './rail.js';
import { notifierFor } from './notifier.js';

const IST_OFFSET = '+05:30';
const MINUTE = 60_000;

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
  }
}

export function istDateOf(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const ms = Date.parse(`${date}T00:00:00${IST_OFFSET}`);
  if (!Number.isFinite(ms)) return null;
  // Reject impossible dates such as 2026-02-30 (JS rolls them over).
  const check = new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);
  return check === date ? date : null;
}

export function addIstDays(date: string, days: number): string {
  const ms = Date.parse(`${date}T00:00:00${IST_OFFSET}`);
  return new Date(ms + days * 1440 * MINUTE + 5.5 * 3600_000).toISOString().slice(0, 10);
}

export function todayIst(now: Date): string {
  return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

function istMs(date: string, time: string): number {
  const [h, m] = time.split(':').map(Number);
  return Date.parse(`${date}T00:00:00${IST_OFFSET}`) + (h * 60 + m) * MINUTE;
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------
// Preferences and user profile
// ---------------------------------------------------------------------------

export async function ensureUser(ctx: AppContext, claims: { sub: string; email?: string }): Promise<UserRecord> {
  const pk = `USER#${claims.sub}`;
  const existing = (await ctx.store.get(pk, 'PROFILE')) as unknown as UserRecord | null;
  if (existing) return existing;
  const user: UserRecord = { pk, sk: 'PROFILE', id: claims.sub, email: claims.email ?? '', createdAt: ctx.now().toISOString() };
  await ctx.store.put(user);
  return user;
}

export async function getPreferences(ctx: AppContext, userId: string): Promise<NotificationPreferences> {
  const item = await ctx.store.get(`USER#${userId}`, 'PREF');
  if (!item) return { ...DEFAULT_PREFERENCES };
  return {
    enabled: item.enabled !== false,
    minSeverity: (item.minSeverity as NotificationPreferences['minSeverity']) ?? DEFAULT_PREFERENCES.minSeverity,
    quietHours: (item.quietHours as NotificationPreferences['quietHours']) ?? null,
    cooldownMinutes: typeof item.cooldownMinutes === 'number' ? item.cooldownMinutes : DEFAULT_PREFERENCES.cooldownMinutes,
    channels: Array.isArray(item.channels) ? (item.channels as NotificationPreferences['channels']) : DEFAULT_PREFERENCES.channels,
  };
}

export async function savePreferences(ctx: AppContext, userId: string, patch: Partial<NotificationPreferences>): Promise<NotificationPreferences> {
  const current = await getPreferences(ctx, userId);
  const next: NotificationPreferences = { ...current, ...patch };
  if (typeof next.enabled !== 'boolean') throw new ApiError(400, 'INVALID_PREFERENCE', 'enabled must be true or false.');
  if (!['WATCH', 'WARNING', 'CRITICAL'].includes(next.minSeverity)) throw new ApiError(400, 'INVALID_PREFERENCE', 'minSeverity must be WATCH, WARNING or CRITICAL.');
  if (next.quietHours != null) {
    const { startHour, endHour } = next.quietHours;
    if (!Number.isInteger(startHour) || !Number.isInteger(endHour) || startHour < 0 || startHour > 23 || endHour < 0 || endHour > 23) {
      throw new ApiError(400, 'INVALID_PREFERENCE', 'Quiet hours must use whole hours between 0 and 23.');
    }
  }
  if (next.channels != null) {
    const allowedChannels = ['push', 'sms', 'email'];
    if (!Array.isArray(next.channels) || next.channels.some((c) => typeof c !== 'string' || !allowedChannels.includes(c))) {
      throw new ApiError(400, 'INVALID_PREFERENCE', 'channels must be a list containing only push, sms or email.');
    }
    next.channels = Array.from(new Set(next.channels)) as NotificationPreferences['channels'];
  }
  if (typeof next.cooldownMinutes !== 'number' || !Number.isFinite(next.cooldownMinutes)) {
    throw new ApiError(400, 'INVALID_PREFERENCE', 'cooldownMinutes must be a number.');
  }
  next.cooldownMinutes = Math.max(5, Math.min(240, Math.round(next.cooldownMinutes)));
  await ctx.store.put({ pk: `USER#${userId}`, sk: 'PREF', ...next, updatedAt: ctx.now().toISOString() });
  return next;
}

// ---------------------------------------------------------------------------
// Journey validation / creation
// ---------------------------------------------------------------------------

export interface CreateJourneyInput {
  name?: string;
  originCode: string;
  originName?: string;
  destinationCode: string;
  destinationName?: string;
  interchangeCode: string;
  interchangeName?: string;
  /** Date (YYYY-MM-DD, IST) at which the passenger boards the first train. */
  travelDate: string;
  /** Optional: date at which the connecting train departs the interchange. */
  secondTravelDate?: string;
  firstTrainNumber: string;
  secondTrainNumber: string;
  /** Optional access need at the interchange: NONE (default), STEP_FREE or ASSISTANCE. */
  accessibilityNeed?: AccessibilityNeed;
}

export interface JourneyPreview {
  accessibilityNeed: AccessibilityNeed;
  originCode: string; originName: string;
  destinationCode: string; destinationName: string;
  interchangeCode: string; interchangeName: string;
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

function requireCode(v: unknown, field: string, max = 12): string {
  if (typeof v !== 'string') throw new ApiError(400, 'INVALID_INPUT', `${field} is required.`);
  const s = v.trim().toUpperCase();
  if (!s || s.length > max || !/^[A-Z0-9 _/-]+$/.test(s)) throw new ApiError(400, 'INVALID_INPUT', `${field} is not a valid station code.`);
  return s;
}

function requireTrain(v: unknown, field: string): string {
  if (typeof v !== 'string') throw new ApiError(400, 'INVALID_INPUT', `${field} is required.`);
  const s = v.trim();
  if (!/^[0-9A-Za-z][0-9A-Za-z _/-]{0,19}$/.test(s)) throw new ApiError(400, 'INVALID_INPUT', `${field} is not a valid train number.`);
  return s;
}

function findStop(stops: ProviderScheduleStop[], code: string): ProviderScheduleStop | null {
  const wanted = code.toUpperCase();
  return stops.find((s) => s.code.toUpperCase() === wanted) ?? null;
}

function dayOf(stop: ProviderScheduleStop, kind: 'arrival' | 'departure', fallback: number): number {
  const v = kind === 'arrival' ? stop.arrivalDay : stop.departureDay;
  return v != null && v >= 1 ? v : fallback;
}

function timeOf(stop: ProviderScheduleStop, kind: 'arrival' | 'departure'): string | null {
  return (kind === 'arrival' ? stop.arrivalTime : stop.departureTime) ?? (kind === 'arrival' ? stop.departureTime : stop.arrivalTime);
}

/** Validates the journey against real timetable data and returns the concrete plan. Does not write anything. */
export async function previewJourney(ctx: AppContext, input: CreateJourneyInput): Promise<{ preview: JourneyPreview; legs: JourneyLeg[] }> {
  const originCode = requireCode(input.originCode, 'originCode');
  const destinationCode = requireCode(input.destinationCode, 'destinationCode');
  const interchangeCode = requireCode(input.interchangeCode, 'interchangeCode');
  const firstTrainNumber = requireTrain(input.firstTrainNumber, 'firstTrainNumber');
  const secondTrainNumber = requireTrain(input.secondTrainNumber, 'secondTrainNumber');

  if (originCode === interchangeCode) throw new ApiError(400, 'INVALID_JOURNEY', 'Origin and interchange must be different stations.');
  if (interchangeCode === destinationCode) throw new ApiError(400, 'INVALID_JOURNEY', 'Interchange and destination must be different stations.');
  if (originCode === destinationCode) throw new ApiError(400, 'INVALID_JOURNEY', 'Origin and destination must be different stations.');
  if (firstTrainNumber === secondTrainNumber) throw new ApiError(400, 'INVALID_JOURNEY', 'The incoming and connecting trains must be different services.');
  const accessibilityNeed: AccessibilityNeed = input.accessibilityNeed == null ? 'NONE' : input.accessibilityNeed;
  if (!['NONE', 'STEP_FREE', 'ASSISTANCE'].includes(accessibilityNeed)) {
    throw new ApiError(400, 'INVALID_INPUT', 'accessibilityNeed must be NONE, STEP_FREE or ASSISTANCE.');
  }

  const travelDate = typeof input.travelDate === 'string' ? istDateOf(input.travelDate) : null;
  if (!travelDate) throw new ApiError(400, 'INVALID_DATE', 'Travel date must be a valid date in YYYY-MM-DD format.');
  const today = todayIst(ctx.now());
  if (travelDate < addIstDays(today, -1)) throw new ApiError(400, 'INVALID_DATE', 'Travel date cannot be in the past.');
  if (travelDate > addIstDays(today, 120)) throw new ApiError(400, 'INVALID_DATE', 'Travel date must be within the next 120 days.');
  if (input.secondTravelDate && !istDateOf(input.secondTravelDate)) throw new ApiError(400, 'INVALID_DATE', 'Second travel date is not valid.');

  const [firstSchedule, secondSchedule] = await Promise.all([getSchedule(ctx, firstTrainNumber), getSchedule(ctx, secondTrainNumber)]);
  if (!firstSchedule) throw new ApiError(422, 'TRAIN_NOT_FOUND', `Train ${firstTrainNumber} was not found by the railway data provider.`);
  if (!secondSchedule) throw new ApiError(422, 'TRAIN_NOT_FOUND', `Train ${secondTrainNumber} was not found by the railway data provider.`);

  const board1 = findStop(firstSchedule.stops, originCode);
  const interchange1 = findStop(firstSchedule.stops, interchangeCode);
  if (!board1) throw new ApiError(422, 'STATION_NOT_ON_ROUTE', `Train ${firstTrainNumber} does not stop at ${originCode}.`);
  if (!interchange1) throw new ApiError(422, 'STATION_NOT_ON_ROUTE', `Train ${firstTrainNumber} does not stop at ${interchangeCode}.`);
  if (board1.sequence >= interchange1.sequence) throw new ApiError(422, 'INVALID_ROUTE_ORDER', `Train ${firstTrainNumber} reaches ${interchangeCode} before ${originCode}. Check the direction of travel.`);

  const board2 = findStop(secondSchedule.stops, interchangeCode);
  const alight2 = findStop(secondSchedule.stops, destinationCode);
  if (!board2) throw new ApiError(422, 'STATION_NOT_ON_ROUTE', `Train ${secondTrainNumber} does not stop at ${interchangeCode}.`);
  if (!alight2) throw new ApiError(422, 'STATION_NOT_ON_ROUTE', `Train ${secondTrainNumber} does not stop at ${destinationCode}.`);
  if (board2.sequence >= alight2.sequence) throw new ApiError(422, 'INVALID_ROUTE_ORDER', `Train ${secondTrainNumber} reaches ${destinationCode} before ${interchangeCode}. Check the direction of travel.`);

  const notes: string[] = [];
  const boardDay1 = dayOf(board1, 'departure', 1);
  const alightDay1 = dayOf(interchange1, 'arrival', boardDay1);
  const originStart1 = addIstDays(travelDate, -(boardDay1 - 1));
  const firstAlightDate = addIstDays(originStart1, alightDay1 - 1);
  const firstArrTime = timeOf(interchange1, 'arrival');

  const boardDay2 = dayOf(board2, 'departure', 1);
  const alightDay2 = dayOf(alight2, 'arrival', boardDay2);
  const secondBoardTime = timeOf(board2, 'departure');

  // Choose the date the connecting train leaves the interchange.
  let secondBoardDate: string;
  if (input.secondTravelDate) {
    secondBoardDate = input.secondTravelDate;
  } else {
    secondBoardDate = firstAlightDate;
    if (secondBoardTime && firstArrTime && secondBoardTime <= firstArrTime) {
      secondBoardDate = addIstDays(firstAlightDate, 1);
      notes.push('The connecting train departs after midnight, so its journey date is the next day.');
    }
  }
  if (firstAlightDate !== travelDate) notes.push(`Train ${firstTrainNumber} reaches ${interchangeCode} on ${firstAlightDate}.`);

  const arrivalMs = firstArrTime ? istMs(firstAlightDate, firstArrTime) : null;
  const departureMs = secondBoardTime ? istMs(secondBoardDate, secondBoardTime) : null;
  if (arrivalMs != null && departureMs != null && departureMs <= arrivalMs) {
    throw new ApiError(422, 'CONNECTING_DEPARTS_BEFORE_ARRIVAL', `Train ${secondTrainNumber} departs ${interchangeCode} on ${secondBoardDate} before train ${firstTrainNumber} arrives. Choose a later connecting service or date.`);
  }
  const originStart2 = addIstDays(secondBoardDate, -(boardDay2 - 1));
  const secondAlightDate = addIstDays(originStart2, alightDay2 - 1);
  const scheduledConnectionMinutes = arrivalMs != null && departureMs != null ? Math.round((departureMs - arrivalMs) / MINUTE) : null;
  if (scheduledConnectionMinutes != null && scheduledConnectionMinutes < 5) {
    throw new ApiError(422, 'CONNECTION_TOO_TIGHT', `The scheduled gap at ${interchangeCode} is only ${scheduledConnectionMinutes} minutes. This is not a feasible connection.`);
  }

  const now = ctx.now().toISOString();
  const journeyId = 'preview';
  const legs: JourneyLeg[] = [
    {
      pk: `JOURNEY#${journeyId}`, sk: 'LEG#0', journeyId, legIndex: 0, role: 'INCOMING',
      trainNumber: firstTrainNumber, trainName: firstSchedule.trainName, source: firstSchedule.source,
      board: { code: originCode, name: board1.name, time: timeOf(board1, 'departure'), day: boardDay1 },
      alight: { code: interchangeCode, name: interchange1.name, time: firstArrTime, day: alightDay1 },
      travelDate, monitorStationCode: interchangeCode, monitorDate: firstAlightDate, originStartDate: originStart1, createdAt: now,
    },
    {
      pk: `JOURNEY#${journeyId}`, sk: 'LEG#1', journeyId, legIndex: 1, role: 'CONNECTING',
      trainNumber: secondTrainNumber, trainName: secondSchedule.trainName, source: secondSchedule.source,
      board: { code: interchangeCode, name: board2.name, time: secondBoardTime, day: boardDay2 },
      alight: { code: destinationCode, name: alight2.name, time: timeOf(alight2, 'arrival'), day: alightDay2 },
      travelDate: secondBoardDate, monitorStationCode: interchangeCode, monitorDate: secondBoardDate, originStartDate: originStart2, createdAt: now,
    },
  ];

  const preview: JourneyPreview = {
    accessibilityNeed,
    originCode, originName: (input.originName?.trim() || board1.name).slice(0, 80),
    destinationCode, destinationName: (input.destinationName?.trim() || alight2.name).slice(0, 80),
    interchangeCode, interchangeName: (input.interchangeName?.trim() || interchange1.name).slice(0, 80),
    travelDate,
    firstTrain: {
      number: firstTrainNumber, name: firstSchedule.trainName, boardCode: originCode, boardName: board1.name, boardTime: timeOf(board1, 'departure'),
      alightCode: interchangeCode, alightName: interchange1.name, alightTime: firstArrTime, alightDate: firstAlightDate, runDays: firstSchedule.runDays,
    },
    secondTrain: {
      number: secondTrainNumber, name: secondSchedule.trainName, boardCode: interchangeCode, boardName: board2.name, boardTime: secondBoardTime,
      boardDate: secondBoardDate, alightCode: destinationCode, alightName: alight2.name, alightTime: timeOf(alight2, 'arrival'), alightDate: secondAlightDate, runDays: secondSchedule.runDays,
    },
    scheduledArrivalAtInterchange: arrivalMs != null ? toIso(arrivalMs) : null,
    scheduledDepartureFromInterchange: departureMs != null ? toIso(departureMs) : null,
    scheduledConnectionMinutes,
    overnight: secondBoardDate !== firstAlightDate,
    notes,
    provider: firstSchedule.source,
    previewedAt: now,
  };
  return { preview, legs };
}

export async function createJourney(ctx: AppContext, userId: string, input: CreateJourneyInput): Promise<{ journey: JourneyRecord; legs: JourneyLeg[] }> {
  const { preview, legs } = await previewJourney(ctx, input);
  const id = randomUUID();
  const nowIso = ctx.now().toISOString();
  const interchangeComplexity = await stationComplexity(ctx, preview.interchangeCode);
  const name = (input.name?.trim() || `${preview.originCode} to ${preview.destinationCode}`).slice(0, 80);

  const fixedLegs: JourneyLeg[] = legs.map((l) => ({ ...l, journeyId: id, pk: `JOURNEY#${id}`, createdAt: nowIso }));
  const nextCheckAt = new Date(ctx.now().getTime() + 1000).toISOString();
  const journey: JourneyRecord = {
    pk: `JOURNEY#${id}`, sk: 'META', id, userId, name, status: 'ACTIVE',
    originCode: preview.originCode, originName: preview.originName,
    destinationCode: preview.destinationCode, destinationName: preview.destinationName,
    interchangeCode: preview.interchangeCode, interchangeName: preview.interchangeName,
    interchangeComplexity,
    accessibilityNeed: preview.accessibilityNeed,
    travelDate: preview.travelDate,
    firstTrainNumber: preview.firstTrain.number, firstTrainName: preview.firstTrain.name,
    secondTrainNumber: preview.secondTrain.number, secondTrainName: preview.secondTrain.name,
    departAtInterchangeDate: fixedLegs[1].monitorDate,
    createdAt: nowIso, updatedAt: nowIso, lastEvaluatedAt: null, lastEvaluatedRisk: null, lastEvaluatedProbability: null,
    nextCheckAt, evaluationCount: 0, latest: null, previous: null, alternatives: null, lastError: null,
    gsi1pk: `USER#${userId}`, gsi1sk: `JOURNEY#${nowIso}#${id}`,
    gsi2pk: 'ACTIVE', gsi2sk: nextCheckAt,
  };

  // Idempotency guard: one active journey per user + train pair + travel date.
  const dup = await ctx.store.putIfAbsent({
    pk: `JOURNEYDEDUPE#${userId}#${preview.firstTrain.number}#${preview.secondTrain.number}#${preview.travelDate}`, sk: 'LOCK',
    journeyId: id, createdAt: nowIso,
    ttl: Math.floor(ctx.now().getTime() / 1000) + 30 * 24 * 3600,
  });
  if (!dup) {
    const existing = await ctx.store.get(`JOURNEYDEDUPE#${userId}#${preview.firstTrain.number}#${preview.secondTrain.number}#${preview.travelDate}`, 'LOCK');
    // Allow recreation if the earlier journey was archived or completed.
    const prev = existing?.journeyId ? (await ctx.store.get(`JOURNEY#${existing.journeyId}`, 'META')) as unknown as JourneyRecord | null : null;
    if (prev && prev.status === 'ACTIVE') {
      throw new ApiError(409, 'JOURNEY_EXISTS', 'You already monitor a journey for these trains on this date.', { journeyId: prev.id });
    }
    await ctx.store.put({ pk: `JOURNEYDEDUPE#${userId}#${preview.firstTrain.number}#${preview.secondTrain.number}#${preview.travelDate}`, sk: 'LOCK', journeyId: id, createdAt: nowIso, ttl: Math.floor(ctx.now().getTime() / 1000) + 30 * 24 * 3600 });
  }

  await ctx.store.put(journey);
  for (const leg of fixedLegs) await ctx.store.put(leg);
  for (const leg of fixedLegs) {
    await ctx.store.put({
      pk: `JOURNEY#${id}`, sk: `WATCH#${leg.trainNumber}`, journeyId: id, trainNumber: leg.trainNumber, role: leg.role,
      gsi3pk: `TRAIN#${leg.trainNumber}`, gsi3sk: `JOURNEY#${id}`,
    });
  }
  ctx.logger.info('Journey created', { journeyId: id, userId, firstTrainNumber: preview.firstTrain.number, secondTrainNumber: preview.secondTrain.number });
  return { journey, legs: fixedLegs };
}

function finiteNumberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

async function stationComplexity(ctx: AppContext, code: string): Promise<StationComplexity> {
  const cached = await ctx.store.get(`STATION#${code}`, 'META');
  const meta: Record<string, unknown> = cached ? { ...cached } : { code };
  let complexity: StationComplexity | null = cached && typeof cached.complexity === 'string' ? (cached.complexity as StationComplexity) : null;
  if (complexity == null) {
    try {
      const provider = await getProvider(ctx);
      if (provider) {
        const station = await withProvider(ctx, 'get_station_information', (p) => p.getStationInformation(code));
        if (station) {
          const { complexityForStation } = await import('@fogmode/core');
          complexity = complexityForStation(station);
          Object.assign(meta, { code: station.code, name: station.name, source: station.source, platforms: station.platforms ?? null });
        }
      }
    } catch (err) {
      ctx.logger.warn('Station complexity lookup failed; using MEDIUM', { code, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (complexity == null) complexity = 'MEDIUM';

  // Optional authorised station transfer dataset. Values are stored with their source;
  // nothing is invented when the dataset does not cover this station.
  const dataset = await loadStationTransferDataset(ctx);
  const entry = dataset ? dataset.stations[code.toUpperCase()] ?? dataset.stations[code] : null;
  if (dataset && entry && typeof entry === 'object') {
    if (finiteNumberOrNull(entry.measuredWalkMinutes) != null) meta.measuredWalkMinutes = entry.measuredWalkMinutes;
    if (finiteNumberOrNull(entry.walkingDistanceMetres) != null) meta.walkingDistanceMetres = entry.walkingDistanceMetres;
    if (typeof entry.stepFree === 'boolean') meta.stepFree = entry.stepFree;
    if (Array.isArray(entry.platformTransferMinutes)) meta.platformTransferMinutes = entry.platformTransferMinutes;
    meta.transferSource = typeof entry.source === 'string' && entry.source.trim() ? entry.source.trim() : dataset.source;
    meta.transferUpdatedAt = ctx.now().toISOString();
  }
  await ctx.store.put({ ...meta, pk: `STATION#${code}`, sk: 'META', code, complexity, updatedAt: ctx.now().toISOString() });
  return complexity;
}

/** Builds the interchange context from stored station metadata and the passenger access need. */
async function interchangeContextFor(ctx: AppContext, journey: JourneyRecord): Promise<InterchangeContext> {
  const meta = await ctx.store.get(`STATION#${journey.interchangeCode}`, 'META');
  const platformTransferMinutes = Array.isArray(meta?.platformTransferMinutes)
    ? (meta!.platformTransferMinutes as InterchangeContext['platformTransferMinutes'])
    : null;
  return {
    code: journey.interchangeCode,
    name: journey.interchangeName,
    complexity: journey.interchangeComplexity,
    minTransferMinutes: null,
    walkingDistanceMetres: finiteNumberOrNull(meta?.walkingDistanceMetres),
    measuredWalkMinutes: finiteNumberOrNull(meta?.measuredWalkMinutes),
    stepFree: typeof meta?.stepFree === 'boolean' ? meta.stepFree : null,
    accessibilityNeed: journey.accessibilityNeed ?? 'NONE',
    platformTransferMinutes,
    transferSource: typeof meta?.transferSource === 'string' ? meta.transferSource : null,
  };
}

export async function getJourney(ctx: AppContext, userId: string, journeyId: string): Promise<JourneyRecord> {
  if (!/^[0-9a-f-]{36}$/i.test(journeyId)) throw new ApiError(404, 'NOT_FOUND', 'Journey not found.');
  const journey = (await ctx.store.get(`JOURNEY#${journeyId}`, 'META')) as unknown as JourneyRecord | null;
  // Return 404 (not 403) for other users' journeys so existence is not leaked.
  if (!journey || journey.userId !== userId) throw new ApiError(404, 'NOT_FOUND', 'Journey not found.');
  return journey;
}

export async function getJourneyLegs(ctx: AppContext, journeyId: string): Promise<JourneyLeg[]> {
  const legs = (await ctx.store.query(`JOURNEY#${journeyId}`, { skPrefix: 'LEG#' })) as unknown as JourneyLeg[];
  return legs.sort((a, b) => a.legIndex - b.legIndex);
}

export async function listJourneys(ctx: AppContext, userId: string, limit = 50): Promise<JourneyRecord[]> {
  const items = (await ctx.store.query(`USER#${userId}`, { index: 'GSI1', skPrefix: 'JOURNEY#', reverse: true, limit })) as unknown as JourneyRecord[];
  return items;
}

export async function archiveJourney(ctx: AppContext, userId: string, journeyId: string): Promise<void> {
  const journey = await getJourney(ctx, userId, journeyId);
  await ctx.store.put({ ...journey, status: 'ARCHIVED', gsi2pk: 'INACTIVE', nextCheckAt: null, updatedAt: ctx.now().toISOString() });
}

// ---------------------------------------------------------------------------
// Live evaluation
// ---------------------------------------------------------------------------

async function calibrationFor(ctx: AppContext, trainNumber: string, role: 'arrival' | 'departure'): Promise<{ sd: number | null; bias: number | null; samples: number }> {
  const items = (await ctx.store.query(`CALIB#${trainNumber}`, { skPrefix: `SAMPLE#${role}#`, limit: 200 })) as unknown as CalibrationSample[];
  if (items.length < DEFAULT_POLICY.minCalibrationSamples) return { sd: null, bias: null, samples: items.length };
  const errs = items.map((i) => i.errorMinutes).filter((n) => Number.isFinite(n));
  if (errs.length < DEFAULT_POLICY.minCalibrationSamples) return { sd: null, bias: null, samples: errs.length };
  const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
  const variance = errs.reduce((a, b) => a + (b - mean) ** 2, 0) / (errs.length - 1);
  // errorMinutes = predicted - actual. Mean error is the systematic bias of this train's predictions.
  return { sd: Math.sqrt(variance), bias: mean, samples: errs.length };
}

async function recordCalibrationSample(ctx: AppContext, trainNumber: string, role: 'arrival' | 'departure', errorMinutes: number, nowIso: string): Promise<void> {
  if (!Number.isFinite(errorMinutes) || Math.abs(errorMinutes) > 240) return;
  await ctx.store.put({
    pk: `CALIB#${trainNumber}`, sk: `SAMPLE#${role}#${nowIso}`, trainNumber, role, errorMinutes, observedAt: nowIso,
    ttl: Math.floor(ctx.now().getTime() / 1000) + 180 * 24 * 3600,
  });
}

export interface LiveInputs {
  first: TrainSnapshot;
  second: TrainSnapshot;
  base: ConnectionInput;
}

export async function buildLiveInputs(ctx: AppContext, journey: JourneyRecord, legs: JourneyLeg[], opts: { forceLive?: boolean } = {}): Promise<LiveInputs> {
  const nowIso = ctx.now().toISOString();
  const leg0 = legs[0];
  const leg1 = legs[1];
  if (!leg0 || !leg1) throw new ApiError(500, 'JOURNEY_CORRUPT', 'Journey legs are missing.');
  const [a, b] = await Promise.all([
    snapshotAtStation(ctx, { trainNumber: leg0.trainNumber, stationCode: leg0.monitorStationCode, stationDate: leg0.monitorDate, originStartDate: leg0.monitorDate ? leg0.originStartDate : leg0.originStartDate, nowIso, forceLive: opts.forceLive }),
    snapshotAtStation(ctx, { trainNumber: leg1.trainNumber, stationCode: leg1.monitorStationCode, stationDate: leg1.monitorDate, originStartDate: leg1.originStartDate, nowIso, forceLive: opts.forceLive }),
  ]);
  void leg0.monitorDate;
  const interchange = await interchangeContextFor(ctx, journey);
  const base: ConnectionInput = {
    first: a.snapshot,
    second: b.snapshot,
    now: nowIso,
    interchange,
  };
  return { first: a.snapshot, second: b.snapshot, base };
}

function pickPlatformChange(prev: LastSnapshotState | null, first: TrainSnapshot, second: TrainSnapshot): { trainNumber: string; from: string | null; to: string | null } | null {
  if (!prev) return null;
  if (prev.secondPlatform && second.platform && prev.secondPlatform !== second.platform) {
    return { trainNumber: second.trainNumber, from: prev.secondPlatform, to: second.platform };
  }
  if (prev.firstPlatform && first.platform && prev.firstPlatform !== first.platform) {
    return { trainNumber: first.trainNumber, from: prev.firstPlatform, to: first.platform };
  }
  return null;
}

export async function discoverAlternatives(ctx: AppContext, journey: JourneyRecord, base: ConnectionInput, nowIso: string): Promise<AlternativesState> {
  const baseState: AlternativesState = {
    supported: false, retrievedAt: nowIso, options: [], rejectedCount: 0,
    message: 'Alternatives cannot currently be verified. The railway data provider did not return usable onward services for this date.',
  };
  let providerResult: Awaited<ReturnType<RailwayProvider['getAlternativeServices']>>;
  try {
    providerResult = await withProvider(ctx, 'get_alternative_services', (p) =>
      p.getAlternativeServices({ from: journey.interchangeCode, to: journey.destinationCode, date: journey.departAtInterchangeDate, notBeforeIso: nowIso }),
    );
  } catch (err) {
    if (err instanceof ProviderError) {
      const r = providerErrorResponse(err);
      return { ...baseState, message: `Alternatives cannot currently be verified: ${r.message}` };
    }
    throw err;
  }

  const candidates: AlternativeCandidate[] = providerResult
    .filter((c) => c.departureIso != null && c.arrivalIso != null)
    .map((c) => {
      const hasLiveExpected = c.liveStatus != null && c.liveStatus !== 'scheduled' && c.liveDelayMinutes != null;
      const verification: VerificationStatus = hasLiveExpected ? 'estimated' : 'unverified';
      return {
        trainNumber: c.trainNumber, trainName: c.trainName,
        departureIso: c.departureIso as string,
        scheduledDepartureIso: c.scheduledDepartureIso,
        arrivalIso: c.arrivalIso,
        durationMinutes: c.durationMinutes,
        liveDelayMinutes: c.liveDelayMinutes,
        source: c.source, retrievedAt: c.retrievedAt, verification,
        providerLive: false,
      };
    });

  const ranked = rankAlternatives({
    base: { ...base, now: nowIso },
    currentConnectingTrainNumber: journey.secondTrainNumber,
    candidates,
    now: nowIso,
  });

  const searched = providerResult.length;
  let message: string;
  if (ranked.options.length > 0) {
    message = `${ranked.options.length} later service${ranked.options.length === 1 ? '' : 's'} found by ${PROVIDER_LABEL} for ${journey.departAtInterchangeDate}. Times come from the provider timetable; live status for alternative services is not verified unless marked.`;
  } else if (searched === 0) {
    message = `No onward services from ${journey.interchangeCode} to ${journey.destinationCode} were returned by the provider for ${journey.departAtInterchangeDate}. Alternatives cannot currently be verified.`;
  } else {
    message = `${searched} service${searched === 1 ? '' : 's'} were returned by the provider, but none had an acceptable connection probability from your expected arrival. Alternatives cannot currently be verified.`;
  }
  return { supported: true, retrievedAt: nowIso, options: ranked.options, rejectedCount: ranked.rejected.length, message };
}

const PROVIDER_LABEL = 'RailRadar';

export interface EvaluationResult {
  journey: JourneyRecord;
  assessment: ConnectionAssessment | null;
  alert: AlertHistoryItem | null;
  error?: { code: string; message: string };
}

export async function evaluateJourney(ctx: AppContext, journey: JourneyRecord, opts: { forceLive?: boolean } = {}): Promise<EvaluationResult> {
  const now = ctx.now();
  const nowIso = now.toISOString();
  const legs = await getJourneyLegs(ctx, journey.id);
  let inputs: LiveInputs;
  try {
    inputs = await buildLiveInputs(ctx, journey, legs, opts);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const updated: JourneyRecord = {
      ...journey, lastError: { at: nowIso, message: message.slice(0, 300) }, updatedAt: nowIso,
      nextCheckAt: new Date(now.getTime() + ctx.config.evaluationIntervalMinutes * MINUTE).toISOString(),
    };
    updated.gsi2sk = updated.nextCheckAt ?? nowIso;
    await ctx.store.put(updated);
    await ctx.store.put({ pk: 'OPS#EVAL', sk: `ERROR#${nowIso}`, journeyId: journey.id, code: 'RAIL_DATA_UNAVAILABLE', message: message.slice(0, 300), createdAt: nowIso, ttl: Math.floor(now.getTime() / 1000) + 14 * 24 * 3600 }).catch(() => undefined);
    ctx.logger.error('Journey evaluation failed while loading railway data', { journeyId: journey.id, error: message });
    return { journey: updated, assessment: null, alert: null, error: { code: 'RAIL_DATA_UNAVAILABLE', message } };
  }

  const { first, second, base } = inputs;
  const [calA, calD] = await Promise.all([
    calibrationFor(ctx, first.trainNumber, 'arrival'),
    calibrationFor(ctx, second.trainNumber, 'departure'),
  ]);
  const calibration: CalibrationData = {
    firstArrivalErrorSdMinutes: calA.sd,
    secondDepartureErrorSdMinutes: calD.sd,
    firstArrivalBiasMinutes: calA.bias,
    secondDepartureBiasMinutes: calD.bias,
    samples: Math.min(calA.samples, calD.samples),
  };
  const assessment = assessConnection({ ...base, calibration, now: nowIso });
  const prev = journey.previous;

  // Historical prediction-error sample: recorded once, when the actual arrival becomes known.
  if (first.actualArrival && prev?.firstActualArrival == null) {
    const predicted = (base.first.predictedArrival ?? base.first.scheduledArrival) as string | null;
    if (predicted) {
      const errMin = (Date.parse(predicted) - Date.parse(first.actualArrival)) / MINUTE;
      await recordCalibrationSample(ctx, first.trainNumber, 'arrival', errMin, nowIso).catch(() => undefined);
    }
  }

  // Alternatives when the connection is at risk.
  let alternatives: AlternativesState | null = journey.alternatives;
  let freshAlternatives = false;
  const atRisk = assessment.risk === 'AT_RISK' || assessment.risk === 'CRITICAL' || assessment.risk === 'MISSED';
  const alternativesOld = !journey.alternatives || (now.getTime() - Date.parse(journey.alternatives.retrievedAt)) > 10 * MINUTE;
  if (atRisk && (alternativesOld || journey.lastEvaluatedRisk !== assessment.risk)) {
    alternatives = await discoverAlternatives(ctx, journey, base, nowIso);
    freshAlternatives = alternatives.options.length > 0;
  }

  // Alert decision.
  const prefs = await getPreferences(ctx, journey.userId);
  const recentItems = (await ctx.store.query(`JOURNEY#${journey.id}`, { skPrefix: 'ALERT#', reverse: true, limit: 15 })) as unknown as AlertHistoryItem[];
  const platformChange = pickPlatformChange(prev, first, second);
  const firstDelayIncrease = first.delayMinutes != null && prev?.firstDelayMinutes != null ? first.delayMinutes - prev.firstDelayMinutes : null;
  const depShift = second.predictedDeparture && prev?.secondPredictedDeparture
    ? (Date.parse(second.predictedDeparture) - Date.parse(prev.secondPredictedDeparture)) / MINUTE
    : null;

  const decision = decideAlert({
    journeyId: journey.id, userId: journey.userId,
    previous: journey.latest, current: assessment, preferences: prefs,
    recentAlerts: recentItems.map((a) => ({ type: a.type as never, dedupeKey: a.dedupeKey, severity: a.severity as never, createdAt: a.createdAt })),
    now: nowIso, platformChange,
    firstDelayIncreaseMinutes: firstDelayIncrease,
    connectingDepartureShiftMinutes: Number.isFinite(depShift) ? depShift : null,
    alternativeAvailable: freshAlternatives || (alternatives?.options.length ?? 0) > 0 && journey.lastEvaluatedRisk !== assessment.risk,
  });

  let storedAlert: AlertHistoryItem | null = null;
  if (decision) {
    const cooldownMs = Math.max(60, (prefs.cooldownMinutes ?? 25) * 2) * MINUTE;
    const lock = await ctx.store.putIfAbsent({
      pk: `ALERTDEDUPE#${decision.dedupeKey}`, sk: 'LOCK', journeyId: journey.id, createdAt: nowIso,
      ttl: Math.floor((now.getTime() + cooldownMs) / 1000),
    });
    if (lock) {
      const notifier = notifierFor(ctx);
      const channels = prefs.channels ?? DEFAULT_PREFERENCES.channels ?? ['push', 'email'];
      const externalEnabled = channels.includes('email') || channels.includes('sms');
      let delivery: AlertHistoryItem['delivery'];
      if (!notifier) {
        delivery = { channel: 'NONE', status: 'SKIPPED_NOT_CONFIGURED', messageId: null, error: null };
      } else if (!externalEnabled) {
        // The passenger chose in-app only. The alert is still stored for the notification centre.
        delivery = { channel: 'NONE', status: 'SKIPPED_CHANNEL_DISABLED', messageId: null, error: null };
      } else {
        const out = await notifier.publish({ alert: decision, journey, preferences: prefs });
        delivery = { channel: 'SNS', status: out.status, messageId: out.messageId ?? null, error: out.error ?? null };
      }
      const skTs = nowIso;
      storedAlert = {
        pk: `JOURNEY#${journey.id}`, sk: `ALERT#${skTs}#${decision.id}`, gsi1pk: `USER#${journey.userId}`, gsi1sk: `ALERT#${skTs}#${decision.id}`,
        id: decision.id, journeyId: journey.id, userId: journey.userId, type: decision.type, severity: decision.severity,
        title: decision.title, what: decision.what, why: decision.why, action: decision.action,
        verified: decision.verified, estimated: decision.estimated, dedupeKey: decision.dedupeKey,
        risk: decision.risk, successProbability: decision.successProbability, createdAt: nowIso, readAt: null, delivery,
        ttl: Math.floor(now.getTime() / 1000) + 90 * 24 * 3600,
      };
      await ctx.store.put(storedAlert);
      await ctx.store.put({
        pk: 'OPS#EVAL', sk: `ALERT#${nowIso}#${journey.id}`, journeyId: journey.id, type: decision.type, severity: decision.severity, title: decision.title,
        delivery: delivery.status, createdAt: nowIso, ttl: Math.floor(now.getTime() / 1000) + 14 * 24 * 3600,
      }).catch(() => undefined);
      ctx.logger.info('Alert created', { journeyId: journey.id, type: decision.type, severity: decision.severity, delivery: delivery.status });
    }
  }

  // Prediction history record (TTL 30 days).
  await ctx.store.put({
    pk: `JOURNEY#${journey.id}`, sk: `PRED#${nowIso}`, journeyId: journey.id, createdAt: nowIso, assessment,
    ttl: Math.floor(now.getTime() / 1000) + 30 * 24 * 3600,
  });

  // Auto-complete journeys that are well past the connecting departure.
  const depMs = assessment.expectedDeparture ? Date.parse(assessment.expectedDeparture) : null;
  const finished = depMs != null && now.getTime() > depMs + (assessment.risk === 'MISSED' ? 30 : 180) * MINUTE;
  const status: JourneyRecord['status'] = finished ? 'COMPLETED' : journey.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE';
  const nextCheckAt = status === 'ACTIVE' ? new Date(now.getTime() + ctx.config.evaluationIntervalMinutes * MINUTE).toISOString() : null;

  const newPrev: LastSnapshotState = {
    risk: assessment.risk, successProbability: assessment.successProbability, reasonCode: assessment.reasonCode,
    firstDelayMinutes: first.delayMinutes ?? null, secondDelayMinutes: second.delayMinutes ?? null, firstPlatform: first.platform ?? null, secondPlatform: second.platform ?? null,
    secondPredictedDeparture: second.predictedDeparture ?? null, firstActualArrival: first.actualArrival ?? null,
    firstStatus: first.status, secondStatus: second.status,
  };

  const updated: JourneyRecord = {
    ...journey, status, latest: assessment, previous: newPrev, alternatives,
    lastEvaluatedAt: nowIso, lastEvaluatedRisk: assessment.risk, lastEvaluatedProbability: assessment.successProbability,
    nextCheckAt, evaluationCount: (journey.evaluationCount ?? 0) + 1, lastError: null, updatedAt: nowIso,
    gsi2pk: status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE', gsi2sk: nextCheckAt ?? nowIso,
  };
  await ctx.store.put(updated);
  return { journey: updated, assessment, alert: storedAlert };
}

export async function whatIf(ctx: AppContext, userId: string, journeyId: string, scenario: WhatIfScenario): Promise<{ baseline: ConnectionAssessment; hypothetical: ConnectionAssessment; scenario: WhatIfScenario; computedAt: string; notice: string }> {
  const journey = await getJourney(ctx, userId, journeyId);
  const legs = await getJourneyLegs(ctx, journey.id);
  const { base } = await buildLiveInputs(ctx, journey, legs, { forceLive: false });
  const nowIso = ctx.now().toISOString();
  const clean: WhatIfScenario = {
    firstExtraDelayMinutes: clampNum(scenario.firstExtraDelayMinutes, 0, 720),
    secondExtraDelayMinutes: clampNum(scenario.secondExtraDelayMinutes, 0, 720),
    extraTransferMinutes: clampNum(scenario.extraTransferMinutes, 0, 180),
    forcePlatformChange: scenario.forcePlatformChange === true,
  };
  const baseline = assessConnection({ ...base, now: nowIso });
  const hypothetical = assessConnection(applyWhatIf({ ...base, now: nowIso }, clean, nowIso));
  return {
    baseline, hypothetical, scenario: clean, computedAt: nowIso,
    notice: 'This is a hypothetical calculation. Your monitored journey has not been changed. Verified facts and estimates are listed separately.',
  };
}

function clampNum(v: unknown, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function resolveActivePolicy() {
  return resolvePolicy(undefined);
}

/** Ingestion support: list ACTIVE journeys due for a refresh. */
export async function dueJourneys(ctx: AppContext, limit: number): Promise<JourneyRecord[]> {
  const nowIso = ctx.now().toISOString();
  return (await ctx.store.query('ACTIVE', { index: 'GSI2', skLte: nowIso, limit })) as unknown as JourneyRecord[];
}

/** Evaluator support: journeys that watch a given train. */
export async function journeysWatchingTrain(ctx: AppContext, trainNumber: string): Promise<JourneyRecord[]> {
  const watch = await ctx.store.query(`TRAIN#${trainNumber}`, { index: 'GSI3', skPrefix: 'JOURNEY#', limit: 100 });
  const out: JourneyRecord[] = [];
  for (const w of watch) {
    const j = (await ctx.store.get(`JOURNEY#${w.journeyId}`, 'META')) as unknown as JourneyRecord | null;
    if (j && j.status === 'ACTIVE') out.push(j);
  }
  return out;
}

export type { ProviderLiveStatus };
