import { API_URL, authApi, getBearerToken, currentSession } from './session';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}

interface FetchOpts {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
}

export async function api<T>(path: string, opts: FetchOpts = {}): Promise<T> {
  const useAuth = opts.auth !== false;
  const run = async (): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (useAuth) {
      const token = await getBearerToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    try {
      return await fetch(`${API_URL}${path}`, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: opts.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError(0, 'NETWORK', 'Cannot reach the FOG MODE service. Check your connection.', undefined);
    }
  };

  let res = await run();
  if (res.status === 401 && useAuth) {
    const m = currentSession()?.mode;
    if (m === 'cognito' || m === 'supabase') {
      const refreshed = await authApi.refresh();
      if (refreshed) res = await run();
    }
  }

  let data: unknown = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }

  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401 && useAuth) authApi.logout();
    throw new ApiError(res.status, e?.code ?? `HTTP_${res.status}`, e?.message ?? `Request failed (${res.status}).`, data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined);
  }
  return data as T;
}

export { API_URL };
