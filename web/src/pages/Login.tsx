import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { AuthError } from '../lib/session';
import { BrandMark } from '../components/AppLayout';
import { Icon, InfoNotice, Spinner } from '../components/ui';

export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center px-4 py-10">
      <div className="pointer-events-none absolute inset-0 bg-grid opacity-40" />
      <div className="pointer-events-none absolute left-1/2 top-0 h-80 w-[640px] -translate-x-1/2 rounded-full bg-electric-400/10 blur-[110px]" />
      <div className="relative w-full max-w-4xl overflow-hidden rounded-3xl border border-white/[0.08] bg-midnight-900/80 shadow-card backdrop-blur-2xl md:grid md:grid-cols-[1fr_1.05fr]">
        <div className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-midnight-800 via-midnight-900 to-midnight-950 p-8 md:flex">
          <div className="pointer-events-none absolute -right-16 top-1/3 h-56 w-56 rounded-full bg-electric-400/10 blur-3xl animate-fog-drift" />
          <Link to="/" className="relative flex items-center gap-2.5">
            <BrandMark />
            <span className="font-display text-base font-extrabold tracking-[0.18em] text-white">FOG MODE</span>
          </Link>
          <div className="relative">
            <p className="kicker mb-3">Never lose a connection in the fog</p>
            <p className="font-display text-2xl font-bold leading-snug text-white">Know your chance of making the connection — before you reach the platform.</p>
            <ul className="mt-6 space-y-2.5 text-sm text-slate-400">
              <li className="flex items-center gap-2.5"><Icon name="check" className="h-4 w-4 text-electric-300" />Real railway data only, with its source shown</li>
              <li className="flex items-center gap-2.5"><Icon name="check" className="h-4 w-4 text-electric-300" />Uncertainty and data confidence, kept separate</li>
              <li className="flex items-center gap-2.5"><Icon name="check" className="h-4 w-4 text-electric-300" />Alerts only when something meaningful changes</li>
            </ul>
          </div>
          <p className="relative text-[11px] leading-relaxed text-slate-500">Railway data is provided by RailRadar, an independent platform not affiliated with Indian Railways, CRIS or IRCTC.</p>
        </div>
        <div className="p-6 sm:p-9">
          <Link to="/" className="mb-6 inline-flex items-center gap-2 text-xs text-slate-500 transition hover:text-slate-300 md:hidden"><Icon name="arrow" className="h-4 w-4 rotate-180" />Back to home</Link>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white">{title}</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">{subtitle}</p>
          <div className="mt-7">{children}</div>
          <div className="mt-6 text-sm text-slate-400">{footer}</div>
        </div>
      </div>
    </div>
  );
}

export function Login() {
  const { login, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (isAuthenticated) return <Navigate to={location.state?.from ?? '/app'} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email.trim().toLowerCase(), password);
      navigate(location.state?.from ?? '/app', { replace: true });
    } catch (err) {
      setError(err instanceof AuthError ? err.message : 'Sign in failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Welcome back" subtitle="Sign in to see your monitored journeys and connection risk." footer={<>New to FOG MODE? <Link to="/register" className="link">Create an account</Link></>}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && <InfoNotice tone="amber" title="Could not sign in">{error}</InfoNotice>}
        <div>
          <label htmlFor="email" className="label">Email</label>
          <input id="email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
        </div>
        <div>
          <label htmlFor="password" className="label">Password</label>
          <input id="password" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" autoComplete="current-password" required />
        </div>
        <button type="submit" className="btn-primary w-full py-3" disabled={busy || !email || !password}>
          {busy ? <><Spinner className="h-4 w-4" /> Signing in…</> : <>Sign in<Icon name="arrow" className="h-4 w-4" /></>}
        </button>
      </form>
    </AuthShell>
  );
}
