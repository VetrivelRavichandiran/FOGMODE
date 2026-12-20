import { Link } from 'react-router-dom';
import type { Journey } from '../lib/types';
import { fmtDate, fmtAge, pct } from '../lib/format';
import { RiskBadge } from './ui';
import { Icon } from './ui';

export function JourneyCard({ journey, compact = false }: { journey: Journey; compact?: boolean }) {
  const a = journey.latest;
  return (
    <Link to={`/journeys/${journey.id}`} className="glass group block p-4 transition hover:border-electric-400/30 hover:bg-white/[0.055] sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{journey.name}</p>
          <p className="mt-0.5 text-xs text-slate-400">
            {journey.firstTrainNumber} {journey.firstTrainName} → {journey.secondTrainNumber} {journey.secondTrainName}
          </p>
        </div>
        <RiskBadge risk={a?.risk ?? 'UNKNOWN'} size="sm" />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1.5"><Icon name="station" className="h-3.5 w-3.5 text-slate-500" />{journey.originCode} → {journey.interchangeCode} → {journey.destinationCode}</span>
        <span className="inline-flex items-center gap-1.5"><Icon name="clock" className="h-3.5 w-3.5 text-slate-500" />{fmtDate(journey.travelDate)}</span>
      </div>
      {!compact && (
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3 text-xs">
          <span className="text-slate-500">
            {a?.successProbability != null ? <>Connection chance <span className="font-mono font-semibold text-slate-200">{pct(a.successProbability)}</span></> : 'Not evaluated yet'}
            {journey.status !== 'ACTIVE' && <span className="ml-2 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-slate-400">{journey.status.toLowerCase()}</span>}
          </span>
          <span className="inline-flex items-center gap-1 text-slate-500 transition group-hover:text-electric-300">
            {journey.lastEvaluatedAt ? `Checked ${fmtAge(journey.lastEvaluatedAt)}` : 'Open'}
            <Icon name="chevron" className="h-3.5 w-3.5" />
          </span>
        </div>
      )}
    </Link>
  );
}
