import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { AUTH_MODE, AuthError, authApi } from '../lib/session';
import { AuthShell } from './Login';
import { Icon, InfoNotice, Spinner } from '../components/ui';

function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return 'Password must be at least 8 characters long.';
  if (AUTH_MODE === 'cognito' && (pw.length < 10 || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw))) {
    return 'Password must be at least 10 characters and include upper case, lower case and a number.';
  }
  return null;
}

export function Register() {
  const { login, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  if (isAuthenticated) return <Navigate to="/app" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) { setError('Enter a valid email address.'); return; }
    const problem = passwordProblem(password);
    if (problem) { setError(problem); return; }
    if (password !== confirmPw) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try {
      const out = await authApi.register(cleanEmail, password);
      if (out.needsConfirmation) {
        setInfo(out.message);
        setStep('confirm');
      } else {
        await login(cleanEmail, password);
        navigate('/app', { replace: true });
      }
    } catch (err) {
      setError(err instanceof AuthError ? err.message : 'Could not create your account. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await authApi.confirm(email.trim().toLowerCase(), code);
      await login(email.trim().toLowerCase(), password);
      navigate('/app', { replace: true });
    } catch (err) {
      setError(err instanceof AuthError ? err.message : 'Could not verify your email. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setError(null);
    try {
      await authApi.resendCode(email.trim().toLowerCase());
      setInfo('A new verification code is on its way.');
    } catch (err) {
      setError(err instanceof AuthError ? err.message : 'Could not resend the code.');
    }
  };

  if (step === 'confirm') {
    return (
      <AuthShell title="Verify your email" subtitle={`Enter the code we sent to ${email}.`} footer={<>Wrong email? <button className="link" onClick={() => { setStep('form'); setError(null); }}>Go back</button></>}>
        <form onSubmit={confirm} className="space-y-4">
          {error && <InfoNotice tone="amber" title="Verification problem">{error}</InfoNotice>}
          {info && <InfoNotice tone="info">{info}</InfoNotice>}
          <div>
            <label htmlFor="code" className="label">Verification code</label>
            <input id="code" className="input font-mono tracking-[0.3em]" value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 8))} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" required />
          </div>
          <button type="submit" className="btn-primary w-full py-3" disabled={busy || code.length < 4}>{busy ? <><Spinner className="h-4 w-4" /> Verifying…</> : <>Verify and sign in<Icon name="arrow" className="h-4 w-4" /></>}</button>
          <button type="button" onClick={resend} className="btn-ghost w-full">Send a new code</button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Create your account" subtitle="Start monitoring your connections with real railway data." footer={<>Already have an account? <Link to="/login" className="link">Sign in</Link></>}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && <InfoNotice tone="amber" title="Could not create account">{error}</InfoNotice>}
        <div>
          <label htmlFor="email" className="label">Email</label>
          <input id="email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
        </div>
        <div>
          <label htmlFor="password" className="label">Password</label>
          <input id="password" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={AUTH_MODE === 'cognito' ? '10+ characters, upper, lower, number' : 'At least 8 characters'} autoComplete="new-password" required />
        </div>
        <div>
          <label htmlFor="confirm" className="label">Confirm password</label>
          <input id="confirm" type="password" className="input" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} placeholder="Repeat your password" autoComplete="new-password" required />
        </div>
        <button type="submit" className="btn-primary w-full py-3" disabled={busy || !email || !password}>
          {busy ? <><Spinner className="h-4 w-4" /> Creating account…</> : <>Create account<Icon name="arrow" className="h-4 w-4" /></>}
        </button>
        <p className="text-[11px] leading-relaxed text-slate-500">FOG MODE stores your email, your journeys and your alert preferences. Railway data is never used to identify you. {AUTH_MODE === 'local' && 'Local development mode: credentials are checked by your local API server only.'}</p>
      </form>
    </AuthShell>
  );
}
