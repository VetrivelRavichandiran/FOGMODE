#!/usr/bin/env npx tsx
// Loads infra/.env when present. Shell values passed with -c or env variables win.
import './load-env.js';
import { App } from 'aws-cdk-lib';
import * as path from 'node:path';
import { parseStage, STAGES } from '../lib/config.js';
import { FogModeStack } from '../lib/fogmode-stack.js';

const outdir = process.env.CDK_OUTDIR || path.resolve(process.cwd(), 'cdk.out');
const app = new App({ outdir });
const stage = parseStage((app.node.tryGetContext('stage') as string | undefined) ?? process.env.FOGMODE_STAGE ?? 'dev');
const cfg = STAGES[stage];
const account = (app.node.tryGetContext('account') as string | undefined) || process.env.CDK_ACCOUNT || cfg.account || undefined;
const region = (app.node.tryGetContext('region') as string | undefined) || process.env.CDK_REGION || cfg.region;
const allowedOrigins = ((app.node.tryGetContext('allowedOrigins') as string | undefined) ?? process.env.ALLOWED_ORIGINS ?? '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const appBaseUrl = ((app.node.tryGetContext('appBaseUrl') as string | undefined) ?? process.env.APP_BASE_URL ?? '').trim() || null;
// Optional SNS email endpoints. AWS sends a confirmation email; delivery starts after the recipient confirms.
const alertEmail = ((app.node.tryGetContext('alertEmail') as string | undefined) ?? process.env.ALERT_EMAIL ?? '').trim() || null;
const opsEmail = ((app.node.tryGetContext('opsEmail') as string | undefined) ?? process.env.OPS_EMAIL ?? '').trim() || null;

new FogModeStack(app, `FogModeStack-${stage}`, {
  cfg,
  env: account ? { account, region } : { region },
  allowedOrigins,
  appBaseUrl,
  alertEmail,
  opsEmail,
  description: `FOG MODE — real-time railway connection intelligence (${stage})`,
});

const assembly = app.synth();
console.log(`FOG MODE CDK synth complete (stage: ${stage}) -> ${assembly.directory}`);
