import type { EntityModel, ProjectModel, RelationModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

/**
 * Adversarial tenant-isolation suites for shared tenancy (roadmap P2 exit criterion): two tenants with overlapping
 * data, forged and missing tenant headers, suspended tenants, per-tenant roles, cross-tenant references, filters,
 * counts, concurrent requests on a shared pool, and direct checks of the row-level security policies.
 */

const header = (what: string) => lines(
  GENERATED_TS,
  `// ${what}`,
  "import assert from 'node:assert/strict';",
  "import { randomUUID } from 'node:crypto';",
  "import { after, before, describe, it } from 'node:test';",
  "import { startTestApp, type TestApp } from '../support/test-app.js';",
);

/** Tenant-owned entities with fixtures; entities whose reads are not public come first (they make better probes). */
const tenantEntities = (m: ProjectModel) => m.entities.filter(e => e.scope === 'tenant' && !e.exampleBlocker)
  .sort((a, b) => Number(a.publicActions.length > 0) - Number(b.publicActions.length > 0));
const full = (e: EntityModel) => ['create', 'update', 'delete'].every(a => e.actions.includes(a as never));
const ownerRef = (m: ProjectModel, e: EntityModel): RelationModel | undefined => e.relations.find(r => (r.side === 'many-to-one' || r.side === 'one-to-one-owner')
  && r.target !== e.name && m.entities.some(x => x.name === r.target && x.scope === 'tenant' && !x.exampleBlocker));
const manyRef = (m: ProjectModel, e: EntityModel): RelationModel | undefined => e.relations.find(r => r.side === 'many-to-many-owner'
  && m.entities.some(x => x.name === r.target && x.scope === 'tenant' && !x.exampleBlocker));

/** tests/generated/tenancy/tenant-isolation.test.ts — the REST surface never crosses tenants. */
export function tenantIsolationTest(m: ProjectModel): string {
  // Probe: an entity ROLE_USER reads without row limits, if there is one (fixtures insert rows without an owner).
  const plain = (x: EntityModel) => x.policy.rows === 'all' && (x.policy.roles.read ?? []).includes('ROLE_USER');
  const e = tenantEntities(m).find(x => full(x) && plain(x)) ?? tenantEntities(m).find(full) ?? tenantEntities(m)[0];
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('tenant isolation', () => {", "  it.skip('no tenant-owned entity with a valid example', () => {});", '});'));
  const base = `/api/${e.resource}`;
  const refEntity = tenantEntities(m).find(x => x.actions.includes('create') && (ownerRef(m, x) || manyRef(m, x)));
  const single = refEntity ? ownerRef(m, refEntity) : undefined;
  const many = refEntity && !single ? manyRef(m, refEntity) : undefined;
  const uniqueField = e.fields.find(f => f.unique && !f.version && f.example !== undefined);
  const publicEntity = tenantEntities(m).find(x => x.publicActions.includes('read'));
  const imports = new Set([`${e.camel}Body`, `insert${e.name}`, 'setFixtureTenant']);
  if (refEntity) { imports.add(`${refEntity.camel}Body`); imports.add(`insert${(single ?? many)!.target}`); }
  if (publicEntity) imports.add(`insert${publicEntity.name}`);
  return file(lines(
    header(`Tenant isolation over REST (${m.tenancy.header}, row-level security), using ${e.name} as the probe.`),
    `import { ${[...imports].sort().join(', ')} } from '../support/fixtures.generated.js';`,
    '',
    "describe('tenant isolation (shared database, row-level security)', () => {",
    '  let t: TestApp;',
    '  let tenantA: string;',
    '  let tenantB: string;',
    '  let rowA: { id: string };',
    '  let rowB: { id: string };',
    '  /** Insert as another tenant, then switch fixtures back to tenant A. */',
    '  const inB = async <T>(work: () => Promise<T>): Promise<T> => {',
    '    setFixtureTenant(tenantB);',
    '    try { return await work(); } finally { setFixtureTenant(tenantA); }',
    '  };',
    '',
    '  before(async () => {',
    '    t = await startTestApp();',
    '    await t.reset();',
    '    tenantA = t.tenantId;',
    '    tenantB = await t.createTenant();',
    `    rowA = await insert${e.name}(t.dataSource);`,
    `    rowB = await inB(() => insert${e.name}(t.dataSource));`,
    '  });',
    '  after(async () => t.close());',
    '',
    "  it('lists, counts and filters only the caller\\'s tenant', async () => {",
    '    const user = await t.user();',
    `    const list = await t.request('GET', \`${base}?id.in=\${rowA.id},\${rowB.id}\`, { token: user });`,
    '    assert.equal(list.status, 200, JSON.stringify(list.body));',
    '    assert.deepEqual(list.body.items.map((x: { id: string }) => x.id), [rowA.id]);',
    '    assert.equal(list.body.total, 1);',
    `    const probe = await t.request('GET', \`${base}?id.equals=\${rowB.id}\`, { token: user });`,
    '    assert.equal(probe.body.total, 0);',
    '    const userB = await t.token([\'ROLE_USER\'], { member: tenantB });',
    `    const listB = await t.request('GET', \`${base}?id.in=\${rowA.id},\${rowB.id}\`, { token: userB, tenant: tenantB });`,
    '    assert.deepEqual(listB.body.items.map((x: { id: string }) => x.id), [rowB.id]);',
    '  });',
    '',
    "  it('answers 404 for another tenant\\'s record on every verb and leaves it untouched', async () => {",
    '    const admin = await t.admin();',
    `    assert.equal((await t.request('GET', \`${base}/\${rowB.id}\`, { token: admin })).status, 404);`,
    e.actions.includes('create') ? `    assert.equal((await t.request('PUT', \`${base}/\${rowB.id}\`, { token: admin, body: await ${e.camel}Body(t.dataSource) })).status, 404);` : undefined,
    e.actions.includes('update') ? `    assert.equal((await t.request('PATCH', \`${base}/\${rowB.id}\`, { token: admin, body: ${e.versionField ? `{ ${e.versionField}: 1 }` : '{}'} })).status, 404);` : undefined,
    e.actions.includes('delete') ? `    assert.equal((await t.request('DELETE', \`${base}/\${rowB.id}\`, { token: admin })).status, 404);` : undefined,
    `    const still = await t.dataSource.query('SELECT tenant_id FROM ${e.table.replace(/'/g, "''")} WHERE id = $1', [rowB.id]);`,
    '    assert.deepEqual(still, [{ tenant_id: tenantB }]);',
    '  });',
    '',
    "  it('rejects missing, malformed, forged, unknown and suspended tenants', async () => {",
    '    const user = await t.user();',
    `    assert.equal((await t.request('GET', '${base}', { token: user, tenant: null })).status, 400);`,
    `    assert.equal((await t.request('GET', '${base}', { token: user, tenant: 'not-a-uuid' })).status, 400);`,
    `    assert.equal((await t.request('GET', '${base}', { token: user, tenant: tenantB })).status, 403, 'not a member of B');`,
    `    assert.equal((await t.request('GET', '${base}', { token: user, tenant: randomUUID() })).status, 403, 'unknown tenant');`,
    "    const suspended = await t.createTenant('suspended');",
    "    const member = await t.token(['ROLE_ADMIN'], { member: suspended });",
    `    assert.equal((await t.request('GET', '${base}', { token: member, tenant: suspended })).status, 403, 'suspended tenant');`,
    '  });',
    '',
    "  it('takes roles from the membership of the selected tenant, not from the token', async () => {",
    "    const subject = 'multi-' + randomUUID();",
    "    const adminInA = await t.token(['ROLE_ADMIN'], { sub: subject });",
    "    await t.token(['ROLE_USER'], { sub: subject, member: tenantB });",
    e.actions.includes('delete') ? lines(
      `    assert.equal((await t.request('DELETE', \`${base}/\${rowB.id}\`, { token: adminInA, tenant: tenantB })).status, 403, 'only ROLE_USER in B');`,
    ) : undefined,
    "    const tokenRolesOnly = await t.token(['ROLE_ADMIN'], { tenantRoles: [] });",
    `    assert.equal((await t.request('GET', '${base}', { token: tokenRolesOnly })).status, 403, 'token roles do not count inside a tenant');`,
    `    assert.equal((await t.request('GET', '${base}', { token: adminInA })).status, 200);`,
    '  });',
    refEntity ? lines(
      '',
      `  it('refuses references to another tenant\\'s records (${refEntity.name}.${(single ?? many)!.name})', async () => {`,
      `    const foreign = await inB(() => insert${(single ?? many)!.target}(t.dataSource));`,
      `    const body = await ${refEntity.camel}Body(t.dataSource);`,
      single ? `    body[${q(single.dtoProperty!)}] = foreign.id;` : `    body[${q(many!.dtoProperty!)}] = [foreign.id];`,
      `    const res = await t.request('POST', '/api/${refEntity.resource}', { token: await t.admin(), body });`,
      '    assert.equal(res.status, 400, JSON.stringify(res.body));',
      '  });',
    ) : undefined,
    uniqueField && e.actions.includes('create') ? lines(
      '',
      `  it('scopes unique ${uniqueField.name} per tenant', async () => {`,
      `    const bodyA = await ${e.camel}Body(t.dataSource);`,
      `    assert.equal((await t.request('POST', '${base}', { token: await t.admin(), body: bodyA })).status, 201);`,
      `    const bodyB = await inB(() => ${e.camel}Body(t.dataSource));`,
      `    bodyB[${q(uniqueField.name)}] = bodyA[${q(uniqueField.name)}];`,
      "    const adminB = await t.token(['ROLE_ADMIN'], { member: tenantB });",
      `    const created = await t.request('POST', '${base}', { token: adminB, tenant: tenantB, body: bodyB });`,
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      `    assert.equal((await t.request('POST', '${base}', { token: adminB, tenant: tenantB, body: bodyB })).status, 409, 'still unique inside a tenant');`,
      '  });',
    ) : undefined,
    '',
    "  it('keeps tenants apart under concurrent requests on a shared connection pool', async () => {",
    '    const userA = await t.user();',
    "    const userB = await t.token(['ROLE_USER'], { member: tenantB });",
    '    const runs = Array.from({ length: 24 }, (_, i) => i % 2 === 0',
    `      ? t.request('GET', \`${base}?id.in=\${rowA.id},\${rowB.id}\`, { token: userA }).then(r => ({ want: rowA.id, r }))`,
    `      : t.request('GET', \`${base}?id.in=\${rowA.id},\${rowB.id}\`, { token: userB, tenant: tenantB }).then(r => ({ want: rowB.id, r })));`,
    '    for (const { want, r } of await Promise.all(runs)) {',
    '      assert.equal(r.status, 200);',
    '      assert.deepEqual(r.body.items.map((x: { id: string }) => x.id), [want]);',
    '    }',
    '  });',
    m.security.auditLog && e.actions.includes('create') ? lines(
      '',
      "  it('records the tenant in the audit log', async () => {",
      "    const subject = 'audit-' + randomUUID();",
      `    const res = await t.request('POST', '${base}', { token: await t.admin({ sub: subject }), body: await ${e.camel}Body(t.dataSource) });`,
      '    assert.equal(res.status, 201, JSON.stringify(res.body));',
      "    const rows = await t.dataSource.query('SELECT tenant_id FROM audit_log WHERE actor = $1', [subject]);",
      '    assert.deepEqual(rows, [{ tenant_id: tenantA }]);',
      '  });',
    ) : undefined,
    publicEntity ? lines(
      '',
      `  it('serves public ${publicEntity.name} reads per tenant and needs a tenant to do so', async () => {`,
      `    const a = await insert${publicEntity.name}(t.dataSource);`,
      `    const b = await inB(() => insert${publicEntity.name}(t.dataSource));`,
      `    const res = await t.request('GET', \`/api/${publicEntity.resource}?id.in=\${a.id},\${b.id}\`);`,
      '    assert.equal(res.status, 200);',
      '    assert.deepEqual(res.body.items.map((x: { id: string }) => x.id), [a.id]);',
      `    assert.equal((await t.request('GET', '/api/${publicEntity.resource}', { tenant: null })).status, 400);`,
      "    const suspended = await t.createTenant('suspended');",
      `    assert.equal((await t.request('GET', '/api/${publicEntity.resource}', { tenant: suspended })).status, 403);`,
      '  });',
    ) : undefined,
    '});',
  ));
}

/** tests/generated/tenancy/row-level-security.test.ts — the database enforces isolation even if the app forgets. */
export function rowLevelSecurityTest(m: ProjectModel): string {
  const tables = [...m.entities.filter(e => e.scope === 'tenant').map(e => e.table),
    ...m.entities.filter(e => e.scope === 'tenant').flatMap(e => e.relations.filter(r => r.joinTable).map(r => r.joinTable!.name))].sort();
  const e = tenantEntities(m)[0];
  return file(lines(
    header('Row-level security checks against PostgreSQL itself, through the API\'s own (non-owner) login role.'),
    e ? `import { insert${e.name}, setFixtureTenant } from '../support/fixtures.generated.js';` : undefined,
    '',
    `const TENANT_TABLES: readonly string[] = ${JSON.stringify(tables)};`,
    '',
    "describe('row-level security', () => {",
    '  let t: TestApp;',
    '  before(async () => { t = await startTestApp(); await t.reset(); });',
    '  after(async () => t.close());',
    '',
    "  it('enables and forces a tenant policy on every tenant-owned table', async () => {",
    "    const rows: { relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[] = await t.dataSource.query(",
    "      \"SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname = ANY($1)\", [TENANT_TABLES]);",
    '    assert.equal(rows.length, TENANT_TABLES.length);',
    '    for (const r of rows) assert.ok(r.relrowsecurity && r.relforcerowsecurity, r.relname);',
    "    const policies: { tablename: string }[] = await t.dataSource.query(\"SELECT tablename FROM pg_policies WHERE schemaname = 'public'\");",
    '    for (const table of TENANT_TABLES) assert.ok(policies.some(p => p.tablename === table), `${table} has no policy`);',
    '  });',
    '',
    "  it('runs the API as a role that cannot bypass row-level security', async () => {",
    "    const [role] = await t.appDataSource.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');",
    '    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });',
    "    const owned = await t.appDataSource.query(\"SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user\");",
    '    assert.deepEqual(owned, [], \'the API role must not own tables\');',
    '  });',
    e ? lines(
      '',
      "  it('fails closed without a tenant and filters by the transaction tenant', async () => {",
      '    const tenantB = await t.createTenant();',
      `    const a = await insert${e.name}(t.dataSource);`,
      '    setFixtureTenant(tenantB);',
      `    const b = await insert${e.name}(t.dataSource);`,
      '    setFixtureTenant(t.tenantId);',
      `    const table = ${q(e.table)};`,
      "    const none = await t.appDataSource.query(`SELECT count(*)::int AS n FROM \"${table}\"`);",
      "    assert.equal(none[0].n, 0, 'no tenant set: no rows');",
      '    await t.appDataSource.transaction(async manager => {',
      "      await manager.query(\"SELECT set_config('app.tenant_id', $1, true)\", [t.tenantId]);",
      "      const ids: { id: string }[] = await manager.query(`SELECT id FROM \"${table}\" WHERE id = ANY($1)`, [[a.id, b.id]]);",
      '      assert.deepEqual(ids.map(r => r.id), [a.id]);',
      "      const moved = await manager.query(`UPDATE \"${table}\" SET tenant_id = tenant_id WHERE id = $1`, [b.id]);",
      "      assert.equal(moved[1], 0, 'cannot touch another tenant\\'s row');",
      '    });',
      '    await assert.rejects(t.appDataSource.transaction(async manager => {',
      "      await manager.query(\"SELECT set_config('app.tenant_id', $1, true)\", [t.tenantId]);",
      "      await manager.query(`UPDATE \"${table}\" SET tenant_id = $2 WHERE id = $1`, [a.id, tenantB]);",
      '    }), /row-level security|violates/, \'moving a row to another tenant is rejected\');',
      "    const after = await t.dataSource.query(`SELECT tenant_id FROM \"${table}\" WHERE id = $1`, [a.id]);",
      '    assert.deepEqual(after, [{ tenant_id: t.tenantId }]);',
      '  });',
    ) : undefined,
    '',
    "  it('reads the tenant from a transaction-local setting that does not leak to the next transaction', async () => {",
    '    const runner = t.appDataSource.createQueryRunner();',
    '    try {',
    '      await runner.startTransaction();',
    "      await runner.query(\"SELECT set_config('app.tenant_id', $1, true)\", [t.tenantId]);",
    "      assert.deepEqual(await runner.query('SELECT current_tenant_id() AS id'), [{ id: t.tenantId }]);",
    '      await runner.commitTransaction();',
    "      assert.deepEqual(await runner.query('SELECT current_tenant_id() AS id'), [{ id: null }]);",
    '    } finally {',
    '      await runner.release();',
    '    }',
    '  });',
    '});',
  ).replace("import { randomUUID } from 'node:crypto';\n", ''));
}

/** tests/generated/tenancy/platform-api.test.ts — tenant lifecycle and membership, platform role only. */
export function platformApiTest(m: ProjectModel): string {
  const e = tenantEntities(m)[0];
  const probe = e ? `/api/${e.resource}` : undefined;
  return file(lines(
    header(`Platform API (/api/platform/tenants): needs ${m.tenancy.platformRole} in the token.`),
    '',
    "describe('platform API', () => {",
    '  let t: TestApp;',
    '  let platform: string;',
    '  before(async () => { t = await startTestApp(); platform = await t.platformAdmin(); });',
    '  after(async () => t.close());',
    "  const call = (method: string, url: string, token: string | undefined, body?: unknown) => t.request(method, url, { token, body, tenant: null });",
    '',
    "  it('is closed to anonymous callers and to tenant roles', async () => {",
    "    assert.equal((await call('GET', '/api/platform/tenants', undefined)).status, 401);",
    "    assert.equal((await call('GET', '/api/platform/tenants', await t.admin())).status, 403);",
    "    assert.equal((await t.request('GET', '/api/platform/tenants', { token: await t.admin() })).status, 403);",
    '  });',
    '',
    "  it('creates, reads, renames and suspends tenants; slugs are unique and validated', async () => {",
    "    const slug = 'acme-' + randomUUID().slice(0, 8);",
    "    const created = await call('POST', '/api/platform/tenants', platform, { slug, name: 'Acme' });",
    '    assert.equal(created.status, 201, JSON.stringify(created.body));',
    "    assert.equal(created.body.status, 'active');",
    "    assert.equal((await call('POST', '/api/platform/tenants', platform, { slug, name: 'Again' })).status, 409);",
    "    assert.equal((await call('POST', '/api/platform/tenants', platform, { slug: 'Bad Slug!', name: 'x' })).status, 400);",
    "    assert.equal((await call('GET', `/api/platform/tenants/${created.body.id}`, platform)).body.slug, slug);",
    "    const renamed = await call('PATCH', `/api/platform/tenants/${created.body.id}`, platform, { name: 'Acme Ltd', status: 'suspended' });",
    "    assert.deepEqual([renamed.status, renamed.body.name, renamed.body.status], [200, 'Acme Ltd', 'suspended']);",
    "    assert.equal((await call('PATCH', `/api/platform/tenants/${created.body.id}`, platform, { status: 'deleted' })).status, 400);",
    "    assert.equal((await call('GET', `/api/platform/tenants/${randomUUID()}`, platform)).status, 404);",
    "    const list = await call('GET', '/api/platform/tenants', platform);",
    '    assert.ok(list.body.some((x: { id: string }) => x.id === created.body.id));',
    '  });',
    '',
    "  it('manages members, and membership and status decide access', async () => {",
    "    const tenant = (await call('POST', '/api/platform/tenants', platform, { slug: 'm-' + randomUUID().slice(0, 8), name: 'Members' })).body.id as string;",
    "    const subject = 'person-' + randomUUID();",
    "    const token = await t.token(['ROLE_USER'], { sub: subject, member: false });",
    probe ? `    assert.equal((await t.request('GET', '${probe}', { token, tenant })).status, 403, 'not a member yet');` : undefined,
    "    const put = await call('PUT', `/api/platform/tenants/${tenant}/members/${subject}`, platform, { roles: ['ROLE_USER'] });",
    '    assert.equal(put.status, 200, JSON.stringify(put.body));',
    "    assert.equal((await call('PUT', `/api/platform/tenants/${tenant}/members/${subject}`, platform, { roles: ['admin'] })).status, 400, 'roles must be ROLE_*');",
    "    assert.equal((await call('PUT', `/api/platform/tenants/${tenant}/members/bad%20subject`, platform, { roles: [] })).status, 400);",
    "    assert.deepEqual((await call('GET', `/api/platform/tenants/${tenant}/members`, platform)).body.map((x: { subject: string }) => x.subject), [subject]);",
    probe ? lines(
      `    assert.equal((await t.request('GET', '${probe}', { token, tenant })).status, 200, 'member now');`,
      "    await call('PATCH', `/api/platform/tenants/${tenant}`, platform, { status: 'suspended' });",
      `    assert.equal((await t.request('GET', '${probe}', { token, tenant })).status, 403, 'suspended');`,
      "    await call('PATCH', `/api/platform/tenants/${tenant}`, platform, { status: 'active' });",
      `    assert.equal((await t.request('GET', '${probe}', { token, tenant })).status, 200, 'reactivated');`,
    ) : undefined,
    "    assert.equal((await call('DELETE', `/api/platform/tenants/${tenant}/members/${subject}`, platform)).status, 204);",
    "    assert.equal((await call('DELETE', `/api/platform/tenants/${tenant}/members/${subject}`, platform)).status, 404);",
    probe ? `    assert.equal((await t.request('GET', '${probe}', { token, tenant })).status, 403, 'removed');` : undefined,
    '  });',
    '});',
  ));
}
