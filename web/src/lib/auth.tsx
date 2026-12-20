import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AUTH_MODE, authApi, currentSession, isSessionFresh, type AuthMode, type Session } from './session';

interface AuthContextValue {
  session: Session | null;
  mode: AuthMode;
  isAuthenticated: boolean;
  login(email: string, password: string): Promise<void>;
  logout(): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<Session | null>(() => (isSessionFresh(currentSession()) ? currentSession() : null));

  // Keep the UI in sync with session expiry / refresh.
  useEffect(() => {
    const sync = () => setSessionState(isSessionFresh(currentSession()) ? currentSession() : null);
    const onStorage = (e: StorageEvent) => { if (e.key === 'fogmode.session.v1') sync(); };
    window.addEventListener('storage', onStorage);
    const t = window.setInterval(sync, 30_000);
    return () => { window.removeEventListener('storage', onStorage); window.clearInterval(t); };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const s = await authApi.login(email, password);
    setSessionState(s);
  }, []);

  const logout = useCallback(() => {
    authApi.logout();
    setSessionState(null);
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    session,
    mode: AUTH_MODE,
    isAuthenticated: !!session && session.expiresAt > Date.now(),
    login,
    logout,
  }), [session, login, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
