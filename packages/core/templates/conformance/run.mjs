// Runs the conformance suites (ADR 0063) against this project's service, whatever language it is written in.
//
//   DATABASE_URL=... node tests/conformance/run.generated.mjs [suite ...]
//
// The database must be migrated, and must be one you can throw away. Every other variable of the environment goes to the
// service as it is, so CACHE_URL, MESSAGING_URL and the others work as in production. Variables of the suites:
//   CONFORMANCE_COMMAND             how to start the service (default: "service.start" of model.generated.json)
//   CONFORMANCE_PORT                its port (default 3997); the next six serve the signing key, the metrics, gRPC, a stand-in for the
//                                   provider of a language model and one for other services, with its log
//   CONFORMANCE_OWNER_DATABASE_URL  the owner of the database, where tenants get their own schema or database
//   TEST_STORAGE_URL                an S3-compatible server for the files (http://key:secret@host:port); each run makes a bucket
//   TEST_SEARCH_URL                 an Elasticsearch server (http://user:password@host:port); each run has indexes of its own
//   TEST_MONGO_URL                  a disposable MongoDB; each run leaves a database conformance_... behind
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBucket, deleteBucket } from './lib/s3.mjs';
import { dropIndex } from './lib/search.mjs';
import { createSecrets, startProject } from './lib/service.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '..', '..');
const model = JSON.parse(readFileSync(join(HERE, 'model.generated.json'), 'utf8'));
const suiteName = file => basename(file).replace(/\..*$/, '');

const ROOMY = { API_DOCS_ENABLED: 'false', RATE_LIMIT_PER_MINUTE: '100000', RATE_LIMIT_LOGIN_PER_MINUTE: '10000', ACCESS_RULES_REFRESH_MS: '100', JOBS_POLL_MS: '200', BROADCAST_POLL_MS: '200' };
// In a cache the requests of the other suites still count, unless this service has keys of its own.
const TIGHT = { RATE_LIMIT_PER_MINUTE: '5', RATE_LIMIT_LOGIN_PER_MINUTE: '2', AI_REQUESTS_PER_MINUTE: '2', AI_API_KEY: '', AI_BASE_URL: '', TRUST_PROXY: 'true', CACHE_KEY_PREFIX: `conformance:limits:${randomUUID()}` };

async function runRound(files, settings, secrets) {
  const service = await startProject(ROOT, model, secrets, settings);
  try {
    const tests = spawn(process.execPath, ['--test', '--test-concurrency=1', ...(process.env.CI ? ['--test-reporter=tap'] : []), ...files], {
      stdio: 'inherit', env: { ...process.env, ...service.suites },
    });
    return await new Promise(resolve => tests.once('exit', code => resolve(code === 0)));
  } finally {
    await service.stop();
  }
}

const wanted = process.argv.slice(2);
const files = readdirSync(join(HERE, 'suites')).filter(file => wanted.length === 0 || wanted.includes(suiteName(file)));
if (files.length === 0) throw new Error(`There is no suite ${wanted.join(', ')}.`);
const secrets = createSecrets(model.auth === 'jwt');
const bucket = model.features.storage ? secrets.storage : undefined;
if (bucket) await createBucket(bucket);
// The suite of the limits needs a service with a tight one; all others share a service.
const limited = files.filter(file => suiteName(file) === 'limits');
let passed = true;
for (const [chosen, settings] of [[files.filter(file => !limited.includes(file)), ROOMY], [limited, TIGHT]]) {
  if (chosen.length) passed = (await runRound(chosen.map(file => join(HERE, 'suites', file)), settings, secrets)) && passed;
}
// Some servers keep a bucket that still holds objects; it only takes a little space.
if (bucket) await deleteBucket(bucket).catch(() => {});
if (model.features.search && secrets.search) for (const entity of model.entities.filter(e => e.search.length)) await dropIndex(secrets.search, entity);
process.exitCode = passed ? 0 : 1;
