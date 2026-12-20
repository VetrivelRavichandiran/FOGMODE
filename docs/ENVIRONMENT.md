# Environment Variables

## Env file structure

| File | Purpose | Loaded by | Fill with |
| --- | --- | --- | --- |
| `services/backend/.env` | Local API settings | `npm run dev:api` (dev server loader; shell values win) | `RAILRADAR_API_KEY` (only required key). Other local defaults are already filled. |
| `services/backend/.env.example` | Template for the above | — | Copy to `.env` on a new machine. |
| `web/.env.local` | Local frontend settings | Vite (`npm run dev:web` / build) | Nothing for local dev. For production use the stack outputs below. |
| `web/.env.example` | Frontend template | — | Copy to `.env.local` (local) or `.env.production` (build). |
| `infra/.env` | CDK deployment settings | CDK app (`bin/fogmode.ts` loader) | Optional: `CDK_ACCOUNT`, `CDK_REGION`, `FOGMODE_STAGE`, `ALERT_EMAIL`, `OPS_EMAIL`, `APP_BASE_URL`, `ALLOWED_ORIGINS`. |
| `infra/.env.example` | Template for the above | — | Copy to `.env` on a new machine. |

All `.env` files are in `.gitignore`. `.env.example` files are tracked. AWS credentials do **not** go in these files: use `aws configure`, `aws sso login --profile <name>` and `AWS_PROFILE`, or an instance role.

### What you must fill for a real-time working project

1. **Local live data (only one key):** `RAILRADAR_API_KEY` in `services/backend/.env`. The key must have remaining quota. The free plan is 500 requests per month; live monitoring needs a paid plan (Developer or higher). Without a key the app starts and shows an honest “provider setup needed” state.
2. **AWS deployment:** AWS credentials (CLI profile or SSO). Then fill `infra/.env` if needed: `CDK_ACCOUNT` (optional if your credentials already select the account), `CDK_REGION` (default `ap-south-1`), `ALERT_EMAIL` and `OPS_EMAIL` for SNS email alerts (both optional; confirm the subscription email).
3. **Provider key in AWS:** do not use `.env`. After deploy, put the key in Secrets Manager:
   ```bash
   aws secretsmanager put-secret-value --secret-id fogmode-dev/providers \
     --secret-string '{"RAILRADAR_API_KEY":"<your key>"}'
   ```
   Use `fogmode-staging/providers` or `fogmode-prod/providers` for those stages.
4. **Production frontend build:** create `web/.env.production` from the stack outputs:
   ```
   VITE_API_URL=<ApiUrl output>
   VITE_COGNITO_REGION=<AwsRegion output, e.g. ap-south-1>
   VITE_COGNITO_USER_POOL_CLIENT_ID=<UserPoolClientId output>
   ```
   These values are public. Never put secrets in `VITE_*` variables.
5. **Optional station intelligence:** `STATION_TRANSFER_FILE` in `services/backend/.env` points to an authorised station transfer JSON file. Without it, all base transfer times stay labelled as estimated.

## Backend (Lambda / local API)

| Variable | Required | Default | Used by | Description |
| --- | --- | --- | --- | --- |
| `TABLE_NAME` | AWS: yes | `fogmode-local` | api, ingest, evaluate | DynamoDB table name |
| `PROVIDER_SECRET_ID` | AWS: yes | — | api, ingest, evaluate | Secrets Manager secret id/name holding `{"RAILRADAR_API_KEY":"..."}` |
| `RAILRADAR_API_KEY` | Local only | — | local | Direct provider key for local dev. In AWS the key comes from Secrets Manager only |
| `RAILRADAR_BASE_URL` | no | `https://api.railradar.in` | all | Provider API base URL |
| `ALERTS_TOPIC_ARN` | AWS: yes | — | api, evaluate | SNS topic for passenger alerts. When unset, alerts are stored with `SKIPPED_NOT_CONFIGURED` |
| `EVENT_BUS_NAME` | AWS: yes | — | api, ingest, evaluate | EventBridge bus name. When unset (local), evaluations run inline |
| `ALLOW_DEV_AUTH` | no | `false` | api | Enables `/auth/register` and `/auth/login`. Set `true` for local dev only. Always `false` in CDK stacks. The local dev server forces it to `true` |
| `DEV_AUTH_SECRET` | local only | dev placeholder | api | HMAC secret for local dev tokens |
| `FOGMODE_LOCAL` | local only | — | runtime | `1` uses the in-memory store; the local dev server sets `local: true` in code |
| `MAX_TRAINS_PER_RUN` | no | `25` | ingest | Cap on unique trains refreshed per ingestion run (protects provider quota) |
| `LIVE_REFRESH_SECONDS` | no | `90` | api | Minimum age before an on-read re-evaluation happens |
| `EVALUATION_INTERVAL_MINUTES` | no | `3` | ingest | Moves `nextCheckAt` after each ingestion pass |
| `APP_BASE_URL` | production recommended | — | api | Allowed CORS origin for Lambda responses |
| `AWS_REGION` | AWS: yes | `ap-south-1` | all | AWS region |

`EVALUATION_INTERVAL_MINUTES` in Lambda env and `ingestionRateMinutes` in the stage config control the schedule. Both are `3` in the current stages. `LIVE_REFRESH_SECONDS` is 90 in AWS (config.ts) and 60 in the local dev server unless `LIVE_REFRESH_SECONDS` is set.

## Supabase (alternative to AWS)

When `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set, the backend uses Supabase Postgres instead of DynamoDB. When `SUPABASE_JWT_SECRET` is set, it verifies Supabase Auth tokens.

| Variable | Required | Used by | Description |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Supabase mode | backend | Project URL (for example `https://<ref>.supabase.co`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase mode | backend | Service role key (server only) |
| `SUPABASE_JWT_SECRET` | Supabase mode | backend | JWT secret from Project Settings -> API |
| `ADMIN_EMAILS` | no | backend | Comma-separated emails granted admin access |
| `ALLOW_PASSWORD_AUTH` | no | backend | Enables `/auth/*` password endpoints. Keep `true` for local dev; `false` with Supabase Auth |
| `HOST` | no | server | Bind address for `npm run start:api` (default `127.0.0.1`) |
| `VITE_SUPABASE_URL` | Supabase mode | web | Same as `SUPABASE_URL` |
| `VITE_SUPABASE_ANON_KEY` | Supabase mode | web | Supabase `anon` public key |

See `docs/SUPABASE.md` and `supabase/migrations/0001_fogmode.sql`.

## Frontend (`web/`, Vite build time)

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_URL` | `http://127.0.0.1:8787` | Base URL of the API |
| `VITE_COGNITO_REGION` | — | Cognito region (for example `ap-south-1`) |
| `VITE_COGNITO_USER_POOL_CLIENT_ID` | — | Cognito App Client id. When set, the app uses Cognito auth; when unset, local dev auth |

Only these public values go into the browser bundles. Never put secrets in `VITE_*` variables.

See `web/.env.example`.

## CDK context (`infra/`)

Pass with `-c key=value` or in `cdk.context.json`.

| Key | Default | Description |
| --- | --- | --- |
| `stage` | `dev` | `dev`, `staging` or `prod` |
| `allowedOrigins` | Stack CloudFront URL (`https://<distribution>.cloudfront.net`) | Comma-separated CORS origins for the HTTP API (for example `https://dxxxx.cloudfront.net`) |
| `appBaseUrl` | Stack CloudFront URL | Value for `APP_BASE_URL` on the API Lambda (allowed CORS origin in responses) |
| `alertEmail` | — | Optional email address subscribed to the passenger alerts SNS topic (confirmation email required) |
| `opsEmail` | — | Optional email address subscribed to the operations alarms SNS topic (confirmation email required) |
| `account`, `region` | from credentials / `ap-south-1` | Target account and region |

When running `node --import tsx bin/fogmode.ts synth` directly, use the environment variables `APP_BASE_URL`, `ALLOWED_ORIGINS`, `ALERT_EMAIL`, `OPS_EMAIL` instead of `-c` context.

## Stage configuration (`infra/lib/config.ts`)

| Setting | dev | staging | prod |
| --- | --- | --- | --- |
| Region | ap-south-1 | ap-south-1 | ap-south-1 |
| Data removed on stack delete | yes | yes | no |
| PITR | no | yes | yes |
| Cognito deletion protection | no | no | yes |
| Log retention | 14 days | 30 days | 90 days |
| Lambda memory / timeout | 512 MB / 30 s | 1024 MB / 45 s | 1024 MB / 45 s |
| Reserved concurrency (api / ingest / evaluate) | none / 2 / 5 | 20 / 4 / 10 | 50 / 8 / 20 |
| X-Ray tracing | off | on | on |
| Ingestion rate | 3 min | 3 min | 3 min |
| Max trains per run | 15 | 40 | 60 |
| Live refresh seconds | 90 | 90 | 90 |
| Per-user API requests per minute | 60 | 90 | 120 |
| Cognito MFA | optional | optional | optional |

## Runtime variables added in the final excellence pass

| Variable | Default | Description |
| --- | --- | --- |
| `API_USER_REQUESTS_PER_MINUTE` | `60` | Per-user request budget per minute for authenticated API calls. `0` disables the check. Also set from CDK stage config. |
| `STATION_TRANSFER_FILE` | unset | Optional path to an authorised station transfer dataset in JSON (`{ "source": "...", "stations": { "BPL": { "measuredWalkMinutes": 6, "walkingDistanceMetres": 450, "stepFree": true, "platformTransferMinutes": [{ "from": "3", "to": "7", "minutes": 5, "basis": "measured", "source": "..." }] } } }`). When unset or unreadable, all base transfer times stay labelled as estimated. Do not set a local path in AWS unless the file is present in the Lambda bundle. |
