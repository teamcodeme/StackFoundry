import type { EntityModel, FieldModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { sharedRateLimitTest, sharesRateLimits } from '../cache/rate-limit.js';
import { includableRelations } from '../entity/includes.js';
import { entityOperations } from '../entity/operations.js';

const header = (what: string) => lines(
  GENERATED_TS,
  `// ${what}`,
  "import assert from 'node:assert/strict';",
  "import { randomUUID } from 'node:crypto';",
  "import { after, before, describe, it } from 'node:test';",
  "import { startTestApp, type TestApp } from '../support/test-app.js';",
);

/** Comparable wire value of a field (instants are normalised, everything else compared as JSON). */
const same = (f: FieldModel, a: string, b: string) => (f.kind === 'instant' || f.kind === 'zonedDateTime')
  ? `assert.equal(Date.parse(${a}), Date.parse(String(${b})))`
  : (f.kind === 'float' || f.kind === 'double') ? `assert.ok(Math.abs(Number(${a}) - Number(${b})) < 1e-3)`
    : f.kind === 'decimal' ? `assert.equal(Number(${a}), Number(${b}))`
      : `assert.deepEqual(${a}, ${b})`;

/** tests/generated/contract/<entity>.contract.test.ts */
export function contractTest(e: EntityModel, m: ProjectModel): string {
  // Shared reference data (global entities) is written with the platform role and no tenant header.
  const platform = m.tenancy.mode !== 'single' && e.scope === 'global';
  const out = contractTestBody(e, m);
  return platform ? out.replace("admin = await t.admin();", 'admin = await t.platformAdmin();').replace(/\{ token: admin/g, '{ token: admin, tenant: null') : out;
}

function contractTestBody(e: EntityModel, m: ProjectModel): string {
  const title = q(`${e.name} API contract`);
  const base = `/api/${e.resource}`;
  if (e.exampleBlocker) {
    return file(lines(header(`${e.name}: contract tests need a valid example.`), '', `describe(${title}, () => {`, `  it.skip(${q(`full CRUD (skipped: ${e.exampleBlocker})`)}, () => {});`, '});').replace("import assert from 'node:assert/strict';\nimport { randomUUID } from 'node:crypto';\nimport { after, before, describe, it } from 'node:test';\nimport { startTestApp, type TestApp } from '../support/test-app.js';", "import { describe, it } from 'node:test';"));
  }
  const create = e.actions.includes('create');
  const scalars = e.fields.filter(f => !f.version && f.example !== undefined && f.kind !== 'blob' && f.kind !== 'imageBlob');
  const patchField = e.fields.find(f => !f.version && !f.unique && f.example2 !== undefined && f.example2 !== f.example && ['string', 'text', 'integer', 'long', 'boolean', 'enum', 'date', 'decimal'].includes(f.kind));
  const required = e.fields.find(f => f.required && !f.version && f.tsDefault === undefined);
  const ver = e.versionField;
  // ?include= (ADR 0049): checked on the first relation whose target the test can create the same way.
  const incRel = create ? includableRelations(e, m).find(r => {
    const t = m.entities.find(x => x.name === r.target)!;
    return t.name !== e.name && t.scope === e.scope && t.actions.includes('create') && !t.exampleBlocker && !t.fields.some(f => f.access) && t.policy.rows !== 'owner';
  }) : undefined;
  const incTarget = incRel ? m.entities.find(x => x.name === incRel.target)! : undefined;
  return file(lines(
    header(`Contract tests for /api/${e.resource} against a real PostgreSQL database.`),
    `import { ${[`${e.camel}Body`, incTarget ? `${incTarget.camel}Body` : '', `insert${e.name}`].filter(Boolean).join(', ')} } from '../support/fixtures.generated.js';`,
    '',
    `describe(${title}, () => {`,
    '  let t: TestApp;',
    '  let admin: string;',
    '  before(async () => {',
    '    t = await startTestApp();',
    '    await t.reset();',
    '    admin = await t.admin();',
    '  });',
    '  after(async () => t.close());',
    '',
    "  it('lists with page metadata', async () => {",
    `    await insert${e.name}(t.dataSource);`,
    `    const res = await t.request('GET', '${base}?page=0&size=5', { token: admin });`,
    '    assert.equal(res.status, 200);',
    '    assert.ok(Array.isArray(res.body.items));',
    '    assert.equal(res.body.page, 0);',
    '    assert.equal(res.body.size, 5);',
    '    assert.ok(res.body.total >= 1);',
    '  });',
    '',
    "  it('reads one record and answers 404 for unknown ids, 400 for malformed ids', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    `    const ok = await t.request('GET', \`${base}/\${row.id}\`, { token: admin });`,
    '    assert.equal(ok.status, 200);',
    '    assert.equal(ok.body.id, row.id);',
    `    assert.equal((await t.request('GET', \`${base}/\${randomUUID()}\`, { token: admin })).status, 404);`,
    `    assert.equal((await t.request('GET', '${base}/not-a-uuid', { token: admin })).status, 400);`,
    '  });',
    '',
    "  it('filters by id and sorts', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    `    const res = await t.request('GET', \`${base}?id.equals=\${row.id}&sort=id,desc\`, { token: admin });`,
    '    assert.equal(res.status, 200);',
    '    assert.equal(res.body.total, 1);',
    '    assert.equal(res.body.items[0].id, row.id);',
    '  });',
    '',
    "  it('aggregates over the same rows a list returns, and refuses what a list refuses', async () => {",
    `    const row = await insert${e.name}(t.dataSource);`,
    `    const list = await t.request('GET', '${base}?size=1', { token: admin });`,
    `    const count = await t.request('GET', '${base}/aggregate', { token: admin });`,
    '    assert.equal(count.status, 200, JSON.stringify(count.body));',
    "    assert.equal(count.body.fn, 'count');",
    '    assert.equal(count.body.value, list.body.total);',
    `    const grouped = await t.request('GET', \`${base}/aggregate?groupBy=id&id.equals=\${row.id}\`, { token: admin });`,
    '    assert.equal(grouped.status, 200, JSON.stringify(grouped.body));',
    '    assert.deepEqual(grouped.body.groups, [{ key: row.id, value: 1 }]);',
    '    assert.equal(grouped.body.truncated, false);',
    ...(e.fields.filter(f => f.filters.length > 0 && !f.access && ['integer', 'long', 'float', 'double', 'decimal'].includes(f.kind)).slice(0, 1).map(f => lines(
      `    const sum = await t.request('GET', \`${base}/aggregate?fn=sum&field=${f.name}&id.equals=\${row.id}\`, { token: admin });`,
      '    assert.equal(sum.status, 200, JSON.stringify(sum.body));',
      `    assert.equal(Number(sum.body.value), Number(row.${f.name}));`,
    ))),
    `    for (const bad of ['fn=median', 'fn=sum', 'fn=count&field=id', 'groupBy=notAField', 'groupBy=constructor', 'fn=sum&field=__proto__', 'page=1', 'notAField.equals=1']) {`,
    `      assert.equal((await t.request('GET', \`${base}/aggregate?\${bad}\`, { token: admin })).status, 400, bad);`,
    '    }',
    '  });',
    incRel && incTarget ? lines(
      '',
      `  it('expands ${incRel.name} with ?include=, as its own read shows it', async () => {`,
      `    const target = await t.request('POST', '/api/${incTarget.resource}', { token: admin, body: await ${incTarget.camel}Body(t.dataSource) });`,
      '    assert.equal(target.status, 201, JSON.stringify(target.body));',
      `    const body = { ...(await ${e.camel}Body(t.dataSource)), ${incRel.dtoProperty}: ${incRel.side === 'many-to-many-owner' ? '[target.body.id]' : 'target.body.id'} };`,
      `    const created = await t.request('POST', '${base}', { token: admin, body });`,
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      `    const read = await t.request('GET', \`/api/${incTarget.resource}/\${target.body.id}\`, { token: admin });`,
      '    const expected = { ...read.body };',
      ...incTarget.relations.filter(r => r.side === 'many-to-many-owner').map(r => `    delete expected[${q(r.name)}];`),
      `    const one = await t.request('GET', \`${base}/\${created.body.id}?include=${incRel.name}\`, { token: admin });`,
      '    assert.equal(one.status, 200, JSON.stringify(one.body));',
      `    assert.deepEqual(one.body.${incRel.name}, ${incRel.side === 'many-to-many-owner' ? '[expected]' : 'expected'});`,
      `    const plain = await t.request('GET', \`${base}/\${created.body.id}\`, { token: admin });`,
      `    assert.deepEqual(plain.body.${incRel.name}, created.body.${incRel.name}, 'without include the reference stays as it was');`,
      `    const list = await t.request('GET', \`${base}?id.equals=\${created.body.id}&include=${incRel.name}\`, { token: admin });`,
      '    assert.equal(list.status, 200, JSON.stringify(list.body));',
      `    assert.deepEqual(list.body.items[0].${incRel.name}, one.body.${incRel.name});`,
      `    for (const bad of ['notARelation', '${incRel.name},${incRel.name}', 'constructor', '__proto__', '']) {`,
      `      assert.equal((await t.request('GET', \`${base}/\${created.body.id}?include=\${bad}\`, { token: admin })).status, 400, bad);`,
      `      assert.equal((await t.request('GET', \`${base}?include=\${bad}\`, { token: admin })).status, 400, bad);`,
      '    }',
      '  });',
    ) : undefined,
    create ? lines(
      '',
      "  it('creates many records in one transaction, all or none', async () => {",
      `    const before = (await t.request('GET', '${base}?size=1', { token: admin })).body.total;`,
      `    const one = await ${e.camel}Body(t.dataSource);`,
      `    const two = await ${e.camel}Body(t.dataSource);`,
      `    const res = await t.request('POST', '${base}/bulk', { token: admin, body: { items: [one, two] } });`,
      '    assert.equal(res.status, 201, JSON.stringify(res.body));',
      '    assert.equal(res.body.length, 2);',
      "    for (const item of res.body) assert.match(item.id, /^[0-9a-f-]{36}$/);",
      `    assert.equal((await t.request('GET', '${base}?size=1', { token: admin })).body.total, before + 2);`,
      '    // A bad item fails the whole request: nothing is saved.',
      `    const three = await ${e.camel}Body(t.dataSource);`,
      `    const bad = await t.request('POST', '${base}/bulk', { token: admin, body: { items: [three, { notAField: 1 }] } });`,
      '    assert.equal(bad.status, 400, JSON.stringify(bad.body));',
      `    assert.equal((await t.request('GET', '${base}?size=1', { token: admin })).body.total, before + 2);`,
      `    for (const body of [{}, { items: [] }, { items: 'x' }, { items: Array.from({ length: 101 }, () => one) }]) {`,
      `      assert.equal((await t.request('POST', '${base}/bulk', { token: admin, body })).status, 400, JSON.stringify(body).slice(0, 40));`,
      '    }',
      e.actions.includes('delete') ? lines(
        "    // Bulk delete: an unknown id fails the whole request and keeps every record.",
        '    const ids = res.body.map((item: { id: string }) => item.id);',
        `    assert.equal((await t.request('POST', '${base}/bulk-delete', { token: admin, body: { ids: [...ids, randomUUID()] } })).status, 404);`,
        `    assert.equal((await t.request('GET', \`${base}/\${ids[0]}\`, { token: admin })).status, 200);`,
        `    for (const body of [{}, { ids: [] }, { ids: ['not-a-uuid'] }, { ids: [ids[0], ids[0]] }]) {`,
        `      assert.equal((await t.request('POST', '${base}/bulk-delete', { token: admin, body })).status, 400, JSON.stringify(body));`,
        '    }',
        `    const deleted = await t.request('POST', '${base}/bulk-delete', { token: admin, body: { ids } });`,
        '    assert.equal(deleted.status, 204, JSON.stringify(deleted.body));',
        `    for (const id of ids) assert.equal((await t.request('GET', \`${base}/\${id}\`, { token: admin })).status, 404);`,
      ) : undefined,
      '  });',
    ) : undefined,
    create ? lines(
      '',
      "  it('creates, replaces, updates and deletes', async () => {",
      `    const body = await ${e.camel}Body(t.dataSource);`,
      `    const created = await t.request('POST', '${base}', { token: admin, body });`,
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      "    assert.match(created.body.id, /^[0-9a-f-]{36}$/);",
      ...scalars.map(f => `    ${same(f, `created.body.${f.name}`, `body[${q(f.name)}]`)};`),
      `    const read = await t.request('GET', \`${base}/\${created.body.id}\`, { token: admin });`,
      '    assert.deepEqual(read.body, created.body);',
      e.actions.includes('update') ? lines(
        `    const replaced = await t.request('PUT', \`${base}/\${created.body.id}\`, { token: admin, body });`,
        '    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));',
        patchField ? lines(
          `    const patch = { ${patchField.name}: ${patchField.example2}${ver ? `, ${ver}: replaced.body.${ver}` : ''} };`,
          `    const updated = await t.request('PATCH', \`${base}/\${created.body.id}\`, { token: admin, body: patch });`,
          '    assert.equal(updated.status, 200, JSON.stringify(updated.body));',
          `    ${same(patchField, `updated.body.${patchField.name}`, `patch.${patchField.name}`)};`,
          ver ? lines(
            `    const stale = await t.request('PATCH', \`${base}/\${created.body.id}\`, { token: admin, body: { ${ver}: replaced.body.${ver} } });`,
            "    assert.equal(stale.status, 409, 'a stale version must be rejected');",
          ) : undefined,
        ) : undefined,
      ) : undefined,
      e.actions.includes('delete') ? lines(
        `    assert.equal((await t.request('DELETE', \`${base}/\${created.body.id}\`, { token: admin })).status, 204);`,
        `    assert.equal((await t.request('GET', \`${base}/\${created.body.id}\`, { token: admin })).status, 404);`,
      ) : undefined,
      '  });',
      '',
      "  it('rejects unknown properties', async () => {",
      `    const body = { ...(await ${e.camel}Body(t.dataSource)), unexpectedProperty: 'x' };`,
      `    const res = await t.request('POST', '${base}', { token: admin, body });`,
      '    assert.equal(res.status, 400);',
      "    assert.match(String(res.headers['content-type']), /^application\\/problem\\+json/);",
      '  });',
      required ? lines(
        '',
        `  it('rejects a body without the required ${required.name}', async () => {`,
        `    const body = await ${e.camel}Body(t.dataSource);`,
        `    delete body[${q(required.name)}];`,
        `    assert.equal((await t.request('POST', '${base}', { token: admin, body })).status, 400);`,
        '  });',
      ) : undefined,
    ) : lines(
      '',
      "  it('is read-only', async () => {",
      `    const res = await t.request('POST', '${base}', { token: admin, body: {} });`,
      '    assert.equal(res.status, 404);',
      '  });',
    ),
    '});',
  ));
}

/** tests/generated/security/access-control.test.ts — authn/authz matrix over every endpoint. */
export function accessControlTest(m: ProjectModel): string {
  const cases: string[] = [];
  for (const e of m.entities) {
    const base = `/api/${e.resource}`;
    for (const { method, path, action, open } of entityOperations(e, m)) {
      const platform = m.tenancy.mode !== 'single' && e.scope === 'global' && action !== 'read';
      const roles = (e.policy.roles[action] ?? []).map(q).join(', ');
      cases.push(`  { entity: ${q(e.name)}, method: ${q(method)}, path: (id: string) => \`${base}${path.replace('{id}', '${id}')}\`, action: ${q(action)}, public: ${open}, roles: [${roles}]${m.tenancy.mode !== 'single' ? `, platform: ${platform}` : ''} },`);
    }
  }
  // ?include= (ADR 0049): a role that may read the entity but not the included target gets 403, not the target.
  const includeCases: string[] = [];
  for (const e of m.entities) {
    if (e.publicActions.includes('read')) continue;
    for (const r of includableRelations(e, m)) {
      const t = m.entities.find(x => x.name === r.target)!;
      if (t.publicActions.includes('read')) continue;
      const role = (e.policy.roles.read ?? []).find(x => !(t.policy.roles.read ?? []).includes(x));
      if (role) includeCases.push(`  { path: ${q(`/api/${e.resource}`)}, include: ${q(r.name)}, role: ${q(role)} },`);
    }
  }
  return file(lines(
    header('Every endpoint is deny-by-default: tokens are verified, and each action needs its permission.'),
    '',
    'const ENDPOINTS = [',
    ...cases,
    '];',
    '',
    "describe('access control', () => {",
    '  let t: TestApp;',
    '  before(async () => { t = await startTestApp(); });',
    '  after(async () => t.close());',
    '',
    '  for (const ep of ENDPOINTS) {',
    '    const label = `${ep.method} ${ep.path(\':id\')}`;',
    '    const body = ep.method === \'POST\' || ep.method === \'PUT\' || ep.method === \'PATCH\' ? {} : undefined;',
    '    if (ep.public) {',
    '      it(`${label} is public by schema`, async () => {',
    '        const res = await t.request(ep.method, ep.path(randomUUID()), { body });',
    '        assert.notEqual(res.status, 401);',
    '        assert.notEqual(res.status, 403);',
    '      });',
    '      continue;',
    '    }',
    '    it(`${label} rejects missing, foreign, expired and wrong-audience tokens with 401`, async () => {',
    '      const url = ep.path(randomUUID());',
    '      assert.equal((await t.request(ep.method, url, { body })).status, 401);',
    '      assert.equal((await t.request(ep.method, url, { body, token: await t.foreignToken() })).status, 401);',
    "      assert.equal((await t.request(ep.method, url, { body, token: await t.token(['ROLE_ADMIN'], { expiresIn: '-1m' }) })).status, 401);",
    "      assert.equal((await t.request(ep.method, url, { body, token: await t.token(['ROLE_ADMIN'], { aud: 'someone-else' }) })).status, 401);",
    "      assert.equal((await t.request(ep.method, url, { body, token: await t.token(['ROLE_ADMIN'], { iss: 'https://evil.example' }) })).status, 401);",
    "      assert.equal((await t.request(ep.method, url, { body, headers: { authorization: 'Basic YWRtaW46YWRtaW4=' } })).status, 401);",
    "      assert.equal((await t.request(ep.method, url, { body, token: 'not.a.jwt' })).status, 401);",
    '    });',
    '    it(`${label} needs the right role (403 otherwise)`, async () => {',
    '      const url = ep.path(randomUUID());',
    '      assert.equal((await t.request(ep.method, url, { body, token: await t.token([]) })).status, 403);',
    "      assert.equal((await t.request(ep.method, url, { body, token: await t.token(['ROLE_NOT_GRANTED']) })).status, 403);",
    "      if (!ep.roles.includes('ROLE_USER')) assert.equal((await t.request(ep.method, url, { body, token: await t.user() })).status, 403);",
    m.tenancy.mode !== 'single' ? lines(
      '      if (ep.platform) assert.equal((await t.request(ep.method, url, { body, token: await t.admin() })).status, 403, \'tenant admins cannot write shared reference data\');',
      '      const allowed = ep.platform',
      '        ? await t.request(ep.method, url, { body, token: await t.platformAdmin(), tenant: null })',
      '        : await t.request(ep.method, url, { body, token: await t.token(ep.roles) });',
    ) : '      const allowed = await t.request(ep.method, url, { body, token: await t.token(ep.roles) });',
    '      assert.ok(allowed.status !== 401 && allowed.status !== 403, `expected access, got ${allowed.status}`);',
    '    });',
    '  }',
    includeCases.length ? lines(
      '',
      'const INCLUDES = [',
      ...includeCases,
      '];',
      '',
      '  for (const c of INCLUDES) {',
      "    it(`${c.path}?include=${c.include} needs the target's read permission`, async () => {",
      '      const token = await t.token([c.role]);',
      '      assert.notEqual((await t.request(\'GET\', c.path, { token })).status, 403);',
      '      assert.equal((await t.request(\'GET\', `${c.path}?include=${c.include}`, { token })).status, 403);',
      '    });',
      '  }',
    ).replace("\nconst INCLUDES", "\n  const INCLUDES").replace(/\n  \{ path/g, '\n    { path').replace("\n];", "\n  ];") : undefined,
    '',
    "  it('rejects tokens signed with alg none', async () => {",
    "    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');",
    "    const payload = Buffer.from(JSON.stringify({ sub: 'x', roles: ['ROLE_ADMIN'], exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');",
    `    assert.equal((await t.request('GET', ${q(`/api/${m.entities[0]?.resource ?? 'health/live'}`)}, { token: \`\${header}.\${payload}.\` })).status, ${m.entities[0] && !m.entities[0].publicActions.includes('read') ? 401 : 200});`,
    '  });',
    '});',
  ));
}

/** tests/generated/security/http-hardening.test.ts */
export function hardeningTest(m: ProjectModel): string {
  const e = m.entities.find(x => !x.publicActions.includes('read')) ?? m.entities[0];
  const list = e ? `/api/${e.resource}` : '/api/health/live';
  const tenantDatabases = ['database', 'hybrid'].includes(m.tenancy.mode);
  return file(lines(
    header('HTTP hardening: headers, CORS, error format, input limits and query whitelisting.'),
    "import { createServer, type AddressInfo } from 'node:net';",
    '',
    "describe('http hardening', () => {",
    '  let t: TestApp;',
    '  let admin: string;',
    "  before(async () => { t = await startTestApp(); admin = await t.admin(); });",
    '  after(async () => t.close());',
    '',
    "  it('sets security headers and a request id', async () => {",
    "    const res = await t.request('GET', '/api/health/live');",
    '    assert.equal(res.status, 200);',
    "    assert.match(String(res.headers['content-security-policy']), /default-src 'none'/);",
    "    assert.match(String(res.headers['strict-transport-security']), /max-age=31536000/);",
    "    assert.equal(res.headers['x-content-type-options'], 'nosniff');",
    "    assert.equal(res.headers['referrer-policy'], 'no-referrer');",
    "    assert.equal(res.headers['cache-control'], 'no-store');",
    "    assert.match(String(res.headers['x-request-id']), /^[A-Za-z0-9._-]{8,128}$/);",
    "    assert.equal(res.headers['x-powered-by'], undefined);",
    '  });',
    '',
    "  it('replaces unsafe caller request ids', async () => {",
    "    const res = await t.request('GET', '/api/health/live', { headers: { 'x-request-id': 'bad id\\r\\nx: y' } });",
    "    assert.notEqual(res.headers['x-request-id'], 'bad id\\r\\nx: y');",
    '  });',
    '',
    "  it('answers errors as problem+json without internals', async () => {",
    "    const res = await t.request('GET', '/api/does-not-exist', { token: admin });",
    '    assert.equal(res.status, 404);',
    "    assert.match(String(res.headers['content-type']), /^application\\/problem\\+json/);",
    "    assert.doesNotMatch(JSON.stringify(res.body), /at .*\\.js|stack|QueryFailedError|SELECT /);",
    '  });',
    '',
    "  it('outlives a database that closes a new connection at once', async () => {",
    "    const { DataSource } = await import('typeorm');",
    "    const { loadDatabaseConfig } = await import('../../../apps/api/src/config/configuration.generated.js');",
    "    const { dataSourceOptions } = await import('../../../apps/api/src/database/data-source.generated.js');",
    tenantDatabases ? "    const { tenantDataSourceOptions } = await import('../../../apps/api/src/database/tenant-databases.generated.js');" : undefined,
    '    // A stand-in that says goodbye in the same packet as its answer, as PostgreSQL may do when it restarts.',
    '    const part = (type: string, body: Buffer): Buffer => { const head = Buffer.alloc(5); head.write(type); head.writeInt32BE(body.length + 4, 1); return Buffer.concat([head, body]); };',
    "    const bye = part('E', Buffer.from('SFATAL\\0C57P01\\0Mterminating connection due to administrator command\\0\\0'));",
    '    const server = createServer(socket => {',
    "      socket.on('error', () => undefined);",
    "      socket.once('data', () => { socket.write(Buffer.concat([part('R', Buffer.alloc(4)), part('Z', Buffer.from('I')), bye])); });",
    '    });',
    "    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });",
    '    try {',
    "      const url = `postgres://nobody@127.0.0.1:${(server.address() as AddressInfo).port}/nothing`;",
    '      const database = { ...loadDatabaseConfig(), url, ssl: false };',
    `      for (const options of [dataSourceOptions(database)${tenantDatabases ? ", tenantDataSourceOptions(database, url, '00000000-0000-4000-8000-000000000001', 1)" : ''}]) {`,
    '        await assert.rejects(new DataSource(options).initialize());',
    '        await new Promise(resolve => { setImmediate(resolve); });',
    '      }',
    '    } finally {',
    '      server.close();',
    '    }',
    '  });',
    '',
    "  it('does not allow cross-origin reads from unknown origins', async () => {",
    `    const res = await t.request('OPTIONS', ${q(list)}, { headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });`,
    "    assert.notEqual(res.headers['access-control-allow-origin'], 'https://evil.example');",
    "    assert.notEqual(res.headers['access-control-allow-origin'], '*');",
    '  });',
    e ? lines(
      '',
      "  it('rejects unknown, repeated or malformed query parameters', async () => {",
      `    for (const query of ['unknown=1', 'id.like=x', 'size=${m.security.maxPageSize + 1}', 'size=0', 'page=-1', 'sort=nope,asc', "id.equals=1'%20OR%20'1'='1", 'page=1&page=2']) {`,
      `      const res = await t.request('GET', \`${list}?\${query}\`, { token: admin });`,
      '      assert.equal(res.status, 400, query);',
      '    }',
      '  });',
    ) : undefined,
    e && e.actions.includes('create') ? lines(
      '',
      "  it('rejects malformed JSON and oversized bodies', async () => {",
      `    assert.equal((await t.request('POST', ${q(list)}, { token: admin, raw: '{"broken"', headers: { 'content-type': 'application/json' } })).status, 400);`,
      `    const big = 'x'.repeat(${m.bodyLimitBytes + 1024});`,
      `    assert.equal((await t.request('POST', ${q(list)}, { token: admin, raw: JSON.stringify({ big }), headers: { 'content-type': 'application/json' } })).status, 413);`,
      '  });',
    ) : undefined,
    '});',
  ));
}

/** tests/generated/security/rate-limit.test.ts */
export function rateLimitTest(m: ProjectModel): string {
  if (!m.security.rateLimiting) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('rate limiting', () => {", "  it.skip('rate limiting is off (security.rateLimiting: false)', () => {});", '});'));
  return file(lines(
    header('Rate limiting answers 429 once a client exceeds its budget.'),
    sharesRateLimits(m) && "import { randomBytes } from 'node:crypto';\nimport { CacheService } from '../../../apps/api/src/cache/cache.service.generated.js';\nimport { SharedRateLimit } from '../../../apps/api/src/cache/shared-rate-limit.generated.js';",
    '',
    "describe('rate limiting', () => {",
    '  let t: TestApp;',
    "  before(async () => { t = await startTestApp({ RATE_LIMIT_PER_MINUTE: '5' }); });",
    '  after(async () => t.close());',
    '',
    "  it('limits requests per client', async () => {",
    '    const statuses: number[] = [];',
    "    for (let i = 0; i < 7; i++) statuses.push((await t.request('GET', '/api/health/live')).status);",
    '    assert.deepEqual(statuses.slice(0, 5), [200, 200, 200, 200, 200]);',
    '    assert.equal(statuses[6], 429);',
    '  });',
    '});',
    sharesRateLimits(m) && sharedRateLimitTest(m),
  ));
}

/** tests/generated/security/trusted-proxy.test.ts: its own file (process), because the app starts with TRUST_PROXY. */
export function trustedProxyTest(m: ProjectModel): string {
  if (!m.security.rateLimiting) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('trusted proxy', () => {", "  it.skip('rate limiting is off (security.rateLimiting: false)', () => {});", '});'));
  return file(lines(
    header('Behind a proxy, the client address is the one the proxy appended: a client cannot pick its own.'),
    '',
    "describe('trusted proxy', () => {",
    '  let t: TestApp;',
    "  before(async () => { t = await startTestApp({ RATE_LIMIT_PER_MINUTE: '5', TRUST_PROXY: 'true' }); });",
    '  after(async () => t.close());',
    '',
    "  it('counts the address the proxy appended, not one the client made up', async () => {",
    '    const statuses: number[] = [];',
    '    for (let i = 0; i < 7; i++) {',
    "      const headers = { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.7` };",
    "      statuses.push((await t.request('GET', '/api/health/live', { headers })).status);",
    '    }',
    '    assert.equal(statuses[6], 429);',
    '  });',
    '});',
  ));
}

/** tests/generated/security/audit-log.test.ts */
export function auditTest(m: ProjectModel): string {
  const e = m.entities.find(x => x.actions.includes('create') && !x.exampleBlocker);
  return file(lines(
    header('The audit log records data changes and security events, and cannot be altered.'),
    e ? `import { ${e.camel}Body } from '../support/fixtures.generated.js';` : undefined,
    '',
    "describe('audit log', () => {",
    '  let t: TestApp;',
    '  before(async () => { t = await startTestApp(); });',
    '  after(async () => t.close());',
    '',
    m.security.auditLog && e ? lines(
      "  it('records who created what', async () => {",
      "    const subject = 'auditor-' + randomUUID();",
      "    const token = await t.admin({ sub: subject });",
      `    const res = await t.request('POST', '/api/${e.resource}', { token, body: await ${e.camel}Body(t.dataSource) });`,
      '    assert.equal(res.status, 201, JSON.stringify(res.body));',
      "    const rows = await t.dataSource.query('SELECT action, resource, resource_id, actor, outcome FROM audit_log WHERE actor = $1', [subject]);",
      `    assert.deepEqual(rows.map((r: { action: string }) => r.action), ['data.create']);`,
      '    assert.equal(rows[0].resource_id, res.body.id);',
      '  });',
      '',
      "  it('records rejected tokens without storing them', async () => {",
      `    await t.request('GET', '/api/${e.resource}', { token: 'not.a.jwt' });`,
      "    const rows = await t.dataSource.query(\"SELECT details::text AS d FROM audit_log WHERE action = 'authentication.invalid' ORDER BY id DESC LIMIT 1\");",
      '    assert.equal(rows.length, 1);',
      "    assert.doesNotMatch(String(rows[0].d), /not\\.a\\.jwt/);",
      '  });',
      '',
    ) : undefined,
    "  it('is append-only', async () => {",
    "    await t.dataSource.query(\"INSERT INTO audit_log (action, outcome) VALUES ('test.append', 'success')\");",
    "    await assert.rejects(t.dataSource.query(\"UPDATE audit_log SET outcome = 'failure'\"), /append-only/);",
    "    await assert.rejects(t.dataSource.query('DELETE FROM audit_log'), /append-only/);",
    "    await assert.rejects(t.dataSource.query('TRUNCATE audit_log'), /append-only/);",
    '  });',
    '});',
  ));
}

/** tests/generated/disaster-recovery/restore-drill.test.ts — runs the real backup and drill scripts when tools exist. */
export function drTest(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// End-to-end disaster recovery check: encrypted backup -> restore into a scratch database -> integrity and RPO/RTO.
// Needs bash, age, age-keygen, pg_dump/pg_restore/psql matching the server version, and DATABASE_URL with CREATEDB.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

const root = resolve(process.cwd(), '../..');
const dr = join(root, 'disaster-recovery');
const scripts = ['backup/backup.generated.sh', 'restore/restore-database.generated.sh', 'restore/restore-full.generated.sh', 'drills/restore-drill.generated.sh'];
const has = (cmd: string) => spawnSync('bash', ['-c', \`command -v \${cmd}\`]).status === 0;

describe('disaster recovery (${m.dr.tier} tier, RPO ${m.dr.rpo}, RTO ${m.dr.rto})', () => {
  const work = mkdtempSync(join(tmpdir(), 'dr-'));
  after(() => rmSync(work, { recursive: true, force: true }));

  it('ships every script, executable and syntactically valid', () => {
    for (const s of scripts) {
      const path = join(dr, s);
      assert.ok(existsSync(path), s);
      assert.ok((statSync(path).mode & 0o111) !== 0, \`\${s} must be executable\`);
      assert.equal(spawnSync('bash', ['-n', path]).status, 0, \`\${s} has a syntax error\`);
    }
  });

  const ready = ['age', 'age-keygen', process.env['PG_DUMP'] ?? 'pg_dump', process.env['PG_RESTORE'] ?? 'pg_restore', process.env['PSQL'] ?? 'psql'].every(has) && !!process.env['DATABASE_URL'];
  it('backs up, restores and meets the RPO/RTO targets', { skip: ready ? false : 'needs age, PostgreSQL client tools and DATABASE_URL' }, () => {
    const key = join(work, 'key.txt');
    execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
    const recipient = readFileSync(key, 'utf8').split('\\n').find(l => l.startsWith('# public key: '))!.slice('# public key: '.length).trim();
    const env = { ...process.env, BACKUP_DIR: join(work, 'backups'), DRILL_REPORT_DIR: join(work, 'reports'), BACKUP_AGE_RECIPIENT: recipient, BACKUP_AGE_IDENTITY: key, BACKUP_REQUIRE_OFFSITE: 'false', DRILL_ADMIN_URL: process.env['DRILL_ADMIN_URL'] ?? process.env['DATABASE_URL'], DRILL_FRESH_BACKUP: 'true' };
    const run = spawnSync('bash', [join(dr, 'drills/restore-drill.generated.sh')], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(readFileSync(join(work, 'reports', readdirSync(join(work, 'reports')).find(f => f.endsWith('.json'))!), 'utf8'));
    assert.equal(report.status, 'passed');
    assert.ok(report.achievedRpoSeconds <= report.rpoTargetSeconds);
    assert.ok(report.restoreSeconds <= report.rtoTargetSeconds);
    const backups = readdirSync(join(work, 'backups')).filter(f => f.endsWith('.age'));
    assert.equal(backups.length, 1);
    assert.notEqual(readFileSync(join(work, 'backups', backups[0]!)).subarray(0, 5).toString(), 'PGDMP', 'backups must be encrypted');
  });
});
`);
}
