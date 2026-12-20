import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { Journey, JourneyDetail } from '../lib/types';
import { useHealth } from '../components/AppLayout';
import { ConfidencePanel, FogBanner } from '../components/FogBanner';
import { RiskGauge } from '../components/RiskGauge';
import { JourneyCard } from '../components/JourneyCard';
import { JourneyTimeline } from '../components/Timeline';
import { Card, EmptyState, ErrorNotice, FadeIn, Icon, InfoNotice, PageHeader, RiskBadge, Skeleton } from '../components/ui';
import { fmtAge, fmtDate, signedMinutes } from '../lib/format';

export function Dashboard() {
  const health = useHealth();
  const journeysQuery = useQuery({
    queryKey: ['journeys'],
    queryFn: () => api<{ journeys: Journey[] }>('/journeys'),
    refetchInterval: 45_000,
  });
  const journeys = journeysQuery.data?.journeys ?? [];
  const primary = journeys.find((j) => j.status === 'ACTIVE') ?? journeys[0] ?? null;
  const detailQuery = useQuery({
    queryKey: ['journey', primary?.id],
    queryFn: () => api<JourneyDetail>(`/journeys/${primary!.id}`),
    enabled: !!primary && primary.status === 'ACTIVE',
    refetchInterval: 15_000,
  });
  const detail = detailQuery.data ?? null;
  const others = journeys.filter((j) => j.id !== primary?.id && j.status !== 'ARCHIVED').slice(0, 4);
  const providerReady = health.data?.provider.configured;

  return (
    <div>
      <PageHeader
        kicker="Passenger dashboard"
        title="Connection overview"
        subtitle="Your monitored journeys, the latest connection risk and what to do next."
        actions={<Link to="/journeys/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />New journey</Link>}
      />

      {journeysQuery.isError && <ErrorNotice title="Could not load your journeys" message={errorMessage(journeysQuery.error)} onRetry={() => journeysQuery.refetch()} />}

      {health.data && !providerReady && (
        <div className="mb-6">
          <InfoNotice tone="amber" title="Live railway data is not connected on this server">
            Your operator must add railway provider credentials (RailRadar API key) to the backend. Until then, journey creation and live monitoring will show a clear notice instead of data. Nothing is faked.
          </InfoNotice>
        </div>
      )}

      {journeysQuery.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-80 lg:col-span-2" /><Skeleton className="h-80" />
        </div>
      ) : !primary ? (
        <FadeIn>
          <EmptyState icon="train" title="No journeys yet" actionTo="/journeys/new" actionLabel="Add your first journey">
            Add the two trains you plan to take. FOG MODE checks the real timetable, then watches the connection and alerts you when it becomes risky.
          </EmptyState>
        </FadeIn>
      ) : (
        <div className="space-y-6">
          {primary.status === 'ACTIVE' && detail ? (
            <FadeIn>
              <div className="grid gap-5 xl:grid-cols-[1.55fr_1fr]">
                {/* Primary live card */}
                <Card className="relative overflow-hidden">
                  <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-electric-400/[0.07] blur-3xl" />
                  <div className="relative card-pad">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="kicker mb-1.5">Now monitoring</p>
                        <h2 className="font-display text-xl font-bold tracking-tight text-white sm:text-2xl">{detail.journey.name}</h2>
                        <p className="mt-1 text-sm text-slate-400">
                          {detail.journey.firstTrainNumber} {detail.journey.firstTrainName} → {detail.journey.secondTrainNumber} {detail.journey.secondTrainName}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">{detail.journey.originName} → {detail.journey.interchangeName} → {detail.journey.destinationName} · {fmtDate(detail.journey.travelDate)}</p>
                      </div>
                      <RiskBadge risk={detail.journey.latest?.risk ?? 'UNKNOWN'} size="lg" />
                    </div>

                    <div className="mt-5 space-y-4"><FogBanner assessment={detail.journey.latest} /></div>

                    {detail.journey.latest ? (
                      <>
                        <div className="mt-5 flex flex-col items-center gap-6 sm:flex-row sm:items-center">
                          <RiskGauge probability={detail.journey.latest.successProbability} risk={detail.journey.latest.risk} size={180} />
                          <div className="min-w-0 flex-1">
                            <p className="text-base font-medium leading-relaxed text-slate-100">{detail.journey.latest.summary}</p>
                            <div className="mt-4 rounded-xl border border-white/10 bg-midnight-900/60 p-3.5">
                              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-electric-300/80">Recommended action</p>
                              <p className="mt-1.5 text-sm leading-relaxed text-slate-200">{detail.journey.latest.action.text}</p>
                            </div>
                            <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                              <MiniStat label="Transfer buffer" value={signedMinutes(detail.journey.latest.bufferMinutes)} tone={(detail.journey.latest.bufferMinutes ?? 0) < 0 ? 'bad' : 'good'} />
                              <MiniStat label="Data confidence" value={`${Math.round(detail.journey.latest.dataConfidence)}/100`} />
                              <MiniStat label="Fog mode" value={detail.journey.latest.fogMode ? detail.journey.latest.fog.level.toLowerCase() : 'clear'} tone={detail.journey.latest.fogMode ? 'warn' : 'good'} />
                            </div>
                          </div>
                        </div>
                        <div className="mt-6 flex flex-wrap gap-2">
                          <Link to={`/journeys/${detail.journey.id}`} className="btn-primary">Open live monitor<Icon name="arrow" className="h-4 w-4" /></Link>
                          <Link to={`/journeys/${detail.journey.id}/analysis`} className="btn-ghost">What-if analysis</Link>
                          <Link to={`/journeys/${detail.journey.id}/alternatives`} className="btn-ghost">Alternatives{(detail.journey.alternatives?.options.length ?? 0) > 0 ? ` (${detail.journey.alternatives!.options.length})` : ''}</Link>
                        </div>
                        <p className="mt-4 text-[11px] text-slate-500">
                          Last checked {fmtAge(detail.journey.lastEvaluatedAt)} · newest railway update {detail.journey.latest.fog.oldestDataAgeMinutes != null ? `${Math.round(detail.journey.latest.fog.oldestDataAgeMinutes)} min old` : 'age unknown'} · model {detail.journey.latest.policyVersion}
                        </p>
                      </>
                    ) : (
                      <div className="mt-5 space-y-2">
                        <Skeleton className="h-36 w-full" />
                        <p className="text-xs text-slate-500">{detailQuery.isError ? errorMessage(detailQuery.error) : 'Waiting for the first live railway update…'}</p>
                      </div>
                    )}
                  </div>
                </Card>

                {/* Side: timeline + confidence */}
                <div className="space-y-5">
                  <Card className="card-pad">
                    <h3 className="mb-4 font-display text-sm font-semibold uppercase tracking-[0.14em] text-slate-300">Journey timeline</h3>
                    <JourneyTimeline detail={detail} />
                  </Card>
                  {detail.journey.latest && (
                    <Card className="card-pad">
                      <h3 className="mb-4 font-display text-sm font-semibold uppercase tracking-[0.14em] text-slate-300">How sure is FOG MODE?</h3>
                      <ConfidencePanel assessment={detail.journey.latest} />
                    </Card>
                  )}
                </div>
              </div>
            </FadeIn>
          ) : primary.status !== 'ACTIVE' && (
            <InfoNotice tone="info" title="No active journey right now">Your most recent journey is {primary.status.toLowerCase()}. <Link to="/journeys/new" className="link">Plan a new journey</Link> or review it in <Link to="/history" className="link">history</Link>.</InfoNotice>
          )}

          {others.length > 0 && (
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-lg font-semibold text-white">Other journeys</h2>
                <Link to="/history" className="text-xs text-slate-400 transition hover:text-electric-300">View all</Link>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                {others.map((j) => <JourneyCard key={j.id} journey={j} compact />)}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function MiniStat({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'good' | 'warn' | 'bad' }) {
  const toneCls = tone === 'good' ? 'text-emerald-300' : tone === 'warn' ? 'text-amber-300' : tone === 'bad' ? 'text-rose-300' : 'text-white';
  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">{label}</p>
      <p className={`mt-0.5 font-mono text-base font-semibold tabular ${toneCls}`}>{value}</p>
    </div>
  );
}

