# Production Readiness Report — FOG MODE

Date: 2026-12-20
Scope: final engineering excellence audit and improvement pass on the existing FOG MODE implementation (prediction accuracy, transfer intelligence, alert lifecycle, real-time reliability, security, UX, final verification).

## Status categories

| Label | Meaning |
| --- | --- |
| **Implemented** | Code exists and is wired into the running app and stack. |
| **Unit tested** | Automated tests pass with fake providers, in-memory store and mocked HTTP. |
| **Integration tested** | Exercised through the real API handler and local dev server. External railway calls are not proven. |
| **Deployed** | Provisioned in AWS. **Nothing is deployed**: no AWS CLI and no AWS credentials exist in this environment. |
| **Verified with real external data** | Confirmed from successful live railway provider responses and real AWS runtime evidence. **Not achieved.** |

## Bottom line

FOG MODE is implemented and unit/integration tested in this pass (211 automated tests). The prediction engine, transfer model and alert rules are stronger and safer than before: correlation support, calibration bias correction, explicit measured/estimated/unavailable transfer provenance, accessibility handling, no SAFE label in FOGGED data, no MISSED confirmation from stale data, and no urgency alerts from fogged data.

It is **not yet operational for real passengers**. The same two external blockers remain:

1. The available RailRadar key has no remaining monthly quota (HTTP 429, `x-ratelimit-remaining-month: 0`, free plan 500/month).
2. No AWS credentials, AWS CLI or CDK bootstrap exist here.

No fabricated train data was used. No accuracy figure is claimed from simulated data. Real-world accuracy, deployment and live integration remain **unverified** until the evidence exists.

## Verification checklist

| Requirement | Status | Evidence / gap |
| --- | --- | --- |
| Prediction engine audit: arrival/departure uncertainty, correlation, calibration, false-safe/critical, stale confidence | **Implemented + unit tested** | `packages/core/src/engine.ts`, `transfer.ts`; 176 core tests. Not measured on real observations. |
| Mathematical tests | **Done** | `accuracy.test.ts`: normal CDF reference values, Monte Carlo checks, monotone uncertainty, correlation variance formula, calibration bias, fog behaviour and safety properties. |
| Evaluation framework from historical observations | **Implemented + unit tested; run on simulated data only** | `packages/core/src/evaluation.ts`, `scripts/evaluate-model.mjs`, `docs/EVALUATION.md`. 14 evaluation tests. Simulated run recorded below. **No real observations available.** |
| Calibration, prediction error, missed-connection classification measured | **Only on simulated data** | Simulated benchmark: Brier 0.0304, ECE 0.0419, AUC 0.9803, false-safe 0.000, false-critical 0.577, arrival MAE 6.22 min. Not real-world evidence. |
| Transfer intelligence: platform-to-platform, walking distance, complexity, accessibility, platform changes, unverified platforms, provenance | **Implemented + unit tested + API integration tested** | `transfer.ts`; `transferBreakdown` in every assessment; UI shows measured/estimated/unavailable chips; optional `STATION_TRANSFER_FILE` dataset; access need stored per journey. No authorised real station dataset is included. |
| Alert lifecycle: early, no duplicates, escalation, recovery, channels, stale safety | **Implemented + unit tested + API integration tested** | Recovery always delivered; fogged urgency suppressed; stale MISSED prevented; cancellation not duplicated as generic escalation; channels validated and gated. Alert quality metric implemented, **not measured on real outcomes**. |
| Real-time reliability review | **Audit done; code fixes tested; runtime unverified** | Consistent Dynamo reads, counter-based per-user rate limit, on-read evaluation time budget (8 s), provider timeout 8 s x 2 attempts, inline ingestion loop fixed, DLQs/alarms present in synth. EventBridge, SNS and Lambda limits are **not verified in AWS**. |
| Security audit and fixes | **Done for code and config; deployed runtime unverified** | Preference validation, storage-key stripping on legs, strict train-number validation, per-user API budget, consistent reads, CORS/APP_BASE_URL defaults, secret handling. Residual risks listed below. |
| Review all 14 screens and improve UX | **Partly verified** | Targeted improvements: accessibility select, transfer provenance panel, skip-to-content link, labelled navigation, explicit error button type, existing loading/empty/error states. All 14 screens exist. **UI changes were not visually checked in a browser this pass**; `tsc` and `vite build` pass, Vite serves the app (HTTP 200). |
| Run all tests and builds | **Done** | Core 176 passed, backend 35 passed, web typecheck/build pass, backend typecheck/bundles pass, infra typecheck/synth pass. |
| Inspect infrastructure synthesis | **Done** | `FogModeStack-dev`: 102 resources (unchanged); new `API_USER_REQUESTS_PER_MINUTE` env in Lambda functions. |
| Local application verification | **Partly done** | Local API started; auth smoke checks pass; provider endpoints return honest `503 PROVIDER_NOT_CONFIGURED` because no key was set; Vite returns 200. Full real-data flow blocked. |
| Update production-readiness report | **Done** | This file, `docs/PREDICTION_MODEL.md`, `docs/EVALUATION.md`, `docs/TESTING.md` updated. |
| Deploy and verify AWS | **Blocked** | No AWS CLI/credentials. Not deployed. |
| Live railway integration | **Blocked** | Provider key quota exhausted. Every railway endpoint returned 429 in the previous pass; this pass used no key and saw honest 503. |

## Defects found and fixed in this pass

1. **Missing provider timestamps could stay CLEAR.** `effectiveAge` returned exactly `staleWarnMinutes`, so fog did not start even though uncertainty was widened. Missing timestamps now force HAZY consistently.
2. **SAFE could be shown from FOGGED data.** A large nominal buffer plus stale data produced `SAFE` with low confidence. FOGGED data now caps the risk at `WATCH` (`FOGGED_DATA_NOT_SAFE`) and adds a factor.
3. **Stale data could confirm a missed connection.** When the connecting departure time had passed but the first train had no confirmed arrival, old data produced `MISSED` / CRITICAL. Stale data now returns `UNKNOWN` (`STALE_AFTER_DEPARTURE`); only fresh evidence confirms MISSED.
4. **Fogged data created urgency alerts.** Risk-escalation, delay, departure-change and alternative alerts are now suppressed in HAZY/FOGGED data; confirmed cancellations and a `DATA_STALE` notice remain.
5. **Recovery alerts were filtered out for WARNING/CRITICAL-only preferences.** `CONNECTION_RECOVERED` is now always allowed.
6. **Cancellation could emit a second generic escalation alert** under concurrent or first-sight evaluation if the cancellation key was deduped but the generic key was not. The generic escalation candidate is now suppressed when a specific cancellation alert exists.
7. **Calibration ignored systematic bias.** The engine now applies a bounded mean-error correction (`CALIBRATED_BIAS`) in addition to calibrated sigma.
8. **Transfer model could not use measured station data or accessibility.** Added measured walk time/distance, measured platform-to-platform times, step-free status, access-need penalties and full provenance components.
9. **DynamoDB reads were eventually consistent.** Journey ownership, alert dedupe and evaluation state now use strongly consistent reads.
10. **No per-user rate limit.** Added atomic per-user counter (`API_USER_REQUESTS_PER_MINUTE`, default 60; 60/90/120 by stage) and a 429 `RATE_LIMITED` response.
11. **Journey legs exposed storage keys** (`pk`, `sk`, GSI keys). Legs are now serialised like journeys and alerts.
12. **Preference input was weakly validated.** `channels`, `enabled` and `cooldownMinutes` now reject invalid values; channels are de-duplicated against the allowed list.
13. **One slow provider call could hold the API Lambda to timeout.** On-read evaluation now waits at most 8 s and returns the stored assessment with its timestamp; provider calls use 8 s timeout and 2 attempts.
14. **Ingestion inline loop stopped early** when no event was emitted. All due journeys are now evaluated.
15. **Malformed train numbers reached provider lookups.** Schedule/live routes now validate train numbers (`400 INVALID_INPUT`).

## Security review (current)

- **Authentication**: Cognito JWT via HTTP API authorizer in deployed stacks; dev auth only when `ALLOW_DEV_AUTH=true` (never in stacks). Local tokens are HMAC-signed with constant-time checks and 12 h expiry; passwords use scrypt.
- **Authorisation and isolation**: every business route requires a user. Journey/alert access checks `userId` and returns 404 to other users. `/admin/overview` requires `admin` group. Storage keys are stripped from all responses (journeys, legs, alerts).
- **Input validation**: body size limit 64 KB; strict station/train/date validation; preference enums; what-if bounds; per-user request budget.
- **Secrets**: provider key only from Secrets Manager in AWS; `/health` omits internal keys and error messages; logs do not print keys. The key was never printed in this pass.
- **CORS / transport**: production CORS limited to the CloudFront origin or configured origins; CloudFront TLS 1.2+; S3/SQS enforce SSL; API responses set `nosniff`, `no-referrer`, `no-store`.
- **Residual risks (documented, not hidden)**: no WAF or API Gateway stage throttling (per-user limiter runs in Lambda; account-level throttling should be added for public production); SNS is operator-level (every subscriber receives every alert; no per-user routing); Cognito MFA optional; AWS-managed encryption only; no access logging of admin actions; no automatic redelivery of a failed SNS publish (the alert stays in-app and SNS SDK retries internally).

## Reliability review (current)

- **Event ordering / duplicates**: evaluation deduplicates repeated train events in one batch; alert dedupe uses a conditional lock plus cooldown; where the evaluator runs on read and from EventBridge, the alert lock is the final guard.
- **Provider outages**: stale cache is returned with its original timestamp so fog mode applies; genuine absence of data yields UNKNOWN; no retries on quota exhaustion; bounded timeout and attempts.
- **DynamoDB**: single table, PAY_PER_REQUEST, PITR in non-dev, strong reads for state, atomic conditional write for dedupe locks and journey locks, atomic counter for rate limits.
- **Lambda limits**: 30–45 s timeout; on-read evaluation bounded to 8 s; ingestion capped by `MAX_TRAINS_PER_RUN`; reserved concurrency in staging/prod.
- **EventBridge / async failures**: rules target evaluate Lambda with retries and SQS DLQs; alarms exist for Lambda errors/throttles, DLQ depth, API 4xx/5xx, latency, DynamoDB throttles, SNS failures, provider failures and evaluation failures.
- **SNS failures**: notifier never throws into evaluation; delivery status (`PUBLISHED` / `FAILED` / `SKIPPED_*`) is stored on the alert; failure alarm exists. No automatic redelivery beyond SNS SDK retries.
- **Runtime verification gap**: none of the above AWS paths was executed in AWS in this pass (no credentials).

## UX review

All 14 screens exist: Landing, Login, Register, Dashboard, NewJourney, LiveJourney, RiskAnalysis (what-if), Alternatives, Search, Notifications (alerts), History, Settings, Admin, NotFound. Existing loading skeletons, empty states, error notices with retry and data-age indicators are present throughout.

Changes in this pass:
- New journey form: access need selector (`NONE` / step-free / assistance) with explanation; sent to the API and used by the transfer model.
- Live journey risk card: “How the interchange time is built” panel showing each component with measured / estimated / info-unavailable labels.
- Accessibility: skip-to-main-content link, labelled primary and mobile navigation, explicit `type="button"` on retry buttons (risk gauge and toggles already had ARIA roles/labels).
- Visual identity unchanged.

**Not checked visually this pass**: I did not open the browser to look at the changed screens. The web typecheck and production build pass, and the Vite dev server returns HTTP 200. Check the new journey form and the live journey transfer panel in a browser before release.

## Test and evaluation evidence (2026-12-20)

- `@fogmode/core`: **176 tests passed** (7 files).
- `@fogmode/backend`: **35 tests passed** (1 file).
- Backend `tsc --noEmit` and esbuild Lambda bundle pass; bundles rebuilt.
- Web `tsc --noEmit` and `vite build` pass (JavaScript 857.99 kB, 247.77 kB gzip).
- Infra `tsc --noEmit` and synth pass: `FogModeStack-dev`, 102 resources, 3 application Lambdas (+2 CDK bucket-deployment functions).
- Local API (no provider key): `/health` returns `configured: false`; `scripts/live-readiness-check.mjs` passes the 4 auth/isolation checks and fails the 7 provider checks with `503 PROVIDER_NOT_CONFIGURED` (exit 1). Vite dev server returns HTTP 200.
- Simulated evaluation run (NOT real accuracy): 1,500 records, Brier 0.0304, ECE 0.0419, AUC 0.9803, false-safe 0.000, false-critical 0.577, arrival MAE 6.22 min. Full table in `docs/EVALUATION.md`.

## How to unblock

### 1. Real railway data and accuracy evidence

```bash
cd FOGMODE
RAILRADAR_API_KEY="<key with quota>" npm run dev:api
node scripts/live-readiness-check.mjs     # exits 0 only when every railway endpoint returns 200
```

Then collect real historical observations in the JSONL format from `docs/EVALUATION.md` and run:

```bash
node scripts/evaluate-model.mjs path/to/real-observations.jsonl
```

Until this produces a report on real outcomes, do not claim measured accuracy.

### 2. AWS deployment

Install AWS CLI v2 and configure credentials, then:

```bash
cd FOGMODE
npx cdk bootstrap aws://<ACCOUNT_ID>/ap-south-1
cd infra
npx cdk deploy --app "npx tsx bin/fogmode.ts" -c stage=dev \
  -c alertEmail="you@example.com" -c opsEmail="ops@example.com"
```

Then put `{\"RAILRADAR_API_KEY\":\"<key>\"}` in the `fogmode-dev/providers` secret, rebuild and redeploy the web app with the stack outputs, confirm the SNS email subscription, and run the ten verification steps in `docs/DEPLOYMENT.md` §7. Record CloudWatch logs, DynamoDB items and the SNS delivery result before marking any AWS item verified. Configure API Gateway stage throttling or WAF before opening the API to the public.
