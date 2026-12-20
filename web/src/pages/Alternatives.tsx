import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { JourneyDetail } from '../lib/types';
import { ProbabilityBar } from '../components/RiskGauge';
import { Card, ErrorNotice, FadeIn, Icon, InfoNotice, PageHeader, RiskBadge, Skeleton, Spinner } from '../components/ui';
import { RISK_META } from '../lib/risk';
import { fmtAge, fmtDateTime, fmtTimeWithDay, pct } from '../lib/format';

export function AlternativesPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const detailQuery = useQuery({ queryKey: ['journey', id], queryFn: () => api<JourneyDetail>(`/journeys/${id}`), enabled: !!id });
  const refresh = useMutation({
    mutationFn: () => api<JourneyDetail>(`/journeys/${id}/refresh`, { method: 'POST', body: {} }),
    onSuccess: (data) => qc.setQueryData(['journey', id], data),
  });
  const j = detailQuery.data?.journey;

  if (detailQuery.isLoading) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-48 w-full" /></div>;
  if (detailQuery.isError || !j) return <ErrorNotice title="Journey not available" message={errorMessage(detailQuery.error)} />;
  const alts = j.alternatives;
  const a = j.latest;
  const risk = a?.risk ?? 'UNKNOWN';

  return (
    <div>
      <Link to={`/journeys/${j.id}`} className="mb-5 inline-flex items-center gap-1.5 text-xs text-slate-400 transition hover:text-electric-300"><Icon name="arrow" className="h-3.5 w-3.5 rotate-180" />Back to live monitor</Link>
      <PageHeader
        kicker="Alternative journey discovery"
        title="Your onward options"
        subtitle={`Real later services from ${j.interchangeName} (${j.interchangeCode}) to ${j.destinationName} (${j.destinationCode}). Nothing here is invented.`}
        actions={<button className="btn-primary" onClick={() => refresh.mutate()} disabled={refresh.isPending}>{refresh.isPending ? <Spinner className="h-4 w-4" /> : <Icon name="refresh" className="h-4 w-4" />}Refresh journey</button>}
      />

      <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-slate-400">
        <span>Current connection risk:</span><RiskBadge risk={risk} />
        {a?.successProbability != null && <span>· chance {pct(a.successProbability)}</span>}
        <span>· current connecting train {j.secondTrainNumber} {j.secondTrainName}</span>
      </div>

      {refresh.isError && <div className="mb-4"><ErrorNotice title="Refresh failed" message={errorMessage(refresh.error)} /></div>}

      {!alts && risk !== 'AT_RISK' && risk !== 'CRITICAL' && risk !== 'MISSED' && (
        <InfoNotice tone="info" title="Alternatives are prepared when they are needed">
          Your connection is not at risk right now, so FOG MODE has not spent provider requests on alternative services. Use “Refresh journey” to check again, or come back when the risk rises.
        </InfoNotice>
      )}

      {!alts && (risk === 'AT_RISK' || risk === 'CRITICAL' || risk === 'MISSED') && (
        <div className="glass flex flex-col items-center px-6 py-10 text-center">
          <Spinner className="h-6 w-6 text-electric-300" />
          <p className="mt-3 text-sm text-slate-300">Searching real onward services from the provider…</p>
          <button className="btn-ghost mt-4" onClick={() => refresh.mutate()}>Check now</button>
        </div>
      )}

      {alts && (!alts.supported || alts.options.length === 0) && (
        <InfoNotice tone="amber" title="Alternatives cannot currently be verified">
          {alts.message}
          <span className="mt-1 block text-xs opacity-80">Checked at {fmtDateTime(alts.retrievedAt)}. FOG MODE does not list invented trains or times.</span>
        </InfoNotice>
      )}

      {alts && alts.options.length > 0 && (
        <>
          <p className="mb-4 text-xs leading-relaxed text-slate-500">{alts.message} Retrieved {fmtAge(alts.retrievedAt)}.</p>
          <div className="space-y-4">
            {alts.options.map((o, i) => {
              const meta = RISK_META[o.risk] ?? RISK_META.UNKNOWN;
              return (
                <FadeIn key={o.trainNumber} delay={i * 0.05}>
                  <Card className={`relative overflow-hidden p-5 sm:p-6 ${o.recommended ? 'border-electric-400/35' : ''}`}>
                    {o.recommended && <span className="absolute right-0 top-0 rounded-bl-xl bg-electric-400 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-midnight-950">Recommended</span>}
                    <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] font-mono text-xs font-bold text-slate-300">#{o.rank}</span>
                          <h2 className="font-display text-lg font-bold text-white"><span className="font-mono text-electric-300">{o.trainNumber}</span> {o.trainName}</h2>
                          <RiskBadge risk={o.risk} size="sm" />
                          <span className={`chip ${o.verified ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : 'border-amber-400/30 bg-amber-400/10 text-amber-200'}`}>{o.verified ? 'Verified live data' : 'Timetable based'}</span>
                        </div>
                        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                          <Mini label="Departs interchange" value={fmtTimeWithDay(o.departure)} />
                          <Mini label="Reaches destination" value={o.arrival ? fmtTimeWithDay(o.arrival, o.departure) : '—'} />
                          <Mini label="Travel time" value={o.durationMinutes != null ? `${Math.floor(o.durationMinutes / 60)}h ${o.durationMinutes % 60}m` : '—'} />
                          <Mini label="Buffer after change" value={o.bufferMinutes != null ? `${o.bufferMinutes > 0 ? '+' : ''}${Math.round(o.bufferMinutes)} min` : '—'} tone={(o.bufferMinutes ?? 0) < 0 ? 'bad' : 'good'} />
                        </div>
                        <ul className="mt-4 space-y-1.5 text-sm leading-relaxed text-slate-300">
                          {o.explanation.map((line, k) => (
                            <li key={k} className="flex gap-2.5"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" /><span>{line}</span></li>
                          ))}
                        </ul>
                      </div>
                      <div className="w-full shrink-0 rounded-xl border border-white/[0.07] bg-white/[0.025] p-4 lg:w-56">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Chance to catch it</p>
                        <p className="mt-1 font-display text-3xl font-bold tabular" style={{ color: meta.color }}>{pct(o.successProbability)}</p>
                        <div className="mt-3"><ProbabilityBar value={o.successProbability} risk={o.risk} /></div>
                        <p className="mt-3 text-[11px] leading-relaxed text-slate-500">Data confidence {Math.round(o.dataConfidence)}/100 · these are options to review, not bookings. Confirm seats and tickets on official channels.</p>
                      </div>
                    </div>
                  </Card>
                </FadeIn>
              );
            })}
          </div>
          {alts.rejectedCount > 0 && (
            <p className="mt-5 text-xs leading-relaxed text-slate-500">
              {alts.rejectedCount} other service{alts.rejectedCount === 1 ? '' : 's'} returned by the provider were left out: they had already departed, were your current train, lacked usable times, or gave a connection chance below 50%.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Mini({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'good' | 'bad' }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2">
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">{label}</p>
      <p className={`mt-0.5 font-mono text-sm font-semibold tabular ${tone === 'good' ? 'text-emerald-300' : tone === 'bad' ? 'text-rose-300' : 'text-white'}`}>{value}</p>
    </div>
  );
}
