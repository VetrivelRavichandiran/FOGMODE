import { motion } from 'framer-motion';
import type { RiskLevel } from '../lib/types';
import { RISK_META } from '../lib/risk';

/** Radial probability gauge. The arc shows the success probability; the colour shows the risk band. */
export function RiskGauge({ probability, risk, size = 190, compact = false }: { probability: number | null; risk: RiskLevel; size?: number; compact?: boolean }) {
  const meta = RISK_META[risk] ?? RISK_META.UNKNOWN;
  const stroke = size * 0.075;
  const r = (size - stroke) / 2 - stroke * 0.6;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;
  const value = probability == null ? 0 : Math.max(0, Math.min(1, probability));
  const dash = circumference * 0.75; // 270 degree arc
  const gap = circumference - dash;
  const filled = dash * value;

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }} role="img"
      aria-label={probability == null ? `Connection probability unknown, risk ${meta.label}` : `Connection success probability ${Math.round(value * 100)} percent, risk ${meta.label}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-[225deg]">
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={stroke} strokeDasharray={`${dash} ${gap}`} strokeLinecap="round" />
        {probability != null && (
          <motion.circle
            cx={cx} cy={cy} r={r} fill="none" stroke={meta.color} strokeWidth={stroke} strokeLinecap="round"
            strokeDasharray={`${filled} ${circumference}`}
            initial={{ strokeDasharray: `0 ${circumference}` }}
            animate={{ strokeDasharray: `${filled} ${circumference}` }}
            transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
            style={{ filter: `drop-shadow(0 0 10px ${meta.color}55)` }}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-500">{probability == null ? 'No estimate' : 'chance'}</span>
        <span className={`font-display font-bold tracking-tight tabular ${compact ? 'text-3xl' : 'text-5xl'}`} style={{ color: probability == null ? '#94a3b8' : meta.color }}>
          {probability == null ? '—' : `${Math.round(value * 100)}%`}
        </span>
        {!compact && <span className="mt-1 text-[11px] font-semibold uppercase tracking-[0.2em]" style={{ color: meta.color }}>{meta.label}</span>}
      </div>
    </div>
  );
}

/** Thin horizontal probability bar used in comparisons. */
export function ProbabilityBar({ value, risk, label, height = 8 }: { value: number | null; risk: RiskLevel; label?: string; height?: number }) {
  const meta = RISK_META[risk] ?? RISK_META.UNKNOWN;
  const w = value == null ? 0 : Math.max(0, Math.min(1, value)) * 100;
  return (
    <div>
      {label && (
        <div className="mb-1.5 flex items-center justify-between text-xs">
          <span className="text-slate-400">{label}</span>
          <span className="font-mono font-semibold tabular" style={{ color: meta.color }}>{value == null ? '—' : `${Math.round(w)}%`}</span>
        </div>
      )}
      <div className="overflow-hidden rounded-full bg-white/[0.06]" style={{ height }}>
        <motion.div className="h-full rounded-full" style={{ background: `linear-gradient(90deg, ${meta.color}88, ${meta.color})` }}
          initial={{ width: 0 }} animate={{ width: `${w}%` }} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }} />
      </div>
    </div>
  );
}
