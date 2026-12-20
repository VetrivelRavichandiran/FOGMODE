/** Runtime configuration. All values come from environment variables or Secrets Manager. */
export interface AppConfig {
  tableName: string;
  /** Secrets Manager secret ID holding JSON { RAILRADAR_API_KEY }. Optional if RAILRADAR_API_KEY env is set. */
  providerSecretId: string | null;
  railradarApiKey: string | null;
  railradarBaseUrl: string;
  alertsTopicArn: string | null;
  eventBusName: string | null;
  /** Local development only. Never enabled in deployed stacks. */
  allowDevAuth: boolean;
  devAuthSecret: string;
  local: boolean;
  /** Max unique trains refreshed in one ingestion run. Protects provider quota. */
  maxTrainsPerRun: number;
  /** Minimum seconds between provider live refreshes for the same train. */
  liveRefreshSeconds: number;
  awsRegion: string;
  appBaseUrl: string | null;
  evaluationIntervalMinutes: number;
  /** Per-user request budget per minute for authenticated API calls. 0 disables the check. */
  apiUserRequestsPerMinute: number;
  /** Optional path to an authorised station transfer dataset (JSON). Never required. */
  stationTransferFile: string | null;
  /** Supabase project URL. When set with a service role key, SupabaseStore is used instead of DynamoDB. */
  supabaseUrl: string | null;
  /** Supabase service role key. Server only; never expose to the browser. */
  supabaseServiceRoleKey: string | null;
  /** Supabase Auth JWT secret, used to verify user access tokens. */
  supabaseJwtSecret: string | null;
  /** Resend API key. When set, alerts are emailed through the Resend HTTP API. */
  resendApiKey: string | null;
  /** SMTP settings for alert emails. Used when Resend is not configured. */
  smtp: {
    host: string | null;
    port: number;
    user: string | null;
    password: string | null;
    from: string | null;
    fromName: string | null;
    startTls: boolean;
    ssl: boolean;
    timeoutSeconds: number;
  };
  /** Comma-separated emails granted admin access. */
  adminEmails: string[];
  /** Allow /auth/* password endpoints. True automatically when ALLOW_DEV_AUTH=true. */
  allowPasswordAuth: boolean;
  /** Extra CORS origins (comma-separated in CORS_ORIGINS). */
  corsOrigins: string[];
  /** AI agent settings. */
  ai: {
    providerOrder: string[];
    maxRetries: number;
    maxToolRounds: number;
    requestTimeoutSeconds: number;
    circuitBreakerThreshold: number;
    circuitBreakerCooldownSeconds: number;
    openrouter: { apiKey: string | null; baseUrl: string; model: string };
    gemini: { apiKey: string | null; baseUrl: string; model: string };
    cloudflare: { accountId: string | null; apiToken: string | null; baseUrl: string; model: string };
  };
  /** Weather (OpenWeather) settings. */
  weather: {
    openWeatherApiKey: string | null;
    baseUrl: string;
  };
  /** Maps (Google) settings. */
  maps: {
    googleMapsApiKey: string | null;
  };
  /** Upstash Redis REST settings (optional cache). */
  redis: {
    url: string | null;
    token: string | null;
  };
  /** Require email verification for new accounts. */
  requireEmailVerification: boolean;
  verificationCodeTtlMinutes: number;
  verificationMaxAttempts: number;
  verificationResendSeconds: number;
  /** Rate limit per minute for API (alias, kept for clarity). */
  rateLimitPerMinute: number;
  /** Allow fallback to public (Open-Meteo/Nominatim/OSRM) endpoints. Dev-only; off in production. */
  allowPublicFallbacks: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const num = (v: string | undefined, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  const split = (v: string | undefined) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
  const normGeminiBase = (v: string | undefined) => {
    const d = 'https://generativelanguage.googleapis.com/v1beta';
    const raw = (v || '').trim();
    if (!raw) return d;
    const u = raw.replace(/\/+$/, '');
    if (/\/v1(beta|alpha)?$/i.test(u)) return u;
    return u + '/v1beta';
  };
  const normOpenRouterBase = (v: string | undefined) => {
    const d = 'https://openrouter.ai/api/v1';
    const raw = (v || '').trim();
    if (!raw) return d;
    const u = raw.replace(/\/+$/, '');
    if (/\/v1$/i.test(u)) return u;
    if (/\/api$/i.test(u)) return u + '/v1';
    return u + '/api/v1';
  };
  const validGeminiModel = (m: string | undefined, d: string) => {
    const s = (m || '').trim();
    if (!s) return d;
    if (/\s/.test(s)) return d;
    if (!/^[A-Za-z0-9._\-/:]+$/.test(s)) return d;
    return s;
  };
  const validOpenRouterModel = (m: string | undefined, d: string) => {
    const s = (m || '').trim();
    if (!s) return d;
    if (/\s/.test(s)) return d;
    if (!s.includes('/')) return d;
    if (!/^[A-Za-z0-9._\-/:]+$/.test(s)) return d;
    return s;
  };
  return {
    tableName: env.TABLE_NAME ?? 'fogmode-local',
    providerSecretId: env.PROVIDER_SECRET_ID || null,
    railradarApiKey: env.RAILRADAR_API_KEY || null,
    railradarBaseUrl: env.RAILRADAR_BASE_URL || 'https://api.railradar.in',
    alertsTopicArn: env.ALERTS_TOPIC_ARN || null,
    eventBusName: env.EVENT_BUS_NAME || null,
    allowDevAuth: env.ALLOW_DEV_AUTH === 'true',
    devAuthSecret: env.DEV_AUTH_SECRET || 'local-development-secret-not-for-production',
    local: env.FOGMODE_LOCAL === '1',
    maxTrainsPerRun: num(env.MAX_TRAINS_PER_RUN, 25),
    liveRefreshSeconds: num(env.LIVE_REFRESH_SECONDS, 90),
    awsRegion: env.AWS_REGION || 'ap-south-1',
    appBaseUrl: env.APP_BASE_URL || null,
    evaluationIntervalMinutes: num(env.EVALUATION_INTERVAL_MINUTES, 3),
    apiUserRequestsPerMinute: num(env.API_USER_REQUESTS_PER_MINUTE, 60),
    stationTransferFile: env.STATION_TRANSFER_FILE || null,
    supabaseUrl: (env.SUPABASE_URL || '').replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '') || null,
    supabaseServiceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || null,
    supabaseJwtSecret: env.SUPABASE_JWT_SECRET || null,
    resendApiKey: env.RESEND_API_KEY || null,
    smtp: {
      host: env.SMTP_HOST || null,
      port: num(env.SMTP_PORT, 587),
      user: env.SMTP_USER || null,
      password: env.SMTP_PASSWORD || null,
      from: env.SMTP_FROM || null,
      fromName: env.SMTP_FROM_NAME || null,
      startTls: env.SMTP_STARTTLS === 'true',
      ssl: env.SMTP_SSL === 'true',
      timeoutSeconds: num(env.SMTP_TIMEOUT_SECONDS, 30),
    },
    adminEmails: (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    allowPasswordAuth: env.ALLOW_PASSWORD_AUTH === 'true' || env.ALLOW_DEV_AUTH === 'true',
    corsOrigins: split(env.CORS_ORIGINS),
    ai: {
      providerOrder: split(env.AI_PROVIDER_ORDER).length ? split(env.AI_PROVIDER_ORDER) : ['openrouter', 'gemini', 'cloudflare'],
      maxRetries: num(env.AI_MAX_RETRIES, 2),
      maxToolRounds: num(env.AI_MAX_TOOL_ROUNDS, 4),
      requestTimeoutSeconds: num(env.AI_REQUEST_TIMEOUT_SECONDS, 30),
      circuitBreakerThreshold: num(env.AI_CIRCUIT_BREAKER_THRESHOLD, 3),
      circuitBreakerCooldownSeconds: num(env.AI_CIRCUIT_BREAKER_COOLDOWN_SECONDS, 60),
      openrouter: { apiKey: env.OPENROUTER_API_KEY || null, baseUrl: normOpenRouterBase(env.OPENROUTER_BASE_URL), model: validOpenRouterModel(env.OPENROUTER_MODEL, 'nvidia/nemotron-3.5-lightning:free') },
      gemini: { apiKey: env.GEMINI_API_KEY || null, baseUrl: normGeminiBase(env.GEMINI_BASE_URL), model: validGeminiModel(env.GEMINI_MODEL, 'gemini-3.5-flash-lite') },
      cloudflare: { accountId: env.CLOUDFLARE_ACCOUNT_ID || null, apiToken: env.CLOUDFLARE_API_TOKEN || null, baseUrl: (env.CLOUDFLARE_BASE_URL || '').trim() || 'https://api.cloudflare.com/client/v4', model: (env.CLOUDFLARE_MODEL || '').trim() || '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
    },
    weather: {
      openWeatherApiKey: env.OPENWEATHER_API_KEY || null,
      baseUrl: env.OPENWEATHER_BASE_URL || 'https://api.openweathermap.org/data/2.5',
    },
    maps: {
      googleMapsApiKey: env.GOOGLE_MAPS_API_KEY || null,
    },
    redis: {
      url: env.UPSTASH_REDIS_REST_URL || null,
      token: env.UPSTASH_REDIS_REST_TOKEN || null,
    },
    requireEmailVerification: env.REQUIRE_EMAIL_VERIFICATION === 'true',
    verificationCodeTtlMinutes: num(env.VERIFICATION_CODE_TTL_MINUTES, 10),
    verificationMaxAttempts: num(env.VERIFICATION_MAX_ATTEMPTS, 5),
    verificationResendSeconds: num(env.VERIFICATION_RESEND_SECONDS, 60),
    rateLimitPerMinute: num(env.RATE_LIMIT_PER_MINUTE, 60),
    allowPublicFallbacks: env.ALLOW_PUBLIC_FALLBACKS === 'true' || env.FOGMODE_LOCAL === '1',
  };
}