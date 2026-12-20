import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../data/store.js';
import { SupabaseStore } from '../data/supabase.js';
import { createRuntime } from '../runtime.js';
import { createApiHandler, type ApiEvent } from '../lambdas/api.js';

function supabaseToken(secret: string, payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SupabaseStore', () => {
  it('maps rows to items and sends the service role key', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse([{ pk: 'USER#1', sk: 'PROFILE', gsi1pk: 'X', payload: { email: 'a@b.com' } }]);
    }));
    const store = new SupabaseStore('https://proj.supabase.co/', 'service-key');
    const item = await store.get('USER#1', 'PROFILE');
    expect(item).toEqual({ pk: 'USER#1', sk: 'PROFILE', gsi1pk: 'X', email: 'a@b.com' });
    expect(calls[0].url).toContain('/rest/v1/fogmode_items?pk=eq.USER%231&sk=eq.PROFILE');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.apikey).toBe('service-key');
    expect(headers.Authorization).toBe('Bearer service-key');
  });

  it('put upserts with merge-duplicates and putIfAbsent reports conflicts', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === 'POST' && calls.length === 2) return new Response('', { status: 409 });
      return new Response('', { status: 201 });
    }));
    const store = new SupabaseStore('https://proj.supabase.co', 'k');
    await store.put({ pk: 'A', sk: 'B', value: 1 });
    const putHeaders = calls[0].init?.headers as Record<string, string>;
    expect(putHeaders.Prefer).toContain('resolution=merge-duplicates');
    const putBody = JSON.parse(String(calls[0].init?.body));
    expect(putBody).toMatchObject({ pk: 'A', sk: 'B', payload: { value: 1 } });
    expect(await store.putIfAbsent({ pk: 'A', sk: 'B' })).toBe(false);
  });

  it('query uses the index columns, prefix filter, order and limit', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse([{ pk: 'USER#1', sk: 'JOURNEY#2', gsi1pk: 'USER#1', gsi1sk: 'JOURNEY#2', payload: { id: '2' } }]);
    }));
    const store = new SupabaseStore('https://proj.supabase.co', 'k');
    const rows = await store.query('USER#1', { index: 'GSI1', skPrefix: 'JOURNEY#', reverse: true, limit: 5 });
    expect(rows[0]).toMatchObject({ pk: 'USER#1', sk: 'JOURNEY#2', id: '2' });
    const url = calls[0].url;
    expect(url).toContain('gsi1pk=eq.USER%231');
    expect(url).toContain('gsi1sk=like.JOURNEY%23%25');
    expect(url).toContain('order=gsi1sk.desc');
    expect(url).toContain('limit=5');
  });

  it('addToCounter calls the atomic RPC', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse(7);
    }));
    const store = new SupabaseStore('https://proj.supabase.co', 'k');
    expect(await store.addToCounter('RATELIMIT#1', 'MIN#1', 120)).toBe(7);
    expect(calls[0].url).toContain('/rest/v1/rpc/increment_counter');
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({ p_pk: 'RATELIMIT#1', p_sk: 'MIN#1' });
  });
});

describe('API — Supabase Auth tokens', () => {
  const secret = 'test-supabase-jwt-secret';
  const nowMs = Date.parse('2026-12-20T08:00:00.000Z');

  function makeApi() {
    const ctx = createRuntime({}, {
      config: {
        local: true, allowDevAuth: false, allowPasswordAuth: false, supabaseJwtSecret: secret,
        supabaseUrl: null, supabaseServiceRoleKey: null, adminEmails: ['admin@example.com'],
      },
      store: new MemoryStore(), provider: null, notifier: null, now: () => new Date(nowMs),
    });
    const handler = createApiHandler({ ctx });
    return async (token: string) => {
      const event: ApiEvent = {
        rawPath: '/me', rawQueryString: '', headers: { authorization: `Bearer ${token}` }, body: null,
        requestContext: { http: { method: 'GET', path: '/me' } },
      };
      const res = await handler(event);
      return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
    };
  }

  it('accepts a valid Supabase JWT and creates the user profile', async () => {
    const call = makeApi();
    const token = supabaseToken(secret, { sub: 'sb-user-1', email: 'a@b.com', exp: Math.floor(nowMs / 1000) + 3600 });
    const res = await call(token);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: 'sb-user-1', email: 'a@b.com' });
  });

  it('rejects expired, wrongly signed and dev tokens when password auth is off', async () => {
    const call = makeApi();
    const expired = supabaseToken(secret, { sub: 'u', email: 'a@b.com', exp: Math.floor(nowMs / 1000) - 10 });
    const wrong = supabaseToken('other-secret', { sub: 'u', email: 'a@b.com', exp: Math.floor(nowMs / 1000) + 3600 });
    expect((await call(expired)).status).toBe(401);
    expect((await call(wrong)).status).toBe(401);
    expect((await call('dev-token.signature')).status).toBe(401);
  });
});
