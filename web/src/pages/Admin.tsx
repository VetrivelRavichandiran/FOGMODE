import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../lib/api';
import type { AdminOverview } from '../lib/types';
import { Card, ErrorNotice, Icon, InfoNotice, PageHeader, RiskBadge, Skeleton, StatCard } from '../components/ui';
import { RISK_META } from '../lib/risk';
import { fmtAge, fmtDateTime, pct, titleCase } from '../lib/format';

export function AdminPage() {
  const q = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => api<AdminOverview>('/admin/overview'),
    refetchInterval: 30_000,
    retry: false,
  });

  if (q.isLoading) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><div className="grid gap-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div><Skeleton className="h-64 w-full" /></div>;

  if (q.isError) {
    const forbidden = q.error instanceof ApiError && (q.error.status === 403 || q.error.status === 401);
    return (
      <div>
        <PageHeader kicker="Operations" title="Operations dashboard" subtitle="Provider health, active journeys and failures." />
        <InfoNotice tone={forbidden ? 'info' : 'amber'} title={forbidden ? 'Admin access is required' : 'Operations data is not available'}>
          {forbidden ? 'This page is for members of the Cognito "admin" group. Ask your operator to add your account to the group if you need access.' : errorMessage(q.error)}
        </InfoNotice>
        <Link to="/app" className="btn-ghost mt-5">Back to dashboard</Link>
      </div>
    );
  }

  const d = q.data!;
  const h = d.provider.health;
  const statusTone = h?.status === 'OK' ? 'text-emerald-300' : h?.status === 'DOWN' ? 'text-rose-300' : h?.status === 'NOT_CONFIGURED' ? 'text-slate-300' : 'text-amber-300';
  const riskRows = Object.entries(d.journeys.byRisk);

  return (
    <div>
      <PageHeader
        kicker="Operations dashboard"
        title="FOG MODE operations"
        subtitle={`Provider health, monitored journeys and recent failures. Updated ${fmtAge(d.generatedAt)}.`}
        actions={<button className="btn-ghost" onClick={() => q.refetch()}><Icon name="refresh" className="h-4 w-4" />Refresh</button>}
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Active journeys" value={d.journeys.active} hint="Scheduled for automatic evaluation" icon="train" tone="cyan" />
        <StatCard label="Stale evaluations" value={d.journeys.staleEvaluations} hint="Active journeys not evaluated in 10 minutes" icon="clock" tone={d.journeys.staleEvaluations > 0 ? 'amber' : 'emerald'} />
        <StatCard label="Active journeys with errors" value={d.journeys.errors.length} hint="Latest evaluation could not load railway data" icon="alert" tone={d.journeys.errors.length > 0 ? 'rose' : 'emerald'} />
        <StatCard label="Provider status" value={<span className={statusTone}>{h?.status ? titleCase(h.status) : 'Unknown'}</span>} hint={d.provider.configured ? `${d.provider.provider} · latency ${h?.lastLatencyMs ?? '—'} ms` : 'No provider credentials configured'} icon="shield" />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_1.3fr]">
        <Card className="card-pad">
          <h2 className="font-display text-base font-semibold text-white">Railway data provider</h2>
          <dl className="mt-4 space-y-2.5 text-sm">
            <Row label="Provider" value={d.provider.provider} />
            <Row label="Credentials configured" value={d.provider.configured ? 'Yes' : 'No'} tone={d.provider.configured ? 'good' : 'warn'} />
            <Row label="Health" value={h ? titleCase(h.status) : 'No calls yet'} />
            <Row label="Last success" value={h?.lastSuccessAt ? fmtDateTime(h.lastSuccessAt) : '—'} />
            <Row label="Last failure" value={h?.lastFailureAt ? fmtDateTime(h.lastFailureAt) : '—'} />
            <Row label="Consecutive failures" value={String(h?.consecutiveFailures ?? 0)} tone={(h?.consecutiveFailures ?? 0) >= 3 ? 'bad' : 'default'} />
            <Row label="Last error" value={h?.lastErrorKind ? `${h.lastErrorKind}: ${h.lastErrorMessage ?? ''}` : '—'} />
            <Row label="Last latency" value={h?.lastLatencyMs != null ? `${h.lastLatencyMs} ms` : '—'} />
          </dl>
          {h?.status === 'DOWN' && <div className="mt-4"><InfoNotice tone="amber" title="Provider outage">Three or more consecutive provider calls failed. Journeys are re-evaluated with cached data in fog mode. Check the secret value and the provider status page.</InfoNotice></div>}
        </Card>

        <Card className="card-pad">
          <h2 className="font-display text-base font-semibold text-white">Connection risk policy</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">Model version {d.policy.version}. Thresholds on the connection success probability.</p>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(['SAFE', 'WATCH', 'AT_RISK', 'CRITICAL'] as const).map((r) => (
              <div key={r} className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
                <span className="chip border-white/10 bg-white/[0.04]" style={{ color: RISK_META[r].color }}>{RISK_META[r].short}</span>
                <p className="mt-2 font-mono text-sm font-semibold text-white tabular">≥ {pct(d.policy.thresholds[r === 'SAFE' ? 'safe' : r === 'WATCH' ? 'watch' : r === 'AT_RISK' ? 'atRisk' : 'critical'])}</p>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            {riskRows.length === 0 ? <span className="text-slate-500">No active journeys to summarise.</span> : riskRows.map(([r, n]) => <span key={r} className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-slate-300">{titleCase(r)}: <span className="font-mono font-semibold text-white">{n}</span></span>)}
          </div>
          <div className="mt-4 space-y-1.5 text-[11px] leading-relaxed text-slate-500">
            <p>MISSED is set only for confirmed outcomes (cancellation, departed train, arrived too late). UNKNOWN means data is missing or too old to judge.</p>
            <p>EventBridge runs ingestion every 3 minutes. The evaluation Lambda is triggered by TrainUpdateIngested and JourneyCreated events. Failures go to the SQS dead-letter queues.</p>
          </div>
        </Card>
      </div>

      <Card className="mt-5 overflow-hidden">
        <div className="card-pad pb-3"><h2 className="font-display text-base font-semibold text-white">Monitored journeys</h2></div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="border-y border-white/[0.06] bg-white/[0.02] text-[10px] uppercase tracking-[0.14em] text-slate-500">
              <tr><th className="px-5 py-2.5 font-semibold">Journey</th><th className="px-3 py-2.5 font-semibold">Route</th><th className="px-3 py-2.5 font-semibold">Risk</th><th className="px-3 py-2.5 font-semibold">Chance</th><th className="px-3 py-2.5 font-semibold">Data conf.</th><th className="px-3 py-2.5 font-semibold">Last evaluated</th><th className="px-3 py-2.5 font-semibold">Next check</th></tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {d.journeys.rows.length === 0 && <tr><td colSpan={7} className="px-5 py-6 text-center text-slate-500">No active journeys.</td></tr>}
              {d.journeys.rows.map((r) => (
                <tr key={r.id} className="hover:bg-white/[0.02]">
                  <td className="px-5 py-3"><Link to={`/journeys/${r.id}`} className="link font-medium">{r.name}</Link><div className="mt-0.5 font-mono text-[10px] text-slate-500">{r.firstTrainNumber} → {r.secondTrainNumber}</div></td>
                  <td className="px-3 py-3 text-slate-300">{r.interchangeCode} · {r.travelDate}</td>
                  <td className="px-3 py-3"><RiskBadge risk={r.risk} size="sm" /></td>
                  <td className="px-3 py-3 font-mono tabular text-slate-200">{pct(r.successProbability)}</td>
                  <td className="px-3 py-3 font-mono tabular text-slate-300">{r.dataConfidence != null ? Math.round(r.dataConfidence) : '—'}</td>
                  <td className="px-3 py-3 text-slate-400">{r.lastEvaluatedAt ? fmtAge(r.lastEvaluatedAt) : 'never'}{r.lastError && <span className="ml-2 text-rose-300" title={r.lastError.message}>error</span>}</td>
                  <td className="px-3 py-3 text-slate-400">{r.nextCheckAt ? fmtAge(r.nextCheckAt).replace(' ago', '') : 'paused'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card className="card-pad">
          <h2 className="font-display text-base font-semibold text-white">Recent alerts</h2>
          {d.recentAlerts.length === 0 ? <p className="mt-3 text-sm text-slate-500">No alerts recorded yet.</p> : (
            <ul className="mt-3 space-y-2.5">
              {d.recentAlerts.map((a, i) => (
                <li key={i} className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs">
                  <div className="min-w-0"><p className="truncate font-medium text-slate-100">{a.title}</p><p className="mt-0.5 text-slate-500">{titleCase(a.severity)} · {a.type} · delivery {String(a.delivery).toLowerCase()} · {fmtAge(a.createdAt)}</p></div>
                  <Link to={`/journeys/${a.journeyId}`} className="link shrink-0">Open</Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="card-pad">
          <h2 className="font-display text-base font-semibold text-white">Recent evaluation failures</h2>
          {d.recentErrors.length === 0 && d.journeys.errors.length === 0 ? <p className="mt-3 text-sm text-slate-500">No evaluation failures recorded.</p> : (
            <ul className="mt-3 space-y-2.5">
              {[...d.journeys.errors.map((e) => ({ journeyId: e.journeyId, message: e.message, createdAt: e.at })), ...d.recentErrors].slice(0, 10).map((e, i) => (
                <li key={i} className="rounded-xl border border-rose-400/15 bg-rose-500/[0.04] p-3 text-xs">
                  <p className="text-rose-100">{e.message}</p>
                  <p className="mt-1 text-slate-500">Journey <Link to={`/journeys/${e.journeyId}`} className="link">{e.journeyId.slice(0, 8)}</Link> · {fmtAge(e.createdAt)}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function Row({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'good' | 'warn' | 'bad' }) {
  const cls = tone === 'good' ? 'text-emerald-300' : tone === 'warn' ? 'text-amber-300' : tone === 'bad' ? 'text-rose-300' : 'text-slate-200';
  return (
    <div className="flex items-start justify-between gap-4 border-b border-white/[0.05] pb-2 last:border-0">
      <dt className="shrink-0 text-slate-500">{label}</dt>
      <dd className={`min-w-0 break-words text-right font-medium ${cls}`}>{value}</dd>
    </div>
  );
}
