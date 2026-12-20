import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { normalCdf } from '@fogmode/core';
import { api, errorMessage } from '../lib/api';
import type { JourneyDetail, WhatIfResponse } from '../lib/types';
import { useDebounced } from '../components/StationPicker';
import { ProbabilityBar } from '../components/RiskGauge';
import { Card, ErrorNotice, FadeIn, Icon, InfoNotice, PageHeader, RiskBadge, Skeleton, Spinner, Toggle } from '../components/ui';
import { RISK_META } from '../lib/risk';
import { fmtTime, pct, signedMinutes } from '../lib/format';

export function RiskAnalysisPage() {
  const { id } = useParams<{ id: string }>();
  const detailQuery = useQuery({ queryKey: ['journey', id], queryFn: () => api<JourneyDetail>(`/journeys/${id}`), enabled: !!id });
  const [firstDelay, setFirstDelay] = useState(0);
  const [secondDelay, setSecondDelay] = useState(0);
  const [transferExtra, setTransferExtra] = useState(0);
  const [platformChange, setPlatformChange] = useState(false);
  const scenario = useMemo(() => ({ firstExtraDelayMinutes: firstDelay, secondExtraDelayMinutes: secondDelay, extraTransferMinutes: transferExtra, forcePlatformChange: platformChange }), [firstDelay, secondDelay, transferExtra, platformChange]);
  const debounced = useDebounced(scenario, 350);
  const dirty = firstDelay !== 0 || secondDelay !== 0 || transferExtra !== 0 || platformChange;

  const whatIf = useQuery({
    queryKey: ['whatif', id, debounced],
    queryFn: () => api<WhatIfResponse>(`/journeys/${id}/whatif`, { method: 'POST', body: debounced }),
    enabled: !!id && !!detailQuery.data,
    placeholderData: (prev) => prev,
    retry: false,
  });

  // Keep the latest response while the user drags a slider.
  const [shown, setShown] = useState<WhatIfResponse | null>(null);
  useEffect(() => { if (whatIf.data) setShown(whatIf.data); }, [whatIf.data]);

  const j = detailQuery.data?.journey;
  const a = j?.latest ?? null;

  if (detailQuery.isLoading) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-72 w-full" /></div>;
  if (detailQuery.isError || !j) return <ErrorNotice title="Journey not available" message={errorMessage(detailQuery.error)} />;

  const curve = Array.from({ length: 13 }, (_, i) => {
    const d = i * 10;
    const sigma = Math.max(1, a?.totalSigmaMinutes ?? 15);
    const buf = a?.bufferMinutes ?? 0;
    return { delay: d, probability: Math.round(normalCdf((buf - d) / sigma) * 1000) / 10 };
  });
  const base = shown?.baseline ?? a;
  const hyp = shown?.hypothetical ?? null;
  const deltaPts = base?.successProbability != null && hyp?.successProbability != null ? Math.round((hyp.successProbability - base.successProbability) * 100) : null;
  const deltaBuffer = base?.bufferMinutes != null && hyp?.bufferMinutes != null ? Math.round(hyp.bufferMinutes - base.bufferMinutes) : null;

  return (
    <div>
      <Link to={`/journeys/${j.id}`} className="mb-5 inline-flex items-center gap-1.5 text-xs text-slate-400 transition hover:text-electric-300"><Icon name="arrow" className="h-3.5 w-3.5 rotate-180" />Back to live monitor</Link>
      <PageHeader kicker="What-if connection analysis" title="Explore “what if…?”" subtitle="Change the picture and see how your chance of catching the connection moves. This never changes your monitored journey." />

      <InfoNotice tone="info">
        <span className="font-semibold">Hypothetical only.</span> Results use the same prediction engine and the latest railway data for this journey. The actual journey and its alerts are not modified.
      </InfoNotice>

      <div className="mt-5 grid gap-5 lg:grid-cols-[0.95fr_1.25fr]">
        {/* Controls */}
        <Card className="card-pad">
          <h2 className="font-display text-base font-semibold text-white">Your scenario</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">Start from the real data, then change one thing at a time.</p>
          <div className="mt-5 space-y-6">
            <Slider id="firstDelay" label="Incoming train arrives later by" value={firstDelay} max={180} step={5} onChange={setFirstDelay} suffix="min" hint="Adds delay on top of the train's current expected arrival." />
            <Slider id="secondDelay" label="Connecting train leaves later by" value={secondDelay} max={180} step={5} onChange={setSecondDelay} suffix="min" hint="A delayed connecting train can help you — or confuse the plan." />
            <Slider id="transfer" label="Changing trains takes longer by" value={transferExtra} max={60} step={1} onChange={setTransferExtra} suffix="min" hint="Extra walking, lifts, luggage or a crowded foot-over-bridge." />
            <div className="flex items-start justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5">
              <div>
                <p className="text-sm font-medium text-slate-100">Assume a different platform</p>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-500">Treats the two trains as leaving from different platforms, even if the latest report shows the same one.</p>
              </div>
              <Toggle checked={platformChange} onChange={setPlatformChange} label="Assume a different platform" />
            </div>
          </div>
          <button className="btn-ghost mt-5 w-full" disabled={!dirty} onClick={() => { setFirstDelay(0); setSecondDelay(0); setTransferExtra(0); setPlatformChange(false); }}>
            <Icon name="refresh" className="h-4 w-4" />Reset to current conditions
          </button>
        </Card>

        {/* Results */}
        <div className="space-y-5">
          {whatIf.isError && <ErrorNotice title="Could not calculate this scenario" message={errorMessage(whatIf.error)} onRetry={() => whatIf.refetch()} />}
          {!a && !shown && <InfoNotice tone="amber" title="No live estimate yet">Open the live monitor and refresh once so FOG MODE has current railway data to simulate from.</InfoNotice>}

          {base && (
            <FadeIn key={`${firstDelay}-${secondDelay}-${transferExtra}-${platformChange}`}>
              <Card className="card-pad">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="font-display text-base font-semibold text-white">Result</h2>
                  {whatIf.isFetching && <span className="flex items-center gap-1.5 text-xs text-slate-500"><Spinner className="h-3.5 w-3.5" />Recalculating…</span>}
                </div>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
                    <div className="flex items-center justify-between"><p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Current conditions</p><RiskBadge risk={base.risk} size="sm" /></div>
                    <p className="mt-2 font-display text-4xl font-bold tabular" style={{ color: RISK_META[base.risk].color }}>{pct(base.successProbability)}</p>
                    <div className="mt-3"><ProbabilityBar value={base.successProbability} risk={base.risk} /></div>
                    <dl className="mt-3 space-y-1 text-xs text-slate-400">
                      <div className="flex justify-between"><dt>Buffer</dt><dd className="font-mono text-slate-200">{signedMinutes(base.bufferMinutes)}</dd></div>
                      <div className="flex justify-between"><dt>Interchange needed</dt><dd className="font-mono text-slate-200">{base.requiredInterchangeMinutes ?? '—'} min</dd></div>
                      <div className="flex justify-between"><dt>Expected arrival</dt><dd className="font-mono text-slate-200">{fmtTime(base.expectedArrival)}</dd></div>
                      <div className="flex justify-between"><dt>Expected departure</dt><dd className="font-mono text-slate-200">{fmtTime(base.expectedDeparture)}</dd></div>
                    </dl>
                  </div>
                  <div className="rounded-xl border p-4" style={{ borderColor: `${RISK_META[hyp?.risk ?? base.risk].color}44`, background: `${RISK_META[hyp?.risk ?? base.risk].color}0d` }}>
                    <div className="flex items-center justify-between"><p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Hypothetical scenario</p>{hyp && <RiskBadge risk={hyp.risk} size="sm" />}</div>
                    <p className="mt-2 font-display text-4xl font-bold tabular" style={{ color: RISK_META[hyp?.risk ?? 'UNKNOWN'].color }}>{hyp ? pct(hyp.successProbability) : '—'}</p>
                    <div className="mt-3">{hyp && <ProbabilityBar value={hyp.successProbability} risk={hyp.risk} />}</div>
                    {hyp ? (
                      <dl className="mt-3 space-y-1 text-xs text-slate-400">
                        <div className="flex justify-between"><dt>Buffer</dt><dd className="font-mono text-slate-200">{signedMinutes(hyp.bufferMinutes)}</dd></div>
                        <div className="flex justify-between"><dt>Interchange needed</dt><dd className="font-mono text-slate-200">{hyp.requiredInterchangeMinutes ?? '—'} min</dd></div>
                        <div className="flex justify-between"><dt>Expected arrival</dt><dd className="font-mono text-slate-200">{fmtTime(hyp.expectedArrival)}</dd></div>
                        <div className="flex justify-between"><dt>Expected departure</dt><dd className="font-mono text-slate-200">{fmtTime(hyp.expectedDeparture)}</dd></div>
                      </dl>
                    ) : <p className="mt-3 text-xs text-slate-500">{whatIf.isFetching ? 'Calculating…' : 'Adjust a control to compare.'}</p>}
                  </div>
                </div>
                {hyp && deltaPts != null && (
                  <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-white/[0.07] bg-midnight-900/50 px-4 py-3 text-sm">
                    <span className="text-slate-400">Change in chance: <span className={`font-mono font-semibold ${deltaPts < 0 ? 'text-rose-300' : deltaPts > 0 ? 'text-emerald-300' : 'text-slate-200'}`}>{deltaPts > 0 ? '+' : ''}{deltaPts} points</span></span>
                    <span className="text-slate-400">Change in buffer: <span className={`font-mono font-semibold ${(deltaBuffer ?? 0) < 0 ? 'text-rose-300' : (deltaBuffer ?? 0) > 0 ? 'text-emerald-300' : 'text-slate-200'}`}>{signedMinutes(deltaBuffer)}</span></span>
                    {hyp.risk !== base.risk && <span className="flex items-center gap-1.5 text-slate-300"><RiskBadge risk={base.risk} size="sm" /><Icon name="arrow" className="h-3.5 w-3.5 text-slate-500" /><RiskBadge risk={hyp.risk} size="sm" /></span>}
                  </div>
                )}
                {hyp && hyp.risk === 'UNKNOWN' && <p className="mt-3 text-xs leading-relaxed text-amber-200">With this scenario FOG MODE cannot give a reliable probability ({hyp.reasonCode.replace(/_/g, ' ').toLowerCase()}). That is an honest “unknown”, not a zero.</p>}
                <p className="mt-3 text-[11px] leading-relaxed text-slate-500">{shown?.notice}</p>
              </Card>
            </FadeIn>
          )}

          {a && (
            <Card className="card-pad">
              <h2 className="font-display text-base font-semibold text-white">Chance vs extra delay of the incoming train</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">Illustrative curve from the current model (uncertainty held constant). The comparison above is the exact engine result for the full scenario.</p>
              <div className="mt-4 h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={curve} margin={{ top: 8, right: 12, left: -14, bottom: 4 }}>
                    <XAxis dataKey="delay" tick={{ fill: '#64748b', fontSize: 11 }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.08)' }} tickFormatter={(v: number) => `+${v}m`} />
                    <YAxis domain={[0, 100]} tick={{ fill: '#64748b', fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={(v: number) => `${v}%`} />
                    <Tooltip contentStyle={{ background: '#0b1324', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, fontSize: 12 }} labelFormatter={(v) => `Incoming train +${v} min`} formatter={(v) => [`${v}%`, 'Chance']} />
                    <ReferenceLine x={Math.min(120, Math.round(firstDelay / 10) * 10)} stroke="#f59e0b" strokeDasharray="4 4" label={{ value: 'you', fill: '#fbbf24', fontSize: 11, position: 'top' }} />
                    <Line type="monotone" dataKey="probability" stroke="#22d3ee" strokeWidth={2.5} dot={false} activeDot={{ r: 4, fill: '#22d3ee' }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          )}

          {hyp && hyp.factors.length > 0 && (
            <Card className="card-pad">
              <h2 className="font-display text-base font-semibold text-white">Why the probability moves</h2>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-400">
                {hyp.factors.slice(0, 8).map((f, i) => (
                  <li key={`${f.code}-${i}`} className="flex gap-2.5"><span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${f.impact === 'negative' ? 'bg-rose-400' : f.impact === 'positive' ? 'bg-emerald-400' : 'bg-slate-500'}`} /><span><span className="font-medium text-slate-200">{f.label}.</span> {f.detail}</span></li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function Slider({ id, label, value, max, step, onChange, suffix, hint }: { id: string; label: string; value: number; max: number; step: number; onChange: (v: number) => void; suffix: string; hint: string }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium text-slate-200">{label}</label>
        <span className="rounded-lg border border-white/10 bg-midnight-900/70 px-2.5 py-1 font-mono text-sm font-semibold text-electric-300 tabular">+{value} {suffix}</span>
      </div>
      <input id={id} type="range" min={0} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/10 accent-cyan-400" />
      <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">{hint}</p>
    </div>
  );
}
