// Runs the generated Postman collection against a running generated app (ADR 0074): every request must answer with a status
// that the contract names, and the records it makes must be created, changed and removed.
// CONTRACT_APP_DIR: a built NestJS project with auth.mode jwt, DATABASE_URL: its migrated, empty
// database, as a role that row-level security binds (an app with tenants refuses any other).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const app = process.env.CONTRACT_APP_DIR;
const PORT = 3998;
const BASE = `http://127.0.0.1:${PORT}`;
const ROLES = ['ROLE_USER', 'ROLE_EDITOR', 'ROLE_ADMIN'];
const NEWMAN = 'newman@6.2.3';

function token(secret, claims) {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const text = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ iat: now, nbf: now, exp: now + 600, ...claims })}`;
  return `${text}.${createHmac('sha256', secret).update(text).digest('base64url')}`;
}

async function ready(server) {
  for (let i = 0; i < 60; i += 1) {
    if (server.exitCode !== null) throw new Error('The app stopped while it started.');
    if (await fetch(`${BASE}/api/health/ready`).then(r => r.ok, () => false)) return;
    await sleep(500);
  }
  throw new Error('The app did not start in 30 seconds.');
}

/** In a multi-tenant app: a tenant with the caller as its administrator. Returns its id. */
async function makeTenant(accessToken) {
  const call = async (method, path, body) => {
    const response = await fetch(`${BASE}/api/platform/tenants${path}`, { method, headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${method} ${path}: ${response.status}`);
    return response.json();
  };
  const { id } = await call('POST', '', { slug: 'contract', name: 'Contract' });
  await call('PUT', `/${id}/members/contract`, { roles: ROLES });
  return id;
}

test('the Postman collection runs against the generated app', { skip: app ? false : 'set CONTRACT_APP_DIR and DATABASE_URL' }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'stackfoundry-postman-'));
  const secret = randomBytes(32).toString('hex');
  const auth = { JWT_ISSUER: 'contract', JWT_AUDIENCE: 'contract-api', JWT_SECRET: secret };
  const server = spawn('node', ['dist/main.js'], { cwd: join(app, 'apps/api'), env: { ...process.env, ...auth, NODE_ENV: 'development', PORT: String(PORT), METRICS_PORT: '9598' }, stdio: ['ignore', 'ignore', 'inherit'] });
  try {
    await ready(server);
    const files = join(app, 'packages/contracts/postman');
    const accessToken = token(secret, { sub: 'contract', iss: auth.JWT_ISSUER, aud: auth.JWT_AUDIENCE, roles: [...ROLES, 'ROLE_PLATFORM_ADMIN'] });
    const environment = JSON.parse(readFileSync(join(files, 'environment.generated.json'), 'utf8'));
    const tenant = environment.values.some(v => v.key === 'tenantId') ? ['--env-var', `tenantId=${await makeTenant(accessToken)}`] : [];
    const report = join(out, 'report.json');
    const run = await promisify(execFile)('npx', ['--yes', NEWMAN, 'run', join(files, 'collection.generated.json'), '-e', join(files, 'environment.generated.json'),
      '--env-var', `baseUrl=${BASE}`, '--env-var', `accessToken=${accessToken}`, ...tenant, '--timeout-request', '10000', '--ignore-redirects', '--reporters', 'json', '--reporter-json-export', report],
    { cwd: out, timeout: 300_000, maxBuffer: 1 << 26 }).catch(error => error);
    const { executions, failures } = JSON.parse(readFileSync(report, 'utf8')).run;
    assert.deepEqual(failures.map(f => `${f.source.name}: ${f.error.message}`), []);
    assert.equal(run.code ?? 0, 0);
    // A contract that only ever answers 400 would pass the check above.
    const wrong = (label, expected) => executions.filter(e => label.test(e.item.name) && e.response.code !== expected).map(e => `${e.item.name}: ${e.response.code}`);
    assert.deepEqual(wrong(/^(Create|Clone) (?!access|event)/, 201), []);
    assert.deepEqual(wrong(/^(Replace|Update) (?!access)/, 200), []);
    assert.deepEqual(wrong(/^Delete (?!access)/, 204), []);
  } finally {
    server.kill();
    rmSync(out, { recursive: true, force: true });
  }
});
