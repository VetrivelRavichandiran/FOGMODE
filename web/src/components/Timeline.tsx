import { addIstDays } from '@fogmode/core';
import type { JourneyDetail } from '../lib/types';
import { fmtClock, fmtDate, fmtTime, fmtTimeWithDay, signedMinutes } from '../lib/format';
import { RISK_META } from '../lib/risk';
import { Icon } from './ui';

/** Journey timeline built only from timetable data and the latest backend assessment. */
export function JourneyTimeline({ detail }: { detail: JourneyDetail }) {
  const { journey, legs } = detail;
  const a = journey.latest;
  const leg0 = legs[0];
  const leg1 = legs[1];
  if (!leg0 || !leg1) return null;
  const scheduledArrive = `${leg0.alight.time ?? ''}`;
  const destArrivalDate = addIstDays(leg1.originStartDate, (leg1.alight.day ?? 1) - 1);
  const meta = RISK_META[a?.risk ?? 'UNKNOWN'];

  const depMs = a?.expectedDeparture ? Date.parse(a.expectedDeparture) : null;
  const arrMs = a?.expectedArrival ? Date.parse(a.expectedArrival) : null;
  const spanMin = depMs != null && arrMs != null ? Math.max(1, (depMs - arrMs) / 60000) : null;
  const reqMin = a?.requiredInterchangeMinutes ?? null;
  const bufMin = a?.bufferMinutes ?? null;
  const reqPct = spanMin != null && reqMin != null ? Math.min(100, (reqMin / spanMin) * 100) : null;

  return (
    <div className="space-y-6">
      {/* Horizontal connection window */}
      <div>
        <div className="mb-2 flex items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Connection window at {journey.interchangeCode}</p>
            <p className="mt-0.5 text-sm text-slate-300">
              {a?.expectedArrival && a?.expectedDeparture
                ? <>Expected arrival <span className="font-mono text-white">{fmtTimeWithDay(a.expectedArrival)}</span> → expected departure <span className="font-mono text-white">{fmtTimeWithDay(a.expectedDeparture, a.expectedArrival)}</span></>
                : 'Expected times are not available yet.'}
            </p>
          </div>
          {bufMin != null && (
            <span className="shrink-0 rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold tabular" style={{ color: meta.color, borderColor: `${meta.color}44`, background: `${meta.color}14` }}>
              {signedMinutes(bufMin)} buffer
            </span>
          )}
        </div>
        <div className="relative h-9 overflow-hidden rounded-xl border border-white/10 bg-midnight-900/70">
          {spanMin != null && reqPct != null ? (
            <>
              <div className="absolute inset-y-0 left-0 bg-gradient-to-r from-electric-500/50 to-electric-400/25" style={{ width: `${reqPct}%` }} />
              <div className="absolute inset-y-0 border-l border-white/30 border-dashed" style={{ left: `${reqPct}%` }} />
              <div className="absolute inset-y-0 right-0" style={{ left: `${reqPct}%`, background: (bufMin ?? 0) >= 0 ? 'linear-gradient(90deg, rgba(52,211,153,0.28), rgba(52,211,153,0.10))' : 'linear-gradient(90deg, rgba(244,63,94,0.35), rgba(244,63,94,0.15))' }} />
              <div className="absolute inset-0 flex items-center justify-between px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-white/80">
                <span>walk + platform change · {reqMin} min needed</span>
                <span className="hidden sm:inline">{(bufMin ?? 0) >= 0 ? `spare ${Math.round(bufMin ?? 0)} min` : `short by ${Math.abs(Math.round(bufMin ?? 0))} min`}</span>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center px-3 text-xs text-slate-500">Connection window not available</div>
          )}
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
          <span>Arrive at interchange</span>
          {a?.connectionDeadline && <span className="font-mono">Be at the platform by {fmtTime(a.connectionDeadline)}</span>}
          <span>Connecting train leaves</span>
        </div>
      </div>

      {/* Vertical itinerary */}
      <ol className="relative space-y-5">
        <Rail />
        <Stop
          time={fmtClock(leg0.board.time)} label={`Board ${leg0.trainNumber} ${leg0.trainName}`}
          detail={`${leg0.board.name} (${leg0.board.code}) · ${fmtDate(leg0.travelDate)}`} icon="train"
        />
        <Stop
          time={a?.expectedArrival ? fmtTime(a.expectedArrival) : fmtClock(leg0.alight.time)}
          timeNote={a?.expectedArrival ? `timetable ${fmtClock(leg0.alight.time)}` : 'timetable'}
          label={`Arrive ${journey.interchangeName} (${journey.interchangeCode})`}
          detail={`${journey.interchangeComplexity.toLowerCase()} complexity station · change to train ${leg1.trainNumber}`}
          icon="station" tone={(a?.bufferMinutes ?? 0) < 0 ? 'warn' : 'default'}
        />
        <Stop
          time={a?.expectedDeparture ? fmtTime(a.expectedDeparture) : fmtClock(leg1.board.time)}
          timeNote={a?.expectedDeparture ? `timetable ${fmtClock(leg1.board.time)}` : 'timetable'}
          label={`Board ${leg1.trainNumber} ${leg1.trainName}`}
          detail={`${leg1.board.name} (${leg1.board.code}) · ${fmtDate(leg1.travelDate)}${a?.requiredInterchangeMinutes != null ? ` · ${a.requiredInterchangeMinutes} min needed to change` : ''}`}
          icon="train"
        />
        <Stop
          time={fmtClock(leg1.alight.time)} label={`Arrive ${journey.destinationName} (${journey.destinationCode})`}
          detail={`${leg1.alight.name} · scheduled ${fmtDate(destArrivalDate)} · timetable time, delays may apply`} icon="route" last
        />
      </ol>
      {scheduledArrive && (
        <p className="text-[11px] leading-relaxed text-slate-500">
          Scheduled arrival at {journey.interchangeCode}: {scheduledArrive} IST. Actual platforms are shown in the live details below when the provider publishes them.
        </p>
      )}
    </div>
  );
}

function Rail() {
  return <span aria-hidden className="pointer-events-none absolute left-[19px] top-4 bottom-4 w-px bg-gradient-to-b from-electric-400/50 via-white/10 to-transparent" />;
}

function Stop({ time, timeNote, label, detail, icon, tone = 'default', last = false }: { time: string; timeNote?: string; label: string; detail: string; icon: string; tone?: 'default' | 'warn'; last?: boolean }) {
  return (
    <li className="relative flex gap-4">
      <span className={`relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${tone === 'warn' ? 'border-amber-400/40 bg-amber-400/10 text-amber-200' : 'border-electric-400/25 bg-midnight-800 text-electric-300'} ${last ? '' : ''}`}>
        <Icon name={icon} className="h-[18px] w-[18px]" />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <span className="font-mono text-base font-semibold text-white tabular">{time}</span>
          {timeNote && <span className="text-[11px] text-slate-500">{timeNote}</span>}
        </div>
        <p className="mt-0.5 text-sm font-medium text-slate-100">{label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{detail}</p>
      </div>
    </li>
  );
}
