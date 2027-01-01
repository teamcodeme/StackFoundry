import { GENERATED_JS } from './header.js';

/** apps/composer/tests/management.test.generated.mjs: the management API against real PostgreSQL and a Keycloak stand-in (ADR 0059). */
export function managementTest(): string {
  return GENERATED_JS + TEST;
}

const TEST = String.raw`// The managed gateway (ADR 0059): copies and composed APIs made at runtime, opening and closing them, clients, the audit log,
// and what must never work. Needs PostgreSQL: TEST_DATABASE_URL (or DATABASE_URL) with the right to create a database and
// a role. Services and Keycloak's admin API are stand-ins; the CI of StackFoundry runs the same flow on a real Keycloak.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import dns from 'node:dns';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import pg from 'pg';
import { loadConfig } from '../src/config.generated.mjs';
import { compile } from '../src/management/definitions.generated.mjs';
import { readCatalog } from '../src/management/discovery.generated.mjs';
import { loadCatalog } from '../src/management/index.generated.mjs';
import { migrate } from '../src/management/migrate.generated.mjs';
import { router } from '../src/management/router.generated.mjs';
import { StoreUnavailable, createStore } from '../src/management/store.generated.mjs';
import { buildServer, loadCompositions } from '../src/server.generated.mjs';

const OWNER = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!OWNER && process.env.CI) throw new Error('TEST_DATABASE_URL is required in CI');
const LEAK = 'LEAK-' + randomBytes(6).toString('hex');
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port)));
const dbUrl = (url, change) => { const u = new URL(url); change(u); return u.toString(); };

const catalog = loadCatalog();
const [service, resources] = Object.entries(catalog.services).find(([, r]) => Object.keys(r).length);
const [resource, { fields }] = Object.entries(resources)[0];
const filterable = Object.keys(fields).find(f => f !== 'id' && fields[f].filters.includes('equals') && !fields[f].parameter);
const shown = ['id'].concat(filterable ? [filterable] : []);
const hidden = Object.keys(fields).find(f => !shown.includes(f));
const copyOf = over => Object.assign({ kind: 'copy', name: 'test-copy', path: '/test/copy', source: { service, resource }, fields: shown }, over);
const composed = over => Object.assign({ kind: 'composition', name: 'test-view', path: '/test/{recordId}/view', steps: { record: { service, call: 'GET /api/' + resource + '/{path.recordId}' }, all: { service, call: 'GET /api/' + resource, optional: true } }, response: { id: '{record.id}', total: '{count(all.items)}' } }, over);

describe('the definition check', () => {
  const problems = def => compile(def, catalog).errors.join('\n');
  it('accepts a copy and a composition', () => {
    assert.equal(problems(copyOf()), '');
    assert.equal(problems(composed()), '');
  });
  it('refuses what the generator refuses, and what only a caller at runtime would try', () => {
    assert.match(problems(null), /expected an object/);
    assert.match(problems({}), /kind/);
    assert.match(problems(copyOf({ fields: ['id', 'nope'] })), /no field "nope"/);
    assert.match(problems(copyOf({ source: { service, resource: 'constructor' } })), /no resource/);
    assert.match(problems(copyOf({ source: { service: '__proto__', resource } })), /no resource/);
    assert.match(problems(copyOf({ exposure: 'open' })), /needs rateLimit/);
    assert.match(problems(copyOf({ path: '/a/../b' })), /path/);
    assert.match(problems(copyOf({ surprise: 1 })), /surprise: unknown key/);
    if (hidden) assert.match(problems(copyOf({ filters: [hidden] })), /not one of the returned fields/);
    assert.match(problems(composed({ response: { x: '{record.nope}' } })), /no field 'nope'/);
    assert.match(problems(composed({ response: JSON.parse('{"__proto__": {"x": 1}}') })), /not a valid name/);
    assert.match(problems(composed({ steps: { a: { service, call: 'GET /api/' + resource + '/{b.page}' }, b: { service, call: 'GET /api/' + resource, query: { page: '{a.id}' } } }, response: { x: 1 } })), /cycle/);
    assert.match(problems(composed({ steps: { a: { service, call: 'GET /api/' + resource, as: 'caller' } }, response: { x: 1 } })), /as: service/);
    assert.match(problems(composed({ steps: { a: { service, call: 'DELETE /api/' + resource } }, response: { x: 1 } })), /expected GET/);
  });
  it('checks what an API says callers may send', () => {
    const request = r => problems(composed({ request: r }));
    assert.equal(request({ path: { recordId: { type: 'uuid' } }, query: { state: { values: ['NEW', 'OLD'], default: 'NEW' }, n: { type: 'integer', min: 1, max: 5 } } }), '');
    assert.match(request({ path: { other: {} } }), /no parameter other/);
    assert.match(request({ query: { n: { type: 'regex' } } }), /type: expected/);
    assert.match(request({ query: { n: { type: 'integer', min: 5, max: 1 } } }), /min is above max/);
    assert.match(request({ query: { n: { type: 'integer', max: 5, default: 6 } } }), /not a value this parameter takes/);
    assert.match(request({ query: { n: { required: true, default: 'x' } } }), /a required parameter has none/);
    assert.match(request(JSON.parse('{"query": {"__proto__": {}}}')), /expected a name/);
    assert.match(problems(composed({ response: { x: '{query.n}' } })), /not declared/);
  });
  it('keeps the name and the path of a version in step', () => {
    assert.equal(problems(copyOf({ name: 'a-v2', versionOf: 'a', version: 'v2', path: '/v2/a' })), '');
    assert.match(problems(copyOf({ name: 'b', versionOf: 'a', version: 'v2', path: '/v2/a' })), /is named a-v2/);
    assert.match(problems(copyOf({ name: 'a-v2', versionOf: 'a', version: 'v2', path: '/a' })), /below .v2/);
    assert.match(problems(copyOf({ version: 'v2' })), /versionOf/);
  });
  it('prefers exact segments, decodes each segment once and never crosses a slash', () => {
    const find = router([{ name: 'a', path: '/x/:id', params: ['id'], exposure: 'open' }, { name: 'b', path: '/x/y', params: [], exposure: 'open' }]);
    assert.equal(find('/open/x/y').api.name, 'b');
    assert.deepEqual(find('/open/x/a%2Fb').params, { id: 'a/b' });
    assert.equal(find('/open/x/%'), undefined);
    assert.equal(find('/open/x'), undefined);
    assert.equal(find('/open/x/a/b'), undefined);
    assert.equal(find('/api/compose/x/y'), undefined);
    assert.equal(find('/open/constructor'), undefined);
  });
});

describe('the management API', { skip: OWNER ? false : 'set TEST_DATABASE_URL to run against PostgreSQL' }, () => {
  const suffix = randomBytes(6).toString('hex');
  const database = 'composer_test_' + suffix;
  const role = 'composer_app_' + suffix;
  const password = randomBytes(18).toString('hex');
  const secret = randomBytes(24).toString('base64url');
  const adminSecret = randomBytes(24).toString('base64url');
  const discoverySecret = randomBytes(24).toString('base64url');
  const cluster = { items: [], asked: [] };
  let keys, issuer, stub, stubUrl, app, other, base, otherBase, owner, env;
  let keycloakDown = false;
  let sourceStatus = 200;
  const seen = [];
  const clients = new Map();
  const roles = new Set();

  const token = async (claims, audience = 'composer-api') => new SignJWT(Object.assign({ preferred_username: 'tester' }, claims, { realm_access: { roles: claims.roles || [] } }))
    .setProtectedHeader({ alg: 'ES256', kid: 'test' }).setIssuer(issuer).setAudience(audience).setSubject('tester-id').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);

  /** Just enough of Keycloak's admin REST API. */
  function keycloak(req, res, path, body) {
    const answer = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(value === undefined ? '' : JSON.stringify(value)); };
    if (keycloakDown) return answer(500);
    if (req.headers.authorization !== 'Bearer composer-admin-token') return answer(401);
    const rest = path.slice('/admin/realms/test/clients'.length).split('/').slice(1);
    if (!rest.length && req.method === 'GET') return answer(200, [...clients.values()].filter(c => c.clientId === new URL(req.url, 'http://x').searchParams.get('clientId')));
    if (!rest.length && req.method === 'POST') {
      if (clients.has(body.clientId)) return answer(409);
      clients.set(body.clientId, Object.assign({}, body, { id: 'id-' + body.clientId, secret: randomBytes(16).toString('hex') }));
      return answer(201);
    }
    const c = [...clients.values()].find(x => x.id === rest[0]);
    if (!c) return answer(404);
    if (rest[1] === 'client-secret') { if (req.method === 'POST') c.secret = randomBytes(16).toString('hex'); return answer(200, { type: 'secret', value: c.secret }); }
    if (rest[1] === 'roles') { if (req.method === 'POST') { roles.add(body.name); return answer(201); } roles.delete(decodeURIComponent(rest[2])); return answer(204); }
    if (rest[1] === 'protocol-mappers') {
      if (req.method === 'POST') { c.protocolMappers.push(Object.assign({ id: randomBytes(4).toString('hex') }, body)); return answer(201); }
      c.protocolMappers = c.protocolMappers.filter(m => m.id !== rest[3]);
      return answer(204);
    }
    if (req.method === 'DELETE') { clients.delete(c.clientId); return answer(204); }
    return answer(405);
  }

  before(async () => {
    owner = new pg.Client({ connectionString: OWNER });
    await owner.connect();
    await owner.query('CREATE DATABASE ' + database);
    await owner.query('CREATE ROLE ' + role + " LOGIN NOSUPERUSER PASSWORD '" + password + "'");
    const url = dbUrl(OWNER, u => { u.pathname = '/' + database; });
    assert.deepEqual(await migrate({ url, ssl: false }, role), ['0001-gateway-store', '0002-plans-and-usage', '0003-services']);
    assert.deepEqual(await migrate({ url, ssl: false }, role), [], 'a second run changes nothing');

    keys = await generateKeyPair('ES256');
    const jwk = Object.assign(await exportJWK(keys.publicKey), { kid: 'test', alg: 'ES256', use: 'sig' });
    clients.set('composer-api', { id: 'id-composer-api', clientId: 'composer-api', protocolMappers: [] });
    clients.set('made-by-hand', { id: 'id-made-by-hand', clientId: 'made-by-hand', attributes: {}, protocolMappers: [] });
    stub = createServer(async (req, res) => {
      const path = req.url.split('?')[0];
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const text = Buffer.concat(chunks).toString();
      if (path === '/jwks') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ keys: [jwk] })); }
      if (path === '/token') {
        const who = Buffer.from((req.headers.authorization || '').slice(6), 'base64').toString();
        const id = who === 'composer-service:' + secret ? 'composer-service-token' : who === 'composer-admin:' + adminSecret ? 'composer-admin-token' : who === 'composer-discovery:' + discoverySecret ? 'token for ' + new URLSearchParams(text).get('scope') : undefined;
        res.writeHead(id ? 200 : 401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(id ? { access_token: id, expires_in: 300 } : { error: 'invalid_client' }));
      }
      if (path.startsWith('/api/v1/namespaces/')) {
        cluster.asked.push({ url: req.url, authorization: req.headers.authorization });
        res.writeHead(path.includes('/closed/') ? 403 : 200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ metadata: {}, items: cluster.items }));
      }
      if (path.startsWith('/admin/realms/test/clients')) return keycloak(req, res, path, text ? JSON.parse(text) : undefined);
      seen.push({ url: req.url, authorization: req.headers.authorization });
      const m = /^\/api\/([a-z0-9-]+)(?:\/([^/]+))?$/.exec(path);
      const record = id => Object.assign(Object.fromEntries(Object.keys(fields).map(f => [f, LEAK + f])), Object.fromEntries(shown.map(f => [f, f + '-value'])), { id });
      res.writeHead(m ? sourceStatus : 404, { 'content-type': 'application/json' });
      res.end(sourceStatus !== 200 ? '{}' : JSON.stringify(m && m[2] ? record(decodeURIComponent(m[2])) : { items: [record('a'), record('b')], page: 0, size: 20, total: 2 }));
    });
    stubUrl = await listen(stub);
    issuer = stubUrl + '/realms/test';
    env = {
      NODE_ENV: 'test', OIDC_ISSUER_URL: issuer, OIDC_JWKS_URL: stubUrl + '/jwks', COMPOSER_TOKEN_URL: stubUrl + '/token', COMPOSER_CLIENT_SECRET: secret,
      COMPOSER_ADMIN_CLIENT_SECRET: adminSecret, TRUST_PROXY: 'true', GATEWAY_POLL_MS: '200', GATEWAY_USAGE_SYNC_MS: '100', DATABASE_URL: dbUrl(url, u => { u.username = role; u.password = password; }),
    };
    for (const s of Object.keys(catalog.services)) env[s.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_URL'] = stubUrl;
    app = await buildServer({ config: loadConfig(env), logger: false });
    base = await app.listen({ port: 0, host: '127.0.0.1' });
    // A second replica: it must follow the first one's changes.
    other = await buildServer({ config: loadConfig(env), logger: false });
    otherBase = await other.listen({ port: 0, host: '127.0.0.1' });
  });

  after(async () => {
    await app?.close();
    await other?.close();
    stub?.closeAllConnections();
    stub?.close();
    if (owner) {
      // The pools say goodbye without waiting for PostgreSQL, so wait for it here: a forced drop would cut them off.
      const open = async () => (await owner.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [database])).rows[0].n;
      for (let i = 0; i < 50 && await open() > 0; i++) await new Promise(r => { setTimeout(r, 100); });
      await owner.query('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE)').catch(() => {});
      await owner.query('DROP ROLE IF EXISTS ' + role).catch(() => {});
      await owner.end();
    }
  });

  const as = async (claims, method, path, body, at = base, from = undefined) => {
    const headers = claims ? { authorization: 'Bearer ' + await token(claims) } : {};
    if (from) headers['x-forwarded-for'] = from;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(at + path, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : undefined };
  };
  const admin = (method, path, body) => as({ roles: ['gateway:admin'] }, method, '/api/gateway' + path, body);
  const setState = (name, state) => admin('POST', '/apis/' + name + '/state', { state });
  const must = async (status, promise) => { const r = await promise; assert.equal(r.status, status, r.text); return r.body; };
  const eventually = async check => { for (let i = 0; ; i++) { if (await check()) return; assert.ok(i < 50, 'the other replica never followed'); await new Promise(r => setTimeout(r, 100)); } };

  it('needs a token with the role gateway:admin on every route', async () => {
    for (const [method, path] of [['GET', '/apis'], ['POST', '/apis'], ['GET', '/catalog'], ['POST', '/clients'], ['DELETE', '/clients/x1'], ['GET', '/audit'], ['POST', '/preview']]) {
      assert.equal((await as(undefined, method, '/api/gateway' + path, method === 'POST' ? {} : undefined)).status, 401, path);
      assert.equal((await as({ roles: ['ROLE_ADMIN', 'api:test-copy'] }, method, '/api/gateway' + path, method === 'POST' ? {} : undefined)).status, 403, path);
    }
    const foreign = await fetch(base + '/api/gateway/apis', { headers: { authorization: 'Bearer ' + await token({ roles: ['gateway:admin'] }, service + '-api') } });
    assert.equal(foreign.status, 401);
  });

  it('serves the admin screen with a strict policy, and only its own files', async () => {
    const page = await fetch(base + '/gateway/');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(!/<script(?![^>]*\ssrc=)|<style|\sstyle=|\son[a-z]+=/.test(html), 'nothing inline, so the policy can forbid it');
    const policy = page.headers.get('content-security-policy');
    for (const part of ["default-src 'none'", "script-src 'self'", "connect-src 'self' " + new URL(issuer).origin, "frame-ancestors 'none'", "require-trusted-types-for 'script'"]) assert.ok(policy.includes(part), part);
    for (const file of [...html.matchAll(/(?:src|href)="([a-z.]+)"/g)].map(m => m[1])) assert.equal((await fetch(base + '/gateway/' + file)).status, 200, file);
    assert.deepEqual(await (await fetch(base + '/gateway/config.json')).json(), { issuer, clientId: 'gateway-console', discovery: false });
    for (const path of ['/gateway/package.json', '/gateway/..%2fserver.generated.mjs', '/gateway/%2e%2e/config.generated.mjs']) assert.equal((await fetch(base + path)).status, 404, path);
    const off = await buildServer({ config: loadConfig(Object.assign({}, env, { GATEWAY_CONSOLE: 'false' })), logger: false });
    try { assert.equal((await off.inject('/gateway/')).statusCode, 404); } finally { await off.close(); }
  });

  it('makes a closed copy that shows only the chosen fields, live on both replicas once published', async () => {
    const made = await must(201, admin('POST', '/apis', { definition: copyOf() }));
    assert.equal(made.state, 'draft');
    assert.deepEqual(made.next, ['published']);
    assert.equal((await as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy')).status, 404, 'a draft is not served');
    await must(200, setState('test-copy', 'published'));
    assert.ok(roles.has('api:test-copy'), 'the role for people exists in Keycloak');
    assert.equal((await as(undefined, 'GET', '/api/compose/test/copy')).status, 401);
    assert.equal((await as({ roles: ['ROLE_USER'] }, 'GET', '/api/compose/test/copy')).status, 403);
    seen.length = 0;
    const list = await as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy');
    assert.equal(list.status, 200, list.text);
    assert.ok(!list.text.includes(LEAK), 'a field outside the copy left the gateway');
    assert.deepEqual(Object.keys(list.body).sort(), ['items', 'page', 'size', 'total']);
    assert.deepEqual(Object.keys(list.body.items[0]).sort(), [...shown].sort());
    const one = await must(200, as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy/a%2Fb'));
    assert.deepEqual(Object.keys(one).sort(), [...shown].sort());
    assert.ok(seen.some(x => x.url === '/api/' + resource + '/a%2Fb'), 'the id stays one path segment');
    assert.ok(seen.every(x => x.authorization === 'Bearer composer-service-token'), 'the services see the composer\'s own account');
    await eventually(async () => (await as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy', undefined, otherBase)).status === 200);
  });

  it('passes on paging, sorting and filters of the shown fields only, and values as plain text', async () => {
    const get = q => as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy?' + q);
    seen.length = 0;
    if (filterable) {
      assert.equal((await get(filterable + '.equals=' + encodeURIComponent('{path.x}&size=1'))).status, 200);
      assert.equal(new URL(seen[0].url, 'http://x').searchParams.get(filterable + '.equals'), '{path.x}&size=1');
    }
    assert.equal((await get('page=1&size=100')).status, 200);
    for (const q of ['size=101', 'size=0', 'page=-1', 'page=1&page=2', 'include=secret', 'nope.equals=1', 'sort=nope', 'id.like=1', '__proto__.equals=1'].concat(hidden ? [(fields[hidden].parameter || hidden) + '.equals=1', 'sort=' + hidden] : [])) assert.equal((await get(q)).status, 400, q);
    sourceStatus = 400;
    assert.equal((await get('page=1')).status, 400, 'the source refuses a value');
    sourceStatus = 503;
    const down = await get('page=1');
    sourceStatus = 200;
    assert.equal(down.status, 503);
    assert.equal(down.headers.get('retry-after'), '5');
  });

  it('opens and closes an API: the address follows, and an open one is rate limited', async () => {
    assert.equal((await admin('POST', '/apis/test-copy/exposure', { exposure: 'open' })).status, 422, 'no rate limit');
    const open = await must(200, admin('POST', '/apis/test-copy/exposure', { exposure: 'open', rateLimit: { perMinute: 5 } }));
    assert.equal(open.url, '/open/test/copy');
    assert.equal((await as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy')).status, 404);
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await as(undefined, 'GET', '/open/test/copy', undefined, base, '192.0.2.1')).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
    await must(200, admin('POST', '/apis/test-copy/exposure', { exposure: 'authenticated', rateLimit: { perMinute: 1000 } }));
    assert.equal((await as(undefined, 'GET', '/open/test/copy')).status, 404, 'closed at once');
    await eventually(async () => (await as(undefined, 'GET', '/open/test/copy', undefined, otherBase)).status === 404);
  });

  it('makes a composed API, previews it first and serves it', async () => {
    const preview = await must(200, admin('POST', '/preview', { definition: composed(), params: { recordId: 'r1' } }));
    assert.deepEqual(preview, { data: { id: 'r1', total: 2 }, partial: [] });
    assert.equal((await admin('POST', '/preview', { definition: composed() })).status, 400, 'a parameter is missing');
    await must(201, admin('POST', '/apis', { definition: composed() }));
    await must(200, setState('test-view', 'published'));
    assert.deepEqual(await must(200, as({ roles: ['api:test-view'] }, 'GET', '/api/compose/test/r1/view')), { id: 'r1', total: 2 });
  });

  it('refuses bad definitions, taken names and paths, and lost updates', async () => {
    const bad = await admin('POST', '/apis', { definition: copyOf({ name: 'bad', path: '/bad', fields: ['nope'] }) });
    assert.equal(bad.status, 422);
    assert.match(bad.body.errors[0], /no field/);
    assert.equal(bad.headers.get('content-type'), 'application/problem+json; charset=utf-8');
    assert.equal((await admin('POST', '/apis', { definition: copyOf({ path: '/elsewhere' }) })).status, 409, 'the name is taken');
    assert.equal((await admin('POST', '/apis', { definition: copyOf({ name: 'second' }) })).status, 409, 'the path is taken');
    assert.equal((await admin('POST', '/apis', { definition: composed({ name: 'third', path: '/test/copy/{recordId}' }) })).status, 409, 'the copy serves its records there');
    for (const c of loadCompositions()) assert.equal((await admin('POST', '/apis', { definition: copyOf({ name: c.name, path: '/free' }) })).status, 409, 'a generated composition has this name');
    const { revision } = await must(200, admin('GET', '/apis/test-copy'));
    const next = { definition: copyOf({ description: 'changed', rateLimit: { perMinute: 1000 } }), revision };
    const results = await Promise.all([admin('PUT', '/apis/test-copy', next), admin('PUT', '/apis/test-copy', next)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], 'one of two simultaneous edits wins');
    assert.equal((await admin('PUT', '/apis/test-copy', { definition: copyOf() })).status, 400, 'no revision');
    assert.equal((await admin('POST', '/apis', '{"definition":')).status, 400);
    assert.equal((await admin('POST', '/apis', JSON.stringify({ definition: 'x'.repeat(140000) }))).status, 413);
  });

  it('makes a client with an id and a secret, and lets it call only its APIs', async () => {
    const made = await must(201, admin('POST', '/clients', { clientId: 'test-partner', name: 'Test partner', apis: ['test-copy'] }));
    assert.equal(made.clientSecret, clients.get('test-partner').secret);
    const rep = clients.get('test-partner');
    assert.equal(rep.publicClient, false);
    assert.equal(rep.standardFlowEnabled, false);
    assert.equal(rep.directAccessGrantsEnabled, false);
    assert.equal(rep.fullScopeAllowed, false);
    assert.deepEqual(rep.protocolMappers.map(m => m.config.role).filter(Boolean), ['composer-api.api:test-copy']);
    const listed = await admin('GET', '/clients');
    assert.ok(!listed.text.includes(made.clientSecret), 'the secret is shown once');
    // The token it had before a change: the gateway checks the assignment too, so taking an API away works at once.
    const partner = { azp: 'test-partner', roles: ['api:test-copy', 'api:test-view'] };
    assert.equal((await as(partner, 'GET', '/api/compose/test/copy')).status, 200);
    assert.equal((await as(partner, 'GET', '/api/compose/test/r1/view')).status, 403, 'not assigned');
    await must(200, admin('PUT', '/clients/test-partner/apis', { apis: ['test-view'] }));
    assert.deepEqual(rep.protocolMappers.map(m => m.config.role).filter(Boolean), ['composer-api.api:test-view']);
    assert.equal((await as(partner, 'GET', '/api/compose/test/copy')).status, 403);
    assert.equal((await as(partner, 'GET', '/api/compose/test/r1/view')).status, 200);
    const rotated = await must(200, admin('POST', '/clients/test-partner/secret'));
    assert.notEqual(rotated.clientSecret, made.clientSecret);
    assert.equal((await admin('POST', '/clients', { clientId: 'test-partner' })).status, 409);
    assert.equal((await admin('POST', '/clients', { clientId: 'made-by-hand' })).status, 409, 'an existing Keycloak client is never taken over');
    assert.ok(clients.has('made-by-hand'));
    assert.equal((await admin('PUT', '/clients/test-partner/apis', { apis: ['nope'] })).status, 422);
  });

  it('revokes a client at once, even while Keycloak is down', async () => {
    const partner = { azp: 'test-partner', roles: ['api:test-view'] };
    keycloakDown = true;
    const r = await admin('DELETE', '/clients/test-partner');
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('retry-after'), '5');
    assert.equal((await as(partner, 'GET', '/api/compose/test/r1/view')).status, 403);
    assert.equal((await admin('POST', '/clients', { clientId: 'never-made' })).status, 503);
    keycloakDown = false;
    await must(204, admin('DELETE', '/clients/test-partner'));
    assert.ok(!clients.has('test-partner'));
  });

  it('holds a client to its plan, counted over both replicas', async () => {
    assert.equal((await admin('POST', '/plans', { name: 'small' })).status, 400, 'no limit');
    assert.equal((await admin('POST', '/plans', { name: 'small', perDay: 0 })).status, 400);
    await must(201, admin('POST', '/plans', { name: 'small', perDay: 6 }));
    assert.equal((await admin('POST', '/plans', { name: 'small', perDay: 6 })).status, 409);
    assert.equal((await admin('POST', '/clients', { clientId: 'plan-partner', plan: 'nope' })).status, 422);
    assert.ok(!clients.has('plan-partner'));
    const made = await must(201, admin('POST', '/clients', { clientId: 'plan-partner', apis: ['test-copy', 'test-view'], plan: 'small' }));
    assert.equal(made.plan, 'small');
    const partner = { azp: 'plan-partner', roles: ['api:test-copy', 'api:test-view'] };
    const get = at => as(partner, 'GET', '/api/compose/test/copy', undefined, at, '192.0.2.10');
    await eventually(async () => (await must(200, as({ roles: ['gateway:admin'] }, 'GET', '/api/gateway/clients/plan-partner', undefined, otherBase))).plan === 'small');
    await new Promise(r => setTimeout(r, 400));
    for (let i = 0; i < 3; i++) assert.equal((await get(base)).status, 200);
    await eventually(async () => (await must(200, as({ roles: ['gateway:admin'] }, 'GET', '/api/gateway/clients/plan-partner', undefined, otherBase))).used.day === 3);
    for (let i = 0; i < 3; i++) assert.equal((await get(otherBase)).status, 200);
    const over = await get(otherBase);
    assert.equal(over.status, 429);
    assert.match(over.body.detail, /small allows 6 calls per day/);
    assert.ok(Number(over.headers.get('retry-after')) >= 1);
    await eventually(async () => (await admin('GET', '/clients/plan-partner')).body.used.day === 6);
    assert.equal((await get(base)).status, 429, 'the first replica knows too');
    assert.equal((await admin('GET', '/clients/plan-partner')).body.used.day, 6, 'a refused call is not counted');
    await must(200, admin('PUT', '/plans/small', { perDay: 1000, perMinute: 500 }));
    assert.equal((await get(base)).status, 200, 'a higher limit holds at once');
    assert.equal((await admin('DELETE', '/plans/small')).status, 409, 'in use');
  });

  it('lets a plan replace the default limit per address, and only that one', async () => {
    const call = (claims, from) => as(claims, 'GET', '/api/compose/test/r1/view', undefined, base, from);
    const many = async (claims, from) => (await Promise.all(Array.from({ length: 65 }, () => call(claims, from)))).filter(r => r.status === 429).length;
    assert.equal(await many({ azp: 'some-app', roles: ['api:test-view'] }, '192.0.2.11'), 5, '60 a minute without a plan');
    assert.equal(await many({ azp: 'plan-partner', roles: ['api:test-view'] }, '192.0.2.12'), 0);
    await must(200, admin('PUT', '/clients/plan-partner/plan', { plan: null }));
    assert.equal((await call({ azp: 'plan-partner', roles: ['api:test-view'] }, '192.0.2.12')).status, 429);
    await must(204, admin('DELETE', '/plans/small'));
  });

  it('reports who called what', async () => {
    const usage = async q => (await must(200, admin('GET', '/usage?' + q))).items;
    // The other replica saves its counts within a sync.
    await eventually(async () => (await usage('by=client&api=test-copy')).some(i => i.key === 'plan-partner' && i.served === 7 && i.limited === 2));
    const [api] = await usage('api=test-view&client=plan-partner');
    assert.equal(api.key, 'test-view');
    assert.equal(api.served, 65);
    assert.ok(api.averageMs >= 0 && api.maxMs >= api.averageMs);
    assert.deepEqual((await usage('by=outcome&client=plan-partner')).map(i => i.key).sort(), ['limited', 'served']);
    assert.equal((await usage('by=day&client=plan-partner')).reduce((n, i) => n + i.calls, 0), 7 + 2 + 65 + 1);
    assert.deepEqual(await usage('from=2001-01-01&to=2001-01-02'), []);
    for (const q of ['by=constructor', 'by=api&by=client', 'from=x', 'from=2001-01-01', 'from=2100-01-01', 'nope=1']) assert.equal((await admin('GET', '/usage?' + q)).status, 400, q);
    await must(204, admin('DELETE', '/clients/plan-partner'));
  });

  it('serves two versions side by side; the old one points to the new one', async () => {
    const roleOld = { roles: ['api:test-copy'] };
    assert.equal((await admin('POST', '/apis/test-copy/versions', { version: 'v1' })).status, 400);
    const made = await must(201, admin('POST', '/apis/test-copy/versions', { version: 'v2' }));
    assert.deepEqual([made.name, made.version, made.versionOf, made.url, made.state, made.role], ['test-copy-v2', 'v2', 'test-copy', '/api/compose/v2/test/copy', 'draft', 'api:test-copy-v2']);
    assert.equal((await admin('POST', '/apis/test-copy/versions', { version: 'v2' })).status, 409);
    assert.equal((await admin('POST', '/apis/test-copy/state', { state: 'blocked', deprecateOlder: true })).status, 400);
    await must(200, admin('POST', '/apis/test-copy-v2/state', { state: 'published', deprecateOlder: true }));
    assert.equal((await as(roleOld, 'GET', '/api/compose/v2/test/copy')).status, 403, 'a version has its own role');
    assert.equal((await as({ roles: ['api:test-copy-v2'] }, 'GET', '/api/compose/v2/test/copy')).status, 200);
    const old = await as(roleOld, 'GET', '/api/compose/test/copy/a%2Fb');
    assert.equal(old.status, 200, 'the old version keeps working');
    assert.match(old.headers.get('deprecation'), /^@\d{10}$/);
    assert.equal(old.headers.get('link'), '</api/compose/v2/test/copy/a%2Fb>; rel="successor-version"');
    const third = await must(201, admin('POST', '/apis/test-copy-v2/versions', { version: 'v3' }));
    assert.deepEqual([third.name, third.url], ['test-copy-v3', '/api/compose/v3/test/copy']);
    await must(204, admin('DELETE', '/apis/test-copy-v3'));
    await must(200, setState('test-copy-v2', 'draft'));
    await must(204, admin('DELETE', '/apis/test-copy-v2'));
    await must(200, setState('test-copy', 'published'));
    const again = await as(roleOld, 'GET', '/api/compose/test/copy');
    assert.equal(again.headers.get('deprecation'), null);
  });

  it('refuses a call that does not fit the declared request before any service is called', async () => {
    const definition = composed({
      name: 'test-search', path: '/test/{recordId}/search', response: { id: '{record.id}', n: '{query.n}', flag: '{query.flag}', word: '{query.word}' },
      request: { path: { recordId: { type: 'uuid' } }, query: { n: { type: 'integer', min: 1, max: 100, default: 20 }, flag: { type: 'boolean' }, word: { values: ['a', 'b'], required: true }, day: { type: 'date' } } },
      steps: { record: { service, call: 'GET /api/' + resource + '/{path.recordId}' }, all: { service, call: 'GET /api/' + resource, query: { size: 5, page: '{query.n}' } } },
    });
    const id = '0190b0a0-0000-7000-8000-000000000001';
    assert.deepEqual((await must(200, admin('POST', '/preview', { definition, params: { recordId: id }, query: { word: 'b' } }))).data, { id, n: 20, flag: null, word: 'b' });
    await must(201, admin('POST', '/apis', { definition }));
    await must(200, setState('test-search', 'published'));
    const get = (q, at = id) => as({ roles: ['api:test-search'] }, 'GET', '/api/compose/test/' + at + '/search?' + q);
    seen.length = 0;
    assert.deepEqual(await must(200, get('word=a&n=7&flag=true&day=2027-02-28')), { id, n: 7, flag: true, word: 'a' });
    assert.ok(seen.some(x => new URL(x.url, 'http://x').searchParams.get('page') === '7'));
    seen.length = 0;
    for (const q of ['', 'word=c', 'word=a&word=b', 'word=a&n=0', 'word=a&n=1.5', 'word=a&n=101', 'word=a&n=', 'word=a&flag=yes', 'word=a&day=2027-02-30', 'word=a&extra=1', 'word=a&__proto__=1']) {
      const r = await get(q);
      assert.equal(r.status, 400, q);
      assert.match(r.body.detail, /arameter/);
    }
    assert.equal((await get('word=a', 'not-a-uuid')).status, 400);
    assert.deepEqual(seen, [], 'no service was called');
    await must(200, setState('test-search', 'draft'));
    await must(204, admin('DELETE', '/apis/test-search'));
  });

  it('keeps every revision and brings an earlier one back as a new one', async () => {
    const before = await must(200, admin('GET', '/apis/test-copy'));
    const first = (await must(200, admin('GET', '/apis/test-copy/revisions'))).items;
    assert.deepEqual(first.map(i => i.revision), Array.from({ length: before.revision }, (_, i) => before.revision - i));
    const opened = first.find(i => i.definition.exposure === 'open');
    await must(200, admin('POST', '/apis/test-copy/revisions/' + opened.revision + '/restore'));
    assert.equal((await as(undefined, 'GET', '/open/test/copy', undefined, base, '192.0.2.2')).status, 200, 'served as it was then');
    const back = await must(200, admin('POST', '/apis/test-copy/revisions/' + before.revision + '/restore'));
    assert.equal(back.revision, before.revision + 2);
    assert.deepEqual(back.definition, before.definition);
    assert.equal((await as(undefined, 'GET', '/open/test/copy')).status, 404);
    for (const n of ['0', '9999', 'x', '1.5', '99999999999']) assert.equal((await admin('POST', '/apis/test-copy/revisions/' + n + '/restore')).status, 404, n);
  });

  it('blocks a client, a user or an address range, from every API and never from the management API', async () => {
    const caller = { roles: ['api:test-copy'], azp: 'some-app' };
    const get = from => as(caller, 'GET', '/api/compose/test/copy', undefined, base, from);
    assert.equal((await admin('POST', '/blocks', { kind: 'address', value: 'example.com', reason: 'x' })).status, 400);
    assert.equal((await admin('POST', '/blocks', { kind: 'address', value: '0.0.0.0/0', reason: 'x' })).status, 400, 'a block is never everyone');
    assert.equal((await admin('POST', '/blocks', { kind: 'client', value: 'some-app' })).status, 400, 'no reason');
    assert.equal((await admin('POST', '/blocks', { kind: 'client', value: 'some-app', reason: 'x' + String.fromCharCode(0) })).status, 400, 'a NUL character');
    assert.equal((await admin('POST', '/blocks', { kind: 'client', value: 'some-app', reason: 'x', expiresAt: '2001-01-01T00:00:00Z' })).status, 400);
    for (const [kind, value] of [['client', 'some-app'], ['user', 'tester-id']]) {
      const made = await must(201, admin('POST', '/blocks', { kind, value, reason: 'test' }));
      assert.equal((await get()).status, 403, kind);
      await must(204, admin('DELETE', '/blocks/' + made.id));
      assert.equal((await get()).status, 200, kind);
    }
    const range = await must(201, admin('POST', '/blocks', { kind: 'address', value: '203.0.113.0/24', reason: 'test' }));
    assert.equal((await get('203.0.113.9')).status, 403);
    assert.equal((await get('198.51.100.1, 203.0.113.9')).status, 403, 'the address the proxy added counts, not the one the caller wrote');
    assert.equal((await get('203.0.113.9, 198.51.100.1')).status, 200);
    assert.equal((await get('::ffff:203.0.113.9')).status, 403, 'the same address written as IPv6');
    const manage = await as({ roles: ['gateway:admin'] }, 'GET', '/api/gateway/blocks', undefined, base, '203.0.113.9');
    assert.equal(manage.status, 200, 'an administrator can always undo a block');
    assert.equal(manage.body.items.length, 1);
    await must(204, admin('DELETE', '/blocks/' + range.id));
    const short = await must(201, admin('POST', '/blocks', { kind: 'client', value: 'some-app', reason: 'test', expiresAt: new Date(Date.now() + 1500).toISOString() }));
    assert.equal((await get()).status, 403);
    await eventually(async () => (await get()).status === 200);
    await must(204, admin('DELETE', '/blocks/' + short.id));
    assert.equal((await admin('DELETE', '/blocks/' + short.id)).status, 404);
  });

  it('takes an API through its lifecycle: blocked, deprecated, retired, deleted with its role', async () => {
    const caller = { roles: ['api:test-view'] };
    const get = () => as(caller, 'GET', '/api/compose/test/r1/view');
    assert.equal((await admin('DELETE', '/apis/test-view')).status, 409, 'it is in service');
    assert.equal((await setState('test-view', 'retired')).status, 409, 'deprecate it first');
    assert.equal((await setState('test-view', 'constructor')).status, 400);
    await must(200, setState('test-view', 'blocked'));
    assert.equal((await get()).status, 503);
    await must(200, setState('test-view', 'published'));
    assert.equal((await get()).status, 200);
    await must(200, setState('test-view', 'deprecated'));
    const old = await get();
    assert.equal(old.status, 200);
    assert.match(old.headers.get('deprecation'), /^@\d{10}$/);
    assert.equal((await admin('POST', '/clients', { clientId: 'late-partner', apis: ['test-view'] })).status, 422, 'no new clients');
    assert.ok(!clients.has('late-partner'));
    await must(200, setState('test-view', 'retired'));
    assert.equal((await get()).status, 404);
    assert.equal((await setState('test-view', 'published')).status, 409, 'retired is final');
    await must(204, admin('DELETE', '/apis/test-view'));
    assert.ok(!roles.has('api:test-view'), 'a later API with this name starts without callers');
    assert.equal((await admin('GET', '/apis/test-view')).status, 404);
  });

  it('writes every change to a log the composer cannot change', async () => {
    const { items } = await must(200, admin('GET', '/audit?limit=200'));
    for (const action of ['api.create', 'api.published', 'api.open', 'api.close', 'api.update', 'api.restore', 'api.blocked', 'api.deprecated', 'api.retired', 'api.delete', 'block.create', 'block.delete', 'client.create', 'client.assign', 'client.rotate-secret', 'client.plan', 'client.delete', 'plan.create', 'plan.update', 'plan.delete']) assert.ok(items.some(i => i.action === action), action);
    assert.ok(items.every(i => i.actor === 'tester-id (tester)' && i.requestId));
    assert.ok(!JSON.stringify(items).includes('ecret":'), 'no secret in the audit log');
    const page = await must(200, admin('GET', '/audit?limit=2'));
    assert.equal(page.items.length, 2);
    assert.ok(BigInt((await must(200, admin('GET', '/audit?limit=2&before=' + page.next))).items[0].id) < BigInt(page.next));
    const c = new pg.Client({ connectionString: env.DATABASE_URL });
    await c.connect();
    try {
      for (const sql of ['UPDATE audit_log SET actor = $1', 'DELETE FROM audit_log WHERE actor <> $1', 'UPDATE gateway_revision SET created_by = $1', 'DELETE FROM migrations WHERE name <> $1']) await assert.rejects(c.query(sql, ['x']), /permission denied/);
      await assert.rejects(c.query('CREATE TABLE x (id int)'), /permission denied/);
    } finally { await c.end(); }
  });

  it('finds services of other projects, and lets an administrator connect one', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'composer-cluster-'));
    writeFileSync(join(folder, 'token'), 'pod-token\n');
    writeFileSync(join(folder, 'ca.crt'), '');
    const invoices = { invoices: { entity: 'Invoice', fields: { id: { filters: ['equals'], sortable: true }, total: { filters: [], sortable: false }, note: { filters: [], sortable: false } } } };
    const offered = (name, resources, spec) => ({
      metadata: { name, labels: { 'app.kubernetes.io/part-of': 'finance-app' }, annotations: { 'stackfoundry.io/gateway-catalog': typeof resources === 'string' ? resources : JSON.stringify(resources) } },
      spec: Object.assign({ type: 'ClusterIP', clusterIP: '10.0.0.1', ports: [{ name: 'http', port: Number(new URL(stubUrl).port) }] }, spec),
    });
    cluster.items = [offered('billing-api', invoices), offered('odd-api', '{"a b": {}}'), offered('outside', invoices, { type: 'ExternalName', externalName: 'evil.example', clusterIP: undefined })];
    // The names of the cluster, without a cluster.
    const lookup = dns.lookup;
    dns.lookup = (host, options, done) => lookup(host === 'billing-api.finance.svc.cluster.local' ? '127.0.0.1' : host, options, done);
    const joined = await buildServer({ config: loadConfig(Object.assign({}, env, { GATEWAY_DISCOVERY_NAMESPACES: 'finance, closed', KUBERNETES_API_URL: stubUrl, KUBERNETES_TOKEN_DIR: folder, COMPOSER_DISCOVERY_CLIENT_SECRET: discoverySecret, APP_ENVIRONMENT: 'staging' })), logger: false });
    try {
      const at = await joined.listen({ port: 0, host: '127.0.0.1' });
      const here = (method, path, body) => as({ roles: ['gateway:admin'] }, method, '/api/gateway' + path, body, at);
      assert.equal((await as({ roles: ['ROLE_ADMIN'] }, 'GET', '/api/gateway/services', undefined, at)).status, 403);
      const { items, namespaces } = await must(200, here('POST', '/services/look'));
      assert.deepEqual(items.map(i => [i.id, i.state]), [['billing-api.finance', 'found'], ['odd-api.finance', 'unreadable']], 'and never a name outside the cluster');
      assert.deepEqual(namespaces.map(n => [n.name, n.problem]), [['finance', null], ['closed', 'this gateway may not list its services']]);
      assert.equal(items[0].project, 'finance-app');
      assert.equal(cluster.asked[0].authorization, 'Bearer pod-token');
      assert.match(decodeURIComponent(cluster.asked[0].url), /stackfoundry\.io\/environment=staging/);

      const definition = { kind: 'copy', name: 'invoices', path: '/invoices', source: { service: 'billing-api.finance', resource: 'invoices' }, fields: ['id', 'total'] };
      assert.equal((await here('POST', '/apis', { definition })).status, 422, 'found is not connected');
      assert.equal((await here('POST', '/services/odd-api.finance/connect', {})).status, 422);
      assert.equal((await here('POST', '/services/nope.finance/connect', {})).status, 404);
      sourceStatus = 403;
      assert.equal((await must(200, here('POST', '/services/billing-api.finance/connect', {}))).access, 'refused', 'connected, and Keycloak still decides');
      sourceStatus = 200;
      assert.equal((await must(200, here('POST', '/services/billing-api.finance/connect', {}))).access, 'ok');
      await must(201, here('POST', '/apis', { definition }));
      await must(200, here('POST', '/apis/invoices/state', { state: 'published' }));
      seen.length = 0;
      const page = await must(200, as({ roles: ['api:invoices'] }, 'GET', '/api/compose/invoices', undefined, at));
      assert.deepEqual(Object.keys(page.items[0]).sort(), ['id', 'total']);
      assert.deepEqual(seen.map(x => x.authorization), ['Bearer token for billing-api.finance'], 'a token for this service only');
      assert.equal((await here('DELETE', '/services/billing-api.finance')).status, 409, 'an API uses it');

      // The other project renames a field: nothing changes here until someone takes it over.
      const { total, ...others } = invoices.invoices.fields;
      cluster.items = [offered('billing-api', { invoices: { entity: 'Invoice', fields: { ...others, amount: total } } })];
      const changed = (await must(200, here('POST', '/services/look'))).items[0];
      assert.equal(changed.state, 'changed');
      assert.deepEqual([changed.changes.added, changed.changes.removed, changed.usedBy], [['invoices.amount'], ['invoices.total'], ['invoices']]);
      const refused = await here('POST', '/services/billing-api.finance/connect', {});
      assert.equal(refused.status, 409);
      assert.match(refused.body.errors[0], /^invoices: fields: no field "total"/);
      assert.equal((await as({ roles: ['api:invoices'] }, 'GET', '/api/compose/invoices', undefined, at)).status, 200);

      cluster.items = [];
      assert.equal((await must(200, here('POST', '/services/look'))).items[0].state, 'missing');
      await must(200, here('POST', '/apis/invoices/state', { state: 'draft' }));
      await must(204, here('DELETE', '/apis/invoices'));
      await must(204, here('DELETE', '/services/billing-api.finance'));
      assert.deepEqual((await must(200, here('GET', '/services'))).items, []);
      const actions = (await must(200, here('GET', '/audit?limit=200'))).items.map(i => i.action);
      for (const action of ['service.connect', 'service.update', 'service.disconnect']) assert.ok(actions.includes(action), action);
      assert.equal((await admin('GET', '/services')).status, 404, 'a gateway without discovery has no such address');
    } finally {
      dns.lookup = lookup;
      sourceStatus = 200;
      await joined.close();
      rmSync(folder, { recursive: true });
    }
  });

  it('takes over from another project only what it understands', () => {
    const fields = { id: { filters: ['equals'], sortable: 'yes', extra: 1 } };
    assert.deepEqual(readCatalog(JSON.stringify({ things: { entity: 'Thing', fields, url: 'http://evil.example' } })), { things: { entity: 'Thing', fields: { id: { filters: ['equals'], sortable: false } } } });
    for (const odd of ['', '[]', '{}', '{"things": {}}', '{"../x": {"entity": "X", "fields": {"id": {"filters": []}}}}', '{"things": {"entity": "X", "fields": {"id": {"filters": ["like"]}}}}', '{"things": {"entity": "X", "fields": {"id": {"filters": [], "parameter": "a&b"}}}}', '{"__proto__": {"entity": "X", "fields": {"id": {"filters": []}}}}']) assert.throws(() => readCatalog(odd), /cannot be read/, odd);
  });

  it('outlives a store that closes a connection while it is in use', async () => {
    // A stand-in that says goodbye in the same packet as its answer, as PostgreSQL may do when it restarts.
    const part = (type, body) => { const head = Buffer.alloc(5); head.write(type); head.writeInt32BE(body.length + 4, 1); return Buffer.concat([head, body]); };
    const bye = part('E', Buffer.from('SFATAL\0C57P01\0Mterminating connection due to administrator command\0\0'));
    const ready = part('Z', Buffer.from('I'));
    for (const early of [true, false]) {
      const server = createTcpServer(socket => {
        socket.on('error', () => {});
        socket.once('data', () => {
          socket.write(Buffer.concat([part('R', Buffer.alloc(4)), ready].concat(early ? [bye] : [])));
          socket.once('data', () => socket.write(Buffer.concat([part('C', Buffer.from('SELECT 0\0')), ready, bye])));
        });
      });
      const address = await listen(server);
      const store = createStore({ url: address.replace('http:', 'postgres:') + '/x', ssl: false }, { warn() {} });
      try {
        if (early) await assert.rejects(store.query('SELECT 1'), StoreUnavailable);
        else assert.deepEqual(await store.query('SELECT 1'), []);
        await new Promise(r => { setImmediate(r); });
      } finally {
        await store.close();
        server.close();
      }
    }
  });

  it('keeps serving while the store is down, and says so to administrators', async () => {
    const pid = 'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()';
    await owner.query('ALTER DATABASE ' + database + ' ALLOW_CONNECTIONS false');
    await owner.query(pid, [database]);
    try {
      const r = await admin('GET', '/apis');
      assert.equal(r.status, 503, r.text);
      assert.equal((await as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy')).status, 200);
      const fresh = await buildServer({ config: loadConfig(env), logger: false });
      try {
        const at = await fresh.listen({ port: 0, host: '127.0.0.1' });
        assert.equal((await fetch(at + '/healthz')).status, 200);
        assert.equal((await fetch(at + '/open/anything')).status, 503, 'nothing is known yet: not a 404');
        await owner.query('ALTER DATABASE ' + database + ' ALLOW_CONNECTIONS true');
        await eventually(async () => (await as({ roles: ['api:test-copy'] }, 'GET', '/api/compose/test/copy', undefined, at)).status === 200);
      } finally { await fresh.close(); }
    } finally { await owner.query('ALTER DATABASE ' + database + ' ALLOW_CONNECTIONS true'); }
    await eventually(async () => (await admin('GET', '/apis')).status === 200);
  });
});
`;
