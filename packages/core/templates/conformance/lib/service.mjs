// Starts what the suites need around the service: the issuer of the access tokens, and the service itself.
import { spawn } from 'node:child_process';
import { createHmac, generateKeyPairSync, randomBytes, sign as signBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ownerSettings, startOwner } from './owner.mjs';
import { providerSettings } from './provider.mjs';
import { searchAt, searchSettings } from './search.mjs';
import { storageAt, storageSettings } from './s3.mjs';

const START_LIMIT_MS = 120_000;

/** What signs the access tokens: a shared secret (HS256), or a key pair whose public half the service fetches (RS256). */
export function createKey(shared) {
  if (shared) return { alg: 'HS256', secret: randomBytes(48).toString('base64') };
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const about = { kid: 'conformance', alg: 'RS256', use: 'sig' };
  return { ...about, private: privateKey.export({ format: 'jwk' }), public: { ...publicKey.export({ format: 'jwk' }), ...about } };
}

/** A signed JSON Web Token. */
export function signToken(key, claims) {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const text = `${part({ alg: key.alg, typ: 'JWT', ...(key.kid ? { kid: key.kid } : {}) })}.${part(claims)}`;
  const signature = key.secret ? createHmac('sha256', key.secret).update(text).digest() : signBytes('sha256', Buffer.from(text), { key: key.private, format: 'jwk' });
  return `${text}.${signature.toString('base64url')}`;
}

/** The settings with which the service checks tokens of this key. A public key is served on a port of its own. */
export async function publishKey(key, port) {
  if (key.secret) return { env: { JWT_SECRET: key.secret, JWT_JWKS_URL: '' }, close: () => undefined };
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json').end(JSON.stringify({ keys: [key.public] }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return { env: { JWT_SECRET: '', JWT_JWKS_URL: `http://127.0.0.1:${port}/keys`, OIDC_JWKS_URL: `http://127.0.0.1:${port}/keys` }, close: () => server.close() };
}

/** Runs a command to its end and fails when it fails. */
export async function run(command, options) {
  const [program, ...parameters] = command;
  const child = spawn(program, parameters, { stdio: ['ignore', 'ignore', 'inherit'], ...options });
  const code = await new Promise((resolve, reject) => child.once('error', reject).once('exit', resolve));
  if (code !== 0) throw new Error(`${command.join(' ')} ended with ${code}`);
}

/** Starts the service and waits until it says that it is ready. */
export async function startService(command, url, options) {
  const askReady = () => fetch(`${url}/api/health/ready`);
  if (await askReady().then(() => true, () => false)) throw new Error(`Something else already answers at ${url}. Choose another CONFORMANCE_PORT.`);
  const [program, ...parameters] = command;
  const child = spawn(program, parameters, { stdio: ['ignore', 'ignore', 'inherit'], ...options });
  const ended = new Promise(resolve => child.once('error', resolve).once('exit', resolve));
  const stop = async () => {
    child.kill('SIGTERM');
    await Promise.race([ended, sleep(15_000, undefined, { ref: false }).then(() => child.kill('SIGKILL'))]);
  };
  for (const limit = Date.now() + START_LIMIT_MS; Date.now() < limit; await sleep(250)) {
    if (child.exitCode !== null || child.pid === undefined) throw new Error(`The service stopped while it started (${command.join(' ')}).`);
    if (await askReady().then(r => r.ok, () => false)) return stop;
  }
  await stop();
  throw new Error(`The service was not ready after ${START_LIMIT_MS / 1000} seconds.`);
}

/** What the suites and the service must agree on for one run. `shared`: the tokens are signed with a shared secret. */
export function createSecrets(shared) {
  return {
    key: createKey(shared), issuer: 'https://conformance.example', audience: 'conformance-api',
    metrics: randomBytes(32).toString('hex'), jobs: randomBytes(32).toString('hex'),
    cache: { url: process.env.CACHE_URL || process.env.TEST_CACHE_URL, prefix: `conformance:${randomBytes(8).toString('hex')}`, key: randomBytes(32).toString('base64') },
    ...(process.env.TEST_STORAGE_URL ? { storage: storageAt(process.env.TEST_STORAGE_URL, `conformance-${randomBytes(6).toString('hex')}`) } : {}),
    ...(process.env.TEST_MONGO_URL ? { documents: { url: process.env.TEST_MONGO_URL, database: `conformance_${randomBytes(6).toString('hex')}` } } : {}),
    ...(process.env.TEST_SEARCH_URL ? { search: searchAt(process.env.TEST_SEARCH_URL, `conformance-${randomBytes(6).toString('hex')}`) } : {}),
  };
}

/**
 * Starts the built service of the project in `root` on CONFORMANCE_PORT, with its signing key, its metrics, gRPC, the
 * stand-in for a model provider and the one for other services on the next six ports. `suites` are the variables that lib/api and the scripts of the recovery read.
 */
export async function startProject(root, model, secrets, settings = {}) {
  const port = Number(process.env.CONFORMANCE_PORT || 3997);
  const url = `http://127.0.0.1:${port}`;
  const own = process.env.CONFORMANCE_COMMAND?.split(' ');
  const documents = secrets.documents && model.entities.some(e => e.store === 'document') ? { MONGO_URL: secrets.documents.url, MONGO_DATABASE: secrets.documents.database } : {};
  const keys = await publishKey(secrets.key, port + 1);
  let closeOwner;
  const close = () => { keys.close(); closeOwner?.(); };
  try {
    if (model.remote) closeOwner = await startOwner(model.remote, port + 5);
    const stop = await startService(own ?? model.service.start, url, {
      cwd: join(root, own ? '.' : model.service.directory),
      env: {
        NODE_ENV: 'test', LOG_LEVEL: 'error', DATABASE_SSL: 'false', DATABASE_MIGRATIONS_RUN: 'false', STORAGE_BUCKET: 'nothing-is-kept', ...process.env,
        PORT: String(port), METRICS_PORT: String(port + 2), METRICS_TOKEN: secrets.metrics, JOBS_TRIGGER_TOKEN: secrets.jobs,
        TRACING_TRUST_PARENT: 'true',
        ...(model.features.cache && secrets.cache.url ? { CACHE_URL: secrets.cache.url, CACHE_KEY_PREFIX: secrets.cache.prefix, CACHE_ENCRYPTION_KEY: secrets.cache.key } : {}),
        ...(model.features.storage && secrets.storage ? storageSettings(secrets.storage) : {}),
        ...(model.features.search && secrets.search ? searchSettings(secrets.search) : {}),
        ...documents,
        ...(model.ask ? providerSettings(model.ask.provider, port + 4) : {}),
        ...(model.remote ? ownerSettings(model.remote, port + 5) : {}),
        GRPC_ENABLED: 'true', GRPC_WEB_ENABLED: 'true', GRPC_HOST: '127.0.0.1', GRPC_PORT: String(port + 3),
        ...keys.env, JWT_ISSUER: secrets.issuer, JWT_AUDIENCE: secrets.audience, OIDC_ISSUER_URL: secrets.issuer, OIDC_AUDIENCE: secrets.audience, ...settings,
      },
    });
    return {
      suites: { CONFORMANCE_URL: url, CONFORMANCE_METRICS_URL: `http://127.0.0.1:${port + 2}/metrics`, CONFORMANCE_GRPC_URL: `http://127.0.0.1:${port + 3}`, CONFORMANCE_PROVIDER_PORT: String(port + 4), CONFORMANCE_OWNER_LOG_URL: `http://127.0.0.1:${port + 6}`, CONFORMANCE_SECRETS: JSON.stringify(secrets), ...documents },
      stop: () => stop().finally(close),
    };
  } catch (error) {
    close();
    throw error;
  }
}
