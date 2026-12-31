// Starts what the suites need around the service: the issuer of the access tokens, and the service itself.
import { spawn } from 'node:child_process';
import { createHmac, generateKeyPairSync, randomBytes, sign as signBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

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
  const [program, ...parameters] = command;
  const child = spawn(program, parameters, { stdio: ['ignore', 'ignore', 'inherit'], ...options });
  const ended = new Promise(resolve => child.once('error', resolve).once('exit', resolve));
  const stop = async () => {
    child.kill('SIGTERM');
    await Promise.race([ended, sleep(15_000, undefined, { ref: false }).then(() => child.kill('SIGKILL'))]);
  };
  for (const limit = Date.now() + START_LIMIT_MS; Date.now() < limit; await sleep(250)) {
    if (child.exitCode !== null || child.pid === undefined) throw new Error(`The service stopped while it started (${command.join(' ')}).`);
    if (await fetch(`${url}/api/health/ready`).then(r => r.ok, () => false)) return stop;
  }
  await stop();
  throw new Error(`The service was not ready after ${START_LIMIT_MS / 1000} seconds.`);
}
