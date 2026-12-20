/**
 * FOG MODE production stack.
 *
 *  EventBridge schedule ─▶ Ingest Lambda ─▶ RailRadar (live data) ─▶ DynamoDB
 *                         └─▶ EventBridge bus (TrainUpdateIngested) ─▶ Evaluate Lambda
 *  API Gateway HTTP API (Cognito JWT) ─▶ API Lambda ─▶ DynamoDB / RailRadar
 *  Evaluate Lambda ─▶ DynamoDB (predictions, alerts) + SNS (passenger alerts)
 *  CloudFront + S3 (private, OAC) ─▶ React web app
 *  CloudWatch alarms + dashboard, SQS dead-letter queue, Secrets Manager.
 */
import { CfnOutput, Duration, RemovalPolicy, SecretValue, Stack, StackProps, Tags } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as destinations from 'aws-cdk-lib/aws-lambda-destinations';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StageConfig } from './config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

export interface FogModeStackProps extends StackProps {
  cfg: StageConfig;
  allowedOrigins: string[];
  appBaseUrl: string | null;
  /** Optional SNS email subscription for passenger alerts (operator-level). */
  alertEmail?: string | null;
  /** Optional SNS email subscription for operations alarms. */
  opsEmail?: string | null;
}

export class FogModeStack extends Stack {
  constructor(scope: Construct, id: string, props: FogModeStackProps) {
    super(scope, id, props);
    const { cfg } = props;
    const name = (s: string) => `fogmode-${cfg.stage}-${s}`;
    Tags.of(this).add('Project', 'FOGMODE');
    Tags.of(this).add('Stage', cfg.stage);
    Tags.of(this).add('ManagedBy', 'AWS CDK');

    const dataRemoval = cfg.destroyableData ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN;

    // ------------------------------------------------------------------ DynamoDB
    const table = new dynamodb.Table(this, 'Table', {
      tableName: name('data'),
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: cfg.pointInTimeRecovery },
      deletionProtection: !cfg.destroyableData,
      removalPolicy: dataRemoval,
    });
    for (const gsi of ['GSI1', 'GSI2', 'GSI3'] as const) {
      table.addGlobalSecondaryIndex({
        indexName: gsi,
        partitionKey: { name: `${gsi.toLowerCase()}pk`, type: dynamodb.AttributeType.STRING },
        sortKey: { name: `${gsi.toLowerCase()}sk`, type: dynamodb.AttributeType.STRING },
        projectionType: dynamodb.ProjectionType.ALL,
      });
    }

    // ------------------------------------------------------------------ Secrets
    // The real provider key is never stored in code or templates. Deployers set the value
    // after deployment: aws secretsmanager put-secret-value --secret-id ... --secret-string '{"RAILRADAR_API_KEY":"..."}'
    const providerSecret = new secretsmanager.Secret(this, 'ProviderSecret', {
      secretName: name('providers'),
      description: 'FOG MODE railway data provider credentials (JSON: RAILRADAR_API_KEY).',
      secretObjectValue: { RAILRADAR_API_KEY: SecretValue.unsafePlainText('') },
      removalPolicy: dataRemoval,
    });

    // ------------------------------------------------------------------ SNS + DLQ
    const alertsTopic = new sns.Topic(this, 'AlertsTopic', { topicName: name('alerts'), displayName: 'FOG MODE connection alerts' });
    const opsAlarmTopic = new sns.Topic(this, 'OpsAlarmTopic', { topicName: name('ops-alarms'), displayName: 'FOG MODE operations alarms' });
    const dlq = new sqs.Queue(this, 'EvaluationDlq', {
      queueName: name('evaluation-dlq'),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const ingestDlq = new sqs.Queue(this, 'IngestDlq', {
      queueName: name('ingestion-dlq'),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // ------------------------------------------------------------------ Cognito
    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: name('passengers'),
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: { minLength: 10, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      mfa: cfg.cognitoMfa === 'REQUIRED' ? cognito.Mfa.REQUIRED : cfg.cognitoMfa === 'OPTIONAL' ? cognito.Mfa.OPTIONAL : cognito.Mfa.OFF,
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      deletionProtection: cfg.cognitoDeletionProtection,
      removalPolicy: dataRemoval,
    });
    const userPoolClient = new cognito.UserPoolClient(this, 'WebClient', {
      userPool,
      userPoolClientName: name('web'),
      generateSecret: false,
      authFlows: { userPassword: true, userSrp: true, user: false, adminUserPassword: false },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
    });
    new cognito.CfnUserPoolGroup(this, 'AdminGroup', { userPoolId: userPool.userPoolId, groupName: 'admin', description: 'FOG MODE operations administrators' });

    // Optional operator email subscriptions. AWS sends a confirmation email before delivery starts.
    if (props.alertEmail) alertsTopic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));
    if (props.opsEmail) opsAlarmTopic.addSubscription(new subscriptions.EmailSubscription(props.opsEmail));

    // ------------------------------------------------------------------ Event bus
    const bus = new events.EventBus(this, 'EventBus', { eventBusName: name('events') });

    // ------------------------------------------------------------------ Frontend hosting
    // Created before the API Lambda so the CloudFront URL can be the default CORS origin and APP_BASE_URL
    // when the deployer does not pass -c appBaseUrl / -c allowedOrigins.
    const siteBucket = new s3.Bucket(this, 'WebBucket', {
      bucketName: undefined,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: cfg.stage === 'prod',
      removalPolicy: dataRemoval,
      autoDeleteObjects: cfg.destroyableData,
    });
    const distribution = new cloudfront.Distribution(this, 'WebDistribution', {
      comment: `FOG MODE web (${cfg.stage})`,
      defaultRootObject: 'index.html',
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        compress: true,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      },
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: Duration.minutes(5) },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: Duration.minutes(5) },
      ],
    });
    const webUrl = `https://${distribution.distributionDomainName}`;
    const effectiveAppBaseUrl = props.appBaseUrl ?? webUrl;
    const effectiveOrigins = props.allowedOrigins.length ? props.allowedOrigins : [webUrl];
    const webDist = path.join(repoRoot, 'web', 'dist');
    new s3deploy.BucketDeployment(this, 'WebDeployment', {
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ['/*'],
      sources: [s3deploy.Source.asset(webDist)],
      memoryLimit: 512,
      prune: true,
    });

    // ------------------------------------------------------------------ Lambdas
    const logGroupFor = (fnName: string) =>
      new logs.LogGroup(this, `${fnName}Logs`, {
        logGroupName: `/aws/lambda/${name(fnName.toLowerCase())}`,
        retention: logs.RetentionDays[`DAYS_${cfg.logRetentionDays}` as keyof typeof logs.RetentionDays] ?? logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      });

    const commonEnv: Record<string, string> = {
      TABLE_NAME: table.tableName,
      PROVIDER_SECRET_ID: providerSecret.secretName,
      RAILRADAR_BASE_URL: 'https://api.railradar.in',
      ALERTS_TOPIC_ARN: alertsTopic.topicArn,
      EVENT_BUS_NAME: bus.eventBusName,
      ALLOW_DEV_AUTH: 'false',
      MAX_TRAINS_PER_RUN: String(cfg.maxTrainsPerRun),
      LIVE_REFRESH_SECONDS: String(cfg.liveRefreshSeconds),
      EVALUATION_INTERVAL_MINUTES: String(cfg.evaluationIntervalMinutes),
      APP_BASE_URL: effectiveAppBaseUrl,
      API_USER_REQUESTS_PER_MINUTE: String(cfg.userRequestsPerMinute),
      NODE_OPTIONS: '--enable-source-maps',
    };

    // Bundles are produced by `npm run build -w @fogmode/backend` -> dist/lambda/{api,ingest,evaluate}.mjs
    // The Lambda handler for each bundle is `<file>.handler` (for example `api.handler`).
    const bundleDir = path.join(repoRoot, 'services', 'backend', 'dist', 'lambda');
    const fnBase = (id: string, entryFile: string) => ({
      functionName: name(id),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: entryFile.replace('.mjs', '.handler'),
      code: lambda.Code.fromAsset(bundleDir, { exclude: ['*.map'] }),
      environment: commonEnv,
      logGroup: logGroupFor(id),
      tracing: cfg.xrayTracing ? lambda.Tracing.ACTIVE : lambda.Tracing.DISABLED,
    });

    const apiFn = new lambda.Function(this, 'ApiFunction', {
      ...fnBase('api', 'api.mjs'),
      memorySize: cfg.lambdaMemoryMb,
      timeout: Duration.seconds(cfg.lambdaTimeoutSeconds),
      reservedConcurrentExecutions: cfg.reservedConcurrency.api ?? undefined,
    });
    const ingestFn = new lambda.Function(this, 'IngestFunction', {
      ...fnBase('ingest', 'ingest.mjs'),
      memorySize: cfg.lambdaMemoryMb,
      timeout: Duration.seconds(cfg.lambdaTimeoutSeconds),
      reservedConcurrentExecutions: cfg.reservedConcurrency.ingest,
    });
    const evaluateFn = new lambda.Function(this, 'EvaluateFunction', {
      ...fnBase('evaluate', 'evaluate.mjs'),
      memorySize: cfg.lambdaMemoryMb,
      timeout: Duration.seconds(cfg.lambdaTimeoutSeconds),
      reservedConcurrentExecutions: cfg.reservedConcurrency.evaluate,
    });
    // Async invocation dead-letter queues (failed events are kept for replay, never silently lost).
    ingestFn.configureAsyncInvoke({ retryAttempts: 2, onFailure: new destinations.SqsDestination(ingestDlq) });
    evaluateFn.configureAsyncInvoke({ retryAttempts: 2, onFailure: new destinations.SqsDestination(dlq) });

    // Least-privilege IAM.
    for (const fn of [apiFn, ingestFn, evaluateFn]) {
      table.grantReadWriteData(fn);
      providerSecret.grantRead(fn);
    }
    alertsTopic.grantPublish(evaluateFn);
    bus.grantPutEventsTo(ingestFn);
    bus.grantPutEventsTo(apiFn);
    dlq.grantSendMessages(evaluateFn);
    ingestDlq.grantSendMessages(ingestFn);

    // ------------------------------------------------------------------ Event rules
    new events.Rule(this, 'IngestionSchedule', {
      ruleName: name('ingestion-schedule'),
      description: 'Refresh live train data for active journeys and emit TrainUpdateIngested events.',
      schedule: events.Schedule.rate(Duration.minutes(cfg.ingestionRateMinutes)),
      targets: [new targets.LambdaFunction(ingestFn, { retryAttempts: 1, deadLetterQueue: ingestDlq })],
    });
    new events.Rule(this, 'TrainUpdateRule', {
      ruleName: name('train-update-rule'),
      eventBus: bus,
      eventPattern: { source: ['fogmode.journeys'], detailType: ['TrainUpdateIngested'] },
      targets: [new targets.LambdaFunction(evaluateFn, { retryAttempts: 2, deadLetterQueue: dlq })],
    });
    new events.Rule(this, 'JourneyCreatedRule', {
      ruleName: name('journey-created-rule'),
      eventBus: bus,
      eventPattern: { source: ['fogmode.journeys'], detailType: ['JourneyCreated'] },
      targets: [new targets.LambdaFunction(evaluateFn, { retryAttempts: 2, deadLetterQueue: dlq })],
    });

    // ------------------------------------------------------------------ HTTP API
    const corsOrigins = effectiveOrigins;
    const httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      apiName: name('api'),
      description: 'FOG MODE connection intelligence API',
      corsPreflight: {
        allowOrigins: corsOrigins,
        allowMethods: [apigwv2.CorsHttpMethod.GET, apigwv2.CorsHttpMethod.POST, apigwv2.CorsHttpMethod.PUT, apigwv2.CorsHttpMethod.DELETE, apigwv2.CorsHttpMethod.OPTIONS],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: Duration.hours(1),
      },
    });
    const integration = new HttpLambdaIntegration('ApiIntegration', apiFn);
    const authorizer = new HttpJwtAuthorizer('CognitoAuthorizer', userPool.userPoolProviderUrl, { jwtAudience: [userPoolClient.userPoolClientId] });
    const add = (method: apigwv2.HttpMethod, routePath: string, authorized = true) =>
      httpApi.addRoutes({ path: routePath, methods: [method], integration, authorizer: authorized ? authorizer : undefined });

    add(apigwv2.HttpMethod.GET, '/health', false);
    add(apigwv2.HttpMethod.GET, '/me');
    add(apigwv2.HttpMethod.PUT, '/me/preferences');
    add(apigwv2.HttpMethod.GET, '/rail/stations');
    add(apigwv2.HttpMethod.GET, '/rail/trains');
    add(apigwv2.HttpMethod.GET, '/rail/trains/between');
    add(apigwv2.HttpMethod.GET, '/rail/trains/{number}/schedule');
    add(apigwv2.HttpMethod.GET, '/rail/trains/{number}/live');
    add(apigwv2.HttpMethod.POST, '/journeys/preview');
    add(apigwv2.HttpMethod.POST, '/journeys');
    add(apigwv2.HttpMethod.GET, '/journeys');
    add(apigwv2.HttpMethod.GET, '/journeys/{id}');
    add(apigwv2.HttpMethod.DELETE, '/journeys/{id}');
    add(apigwv2.HttpMethod.POST, '/journeys/{id}/refresh');
    add(apigwv2.HttpMethod.POST, '/journeys/{id}/whatif');
    add(apigwv2.HttpMethod.GET, '/alerts');
    add(apigwv2.HttpMethod.POST, '/alerts/{id}/read');
    add(apigwv2.HttpMethod.GET, '/admin/overview');

    // ------------------------------------------------------------------ Monitoring
    const failedCalls = new logs.MetricFilter(this, 'ProviderFailureMetric', {
      logGroup: apiFn.logGroup,
      filterPattern: logs.FilterPattern.literal('"Provider call failed"'),
      metricNamespace: 'FOGMODE',
      metricName: 'ProviderCallFailures',
      metricValue: '1',
      defaultValue: 0,
    });
    new logs.MetricFilter(this, 'AlertCreatedMetric', {
      logGroup: evaluateFn.logGroup,
      filterPattern: logs.FilterPattern.literal('"Alert created"'),
      metricNamespace: 'FOGMODE',
      metricName: 'AlertsCreated',
      metricValue: '1',
      defaultValue: 0,
    });
    new logs.MetricFilter(this, 'EvaluationFailureMetric', {
      logGroup: evaluateFn.logGroup,
      filterPattern: logs.FilterPattern.literal('"Journey evaluation failed"'),
      metricNamespace: 'FOGMODE',
      metricName: 'JourneyEvaluationFailures',
      metricValue: '1',
      defaultValue: 0,
    });
    void failedCalls;

    const alarm = (id: string, metric: cloudwatch.IMetric, threshold: number, evaluationPeriods = 2, description = '') => {
      const a = new cloudwatch.Alarm(this, id, {
        alarmName: name(id.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()),
        metric,
        threshold,
        evaluationPeriods,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        alarmDescription: description || undefined,
      });
      a.addAlarmAction(new SnsAction(opsAlarmTopic));
      return a;
    };

    alarm('Api5xxAlarm', httpApi.metricServerError({ period: Duration.minutes(5), statistic: 'Sum' }), 5, 1, 'API Gateway 5xx responses');
    alarm('Api4xxSpikeAlarm', httpApi.metricClientError({ period: Duration.minutes(5), statistic: 'Sum' }), 200, 2, 'Unusual rate of client errors (possible abuse or broken client)');
    alarm('ApiLambdaErrorsAlarm', apiFn.metricErrors({ period: Duration.minutes(5), statistic: 'Sum' }), 3, 1, 'API Lambda errors');
    alarm('ApiLatencyAlarm', apiFn.metricDuration({ period: Duration.minutes(5), statistic: 'p95' }), 5000, 3, 'API p95 latency above 5 s');
    alarm('IngestLambdaErrorsAlarm', ingestFn.metricErrors({ period: Duration.minutes(10), statistic: 'Sum' }), 1, 1, 'Ingestion Lambda failed');
    alarm('EvaluateLambdaErrorsAlarm', evaluateFn.metricErrors({ period: Duration.minutes(10), statistic: 'Sum' }), 2, 1, 'Evaluation Lambda failed');
    alarm('EvaluateThrottleAlarm', evaluateFn.metricThrottles({ period: Duration.minutes(5), statistic: 'Sum' }), 1, 1, 'Evaluation Lambda throttled');
    alarm('EvaluateDlqAlarm', dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: 'Maximum' }), 1, 1, 'Evaluation dead-letter queue is not empty');
    alarm('IngestDlqAlarm', ingestDlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: 'Maximum' }), 1, 1, 'Ingestion dead-letter queue is not empty');
    alarm('DynamoThrottleAlarm', table.metricThrottledRequestsForOperations({ period: Duration.minutes(5), statistic: 'Sum', operations: [dynamodb.Operation.GET_ITEM, dynamodb.Operation.PUT_ITEM, dynamodb.Operation.QUERY, dynamodb.Operation.UPDATE_ITEM] }), 1, 1, 'DynamoDB throttled requests');
    alarm('SnsFailureAlarm', alertsTopic.metricNumberOfNotificationsFailed({ period: Duration.minutes(5), statistic: 'Sum' }), 1, 1, 'SNS notification delivery failures');
    alarm('ProviderFailureAlarm', new cloudwatch.Metric({ namespace: 'FOGMODE', metricName: 'ProviderCallFailures', period: Duration.minutes(5), statistic: 'Sum' }), 5, 2, 'Railway provider call failures (API Lambda logs)');
    alarm('EvaluationFailureAlarm', new cloudwatch.Metric({ namespace: 'FOGMODE', metricName: 'JourneyEvaluationFailures', period: Duration.minutes(10), statistic: 'Sum' }), 3, 1, 'Journey evaluations failed (rail data unavailable)');

    new cloudwatch.Dashboard(this, 'OpsDashboard', {
      dashboardName: name('operations'),
      widgets: [
        [
          new cloudwatch.GraphWidget({ title: 'API requests / 4xx / 5xx', left: [httpApi.metricCount({ period: Duration.minutes(5) }), httpApi.metricClientError({ period: Duration.minutes(5) }), httpApi.metricServerError({ period: Duration.minutes(5) })] }),
          new cloudwatch.GraphWidget({ title: 'API Lambda p50 / p95 duration', left: [apiFn.metricDuration({ period: Duration.minutes(5), statistic: 'p50' }), apiFn.metricDuration({ period: Duration.minutes(5), statistic: 'p95' })] }),
        ],
        [
          new cloudwatch.GraphWidget({ title: 'Lambda errors (API / Ingest / Evaluate)', left: [apiFn.metricErrors({ period: Duration.minutes(5) }), ingestFn.metricErrors({ period: Duration.minutes(5) }), evaluateFn.metricErrors({ period: Duration.minutes(5) })] }),
          new cloudwatch.GraphWidget({ title: 'FOG MODE metrics (provider failures, evaluation failures, alerts)', left: [
            new cloudwatch.Metric({ namespace: 'FOGMODE', metricName: 'ProviderCallFailures', period: Duration.minutes(5), statistic: 'Sum' }),
            new cloudwatch.Metric({ namespace: 'FOGMODE', metricName: 'JourneyEvaluationFailures', period: Duration.minutes(5), statistic: 'Sum' }),
            new cloudwatch.Metric({ namespace: 'FOGMODE', metricName: 'AlertsCreated', period: Duration.minutes(5), statistic: 'Sum' }),
          ] }),
        ],
        [
          new cloudwatch.GraphWidget({ title: 'DynamoDB consumed capacity', left: [table.metricConsumedReadCapacityUnits({ period: Duration.minutes(5) }), table.metricConsumedWriteCapacityUnits({ period: Duration.minutes(5) })] }),
          new cloudwatch.GraphWidget({ title: 'SNS notifications (delivered / failed) & DLQ', left: [
            new cloudwatch.Metric({ namespace: 'AWS/SNS', metricName: 'NumberOfNotificationsDelivered', dimensionsMap: { TopicName: alertsTopic.topicName }, period: Duration.minutes(5), statistic: 'Sum' }),
            new cloudwatch.Metric({ namespace: 'AWS/SNS', metricName: 'NumberOfNotificationsFailed', dimensionsMap: { TopicName: alertsTopic.topicName }, period: Duration.minutes(5), statistic: 'Sum' }),
            dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
          ] }),
        ],
      ],
    });

    // ------------------------------------------------------------------ Outputs
    new CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint, description: 'API base URL (VITE_API_URL)' });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: userPoolClient.userPoolClientId, description: 'VITE_COGNITO_USER_POOL_CLIENT_ID' });
    new CfnOutput(this, 'AwsRegion', { value: this.region, description: 'VITE_COGNITO_REGION' });
    new CfnOutput(this, 'WebUrl', { value: webUrl, description: 'Open FOG MODE here' });
    new CfnOutput(this, 'ProviderSecretName', { value: providerSecret.secretName, description: 'Put {"RAILRADAR_API_KEY":"..."} here to enable live data' });
    new CfnOutput(this, 'AlertsTopicArn', { value: alertsTopic.topicArn, description: 'Subscribe passenger endpoints (email/SMS) to receive alerts' });
    new CfnOutput(this, 'OpsAlarmTopicArn', { value: opsAlarmTopic.topicArn, description: 'Subscribe the on-call operator to alarms' });
    new CfnOutput(this, 'EventBusName', { value: bus.eventBusName });
    new CfnOutput(this, 'TableName', { value: table.tableName });
  }
}
