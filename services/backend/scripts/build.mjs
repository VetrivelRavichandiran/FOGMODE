// Bundles each Lambda entry point into a single ESM file with esbuild.
// The CDK stack uses these bundles for the Lambda code assets.
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const entries = ['api', 'ingest', 'evaluate'];
const outdir = resolve(root, 'dist', 'lambda');

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

for (const name of entries) {
  await build({
    entryPoints: [resolve(root, 'src', 'lambdas', `${name}.ts`)],
    outfile: resolve(outdir, `${name}.mjs`),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: true,
    banner: {
      js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
    },
    // AWS SDK v3 is provided by the Node.js 20 Lambda runtime.
    external: ['@aws-sdk/*'],
    logLevel: 'info',
  });
}
console.log('Lambda bundles written to', outdir);
