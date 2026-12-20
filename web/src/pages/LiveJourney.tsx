import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { AlertItem, JourneyDetail } from '../lib/types';
import { ConfidencePanel, FogBanner } from '../components/FogBanner';
import { RiskGauge } from '../components/RiskGauge';
import { JourneyTimeline } from '../components/Timeline';
import { Card, ErrorNotice, FadeIn, Icon, InfoNotice, RiskBadge, Skeleton, Spinner } from '../components/ui';
import { RISK_META, SEVERITY_CHIP, VERIFICATION_CHIP, confidenceLabel, verificationLabel } from '../lib/risk';
import { fmtAge, fmtDate, fmtDateTime, fmtTime, pct, signedMinutes, titleCase } from '../lib/format';

const TRANSFER_BASIS_META: Record<string, { label: string; cls: string }> = {
  measured: { label: 'Measured', cls: 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200' },
  estimated: { label: 'Estimated', cls: 'border-white/10 bg-white/[0.04] text-slate-300' },
  unavailable: { label: 'Info unavailable', cls: 'border-amber-400/25 bg-amber-400/10 text-amber-200' },
};

export function LiveJourneyPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const detailQuery = useQuery({
    queryKey: ['journey', id],
    queryFn: () => api<JourneyDetail>(`/journeys/${id}`),
    enabled: !!id,
    refetchInterval: 15_000,
  });
  const refresh = useMutation({
    mutationFn: () => api<JourneyDetail>(`/journeys/${id}/refresh`, { method: 'POST', body: {} }),
    onSuccess: (data) => qc.setQueryData(['journey', id], data),
  });
  const d = detailQuery.data;
  const j = d?.journey;
  const a = j?.latest ?? null;

  if (detailQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" /><Skeleton className="h-64 w-full" /><Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (detailQuery.isError || !d || !j) {
    return (
      <div className="space-y-4">
        <ErrorNotice title="Journey not available" message={errorMessage(detailQuery.error)} onRetry={() => detailQuery.refetch()} />
        <Link to="/app" className="btn-ghost">Back to dashboard</Link>
      </div>
    );
  }

  const meta = RISK_META[a?.risk ?? 'UNKNOWN'];
  const prev = j.previous;
  const firstLeg = d.legs[0];
  const secondLeg = d.legs[1];
  const end = a?.expectedDeparture ? Date.parse(a.expectedDeparture) + 3 * 3600_000 : null;
  const finished = j.status !== 'ACTIVE' || (end != null && Date.now() > end && a?.risk !== 'AT_RISK' && a?.risk !== 'CRITICAL');

  return (
    <div>
      <Link to="/app" className="mb-5 inline-flex items-center gap-1.5 text-xs text-slate-400 transition hover:text-electric-300"><Icon name="arrow" className="h-3.5 w-3.5 rotate-180" />Dashboard</Link>

      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <p className="kicker mb-2">Live journey monitor</p>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">{j.name}</h1>
          <p className="mt-1.5 text-sm text-slate-400">
            {j.firstTrainNumber} {j.firstTrainName} → {j.secondTrainNumber} {j.secondTrainName}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">{j.originName} ({j.originCode}) → {j.interchangeName} ({j.interchangeCode}) → {j.destinationName} ({j.destinationCode}) · board {fmtDate(j.travelDate)}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <RiskBadge risk={a?.risk ?? 'UNKNOWN'} />
            {j.status === 'ACTIVE' ? <span className="chip border-emerald-400/25 bg-emerald-400/10 text-emerald-200">Monitoring active</span> : <span className="chip border-slate-400/25 bg-slate-400/10 text-slate-300">{j.status.toLowerCase()}</span>}
            {a?.fogMode && <span className="chip border-amber-400/30 bg-amber-400/10 text-amber-200">Fog {a.fog.level.toLowerCase()}</span>}
            {refresh.isError && <span className="text-xs text-rose-300">{errorMessage(refresh.error)}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
            {refresh.isPending ? <Spinner className="h-4 w-4" /> : <Icon name="refresh" className="h-4 w-4" />}Refresh now
          </button>
          <Link to={`/journeys/${j.id}/analysis`} className="btn-ghost"><Icon name="gauge" className="h-4 w-4" />What-if</Link>
          <Link to={`/journeys/${j.id}/alternatives`} className="btn-ghost"><Icon name="route" className="h-4 w-4" />Alternatives</Link>
        </div>
      </div>

      {j.lastError && (
        <div className="mb-5">
          <ErrorNotice title="The latest evaluation could not load railway data" message={`${j.lastError.message} The information below may be old. It is labelled with its age.`} code="RAIL_DATA_UNAVAILABLE" />
        </div>
      )}

      <div className="mb-5"><FogBanner assessment={a} /></div>

      {!a ? (
        <Card className="card-pad">
          <div className="flex items-center gap-3 text-sm text-slate-300"><Spinner className="h-4 w-4" />Waiting for the first railway evaluation…</div>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">FOG MODE is fetching live status for both trains. If the provider is unavailable, an honest error appears here. Use “Refresh now” to try again.</p>
        </Card>
      ) : (
        <FadeIn>
          <div className="grid gap-5 xl:grid-cols-[1.55fr_1fr]">
            <div className="space-y-5">
              {/* Risk card */}
              <Card className="relative overflow-hidden">
                <div className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full blur-3xl" style={{ background: `${meta.color}14` }} />
                <div className="relative card-pad">
                  <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
                    <RiskGauge probability={a.successProbability} risk={a.risk} size={190} />
                    <div className="min-w-0 flex-1 text-center sm:text-left">
                      <p className="kicker mb-2">Connection risk at {j.interchangeCode}</p>
                      <p className="text-lg font-medium leading-snug text-white">{a.summary}</p>
                      <p className="mt-2 text-sm leading-relaxed text-slate-400">{meta.blurb} A probability is an estimate, not a guarantee.</p>
                      <div className="mt-4 rounded-xl border border-white/10 bg-midnight-900/60 p-4 text-left">
                        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-electric-300/85"><Icon name="shield" className="h-4 w-4" />What to do now</div>
                        <p className="mt-1.5 text-sm leading-relaxed text-slate-100">{a.action.text}</p>
                      </div>
                    </div>
                  </div>

                  <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <Metric label="Expected arrival" value={a.expectedArrival ? fmtTime(a.expectedArrival) : '—'} hint={a.expectedArrival ? `${fmtDate(a.expectedArrival)} IST` : undefined} />
                    <Metric label="Expected departure" value={a.expectedDeparture ? fmtTime(a.expectedDeparture) : '—'} hint={a.expectedDeparture ? `${fmtDate(a.expectedDeparture)} IST` : undefined} />
                    <Metric label="Buffer" value={signedMinutes(a.bufferMinutes)} tone={(a.bufferMinutes ?? 0) >= 0 ? 'good' : 'bad'} hint={`${a.requiredInterchangeMinutes ?? '—'} min needed to change`} />
                    <Metric label="Data confidence" value={`${Math.round(a.dataConfidence)}/100`} hint={`${confidenceLabel(a.dataConfidence)} · prediction ${Math.round(a.predictionConfidence)}/100`} tone={a.dataConfidence >= 60 ? 'default' : 'warn'} />
                  </div>
                  <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
                    Failure probability {a.failureProbability != null ? pct(a.failureProbability, 1) : '—'} · model {a.policyVersion} · computed {fmtDateTime(a.computedAt)} · engine adds in {a.requiredInterchangeMinutes ?? '—'} min for the interchange (walk, platform change, boarding cut-off).
                  </p>
                  {a.transferBreakdown && (
                    <div className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">How the {a.requiredInterchangeMinutes} min interchange is built</p>
                        <span className={`chip ${(TRANSFER_BASIS_META[a.transferBreakdown.basis] ?? TRANSFER_BASIS_META.estimated).cls}`}>{TRANSFER_BASIS_META[a.transferBreakdown.basis]?.label ?? 'Estimated'} base</span>
                      </div>
                      <ul className="mt-2.5 flex flex-wrap gap-2">
                        {a.transferBreakdown.components.filter((c) => c.minutes > 0 || c.code === 'PLATFORM' || c.code === 'ACCESSIBILITY').map((c) => (
                          <li key={`${c.code}-${c.label}`} className="rounded-lg border border-white/[0.07] bg-midnight-900/50 px-2.5 py-1.5 text-[11px] text-slate-300" title={c.detail}>
                            <span className="font-mono font-semibold text-white tabular">{c.minutes} min</span> · {c.label}
                            <span className={`ml-1.5 ${(TRANSFER_BASIS_META[c.basis] ?? TRANSFER_BASIS_META.estimated).cls} rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider`}>{TRANSFER_BASIS_META[c.basis]?.label ?? c.basis}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 text-[11px] leading-relaxed text-slate-500">Measured values come from observed transfers or an authorised station dataset. Estimated values use the documented model. “Info unavailable” is a safety allowance, not a measurement.</p>
                    </div>
                  )}
                </div>
              </Card>

              {/* Timeline */}
              <Card className="card-pad">
                <h2 className="mb-5 font-display text-base font-semibold text-white">Journey timeline</h2>
                <JourneyTimeline detail={d} />
              </Card>

              {/* Factors */}
              <Card className="card-pad">
                <h2 className="font-display text-base font-semibold text-white">What is shaping this estimate</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">Each factor below comes from the live railway records or from the documented prediction model.</p>
                <ul className="mt-4 space-y-2.5">
                  {a.factors.length === 0 && <li className="text-sm text-slate-500">No special factors. The estimate uses the standard uncertainty model.</li>}
                  {a.factors.map((f, i) => (
                    <li key={`${f.code}-${i}`} className="flex gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5">
                      <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${f.impact === 'negative' ? 'border-rose-400/25 bg-rose-400/10 text-rose-300' : f.impact === 'positive' ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300' : 'border-white/10 bg-white/[0.04] text-slate-300'}`}>
                        <Icon name={f.impact === 'negative' ? 'alert' : f.impact === 'positive' ? 'check' : 'info'} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-100">{f.label}</p>
                        <p className="mt-0.5 text-xs leading-relaxed text-slate-400">{f.detail}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>

              <Card className="card-pad">
                <h2 className="mb-4 font-display text-base font-semibold text-white">Data confidence vs prediction confidence</h2>
                <ConfidencePanel assessment={a} />
              </Card>
            </div>

            {/* Right column */}
            <div className="space-y-5">
              <Card className="card-pad">
                <h2 className="font-display text-base font-semibold text-white">Live train status</h2>
                <p className="mt-1 text-xs text-slate-500">Reported by the provider for the latest evaluation.</p>
                <div className="mt-4 space-y-3">
                  <TrainStatusRow role="Incoming" train={j.firstTrainNumber} name={j.firstTrainName} status={prev?.firstStatus ?? null} delay={prev?.firstDelayMinutes ?? null} platform={prev?.firstPlatform ?? null} source={a.sources.first} />
                  <TrainStatusRow role="Connecting" train={j.secondTrainNumber} name={j.secondTrainName} status={prev?.secondStatus ?? null} delay={prev?.secondDelayMinutes ?? null} platform={prev?.secondPlatform ?? null} source={a.sources.second} />
                </div>
                <p className="mt-4 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-[11px] leading-relaxed text-slate-500">
                  Platform and delay values are the provider's latest report. “Timetable only” means no live report was available for that train, so its times come from the timetable with wider uncertainty.
                </p>
              </Card>

              <Card className="card-pad">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="font-display text-base font-semibold text-white">Alerts for this journey</h2>
                  <Link to="/alerts" className="text-xs text-slate-400 hover:text-electric-300">All alerts</Link>
                </div>
                {d.alerts.length === 0 ? (
                  <p className="text-sm leading-relaxed text-slate-500">No alerts yet. FOG MODE only alerts you when something meaningful changes.</p>
                ) : (
                  <ul className="space-y-2.5">
                    {d.alerts.slice(0, 4).map((al) => <AlertRow key={al.id} alert={al} compact />)}
                  </ul>
                )}
              </Card>

              <Card className="card-pad">
                <h2 className="font-display text-base font-semibold text-white">Alternatives</h2>
                {j.alternatives && j.alternatives.options.length > 0 ? (
                  <>
                    <p className="mt-1 text-sm text-slate-400">{j.alternatives.options.length} later service{j.alternatives.options.length === 1 ? '' : 's'} found by the provider.</p>
                    <Link to={`/journeys/${j.id}/alternatives`} className="btn-primary mt-4 w-full">Compare alternatives<Icon name="arrow" className="h-4 w-4" /></Link>
                  </>
                ) : j.alternatives ? (
                  <>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">{j.alternatives.message}</p>
                    <Link to={`/journeys/${j.id}/alternatives`} className="btn-ghost mt-4 w-full">Details</Link>
                  </>
                ) : (
                  <p className="mt-1 text-sm leading-relaxed text-slate-500">FOG MODE searches for later services automatically when your connection becomes at risk.</p>
                )}
              </Card>

              {finished && (
                <InfoNotice tone="info" title="This journey is no longer active">
                  Monitoring pauses when the connecting train has departed (or you archive the journey). Past predictions stay available in <Link to="/history" className="link">history</Link>.
                </InfoNotice>
              )}
            </div>
          </div>
        </FadeIn>
      )}
    </div>
  );
}

function Metric({ label, value, hint, tone = 'default' }: { label: string; value: string; hint?: string; tone?: 'default' | 'good' | 'warn' | 'bad' }) {
  const cls = tone === 'good' ? 'text-emerald-300' : tone === 'warn' ? 'text-amber-300' : tone === 'bad' ? 'text-rose-300' : 'text-white';
  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">{label}</p>
      <p className={`mt-1 font-mono text-lg font-semibold tabular ${cls}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{hint}</p>}
    </div>
  );
}

function TrainStatusRow({ role, train, name, status, delay, platform, source }: { role: string; train: string; name: string; status: string | null; delay: number | null; platform: string | null; source: { source: string; sourceTimestamp: string | null; retrievedAt: string; verification: string; ageMinutes: number | null } }) {
  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">{role}</p>
          <p className="mt-0.5 truncate text-sm font-semibold text-white"><span className="font-mono text-electric-300">{train}</span> {name}</p>
        </div>
        <span className={`chip shrink-0 ${VERIFICATION_CHIP[source.verification] ?? VERIFICATION_CHIP.unverified}`}>{verificationLabel(source.verification)}</span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <div><p className="text-slate-500">Status</p><p className="mt-0.5 font-medium text-slate-100">{status ? titleCase(status) : 'Not reported'}</p></div>
        <div><p className="text-slate-500">Reported delay</p><p className={`mt-0.5 font-mono font-medium tabular ${delay && delay > 0 ? 'text-amber-300' : 'text-slate-100'}`}>{delay != null ? `${Math.round(delay)} min` : 'Not reported'}</p></div>
        <div><p className="text-slate-500">Platform</p><p className="mt-0.5 font-mono font-medium text-slate-100">{platform ?? 'Not published'}</p></div>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-white/[0.06] pt-2.5 text-[11px] text-slate-500">
        <span>Source: <span className="text-slate-300">{source.source}</span></span>
        <span>Provider time: <span className="text-slate-300">{source.sourceTimestamp ? fmtDateTime(source.sourceTimestamp) : 'not given'}</span></span>
        <span>Fetched: <span className="text-slate-300">{fmtAge(source.retrievedAt)}</span></span>
        <span>Data age: <span className={source.ageMinutes != null && source.ageMinutes > 15 ? 'text-amber-300' : 'text-slate-300'}>{source.ageMinutes != null ? `${Math.round(source.ageMinutes)} min` : 'unknown'}</span></span>
      </div>
    </div>
  );
}

export function AlertRow({ alert, compact = false }: { alert: AlertItem; compact?: boolean }) {
  return (
    <div className={`rounded-xl border border-white/[0.07] bg-white/[0.025] ${compact ? 'p-3' : 'p-4 sm:p-5'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`chip ${SEVERITY_CHIP[alert.severity] ?? SEVERITY_CHIP.INFO}`}>{alert.severity}</span>
        <span className="text-[11px] text-slate-500">{fmtDateTime(alert.createdAt)}</span>
        {!alert.readAt && <span className="h-1.5 w-1.5 rounded-full bg-electric-400" title="Unread" />}
      </div>
      <p className="mt-2 text-sm font-semibold text-white">{alert.title}</p>
      {!compact && (
        <>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-300">{alert.what}</p>
          <p className="mt-1 text-sm leading-relaxed text-slate-400">{alert.why}</p>
          <p className="mt-2 text-sm leading-relaxed text-slate-200"><span className="font-semibold text-electric-300">Do this:</span> {alert.action}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300/80">Verified</p><ul className="mt-1 space-y-1 text-xs leading-relaxed text-slate-400">{alert.verified.map((v, i) => <li key={i}>• {v}</li>)}</ul></div>
            <div><p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-amber-300/80">Estimated</p><ul className="mt-1 space-y-1 text-xs leading-relaxed text-slate-400">{alert.estimated.map((v, i) => <li key={i}>• {v}</li>)}</ul></div>
          </div>
        </>
      )}
      <div className="mt-2 text-[11px] text-slate-500">Delivery: {alert.delivery.channel === 'SNS' ? `SNS · ${alert.delivery.status.toLowerCase()}` : alert.delivery.status === 'SKIPPED_NOT_CONFIGURED' ? 'not configured for this deployment' : alert.delivery.status.toLowerCase()}</div>
    </div>
  );
}
