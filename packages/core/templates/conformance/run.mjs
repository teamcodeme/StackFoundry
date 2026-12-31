// Runs the conformance suites (ADR 0063) against this project's service, whatever language it is written in.
//
//   DATABASE_URL=... node tests/conformance/run.generated.mjs [suite ...]
//
// The database must be migrated, and must be one you can throw away. Every other variable of the environment goes to the
// service as it is, so CACHE_URL, MESSAGING_URL and the others work as in production. Variables of the suites:
//   CONFORMANCE_COMMAND             how to start the service (default: "service.start" of model.generated.json)
//   CONFORMANCE_PORT                its port (default 3997); the next two ports serve the signing key and the metrics
//   CONFORMANCE_OWNER_DATABASE_URL  the owner of the database, where tenants get their own schema or database
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKey, publishKey, startService } from './lib/service.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '..', '..');
const model = JSON.parse(readFileSync(join(HERE, 'model.generated.json'), 'utf8'));
const suiteName = file => basename(file).replace(/\..*$/, '');

const ROOMY = { API_DOCS_ENABLED: 'false', RATE_LIMIT_PER_MINUTE: '100000', RATE_LIMIT_LOGIN_PER_MINUTE: '10000', ACCESS_RULES_REFRESH_MS: '100', JOBS_POLL_MS: '200', BROADCAST_POLL_MS: '200' };
const TIGHT = { RATE_LIMIT_PER_MINUTE: '5', TRUST_PROXY: 'true' };

async function runRound(files, env, secrets) {
  const port = Number(process.env.CONFORMANCE_PORT || 3997);
  const url = `http://127.0.0.1:${port}`;
  const keys = await publishKey(secrets.key, port + 1);
  const command = process.env.CONFORMANCE_COMMAND?.split(' ') ?? model.service.start;
  try {
    const stop = await startService(command, url, {
      cwd: join(ROOT, process.env.CONFORMANCE_COMMAND ? '.' : model.service.directory),
      env: {
        NODE_ENV: 'test', LOG_LEVEL: 'error', DATABASE_SSL: 'false', DATABASE_MIGRATIONS_RUN: 'false', ...process.env,
        PORT: String(port), METRICS_PORT: String(port + 2), METRICS_TOKEN: secrets.metrics, JOBS_TRIGGER_TOKEN: secrets.jobs,
        ...keys.env, JWT_ISSUER: secrets.issuer, JWT_AUDIENCE: secrets.audience, OIDC_ISSUER_URL: secrets.issuer, OIDC_AUDIENCE: secrets.audience, ...env,
      },
    });
    try {
      const tests = spawn(process.execPath, ['--test', '--test-concurrency=1', ...(process.env.CI ? ['--test-reporter=tap'] : []), ...files], {
        stdio: 'inherit',
        env: { ...process.env, CONFORMANCE_URL: url, CONFORMANCE_METRICS_URL: `http://127.0.0.1:${port + 2}/metrics`, CONFORMANCE_SECRETS: JSON.stringify(secrets) },
      });
      return await new Promise(resolve => tests.once('exit', code => resolve(code === 0)));
    } finally {
      await stop();
    }
  } finally {
    keys.close();
  }
}

const wanted = process.argv.slice(2);
const files = readdirSync(join(HERE, 'suites')).filter(file => wanted.length === 0 || wanted.includes(suiteName(file)));
if (files.length === 0) throw new Error(`There is no suite ${wanted.join(', ')}.`);
const secrets = {
  key: createKey(model.auth === 'jwt'), issuer: 'https://conformance.example', audience: 'conformance-api',
  metrics: randomBytes(32).toString('hex'), jobs: randomBytes(32).toString('hex'),
};
// The suite of the limits needs a service with a tight one; all others share a service.
const limited = files.filter(file => suiteName(file) === 'limits');
let passed = true;
for (const [chosen, settings] of [[files.filter(file => !limited.includes(file)), ROOMY], [limited, TIGHT]]) {
  if (chosen.length) passed = (await runRound(chosen.map(file => join(HERE, 'suites', file)), settings, secrets)) && passed;
}
process.exitCode = passed ? 0 : 1;
