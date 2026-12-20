import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import type { AlertItem, HealthResponse } from '../lib/types';
import { Icon } from './ui';

const NAV = [
  { to: '/app', label: 'Overview', icon: 'home', end: true },
  { to: '/journeys/new', label: 'New journey', icon: 'plus' },
  { to: '/search', label: 'Search', icon: 'search' },
  { to: '/alerts', label: 'Alerts', icon: 'bell' },
  { to: '/history', label: 'History', icon: 'history' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
  { to: '/ai', label: 'AI assistant', icon: 'spark' },
  { to: '/admin', label: 'Operations', icon: 'admin' },
];

export function BrandMark({ className = 'h-9 w-9' }: { className?: string }) {
  return (
    <span className={`relative inline-flex items-center justify-center rounded-xl border border-electric-400/30 bg-gradient-to-br from-electric-400/20 to-transparent ${className}`}>
      <svg viewBox="0 0 32 32" className="h-[62%] w-[62%]" fill="none" aria-hidden="true">
        <path d="M5 21c4-6 7 2 11-3s6-1 8-5" stroke="#22d3ee" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="23" cy="8" r="3" fill="#f59e0b" />
        <path d="M7 26h15" stroke="#64748b" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <BrandMark />
      <span className="leading-none">
        <span className="block font-display text-base font-extrabold tracking-[0.18em] text-white">FOG MODE</span>
        <span className="mt-1 block text-[10px] font-medium tracking-[0.08em] text-slate-500">Connection intelligence</span>
      </span>
    </span>
  );
}

export function ProviderPill({ health, loading }: { health?: HealthResponse; loading?: boolean }) {
  if (loading) return <span className="chip border-white/10 bg-white/[0.04] text-slate-400">Checking data source…</span>;
  if (!health) return <span className="chip border-rose-400/30 bg-rose-400/10 text-rose-200">Service unreachable</span>;
  const p = health.provider;
  if (!p.configured) {
    return <span className="chip border-amber-400/30 bg-amber-400/10 text-amber-200" title="No railway provider credentials are configured. FOG MODE will not invent data."><span className="h-1.5 w-1.5 rounded-full bg-amber-300" />Provider setup needed</span>;
  }
  const st = p.health?.status ?? 'OK';
  const cls = st === 'OK' ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : st === 'DOWN' ? 'border-rose-400/30 bg-rose-400/10 text-rose-200' : 'border-amber-400/30 bg-amber-400/10 text-amber-200';
  return (
    <span className={`chip ${cls}`} title={`Live railway data from ${p.provider}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${st === 'OK' ? 'bg-emerald-300' : st === 'DOWN' ? 'bg-rose-300' : 'bg-amber-300'}`} />
      {st === 'OK' ? 'Live data' : st === 'DOWN' ? 'Provider down' : 'Provider degraded'}
    </span>
  );
}

export function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('/health', { auth: false }), refetchInterval: 60_000, staleTime: 20_000 });
}

export function AppLayout() {
  const { session, logout } = useAuth();
  const location = useLocation();
  const health = useHealth();
  const alerts = useQuery({
    queryKey: ['alerts', 'badge'],
    queryFn: () => api<{ alerts: AlertItem[]; unread: number }>('/alerts?limit=50'),
    refetchInterval: 30_000,
  });
  const unread = alerts.data?.unread ?? 0;

  return (
    <div className="min-h-screen">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-electric-400 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-midnight-950">Skip to main content</a>
      <div className="flex min-h-screen">
        {/* Sidebar (desktop) */}
        <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-white/[0.06] bg-midnight-950/70 px-4 py-6 backdrop-blur-xl lg:flex">
          <NavLink to="/app" className="px-2"><Wordmark /></NavLink>
          <nav aria-label="Primary" className="mt-8 flex-1 space-y-1">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end}
                className={({ isActive }) => `group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${isActive ? 'bg-electric-400/[0.12] text-white shadow-[inset_0_0_0_1px_rgba(34,211,238,0.22)]' : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'}`}>
                <Icon name={n.icon} className="h-[18px] w-[18px]" />
                <span className="flex-1">{n.label}</span>
                {n.to === '/alerts' && unread > 0 && <span className="rounded-full bg-electric-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-midnight-950">{unread}</span>}
              </NavLink>
            ))}
          </nav>
          <div className="mt-6 space-y-3 border-t border-white/[0.06] pt-4">
            <div className="px-1"><ProviderPill health={health.data} loading={health.isLoading} /></div>
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-slate-200">{session?.email ?? 'Passenger'}</p>
                <p className="text-[10px] uppercase tracking-wider text-slate-500">Signed in</p>
              </div>
              <button onClick={logout} className="rounded-lg border border-white/10 p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white" aria-label="Sign out" title="Sign out">
                <Icon name="logout" className="h-4 w-4" />
              </button>
            </div>
          </div>
        </aside>

        {/* Main */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Mobile top bar */}
          <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-white/[0.06] bg-midnight-950/80 px-4 py-3 backdrop-blur-xl lg:hidden">
            <NavLink to="/app"><Wordmark /></NavLink>
            <div className="flex items-center gap-2">
              <ProviderPill health={health.data} loading={health.isLoading} />
              <button onClick={logout} className="rounded-lg border border-white/10 p-2 text-slate-400" aria-label="Sign out"><Icon name="logout" className="h-4 w-4" /></button>
            </div>
          </header>
          <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 pb-28 pt-6 sm:px-6 lg:px-10 lg:pb-14 lg:pt-9">
            <Outlet />
          </main>
        </div>
      </div>

      {/* Mobile bottom nav */}
      <nav aria-label="Mobile navigation" className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.08] bg-midnight-950/90 px-2 py-2 backdrop-blur-xl lg:hidden">
        <div className="mx-auto flex max-w-md items-center justify-around">
          {NAV.slice(0, 6).map((n) => {
            const active = n.end ? location.pathname === n.to : location.pathname.startsWith(n.to);
            return (
              <NavLink key={n.to} to={n.to} end={n.end} className={`relative flex flex-col items-center gap-1 rounded-lg px-2.5 py-1.5 text-[10px] font-medium ${active ? 'text-electric-300' : 'text-slate-500'}`}>
                <Icon name={n.icon} className="h-[18px] w-[18px]" />
                {n.label.split(' ')[0]}
                {n.to === '/alerts' && unread > 0 && <span className="absolute right-1 top-0.5 h-2 w-2 rounded-full bg-electric-400" />}
              </NavLink>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
