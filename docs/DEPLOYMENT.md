# Deployment Guide

Deployment is **not done** in this workspace: there are no AWS credentials and no AWS CLI here. The steps below are the exact procedure. Do not claim the stack is deployed until `cdk deploy` succeeds and the outputs respond.

## Prerequisites

- AWS account with permission to create IAM, Lambda, DynamoDB, API Gateway, Cognito, EventBridge, SNS, SQS, Secrets Manager, CloudWatch, S3 and CloudFront resources.
- AWS CLI v2, Node.js 20+, npm.
- CDK bootstrap in the target account/region (one time):
  ```bash
  npx cdk bootstrap aws://<ACCOUNT_ID>/ap-south-1
  ```
- A RailRadar API key with enough quota for your expected user count. The free plan (30 req/min, 500 req/month) is not enough for continuous monitoring at scale. See PROVIDERS.md.

## 1. Build

```bash
cd FOGMODE
npm install
npm run build -w @fogmode/core
npm run build -w @fogmode/backend      # writes services/backend/dist/lambda/*.mjs
VITE_API_URL=https://placeholder.invalid npm run build -w @fogmode/web   # writes web/dist
```

The stack uploads `web/dist` to S3 through `BucketDeployment`; the folder must exist before synth/deploy. After the first deploy you can set the real `VITE_API_URL` and `VITE_COGNITO_*` values and rebuild the web folder, then redeploy (or `cdk deploy` again) to update the site.

## 2. Configure

```bash
cd infra
export CDK_DEFAULT_ACCOUNT=<ACCOUNT_ID>
export CDK_DEFAULT_REGION=ap-south-1
```

Optional context:
```bash
npx cdk deploy --app "npx tsx bin/fogmode.ts" -c stage=dev \
  -c allowedOrigins="https://<distribution>.cloudfront.net" \
  -c appBaseUrl="https://<distribution>.cloudfront.net" \
  -c alertEmail="you@example.com" -c opsEmail="ops@example.com"
```

The stack now defaults the API CORS origin and `APP_BASE_URL` to the stack's own CloudFront URL when `allowedOrigins` / `appBaseUrl` are not given, so the deployed site can call the API without extra context. Pass them explicitly only if you use a custom domain. When using `node --import tsx bin/fogmode.ts synth` directly (not the CDK CLI), pass the same values as environment variables: `APP_BASE_URL`, `ALLOWED_ORIGINS`, `ALERT_EMAIL`, `OPS_EMAIL`.

Note: `-c` context is parsed by the CDK CLI. A raw `node ... synth -c key=value` call does not set CDK context; use environment variables there instead.

`npm run synth -w @fogmode/infra -- -c stage=dev` writes `infra/cdk.out/FogModeStack-dev.template.json` without AWS credentials (verified: 102 resources). Deploy needs credentials:

```bash
cd infra
npm run deploy -- -c stage=dev
# or
npx cdk deploy --app "npx tsx bin/fogmode.ts" -c stage=dev
```

Stacks: `FogModeStack-dev`, `FogModeStack-staging`, `FogModeStack-prod` (one per stage; use separate accounts or pass `-c` stage values).

## 3. Set the provider secret

The stack creates `fogmode-{stage}/providers` with an empty `RAILRADAR_API_KEY`. Set the real value:

```bash
aws secretsmanager put-secret-value \
  --secret-id fogmode-dev/providers \
  --secret-string '{"RAILRADAR_API_KEY":"<your-key>"}'
```

The Lambdas read the secret on each cold start (cached per invocation). No restart is needed for new invocations.

## 4. Subscribe to alerts and ops alarms

Either pass `-c alertEmail=you@example.com -c opsEmail=ops@example.com` at deploy time (the stack creates the email subscriptions; AWS sends a confirmation email), or add subscriptions after deployment:

```bash
aws sns subscribe --topic-arn <AlertsTopicArn output> --protocol email --notification-endpoint you@example.com
aws sns subscribe --topic-arn <OpsAlarmTopicArn output> --protocol email --notification-endpoint ops@example.com
```

Confirm the subscription from the email. Without a confirmed subscription, alerts are stored and marked `PUBLISHED`, but no person receives them. In the app, the passenger's Email/SMS channel switches must be on for SNS delivery; in-app alerts are always stored. Because the topic is operator-level, all subscribed addresses receive all alerts on that topic.

## 5. Build the frontend for the deployed API and redeploy

Read the CDK outputs `ApiUrl`, `UserPoolId`, `UserPoolClientId`, `WebUrl` (printed by `cdk deploy`; defined in `infra/lib/fogmode-stack.ts`).

```bash
cd web
VITE_API_URL=<ApiUrl> \
VITE_COGNITO_REGION=ap-south-1 \
VITE_COGNITO_USER_POOL_CLIENT_ID=<UserPoolClientId> \
npm run build
```

Then redeploy the stack so `BucketDeployment` uploads the new `web/dist` (and the CloudFront cache is invalidated by the deployment).

## 6. Create an admin user (optional)

```bash
aws cognito-idp admin-create-user --user-pool-id <UserPoolId> --username admin@example.com
aws cognito-idp admin-add-user-to-group --user-pool-id <UserPoolId> --username admin@example.com --group-name admin
```

Members of the `admin` group can call `GET /admin/overview` and open `/admin`.

## ## 7. Verify the deployment

Run these checks in order and record the results. Do not mark the deployment verified from synth alone.

1. Open the CloudFront URL. The landing page must load. `GET <ApiUrl>/health` must return `provider.configured: true` and `health.status` `DEGRADED` (before the first call) or `OK`.
2. Register with your email, confirm it, sign in.
3. Search a station (`/rail/stations?q=Bhopal`). A `200` with stations confirms the provider key and quota. `PROVIDER_RATE_LIMITED` means the key has no quota left; the app shows this honestly.
4. Fetch a schedule and live status for a real train; confirm `source: railradar`, `retrievedAt`, `lastUpdatedAt`, `isLive` and the route stops.
5. Create a journey for a future date and check that the dashboard shows an assessment with source, timestamps, data confidence and prediction confidence.
6. Check DynamoDB `fogmode-{stage}-data` for `JOURNEY#<id> / META`, `LEG#0`, `LEG#1`, `WATCH#*` and `PRED#*` items.
7. Check CloudWatch Logs for the `api`, `ingest` and `evaluate` Lambdas (`Ingestion run complete`, `Evaluation run complete`, `Journey created`, `Alert created`). Confirm the EventBridge schedule ran, `TrainUpdateIngested` / `JourneyCreated` events were published and the evaluate Lambda received them.
8. Confirm the SNS subscription is confirmed and a test alert arrived at the subscribed endpoint. Trigger a real alert only from real provider data (for example a real delay).
9. Wait for at least two ingestion cycles and confirm `evaluationCount` and `nextCheckAt` change on the journey item.
10. Check CloudWatch dashboard `fogmode-{stage}` and the alarms.

## Rollback

- Application: redeploy the previous commit (`cdk deploy` from the older revision).
- Data: dev/staging remove data on stack delete; prod retains the table (`RemovalPolicy.RETAIN`) and has PITR.
- A failed `BucketDeployment` or Lambda asset upload can be retried by running `cdk deploy` again.

## Cost notes

- On-demand DynamoDB, ARM64 Lambdas (512–1024 MB), HTTP API, CloudFront in its price class, S3 small assets, one NAT-free stack — no VPC, no NAT gateway, no RDS.
- Costs grow with provider calls (bounded by caching and `MAX_TRAINS_PER_RUN`), SNS messages, and CloudWatch logs (retention 14/30/90 days). Set a CloudWatch billing alarm as an account-level guard.
- Step Functions, WAF and a VPC are not provisioned. Add them only if the deployment requires them.
