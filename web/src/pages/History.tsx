import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { Journey } from '../lib/types';
import { JourneyCard } from '../components/JourneyCard';
import { Card, EmptyState, ErrorNotice, Icon, PageHeader, Skeleton, Spinner } from '../components/ui';
import { fmtDateTime, pct } from '../lib/format';
import { RiskBadge } from '../components/ui';

export function HistoryPage() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED'>('all');
  const journeysQuery = useQuery({ queryKey: ['journeys'], queryFn: () => api<{ journeys: Journey[] }>('/journeys') });
  const archive = useMutation({
    mutationFn: (id: string) => api<{ ok: boolean }>(`/journeys/${id}`, { method: 'DELETE' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['journeys'] }); qc.invalidateQueries({ queryKey: ['journey'] }); },
  });
  const all = journeysQuery.data?.journeys ?? [];
  const list = filter === 'all' ? all : all.filter((j) => j.status === filter);
  const counts = { ACTIVE: all.filter((j) => j.status === 'ACTIVE').length, COMPLETED: all.filter((j) => j.status === 'COMPLETED').length, ARCHIVED: all.filter((j) => j.status === 'ARCHIVED').length };

  return (
    <div>
      <PageHeader kicker="Journey history" title="All your journeys" subtitle="Every journey you have monitored, with its last recorded connection risk." actions={<Link to="/journeys/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />New journey</Link>} />

      <div className="mb-5 flex flex-wrap gap-2">
        {(['all', 'ACTIVE', 'COMPLETED', 'ARCHIVED'] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={`rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition ${filter === f ? 'border-electric-400/40 bg-electric-400/10 text-white' : 'border-white/10 bg-white/[0.03] text-slate-400 hover:text-slate-200'}`}>
            {f === 'all' ? `All (${all.length})` : `${f.charAt(0)}${f.slice(1).toLowerCase()} (${counts[f]})`}
          </button>
        ))}
      </div>

      {journeysQuery.isLoading && <div className="grid gap-4 md:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36 w-full" />)}</div>}
      {journeysQuery.isError && <ErrorNotice title="Could not load history" message={errorMessage(journeysQuery.error)} onRetry={() => journeysQuery.refetch()} />}
      {archive.isError && <div className="mb-4"><ErrorNotice title="Could not archive the journey" message={errorMessage(archive.error)} /></div>}

      {!journeysQuery.isLoading && list.length === 0 && (
        <EmptyState icon="history" title={filter === 'all' ? 'No journeys yet' : `No ${filter.toLowerCase()} journeys`} actionTo="/journeys/new" actionLabel="Add a journey">
          Journeys appear here as soon as you create them.
        </EmptyState>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {list.map((j) => (
          <div key={j.id} className="space-y-2">
            <JourneyCard journey={j} />
            <div className="flex items-center justify-between px-1 text-xs">
              <span className="text-slate-500">
                {j.latest ? <>Last chance <span className="font-mono text-slate-300">{pct(j.latest.successProbability)}</span> · checked {j.lastEvaluatedAt ? fmtDateTime(j.lastEvaluatedAt) : 'never'}</> : 'Not evaluated yet'}
              </span>
              {j.status === 'ACTIVE' ? (
                <button className="text-slate-500 transition hover:text-rose-300 disabled:opacity-50" disabled={archive.isPending} onClick={() => archive.mutate(j.id)}>
                  {archive.isPending && archive.variables === j.id ? <Spinner className="h-3.5 w-3.5" /> : 'Archive'}
                </button>
              ) : j.latest ? (
                <RiskBadge risk={j.latest.risk} size="sm" />
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {all.length > 0 && (
        <Card className="mt-8 p-5 text-xs leading-relaxed text-slate-500">
          Prediction history (the last 30 days of connection assessments per journey) is stored for audit and remains in Amazon DynamoDB with automatic expiry. Archiving a journey stops monitoring and alerting; it does not delete your record.
        </Card>
      )}
    </div>
  );
}
