/**
 * Standalone HTTP server for Supabase deployments (no AWS).
 * Uses the same API handler as the Lambda and the local dev server, but keeps
 * the security settings from the environment (dev auth is NOT forced on).
 *
 * Run: npm run start -w @fogmode/backend
 * Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET,
 *               RAILRADAR_API_KEY, APP_BASE_URL (frontend origin for CORS).
 */
import './local/load-env.js';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createApiHandler, type ApiEvent } from './lambdas/api.js';
import { createRuntime } from './runtime.js';
import { dueJourneys, evaluateJourney } from './services/journey.js';

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const EVAL_INTERVAL_MS = 60_000;

const ctx = createRuntime(process.env);

if (!ctx.config.supabaseUrl || !ctx.config.supabaseServiceRoleKey) {
  console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the standalone server.');
  process.exit(1);
}
if (!ctx.config.supabaseJwtSecret) {
  console.warn('SUPABASE_JWT_SECRET is not set. Authenticated routes will reject every request.');
}
if (!ctx.config.appBaseUrl) {
  console.warn('APP_BASE_URL is not set. Browser requests from another origin will be blocked by CORS.');
}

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
    res.end(JSON.stringify({ error: { code: 'SERVER_ERROR', message: err instanceof Error ? err.message : 'error' } }));
  }
});

async function tick() {
  try {
    const due = await dueJourneys(ctx, 25);
    for (const j of due) await evaluateJourney(ctx, j).catch((e) => ctx.logger.warn('Evaluation failed', { journeyId: j.id, error: String(e) }));
  } catch (err) {
    ctx.logger.warn('Evaluation tick failed', { error: String(err) });
  }
}

const timer = setInterval(tick, EVAL_INTERVAL_MS);
timer.unref();

server.listen(PORT, HOST, async () => {
  const { providerStatus } = await import('./services/rail.js');
  let configured = false;
  try {
    const status = await providerStatus(ctx);
    configured = status.configured;
  } catch (err) {
    ctx.logger.warn('Provider status check failed at startup', { error: err instanceof Error ? err.message : String(err) });
  }
  console.log(`FOG MODE API listening on http://${HOST}:${PORT}`);
  console.log(`Store: Supabase (${ctx.config.supabaseUrl})`);
  console.log(`Railway provider configured: ${configured ? 'yes (RailRadar)' : 'no — set RAILRADAR_API_KEY'}`);
});

function shutdown(signal: string) {
  console.log(`Received ${signal}; shutting down gracefully.`);
  clearInterval(timer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
