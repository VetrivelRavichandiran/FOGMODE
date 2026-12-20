/**
 * Local development server. Runs the exact same API handler as AWS Lambda,
 * backed by an in-memory store and (when RAILRADAR_API_KEY is set) the real
 * RailRadar provider. Without a provider key the API answers 503 with
 * PROVIDER_NOT_CONFIGURED — it never invents railway data.
 *
 * This server is NOT used in production. State is lost on restart.
 * Reads local settings from services/backend/.env (see .env.example).
 */
import './load-env.js';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createApiHandler, type ApiEvent } from '../lambdas/api.js';
import { createRuntime } from '../runtime.js';
import { dueJourneys, evaluateJourney } from '../services/journey.js';

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const EVAL_INTERVAL_MS = 60_000;

const ctx = createRuntime(process.env, {
  config: {
    local: true,
    allowDevAuth: true,
    tableName: 'fogmode-local',
    liveRefreshSeconds: Number(process.env.LIVE_REFRESH_SECONDS) || 60,
    evaluationIntervalMinutes: Number(process.env.EVALUATION_INTERVAL_MINUTES) || 2,
  },
  store: undefined,
  notifier: null,
});

const api = createApiHandler({ ctx });

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 128 * 1024) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  try {
    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
    const method = (req.method ?? 'GET').toUpperCase();
    const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
    const event: ApiEvent = {
      rawPath: url.pathname,
      rawQueryString: url.search.replace(/^\?/, ''),
      headers,
      body: body || null,
      requestContext: { http: { method, path: url.pathname } },
    };
    const out = await api(event);
    res.writeHead(out.statusCode, out.headers);
    res.end(out.body);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'LOCAL_SERVER_ERROR', message: err instanceof Error ? err.message : 'error' } }));
  }
});

async function tick() {
  try {
    const due = await dueJourneys(ctx, 25);
    for (const j of due) await evaluateJourney(ctx, j).catch((e) => ctx.logger.warn('Local evaluation failed', { journeyId: j.id, error: String(e) }));
  } catch (err) {
    ctx.logger.warn('Local evaluation tick failed', { error: String(err) });
  }
}

server.listen(PORT, HOST, async () => {
  const { providerStatus } = await import('../services/rail.js');
  const status = await providerStatus(ctx);
  console.log(`FOG MODE local API listening on http://${HOST}:${PORT}`);
  console.log(`Railway provider configured: ${status.configured ? 'yes (RailRadar)' : 'no — set RAILRADAR_API_KEY in services/backend/.env'}`);
  console.log('Local auth enabled (development only). Data is in memory and resets on restart.');
  setInterval(tick, EVAL_INTERVAL_MS).unref();
});
