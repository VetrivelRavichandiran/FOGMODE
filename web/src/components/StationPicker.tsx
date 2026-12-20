import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { Station } from '../lib/types';
import { Icon, Spinner } from './ui';

interface Props {
  id: string;
  label: string;
  value: Station | null;
  onChange: (s: Station | null) => void;
  placeholder?: string;
  hint?: string;
}

/** Station search backed by the live provider endpoint (never a hardcoded list). */
export function StationPicker({ id, label, value, onChange, placeholder = 'Search station name or code', hint }: Props) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const debounced = useDebounced(q, 300);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const query = useQuery({
    queryKey: ['stations', debounced],
    queryFn: () => api<{ stations: Station[] }>(`/rail/stations?q=${encodeURIComponent(debounced)}&limit=10`),
    enabled: open && debounced.trim().length >= 2,
    staleTime: 5 * 60_000,
    retry: false,
  });

  return (
    <div className="relative" ref={boxRef}>
      <label htmlFor={id} className="label">{label}</label>
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-electric-400/30 bg-electric-400/[0.06] px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white"><span className="font-mono text-electric-300">{value.code}</span> · {value.name}</p>
            <p className="truncate text-[11px] text-slate-400">{value.state ?? 'India'} · {value.complexity.toLowerCase()} complexity{value.platforms ? ` · ${value.platforms} platforms` : ''}</p>
          </div>
          <button type="button" onClick={() => { onChange(null); setQ(''); setOpen(true); }} className="rounded-lg border border-white/10 p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white" aria-label={`Change ${label}`}>
            <Icon name="close" className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input id={id} className="input pl-10" value={q} placeholder={placeholder} autoComplete="off"
            onFocus={() => setOpen(true)}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }} />
          {open && debounced.trim().length >= 2 && (
            <div className="absolute z-30 mt-1.5 w-full overflow-hidden rounded-xl border border-white/10 bg-midnight-800 shadow-card">
              {query.isLoading && <div className="flex items-center gap-2 px-3.5 py-3 text-xs text-slate-400"><Spinner className="h-4 w-4" /> Searching live station data…</div>}
              {query.isError && <div className="px-3.5 py-3 text-xs leading-relaxed text-amber-200">{errorMessage(query.error)}</div>}
              {query.data && query.data.stations.length === 0 && <div className="px-3.5 py-3 text-xs text-slate-400">No stations matched “{debounced}”.</div>}
              {query.data?.stations.map((s) => (
                <button key={s.code} type="button" className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-white/[0.06]"
                  onClick={() => { onChange(s); setQ(''); setOpen(false); }}>
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-slate-100">{s.name}</span>
                    <span className="block truncate text-[11px] text-slate-500">{s.state ?? 'India'} · {s.complexity.toLowerCase()} complexity</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs font-semibold text-electric-300">{s.code}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {hint && <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">{hint}</p>}
    </div>
  );
}

export function useDebounced<T>(value: T, delayMs: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), delayMs);
    return () => window.clearTimeout(t);
  }, [value, delayMs]);
  return v;
}
