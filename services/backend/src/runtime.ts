import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { AppContext, Logger, Notifier } from './context.js';
import { jsonLogger } from './context.js';
import { loadConfig, type AppConfig } from './config.js';
import { DynamoStore } from './data/dynamo.js';
import { MemoryStore, type Store } from './data/store.js';
import { SupabaseStore } from './data/supabase.js';

export interface RuntimeOverrides {
  config?: Partial<AppConfig>;
  store?: Store;
  notifier?: Notifier | null;
  provider?: AppContext['provider'];
  now?: () => Date;
  logger?: Logger;
}

export function createRuntime(env: NodeJS.ProcessEnv = process.env, overrides: RuntimeOverrides = {}): AppContext {
  const config: AppConfig = { ...loadConfig(env), ...(overrides.config ?? {}) };
  const store: Store = overrides.store ?? (
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? new SupabaseStore(config.supabaseUrl, config.supabaseServiceRoleKey)
      : config.local
        ? new MemoryStore()
        : new DynamoStore(config.tableName)
  );
  const ctx: AppContext = {
    config,
    store,
    provider: overrides.provider ?? null,
    notifier: overrides.notifier ?? null,
    now: overrides.now ?? (() => new Date()),
    logger: overrides.logger ?? jsonLogger(),
    secretCache: {},
  };
  // In AWS (EVENT_BUS_NAME set), domain events go to the FOG MODE EventBridge bus.
  // Local mode leaves emitEvent unset so the API and ingest Lambda evaluate inline.
  if (config.eventBusName) {
    const busName = config.eventBusName;
    const client = new EventBridgeClient({ region: config.awsRegion });
    ctx.emitEvent = async (detailType, detail) => {
      await client.send(
        new PutEventsCommand({
          Entries: [{ EventBusName: busName, Source: 'fogmode.journeys', DetailType: detailType, Detail: JSON.stringify(detail), Time: ctx.now() }],
        }),
      );
    };
  }
  return ctx;
}
