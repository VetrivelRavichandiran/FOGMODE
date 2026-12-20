# Testing

## How to run

```bash
cd FOGMODE
npm run test
```

This runs the core suite (`packages/core`, vitest) and the backend suite (`services/backend`, vitest). Rebuild the core package before backend tests after any core edit: `npm run build -w @fogmode/core`.

Simplest complete check after changes:

```bash
npm run build -w @fogmode/core
npm run test
npm run build -w @fogmode/backend
npm run typecheck -w @fogmode/infra
npm run typecheck -w @fogmode/web
npm run build -w @fogmode/web
cd infra && env -u CDK_OUTDIR node --import tsx bin/fogmode.ts synth
```

## Results observed on 2026-12-20 (final engineering excellence pass)

- `@fogmode/core`: **176 tests pass** (7 files).
- `@fogmode/backend`: **35 tests pass** (1 file; integration-style through the API handler with a fake provider, `MemoryStore` and a recording notifier).
- Backend typecheck passes; Lambda bundles rebuilt (`services/backend/dist/lambda/{api,ingest,evaluate}.mjs`).
- Web `tsc --noEmit` and `vite build` pass.
- Infra `tsc --noEmit` passes; synth produces `FogModeStack-dev` with **102 resources**.
- Local API without a provider key: `/health` reports `configured: false`; `scripts/live-readiness-check.mjs` passes the 4 auth/isolation checks and fails the 7 provider checks with `503 PROVIDER_NOT_CONFIGURED` (exit 1).
- Vite dev server on `127.0.0.1:5173` returns HTTP 200.

## Core suite coverage (`packages/core/src/tests`)

| File | Focus |
| --- | --- |
| `engine.test.ts` | Baseline probability behaviour, confirmed outcomes, missing/stale data, fog mode, confidence separation, calibration sd, historical transfer, policy thresholds, determinism |
| `accuracy.test.ts` | Normal CDF reference values, Monte Carlo checks, monotonic arrival sigma (delay, lead time, not-started), cap limits, correlation variance formula and clamps, calibration bias correction and cap, missing-timestamp HAZY, monotonic confidence degradation with age, FOGGED SAFE downgrade, stale-after-departure UNKNOWN vs fresh MISSED, risk band consistency, factor/provenance presence |
| `transfer.test.ts` | Default policy estimates by complexity, measured walk minutes, walking distance conversion, measured platform-to-platform times and direction, invalid entries, accessibility states (no need, confirmed step-free, not step-free, unverified, unknown need), historical transfer, what-if extra time, consistency with full engine |
| `evaluation.test.ts` | JSONL parser errors, Brier/log loss/ECE/MCE by hand, AUC with ties, risk-band stats, confusion matrix, false-safe / false-critical / false-missed rates, error bias/MAE/RMSE/p90, alert precision/coverage, empty input, rounding bounds, immutability |
| `alert-lifecycle.test.ts` | Recovery always delivered, escalation across bands, dedupe keys, CRITICAL vs WARNING cooldown, one alert per cycle, FOGGED/HAZY urgency suppression, DATA_STALE notice, confirmed cancellation in fog, stale UNKNOWN no alert, disabled preferences, quiet hours |
| `whatif-alerts-alternatives.test.ts` | What-if isolation and bounds, original alert-engine cases, alternative ranking, rejection reasons, explanations |
| `providers-snapshot.test.ts` | HTTP retry/error classification, quota-exhausted 429 no-retry, RailRadar parsing, 422 handling, snapshot building |

## Backend suite coverage (`services/backend/src/tests/api.test.ts`)

| Area | What is tested |
| --- | --- |
| Health | `/health` shape; provider not configured returns honest `503 PROVIDER_NOT_CONFIGURED` |
| Auth (dev) | Register, login, wrong password, duplicate email, missing/invalid/expired/tampered token; dev routes disabled when `ALLOW_DEV_AUTH` is false |
| Preferences | Defaults, persistence, strict validation of severity, quiet hours, `enabled`, `cooldownMinutes` and `channels` (allowed list, de-duplication) |
| Railway proxy | Station/train search, schedule, live status, trains between; malformed train numbers rejected; provider failure mapping |
| Journey preview/creation | Timetable validation, errors, legs and dates, duplicate prevention, archiving and recreation, storage keys stripped |
| Access isolation | Other users get 404 on read, delete, what-if; empty own lists |
| Live monitoring | Evaluation on read, risk escalation, exactly one alert, dedupe, cancellation CRITICAL, failed SNS delivery recorded, provider outage recorded |
| Transfer intelligence | Authorised station metadata (measured walk, measured platform change, step-free false) and access need change the required interchange time; invalid access need rejected |
| What-if | Hypothetical result only; stored journey unchanged; clamping |
| Alternatives | Triggered at risk, ranking, honest empty/error messages |
| Alerts | Channel gating (in-app stored, SNS skipped when email/SMS disabled), preference suppression, quiet hours |
| Rate limiting | Per-user budget of 3/min in test: 3 requests pass, 4th returns 429 `RATE_LIMITED`, new minute resets |
| Admin / operations | Admin group required; ingestion refreshes trains and emits one event per train; evaluation fan-out deduplicates events; provider outage degrades to timetable-only honestly |

## Evaluation commands

```bash
npm run eval:simulated
```

Runs the clearly labelled simulated benchmark and prints the full report. See `docs/EVALUATION.md` for metric definitions and the honest limits of this data.

For real observations:

```bash
node scripts/evaluate-model.mjs path/to/observations.jsonl
```

The CLI exits 1 on invalid lines or when no record has a probability. Do not add live-quota tests to the default test run.

## Browser and local checks

On 2026-12-19 the passenger screens were checked by hand against the local API with a real RailRadar key returning 429: landing, register, sign out, sign in, dashboard, new journey form, search, alerts, history, settings (save verified via `/me`), admin denial, missing journey, 404. No Vite error overlay appeared; only expected 403/404 responses and React Router v7 future-flag warnings.

On 2026-12-20 the local API was started without a provider key and checked with `scripts/live-readiness-check.mjs` (auth/isolation checks pass; provider checks fail honestly with 503). The web production build passes and the Vite dev server serves HTTP 200. The new UI pieces (access need selector, transfer breakdown panel, skip link) were **not visually checked in a browser** in this pass. Check them live before release.

## Not covered

- A successful live RailRadar response (key quota exhausted).
- Real AWS runtime: DynamoDB, EventBridge, Lambda logs, SNS delivery, alarms, deployed cron.
- Real-world prediction accuracy and alert quality (no real historical observations yet).
- Screens with live journey data reached in a real browser in this pass.
