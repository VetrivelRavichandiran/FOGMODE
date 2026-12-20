import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { AlertItem } from '../lib/types';
import { AlertRow } from './LiveJourney';
import { EmptyState, ErrorNotice, FadeIn, PageHeader, Skeleton } from '../components/ui';

export function NotificationsPage() {
  const qc = useQueryClient();
  const alertsQuery = useQuery({
    queryKey: ['alerts'],
    queryFn: () => api<{ alerts: AlertItem[]; unread: number }>('/alerts?limit=50'),
    refetchInterval: 20_000,
  });
  const markRead = useMutation({
    mutationFn: (a: AlertItem) => api<{ ok: boolean }>(`/alerts/${encodeURIComponent(a.id)}/read`, { method: 'POST', body: { journeyId: a.journeyId } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['alerts'] }); qc.invalidateQueries({ queryKey: ['journey'] }); },
  });
  const alerts = alertsQuery.data?.alerts ?? [];
  const unread = alertsQuery.data?.unread ?? 0;

  return (
    <div>
      <PageHeader
        kicker="Notification centre"
        title="Alerts"
        subtitle={`${unread} unread of ${alerts.length}. FOG MODE alerts you only when something meaningful changes: risk, delay, platform, cancellation or a viable alternative.`}
      />
      {alertsQuery.isLoading && <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32 w-full" />)}</div>}
      {alertsQuery.isError && <ErrorNotice title="Could not load alerts" message={errorMessage(alertsQuery.error)} onRetry={() => alertsQuery.refetch()} />}
      {!alertsQuery.isLoading && !alertsQuery.isError && alerts.length === 0 && (
        <EmptyState icon="bell" title="No alerts yet">
          When a monitored connection becomes risky, your train is delayed significantly, a platform changes or a connecting train is cancelled, the alert appears here (and is sent through Amazon SNS when delivery is configured).
        </EmptyState>
      )}
      <div className="space-y-3">
        {alerts.map((a, i) => (
          <FadeIn key={a.id} delay={Math.min(i * 0.04, 0.3)}>
            <div className={!a.readAt ? 'relative' : 'opacity-80'}>
              <AlertRow alert={a} />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
                <Link to={`/journeys/${a.journeyId}`} className="link">Open journey monitor →</Link>
                {!a.readAt ? (
                  <button className="btn-ghost btn-sm" disabled={markRead.isPending} onClick={() => markRead.mutate(a)}>Mark as read</button>
                ) : (
                  <span className="text-slate-500">Read</span>
                )}
              </div>
            </div>
          </FadeIn>
        ))}
      </div>
      {markRead.isError && <div className="mt-3"><ErrorNotice title="Could not update the alert" message={errorMessage(markRead.error)} /></div>}
    </div>
  );
}
