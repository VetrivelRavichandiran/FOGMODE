import { Link } from 'react-router-dom';
import { BrandMark } from '../components/AppLayout';
import { Icon } from '../components/ui';

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
      <BrandMark className="h-12 w-12" />
      <p className="kicker mt-6">404 · Lost in the fog</p>
      <h1 className="mt-2 font-display text-3xl font-bold text-white">This page is not on the timetable.</h1>
      <p className="mt-3 max-w-md text-sm leading-relaxed text-slate-400">The page you asked for does not exist. Your monitored journeys are safe.</p>
      <div className="mt-7 flex gap-3">
        <Link to="/app" className="btn-primary">Open dashboard<Icon name="arrow" className="h-4 w-4" /></Link>
        <Link to="/" className="btn-ghost">Home</Link>
      </div>
    </div>
  );
}
