/**
 * Session storage and authentication transport.
 * - Cognito mode: sign-up / confirm / login / refresh through the Cognito Identity Provider REST API
 *   (no credentials or secrets exist in this bundle).
 * - Local mode: the local development API (/auth/*) issues a development token.
 * Tokens are kept in localStorage under a single key.
 */
export type AuthMode = 'cognito' | 'supabase' | 'local';

export interface Session {
  mode: AuthMode;
  email: string;
  accessToken: string;
  idToken: string | null;
  refreshToken: string | null;
  expiresAt: number;
}

export const COGNITO_REGION = (import.meta.env.VITE_COGNITO_REGION || 'ap-south-1').trim();
export const COGNITO_CLIENT_ID = (import.meta.env.VITE_COGNITO_USER_POOL_CLIENT_ID || '').trim();
export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
export const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
export const AUTH_MODE: AuthMode = SUPABASE_URL && SUPABASE_ANON_KEY
  ? 'supabase'
  : COGNITO_CLIENT_ID
    ? 'cognito'
    : 'local';
export const API_URL = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');

const STORAGE_KEY = 'fogmode.session.v1';

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (!s || typeof s.accessToken !== 'string' || s.mode !== AUTH_MODE) return null;
    return s;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null): void {
  try {
    if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage may be unavailable in private mode; session stays in memory */
  }
}

let inMemory: Session | null = loadSession();

export function currentSession(): Session | null {
  if (inMemory && inMemory.mode !== AUTH_MODE) inMemory = null;
  return inMemory;
}

export function setSession(s: Session | null): void {
  inMemory = s;
  saveSession(s);
}

export class AuthError extends Error {
  constructor(message: string, readonly code = 'AUTH_ERROR') {
    super(message);
  }
}

async function idp<T>(target: string, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://cognito-idp.${COGNITO_REGION}.amazonaws.com/`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${target}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AuthError('Could not reach the sign-in service. Check your connection and try again.', 'NETWORK');
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* ignore */ }
  if (!res.ok) {
    const type = String(data.__type ?? '');
    const msg = String(data.message ?? data.Message ?? 'Sign-in failed.');
    if (type.includes('NotAuthorizedException')) throw new AuthError('Email or password is incorrect.', 'INVALID_CREDENTIALS');
    if (type.includes('UsernameExistsException')) throw new AuthError('An account with this email already exists.', 'EMAIL_IN_USE');
    if (type.includes('CodeMismatchException')) throw new AuthError('That verification code is not correct.', 'CODE_MISMATCH');
    if (type.includes('ExpiredCodeException')) throw new AuthError('That verification code has expired. Request a new one.', 'CODE_EXPIRED');
    if (type.includes('UserNotConfirmedException')) throw new AuthError('Confirm your email before signing in.', 'NOT_CONFIRMED');
    if (type.includes('InvalidPasswordException')) throw new AuthError(msg, 'WEAK_PASSWORD');
    if (type.includes('TooManyRequestsException') || type.includes('LimitExceededException')) throw new AuthError('Too many attempts. Wait a moment and try again.', 'RATE_LIMITED');
    if (type.includes('InvalidParameterException')) throw new AuthError(msg, 'INVALID_INPUT');
    throw new AuthError(msg, 'AUTH_ERROR');
  }
  return data as T;
}

interface AuthResult { AccessToken: string; IdToken?: string; RefreshToken?: string; ExpiresIn: number }

export const authApi = {
  async register(email: string, password: string): Promise<{ needsConfirmation: boolean; message: string }> {
    if (AUTH_MODE === 'supabase') {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new AuthError(data?.msg || data?.error_description || data?.message || 'Could not create your account.', data?.error_code || 'AUTH_ERROR');
      if (data.access_token) {
        const s: Session = { mode: 'supabase', email: data.user?.email ?? email, accessToken: data.access_token, idToken: null, refreshToken: data.refresh_token ?? null, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
        setSession(s);
        return { needsConfirmation: false, message: 'Account created. You are signed in.' };
      }
      return { needsConfirmation: false, message: 'Account created. If email confirmation is enabled in Supabase, confirm your email, then sign in.' };
    }
    if (AUTH_MODE === 'cognito') {
      await idp('SignUp', { ClientId: COGNITO_CLIENT_ID, Username: email, Password: password, UserAttributes: [{ Name: 'email', Value: email }] });
      return { needsConfirmation: true, message: 'We sent a verification code to your email. Enter it to activate your account.' };
    }
    const res = await fetch(`${API_URL}/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new AuthError(data?.error?.message ?? 'Could not create your account.', data?.error?.code ?? 'AUTH_ERROR');
    return { needsConfirmation: false, message: data.message ?? 'Account created. You can now sign in.' };
  },

  async confirm(email: string, code: string): Promise<void> {
    if (AUTH_MODE === 'cognito') {
      await idp('ConfirmSignUp', { ClientId: COGNITO_CLIENT_ID, Username: email, ConfirmationCode: code.trim() });
      return;
    }
    // Supabase uses email links, not codes. This is a no-op.
    return;
  },

  async resendCode(email: string): Promise<void> {
    if (AUTH_MODE === 'cognito') {
      await idp('ResendConfirmationCode', { ClientId: COGNITO_CLIENT_ID, Username: email });
      return;
    }
    // Supabase uses email links, not codes.
    return;
  },

  async login(email: string, password: string): Promise<Session> {
    if (AUTH_MODE === 'supabase') {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new AuthError(data?.error_description || data?.msg || data?.message || 'Email or password is incorrect.', data?.error_code || 'INVALID_CREDENTIALS');
      const s: Session = { mode: 'supabase', email: data.user?.email ?? email, accessToken: data.access_token, idToken: null, refreshToken: data.refresh_token ?? null, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
      setSession(s);
      return s;
    }
    if (AUTH_MODE === 'cognito') {
      const out = await idp<{ AuthenticationResult?: AuthResult }>('InitiateAuth', {
        AuthFlow: 'USER_PASSWORD_AUTH', ClientId: COGNITO_CLIENT_ID, AuthParameters: { USERNAME: email, PASSWORD: password },
      });
      const r = out.AuthenticationResult;
      if (!r) throw new AuthError('Sign-in did not return a session.', 'AUTH_ERROR');
      const s: Session = { mode: 'cognito', email, accessToken: r.AccessToken, idToken: r.IdToken ?? null, refreshToken: r.RefreshToken ?? null, expiresAt: Date.now() + r.ExpiresIn * 1000 };
      setSession(s);
      return s;
    }
    const res = await fetch(`${API_URL}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new AuthError(data?.error?.message ?? 'Email or password is incorrect.', data?.error?.code ?? 'AUTH_ERROR');
    const s: Session = { mode: 'local', email, accessToken: data.token, idToken: null, refreshToken: null, expiresAt: Date.parse(data.expiresAt) || Date.now() + 12 * 3600_000 };
    setSession(s);
    return s;
  },

  async refresh(): Promise<Session | null> {
    const s = currentSession();
    if (s?.mode === 'supabase') {
      if (!s.refreshToken) return null;
      try {
        const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY },
          body: JSON.stringify({ refresh_token: s.refreshToken }),
        });
        if (!res.ok) return null;
        const data = await res.json().catch(() => ({}));
        if (!data.access_token) return null;
        const next: Session = { ...s, accessToken: data.access_token, refreshToken: data.refresh_token ?? s.refreshToken, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
        setSession(next);
        return next;
      } catch {
        return null;
      }
    }
    if (!s || s.mode !== 'cognito' || !s.refreshToken) return null;
    try {
      const out = await idp<{ AuthenticationResult?: AuthResult }>('InitiateAuth', {
        AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: COGNITO_CLIENT_ID, AuthParameters: { REFRESH_TOKEN: s.refreshToken },
      });
      const r = out.AuthenticationResult;
      if (!r) return null;
      const next: Session = { ...s, accessToken: r.AccessToken, idToken: r.IdToken ?? s.idToken, expiresAt: Date.now() + r.ExpiresIn * 1000 };
      setSession(next);
      return next;
    } catch {
      return null;
    }
  },

  logout(): void {
    const s = currentSession();
    if (s?.mode === 'supabase') {
      void fetch(`${SUPABASE_URL}/auth/v1/logout`, { method: 'POST', headers: { Authorization: `Bearer ${s.accessToken}`, apikey: SUPABASE_ANON_KEY } }).catch(() => undefined);
    }
    setSession(null);
  },
};

/** Returns a valid bearer token, refreshing it first when it is close to expiry. */
export async function getBearerToken(): Promise<string | null> {
  const s = currentSession();
  if (!s) return null;
  if (s.expiresAt - 60_000 <= Date.now()) {
    const next = await authApi.refresh();
    if (!next) return null;
  }
  const cur = currentSession();
  return cur ? (cur.idToken ?? cur.accessToken) : null;
}

export function isSessionFresh(s: Session | null): boolean {
  return !!s && s.expiresAt - 30_000 > Date.now();
}
