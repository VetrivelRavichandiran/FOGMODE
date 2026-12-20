# Database Design (DynamoDB)

Single table per stage: `fogmode-{stage}-data`. Billing: on-demand. TTL attribute: `ttl`. Encryption: AWS-owned key at rest (default DynamoDB encryption). PITR and deletion protection: on in staging/prod.

## Keys and indexes

| Index | Partition key | Sort key | Purpose |
| --- | --- | --- | --- |
| Base table | `pk` | `sk` | Entity access |
| GSI1 | `gsi1pk` | `gsi1sk` | User's journeys list, user's alerts list (reverse) |
| GSI2 | `gsi2pk` | `gsi2sk` | Due ACTIVE journeys (`nextCheckAt`) |
| GSI3 | `gsi3pk` | `gsi3sk` | Journeys (or watches) by train number |

All GSIs project ALL attributes.

## Item types

| Entity | pk | sk | Key attributes | GSI |
| --- | --- | --- | --- | --- |
| User profile | `USER#{sub}` | `PROFILE` | `id`, `email`, `createdAt`, `updatedAt` | — |
| Notification preferences | `USER#{sub}` | `PREF` | `NotificationPreferences` | — |
| Email index (dev auth) | `EMAIL#{lower(email)}` | `USER` | `userId` | — |
| Journey | `JOURNEY#{journeyId}` | `META` | `JourneyRecord` (status, legs summary, nextCheckAt, lastEvaluatedAt, lastEvaluatedRisk, etc.) | GSI1 `USER#{sub}` / `JOURNEY#{createdAt}#{id}` (reverse by createdAt); GSI2 `ACTIVE` / `nextCheckAt` (only while ACTIVE); — |
| Journey leg | `JOURNEY#{journeyId}` | `LEG#1`, `LEG#2` (extensible `LEG#n`) | `LegRecord`: train number, name, from/to, scheduled/predicted times, platform, originStartDate, boardDate | — |
| Watched train | `JOURNEY#{journeyId}` | `WATCH#{trainNumber}#{originStartDate}` | `trainNumber`, `originStartDate`, `legIndex` | GSI3 `TRAIN#{originStartDate}#{trainNumber}` / `JOURNEY#{journeyId}` |
| Platform/platform-change baseline | `JOURNEY#{journeyId}` | `BASELINE` (internal state) | Last known platforms for change detection | — |
| Prediction record | `JOURNEY#{journeyId}` | `PRED#{evaluatedAt}#{id}` | Full `ConnectionAssessment`, inputs summary, `ttl` for retention | — |
| Alert record | `JOURNEY#{journeyId}` | `ALERT#{createdAt}#{alertId}` | `AlertHistoryItem`: type, severity, message parts, delivery status, readAt | GSI1 `USER#{sub}` / `ALERT#{createdAt}#{alertId}` (reverse for `/alerts`) |
| Alert dedupe | `ALERTDEDUPE#{journeyId}#{type}` | `LATEST` | `lastSentAt`, `lastSeverity`, `lastRisk`, `delivery`, `ttl` | — |
| Journey idempotency | `JOURNEYDEDUPE#{sub}` | `{hash of connection + date}` | `journeyId`, `ttl` | — |
| Train schedule cache | `TRAIN#{trainNumber}` | `SCHEDULE` | Normalised `ProviderTrainSchedule`, `source`, `retrievedAt` | — |
| Train live cache | `TRAIN#{trainNumber}` | `LIVE#{originStartDate}` | Normalised `ProviderLiveStatus`, `sourceTimestamp`, `retrievedAt` | — |
| Station info | `STATION#{code}` | `INFO` | Normalised `StationInfo`, complexity, source | — |
| Calibration | `CALIB#{scope}` | `SAMPLES` | Error samples summary used by the engine | — |
| Provider health | `PROVIDER#railradar` | `HEALTH` | `status`, `configured`, `lastSuccessAt`, `lastFailureAt`, `lastErrorKind`, `lastLatencyMs`, `consecutiveFailures`, `updatedAt` | — |
| Ops marker | `OPS#EVAL` | `LATEST` (or `HIST#{timestamp}`) | Last evaluation run time and counters (used by ops alarms/dashboard) | — |

Exact attribute names are defined in `services/backend/src/domain.ts` and `services/backend/src/services/journey.ts`.

## Access patterns

| Pattern | Operation | Index |
| --- | --- | --- |
| Get profile / preferences | GetItem `USER#{sub}` / `PROFILE` or `PREF` | Table |
| List my journeys (newest first) | Query pk `USER#{sub}`, skPrefix `JOURNEY#`, reverse | GSI1 |
| List my alerts (newest first) | Query pk `USER#{sub}`, skPrefix `ALERT#`, reverse, limit | GSI1 |
| Get journey, legs, predictions, alerts | Query `JOURNEY#{id}` with sk prefix (base table) | Table |
| Due journeys for ingestion | Query pk `ACTIVE`, sk <= now | GSI2 |
| Journeys watching a train | Query `TRAIN#{originStartDate}#{trainNumber}` | GSI3 |
| Mark alert read | GetItem via journey query, ownership check on `JOURNEY#{id}`/`META`, UpdateItem | Table |
| Provider health | GetItem `PROVIDER#railradar` / `HEALTH` | Table |

No table scans are used in API or evaluation workflows. The admin overview uses targeted queries and counters, not scans.

## TTL and retention

- `PRED#` records: TTL set so history expires after the configured retention window (short-lived operational data).
- `TRAIN#` live cache: TTL after a few days. Timetable cache has no short TTL (it is refreshed when missing or forced).
- `ALERTDEDUPE#` and `JOURNEYDEDUPE#`: TTL after their window (cooldown / idempotency horizon).
- Alerts, journeys and legs: kept until the user deletes them (archive). In prod the table is retained on stack deletion.

## Idempotency and consistency

- **Journey creation**: a hash of `(user, trains, stations, dates)` is checked against `JOURNEYDEDUPE#` to stop accidental duplicates. The stored `JOURNEYDEDUPE#` item holds the created journey id.
- **Alerting**: `ALERTDEDUPE#{journeyId}#{type}` stores the last alert time and severity. An alert of the same type within the cooldown is suppressed. One alert per evaluation cycle. Alert ids are stable per journey + created time.
- **Evaluation**: evaluate is safe to repeat. It reads snapshots (live cache + timetable), recomputes the assessment, writes a new `PRED#` and updates the journey summary. Duplicate `TrainUpdateIngested` events just evaluate again with the same cached snapshots.
- **Updates**: `DynamoStore.update` uses a condition (`attribute_exists(pk)`) so a missing item is not silently created. Counters and state use conditional updates.
- **Consistency**: default eventually consistent reads are enough for lists. Items read for decisions (journey, dedupe marker, live cache) are read by key. Ingestion and evaluation are bounded so two concurrent runs do not fight over the same rows; the last write wins on summary fields, and prediction history is append-only.

## Data isolation

Every journey item carries `userId` (`sub`). API handlers always fetch journeys through `getJourney(ctx, sub, id)`, which checks ownership and returns `404` for a journey of another user. GSI1 queries are scoped to `USER#{sub}`.
