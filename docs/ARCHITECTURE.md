# Architecture

FOG MODE is a serverless, event-driven application on AWS. One CDK stack per stage (`FogModeStack-dev`, `FogModeStack-staging`, `FogModeStack-prod`).

## Diagram

```mermaid
flowchart LR
  subgraph Passenger
    Browser["React SPA"]
  end

  subgraph Edge
    CF["CloudFront + OAC"]
    S3["S3 (private bucket)"]
  end

  subgraph Auth
    Cognito["Cognito User Pool<br/>App Client + admin group"]
  end

  subgraph API["API plane"]
    HTTP["API Gateway HTTP API<br/>JWT authorizer"]
    ApiFn["Lambda: api"]
  end

  subgraph Events["Event plane"]
    Bus["EventBridge bus fogmode-{stage}"]
    Sched["EventBridge rule<br/>ingestion-schedule (rate)"]
    IngestFn["Lambda: ingest"]
    EvalFn["Lambda: evaluate"]
    DLQ["SQS: evaluation-dlq"]
    IDLQ["SQS: ingestion-dlq"]
  end

  subgraph Data
    DDB[("DynamoDB single table<br/>pk/sk + GSI1/2/3 + TTL")]
    Secret["Secrets Manager<br/>fogmode-{stage}/providers"]
  end

  subgraph Notify
    SNS["SNS topic: alerts"]
    OpsSNS["SNS topic: ops-alarms"]
  end

  subgraph Extern
    RR["RailRadar API<br/>(independent provider)"]
  end

  subgraph Ops
    CW["CloudWatch<br/>logs, metric filters, alarms, dashboard"]
  end

  Browser --> CF --> S3
  Browser -->|"sign up / sign in"| Cognito
  Browser -->|"Bearer JWT / poll"| HTTP --> ApiFn
  ApiFn --> DDB
  ApiFn --> Secret
  ApiFn --> RR
  ApiFn -->|"JourneyCreated"| Bus
  Sched -->|invoke| IngestFn
  Bus -->|"JourneyCreated / TrainUpdateIngested"| EvalFn
  IngestFn --> RR
  IngestFn --> DDB
  IngestFn -->|"TrainUpdateIngested"| Bus
  EvalFn --> DDB
  EvalFn --> Secret
  EvalFn --> RR
  EvalFn --> SNS
  IngestFn -. onFailure .-> IDLQ
  EvalFn -. onFailure .-> DLQ
  ApiFn --> CW
  IngestFn --> CW
  EvalFn --> CW
  OpsSNS --> CW
  CW --> OpsSNS
```

## Components

### Frontend (`web/`)
- React, TypeScript, Vite, Tailwind CSS, Framer Motion, Recharts, React Router, TanStack Query.
- Screens: landing, register, login, dashboard, journey creation, train search, station search (inside search and journey creation), live journey monitoring, connection-risk analysis (what-if), alternatives, notifications, history, settings, admin operations, not-found.
- Auth: in AWS it uses the Cognito REST API (`USER_PASSWORD_AUTH`, tokens kept in `sessionStorage`, refresh token). In local dev it uses `/auth/register` and `/auth/login` (only when `ALLOW_DEV_AUTH=true`).
- Real-time updates: TanStack Query polls the live journey (15 s). The backend re-evaluates a journey on read when its last evaluation is older than `LIVE_REFRESH_SECONDS`.
- The browser bundle contains no AWS credentials and no provider keys. Only `VITE_API_URL`, `VITE_COGNITO_REGION`, `VITE_COGNITO_USER_POOL_CLIENT_ID` are public.

### Shared domain (`packages/core/`)
Pure TypeScript, no AWS SDK:
- `types.ts` — normalised railway model (`TrainSnapshot`, `ConnectionAssessment`, `AlertDecision`, etc.).
- `math.ts` — erf, normal CDF, P(non-negative), sampling helpers.
- `engine.ts` — connection intelligence engine, policy, risk thresholds, data confidence, fog.
- `whatif.ts` — hypothetical scenarios without changing journey state.
- `alerts.ts` — pure alert decision (one alert per cycle, dedupe, cooldown, quiet hours, escalation).
- `alternatives.ts` — alternative ranking with the same engine.
- `snapshot.ts` — builds `TrainSnapshot` from provider schedule + live status with provenance timestamps.
- `providers/` — `RailwayProvider` interface, HTTP helper (timeout, retry, error classification), `RailRadarProvider` adapter.

### Backend (`services/backend/`)
- `lambdas/api.ts` — HTTP API handler (routing, auth, validation, CORS, serialisation).
- `lambdas/ingest.ts` — scheduled ingestion: finds due active journeys, refreshes live status for each unique train, emits `TrainUpdateIngested`. Evaluates inline only in local mode (no bus).
- `lambdas/evaluate.ts` — handles `JourneyCreated` (evaluates that journey) and `TrainUpdateIngested` (evaluates all journeys that watch the train), computes alerts and alternatives, stores predictions and alerts, publishes SNS.
- `services/rail.ts` — provider resolution (env or Secrets Manager), health tracking, caching, error mapping.
- `services/journey.ts` — preview, create, evaluate, what-if, alternatives, due journeys.
- `services/notifier.ts` — SNS publish + alert message.
- `runtime.ts` — builds the `AppContext`; when `EVENT_BUS_NAME` is set it wires `emitEvent` to EventBridge `PutEvents`.
- `data/dynamo.ts` / `data/store.ts` — `Store` interface, `DynamoStore`, `MemoryStore` (local only).
- `local/dev-server.ts` — runs the same API handler on 127.0.0.1 with the memory store.
- Bundles: `scripts/build.mjs` (esbuild) writes `dist/lambda/{api,ingest,evaluate}.mjs`.

### Infrastructure (`infra/`)
`lib/fogmode-stack.ts` defines (dev stage, 102 resources synthesized):

| Area | Resources |
| --- | --- |
| Data | DynamoDB table (`pk`/`sk`, TTL attribute `ttl`, GSI1/GSI2/GSI3 with `<gsi>pk`/`<gsi>sk`, PAY_PER_REQUEST, PITR in staging/prod, retained in prod, destroyed in dev) |
| Secrets | Secrets Manager secret `fogmode-{stage}/providers` (empty placeholder; the deployer sets the value) |
| Notifications | SNS topic for alerts, SNS topic for ops alarms |
| Queues | SQS `evaluation-dlq`, SQS `ingestion-dlq` (14-day retention, SSL enforced) |
| Auth | Cognito User Pool (email sign-in, password policy, optional MFA), App Client (`USER_PASSWORD_AUTH` + SRP, 1 h access/ID tokens, 30-day refresh, token revocation), `admin` group |
| Events | EventBridge bus; `ingestion-schedule` rule (rate) → ingest Lambda; `train-update-rule` (`TrainUpdateIngested`, source `fogmode.journeys`) → evaluate Lambda; `journey-created-rule` (`JourneyCreated`) → evaluate Lambda |
| Compute | 3 ARM64 Node.js 24 Lambdas (`api`, `ingest`, `evaluate`), explicit log groups with retention, reserved concurrency, async invoke retries (2) with DLQ |
| API | HTTP API with CORS preflight, JWT authorizer (Cognito), stage throttling, 18 routes |
| Web | Private S3 bucket, CloudFront distribution with OAC, SPA fallback (403/404 → `/index.html`), BucketDeployment from `web/dist` |
| Observability | CloudWatch metric filters, 13 alarms, dashboard |

IAM: each Lambda can read/write the table and read the provider secret. Only the evaluate Lambda can publish to the alerts SNS topic. API and ingest Lambdas can put events on the bus. The Lambdas can send to their DLQs.

## Event flows

### Journey creation
1. `POST /journeys/preview` — the API loads schedules for both trains, validates the connection and returns timetable details. Nothing is stored.
2. `POST /journeys` — the API re-validates, stores Journey + legs + watches, then publishes `JourneyCreated` to the bus and waits for the publish.
3. The `JourneyCreated` rule invokes the evaluate Lambda, which runs the first assessment. In local mode (no bus), the API starts the evaluation in memory.

### Scheduled monitoring
1. The `ingestion-schedule` rule invokes the ingest Lambda every `ingestionRateMinutes` (3 min in all stages).
2. Ingest loads due ACTIVE journeys (GSI2), moves `nextCheckAt` forward, collects unique watched trains, and fetches live status for each through the provider (bounded by `MAX_TRAINS_PER_RUN`).
3. Ingest publishes one `TrainUpdateIngested` event per refreshed train (also when refresh failed, so the journey is re-evaluated with ageing data).
4. The `train-update-rule` invokes the evaluate Lambda. It finds journeys watching the train (GSI3), evaluates each, stores a prediction, refreshes alternatives when risk is high, decides on one alert and publishes to SNS if due.

### Read path
- `GET /journeys/{id}` — if the journey is ACTIVE and the last evaluation is older than `LIVE_REFRESH_SECONDS` (90 s in AWS), the API re-evaluates it before answering. The UI polls this route every 15 s.

## Failure behaviour

| Failure | Behaviour |
| --- | --- |
| No provider key | `503 PROVIDER_NOT_CONFIGURED`; health `NOT_CONFIGURED`; UI says the provider is not connected |
| Provider 429 | classified `PROVIDER_RATE_LIMITED`; health `DOWN`; retry honours `Retry-After`; a monthly quota 429 is not retried indefinitely |
| Provider timeout / 5xx | classified `TIMEOUT` / `UPSTREAM_UNAVAILABLE` / `UPSTREAM_5XX`, bounded retries, health updated |
| Provider auth failure | classified `PROVIDER_AUTH_FAILED`; health `DOWN` |
| Old live data | engine widens σ and caps confidence (FOGGED); UI shows a stale-data banner with the data age |
| Missing live status | timetable-only snapshot marked `estimated` / `unverified`; lower data confidence |
| SNS not configured (local) | alert stored with delivery `SKIPPED_NOT_CONFIGURED` |
| SNS publish failure | alert stored with delivery `FAILED`; SNS failure alarm fires |
| Duplicate or out-of-order events | evaluation uses stored snapshots and is safe to repeat; alerts are deduplicated with `ALERTDEDUPE#` and cooldown |
| Lambda async failure | EventBridge/Lambda retries, then the event goes to the SQS DLQ for replay |

## Technology decisions

- **Single DynamoDB table** with generic GSI keys: low cost, predictable access patterns, no scans on hot paths (see DATABASE.md).
- **HTTP API (API Gateway v2)**: cheaper and simpler than the REST API; JWT authorizer on all non-public routes.
- **Node.js Lambdas bundled with esbuild**: small bundles, AWS SDK v3 from the runtime.
- **Polling instead of WebSockets**: the backend re-evaluates on read, so a 15 s poll gives fresh data without a persistent connection layer. A WebSocket API is a possible extension; it is not implemented.
- **CORS `*` by default**: auth uses bearer tokens and no cookies. Set the CDK context `allowedOrigins` to restrict. API Gateway answers preflight in AWS; the handler also answers OPTIONS for local use.
- **Step Functions**: not used. The workflow is a short scheduled chain (ingest → event → evaluate) that EventBridge and Lambda handle with retries and DLQs. Step Functions would add cost without a need for long-running orchestration.

## Supabase variant (no AWS account)

Use this variant when you do not have an AWS account. Supabase provides Postgres, Auth, Realtime and (optionally) Storage. The backend runs as one Node.js process (see `services/backend/src/server.ts`) instead of Lambda/EventBridge.

```mermaid
flowchart LR
  subgraph Passenger
    Browser["React SPA"]
  end

  subgraph Supabase
    SBAuth["Supabase Auth (email + password, JWT)"]
    SBDB[("Postgres: fogmode_items, fogmode_counters")]
    SBRT["Supabase Realtime (optional push)"]
    SBVault["Supabase Vault (secrets)"]
  end

  subgraph Server["Node.js server (npm run start:api)"]
    API["Express-free HTTP handler (same api.ts)"]
    Tick["In-process scheduler (60 s)"]
    Store["SupabaseStore (PostgREST)"]
  end

  subgraph Extern
    RR["RailRadar API"]
  end

  Browser -->|sign up / sign in| SBAuth
  Browser -->|Bearer JWT / poll| API
  API --> Store --> SBDB
  API --> RR
  Tick --> API
  API -. optional .-> SBRT
  API -. secrets .-> SBVault
```

### Component mapping (AWS -> Supabase)

| AWS (original) | Supabase variant |
| --- | --- |
| Cognito User Pool | Supabase Auth (email + password, HS256 JWT) |
| DynamoDB single table | Postgres table `fogmode_items` (same pk/sk/gsi shape) + `fogmode_counters` |
| Lambda api/ingest/evaluate | One Node.js process running the same handler |
| EventBridge schedule | In-process `setInterval` (60 s) in `server.ts`; for 24/7 use pm2/systemd or Supabase cron (pg_cron + pg_net) |
| Secrets Manager | `.env` on the server, or Supabase Vault in production |
| SNS alerts | Stored in-app; add an email provider (Resend/SendGrid) for delivery |
| CloudFront + S3 | Any static host (Vercel, Netlify, Cloudflare Pages, or Supabase Storage) |

### Runtime selection

`createRuntime()` in `services/backend/src/runtime.ts` picks the store automatically:

- `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` set -> `SupabaseStore` (Postgres).
- `FOGMODE_LOCAL=1` -> `MemoryStore` (tests/local dev).
- otherwise -> `DynamoStore` (AWS).

Auth is picked the same way: `SUPABASE_JWT_SECRET` set -> Supabase Auth tokens; `ALLOW_DEV_AUTH=true` -> local dev tokens; otherwise Cognito (AWS).

### Where to put keys

- Backend secrets (server only, never in the browser):
  - `services/backend/.env`: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, `RAILRADAR_API_KEY`, `APP_BASE_URL`, `ADMIN_EMAILS`.
  - In production, prefer Supabase Vault or the host's secret store; keep `.env` out of git.
- Frontend public values (build time):
  - `web/.env.local` (dev) or `web/.env.production` (build): `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
  - Never put `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` or `RAILRADAR_API_KEY` in `VITE_*` variables.

### Operations in this variant

- Run the server under a process manager (pm2, systemd, Docker) for 24/7 operation.
- Back up Postgres with Supabase's automatic backups (Pro plan) or `pg_dump`.
- Alerts are stored and shown in the app; email/push delivery needs an added provider.
- Real-time updates use 15 s polling by default; Supabase Realtime can replace polling for lower latency.
