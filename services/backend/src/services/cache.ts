/** Optional Upstash Redis REST cache. No-op when not configured. */
import type { AppContext } from '../context.js';

export interface CacheClient {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  incr(key: string, ttlSeconds?: number): Promise<number>;
}

export function createCache(ctx: AppContext): CacheClient {
  const { url, token } = ctx.config.redis;
  const enabled = !!url && !!token;
  const base = url ? url.replace(/\/+$/, '') : '';
  async function req(path: string, body?: unknown): Promise<any> {
    if (!enabled) return null;
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}` , 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) return null;
    try { return await res.json(); } catch { return null; }
  }
  return {
    async get<T = unknown>(key: string) {
      if (!enabled) return null;
      const r = await req(`/get/${encodeURIComponent(key)}`);
      if (!r || r.result == null) return null;
      try { return JSON.parse(r.result) as T; } catch { return r.result as T; }
    },
    async set(key, value, ttlSeconds) {
      if (!enabled) return;
      const cmd = ttlSeconds && ttlSeconds > 0 ? ['SET', key, JSON.stringify(value), 'EX', String(ttlSeconds)] : ['SET', key, JSON.stringify(value)];
      await req('', cmd);
    },
    async del(key) {
      if (!enabled) return;
      await req('', ['DEL', key]);
    },
    async incr(key, ttlSeconds) {
      if (!enabled) return 0;
      const r = await req('', ['INCR', key]);
      const n = typeof r?.result === 'number' ? r.result : Number(r?.result ?? 0);
      if (ttlSeconds && ttlSeconds > 0 && n === 1) await req('', ['EXPIRE', key, String(ttlSeconds)]);
      return n;
    },
  };
}

// Singleton-ish helper stored on ctx via a weak map.
const cacheMap = new WeakMap<AppContext, CacheClient>();
export function cacheFor(ctx: AppContext): CacheClient {
  let c = cacheMap.get(ctx);
  if (!c) { c = createCache(ctx); cacheMap.set(ctx, c); }
  return c;
}