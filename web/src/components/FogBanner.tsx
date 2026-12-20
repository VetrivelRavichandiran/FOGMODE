import { AnimatePresence, motion } from 'framer-motion';
import type { ConnectionAssessment } from '../lib/types';
import { Icon } from './ui';

/** Shows the real fog-mode state computed by the backend. Hidden when data is fresh and complete. */
export function FogBanner({ assessment }: { assessment: ConnectionAssessment | null }) {
  if (!assessment) return null;
  const fog = assessment.fog;
  const hasMessages = fog.messages.length > 0;
  if (!fog.active && !hasMessages) return null;
  const blinded = fog.level === 'BLIND';
  const fogged = fog.level === 'FOGGED';
  const tone = blinded || fogged
    ? 'border-amber-400/30 bg-gradient-to-r from-amber-500/[0.14] via-amber-400/[0.06] to-transparent'
    : 'border-cyan-400/25 bg-gradient-to-r from-cyan-500/[0.10] via-cyan-400/[0.04] to-transparent';
  const text = blinded || fogged ? 'text-amber-100' : 'text-cyan-100';

  return (
    <AnimatePresence>
      <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className={`relative overflow-hidden rounded-2xl border p-4 sm:p-5 ${tone}`} role="status" aria-live="polite">
        <div className="pointer-events-none absolute -right-10 -top-16 h-48 w-48 rounded-full bg-white/[0.05] blur-2xl animate-fog-drift" />
        <div className="relative flex items-start gap-3.5">
          <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] ${text}`}>
            <Icon name="fog" className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className={`font-display text-sm font-semibold ${text}`}>Fog mode · {fog.level === 'BLIND' ? 'Blind' : fog.level === 'FOGGED' ? 'Fogged' : 'Hazy'}</p>
              {fog.oldestDataAgeMinutes != null && (
                <span className="chip border-white/10 bg-white/[0.05] text-slate-300">newest data {Math.round(fog.oldestDataAgeMinutes)} min old</span>
              )}
            </div>
            {hasMessages ? (
              <ul className={`mt-2 space-y-1 text-sm leading-relaxed ${text} opacity-90`}>
                {fog.messages.map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            ) : (
              <p className={`mt-1 text-sm ${text} opacity-85`}>Some railway information is incomplete. Uncertainty has been widened to reflect this.</p>
            )}
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              FOG MODE widened its uncertainty and lowered its confidence. This is not a guarantee. Check official station displays before you rely on this estimate.
            </p>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}

/** Data confidence and prediction confidence are separate metrics. */
export function ConfidencePanel({ assessment }: { assessment: ConnectionAssessment }) {
  const rows: { key: keyof ConnectionAssessment['confidenceBreakdown']; label: string; hint: string }[] = [
    { key: 'freshness', label: 'Freshness', hint: 'How recent the railway updates are' },
    { key: 'source', label: 'Source quality', hint: 'Provider live report vs estimate vs timetable' },
    { key: 'completeness', label: 'Completeness', hint: 'Platforms and predicted times present' },
    { key: 'consistency', label: 'Consistency', hint: 'Records agree with each other and with the provider' },
    { key: 'calibration', label: 'Calibration', hint: 'Historical prediction errors available for this train' },
  ];
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Data confidence</p>
          <p className="mt-1 font-display text-3xl font-bold text-white tabular">{Math.round(assessment.dataConfidence)}<span className="text-base text-slate-500">/100</span></p>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">How much we trust the railway information we received.</p>
        </div>
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Prediction confidence</p>
          <p className="mt-1 font-display text-3xl font-bold text-white tabular">{Math.round(assessment.predictionConfidence)}<span className="text-base text-slate-500">/100</span></p>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">How precise the probability estimate is, given arrival and departure uncertainty (σ {assessment.totalSigmaMinutes ?? '—'} min).</p>
        </div>
      </div>
      <div className="space-y-3">
        {rows.map((r) => {
          const v = assessment.confidenceBreakdown[r.key];
          return (
            <div key={r.key}>
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300">{r.label} <span className="hidden text-slate-500 sm:inline">· {r.hint}</span></span>
                <span className="font-mono tabular text-slate-400">{Math.round((v ?? 0) * 100)}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                <div className="h-full rounded-full bg-gradient-to-r from-electric-500 to-electric-300" style={{ width: `${Math.round((v ?? 0) * 100)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-xs leading-relaxed text-slate-500">
        A high probability with low data confidence is not a strong signal. FOG MODE keeps these two numbers separate so you can judge how much to rely on the estimate.
      </p>
    </div>
  );
}
