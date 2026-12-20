# FOG MODE — Real-Time Railway Connection Intelligence

**Never lose a connection in the fog.**

FOG MODE helps railway passengers make connecting trains. You add two trains (train A to an interchange, train B from that interchange). FOG MODE watches the connection, predicts the chance of catching train B with explicit uncertainty, explains what changed, and ranks real later alternatives before it is too late.

FOG MODE is built on AWS-native services (EventBridge, Lambda, DynamoDB, SNS, API Gateway, Cognito, CloudWatch, S3, CloudFront, Secrets Manager, SQS). Infrastructure is AWS CDK (TypeScript). The frontend is React + TypeScript + Vite + Tailwind + Framer Motion + Recharts + TanStack Query.

---

## Live data honesty

- **Live data only.** Every railway time comes from the configured provider (RailRadar) with its source, retrieval time and verification status. The system never invents a train, a delay or a platform.
- When no provider key is configured, railway endpoints answer `503 PROVIDER_NOT_CONFIGURED`. The app shows a clear notice.
- When the provider fails or rate-limits, the error is classified and the provider health record is updated. Cached timetable data keeps its timestamps and is marked old (fog). The engine widens uncertainty and lowers confidence.
- A **probability** (chance to catch the train) and **confidence** (quality of the data behind it) are separate numbers and are always shown separately.
- Alternatives come from the provider timetable. They are marked `estimated`/`unverified` unless live status was fetched for that train.

See [docs/PROVIDERS.md](docs/PROVIDERS.md) for provider contract, limits and licensing.

## Current status (verified vs not verified)

| Area | Status |
| --- | --- |
| Core engine, alerts, alternatives, snapshot builder, provider adapter | Implemented, 96 unit tests pass |
| Backend services, API, Lambda handlers, DynamoDB store | Implemented, 30 tests pass, esbuild bundles built |
| Frontend (14 screens) | Builds clean (`tsc` + `vite build`). Checked in a browser against the local API: landing, register, login, dashboard, new journey (provider error state), search, alerts, history, settings (save persisted), admin access denial, missing journey, 404. Journey screens with live data were not reached because the provider quota is exhausted. |
| AWS CDK stack | Typechecks and synthesizes (102 resources, `dev` stage). Default CORS/APP_BASE_URL now use the CloudFront URL. Optional SNS email subscriptions can be added with `ALERT_EMAIL` / `OPS_EMAIL`. **Not deployed.** |
| Real RailRadar calls | Adapter reached the real API. The available key returns HTTP 429 (monthly quota 500 used, `x-ratelimit-remaining-month: 0`). The error is classified as `PROVIDER_RATE_LIMITED`, the client does not retry an exhausted quota, and provider health goes `DOWN`. A successful live data response is **not** verified. |
| AWS deployment | **Not done.** No AWS credentials and no AWS CLI in this environment. |
| Supabase deployment (no AWS) | Implemented: Postgres store, Supabase Auth, standalone server, migration, docs. **Not yet verified against a live Supabase project** (no credentials in this environment). |

See [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) for the full status matrix (implemented, unit tested, integration tested, deployed, verified with live data).

**Deployment blockers**

1. **RailRadar API key with quota.** Set `RAILRADAR_API_KEY` in the Secrets Manager secret `fogmode-{stage}/providers` as `{"RAILRADAR_API_KEY":"..."}`. The key used during verification has no monthly quota left.
2. **AWS credentials and CDK bootstrap.** Required to deploy the stack (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

## Repository layout

```
FOGMODE/
  packages/core/        Pure domain: types, math, prediction engine, what-if, alerts,
                        alternatives ranking, snapshot builder, provider interface + RailRadar adapter
  services/backend/     Config, runtime, store (Memory/DynamoDB), rail service, journey service,
                        notifier (SNS), API handler, ingest/evaluate Lambdas, local dev server
  infra/                AWS CDK app and stack (FogModeStack-{dev|staging|prod})
  web/                  React frontend (Vite)
  docs/                 Architecture, API, database, prediction model, providers, environment,
                        deployment, security, runbook, testing
```

## Quick start (local, no AWS)

Requirements: Node.js 20+ and npm.

```bash
cd FOGMODE
npm install
npm run build -w @fogmode/core
npm run build -w @fogmode/backend      # esbuild Lambda bundles
npm run test                           # core 94 + backend 29 tests
npm run dev:api                        # http://127.0.0.1:8787 (memory store, dev auth)
npm run dev:web                        # http://127.0.0.1:5173
```

Local mode uses an in-memory store and local email/password auth (scrypt + HMAC token). It is enabled only when `ALLOW_DEV_AUTH=true` and is never used in the CDK stacks.

To use the real provider locally:

```bash
export RAILRADAR_API_KEY="your-key"
npm run dev:api
```

Without a key, railway endpoints return `503 PROVIDER_NOT_CONFIGURED` and the UI says the provider is not connected.

## Scripts (run from `FOGMODE/`)

| Command | What it does |
| --- | --- |
| `npm run test` | Runs core and backend test suites (vitest) |
| `npm run build -w @fogmode/core` | Compiles the shared package (`dist/`) |
| `npm run build -w @fogmode/backend` | Typecheck + bundles `dist/lambda/{api,ingest,evaluate}.mjs` |
| `npm run dev:api` | Local API server on 127.0.0.1:8787 |
| `npm run dev:web` | Vite dev server on 127.0.0.1:5173 |
| `npm run build -w @fogmode/web` | Typecheck + production frontend build (`web/dist`) |
| `npm run synth -w @fogmode/infra` | CDK synth (default stage `dev`) |
| `npm run deploy -w @fogmode/infra -- -c stage=dev` | CDK deploy (needs AWS credentials; needs `web/dist`) |

## How it works (short)

1. You search real stations and trains. FOG MODE previews the connection from the provider timetable and checks both trains stop at the interchange.
2. The journey is stored in DynamoDB. EventBridge schedule rules trigger the ingest and evaluate Lambdas.
3. Ingest fetches live status and schedules for relevant trains, with caching and rate-limit awareness.
4. The prediction engine builds normalised snapshots and computes `M = Departure_B − Arrival_A − Transfer`, `P(success) = Φ(μ/σ)`, plus separate data confidence and prediction confidence. Fog (old or missing data) widens σ and lowers confidence.
5. The alert engine sends at most one highest-severity alert per cycle (dedupe, cooldown, quiet hours, severity escalation). Alerts go to SNS when configured, else are stored with delivery `SKIPPED_NOT_CONFIGURED`.
6. When risk is high, the alternative engine asks the provider for later trains on the same interchange→destination leg and ranks them with the same engine.
7. The dashboard polls the API; the API re-evaluates a journey on read when its last evaluation is older than `LIVE_REFRESH_SECONDS`.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — system architecture and diagram
- [docs/API.md](docs/API.md) — REST API reference
- [docs/DATABASE.md](docs/DATABASE.md) — DynamoDB single-table design and access patterns
- [docs/PREDICTION_MODEL.md](docs/PREDICTION_MODEL.md) — mathematics, uncertainty, risk policy, fog
- [docs/PROVIDERS.md](docs/PROVIDERS.md) — provider interface, RailRadar adapter, limits, licensing
- [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) — environment variables for backend, web, infra
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — deployment guide for dev/staging/prod
- [docs/SECURITY.md](docs/SECURITY.md) — security model and controls
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — operational runbook, alarms and recovery
- [docs/TESTING.md](docs/TESTING.md) — test strategy and what is covered

## Disclaimer

Railway data comes from an independent third-party provider (RailRadar). It is not affiliated with or endorsed by Indian Railways, CRIS or IRCTC. FOG MODE is a decision aid, not a guarantee. Always check official station displays for critical decisions.
