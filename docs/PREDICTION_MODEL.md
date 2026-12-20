# Prediction Model

The engine is in `packages/core/src/engine.ts`. Transfer estimation is in `packages/core/src/transfer.ts`. Policy values are in `DEFAULT_POLICY` and can be overridden per call with `resolvePolicy(partial)`.

This is a probabilistic decision aid, not a guarantee. Accuracy has not yet been measured on real railway observations. See `docs/EVALUATION.md` for the evaluation framework and the current evidence status.

## 1. What is computed

For a connection between train A (arriving at the interchange) and train B (departing from it):

```
M = D_B - A_A - T
```

- `A_A` — expected arrival of train A (actual > predicted > scheduled + reported delay, with calibration bias correction when available).
- `D_B` — expected departure of train B (same order).
- `T` — required interchange time: walking + platform change + unknown-platform allowance + accessibility + boarding cutoff (section 3).

The connection succeeds when `M >= 0`. Arrival error, departure error and transfer time are modelled as normal variables. With `rho` the correlation between arrival and departure errors (default `0`):

```
mu    = E[D_B] - E[A_A] - E[T]
sigma = sqrt(sigma_A^2 + sigma_D^2 + sigma_T^2 - 2 * rho * sigma_A * sigma_D)
P(success) = Phi(mu / sigma)
```

`rho` can be supplied as `ConnectionInput.arrivalDepartureCorrelation`. It is clamped to `[-0.95, 0.95]`. Positive correlation (for example the same weather or corridor disruption delays both trains) reduces the variance of the difference; negative correlation increases it. A variance floor (`max(0.25^2, sigma_T^2)`) prevents a near-zero sigma. When `|rho| > 0.05` the assessment adds a `DELAY_CORRELATION` factor. Live evaluation does not set `rho`, so the default remains the conservative independent case.

`P(failure) = 1 - P(success)`.

## 2. Arrival and departure uncertainty

### Arrival (`sigma_A`)
- `0.25` min when an actual arrival is known.
- Calibrated: `firstArrivalErrorSdMinutes` from at least `minCalibrationSamples = 25` historical prediction errors, when positive.
- Otherwise a conservative model: base `6` min + `0.22 * reported delay` + `1.5` min per hour of lead time (cap `15`) + `8` min when the train has not started, total capped at `45` min.

### Departure (`sigma_D`)
- `0.25` min when an actual departure is known.
- Calibrated: `secondDepartureErrorSdMinutes` with enough samples.
- `2.5` min when the connecting train is live; otherwise a further `9` min (`unverifiedDepartureSigmaMinutes`) and a `DEPARTURE_NOT_LIVE` factor. Timetable-only alternatives fall in this group.

### Calibration
- Historical error samples are recorded when an actual arrival first becomes known: `error = predicted - actual` minutes.
- With at least 25 valid samples per role, the observed standard deviation replaces the model sigma.
- The observed **mean error** is applied as a bias correction: `expected actual = predicted - meanError`, capped at +/-`maxCalibrationBiasMinutes = 20` min. A factor `CALIBRATED_BIAS` explains the shift.
- Bias is not applied to confirmed actual times.
- Fewer than 25 samples keep the conservative model and the calibration confidence sub-score below 1.

## 3. Station transfer model

`estimateTransfer` builds the required interchange time from labelled components. Every assessment includes `transferBreakdown` (overall basis, platform-change state, components) so the UI can distinguish:

- **measured** — observed transfers (>= 20 samples at the station), a measured walk time, a measured platform-to-platform time, or confirmed step-free status from an authorised station dataset (`STATION_TRANSFER_FILE`);
- **estimated** — documented policy values, or a measured walking distance converted to time with an assumed walking speed (`60` m/min);
- **unavailable** — information the provider did not publish (for example a platform number). An allowance is added and labelled as a safety allowance, never as a measurement.

Default policy (`DEFAULT_POLICY`):
- Walking: LOW `5`, MEDIUM `8`, HIGH `14` min by station complexity; station complexity comes from provider station metadata (`complexityForStation`), with a conservative MEDIUM fallback.
- Measured walk distance: `ceil(metres / 60)` min, only when the distance is present and <= `2500` m.
- Platform change: same platform `0`; known different platforms use a measured `platformTransferMinutes` entry when present, else policy `4` min; unknown platform adds `5` min (`unavailable`) and +2 min sigma.
- Accessibility need (`NONE` default, or `STEP_FREE` / `ASSISTANCE`): step-free confirmed -> `0`; confirmed not step-free -> `+8` min and +3 min sigma; not verified -> `+5` min (`unavailable`) and +3 min sigma.
- Boarding cutoff: `2` min.
- Transfer sigma: base `2.5` + complexity (`1` / `2.5` / `4.5`) + unknown-platform 2 + accessibility 3 + cutoff*0.25, or historical sample sd when used.
- Historical transfer samples (>= `20`) replace the base walk time and keep the platform, accessibility and cutoff components.

Station datasets are optional. Without one, every base walking time stays labelled `estimated`; no measured value is invented.

## 4. Fog (stale or missing data)

Data age uses `sourceTimestamp`, falling back to `retrievedAt`. A missing provider update time is forced to at least `staleWarnMinutes + 1`, so it is always treated as HAZY rather than fresh.

| Age of the newest relevant update | Fog level | Effect |
| --- | --- | --- |
| <= 15 min | CLEAR | none (a missing timestamp is never CLEAR) |
| > 15 min | HAZY | sigma widened, confidence reduced, fog factor added |
| > 45 min (`staleMaxMinutes`) | FOGGED | sigma multiplied up to 1.8 and +14 min floor, data confidence capped at 45; SAFE is downgraded |
| > 120 min (`staleUnknownMinutes`) and no confirmed actual | BLIND / UNKNOWN | no probability; `DATA_TOO_STALE` |

Additional safety rules:
- **Fogged data cannot be SAFE.** If the model probability is >= 0.90 while the data is FOGGED, risk is downgraded to `WATCH` with reason `FOGGED_DATA_NOT_SAFE` and factor `FOGGED_SAFE_DOWNGRADE`.
- **Stale data cannot confirm a missed connection.** If the connecting departure time has passed, the first train has no confirmed arrival and the data is not CLEAR, the engine returns `UNKNOWN` (`STALE_AFTER_DEPARTURE`) instead of `MISSED`. A fresh report with the same facts returns `MISSED` (`CONNECTING_TRAIN_DEPARTED`).
- Confirmed cancellations stay `MISSED` even when timestamps are old.

## 5. Risk levels and actions

Default thresholds (`policy.version = 2026.12-1`):

| Risk | Condition |
| --- | --- |
| SAFE | P >= 0.90 (never while FOGGED) |
| WATCH | 0.72 <= P < 0.90, or a downgraded SAFE in fog |
| AT_RISK | 0.40 <= P < 0.72 |
| CRITICAL | P < 0.40 |
| MISSED | confirmed only: cancellation, arrived too late, or fresh evidence the connecting train left |
| UNKNOWN | missing data, too stale, diverted, stale after departure |

Every assessment carries `policyVersion`, `reasonCode`, `factors`, `sources` and `transferBreakdown`. Each factor states whether it came from railway records or from the documented model.

## 6. Confidence

- **Data confidence** (0–100): weighted freshness 0.35, source 0.15, completeness 0.20, consistency 0.15, calibration 0.15. Capped at 45 when FOGGED and at 65 when records conflict.
- **Prediction confidence** (0–100): `dataConfidence / (1 + totalSigma / 25)`.

They are separate on purpose: high probability from poor data is not a strong signal.

## 7. Alerts

`decideAlert` (in `alerts.ts`) selects at most one alert per evaluation:
- CRITICAL alerts (such as connecting-train cancellation) are always allowed, including in quiet hours.
- `CONNECTION_RECOVERED` is always allowed, even when the passenger chose CRITICAL-only alerts.
- Minimum severity and quiet hours apply to other alerts.
- Dedupe keys and cooldowns prevent repeats; severity escalation uses a new key per risk band. A connecting-train cancellation does not also produce a generic escalation alert.
- In HAZY or FOGGED data, risk-escalation, delay, departure-change and alternative alerts are suppressed. Only confirmed facts (cancellation, platform change) and a `DATA_STALE` notice may be sent.

## 8. Evaluation

`packages/core/src/evaluation.ts` and `scripts/evaluate-model.mjs` compute calibration, Brier score, log loss, AUC, missed-connection classification, false-safe / false-critical rates, prediction-error statistics and alert quality from historical observation records. Details and current measured results are in `docs/EVALUATION.md`.
