# API Reference

Base URL: the API Gateway HTTP API URL for the stage (CDK output `ApiUrl`), or `http://127.0.0.1:8787` locally.

- Auth: `Authorization: Bearer <access token>` (Cognito JWT in AWS; dev token locally). Only `GET /health` and the local-only `/auth/*` routes are public.
- Content type: `application/json`. Error shape: `{ "error": { "code": "...", "message": "...", ...details } }`.
- Times: ISO-8601 UTC. Dates: `YYYY-MM-DD` (IST calendar day).
- All journey/alert queries are scoped to the authenticated user (`sub`). Access to another user's journey returns `404`.

## Error codes

| HTTP | code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_INPUT`, `INVALID_QUERY`, `INVALID_DATE` | Request failed validation |
| 401 | `UNAUTHENTICATED` | Missing or invalid token |
| 403 | `FORBIDDEN` | Not allowed (for example not in `admin` group) |
| 404 | `NOT_FOUND`, `TRAIN_NOT_FOUND` | Resource or train does not exist |
| 409 | `JOURNEY_EXISTS`, `EMAIL_TAKEN` | Conflict |
| 422 | `CONNECTION_INVALID` | Both trains do not stop at the interchange in order, or the connection is not in the timetable |
| 429 | `PROVIDER_RATE_LIMITED` | Railway data provider rate limit hit |
| 503 | `PROVIDER_NOT_CONFIGURED`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_5XX`, `PROVIDER_AUTH_FAILED`, `INVALID_PROVIDER_RESPONSE` | Railway data not available (honest failure; no invented data) |

## Routes

### Public

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Returns `{ status, service, time, provider: { configured, provider, health: { status, lastSuccessAt, lastFailureAt, lastErrorKind, lastLatencyMs, consecutiveFailures } } }`. `status` is `OK`, `DEGRADED`, `DOWN` or `NOT_CONFIGURED`. Internal keys are not exposed. |
| POST | `/auth/register` | Local dev only (`ALLOW_DEV_AUTH=true`). Body `{ email, password }`. Creates a local user. |
| POST | `/auth/login` | Local dev only. Body `{ email, password }`. Returns `{ token, user }`. |

In AWS, sign-up and sign-in use Cognito directly (see SECURITY.md). These two routes are not deployed.

### Account

| Method | Path | Description |
| --- | --- | --- |
| GET | `/me` | Returns `{ user: { id, email, createdAt }, preferences }`. Creates the user profile on first call. |
| PUT | `/me/preferences` | Patch `enabled`, `minSeverity`, `quietHours`, `cooldownMinutes`, `channels`. Returns `{ preferences }`. |

`preferences` shape:
```json
{
  "enabled": true,
  "minSeverity": "WATCH",
  "quietHours": { "enabled": false, "start": "22:00", "end": "07:00" },
  "cooldownMinutes": 45,
  "channels": ["push"]
}
```
(`channels` declares the user's intended channels; delivery currently uses SNS.)

### Railway data (provider-backed)

| Method | Path | Query | Description |
| --- | --- | --- | --- |
| GET | `/rail/stations` | `q` (min 2 chars), `limit` 1–25 | Station search |
| GET | `/rail/trains` | `q` (min 2 chars), `limit` 1–25 | Train search by number or name |
| GET | `/rail/trains/{number}/schedule` | — | Full timetable with per-stop day offsets, arrival/departure, platform if present |
| GET | `/rail/trains/{number}/live` | `date` (default today IST), `force=1` | Live running status for the run that starts on `date` |
| GET | `/rail/trains/between` | `from`, `to`, `date` | Alternative services between two stations on a date |

### Journeys

| Method | Path | Description |
| --- | --- | --- |
| POST | `/journeys/preview` | Validates a connection and returns real timetable details. Saves nothing. |
| POST | `/journeys` | Creates a journey (re-validates). Returns `201 { journey }`. Emits `JourneyCreated`. |
| GET | `/journeys` | Lists the user's journeys, newest first. |
| GET | `/journeys/{id}` | Journey detail with latest assessment, legs, alternatives and recent alerts. Re-evaluates on read if older than `LIVE_REFRESH_SECONDS`. |
| DELETE | `/journeys/{id}` | Archives a journey (history kept). |
| POST | `/journeys/{id}/refresh` | Forces a live re-evaluation (`forceLive`). |
| POST | `/journeys/{id}/whatif` | Hypothetical scenario; never changes stored state. |

#### Create / preview body
```json
{
  "name": "Mumbai to Delhi via Bhopal",
  "originCode": "MMCT",
  "interchangeCode": "BPL",
  "destinationCode": "NDLS",
  "travelDate": "2026-12-21",
  "firstTrainNumber": "12951",
  "secondTrainNumber": "12627",
  "secondTravelDate": "2026-12-22"
}
```
`secondTravelDate` is optional. FOG MODE works it out from the timetable (next day when the connection departs after midnight). `name` is optional.

Validation rules:
- Both trains must exist in the provider timetable.
- First train must stop at origin and interchange in that order. Second train must stop at interchange and destination in that order.
- The connecting train must depart after the incoming train arrives.
- Station codes must be different.

Preview response:
```json
{
  "preview": {
    "firstTrain": { "number": "12951", "name": "..." },
    "secondTrain": { "number": "12627", "name": "..." },
    "scheduledArrivalAtInterchange": "2026-12-22T10:05:00.000Z",
    "scheduledDepartureFromInterchange": "2026-12-22T11:20:00.000Z",
    "scheduledConnectionMinutes": 75,
    "secondTrain": { "boardDate": "2026-12-22" },
    "notes": ["..."]
  }
}
```

#### Assessment (inside `journey.latest`)
| Field | Meaning |
| --- | --- |
| `risk` | `SAFE`, `WATCH`, `AT_RISK`, `CRITICAL`, `MISSED`, `UNKNOWN` |
| `successProbability`, `failureProbability` | 0–1 (null when UNKNOWN) |
| `dataConfidence` | 0–100, quality of the inputs |
| `predictionConfidence` | 0–100, quality of the prediction (lower with wider σ) |
| `bufferMinutes` | Expected margin `μ` in minutes |
| `requiredInterchangeMinutes` | `T` including walk, platform change, unknown platform, boarding cutoff |
| `fog` | `{ level, ageMinutes, message }` |
| `factors[]` | Machine-readable reasons (`code`, `label`, `direction`, `detail`) |
| `action` | Recommended passenger action |
| `sources` | Per-train source, timestamps, verification |
| `policyVersion` | Threshold policy version |

#### What-if body
```json
{ "firstExtraDelayMinutes": 15, "secondExtraDelayMinutes": 0, "extraTransferMinutes": 5, "platformChange": true, "platformUnknown": false }
```
Response: `{ baseline, hypothetical, scenario }`. The hypothetical result is marked as hypothetical.

### Alerts

| Method | Path | Description |
| --- | --- | --- |
| GET | `/alerts` | Latest alerts for the user (max 50). Returns `{ alerts, unread }`. |
| POST | `/alerts/{id}/read` | Body `{ journeyId }`. Marks an alert read after an ownership check. |

Alert shape: `{ id, journeyId, type, severity, title, what, why, action, verification, createdAt, readAt, delivery }`.

### Admin

| Method | Path | Description |
| --- | --- | --- |
| GET | `/admin/overview` | Requires JWT group `admin`. Returns provider health, journey counts by risk, active journeys, stale evaluations, recent errors, alert delivery stats. |

## Rate limiting and CORS

- API Gateway stage throttling protects the API. A per-user application rate limiter is not implemented.
- API Gateway answers CORS preflight. Default allowed origins are `*` because auth uses bearer tokens and no cookies. Set the CDK context `allowedOrigins` (comma-separated) to restrict. The Lambda's own CORS header is emitted only for `APP_BASE_URL` or in local mode.

## Real-time delivery

No WebSocket API is used. The frontend polls `GET /journeys/{id}` (15 s) and `GET /journeys`/`GET /alerts`. The read path re-evaluates stale journeys, so each poll can return new information. When the last evaluation is older than the freshness window, the UI shows the data age from the backend timestamps.
