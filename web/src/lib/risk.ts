import type { RiskLevel } from './types';

export interface RiskMeta {
  label: string;
  short: string;
  tone: 'good' | 'info' | 'warn' | 'danger' | 'critical' | 'muted';
  color: string;
  chip: string;
  ring: string;
  blurb: string;
}

export const RISK_META: Record<RiskLevel, RiskMeta> = {
  SAFE: {
    label: 'Safe', short: 'SAFE', tone: 'good', color: '#34d399',
    chip: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200',
    ring: 'stroke-emerald-400',
    blurb: 'You have a comfortable margin. Keep monitoring.',
  },
  WATCH: {
    label: 'Watch', short: 'WATCH', tone: 'info', color: '#22d3ee',
    chip: 'border-cyan-400/30 bg-cyan-400/10 text-cyan-200',
    ring: 'stroke-cyan-400',
    blurb: 'The margin is getting tight. Stay alert.',
  },
  AT_RISK: {
    label: 'At risk', short: 'AT RISK', tone: 'warn', color: '#f59e0b',
    chip: 'border-amber-400/30 bg-amber-400/10 text-amber-200',
    ring: 'stroke-amber-400',
    blurb: 'Your connection may fail. Prepare another option.',
  },
  CRITICAL: {
    label: 'Critical', short: 'CRITICAL', tone: 'danger', color: '#fb7185',
    chip: 'border-rose-400/30 bg-rose-400/10 text-rose-200',
    ring: 'stroke-rose-400',
    blurb: 'Your connection is unlikely to work. Act now.',
  },
  MISSED: {
    label: 'Missed', short: 'MISSED', tone: 'critical', color: '#f43f5e',
    chip: 'border-rose-500/40 bg-rose-500/15 text-rose-100',
    ring: 'stroke-rose-500',
    blurb: 'This connection is not expected to work.',
  },
  UNKNOWN: {
    label: 'Unknown', short: 'UNKNOWN', tone: 'muted', color: '#94a3b8',
    chip: 'border-slate-400/30 bg-slate-400/10 text-slate-300',
    ring: 'stroke-slate-400',
    blurb: 'There is not enough reliable information to judge this connection.',
  },
};

export const SEVERITY_CHIP: Record<string, string> = {
  INFO: 'border-sky-400/30 bg-sky-400/10 text-sky-200',
  WATCH: 'border-cyan-400/30 bg-cyan-400/10 text-cyan-200',
  WARNING: 'border-amber-400/30 bg-amber-400/10 text-amber-200',
  CRITICAL: 'border-rose-400/40 bg-rose-500/15 text-rose-100',
};

export const VERIFICATION_CHIP: Record<string, string> = {
  verified: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200',
  estimated: 'border-amber-400/30 bg-amber-400/10 text-amber-200',
  unverified: 'border-slate-400/30 bg-slate-400/10 text-slate-300',
};

export function verificationLabel(v: string): string {
  if (v === 'verified') return 'Provider live';
  if (v === 'estimated') return 'Estimated by provider';
  return 'Timetable only';
}

export function confidenceLabel(score: number | null | undefined): string {
  if (score == null) return 'No data';
  if (score >= 80) return 'High';
  if (score >= 60) return 'Moderate';
  if (score >= 35) return 'Low';
  return 'Very low';
}

export function fogChip(level: string): string {
  if (level === 'BLIND') return 'border-rose-400/40 bg-rose-500/15 text-rose-100';
  if (level === 'FOGGED') return 'border-amber-400/40 bg-amber-500/15 text-amber-100';
  if (level === 'HAZY') return 'border-cyan-400/30 bg-cyan-400/10 text-cyan-100';
  return 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200';
}
