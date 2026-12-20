#!/usr/bin/env node
// Live readiness check for FOG MODE. Runs against a running API (local dev server or a deployed stack).
// It uses the real configured railway provider and never fabricates data.
//
// Usage:
//   FOGMODE_API_URL=http://127.0.0.1:8787 node scripts/live-readiness-check.mjs
//
// Exit code 0 only when every real railway endpoint returns 200. With a key that has no quota,
// the railway endpoints are expected to return 429 PROVIDER_RATE_LIMITED and the check exits 1.
const API = (process.env.FOGMODE_API_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const email = process.env.FOGMODE_CHECK_EMAIL || `ready.${Date.now()}@fogmode.test`;
const password = 'StrongPass123';

async function call(method, path, { token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data };
}

const results = [];
let failures = 0;
function check(name, ok, detail) {
  if (!ok) failures++;
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail ? JSON.stringify(detail) : ''}`.trim());
}

const health = await call('GET', '/health');
check('provider configured', health.status === 200 && health.body?.provider?.configured === true, health.body?.provider?.health?.status ?? health.body?.provider?.configured);

const reg = await call('POST', '/auth/register', { body: { email, password } });
const login = await call('POST', '/auth/login', { body: reg.status === 201 ? { email, password } : { email: 'existing@fogmode.test', password: 'wrong-password' } });
const token = login.body?.token;
check('register or existing dev auth', reg.status === 201 || reg.status === 409, reg.status);
// On a development server where the email already exists, create a unique one on the next attempt.
let authToken = token;
if (!authToken) {
  const login2 = await call('POST', '/auth/login', { body: { email, password } });
  authToken = login2.body?.token;
  check('login', login2.status === 200, login2.status);
} else {
  check('login', login.status === 200, login.status);
}
if (process.env.FOGMODE_COGNITO_TOKEN) authToken = process.env.FOGMODE_COGNITO_TOKEN;

const tokenForApi = authToken;
const me = await call('GET', '/me', { token: tokenForApi });
check('GET /me', me.status === 200, me.status);
check('GET /admin/overview denied for passenger', (await call('GET', '/admin/overview', { token: tokenForApi })).status === 403);

const sampleDate = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
const checks = [
  ['station search', '/rail/stations?q=Bhopal'],
  ['train search', '/rail/trains?q=Rajdhani&limit=5'],
  ['schedule 12951', '/rail/trains/12951/schedule'],
  ['live 12951', `/rail/trains/12951/live?date=${sampleDate}`],
  ['trains between BPL-NDLS', `/rail/trains/between?from=BPL&to=NDLS&date=${sampleDate}`],
];
for (const [name, path] of checks) {
  const r = await call('GET', path, { token: tokenForApi });
  check(name, r.status === 200, r.status === 200 ? { keys: Object.keys(r.body ?? {}) } : { status: r.status, code: r.body?.error?.code });
}
const preview = await call('POST', '/journeys/preview', {
  token: tokenForApi,
  body: { originCode: 'MMCT', interchangeCode: 'BPL', destinationCode: 'NDLS', travelDate: sampleDate, firstTrainNumber: '12951', secondTrainNumber: '12627' },
});
check('journey preview (real trains)', preview.status === 200, preview.status === 200 ? { connectionMinutes: preview.body?.preview?.scheduledConnectionMinutes } : { status: preview.status, code: preview.body?.error?.code });

const healthAfter = await call('GET', '/health');
results.push(`provider health after: ${JSON.stringify(healthAfter.body?.provider?.health ?? null)}`);

console.log(results.join('\n'));
console.log(failures === 0 ? '\nLIVE READINESS: PASS' : `\nLIVE READINESS: FAIL (${failures} check${failures === 1 ? '' : 's'})`);
process.exit(failures === 0 ? 0 : 1);
