import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import type { RiskLevel } from '../lib/types';
import { RISK_META } from '../lib/risk';

// ------------------------------------------------------------------ Icons
const PATHS: Record<string, string> = {
  train: 'M8 3.5h8a4 4 0 0 1 4 4V15a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7.5a4 4 0 0 1 4-4Zm-4 8h16M9 21l-2 2m10-2 2 2M9 11.5h.01M15 11.5h.01',
  alert: 'M12 3 2.5 20h19L12 3Zm0 6v5m0 3v.5',
  fog: 'M4 8h11m-9 4h15M7 16h10m-6 4h7M18 8h2',
  gauge: 'M12 21a9 9 0 1 1 9-9m-9 0 4.5-4.5',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm12-10a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 16h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h0',
  home: 'M3 11.5 12 4l9 7.5M5.5 10v10h13V10',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm9 2-4.2-4.2',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2Zm4 4a2 2 0 0 0 4 0',
  history: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5m4 0v5l3 2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8-3 1.5-1-1-2.5-1.8.3a7 7 0 0 0-1.3-1.3l.3-1.8L15.2 4 14 5.5a7 7 0 0 0-4 0L8.8 4 6.3 5.7l.3 1.8A7 7 0 0 0 5.3 8.8L3.5 8.5l-1 2.5L4 12l-1.5 1 1 2.5 1.8-.3a7 7 0 0 0 1.3 1.3l-.3 1.8L8.8 20 10 18.5a7 7 0 0 0 4 0l1.2 1.5 2.5-1.7-.3-1.8a7 7 0 0 0 1.3-1.3l1.8.3 1-2.5L20 12Z',
  shield: 'M12 3 4.5 6v6c0 4.5 3.2 7.6 7.5 9 4.3-1.4 7.5-4.5 7.5-9V6L12 3Zm-3 9 2.2 2.2L15.5 10',
  logout: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5m5 5H4',
  chevron: 'm9 6 6 6-6 6',
  check: 'm5 12.5 4.5 4.5L19 7',
  refresh: 'M20 11a8 8 0 1 0-2.5 6M20 4v7h-7',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-10v5m0-8v.5',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v4l3 2',
  admin: 'M4 20V9l8-5 8 5v11M9 20v-6h6v6',
  station: 'M12 21s7-6 7-12a7 7 0 1 0-14 0c0 6 7 12 7 12Zm0-9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  spark: 'M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6',
  close: 'M6 6l12 12M18 6 6 18',
};

export function Icon({ name, className = 'h-5 w-5', strokeWidth = 1.8 }: { name: keyof typeof PATHS | string; className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.info} />
    </svg>
  );
}

// ------------------------------------------------------------------ Primitives
export function Card({ children, className = '', as: As = 'div' }: { children: ReactNode; className?: string; as?: 'div' | 'section' | 'article' }) {
  return <As className={`glass ${className}`}>{children}</As>;
}

export function Spinner({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function RiskBadge({ risk, size = 'md' }: { risk: RiskLevel | string; size?: 'sm' | 'md' | 'lg' }) {
  const meta = RISK_META[(risk as RiskLevel) in RISK_META ? (risk as RiskLevel) : 'UNKNOWN'];
  const cls = size === 'lg' ? 'px-3.5 py-1.5 text-xs' : size === 'sm' ? 'px-2 py-0.5 text-[10px]' : '';
  return (
    <span className={`chip ${meta.chip} ${cls}`}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.color, boxShadow: `0 0 10px ${meta.color}` }} />
      {meta.short}
    </span>
  );
}

export function PageHeader({ kicker, title, subtitle, actions }: { kicker?: string; title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {kicker && <p className="kicker mb-2">{kicker}</p>}
        <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function ErrorNotice({ title = 'Something went wrong', message, onRetry, code }: { title?: string; message: string; onRetry?: () => void; code?: string }) {
  return (
    <div className="rounded-2xl border border-rose-400/25 bg-rose-500/[0.07] p-4 text-sm text-rose-100" role="alert">
      <div className="flex items-start gap-3">
        <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-rose-50">{title}</p>
          <p className="mt-1 leading-relaxed text-rose-100/80">{message}</p>
          {code && <p className="mt-1.5 font-mono text-[11px] uppercase tracking-wider text-rose-200/60">{code}</p>}
          {onRetry && <button type="button" onClick={onRetry} className="btn-ghost btn-sm mt-3">Try again</button>}
        </div>
      </div>
    </div>
  );
}

export function InfoNotice({ tone = 'info', title, children }: { tone?: 'info' | 'amber' | 'emerald'; title?: string; children: ReactNode }) {
  const tones = {
    info: 'border-cyan-400/20 bg-cyan-400/[0.06] text-cyan-50',
    amber: 'border-amber-400/25 bg-amber-400/[0.07] text-amber-50',
    emerald: 'border-emerald-400/25 bg-emerald-400/[0.06] text-emerald-50',
  } as const;
  const icon = tone === 'amber' ? 'alert' : tone === 'emerald' ? 'check' : 'info';
  return (
    <div className={`rounded-2xl border p-4 text-sm leading-relaxed ${tones[tone]}`}>
      <div className="flex items-start gap-3">
        <Icon name={icon} className="mt-0.5 h-5 w-5 shrink-0 opacity-80" />
        <div>
          {title && <p className="font-semibold">{title}</p>}
          <div className={title ? 'mt-1 opacity-90' : 'opacity-90'}>{children}</div>
        </div>
      </div>
    </div>
  );
}

export function EmptyState({ icon = 'spark', title, children, actionTo, actionLabel }: { icon?: string; title: string; children?: ReactNode; actionTo?: string; actionLabel?: string }) {
  return (
    <div className="glass flex flex-col items-center px-6 py-12 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-electric-400/20 bg-electric-400/10 text-electric-300"><Icon name={icon} /></div>
      <h3 className="font-display text-lg font-semibold text-white">{title}</h3>
      {children && <div className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">{children}</div>}
      {actionTo && actionLabel && <Link to={actionTo} className="btn-primary mt-5">{actionLabel}<Icon name="arrow" className="h-4 w-4" /></Link>}
    </div>
  );
}

export function StatCard({ label, value, hint, icon, tone = 'default' }: { label: string; value: ReactNode; hint?: ReactNode; icon?: string; tone?: 'default' | 'cyan' | 'amber' | 'rose' | 'emerald' }) {
  const tones = {
    default: 'text-white', cyan: 'text-cyan-200', amber: 'text-amber-200', rose: 'text-rose-200', emerald: 'text-emerald-200',
  } as const;
  return (
    <div className="glass p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">{label}</p>
        {icon && <Icon name={icon} className={`h-4 w-4 ${tones[tone]}`} />}
      </div>
      <div className={`mt-2 font-display text-2xl font-bold tracking-tight tabular ${tones[tone]}`}>{value}</div>
      {hint && <p className="mt-1 text-xs leading-relaxed text-slate-500">{hint}</p>}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full border transition ${checked ? 'border-electric-400/60 bg-electric-400/80' : 'border-white/15 bg-white/10'} disabled:opacity-50`}>
      <span className={`absolute top-0.5 h-4.5 w-4.5 rounded-full bg-white shadow transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`} style={{ height: 18, width: 18 }} />
    </button>
  );
}

export function FadeIn({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) {
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, delay, ease: [0.22, 1, 0.36, 1] }} className={className}>
      {children}
    </motion.div>
  );
}

export function Skeleton({ className = 'h-4 w-full' }: { className?: string }) {
  return <div className={`skeleton rounded-lg ${className}`} />;
}

export function ActionButton({ children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...rest} className={`btn-primary ${rest.className ?? ''}`}>{children}</button>;
}
