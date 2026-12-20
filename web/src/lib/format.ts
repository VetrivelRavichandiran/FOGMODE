const IST = 'Asia/Kolkata';

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

export function fmtTimeWithDay(iso: string | null | undefined, referenceIso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const base = referenceIso ? new Date(referenceIso) : null;
  const dayPart = new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short' }).format(d);
  const baseDay = base ? new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short' }).format(base) : null;
  const time = fmtTime(iso);
  return baseDay && baseDay === dayPart ? time : `${dayPart}, ${time}`;
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(d) + ' IST';
}

export function fmtDate(date: string | null | undefined): string {
  if (!date) return '—';
  const d = new Date(`${date}T00:00:00+05:30`);
  if (!Number.isFinite(d.getTime())) return date;
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' }).format(d);
}

export function fmtClock(time: string | null | undefined): string {
  return time ?? '—';
}

export function ageMinutes(iso: string | null | undefined, nowMs = Date.now()): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((nowMs - ms) / 60000));
}

export function fmtAge(iso: string | null | undefined, nowMs = Date.now()): string {
  const mins = ageMinutes(iso, nowMs);
  if (mins == null) return 'time unknown';
  if (mins < 1) return 'just now';
  if (mins === 1) return '1 min ago';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h ${mins % 60}m ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function fmtAgeSince(iso: string | null | undefined, nowMs = Date.now()): string {
  return ageMinutes(iso, nowMs) == null ? 'unknown' : fmtAge(iso, nowMs).replace(' ago', '');
}

export function pct(p: number | null | undefined, digits = 0): string {
  if (p == null) return '—';
  return `${(p * 100).toFixed(digits)}%`;
}

export function signedMinutes(v: number | null | undefined): string {
  if (v == null) return '—';
  const r = Math.round(v);
  return `${r > 0 ? '+' : ''}${r} min`;
}

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[_\s])([a-z])/g, (_m, _sep, c: string) => ` ${c.toUpperCase()}`).trim();
}

export function todayIst(offsetDays = 0): string {
  const now = new Date(Date.now() + offsetDays * 86400_000 + 5.5 * 3600_000);
  return now.toISOString().slice(0, 10);
}

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export function localHourNow(timeZone = deviceTimeZone()): number {
  try {
    return Number(new Intl.DateTimeFormat('en-IN', { timeZone, hour: 'numeric', hour12: false }).format(new Date())) % 24;
  } catch {
    return new Date().getUTCHours();
  }
}

export function runDaysLabel(days: string[]): string {
  if (!days.length) return 'Run days not published';
  const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const set = new Set(days.map((d) => d.slice(0, 3).toLowerCase()));
  if (order.every((d) => set.has(d))) return 'Daily';
  return order.filter((d) => set.has(d)).map((d) => d[0].toUpperCase() + d.slice(1)).join(' ');
}
