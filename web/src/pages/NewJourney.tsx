import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../lib/api';
import type { BetweenTrain, JourneyPreview, Station, TrainSummary } from '../lib/types';
import { StationPicker, useDebounced } from '../components/StationPicker';
import { Card, ErrorNotice, FadeIn, Icon, InfoNotice, PageHeader, Spinner } from '../components/ui';
import { fmtDate, fmtTime, fmtTimeWithDay, runDaysLabel, todayIst } from '../lib/format';

function istDateFromIso(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function TrainPicker({ id, label, value, onChange, placeholder }: { id: string; label: string; value: TrainSummary | null; onChange: (t: TrainSummary | null) => void; placeholder: string }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const debounced = useDebounced(q, 300);
  const query = useQuery({
    queryKey: ['trains', debounced],
    queryFn: () => api<{ trains: TrainSummary[] }>(`/rail/trains?q=${encodeURIComponent(debounced)}&limit=10`),
    enabled: open && debounced.trim().length >= 2,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return (
    <div>
      <label htmlFor={id} className="label">{label}</label>
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-electric-400/30 bg-electric-400/[0.06] px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white"><span className="font-mono text-electric-300">{value.number}</span> · {value.name}</p>
            <p className="truncate text-[11px] text-slate-400">{[value.type, runDaysLabel(value.runDays)].filter(Boolean).join(' · ')}</p>
          </div>
          <button type="button" onClick={() => { onChange(null); setQ(''); setOpen(true); }} className="rounded-lg border border-white/10 p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white" aria-label={`Change ${label}`}><Icon name="close" className="h-4 w-4" /></button>
        </div>
      ) : (
        <div className="relative">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input id={id} className="input pl-10" value={q} placeholder={placeholder} autoComplete="off" onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} />
          {open && debounced.trim().length >= 2 && (
            <div className="absolute z-30 mt-1.5 w-full overflow-hidden rounded-xl border border-white/10 bg-midnight-800 shadow-card">
              {query.isLoading && <div className="flex items-center gap-2 px-3.5 py-3 text-xs text-slate-400"><Spinner className="h-4 w-4" />Searching live train data…</div>}
              {query.isError && <div className="px-3.5 py-3 text-xs leading-relaxed text-amber-200">{errorMessage(query.error)}</div>}
              {query.data && query.data.trains.length === 0 && <div className="px-3.5 py-3 text-xs text-slate-400">No trains matched “{debounced}”. Try a train number such as 12951.</div>}
              {query.data?.trains.map((t) => (
                <button key={t.number} type="button" className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-white/[0.06]" onClick={() => { onChange(t); setQ(''); setOpen(false); }}>
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-slate-100">{t.name}</span>
                    <span className="block truncate text-[11px] text-slate-500">{[t.type, t.sourceStation && t.destinationStation ? `${t.sourceStation} → ${t.destinationStation}` : null].filter(Boolean).join(' · ') || runDaysLabel(t.runDays)}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs font-semibold text-electric-300">{t.number}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function NewJourney() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [origin, setOrigin] = useState<Station | null>(null);
  const [interchange, setInterchange] = useState<Station | null>(null);
  const [destination, setDestination] = useState<Station | null>(null);
  const [travelDate, setTravelDate] = useState(todayIst(1));
  const [firstTrain, setFirstTrain] = useState<TrainSummary | null>(null);
  const [secondTrain, setSecondTrain] = useState<TrainSummary | null>(null);
  const [secondDate, setSecondDate] = useState('');
  const [accessibilityNeed, setAccessibilityNeed] = useState<'NONE' | 'STEP_FREE' | 'ASSISTANCE'>('NONE');
  const [preview, setPreview] = useState<JourneyPreview | null>(null);
  const [showBetween, setShowBetween] = useState(false);
  const [firstBetween, setFirstBetween] = useState<BetweenTrain | null>(null);

  const secondLegDate = useMemo(() => {
    const fromFirst = firstBetween ? istDateFromIso(firstBetween.arrivalIso) : null;
    return secondDate || fromFirst || travelDate;
  }, [firstBetween, secondDate, travelDate]);

  const between1 = useQuery({
    queryKey: ['between', origin?.code, interchange?.code, travelDate],
    queryFn: () => api<{ trains: BetweenTrain[] }>(`/rail/trains/between?from=${origin!.code}&to=${interchange!.code}&date=${travelDate}`),
    enabled: showBetween && !!origin && !!interchange && origin.code !== interchange.code && /^\d{4}-\d{2}-\d{2}$/.test(travelDate),
    retry: false,
  });
  const between2 = useQuery({
    queryKey: ['between', interchange?.code, destination?.code, secondLegDate],
    queryFn: () => api<{ trains: BetweenTrain[] }>(`/rail/trains/between?from=${interchange!.code}&to=${destination!.code}&date=${secondLegDate}`),
    enabled: showBetween && !!interchange && !!destination && interchange.code !== destination.code && /^\d{4}-\d{2}-\d{2}$/.test(secondLegDate),
    retry: false,
  });

  // Any input change invalidates the previous preview.
  useEffect(() => { setPreview(null); }, [origin, interchange, destination, travelDate, firstTrain, secondTrain, secondDate, accessibilityNeed]);

  const previewMutation = useMutation({
    mutationFn: () => api<{ preview: JourneyPreview }>('/journeys/preview', {
      method: 'POST',
      body: {
        name: name.trim() || undefined,
        originCode: origin!.code, originName: origin!.name,
        destinationCode: destination!.code, destinationName: destination!.name,
        interchangeCode: interchange!.code, interchangeName: interchange!.name,
        travelDate, secondTravelDate: secondDate || undefined,
        firstTrainNumber: firstTrain!.number, secondTrainNumber: secondTrain!.number,
        accessibilityNeed,
      },
    }),
    onSuccess: (data) => setPreview(data.preview),
  });

  const createMutation = useMutation({
    mutationFn: () => api<{ journey: { id: string } }>('/journeys', {
      method: 'POST',
      body: {
        name: name.trim() || undefined,
        originCode: origin!.code, originName: origin!.name,
        destinationCode: destination!.code, destinationName: destination!.name,
        interchangeCode: interchange!.code, interchangeName: interchange!.name,
        travelDate, secondTravelDate: secondDate || undefined,
        firstTrainNumber: firstTrain!.number, secondTrainNumber: secondTrain!.number,
        accessibilityNeed,
      },
    }),
    onSuccess: (data) => navigate(`/journeys/${data.journey.id}`),
  });

  const ready = !!origin && !!interchange && !!destination && !!firstTrain && !!secondTrain && origin.code !== interchange.code && interchange.code !== destination.code && origin.code !== destination.code && firstTrain.number !== secondTrain.number;
  const err = previewMutation.error ?? createMutation.error;

  return (
    <div>
      <PageHeader
        kicker="Journey creation"
        title="Add a journey to monitor"
        subtitle="Pick your stations and two real trains. FOG MODE checks the timetable before it saves anything."
        actions={<Link to="/app" className="btn-ghost">Cancel</Link>}
      />

      <div className="grid gap-5 lg:grid-cols-[1.25fr_1fr]">
        <div className="space-y-5">
          {/* 1. Stations */}
          <Card className="card-pad">
            <StepTitle n="1" title="Your route" subtitle="Search real stations from the railway provider." />
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <StationPicker id="origin" label="Origin (you board here)" value={origin} onChange={setOrigin} placeholder="e.g. Mumbai Central or MMCT" />
              <StationPicker id="interchange" label="Interchange station" value={interchange} onChange={setInterchange} placeholder="Where you change trains" hint="Walking time is estimated from the station's complexity." />
              <StationPicker id="destination" label="Final destination" value={destination} onChange={setDestination} placeholder="Where your journey ends" />
              <div>
                <label htmlFor="travelDate" className="label">Date you board the first train</label>
                <input id="travelDate" type="date" className="input" value={travelDate} min={todayIst(0)} max={todayIst(110)} onChange={(e) => setTravelDate(e.target.value)} />
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">Connecting train date is worked out from the timetable. You can adjust it below if needed.</p>
              </div>
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="jname" className="label">Journey name <span className="normal-case tracking-normal text-slate-500">(optional)</span></label>
                <input id="jname" className="input" value={name} onChange={(e) => setName(e.target.value.slice(0, 60))} placeholder="e.g. Home for the holidays" />
              </div>
              <div>
                <label htmlFor="accessibilityNeed" className="label">Access need at the interchange</label>
                <select id="accessibilityNeed" className="input" value={accessibilityNeed} onChange={(e) => setAccessibilityNeed(e.target.value as 'NONE' | 'STEP_FREE' | 'ASSISTANCE')}>
                  <option value="NONE">No extra access need</option>
                  <option value="STEP_FREE">Step-free access needed</option>
                  <option value="ASSISTANCE">Boarding assistance needed</option>
                </select>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">FOG MODE adds time and uncertainty when step-free access is not verified at this station.</p>
              </div>
            </div>
          </Card>

          {/* 2. Trains */}
          <Card className="card-pad">
            <StepTitle n="2" title="Your two trains" subtitle="Search by train number or name. You can also list trains that run between your stations." />
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <TrainPicker id="firstTrain" label={`First train · ${origin?.code ?? 'origin'} → ${interchange?.code ?? 'interchange'}`} value={firstTrain} onChange={setFirstTrain} placeholder="e.g. 12951 or Rajdhani" />
              <TrainPicker id="secondTrain" label={`Connecting train · ${interchange?.code ?? 'interchange'} → ${destination?.code ?? 'destination'}`} value={secondTrain} onChange={setSecondTrain} placeholder="e.g. 12627 or Karnataka" />
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="secondDate" className="label">Connecting train date <span className="normal-case tracking-normal text-slate-500">(optional)</span></label>
                <input id="secondDate" type="date" className="input" value={secondDate} min={travelDate} onChange={(e) => setSecondDate(e.target.value)} />
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">Leave empty to let FOG MODE choose from the timetable (next day is used when the connection departs after midnight).</p>
              </div>
              <div className="flex items-end">
                <button type="button" className="btn-ghost w-full" disabled={!origin || !interchange || !destination || !/^\d{4}-\d{2}-\d{2}$/.test(travelDate)} onClick={() => setShowBetween((v) => !v)}>
                  <Icon name="search" className="h-4 w-4" />{showBetween ? 'Hide trains between stations' : 'Find trains between my stations'}
                </button>
              </div>
            </div>

            {showBetween && (
              <div className="mt-5 grid gap-4 rounded-2xl border border-white/[0.07] bg-midnight-900/50 p-4 md:grid-cols-2">
                <BetweenList title={`${origin?.code ?? 'Origin'} → ${interchange?.code ?? 'Interchange'} · ${fmtDate(travelDate)}`} query={between1} selected={firstTrain?.number ?? firstBetween?.trainNumber ?? null}
                  onPick={(t) => { setFirstTrain({ number: t.trainNumber, name: t.trainName, type: null, source: t.source, runDays: t.runDays }); setFirstBetween(t); setPreview(null); }} />
                <BetweenList title={`${interchange?.code ?? 'Interchange'} → ${destination?.code ?? 'Destination'} · ${fmtDate(secondLegDate)}`} query={between2} selected={secondTrain?.number ?? null}
                  onPick={(t) => { setSecondTrain({ number: t.trainNumber, name: t.trainName, type: null, source: t.source, runDays: t.runDays }); setPreview(null); }} />
              </div>
            )}
          </Card>

          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-primary" disabled={!ready || previewMutation.isPending} onClick={() => previewMutation.mutate()}>
              {previewMutation.isPending ? <><Spinner className="h-4 w-4" />Checking timetable…</> : <><Icon name="shield" className="h-4 w-4" />Validate & preview</>}
            </button>
            <span className="text-xs text-slate-500">Nothing is saved until you confirm.</span>
          </div>
          {err && (
            <ErrorNotice
              title={createMutation.isError ? 'Could not save the journey' : 'This journey does not work yet'}
              message={errorMessage(err)}
              code={err instanceof ApiError ? err.code : undefined}
              onRetry={createMutation.isError && preview ? () => createMutation.mutate() : undefined}
            />
          )}
        </div>

        {/* 3. Preview */}
        <div className="space-y-5">
          {!preview ? (
            <Card className="card-pad">
              <StepTitle n="3" title="Check and confirm" subtitle="Real train details from the timetable will appear here." />
              <ul className="mt-5 space-y-3 text-sm leading-relaxed text-slate-400">
                <li className="flex gap-2.5"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" />Both trains must stop at the interchange in the right order.</li>
                <li className="flex gap-2.5"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" />The connecting train must leave after your incoming train arrives.</li>
                <li className="flex gap-2.5"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" />Times shown are timetable times (IST) from the railway provider.</li>
                <li className="flex gap-2.5"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" />Live delay and platform data start as soon as monitoring begins.</li>
              </ul>
              {(!origin || !interchange || !destination || !firstTrain || !secondTrain) && (
                <p className="mt-5 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-xs text-slate-500">
                  Complete stations and both train fields to validate the journey.
                </p>
              )}
            </Card>
          ) : (
            <FadeIn>
              <Card className="card-pad">
                <StepTitle n="3" title="Verify your journey" subtitle={`Checked against ${preview.provider} timetable data at ${fmtTime(preview.previewedAt)} IST.`} />
                <div className="mt-5 space-y-4">
                  <PreviewLeg tag="First train" tone="cyan" train={`${preview.firstTrain.number} ${preview.firstTrain.name}`} board={`${preview.firstTrain.boardName} (${preview.firstTrain.boardCode})`} boardTime={preview.firstTrain.boardTime} boardDate={preview.travelDate}
                    alight={`${preview.firstTrain.alightName} (${preview.firstTrain.alightCode})`} alightTime={preview.firstTrain.alightTime} alightDate={preview.firstTrain.alightDate} runDays={preview.firstTrain.runDays} />
                  <div className="flex items-center gap-3 px-1">
                    <span className="h-px flex-1 bg-white/10" />
                    <span className="chip border-electric-400/25 bg-electric-400/10 text-electric-200">Change at {preview.interchangeCode} · {preview.scheduledConnectionMinutes ?? '—'} min scheduled</span>
                    <span className="h-px flex-1 bg-white/10" />
                  </div>
                  <PreviewLeg tag="Connecting train" tone="amber" train={`${preview.secondTrain.number} ${preview.secondTrain.name}`} board={`${preview.secondTrain.boardName} (${preview.secondTrain.boardCode})`} boardTime={preview.secondTrain.boardTime} boardDate={preview.secondTrain.boardDate}
                    alight={`${preview.secondTrain.alightName} (${preview.secondTrain.alightCode})`} alightTime={preview.secondTrain.alightTime} alightDate={preview.secondTrain.alightDate} runDays={preview.secondTrain.runDays} />
                </div>
                {preview.notes.length > 0 && (
                  <div className="mt-4 space-y-2">{preview.notes.map((n, i) => <InfoNotice key={i} tone="info">{n}</InfoNotice>)}</div>
                )}
                <button className="btn-primary mt-5 w-full py-3" disabled={createMutation.isPending} onClick={() => createMutation.mutate()}>
                  {createMutation.isPending ? <><Spinner className="h-4 w-4" />Saving journey…</> : <><Icon name="shield" className="h-4 w-4" />Confirm and start monitoring</>}
                </button>
                <p className="mt-3 text-center text-[11px] leading-relaxed text-slate-500">Scheduled times are timetable data. Live status begins with the first evaluation.</p>
              </Card>
            </FadeIn>
          )}
        </div>
      </div>
    </div>
  );
}

function StepTitle({ n, title, subtitle }: { n: string; title: string; subtitle: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-electric-400/25 bg-electric-400/10 font-mono text-xs font-bold text-electric-300">{n}</span>
      <div>
        <h2 className="font-display text-base font-semibold text-white">{title}</h2>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{subtitle}</p>
      </div>
    </div>
  );
}

function PreviewLeg({ tag, tone, train, board, boardTime, boardDate, alight, alightTime, alightDate, runDays }: { tag: string; tone: 'cyan' | 'amber'; train: string; board: string; boardTime: string | null; boardDate: string; alight: string; alightTime: string | null; alightDate: string; runDays: string[] }) {
  return (
    <div className={`rounded-xl border p-4 ${tone === 'cyan' ? 'border-electric-400/20 bg-electric-400/[0.04]' : 'border-amber-400/20 bg-amber-400/[0.04]'}`}>
      <div className="flex items-center justify-between gap-2">
        <span className={`chip ${tone === 'cyan' ? 'border-electric-400/25 bg-electric-400/10 text-electric-200' : 'border-amber-400/25 bg-amber-400/10 text-amber-200'}`}>{tag}</span>
        <span className="truncate text-[11px] text-slate-500">Runs {runDaysLabel(runDays)}</span>
      </div>
      <p className="mt-2 text-sm font-semibold text-white">{train}</p>
      <div className="mt-3 flex items-start justify-between gap-3 text-sm">
        <div className="min-w-0">
          <p className="font-mono text-lg font-semibold text-white tabular">{boardTime ?? '—'}</p>
          <p className="mt-0.5 truncate text-xs text-slate-400">{board}</p>
          <p className="text-[11px] text-slate-500">{fmtDate(boardDate)}</p>
        </div>
        <Icon name="arrow" className="mt-1.5 h-4 w-4 shrink-0 text-slate-600" />
        <div className="min-w-0 text-right">
          <p className="font-mono text-lg font-semibold text-white tabular">{alightTime ?? '—'}</p>
          <p className="mt-0.5 truncate text-xs text-slate-400">{alight}</p>
          <p className="text-[11px] text-slate-500">{fmtDate(alightDate)}</p>
        </div>
      </div>
    </div>
  );
}

function BetweenList({ title, query, selected, onPick }: { title: string; query: { isLoading: boolean; isError: boolean; error: unknown; data?: { trains: BetweenTrain[] } }; selected: string | null; onPick: (t: BetweenTrain) => void }) {
  return (
    <div>
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">{title}</p>
      {query.isLoading && <div className="flex items-center gap-2 text-xs text-slate-400"><Spinner className="h-4 w-4" />Searching trains…</div>}
      {query.isError && <p className="text-xs leading-relaxed text-amber-200">{errorMessage(query.error)}</p>}
      {query.data && query.data.trains.length === 0 && <p className="text-xs text-slate-500">No direct trains returned for this date.</p>}
      <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
        {query.data?.trains.map((t) => (
          <button key={t.trainNumber} type="button" onClick={() => onPick(t)}
            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${selected === t.trainNumber ? 'border-electric-400/50 bg-electric-400/10' : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.06]'}`}>
            <span className="min-w-0">
              <span className="block truncate font-semibold text-slate-100"><span className="font-mono text-electric-300">{t.trainNumber}</span> {t.trainName}</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                {t.departureIso ? fmtTimeWithDay(t.departureIso) : '—'} → {t.arrivalIso ? fmtTimeWithDay(t.arrivalIso) : '—'}
                {t.durationMinutes != null ? ` · ${Math.floor(t.durationMinutes / 60)}h ${t.durationMinutes % 60}m` : ''}
                {t.liveDelayMinutes ? ` · live delay ${t.liveDelayMinutes} min` : ''}
              </span>
            </span>
            {selected === t.trainNumber && <Icon name="check" className="h-4 w-4 shrink-0 text-electric-300" />}
          </button>
        ))}
      </div>
    </div>
  );
}
