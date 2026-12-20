/**
 * Minimal .env loader for the local development server only.
 * Loads services/backend/.env (or ./.env in the current directory).
 * Values already set in the shell win. It is never used by the Lambda handlers.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function parseEnvLine(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const cleaned = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
  const eq = cleaned.indexOf('=');
  if (eq <= 0) return null;
  const key = cleaned.slice(0, eq).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;
  let value = cleaned.slice(eq + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return [key, value];
}

const candidates = [
  path.resolve(process.cwd(), '.env'),
  fileURLToPath(new URL('../../.env', import.meta.url)),
];

for (const file of candidates) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (parsed && process.env[parsed[0]] === undefined) process.env[parsed[0]] = parsed[1];
  }
  break;
}
