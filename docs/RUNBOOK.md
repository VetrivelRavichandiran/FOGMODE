# Operational Runbook

## Dashboards and logs

- CloudWatch dashboard: `fogmode-{stage}-operations` (API requests/4xx/5xx, Lambda duration and errors, FOG MODE metrics, DynamoDB capacity, SNS delivered/failed, DLQ depth).
- Log groups: `/aws/lambda/fogmode-{stage}-api`, `-ingest`, `-evaluate` (JSON lines; search by `"message"` or `journeyId`).
- Custom metrics (namespace `FOGMODE`): `ProviderCallFailures`, `JourneyEvaluationFailures`, `AlertsCreated`.

## Alarms (13)

| Alarm (name pattern) | Triggers when | First checks |
| --- | --- | --- |
| `api-5xx-alarm` | API Gateway 5xx >= 5 in 5 min | Lambda errors, provider failures, recent deploy |
| `api-4xx-spike-alarm` | 4xx >= 200 in 5 min, 2 periods | Abuse, broken client, expired tokens |
| `api-lambda-errors-alarm` | API Lambda errors >= 3 in 5 min | Log group stack traces |
| `api-latency-alarm` | API p95 > 5 s for 3 periods | Provider latency, DynamoDB throttles, large journey list |
| `ingest-lambda-errors-alarm` | Ingest errors >= 1 in 10 min | Provider errors, bad event payload |
| `evaluate-lambda-errors-alarm` | Evaluate errors >= 2 in 10 min | Exceptions, permissions, timeouts |
| `evaluate-throttle-alarm` | Evaluate throttles >= 1 | Reserved concurrency too low, burst of events |
| `evaluate-dlq-alarm` | `evaluation-dlq` not empty | Read the message, fix cause, replay |
| `ingest-dlq-alarm` | `ingestion-dlq` not empty | Same |
| `dynamo-throttle-alarm` | DynamoDB throttled requests >= 1 | Hot partition, on-demand limits |
| `sns-failure-alarm` | SNS delivery failures >= 1 | Topic policy, confirmed subscriptions, endpoint |
| `provider-failure-alarm` | `FOGMODE/ProviderCallFailures` >= 5 in 5 min, 2 periods | Provider status, key quota, `/health` output |
| `evaluation-failure-alarm` | `FOGMODE/JourneyEvaluationFailures` >= 3 in 10 min | Provider availability, Secrets Manager access |

All alarms notify the `fogmode-{stage}-ops-alarms` SNS topic. Subscribe the on-call address to it.

## Scenario guides

### Provider down or rate limited (429)
Symptoms: `/health` shows `status: DOWN`, `lastErrorKind: RATE_LIMITED` or `UPSTREAM_*`; API returns `429 PROVIDER_RATE_LIMITED` or `503`; landing page says "Railway data provider is unavailable"; journeys show fog/unknown risk.

Actions:
1. Check `GET /health` and the latest `PROVIDER#railradar/HEALTH` item.
2. If `RATE_LIMITED`: check the provider plan quota (free: 30/min, 500/month). Raise the plan or rotate to a key with quota. Do not bypass the limit with more retries.
3. If `AUTH_FAILED`: update the secret:
   ```bash
   aws secretsmanager put-secret-value --secret-id fogmode-{stage}/providers \
     --secret-string '{"RAILRADAR_API_KEY":"<new-key>"}'
   ```
4. Journeys keep their cached timetable and old snapshots; the engine widens uncertainty and marks risk UNKNOWN after the stale limit. No data is invented.

### Missing or empty alerts
1. Check `GET /alerts` for the user and the journey's `recentAlerts`.
2. Check the alert `delivery` field: `SKIPPED_NOT_CONFIGURED` means `ALERTS_TOPIC_ARN` is unset (local); `FAILED` means SNS rejected the publish.
3. Confirm a subscription exists and is confirmed on `fogmode-{stage}-alerts`.
4. Check dedupe/cooldown: `ALERTDEDUPE#{journeyId}#{type}` suppresses repeats inside the cooldown and quiet hours delay non-critical alerts.

### Evaluation Lambda failures / DLQ
1. Read messages from `fogmode-{stage}-evaluation-dlq` (messages include the event detail).
2. Find the error in `/aws/lambda/fogmode-{stage}-evaluate`.
3. Common causes: missing secret permission, provider outage, malformed legacy record.
4. Replay: send the event back to the bus with source `fogmode.journeys` and the original detail type, or call the journey refresh route (`POST /journeys/{id}/refresh`) after the cause is fixed.

### Stale data / fog warnings
- Data older than 15 min is `FOGGING`; 45 min `FOGGED` (confidence capped at 45); 120 min `UNKNOWN`.
- If many journeys are FOGGED, check whether ingest is running (schedule rule enabled, ingest logs, `MAX_TRAINS_PER_RUN` budget too small for the user count).
- Raise `MAX_TRAINS_PER_RUN` only together with provider quota; otherwise more trains wait in the budget queue.

### API latency
1. Check the API Lambda p95 and provider latency in `/health` (`lastLatencyMs`).
2. If provider latency is high, check `LIVE_REFRESH_SECONDS`: a longer window reduces provider calls on read.
3. Check DynamoDB throttles. On-demand tables can briefly throttle on hot partitions; retry with backoff.

### Token / sign-in problems
- Invalid or expired token → `401 UNAUTHENTICATED`. The frontend refreshes tokens with the refresh token; if the refresh token is invalid, the user signs in again.
- Admin page says access required → the user is not in the Cognito `admin` group.

### Local development issues
- `503 PROVIDER_NOT_CONFIGURED`: set `RAILRADAR_API_KEY` in the shell before `npm run dev:api`, or leave it unset to test the honest no-data state.
- CORS errors: the local dev server allows the request origin; use `http://127.0.0.1:5173` (not `localhost`) so the token/session and CORS origin stay consistent.
- Login fails after restarting the API: the memory store is empty, register again.

## Maintenance

- Rotate the provider key in Secrets Manager.
- Review CloudWatch alarms and DLQ depth weekly.
- Trim log retention only with cost review; keep at least 14 days for incident analysis.
- Re-run `npm run test` and `npm run synth -w @fogmode/infra` before each deploy.

## Cost control

- Keep polling intervals as configured; lowering `liveRefreshSeconds` or the ingestion rate increases provider calls and Lambda invocations.
- DynamoDB is on-demand; the largest cost at scale is provider quota and SNS messages.
- CloudFront/S3 assets are small; enable only the price class you need.
