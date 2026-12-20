import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { Station, TrainSummary } from '../lib/types';
import { useDebounced } from '../components/StationPicker';
import { Card, ErrorNotice, Icon, PageHeader, Skeleton, Spinner } from '../components/ui';
import { runDaysLabel } from '../lib/format';
import { RISK_META } from '../lib/risk';

export function TrainSearchPage() {
  const [tab, setTab] = useState<'stations' | 'trains'>('stations');
  const [q, setQ] = useState('');
  const debounced = useDebounced(q, 350);
  const enabled = debounced.trim().length >= 2;

  const stations = useQuery({
    queryKey: ['search-stations', debounced],
    queryFn: () => api<{ stations: Station[] }>(`/rail/stations?q=${encodeURIComponent(debounced)}&limit=20`),
    enabled: enabled && tab === 'stations', retry: false, staleTime: 5 * 60_000,
  });
  const trains = useQuery({
    queryKey: ['search-trains', debounced],
    queryFn: () => api<{ trains: TrainSummary[] }>(`/rail/trains?q=${encodeURIComponent(debounced)}&limit=20`),
    enabled: enabled && tab === 'trains', retry: false, staleTime: 5 * 60_000,
  });
  const active = tab === 'stations' ? stations : trains;

  return (
    <div>
      <PageHeader kicker="Railway search" title="Stations & trains" subtitle="Search live station and train reference data from the railway provider." />

      <div className="mb-4 inline-flex rounded-xl border border-white/10 bg-white/[0.03] p-1">
        {(['stations', 'trains'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-lg px-4 py-2 text-sm font-medium capitalize transition ${tab === t ? 'bg-electric-400/15 text-white shadow-[inset_0_0_0_1px_rgba(34,211,238,0.25)]' : 'text-slate-400 hover:text-slate-200'}`}>{t}</button>
        ))}
      </div>

      <div className="relative mb-5">
        <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500" />
        <input className="input py-3 pl-11 text-base" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === 'stations' ? 'Station name or code, e.g. Bhopal or BPL' : 'Train number or name, e.g. 12951 or Rajdhani'} autoFocus />
      </div>

      {!enabled && <p className="text-sm text-slate-500">Type at least two characters to search.</p>}
      {enabled && active.isLoading && (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
      )}
      {enabled && active.isError && <ErrorNotice title="Search is not available" message={errorMessage(active.error)} onRetry={() => active.refetch()} />}

      {enabled && tab === 'stations' && stations.data && (
        stations.data.stations.length === 0 ? <p className="text-sm text-slate-500">No stations matched your search.</p> : (
          <div className="grid gap-3 md:grid-cols-2">
            {stations.data.stations.map((s) => {
              const meta = RISK_META[s.complexity === 'HIGH' ? 'AT_RISK' : s.complexity === 'MEDIUM' ? 'WATCH' : 'SAFE'];
              return (
                <Card key={s.code} className="flex items-center justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{s.name}</p>
                    <p className="mt-0.5 truncate text-xs text-slate-500">{s.state ?? 'India'}{s.platforms ? ` · ${s.platforms} platforms` : ''}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <span className="font-mono text-sm font-bold text-electric-300">{s.code}</span>
                    <span className="chip border-white/10 bg-white/[0.04] text-[10px]" style={{ color: meta.color }}>{s.complexity.toLowerCase()} complexity</span>
                  </div>
                </Card>
              );
            })}
          </div>
        )
      )}

      {enabled && tab === 'trains' && trains.data && (
        trains.data.trains.length === 0 ? <p className="text-sm text-slate-500">No trains matched your search.</p> : (
          <div className="space-y-3">
            {trains.data.trains.map((t) => (
              <Card key={t.number} className="flex items-center justify-between gap-4 p-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-white"><span className="font-mono text-electric-300">{t.number}</span> · {t.name}</p>
                  <p className="mt-0.5 truncate text-xs text-slate-500">{[t.type, t.sourceStation && t.destinationStation ? `${t.sourceStation} → ${t.destinationStation}` : null, runDaysLabel(t.runDays)].filter(Boolean).join(' · ')}</p>
                </div>
                <span className="shrink-0 text-[10px] uppercase tracking-wider text-slate-500">{t.source}</span>
              </Card>
            ))}
          </div>
        )
      )}
      {enabled && active.isFetching && !active.isLoading && <div className="mt-3 flex items-center gap-2 text-xs text-slate-500"><Spinner className="h-3.5 w-3.5" />Updating…</div>}
    </div>
  );
}
