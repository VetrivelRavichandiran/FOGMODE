/**
 * FOG MODE alert decision engine.
 * Pure function: decides whether a meaningful change justifies a notification.
 * Delivery (SNS), deduplication storage and retries live in the backend.
 */
import type { ConnectionAssessment, RiskLevel } from './types.js';

export type AlertSeverity = 'INFO' | 'WATCH' | 'WARNING' | 'CRITICAL';

export type AlertType =
  | 'RISK_ESCALATED'
  | 'CONNECTION_BECAME_UNSAFE'
  | 'CONNECTION_RECOVERED'
  | 'DELAY_INCREASE'
  | 'CONNECTING_DEPARTURE_CHANGED'
  | 'PLATFORM_CHANGED'
  | 'CONNECTING_TRAIN_CANCELLED'
  | 'ALTERNATIVE_AVAILABLE'
  | 'DATA_STALE';

export interface NotificationPreferences {
  enabled: boolean;
  /** Minimum severity the passenger wants to receive. */
  minSeverity: 'WATCH' | 'WARNING' | 'CRITICAL';
  /** Local quiet hours (0-23, passenger local time). CRITICAL alerts are always sent. */
  quietHours?: { startHour: number; endHour: number } | null;
  cooldownMinutes?: number;
  channels?: ('push' | 'sms' | 'email')[];
}

export const DEFAULT_PREFERENCES: NotificationPreferences = {
  enabled: true,
  minSeverity: 'WATCH',
  quietHours: null,
  cooldownMinutes: 25,
  // In-app alerts are always kept in the notification centre. Email is the default external channel
  // through the operator-configured Amazon SNS topic.
  channels: ['push', 'email'],
};

export interface AlertRecord {
  id: string;
  journeyId: string;
  userId: string;
  type: AlertType;
  severity: AlertSeverity;
  title: string;
  what: string;
  why: string;
  action: string;
  verified: string[];
  estimated: string[];
  dedupeKey: string;
  risk: RiskLevel;
  successProbability: number | null;
  createdAt: string;
}

export interface RecentAlert {
  type: AlertType;
  dedupeKey: string;
  severity: AlertSeverity;
  createdAt: string;
}

export interface PlatformChange {
  trainNumber: string;
  from: string | null;
  to: string | null;
}

export interface AlertDecisionInput {
  journeyId: string;
  userId: string;
  previous: ConnectionAssessment | null;
  current: ConnectionAssessment;
  preferences: NotificationPreferences | null;
  recentAlerts: RecentAlert[];
  now: string;
  platformChange?: PlatformChange | null;
  firstDelayIncreaseMinutes?: number | null;
  connectingDepartureShiftMinutes?: number | null;
  alternativeAvailable?: boolean;
  /** The first train was cancelled in the previous cycle, the connecting one was not. */
  previousConnectingCancelled?: boolean;
  localHour?: number;
}

const SEVERITY_RANK: Record<AlertSeverity, number> = { INFO: 0, WATCH: 1, WARNING: 2, CRITICAL: 3 };
const RISK_RANK: Record<RiskLevel, number> = { UNKNOWN: 0, SAFE: 0, WATCH: 1, AT_RISK: 2, CRITICAL: 3, MISSED: 4 };

const SEVERITY_FOR: Record<AlertType, AlertSeverity> = {
  RISK_ESCALATED: 'WARNING',
  CONNECTION_BECAME_UNSAFE: 'WARNING',
  CONNECTION_RECOVERED: 'INFO',
  DELAY_INCREASE: 'WATCH',
  CONNECTING_DEPARTURE_CHANGED: 'WARNING',
  PLATFORM_CHANGED: 'WATCH',
  CONNECTING_TRAIN_CANCELLED: 'CRITICAL',
  ALTERNATIVE_AVAILABLE: 'INFO',
  DATA_STALE: 'WATCH',
};

const STALE_DEDUPE: Partial<Record<RiskLevel, AlertSeverity>> = {};

function cooldownFor(severity: AlertSeverity, prefs: NotificationPreferences): number {
  const base = prefs.cooldownMinutes ?? 25;
  if (severity === 'CRITICAL') return Math.min(base, 8);
  if (severity === 'WARNING') return Math.min(base, 20);
  return base;
}

function inQuietHours(hour: number, quiet: { startHour: number; endHour: number } | null | undefined): boolean {
  if (!quiet) return false;
  const { startHour, endHour } = quiet;
  if (startHour === endHour) return false;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

interface Candidate {
  type: AlertType;
  severity: AlertSeverity;
  title: string;
  what: string;
  why: string;
  action: string;
  verified: string[];
  estimated: string[];
  dedupeKey: string;
}

function pct(p: number | null): string {
  return p == null ? 'unknown' : `${Math.round(p * 100)}%`;
}

export function decideAlert(input: AlertDecisionInput): AlertRecord | null {
  const prefs: NotificationPreferences = { ...DEFAULT_PREFERENCES, ...(input.preferences ?? {}) };
  if (!prefs.enabled) return null;
  const { previous, current } = input;
  if (current.risk === 'UNKNOWN') return null;
  const candidates: Candidate[] = [];

  const verified: string[] = [];
  const estimated: string[] = [];
  const srcLabel = (s: string, ts: string | null) => `${s}${ts ? ` at ${ts}` : ''}`;
  (current.sources.first.verification === 'verified' ? verified : estimated).push(`First train ${current.sources.first.source} report (${srcLabel(current.sources.first.source, current.sources.first.sourceTimestamp)})`);
  (current.sources.second.verification === 'verified' ? verified : estimated).push(`Connecting train ${current.sources.second.source} report (${srcLabel(current.sources.second.source, current.sources.second.sourceTimestamp)})`);
  estimated.push(`Connection probability ${pct(current.successProbability)} (model ${current.policyVersion}, uncertainty ±${Math.round(current.totalSigmaMinutes ?? 0)} min)`);

  const prevRisk: RiskLevel | null = previous?.risk ?? null;
  const curRank = RISK_RANK[current.risk];
  const prevRank = prevRisk == null ? null : RISK_RANK[prevRisk];

  // 1. Connecting train cancelled
  if (
    current.reasonCode === 'CONNECTING_TRAIN_CANCELLED' &&
    (prevRisk == null || previous?.reasonCode !== 'CONNECTING_TRAIN_CANCELLED')
  ) {
    candidates.push({
      type: 'CONNECTING_TRAIN_CANCELLED',
      severity: 'CRITICAL',
      title: 'Your connecting train is cancelled',
      what: 'The railway source reports that your connecting train is cancelled.',
      why: 'Your current journey cannot continue on this service.',
      action: 'Open FOG MODE now and look for another onward service. Speak to railway staff at the station.',
      verified,
      estimated,
      dedupeKey: `${input.journeyId}:CONNECTING_TRAIN_CANCELLED`,
    });
  }

  // 2. Connection became unsafe / risk escalation
  //    (a connecting-train cancellation already has its own specific alert below)
  if (
    current.reasonCode !== 'CONNECTING_TRAIN_CANCELLED' &&
    curRank >= RISK_RANK.AT_RISK &&
    (prevRank == null || curRank > prevRank)
  ) {
    const becameUnsafe = prevRisk != null && prevRank != null && prevRank < RISK_RANK.AT_RISK;
    candidates.push({
      type: becameUnsafe ? 'CONNECTION_BECAME_UNSAFE' : 'RISK_ESCALATED',
      severity: current.risk === 'MISSED' || current.risk === 'CRITICAL' ? 'CRITICAL' : 'WARNING',
      title:
        current.risk === 'MISSED'
          ? 'Your connection is no longer expected to work'
          : becameUnsafe
            ? 'Your connecting train is now at risk'
            : `Connection risk increased to ${current.risk.replace('_', ' ')}`,
      what:
        current.risk === 'MISSED'
          ? 'FOG MODE now expects you to miss your connecting train.'
          : `Your connection success probability is now about ${pct(current.successProbability)}.`,
      why:
        current.bufferMinutes != null
          ? `The expected transfer buffer is ${current.bufferMinutes > 0 ? '+' : ''}${current.bufferMinutes} minutes after the required ${current.requiredInterchangeMinutes} minute interchange.`
          : 'The available transfer buffer has decreased.',
      action: current.action.text,
      verified,
      estimated,
      dedupeKey: `${input.journeyId}:${becameUnsafe ? 'UNSAFE' : 'RISK'}:${current.risk}`,
    });
  }

  // 3. Significant probability drop inside the same band
  if (previous?.successProbability != null && current.successProbability != null) {
    const drop = previous.successProbability - current.successProbability;
    if (drop >= 0.2 && curRank >= RISK_RANK.WATCH && (prevRank == null || curRank <= prevRank)) {
      candidates.push({
        type: 'RISK_ESCALATED',
        severity: curRank >= RISK_RANK.AT_RISK ? 'WARNING' : 'WATCH',
        title: 'Your connection chance has fallen',
        what: `Connection success probability fell from ${pct(previous.successProbability)} to ${pct(current.successProbability)}.`,
        why: 'The latest railway update reduced your expected buffer.',
        action: current.action.text,
        verified,
        estimated,
        dedupeKey: `${input.journeyId}:PROB_DROP:${current.risk}`,
      });
    }
  }

  // 4. Recovery
  if (prevRisk != null && prevRank != null && prevRank >= RISK_RANK.AT_RISK && curRank <= RISK_RANK.WATCH) {
    candidates.push({
      type: 'CONNECTION_RECOVERED',
      severity: 'WATCH',
      title: 'Your connection is viable again',
      what: `Connection risk improved from ${prevRisk.replace('_', ' ')} to ${current.risk}.`,
      why: `The latest railway update gives you about a ${pct(current.successProbability)} chance of catching the connection.`,
      action: 'You can continue as planned. Keep this screen open in case the situation changes again.',
      verified,
      estimated,
      dedupeKey: `${input.journeyId}:RECOVERED:${current.risk}`,
    });
  }

  // 5. Delay increase
  const delayInc = input.firstDelayIncreaseMinutes ?? 0;
  if (delayInc >= 10) {
    const bucket = Math.floor(delayInc / 10) * 10;
    candidates.push({
      type: 'DELAY_INCREASE',
      severity: curRank >= RISK_RANK.AT_RISK ? 'WARNING' : 'WATCH',
      title: 'Your incoming train is further delayed',
      what: `The reported delay increased by ${Math.round(delayInc)} minutes.`,
      why: `Expected arrival at the interchange is now ${current.expectedArrival ?? 'later than scheduled'}.`,
      action: current.action.text,
      verified,
      estimated,
      dedupeKey: `${input.journeyId}:DELAY:${bucket}`,
    });
  }

  // 6. Connecting departure changed materially
  const shift = input.connectingDepartureShiftMinutes ?? 0;
  if (Math.abs(shift) >= 10) {
    candidates.push({
      type: 'CONNECTING_DEPARTURE_CHANGED',
      severity: shift > 0 ? 'INFO' : 'WARNING',
      title: shift > 0 ? 'Your connecting train is delayed' : 'Your connecting train is now expected earlier',
      what: `The expected departure of your connecting train changed by ${shift > 0 ? '+' : ''}${Math.round(shift)} minutes.`,
      why: `Expected departure is now ${current.expectedDeparture ?? 'changed'}.`,
      action: shift > 0 ? 'Your connection got easier, but keep monitoring.' : current.action.text,
      verified,
      estimated,
      dedupeKey: `${input.journeyId}:DEP_SHIFT:${Math.sign(shift)}:${Math.floor(Math.abs(shift) / 10) * 10}`,
    });
  }

  // 7. Platform change
  if (input.platformChange && input.platformChange.from !== input.platformChange.to) {
    const pc = input.platformChange;
    candidates.push({
      type: 'PLATFORM_CHANGED',
      severity: 'WATCH',
      title: `Platform change for train ${pc.trainNumber}`,
      what: `Platform changed from ${pc.from ?? 'unknown'} to ${pc.to ?? 'unknown'}.`,
      why: 'A platform change can increase the time you need to change trains.',
      action: 'Check the platform on the station display when you arrive and move promptly.',
      verified,
      estimated,
      dedupeKey: `${input.journeyId}:PLATFORM:${pc.trainNumber}:${pc.from ?? 'x'}>${pc.to ?? 'x'}`,
    });
  }

  // 8. Alternative available
  if (input.alternativeAvailable && curRank >= RISK_RANK.AT_RISK) {
    candidates.push({
      type: 'ALTERNATIVE_AVAILABLE',
      severity: 'WATCH',
      title: 'Another onward option is available',
      what: 'FOG MODE found a later service that may suit you better.',
      why: 'Your current connection is at risk, and the alternative has a higher chance of working.',
      action: 'Open FOG MODE to compare the verified option with your current journey.',
      verified,
      estimated,
      dedupeKey: `${input.journeyId}:ALTERNATIVE:${current.risk}`,
    });
  }

  // 9. Data stale
  if (current.fogMode && current.fog.level !== 'CLEAR' && prevRisk != null && prevRisk !== 'UNKNOWN') {
    candidates.push({
      type: 'DATA_STALE',
      severity: 'WATCH',
      title: 'Your railway update is outdated',
      what: 'Your latest railway update is outdated. Your connection status may have changed.',
      why: `The newest railway update is ${Math.round(current.fog.oldestDataAgeMinutes ?? 0)} minutes old.`,
      action: 'Check official station displays or railway staff before you rely on this estimate.',
      verified: [],
      estimated,
      dedupeKey: `${input.journeyId}:STALE`,
    });
  }

  // Stale data must not create misleading urgency. When the assessment is in fog mode,
  // only confirmed facts (cancellation, platform change) and the DATA_STALE notice may be sent.
  // Risk escalation, delay and departure-change alerts from old data are suppressed.
  const staleDriven = new Set<AlertType>([
    'RISK_ESCALATED',
    'CONNECTION_BECAME_UNSAFE',
    'DELAY_INCREASE',
    'CONNECTING_DEPARTURE_CHANGED',
    'ALTERNATIVE_AVAILABLE',
  ]);
  const inFog = current.fogMode && (current.fog.level === 'HAZY' || current.fog.level === 'FOGGED');
  const usable = inFog ? candidates.filter((c) => !staleDriven.has(c.type)) : candidates;
  if (usable.length === 0) return null;

  // Keep only candidates at or above the passenger's minimum severity.
  // CRITICAL and CONNECTION_RECOVERED are always sent: recovery reduces worry and must reach the passenger.
  const allowed = usable.filter(
    (c) =>
      SEVERITY_RANK[c.severity] >= SEVERITY_RANK[prefs.minSeverity] ||
      c.severity === 'CRITICAL' ||
      c.type === 'CONNECTION_RECOVERED',
  );
  if (allowed.length === 0) return null;

  const nowMs = Date.parse(input.now);
  const fresh = allowed
    .filter((c) => {
      const cooldown = cooldownFor(c.severity, prefs);
      const recent = input.recentAlerts.some(
        (a) =>
          a.dedupeKey === c.dedupeKey &&
          nowMs - Date.parse(a.createdAt) < cooldown * 60_000,
      );
      return !recent;
    })
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);

  const chosen = fresh[0];
  if (!chosen) return null;

  if (prefs.quietHours) {
    const hour = input.localHour ?? new Date(nowMs).getUTCHours();
    if (inQuietHours(hour, prefs.quietHours) && chosen.severity !== 'CRITICAL') return null;
  }

  return {
    id: `${input.journeyId}-${nowMs}-${chosen.type}`,
    journeyId: input.journeyId,
    userId: input.userId,
    type: chosen.type,
    severity: chosen.severity,
    title: chosen.title,
    what: chosen.what,
    why: chosen.why,
    action: chosen.action,
    verified: chosen.verified,
    estimated: chosen.estimated,
    dedupeKey: chosen.dedupeKey,
    risk: current.risk,
    successProbability: current.successProbability,
    createdAt: new Date(nowMs).toISOString(),
  };
}

export { SEVERITY_FOR, SEVERITY_RANK, RISK_RANK };
