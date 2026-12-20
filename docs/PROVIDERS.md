# Railway Data Providers

## Principles

- Live data only. No hardcoded schedules, no random delays, no simulated trains.
- One provider-independent interface; provider-specific code lives only in adapters.
- Every value carries provenance: source name, provider timestamp, retrieval timestamp, verification status.
- If credentials are missing or the provider fails, the system fails honestly (`503` / `PROVIDER_NOT_CONFIGURED`, `PROVIDER_RATE_LIMITED`, `UPSTREAM_*`) and never manufactures data.

## Interface (`packages/core/src/providers/types.ts`)

```ts
interface RailwayProvider {
  readonly name: string;
  searchStations(query, limit): Promise<ProviderStation[]>;
  searchTrains(query, limit): Promise<ProviderTrainSummary[]>;
  getTrainSchedule(trainNumber): Promise<ProviderTrainSchedule | null>;
  getLiveTrainStatus(trainNumber, date?): Promise<ProviderLiveStatus | null>;
  getTrainRunningStatus(trainNumber, date?): Promise<ProviderLiveStatus | null>;
  getTrainDelay(trainNumber, date?): Promise<...>;
  getTrainPosition(trainNumber, date?): Promise<...>;
  getStationInformation(code): Promise<ProviderStation | null>;
  getPlatformInformation(trainNumber, stationCode, date?): Promise<...>;
  getServiceDisruptions(query): Promise<ProviderDisruption[]>;
  getAlternativeServices({ from, to, date }): Promise<ProviderAlternative[]>;
}
```

Methods that RailRadar does not expose return honest empty/`null` results (for example disruptions), never invented values. `getTrainRunningStatus`, `getTrainDelay` and `getTrainPosition` are derived from the live status document (position is exposed only when the provider says it is live).

## RailRadar adapter (`packages/core/src/providers/railradar.ts`)

- **Vendor**: RailRadar — `https://railradar.in`, API base `https://api.railradar.in`. Independent third party; **not affiliated with Indian Railways, CRIS or IRCTC**.
- **Docs**: `https://railradar.in/docs`.
- **Auth**: `Authorization: Bearer <RAILRADAR_API_KEY>` (the key is read from `RAILRADAR_API_KEY` env only in local dev, or from Secrets Manager `fogmode-{stage}/providers` as `{"RAILRADAR_API_KEY":"..."}`).
- **Response envelope**: `{ success, data, meta }`. The adapter validates `success` and the shape of `data`, and normalises times and dates to ISO strings.
- **Endpoints used**

| Operation | Endpoint |
| --- | --- |
| Station search | `GET /v1/lookup/search/stations?q=<text>&limit=<1-50>` |
| Train search | `GET /v1/lookup/search/trains?q=<text>&limit=<1-50>` |
| Schedule | `GET /v1/trains/{number}?haltsOnly=true` |
| Live running status | `GET /v1/trains/{number}/live?haltsOnly=true&date=YYYY-MM-DD` |
| Trains between stations | `GET /v1/trains/between/{from}/{to}?date=YYYY-MM-DD&live=true` |

The request/response shapes were checked against the published RailRadar API reference on 2026-12-19:
- Station search returns `code, name, city, popularity, isActive, lat, lng, haltCount`. It does not return `state` or `platforms`; station complexity uses `haltCount` (and platforms when present).
- Train search returns `number, name, type, source` (code), `sourceName, dest` (code), `destName, runDays`; the adapter requests the requested `limit`.
- Live status returns `trainNumber, trainName, startDate, lastUpdatedAt, status, isLive, trackingMode, delayMinutes, currentLocation, nextHalt, route[], exceptions[]`. Route stops use `scheduledArrival/Departure`, `actualArrival/Departure`, `platform`, `delayArrival/Departure`, `provenance`, `isHalt`, `status`.
- Trains between returns `train`, `from {code,name,departure,day}`, `to {code,name,arrival,day}`, `distance`, `duration` and (with `live=true`) a `live` object. The exact fields of the `live` object are not shown in the public example; the adapter reads `status`/`type`, `delayMinutes`/`departureDelayMinutes` and `expectedDepartureTime`/`expectedArrivalTime`. **This `live` object shape and all successful responses are unverified against a real call** because the key has no quota.

- **HTTP handling** (`providers/http.ts`):
  - Timeout per request (`10 s` in backend service), max 3 attempts.
  - Retries only for transient failures: network errors, timeouts, 5xx, and a 429 without exhausted-limit headers (honours `Retry-After`).
  - RailRadar sends `X-RateLimit-Limit-Min`, `X-RateLimit-Remaining-Min`, `X-RateLimit-Limit-Month`, `X-RateLimit-Remaining-Month` and `Retry-After`. The client reads both `-min` and monthly headers. If `Remaining-Month` is `0` or `Remaining-Min` is `0`, it throws `RATE_LIMITED` immediately and does **not** retry, because every 429 counts against quota and cannot succeed until the billing period or minute resets.
  - `422 TRAIN_NOT_RUNNING` on the live endpoint means the train does not depart its origin on that date. The adapter returns `null` (no live run) instead of an outage.
  - Error classification: `NOT_CONFIGURED`, `AUTH` (401), `FORBIDDEN` (403), `RATE_LIMITED` (429), `NOT_FOUND` (404 or 422 where applicable), `VALIDATION` (other 4xx), `TIMEOUT`, `NETWORK`, `UPSTREAM` (5xx, invalid JSON/envelope).
  - No arbitrary delay beyond a small backoff; rate limits are respected by retry-after and caching.
- **Health monitoring**: every provider call updates `PROVIDER#railradar / HEALTH` (status, last success/failure, error kind, latency, consecutive failures). The API `/health` exposes a sanitised view.
- **Caching**: schedules and live status are cached in DynamoDB (`TRAIN#` items) and in memory in the local dev server. Cached items keep their original timestamps; the engine treats old data as fog.
- **Freshness and verification**: snapshots built from live provider data that includes the station are `verified` when the provider marks the report live; timetable-only data is `estimated`; partial or missing data is `unverified`.

## Rate limits and plan (verified against the live API on 2026-12-19)

The response headers from a real request were:

```
HTTP/1.1 429 Too Many Requests
x-ratelimit-limit-min: 30
x-ratelimit-remaining-min: 21
x-ratelimit-limit-month: 500
x-ratelimit-remaining-month: 0
{"success":false,"error":{"code":"TOO_MANY_REQUESTS","message":"Monthly quota exceeded. Maximum 500 requests per month."}}
```

Implications:
- Free plan: **30 requests/minute, 500 requests/month** (per key).
- The monthly quota is small for continuous monitoring, so FOG MODE:
  - caches schedules indefinitely (timetables rarely change),
  - evaluates on read only if older than `LIVE_REFRESH_SECONDS`,
  - batches watched trains per ingest run (deduped, bounded by `MAX_TRAINS_PER_RUN`),
  - handles 429 as an honest provider-down condition instead of retrying in a loop.
- For production monitoring at scale, a paid RailRadar plan (or another licensed provider, or an official Indian Railways/CRIS data agreement) is required. **This is a deployment blocker** for live operation unless a key with sufficient quota is provided.

## Live verification record

| Date | What was tried | Result |
| --- | --- | --- |
| 2026-12-19 | `GET /v1/trains/12951` with the workspace `RAILRADAR_API_KEY` | HTTP 429, monthly quota exceeded (`remaining-month: 0`). Adapter classified `PROVIDER_RATE_LIMITED`; provider health became `DOWN`; API returned `429 PROVIDER_RATE_LIMITED` to clients; no fabricated data shown. |
| 2026-12-19 | Full flow through the local API (register, login, station/train/schedule/live/between, preview, create, evaluate, what-if, alerts) with the same key | All railway endpoints returned 429 and were reported honestly. Non-railway endpoints (auth, me, preferences, admin isolation) worked. Provider health moved to `DEGRADED` (8 failures) and then `DOWN` with `lastErrorKind: RATE_LIMITED`. |
| 2026-12-19 | Re-check after HTTP fixes (single request per endpoint, no retry when `x-ratelimit-remaining-month: 0`) | Every railway endpoint returned `429 PROVIDER_RATE_LIMITED`; no extra quota was burned by retries. |
| — | Successful live data response (search, schedule, live, between) | **Not verified** — no key with remaining quota was available. |

The adapter contract is covered by unit tests with mocked HTTP (envelope validation, 429 handling, 404, schema errors). A real successful response must be verified after a key with quota is configured.

## Extending to other providers

1. Implement `RailwayProvider` in `packages/core/src/providers/<name>.ts`.
2. Add the error mapping to `ProviderError` kinds.
3. Register selection in `services/backend/src/services/rail.ts` (`getProvider`) and add a secret field.
4. No engine or API changes are needed; the internal model is provider-independent.

International adaptation: station codes, time zones and date handling are normalised to ISO-8601 UTC; RailRadar returns IST timetable strings that are converted with explicit IST offsets. Other providers can supply their own local-time-to-UTC conversion in their adapter.
