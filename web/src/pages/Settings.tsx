import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { MeResponse, NotificationPreferences } from '../lib/types';
import { Card, ErrorNotice, Icon, InfoNotice, PageHeader, Skeleton, Spinner, Toggle } from '../components/ui';
import { useAuth } from '../lib/auth';
import { AUTH_MODE } from '../lib/session';
import { fmtDateTime, localHourNow } from '../lib/format';

const SEVERITIES: { v: NotificationPreferences['minSeverity']; label: string; hint: string }[] = [
  { v: 'WATCH', label: 'All meaningful changes', hint: 'Includes getting tight, platform changes, delay jumps and data going stale.' },
  { v: 'WARNING', label: 'Only at-risk and worse', hint: 'Connection becomes at risk, connecting train changes or gets cancelled.' },
  { v: 'CRITICAL', label: 'Critical only', hint: 'Only when the connection is unlikely to work or is cancelled.' },
];
const CHANNELS: { v: 'push' | 'sms' | 'email'; label: string; hint: string }[] = [
  { v: 'push', label: 'In-app', hint: 'Shown in the FOG MODE notification centre.' },
  { v: 'sms', label: 'SMS', hint: 'Requires an operator-configured Amazon SNS SMS subscription.' },
  { v: 'email', label: 'Email', hint: 'Sent through the operator\'s Amazon SNS topic. The operator must subscribe your email to it.' },
];

export function SettingsPage() {
  const qc = useQueryClient();
  const { session, logout } = useAuth();
  const meQuery = useQuery({ queryKey: ['me'], queryFn: () => api<MeResponse>('/me') });
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { if (meQuery.data && !prefs) setPrefs(meQuery.data.preferences); }, [meQuery.data, prefs]);

  const save = useMutation({
    mutationFn: (p: NotificationPreferences) => api<{ preferences: NotificationPreferences }>('/me/preferences', { method: 'PUT', body: p }),
    onSuccess: (data) => {
      setPrefs(data.preferences);
      qc.setQueryData<MeResponse>(['me'], (old) => (old ? { ...old, preferences: data.preferences } : old));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 3500);
    },
  });

  if (meQuery.isLoading || !prefs) {
    return <div className="space-y-4"><Skeleton className="h-10 w-56" /><Skeleton className="h-72 w-full" /></div>;
  }
  if (meQuery.isError) return <div><PageHeader title="Settings" /><ErrorNotice message={errorMessage(meQuery.error)} onRetry={() => meQuery.refetch()} /></div>;

  const quiet = prefs.quietHours ?? null;
  const set = (patch: Partial<NotificationPreferences>) => { setPrefs({ ...prefs, ...patch }); setSaved(false); };
  const toggleChannel = (c: 'push' | 'sms' | 'email') => {
    const cur = new Set(prefs.channels ?? []);
    if (cur.has(c)) cur.delete(c); else cur.add(c);
    set({ channels: [...cur] });
  };
  const dirty = JSON.stringify(prefs) !== JSON.stringify(meQuery.data?.preferences);

  return (
    <div>
      <PageHeader kicker="Passenger settings" title="Alerts & account" subtitle="Choose what deserves your attention. FOG MODE holds non-critical alerts during your quiet hours." />
      {save.isError && <div className="mb-4"><ErrorNotice title="Could not save preferences" message={errorMessage(save.error)} /></div>}
      {saved && <div className="mb-4"><InfoNotice tone="emerald" title="Preferences saved">Your alert rules apply to the next evaluation of every journey.</InfoNotice></div>}

      <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]">
        <div className="space-y-5">
          <Card className="card-pad">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-base font-semibold text-white">Connection alerts</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">When switched off, FOG MODE does not create or send alerts for your journeys. Connection risk is still recalculated.</p>
              </div>
              <Toggle checked={prefs.enabled} onChange={(v) => set({ enabled: v })} label="Enable connection alerts" />
            </div>

            <div className={`mt-6 space-y-6 transition ${prefs.enabled ? '' : 'pointer-events-none opacity-40'}`}>
              <div>
                <p className="label">Alert me for</p>
                <div className="space-y-2">
                  {SEVERITIES.map((s) => (
                    <label key={s.v} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition ${prefs.minSeverity === s.v ? 'border-electric-400/40 bg-electric-400/[0.07]' : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04]'}`}>
                      <input type="radio" name="minSeverity" className="mt-1 accent-cyan-400" checked={prefs.minSeverity === s.v} onChange={() => set({ minSeverity: s.v })} />
                      <span><span className="block text-sm font-medium text-slate-100">{s.label}</span><span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{s.hint}</span></span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label htmlFor="cooldown" className="text-sm font-medium text-slate-200">Repeat-alert cooldown</label>
                  <span className="rounded-lg border border-white/10 bg-midnight-900/70 px-2.5 py-1 font-mono text-xs font-semibold text-electric-300 tabular">{prefs.cooldownMinutes ?? 25} min</span>
                </div>
                <input id="cooldown" type="range" min={5} max={120} step={5} value={prefs.cooldownMinutes ?? 25} onChange={(e) => set({ cooldownMinutes: Number(e.target.value) })} className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/10 accent-cyan-400" />
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">The same alert is not repeated within this window. Critical alerts use a shorter window (8 minutes).</p>
              </div>

              <div>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-slate-200">Quiet hours</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-500">Non-critical alerts are held during quiet hours. CRITICAL alerts such as a cancelled connecting train are always sent.</p>
                  </div>
                  <Toggle checked={!!quiet} onChange={(v) => set({ quietHours: v ? { startHour: 22, endHour: 7 } : null })} label="Quiet hours" />
                </div>
                {quiet && (
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="qstart" className="label">From</label>
                      <select id="qstart" className="input" value={quiet.startHour} onChange={(e) => set({ quietHours: { ...quiet, startHour: Number(e.target.value) } })}>
                        {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="qend" className="label">Until</label>
                      <select id="qend" className="input" value={quiet.endHour} onChange={(e) => set({ quietHours: { ...quiet, endHour: Number(e.target.value) } })}>
                        {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                      </select>
                    </div>
                    <p className="col-span-2 text-[11px] leading-relaxed text-slate-500">Hours use the server's UTC clock for quiet-hour checks in this release. Current UTC hour: {localHourNow('UTC')}. Your device timezone is {localHourNow() === localHourNow('UTC') ? 'UTC' : 'not UTC'} — adjust if needed.</p>
                  </div>
                )}
              </div>

              <div>
                <p className="label">Delivery channels</p>
                <div className="space-y-2">
                  {CHANNELS.map((c) => (
                    <div key={c.v} className="flex items-start justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5">
                      <div><p className="text-sm font-medium text-slate-100">{c.label}</p><p className="mt-0.5 text-xs leading-relaxed text-slate-500">{c.hint}</p></div>
                      <Toggle checked={(prefs.channels ?? []).includes(c.v)} onChange={() => toggleChannel(c.v)} label={`${c.label} alerts`} />
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-slate-500">In-app alerts always use the notification centre. Email and SMS are delivered through the operator's Amazon SNS topic only when at least one of those channels is selected; if the operator has no subscription for your address, only the in-app alert is available.</p>
              </div>
            </div>

            <button className="btn-primary mt-6 w-full py-3" disabled={!dirty || save.isPending} onClick={() => save.mutate(prefs)}>
              {save.isPending ? <><Spinner className="h-4 w-4" />Saving…</> : dirty ? 'Save preferences' : 'Saved'}
            </button>
          </Card>
        </div>

        <div className="space-y-5">
          <Card className="card-pad">
            <h2 className="font-display text-base font-semibold text-white">Account</h2>
            <dl className="mt-4 space-y-3 text-sm">
              <div><dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">Email</dt><dd className="mt-0.5 break-all text-slate-200">{session?.email ?? meQuery.data?.user.email}</dd></div>
              <div><dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">Sign-in method</dt><dd className="mt-0.5 text-slate-200">{AUTH_MODE === 'cognito' ? 'Amazon Cognito (email + password)' : AUTH_MODE === 'supabase' ? 'Supabase Auth (email + password)' : 'Local development sign-in (not for production)'}</dd></div>
              <div><dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">Member since</dt><dd className="mt-0.5 text-slate-200">{meQuery.data?.user.createdAt ? fmtDateTime(meQuery.data.user.createdAt) : '—'}</dd></div>
            </dl>
            <button className="btn-ghost mt-5 w-full" onClick={logout}><Icon name="logout" className="h-4 w-4" />Sign out</button>
          </Card>

          <Card className="card-pad">
            <h2 className="font-display text-base font-semibold text-white">Your data</h2>
            <ul className="mt-3 space-y-2.5 text-xs leading-relaxed text-slate-400">
              <li className="flex gap-2.5"><Icon name="shield" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" />Your journeys are visible only to your account. Requests are authorised with your sign-in token and checked against your user id.</li>
              <li className="flex gap-2.5"><Icon name="clock" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" />Prediction records expire after 30 days. Alert history expires after 90 days. Live train cache expires after 3 days.</li>
              <li className="flex gap-2.5"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-electric-300" />Railway data comes from an independent provider (RailRadar). FOG MODE probabilities are estimates, not guarantees.</li>
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
