import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { BrandMark, ProviderPill, useHealth } from '../components/AppLayout';
import { Icon } from '../components/ui';

const FEATURES = [
  { icon: 'gauge', title: 'Connection probability', body: 'Not just “delayed by 20 minutes”. FOG MODE turns delay, platform, station layout and data age into one honest chance of catching your connection.' },
  { icon: 'fog', title: 'Built for the fog', body: 'When railway updates go missing or old, the app widens its uncertainty, lowers its confidence and tells you in plain words what changed.' },
  { icon: 'bell', title: 'Alerts that matter', body: 'One clear alert when your connection becomes unsafe, your platform changes or your train is cancelled. Never a ping for every update.' },
  { icon: 'route', title: 'Verified alternatives', body: 'When your connection is at risk, FOG MODE searches real later services from the railway data provider and ranks them by your chance of making them.' },
];

const STEPS = [
  { n: '01', title: 'Add your two trains', body: 'Search real stations and trains from live railway data. FOG MODE checks that the connection exists in the timetable.' },
  { n: '02', title: 'We watch the connection', body: 'Every few minutes your trains are refreshed. The engine recalculates your chance and the uncertainty around it.' },
  { n: '03', title: 'You act in time', body: 'If the connection gets risky you get an alert that says what happened, why it matters and what to do next.' },
];

export function Landing() {
  const health = useHealth();
  const provider = health.data?.provider;
  const ready = !!provider?.configured;
  const status = provider?.health?.status ?? (ready ? 'DEGRADED' : 'NOT_CONFIGURED');
  const providerState: 'ok' | 'unavailable' | 'degraded' | 'unconfigured' = !ready
    ? 'unconfigured'
    : status === 'OK'
      ? 'ok'
      : status === 'DOWN'
        ? 'unavailable'
        : 'degraded';
  const providerCopy = {
    ok: { title: 'Live railway data is connected', body: 'Station search, timetables and live running status are active.' },
    degraded: { title: 'Railway data provider is degraded', body: 'Some recent provider requests failed. FOG MODE shows the latest verified data with its age, and says when data cannot be refreshed.' },
    unavailable: { title: 'Railway data provider is unavailable', body: `The provider refused or failed the latest requests${provider?.health?.lastErrorKind ? ` (${provider.health.lastErrorKind})` : ''}. FOG MODE shows no live times until the provider recovers.` },
    unconfigured: { title: 'Live railway data is not connected', body: 'An operator must add railway provider credentials before live monitoring can work. Until then the app shows an honest notice instead of data.' },
  }[providerState];
  const dotClass = providerState === 'ok' ? 'bg-emerald-400' : providerState === 'unavailable' ? 'bg-rose-400' : 'bg-amber-400';

  return (
    <div className="relative min-h-screen overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-grid mask-fade-b opacity-70" />
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[820px] -translate-x-1/2 rounded-full bg-electric-400/10 blur-[120px] animate-fog-drift" />

      <header className="relative mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Link to="/" className="flex items-center gap-2.5">
          <BrandMark />
          <span className="font-display text-base font-extrabold tracking-[0.18em] text-white">FOG MODE</span>
        </Link>
        <nav className="flex items-center gap-2 sm:gap-3">
          <Link to="/login" className="btn-ghost btn-sm sm:text-sm">Sign in</Link>
          <Link to="/register" className="btn-primary btn-sm sm:text-sm">Create account<Icon name="arrow" className="h-4 w-4" /></Link>
        </nav>
      </header>

      <main className="relative mx-auto max-w-6xl px-5 sm:px-8">
        <section className="pb-16 pt-10 sm:pb-24 sm:pt-16">
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }} className="max-w-3xl">
            <div className="mb-6 flex flex-wrap items-center gap-2">
              <span className="chip border-electric-400/25 bg-electric-400/10 text-electric-200"><span className="h-1.5 w-1.5 rounded-full bg-electric-300" />Real-time railway connection intelligence</span>
              <ProviderPill health={health.data} loading={health.isLoading} />
            </div>
            <h1 className="font-display text-4xl font-extrabold leading-[1.05] tracking-tight text-white text-balance sm:text-6xl">
              Never lose a connection<br className="hidden sm:block" /> <span className="bg-gradient-to-r from-electric-300 via-cyan-200 to-sky-300 bg-clip-text text-transparent">in the fog.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Two trains. One interchange. One delay is all it takes. FOG MODE watches your journey, predicts whether you will catch your connecting train, and tells you what to do before it is too late.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link to="/register" className="btn-primary px-5 py-3 text-base">Start monitoring<Icon name="arrow" className="h-4 w-4" /></Link>
              <Link to="/login" className="btn-ghost px-5 py-3 text-base">I already have an account</Link>
            </div>
            <p className="mt-4 text-xs leading-relaxed text-slate-500">
              Already monitoring a journey? <Link to="/app" className="link">Open your dashboard</Link>.
            </p>
          </motion.div>

          {/* Live data honesty strip */}
          <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.15 }} className="glass mt-14 grid gap-4 p-5 sm:grid-cols-3 sm:p-6">
            <div className="sm:col-span-2">
              <p className="kicker mb-2">Live data only</p>
              <p className="text-sm leading-relaxed text-slate-300">
                Every railway time in FOG MODE comes from the configured railway data provider, with its source and update time shown next to it. When the provider is not available or its data is old, FOG MODE says so. <span className="text-white">It never invents a train, a delay or a platform.</span>
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-midnight-900/60 p-4 text-sm">
              <div className="flex items-center gap-2 text-slate-300">
                <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                <span className="font-semibold">{providerCopy.title}</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                {providerCopy.body}
              </p>
            </div>
          </motion.div>
        </section>

        {/* Features */}
        <section className="pb-16 sm:pb-24">
          <p className="kicker mb-3">What FOG MODE does differently</p>
          <h2 className="max-w-2xl font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">It does not show delays. It shows what delays mean for your journey.</h2>
          <div className="mt-9 grid gap-4 sm:grid-cols-2">
            {FEATURES.map((f, i) => (
              <motion.div key={f.title} initial={{ opacity: 0, y: 14 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '-60px' }} transition={{ duration: 0.45, delay: i * 0.06 }} className="glass card-pad">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl border border-electric-400/20 bg-electric-400/10 text-electric-300"><Icon name={f.icon} /></div>
                <h3 className="font-display text-lg font-semibold text-white">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">{f.body}</p>
              </motion.div>
            ))}
          </div>
        </section>

        {/* How it works */}
        <section className="pb-20">
          <p className="kicker mb-3">How it works</p>
          <div className="grid gap-4 md:grid-cols-3">
            {STEPS.map((s) => (
              <div key={s.n} className="relative rounded-2xl border border-white/[0.07] bg-white/[0.02] p-6">
                <span className="font-mono text-xs font-semibold tracking-[0.2em] text-electric-300/70">{s.n}</span>
                <h3 className="mt-3 font-display text-lg font-semibold text-white">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">{s.body}</p>
              </div>
            ))}
          </div>
          <div className="mt-10 rounded-2xl border border-white/[0.07] bg-gradient-to-br from-electric-400/[0.08] via-transparent to-transparent p-6 sm:flex sm:items-center sm:justify-between sm:gap-6">
            <div>
              <h3 className="font-display text-xl font-bold text-white">A probability is not a promise.</h3>
              <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-slate-400">FOG MODE shows its confidence in the data separately from the chance of catching your train. Check official station displays for critical decisions.</p>
            </div>
            <Link to="/register" className="btn-primary mt-4 shrink-0 sm:mt-0">Create your account<Icon name="arrow" className="h-4 w-4" /></Link>
          </div>
        </section>
      </main>

      <footer className="relative border-t border-white/[0.06]">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-5 py-7 text-xs leading-relaxed text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p><span className="font-semibold tracking-[0.14em] text-slate-400">FOG MODE</span> · Railway connection intelligence</p>
          <p className="max-w-xl">Railway data comes from an independent third-party provider (RailRadar) and is not affiliated with or endorsed by Indian Railways, CRIS or IRCTC. FOG MODE is a decision aid, not a guarantee.</p>
        </div>
      </footer>
    </div>
  );
}
