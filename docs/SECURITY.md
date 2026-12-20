# Security Guide

## Authentication

### AWS deployment
- **Amazon Cognito User Pool** with email sign-in, self sign-up, email verification, password policy (min 10 chars, lower + upper + digit), optional MFA (stage setting), account recovery by email.
- **App Client** without a secret, `USER_PASSWORD_AUTH` and SRP enabled, access/ID tokens valid 1 hour, refresh token 30 days, token revocation enabled, user-existence errors prevented.
- **API Gateway HTTP API JWT authorizer** checks the Cognito issuer and client id on every route except `GET /health`.
- The handler derives the user id from the validated JWT claims (`sub`, `email`, `cognito:groups`). It does not trust any user id from the request body or query.
- The `admin` group is required for `/admin/overview`.
- Dev auth routes (`/auth/register`, `/auth/login`) exist only when `ALLOW_DEV_AUTH=true`. The CDK stacks set `ALLOW_DEV_AUTH=false`.

### Local development
- `ALLOW_DEV_AUTH=true` is set only by the local dev server.
- Passwords are hashed with scrypt and a random salt. Tokens are HMAC-SHA256 signed with `DEV_AUTH_SECRET` and expire.
- Local data lives in memory and is lost on restart.

### Frontend token handling
- Tokens are stored in `sessionStorage` (cleared when the tab closes), not `localStorage`.
- The refresh token is used against Cognito to get new tokens; the user can sign out, which clears local tokens.
- No provider key or AWS credential is present in the browser.

## Authorization and data isolation
- Every journey, leg, watch, prediction and alert belongs to a `USER#{sub}` partition or carries the journey id checked by `getJourney(ctx, sub, id)`.
- Listing journeys and alerts uses GSI1 keyed by `USER#{sub}`. A user cannot list or read another user's data.
- Marking an alert read checks journey ownership before updating.
- Admin routes check the `admin` group from the JWT.

## Secrets
- `RAILRADAR_API_KEY` is stored in **AWS Secrets Manager** (`fogmode-{stage}/providers`) and read at runtime by the Lambdas. It is never in code, templates, frontend bundles or logs.
- Secrets are cached per Lambda invocation only.
- The provider adapter never logs request headers.

## IAM (least privilege)
- Each Lambda gets read/write on the one DynamoDB table and read on the one provider secret.
- Only the evaluate Lambda can publish to the alerts SNS topic.
- Only the API and ingest Lambdas can call `events:PutEvents` on the FOG MODE bus.
- Each Lambda can send to its own DLQ only.
- No wildcard `*` IAM policies are written by the application code; CDK grants scope to specific resources.

## Network and encryption
- All traffic uses HTTPS (API Gateway, CloudFront, SNS, AWS SDK endpoints).
- S3 bucket blocks all public access; CloudFront reaches it through an Origin Access Control.
- S3 uses SSE-S3; SQS queues enforce SSL and use SQS-managed encryption; DynamoDB is encrypted at rest by default; Secrets Manager encrypts secrets with KMS.
- HTTP API CORS preflight lists allowed methods and headers. Default origin `*` is acceptable because the API uses bearer tokens (no cookies) and `Authorization` is never sent automatically by the browser. Restrict it with `-c allowedOrigins=https://...` for your CloudFront domain.

## Input validation and safety
- Request bodies are parsed with a size limit (64 KB in the API handler; 128 KB local server socket guard) and validated: types, lengths, station code format, train number format, date format (`YYYY-MM-DD`), enum values, ranges (limits 1–25 / 1–50). Preference updates validate `enabled`, `minSeverity`, `quietHours`, `cooldownMinutes` and `channels`.
- Journey legs, journeys and alerts are serialised without storage keys (`pk`, `sk`, GSI keys, `ttl`).
- Journey creation validates train numbers and stations against provider timetables, not just regex.
- DynamoDB queries use the document client with expression attribute names and values; no string-built expressions from user input.
- Responses use `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- Error responses do not include stack traces or internal keys. `/health` returns a sanitised provider view.
- The frontend renders text as React nodes (escaped by default); there is no `dangerouslySetInnerHTML`.

## Rate limiting and abuse
- Authenticated API calls use a per-user, per-minute budget in the API handler (`API_USER_REQUESTS_PER_MINUTE`: 60 dev, 90 staging, 120 prod). It uses an atomic DynamoDB counter (`RATELIMIT#<sub>` / `MIN#<minute>`); over the budget the API returns `429 RATE_LIMITED`.
- Provider quota is protected by caching, `MAX_TRAINS_PER_RUN`, reserved concurrency on ingest/evaluate, per-user API budgets, an 8 s provider timeout with 2 attempts, and by treating 429 as a stop signal with `Retry-After`.
- API Gateway stage throttling and WAF rate-based rules are **not configured** in the CDK stack. Add them before opening the API to the public internet.
- DynamoDB reads of journey state, alert ownership and dedupe locks use strongly consistent reads.

## Audit logging
- Every Lambda writes structured JSON logs (level, timestamp, message, ids) to CloudWatch Logs with retention 14/30/90 days by stage.
- CloudTrail (account-level) records AWS API calls; enable it in the account if not already on.
- Alert records keep delivery status (`PUBLISHED`, `FAILED`, `SKIPPED_NOT_CONFIGURED`) and read time.

## Known gaps

| Gap | Mitigation |
| --- | --- |
| Local dev CORS reflects the request origin | Local mode only; deployed stacks restrict CORS to the CloudFront URL or `allowedOrigins` |
| Per-user rate limit only (no independent stage throttle) | The Lambda-side limiter caps each user; add API Gateway stage throttling and WAF rate rules for public production |
| No WAF / Shield Advanced | Add if the API becomes widely public |
| `STATION_TRANSFER_FILE` is read from the local filesystem | Leave it unset in AWS unless the dataset is bundled or loaded from a managed store; absent data stays labelled as estimated |
| SNS is operator-level and failed publishes are not auto-redelivered | Alerts stay in-app; SNS SDK retries transient errors and CloudWatch alarms cover failures |
| Dev auth routes share the handler | They are disabled unless `ALLOW_DEV_AUTH=true`; never set it in AWS |
| Cognito email verification | Self sign-up requires email verification by default; the frontend shows the confirmation step |
| Secrets rotation | Rotate the RailRadar key manually in Secrets Manager; no automatic rotation is configured |
