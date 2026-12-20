/**
 * FOG MODE API Lambda (API Gateway HTTP API v2, or the local dev server).
 * All business routes require a Cognito JWT (claims supplied by the API Gateway
 * JWT authorizer). The /auth/* routes exist only when ALLOW_DEV_AUTH=true and
 * are never enabled in the deployed stacks.
 */
import { createHmac, createPublicKey, createVerify, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Context } from 'aws-lambda';
import { ProviderError, type WhatIfScenario } from '@fogmode/core';
import type { AppContext } from '../context.js';
import { createRuntime } from '../runtime.js';
import type { AlertHistoryItem, JourneyRecord } from '../domain.js';
import { ApiError, archiveJourney, createJourney, ensureUser, evaluateJourney, getJourney, getJourneyLegs, getPreferences, listJourneys, previewJourney, savePreferences, todayIst, whatIf, type CreateJourneyInput } from '../services/journey.js';
import { getLiveStatus, getSchedule, providerErrorResponse, providerStatus as providerStatusPublic, searchStations, searchTrains } from '../services/rail.js';
import { chat as aiChat } from '../services/ai.js';
import { getCurrentWeather } from '../services/weather.js';
import { geocode as geoCode, directions as getDirections } from '../services/maps.js';

export interface ApiEvent {
  version?: string;
  routeKey?: string;
  rawPath?: string;
  rawQueryString?: string;
  queryStringParameters?: Record<string, string | undefined>;
  pathParameters?: Record<string, string | undefined>;
  headers?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: {
    http?: { method?: string; path?: string };
    authorizer?: { jwt?: { claims?: Record<string, unknown> } };
  };
}

export interface ApiResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

interface Auth {
  sub: string;
  email: string;
  groups: string[];
}

const BASE_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function corsHeaders(ctx: AppContext, origin?: string): Record<string, string> {
  const allowedList = [ctx.config.appBaseUrl, ...ctx.config.corsOrigins].filter(Boolean) as string[];
  let allowOrigin = '';
  if (ctx.config.local) allowOrigin = origin || '*';
  else if (origin) {
    const norm = origin.replace(/\/$/, '');
    if (allowedList.some((a) => a.replace(/\/$/, '') === norm)) allowOrigin = origin;
  }
  return allowOrigin ? { 'access-control-allow-origin': allowOrigin, vary: 'Origin' } : {};
}

function json(ctx: AppContext, statusCode: number, body: unknown, origin?: string): ApiResponse {
  return { statusCode, headers: { ...BASE_HEADERS, ...corsHeaders(ctx, origin) }, body: JSON.stringify(body) };
}

function errorResponse(ctx: AppContext, err: unknown, origin?: string): ApiResponse {
  if (err instanceof ApiError) {
    return json(ctx, err.status, { error: { code: err.code, message: err.message, ...(err.details ?? {}) } }, origin);
  }
  if (err instanceof ProviderError) {
    const r = providerErrorResponse(err);
    return json(ctx, r.status, { error: { code: r.code, message: r.message } }, origin);
  }
  ctx.logger.error('Unhandled API error', { error: err instanceof Error ? err.stack ?? err.message : String(err) });
  return json(ctx, 500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' } }, origin);
}

function parseBody<T = Record<string, unknown>>(event: ApiEvent): T {
  if (!event.body) return {} as T;
  let raw = event.body;
  if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
  if (raw.length > 64 * 1024) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as T;
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }
}

// ---------------------------------------------------------------------------
// Local development auth (never active in deployed environments)
// ---------------------------------------------------------------------------

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex');
}

export function signDevToken(secret: string, payload: { sub: string; email: string; exp: number }): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyDevToken(secret: string, token: string, nowMs: number): Auth | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { sub?: string; email?: string; exp?: number };
    if (!payload.sub || !payload.exp || payload.exp * 1000 < nowMs) return null;
    return { sub: payload.sub, email: payload.email ?? '', groups: [] };
  } catch {
    return null;
  }
}

async function devRegister(ctx: AppContext, body: Record<string, unknown>): Promise<ApiResponse> {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) throw new ApiError(400, 'INVALID_EMAIL', 'Enter a valid email address.');
  if (password.length < 8 || password.length > 128) throw new ApiError(400, 'WEAK_PASSWORD', 'Password must be at least 8 characters long.');
  const salt = randomBytes(16).toString('hex');
  const id = randomUUID();
  const created = await ctx.store.putIfAbsent({ pk: `EMAIL#${email}`, sk: 'USER', userId: id, createdAt: ctx.now().toISOString() });
  if (!created) throw new ApiError(409, 'EMAIL_IN_USE', 'An account with this email already exists.');
  await ctx.store.put({ pk: `USER#${id}`, sk: 'PROFILE', id, email, passwordHash: hashPassword(password, salt), passwordSalt: salt, createdAt: ctx.now().toISOString() });
  return json(ctx, 201, { userId: id, email, message: 'Account created. You can now sign in.' });
}

async function devLogin(ctx: AppContext, body: Record<string, unknown>): Promise<ApiResponse> {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const link = email ? await ctx.store.get(`EMAIL#${email}`, 'USER') : null;
  const user = link ? await ctx.store.get(`USER#${link.userId as string}`, 'PROFILE') : null;
  const invalid = () => new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
  if (!user || typeof user.passwordHash !== 'string' || typeof user.passwordSalt !== 'string') throw invalid();
  const candidate = Buffer.from(hashPassword(password, user.passwordSalt), 'hex');
  const stored = Buffer.from(user.passwordHash, 'hex');
  if (candidate.length !== stored.length || !timingSafeEqual(candidate, stored)) throw invalid();
  const exp = Math.floor(ctx.now().getTime() / 1000) + 12 * 3600;
  const token = signDevToken(ctx.config.devAuthSecret, { sub: user.id as string, email, exp });
  return json(ctx, 200, { token, expiresAt: new Date(exp * 1000).toISOString(), user: { id: user.id, email } });
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

// Cache for Supabase JWKS (ES256/RS256 public keys), refreshed periodically.
const JWKS_CACHE: Map<string, { keys: Record<string, unknown>[]; fetchedAt: number }> = new Map();
const JWKS_TTL_MS = 10 * 60 * 1000;

async function fetchJwks(supabaseUrl: string): Promise<Record<string, unknown>[]> {
  const base = supabaseUrl.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  const cached = JWKS_CACHE.get(base);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < JWKS_TTL_MS) return cached.keys;
  try {
    const res = await fetch(`${base}/auth/v1/.well-known/jwks.json`);
    if (!res.ok) return cached?.keys ?? [];
    const body = (await res.json()) as { keys?: unknown };
    const keys = Array.isArray(body.keys) ? (body.keys as Record<string, unknown>[]) : [];
    JWKS_CACHE.set(base, { keys, fetchedAt: now });
    return keys;
  } catch {
    return cached?.keys ?? [];
  }
}

function extractEmail(payload: Record<string, unknown>): string {
  if (typeof payload.email === 'string') return payload.email;
  if (payload.user_metadata && typeof payload.user_metadata === 'object' && typeof (payload.user_metadata as { email?: unknown }).email === 'string') {
    return String((payload.user_metadata as { email: string }).email);
  }
  return '';
}

function buildAuth(payload: Record<string, unknown>, adminEmails: string[], nowMs: number): Auth | null {
  if (typeof payload.sub !== 'string' || !payload.sub) return null;
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < nowMs) return null;
  const email = extractEmail(payload);
  const appMeta = payload.app_metadata && typeof payload.app_metadata === 'object' ? payload.app_metadata as Record<string, unknown> : {};
  const isAdmin = appMeta.role === 'admin' || payload.role === 'admin' || adminEmails.includes(email.toLowerCase());
  return { sub: payload.sub, email, groups: isAdmin ? ['admin'] : [] };
}

async function verifySupabaseAuth(secret: string | null, token: string, nowMs: number, adminEmails: string[], supabaseUrl: string | null): Promise<Auth | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  let header: { alg?: string; kid?: string } = {};
  try { header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')); } catch { return null; }
  const alg = header.alg;
  // Legacy HS256 path.
  if (alg === 'HS256' && secret) {
    const expected = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
    const a = Buffer.from(s);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); } catch { return null; }
    if (typeof payload.exp === 'number' && payload.exp * 1000 < nowMs) return null;
    return buildAuth(payload, adminEmails, nowMs);
  }
  // Asymmetric path (ES256/RS256) via JWKS.
  if ((alg === 'ES256' || alg === 'RS256') && supabaseUrl) {
    const keys = await fetchJwks(supabaseUrl);
    const jwk = (header.kid ? keys.find((k) => k.kid === header.kid) : null) ?? keys[0];
    if (!jwk) return null;
    try {
      const key = createPublicKey({ key: jwk as any, format: 'jwk' });
      const verifier = createVerify(alg === 'ES256' ? 'sha256' : 'sha256');
      verifier.update(`${h}.${p}`);
      verifier.end();
      const ok = verifier.verify({ key, dsaEncoding: 'ieee-p1363' } as unknown as Parameters<typeof verifier.verify>[0], Buffer.from(s, 'base64url'));

      if (!ok) return null;
      const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (typeof payload.exp === 'number' && payload.exp * 1000 < nowMs) return null;
      return buildAuth(payload, adminEmails, nowMs);
    } catch {
      return null;
    }
  }
  return null;
}

async function resolveAuth(ctx: AppContext, event: ApiEvent): Promise<Auth | null> {
  const claims = event.requestContext?.authorizer?.jwt?.claims;
  if (claims && typeof claims.sub === 'string') {
    const groupsRaw = claims['cognito:groups'];
    const groups = Array.isArray(groupsRaw) ? groupsRaw.map(String) : typeof groupsRaw === 'string' ? groupsRaw.replace(/^\[|\]$/g, '').split(/[,\s]+/).filter(Boolean) : [];
    return { sub: claims.sub, email: typeof claims.email === 'string' ? claims.email : '', groups };
  }
  const authHeader = event.headers?.authorization ?? event.headers?.Authorization ?? '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (bearer) {
    const verified = await verifySupabaseAuth(ctx.config.supabaseJwtSecret, bearer, ctx.now().getTime(), ctx.config.adminEmails, ctx.config.supabaseUrl);
    if (verified) return verified;
  }
  if (ctx.config.allowDevAuth || ctx.config.allowPasswordAuth) {
    if (bearer) return verifyDevToken(ctx.config.devAuthSecret, bearer, ctx.now().getTime());
  }
  return null;
}

function serialiseJourney(j: JourneyRecord) {
  // Never expose storage keys to clients.
  const { pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, ...rest } = j;
  void pk; void sk; void gsi1pk; void gsi1sk; void gsi2pk; void gsi2sk;
  return rest;
}

function serialiseAlert(a: AlertHistoryItem) {
  const { pk, sk, gsi1pk, gsi1sk, ttl, ...rest } = a;
  void pk; void sk; void gsi1pk; void gsi1sk; void ttl;
  return rest;
}

function serialiseLeg(l: Record<string, unknown>) {
  const { pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, gsi3pk, gsi3sk, ...rest } = l;
  void pk; void sk; void gsi1pk; void gsi1sk; void gsi2pk; void gsi2sk; void gsi3pk; void gsi3sk;
  return rest;
}

async function journeyDetail(ctx: AppContext, userId: string, journeyId: string) {
  const journey = await getJourney(ctx, userId, journeyId);
  const [legs, alerts, preferences] = await Promise.all([
    getJourneyLegs(ctx, journey.id),
    ctx.store.query(`JOURNEY#${journey.id}`, { skPrefix: 'ALERT#', reverse: true, limit: 10 }),
    getPreferences(ctx, userId),
  ]);
  return { journey: serialiseJourney(journey), legs: legs.map((l) => serialiseLeg(l as unknown as Record<string, unknown>)), alerts: (alerts as unknown as AlertHistoryItem[]).map(serialiseAlert), preferences };
}

async function adminOverview(ctx: AppContext) {
  const provider = await providerStatusPublic(ctx);
  const active = await ctx.store.query('ACTIVE', { index: 'GSI2', limit: 200 });
  const nowMs = ctx.now().getTime();
  const riskCounts: Record<string, number> = {};
  let staleEvaluations = 0;
  const errors: { journeyId: string; name: string; at: string; message: string }[] = [];
  const rows = active.map((it) => {
    const j = it as unknown as JourneyRecord;
    const risk = j.latest?.risk ?? 'UNKNOWN';
    riskCounts[risk] = (riskCounts[risk] ?? 0) + 1;
    if (j.lastEvaluatedAt && nowMs - Date.parse(j.lastEvaluatedAt) > 10 * 60_000) staleEvaluations++;
    if (j.lastError) errors.push({ journeyId: j.id, name: j.name, at: j.lastError.at, message: j.lastError.message });
    return {
      id: j.id, name: j.name, status: j.status, firstTrainNumber: j.firstTrainNumber, secondTrainNumber: j.secondTrainNumber,
      interchangeCode: j.interchangeCode, travelDate: j.travelDate, risk, successProbability: j.latest?.successProbability ?? null,
      dataConfidence: j.latest?.dataConfidence ?? null, lastEvaluatedAt: j.lastEvaluatedAt, nextCheckAt: j.nextCheckAt, lastError: j.lastError,
    };
  });
  const recentAlerts = (await ctx.store.query('OPS#EVAL', { skPrefix: 'ALERT#', reverse: true, limit: 25 })).map((a) => ({
    journeyId: a.journeyId, type: a.type, severity: a.severity, title: a.title, createdAt: a.createdAt, delivery: a.delivery,
  }));
  const recentErrors = (await ctx.store.query('OPS#EVAL', { skPrefix: 'ERROR#', reverse: true, limit: 25 })).map((e) => ({
    journeyId: e.journeyId, message: e.message, createdAt: e.createdAt,
  }));
  return {
    generatedAt: new Date(nowMs).toISOString(),
    provider,
    policy: { version: (await import('@fogmode/core')).DEFAULT_POLICY.version, thresholds: (await import('@fogmode/core')).DEFAULT_POLICY.thresholds },
    journeys: { active: active.length, byRisk: riskCounts, staleEvaluations, errors, rows: rows.slice(0, 100) },
    recentAlerts,
    recentErrors,
  };
}

/** Waits for work but returns after `ms` so one slow provider call cannot hold the whole request. */
async function settleWithin(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work.then(() => undefined, () => undefined),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type RouteHandler = (ctx: AppContext, req: { event: ApiEvent; params: Record<string, string>; query: URLSearchParams; auth: Auth | null; body: <T = Record<string, unknown>>() => T }) => Promise<ApiResponse>;

async function handle(ctx: AppContext, event: ApiEvent): Promise<ApiResponse> {
  const method = (event.requestContext?.http?.method ?? 'GET').toUpperCase();
  const origin = event.headers?.origin ?? event.headers?.Origin;
  const path = event.rawPath ?? event.requestContext?.http?.path ?? '/';
  const query = new URLSearchParams(event.rawQueryString ?? '');
  if (!event.rawQueryString && event.queryStringParameters) {
    for (const [k, v] of Object.entries(event.queryStringParameters)) if (v != null) query.set(k, v);
  }

  if (method === 'OPTIONS') {
    // API Gateway answers preflight in AWS. This branch serves the local dev server.
    const cors = corsHeaders(ctx, origin);
    const preflight = Object.keys(cors).length
      ? { ...cors, 'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS', 'access-control-allow-headers': 'authorization,content-type', 'access-control-max-age': '600' }
      : {};
    return { statusCode: 204, headers: preflight, body: '' };
  }

  const requireAuth = async (): Promise<Auth> => {
    const auth = await resolveAuth(ctx, event);
    if (!auth) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    return auth;
  };
  // Per-user request budget. Protects the API and the provider quota from one noisy account.
  const requireUser = async (): Promise<Auth> => {
    const auth = await resolveAuth(ctx, event);
    if (!auth) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    const limit = ctx.config.apiUserRequestsPerMinute;
    if (limit > 0) {
      const minute = Math.floor(ctx.now().getTime() / 60_000);
      const count = await ctx.store.addToCounter(`RATELIMIT#${auth.sub}`, `MIN#${minute}`, 120);
      if (count > limit) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.');
    }
    return auth;
  };
  const body = <T = Record<string, unknown>>() => parseBody<T>(event);
  const params = event.pathParameters ?? {};
  const resolvedAuth = await resolveAuth(ctx, event);
  const req = { event, params, query, auth: resolvedAuth, body };
  void req;

  let m: RegExpMatchArray | null;

  // ---- Public ----
  if (method === 'GET' && path === '/health') {
    const provider = await providerStatusPublic(ctx);
    const h = provider.health;
    // Never expose internal key attributes (pk/sk) on a public endpoint.
    const publicHealth = h
      ? {
          provider: h.provider, configured: h.configured, status: h.status, lastSuccessAt: h.lastSuccessAt, lastFailureAt: h.lastFailureAt,
          lastErrorKind: h.lastErrorKind, lastLatencyMs: h.lastLatencyMs, consecutiveFailures: h.consecutiveFailures, updatedAt: h.updatedAt,
        }
      : null;
    return json(ctx, 200, { status: 'ok', service: 'fogmode-api', time: ctx.now().toISOString(), provider: { configured: provider.configured, provider: provider.provider, health: publicHealth } }, origin);
  }

  if ((ctx.config.allowDevAuth || ctx.config.allowPasswordAuth) && method === 'POST' && path === '/auth/register') return devRegister(ctx, body());
  if ((ctx.config.allowDevAuth || ctx.config.allowPasswordAuth) && method === 'POST' && path === '/auth/login') return devLogin(ctx, body());

  // ---- Authenticated ----
  if (method === 'GET' && path === '/me') {
    const auth = await requireUser();
    const user = await ensureUser(ctx, auth);
    const preferences = await getPreferences(ctx, auth.sub);
    return json(ctx, 200, { user: { id: user.id, email: user.email, createdAt: user.createdAt }, preferences }, origin);
  }

  if (method === 'PUT' && path === '/me/preferences') {
    const auth = await requireUser();
    const b = body();
    const allowed: (keyof import('@fogmode/core').NotificationPreferences)[] = ['enabled', 'minSeverity', 'quietHours', 'cooldownMinutes', 'channels'];
    const patch: Record<string, unknown> = {};
    for (const k of allowed) if (k in b) patch[k] = b[k];
    const preferences = await savePreferences(ctx, auth.sub, patch as never);
    return json(ctx, 200, { preferences }, origin);
  }

  if (method === 'GET' && path === '/rail/stations') {
          await requireUser();
    const q = (query.get('q') ?? '').trim();
    if (q.length < 2) throw new ApiError(400, 'INVALID_QUERY', 'Type at least two characters to search stations.');
    const limit = Math.max(1, Math.min(25, Number(query.get('limit')) || 12));
    return json(ctx, 200, { stations: await searchStations(ctx, q, limit), source: 'railradar' }, origin);
  }

  if (method === 'GET' && path === '/rail/trains') {
          await requireUser();
    const q = (query.get('q') ?? '').trim();
    if (q.length < 2) throw new ApiError(400, 'INVALID_QUERY', 'Type at least two characters to search trains.');
    const limit = Math.max(1, Math.min(25, Number(query.get('limit')) || 12));
    return json(ctx, 200, { trains: await searchTrains(ctx, q, limit), source: 'railradar' }, origin);
  }

  if (method === 'GET' && path === '/rail/trains/between') {
          await requireUser();
    const from = (query.get('from') ?? '').trim().toUpperCase();
    const to = (query.get('to') ?? '').trim().toUpperCase();
    const date = query.get('date') ?? '';
    if (!/^[A-Z0-9]{2,10}$/.test(from) || !/^[A-Z0-9]{2,10}$/.test(to) || from === to) throw new ApiError(400, 'INVALID_QUERY', 'Provide two different valid station codes.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'INVALID_DATE', 'date must be YYYY-MM-DD.');
    const provider = await import('../services/rail.js').then((m) => m.withProvider(ctx, 'get_alternative_services', (p) => p.getAlternativeServices({ from, to, date })));
    const trains = provider.map((t) => ({
      trainNumber: t.trainNumber, trainName: t.trainName, fromCode: t.fromCode, toCode: t.toCode,
      departureIso: t.departureIso, scheduledDepartureIso: t.scheduledDepartureIso, arrivalIso: t.arrivalIso,
      durationMinutes: t.durationMinutes, runDays: t.runDays, liveDelayMinutes: t.liveDelayMinutes, liveStatus: t.liveStatus, source: t.source,
    }));
    return json(ctx, 200, { from, to, date, trains, count: trains.length, source: 'railradar' }, origin);
  }

  if (method === 'GET' && (m = path.match(/^\/rail\/trains\/([^/]+)\/schedule$/))) {
    await requireUser();
    const trainNumber = decodeURIComponent(m[1]);
    if (!/^[0-9A-Za-z][0-9A-Za-z _/-]{0,19}$/.test(trainNumber)) throw new ApiError(400, 'INVALID_INPUT', 'Train number is not valid.');
    const schedule = await getSchedule(ctx, trainNumber);
    if (!schedule) throw new ApiError(404, 'TRAIN_NOT_FOUND', 'Train not found by the railway data provider.');
    return json(ctx, 200, { schedule }, origin);
  }

  if (method === 'GET' && (m = path.match(/^\/rail\/trains\/([^/]+)\/live$/))) {
    await requireUser();
    const trainNumber = decodeURIComponent(m[1]);
    if (!/^[0-9A-Za-z][0-9A-Za-z _/-]{0,19}$/.test(trainNumber)) throw new ApiError(400, 'INVALID_INPUT', 'Train number is not valid.');
    const date = query.get('date') ?? todayIst(ctx.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'INVALID_DATE', 'date must be YYYY-MM-DD.');
    const live = await getLiveStatus(ctx, trainNumber, date, { force: query.get('force') === '1' });
    if (!live) throw new ApiError(404, 'TRAIN_NOT_FOUND', 'No live run found for this train and date.');
    return json(ctx, 200, { live }, origin);
  }

  if (method === 'POST' && path === '/journeys/preview') {
          await requireUser();
    const b = body<CreateJourneyInput>();
    const { preview } = await previewJourney(ctx, b);
    return json(ctx, 200, { preview }, origin);
  }

  if (method === 'POST' && path === '/journeys') {
    const auth = await requireUser();
    const b = body<CreateJourneyInput>();
    const { journey } = await createJourney(ctx, auth.sub, b);
    // First evaluation is triggered by EventBridge (JourneyCreated). Await the publish so the Lambda
    // does not freeze before the event leaves. Locally (no bus), run the evaluation in memory.
    if (ctx.emitEvent) {
      await ctx.emitEvent('JourneyCreated', { journeyId: journey.id, userId: auth.sub }).catch((e) => ctx.logger.warn('Could not emit JourneyCreated', { error: String(e) }));
    } else {
      void evaluateJourney(ctx, journey).catch((e) => ctx.logger.warn('Initial evaluation failed', { error: String(e) }));
    }
    return json(ctx, 201, { journey: serialiseJourney(journey) }, origin);
  }

  if (method === 'GET' && path === '/journeys') {
    const auth = await requireUser();
    const journeys = await listJourneys(ctx, auth.sub);
    return json(ctx, 200, { journeys: journeys.map(serialiseJourney) }, origin);
  }

  if (method === 'GET' && (m = path.match(/^\/journeys\/([^/]+)$/))) {
    const auth = await requireUser();
    // Refresh the connection assessment on read if it is older than the freshness window.
    const existing = await getJourney(ctx, auth.sub, m[1]);
    const age = existing.lastEvaluatedAt ? ctx.now().getTime() - Date.parse(existing.lastEvaluatedAt) : Infinity;
    if (existing.status === 'ACTIVE' && age > ctx.config.liveRefreshSeconds * 1000) {
      // Bounded wait: if the provider is slow, return the stored assessment with its timestamp and age.
      await settleWithin(
        8_000,
        evaluateJourney(ctx, existing).catch((e) => ctx.logger.warn('On-read evaluation failed', { error: String(e), journeyId: existing.id })),
      );
    }
    return json(ctx, 200, await journeyDetail(ctx, auth.sub, m[1]), origin);
  }

  if (method === 'DELETE' && (m = path.match(/^\/journeys\/([^/]+)$/))) {
    const auth = await requireUser();
    await archiveJourney(ctx, auth.sub, m[1]);
    return json(ctx, 200, { ok: true }, origin);
  }

  if (method === 'POST' && (m = path.match(/^\/journeys\/([^/]+)\/refresh$/))) {
    const auth = await requireUser();
    const journey = await getJourney(ctx, auth.sub, m[1]);
    await evaluateJourney(ctx, journey, { forceLive: true });
    return json(ctx, 200, await journeyDetail(ctx, auth.sub, m[1]), origin);
  }

  if (method === 'POST' && (m = path.match(/^\/journeys\/([^/]+)\/whatif$/))) {
    const auth = await requireUser();
    const b = body<WhatIfScenario>();
    const result = await whatIf(ctx, auth.sub, m[1], b);
    return json(ctx, 200, result, origin);
  }

  if (method === 'GET' && path === '/alerts') {
    const auth = await requireUser();
    const limit = Math.max(1, Math.min(50, Number(query.get('limit')) || 30));
    const items = (await ctx.store.query(`USER#${auth.sub}`, { index: 'GSI1', skPrefix: 'ALERT#', reverse: true, limit })) as unknown as AlertHistoryItem[];
    const unread = items.filter((a) => !a.readAt).length;
    return json(ctx, 200, { alerts: items.map(serialiseAlert), unread }, origin);
  }

  if (method === 'POST' && (m = path.match(/^\/alerts\/([^/]+)\/read$/))) {
    const auth = await requireUser();
    const alertId = decodeURIComponent(m[1]);
    const [journeyId, createdAt] = [(body().journeyId as string) ?? '', ''];
    void createdAt;
    if (!journeyId || !/^[0-9a-f-]{36}$/i.test(journeyId)) throw new ApiError(400, 'INVALID_INPUT', 'journeyId is required.');
    // Ownership check before updating.
    await getJourney(ctx, auth.sub, journeyId);
    const items = (await ctx.store.query(`JOURNEY#${journeyId}`, { skPrefix: 'ALERT#' })) as unknown as AlertHistoryItem[];
    const item = items.find((a) => a.id === alertId);
    if (!item) throw new ApiError(404, 'NOT_FOUND', 'Alert not found.');
    await ctx.store.update(item.pk, item.sk, { readAt: ctx.now().toISOString() });
    return json(ctx, 200, { ok: true }, origin);
  }

  if (method === 'GET' && path === '/admin/overview') {
    const auth = await requireUser();
    if (!auth.groups.includes('admin')) throw new ApiError(403, 'FORBIDDEN', 'Admin access is required.');
    return json(ctx, 200, await adminOverview(ctx), origin);
  }

  // ---- AI agent ----
  if (method === 'POST' && path === '/ai/chat') {
    const auth = await requireUser();
    const b = body<{ messages?: { role: string; content: string }[] }>();
    const msgs = Array.isArray(b.messages) ? b.messages : [];
    const safe = msgs.filter((m) => m && typeof m.content === 'string' && ['user', 'assistant', 'system'].includes(m.role)).map((m) => ({ role: m.role as 'user' | 'assistant' | 'system', content: m.content.slice(0, 4000) }));
    if (!safe.length) throw new ApiError(400, 'INVALID_INPUT', 'messages required');
    const systemPrompt = { role: 'system' as const, content: 'You are FOG MODE AI assistant. Help passengers with train connections, delays, alternatives, weather and station transfers. You have tools: search_trains, search_stations, get_train_live, get_train_schedule, get_weather, geocode, directions. When the user asks about weather, you MUST call get_weather with the city name. When asked about trains, call search_trains or search_stations once, then answer with the results. Never say you lack tools. After you receive tool results, provide a final answer to the user; do not call tools again unless the result is insufficient. Be concise and honest about uncertainty.' };
    const all = [systemPrompt, ...safe];
    const result = await aiChat(ctx, all);
    return json(ctx, 200, result, origin);
  }

  // ---- Weather ----
  if (method === 'GET' && path === '/weather') {
    await requireUser();
    const city = query.get('city') ?? undefined;
    const lat = query.get('lat') ? Number(query.get('lat')) : undefined;
    const lon = query.get('lon') ? Number(query.get('lon')) : undefined;
    const w = await getCurrentWeather(ctx, { city, lat, lon });
    if (!w) throw new ApiError(503, 'WEATHER_NOT_CONFIGURED', 'Weather provider not configured or unavailable.');
    return json(ctx, 200, { weather: w }, origin);
  }

  // ---- Maps ----
  if (method === 'GET' && path === '/maps/geocode') {
    await requireUser();
    const address = query.get('address') ?? '';
    if (!address) throw new ApiError(400, 'INVALID_QUERY', 'address required');
    const r = await geoCode(ctx, address);
    if (!r) throw new ApiError(503, 'MAPS_NOT_CONFIGURED', 'Maps provider not configured or unavailable.');
    return json(ctx, 200, { result: r }, origin);
  }
  if (method === 'GET' && path === '/maps/directions') {
    await requireUser();
    const origin = query.get('origin') ?? '';
    const destination = query.get('destination') ?? '';
    const mode = (query.get('mode') as 'walking' | 'driving' | 'transit') ?? 'walking';
    if (!origin || !destination) throw new ApiError(400, 'INVALID_QUERY', 'origin and destination required');
    const r = await getDirections(ctx, origin, destination, mode);
    if (!r) throw new ApiError(503, 'MAPS_NOT_CONFIGURED', 'Maps provider not configured or unavailable.');
    return json(ctx, 200, { result: r }, origin);
  }

  throw new ApiError(404, 'NOT_FOUND', 'Route not found.');
}

let cachedCtx: AppContext | null = null;

export function createApiHandler(deps: { ctx?: AppContext } = {}) {
  return async (event: ApiEvent, _context?: Context): Promise<ApiResponse> => {
    const ctx = deps.ctx ?? (cachedCtx ??= createRuntime(process.env));
    const origin = event.headers?.origin ?? event.headers?.Origin;
    try {
      return await handle(ctx, event);
    } catch (err) {
      return errorResponse(ctx, err, origin);
    }
  };
}

export const handler = createApiHandler();
