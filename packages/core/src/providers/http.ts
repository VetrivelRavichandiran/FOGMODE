/**
 * Minimal resilient JSON HTTP client for provider adapters.
 * Handles timeout, retries with exponential backoff and jitter, Retry-After,
 * rate-limit headers and error classification.
 */
import { ProviderError } from './types.js';

export interface HttpOptions {
  method?: 'GET' | 'POST';
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  maxAttempts?: number;
  /** Treat these HTTP statuses as "not found" and return null instead of throwing. */
  allowNotFound?: boolean;
}

export interface HttpResponse<T> {
  status: number;
  data: T;
  headers: Headers;
  attempts: number;
  latencyMs: number;
  rateLimit: { limit: number | null; remaining: number | null; resetAt: string | null; monthlyLimit?: number | null; monthlyRemaining?: number | null };
}

export interface RetryConfig {
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function buildUrl(baseUrl: string, path: string, query?: HttpOptions['query']): string {
  const url = new URL(path.startsWith('http') ? path : `${baseUrl.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

export async function requestJson<T>(
  provider: string,
  baseUrl: string,
  path: string,
  apiKey: string | null,
  options: HttpOptions = {},
  retry: RetryConfig = {},
): Promise<HttpResponse<T> | null> {
  if (!apiKey) {
    throw new ProviderError(provider, 'NOT_CONFIGURED', `${provider} API key is not configured.`);
  }
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelay = retry.baseDelayMs ?? 400;
  const maxDelay = retry.maxDelayMs ?? 4_000;
  const sleep = retry.sleep ?? defaultSleep;
  const url = buildUrl(baseUrl, path, options.query);
  const started = Date.now();
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: options.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers ?? {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - started;
      // RailRadar sends per-minute and per-month limits in separate headers; accept both naming styles.
      const monthlyRemaining = numberOrNull(res.headers.get('x-ratelimit-remaining-month'));
      const monthlyLimit = numberOrNull(res.headers.get('x-ratelimit-limit-month'));
      const rateLimit = {
        limit: numberOrNull(res.headers.get('x-ratelimit-limit-min') ?? res.headers.get('x-ratelimit-limit')),
        remaining: numberOrNull(res.headers.get('x-ratelimit-remaining-min') ?? res.headers.get('x-ratelimit-remaining')),
        resetAt: res.headers.get('x-ratelimit-reset') ?? res.headers.get('x-ratelimit-reset-min'),
        monthlyLimit,
        monthlyRemaining,
      };

      if (res.status === 404 && options.allowNotFound) return null;
      if (res.status === 401) throw new ProviderError(provider, 'AUTH', `${provider} rejected the API key (401).`, { status: 401 });
      if (res.status === 403) throw new ProviderError(provider, 'FORBIDDEN', `${provider} refused this request (403). Your plan may not include this endpoint.`, { status: 403 });
      if (res.status === 404) throw new ProviderError(provider, 'NOT_FOUND', `${provider} could not find the requested resource.`, { status: 404 });
      if (res.status === 422) throw new ProviderError(provider, 'NOT_FOUND', `${provider} has no run for this train on this date (422).`, { status: 422 });
      if (res.status === 429) {
        const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
        // A 429 counts against the provider quota. Never retry an exhausted monthly quota or per-minute
        // limit: retries would burn quota and cannot succeed until the billing period or minute resets.
        if (monthlyRemaining === 0) {
          throw new ProviderError(provider, 'RATE_LIMITED', `${provider} monthly quota is exhausted (429). The provider key needs a plan or billing period with remaining requests.`, { status: 429, retryAfterMs });
        }
        if (rateLimit.remaining === 0) {
          throw new ProviderError(provider, 'RATE_LIMITED', `${provider} per-minute rate limit is exhausted (429). Try again in the next minute.`, { status: 429, retryAfterMs });
        }
        const err = new ProviderError(provider, 'RATE_LIMITED', `${provider} rate limit reached (429).`, { status: 429, retryAfterMs });
        if (attempt < maxAttempts) { await sleep(Math.min(maxDelay, retryAfterMs ?? baseDelay * 2 ** (attempt - 1))); lastError = err; continue; }
        throw err;
      }
      if (res.status >= 500) {
        const err = new ProviderError(provider, 'UPSTREAM', `${provider} server error (${res.status}).`, { status: res.status });
        if (attempt < maxAttempts) { await sleep(backoff(baseDelay, attempt, maxDelay)); lastError = err; continue; }
        throw err;
      }
      if (!res.ok) throw new ProviderError(provider, 'VALIDATION', `${provider} returned HTTP ${res.status}.`, { status: res.status });

      let body: unknown;
      try {
        body = await res.json();
      } catch (e) {
        throw new ProviderError(provider, 'UPSTREAM', `${provider} returned a response that is not valid JSON.`, { status: res.status, cause: e });
      }
      // Envelope validation: RailRadar-style { success, data }.
      if (body && typeof body === 'object' && 'success' in (body as Record<string, unknown>)) {
        const env = body as { success: unknown; data?: unknown; error?: { message?: string } };
        if (env.success !== true) {
          throw new ProviderError(provider, 'UPSTREAM', `${provider} reported failure: ${env.error?.message ?? 'unknown error'}`);
        }
        if (env.data === undefined || env.data === null) {
          throw new ProviderError(provider, 'UPSTREAM', `${provider} returned success without data.`);
        }
        return { status: res.status, data: env.data as T, headers: res.headers, attempts: attempt, latencyMs, rateLimit };
      }
      return { status: res.status, data: body as T, headers: res.headers, attempts: attempt, latencyMs, rateLimit };
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof ProviderError) {
        // 429 retries with Retry-After are handled inline above; an exhausted quota or minute limit must not
        // be retried here. Only transport and 5xx failures reach this path as retryable.
        const retryable = err.kind === 'TIMEOUT' || err.kind === 'NETWORK' || err.kind === 'UPSTREAM';
        if (retryable && attempt < maxAttempts) { lastError = err; continue; }
        throw err;
      }
      const aborted = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
      const wrapped = aborted
        ? new ProviderError(provider, 'TIMEOUT', `${provider} did not respond within ${timeoutMs} ms.`, { cause: err })
        : new ProviderError(provider, 'NETWORK', `${provider} could not be reached.`, { cause: err });
      lastError = wrapped;
      if (attempt < maxAttempts) { await sleep(backoff(baseDelay, attempt, maxDelay)); continue; }
      throw wrapped;
    }
  }
  throw lastError instanceof ProviderError ? lastError : new ProviderError(provider, 'UPSTREAM', `${provider} request failed.`);
}

function backoff(base: number, attempt: number, max: number): number {
  const exp = Math.min(max, base * 2 ** (attempt - 1));
  return Math.round(exp * (0.75 + Math.random() * 0.5));
}

function numberOrNull(v: string | null): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Classify a ProviderError for health monitoring. */
export function classifyError(err: unknown): { kind: string; retryable: boolean; message: string } {
  if (err instanceof ProviderError) {
    return { kind: err.kind, retryable: err.kind === 'TIMEOUT' || err.kind === 'NETWORK' || err.kind === 'UPSTREAM' || err.kind === 'RATE_LIMITED', message: err.message };
  }
  return { kind: 'UNKNOWN', retryable: false, message: err instanceof Error ? err.message : String(err) };
}
