import type { AlertRecord, NotificationPreferences, RailwayProvider } from '@fogmode/core';
import type { AppConfig } from './config.js';
import type { AlertHistoryItem, JourneyRecord } from './domain.js';
import type { Store } from './data/store.js';

export interface Notifier {
  publish(args: { alert: AlertRecord; journey: JourneyRecord; preferences: NotificationPreferences }): Promise<{ status: 'PUBLISHED' | 'FAILED' | 'SKIPPED_NOT_CONFIGURED'; messageId?: string | null; error?: string | null }>;
}

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export function jsonLogger(prefix = 'fogmode'): Logger {
  const write = (level: string, message: string, fields?: Record<string, unknown>) => {
    const line = JSON.stringify({ level, logger: prefix, message, timestamp: new Date().toISOString(), ...(fields ?? {}) });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };
  return {
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}

/** Runtime dependencies passed to every service function (easy to fake in tests). */
export interface AppContext {
  config: AppConfig;
  store: Store;
  /** Test/local override. When null the provider is built from config (and Secrets Manager). */
  provider: RailwayProvider | null;
  notifier: Notifier | null;
  now: () => Date;
  logger: Logger;
  /** Cached secret lookup so one Lambda invocation resolves the API key at most once. */
  secretCache?: { railradarKey?: string | null };
  /** Test hook to avoid real EventBridge calls. */
  emitEvent?: (detailType: string, detail: Record<string, unknown>) => Promise<void>;
}

export type { AlertHistoryItem };
