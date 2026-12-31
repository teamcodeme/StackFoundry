/**
 * Adversarial policy suite (ADR 0021, roadmap P4 exit criterion): the admin boundary, policy simulation against real
 * enforcement, look-alike and prototype keys, row ownership, field policies and the audit history.
 */
import type { CrudAction, EntityModel, FieldModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { recordToolsOf } from '../records/model.js';
import { adminRoles } from './support.js';

const roleList = (roles: readonly string[]) => `[${roles.map(q).join(', ')}]`;
const ok = (e: EntityModel) => !e.exampleBlocker;

/** Endpoints per entity action, with a body that passes no validation (the guard runs first). */
function endpoints(e: EntityModel): { action: CrudAction; method: string; path: string }[] {
  const base = `/api/${e.resource}`;
  const out: { action: CrudAction; method: string; path: string }[] = [{ action: 'read', method: 'GET', path: base }];
  if (e.actions.includes('create')) out.push({ action: 'create', method: 'POST', path: base });
  if (e.actions.includes('update')) out.push({ action: 'update', method: 'PATCH', path: `${base}/00000000-0000-4000-8000-000000000000` });
  if (e.actions.includes('delete')) out.push({ action: 'delete', method: 'DELETE', path: `${base}/00000000-0000-4000-8000-000000000000` });
  return out;
}

/** tests/generated/security/policies.test.ts */
export function policiesTest(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const platformRole = m.tenancy.platformRole;
  // Role combinations probed for simulation parity: none, the defaults, every configured role alone, all of them.
  const named = adminRoles(m);
  const combos = [[], ['ROLE_USER'], ['ROLE_ADMIN'], ...named.filter(r => r !== 'ROLE_USER' && r !== 'ROLE_ADMIN').map(r => [r]), named, ...(shared ? [[platformRole]] : [])];
  const probes = m.entities.flatMap(e => endpoints(e).filter(p => !e.publicActions.includes(p.action)).map(p => ({ e, ...p })));
  const anyEntity = m.entities.find(e => !e.publicActions.includes('read'));

  // Row ownership probe: an owner-row entity that a non-bypass role can create and read.
  const owner = m.entities.find(e => ok(e) && e.policy.rows === 'owner');
  const ownerRoles = owner ? [...new Set((['create', 'read', 'update', 'delete'] as const).flatMap(a => owner.policy.roles[a] ?? []))].filter(r => !owner.policy.rowsBypass.includes(r) && r !== platformRole).sort() : [];
  const ownerCanCreate = owner !== undefined && (owner.policy.roles.create ?? []).some(r => ownerRoles.includes(r)) && (owner.policy.roles.read ?? []).some(r => ownerRoles.includes(r));

  // Field policy probes: a field hidden from some reader, and a field some writer may not set.
  // Fixtures insert rows without an owner, so the probe needs an entity without row limits.
  const withPolicy = m.entities.filter(e => ok(e) && e.policy.rows === 'all' && e.fields.some(f => f.access));
  const fieldEntity = withPolicy.find(e => e.fields.some(f => f.access?.read)) ?? withPolicy[0];
  const hidden: FieldModel | undefined = fieldEntity?.fields.find(f => f.access?.read && f.example !== undefined);
  const readers = fieldEntity && hidden ? (fieldEntity.policy.roles.read ?? []).filter(r => !hidden.access!.read!.includes(r)) : [];
  const locked: FieldModel | undefined = fieldEntity?.fields.find(f => f.access?.write && f.example2 !== undefined && f.example2 !== f.example && !f.unique && ['string', 'text', 'integer', 'long', 'boolean', 'decimal', 'date', 'enum'].includes(f.kind));
  const writers = fieldEntity && locked ? (fieldEntity.policy.roles.update ?? []).filter(r => !locked.access!.write!.includes(r) && (locked.access!.read === undefined || locked.access!.read.includes(r))) : [];
  const hiddenGroup = fieldEntity && hidden && recordToolsOf(fieldEntity, m).groups.includes(hidden.name) ? recordToolsOf(fieldEntity, m).groups.find(name => !fieldEntity.fields.find(f => f.name === name)?.access) : undefined;
  // A state (ADR 0070) that some role with the update permission may not set.
  const lockedState = m.entities.filter(e => ok(e) && e.policy.rows === 'all' && (!shared || e.scope === 'tenant')).flatMap(entity => recordToolsOf(entity, m).transitions.flatMap(({ field, values }) => {
    const access = entity.fields.find(f => f.name === field)?.access;
    const roles = access?.write ? (entity.policy.roles.update ?? []).filter(r => !access.write!.includes(r)) : [];
    return roles.length ? [{ entity, field, to: values[0]!, roles }] : [];
  }))[0];
  const fieldImports = [fieldEntity, lockedState?.entity].flatMap(e => (e ? [`insert${e.name}`] : []));
  const ownerImports = owner && ownerCanCreate ? [`${owner.camel}Body`] : [];
  const imports = [...new Set([...fieldImports, ...ownerImports])].sort();

  return file(lines(
    GENERATED_TS,
    '// Adversarial access-policy suite (ADR 0021): admin boundary, simulation parity with enforcement, look-alike',
    '// roles and prototype keys, row ownership, field policies and the audit history.',
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    imports.length ? `import { ${imports.join(', ')} } from '../support/fixtures.generated.js';` : undefined,
    '',
    `const COMBOS: readonly (readonly string[])[] = ${JSON.stringify(combos).replace(/"/g, "'").replace(/,/g, ', ')};`,
    'const PROBES = [',
    ...probes.map(p => `  { permission: ${q(`${p.e.kebab}:${p.action}`)}, method: ${q(p.method)}, path: ${q(p.path)}${shared && p.e.scope === 'global' && p.action !== 'read' ? ', platform: true' : ''} },`),
    '];',
    '',
    "describe('access policies (adversarial)', () => {",
    '  let t: TestApp;',
    '  before(async () => { t = await startTestApp(); await t.reset(); });',
    '  after(async () => t.close());',
    '',
    "  it('keeps the admin API for administrators', async () => {",
    "    const calls: [string, string, unknown][] = [['GET', '/api/admin/policies', undefined], ['POST', '/api/admin/policies/simulate', { roles: [] }], ['GET', '/api/admin/audit', undefined]];",
    '    for (const [method, url, body] of calls) {',
    '      assert.equal((await t.request(method, url, { body })).status, 401, url);',
    '      assert.equal((await t.request(method, url, { body, token: await t.foreignToken() })).status, 401, url);',
    '      assert.equal((await t.request(method, url, { body, token: await t.user() })).status, 403, url);',
    "      assert.equal((await t.request(method, url, { body, token: await t.token(['role_admin', 'ROLE_ADMIN ', 'ROLE_ADMINISTRATOR', 'ADMIN']) })).status, 403, url + ' (look-alike roles)');",
    shared ? `      assert.equal((await t.request(method, url, { body, token: await t.platformAdmin(), tenant: null })).status, 400, url + ' (needs a tenant)');` : undefined,
    '      const res = await t.request(method, url, { body, token: await t.admin() });',
    '      assert.equal(res.status, 200, `${url}: ${JSON.stringify(res.body)}`);',
    '    }',
    '  });',
    '',
    "  it('lists the effective policies, deny by default', async () => {",
    "    const res = await t.request('GET', '/api/admin/policies', { token: await t.admin() });",
    '    const permissions = new Map<string, { public: boolean; roles: string[] }>(res.body.permissions.map((p: { permission: string; public: boolean; roles: string[] }) => [p.permission, p]));',
    '    for (const probe of PROBES) {',
    '      const policy = permissions.get(probe.permission);',
    '      assert.ok(policy, probe.permission);',
    '      assert.equal(policy.public, false);',
    "      assert.ok(policy.roles.length > 0 && policy.roles.every(r => r.length > 0 && r !== '*'), probe.permission);",
    '    }',
    "    assert.deepEqual(permissions.get('admin:audit')?.public, false);",
    '  });',
    '',
    "  it('simulates exactly what the API enforces', async () => {",
    '    const admin = await t.admin();',
    '    for (const roles of COMBOS) {',
    "      const sim = await t.request('POST', '/api/admin/policies/simulate', { token: admin, body: { roles: [...roles]" + (shared ? ', tenantRoles: [...roles]' : '') + ', permissions: PROBES.map(p => p.permission) } });',
    '      assert.equal(sim.status, 200, JSON.stringify(sim.body));',
    '      const decisions = new Map<string, { allowed: boolean }>(sim.body.map((d: { permission: string; allowed: boolean }) => [d.permission, d]));',
    `      const token = await t.token([...roles]${shared ? `, { tenantRoles: roles.filter(r => r !== ${q(platformRole)}) }` : ''});`,
    '      for (const probe of PROBES) {',
    "        const body = probe.method === 'GET' || probe.method === 'DELETE' ? undefined : {};",
    '        const res = await t.request(probe.method, probe.path, { token, body });',
    '        const enforced = res.status !== 403;',
    '        assert.equal(decisions.get(probe.permission)?.allowed, enforced, `${probe.permission} for [${roles.join(\', \')}]: simulated ${decisions.get(probe.permission)?.allowed}, API answered ${res.status}`);',
    '      }',
    '    }',
    '  });',
    '',
    "  it('denies unknown permissions and refuses malformed simulation input', async () => {",
    '    const admin = await t.admin();',
    "    const sim = await t.request('POST', '/api/admin/policies/simulate', { token: admin, body: { roles: [...t.adminRoles], permissions: ['constructor:read', 'nothing:read', 'admin:everything'] } });",
    '    assert.equal(sim.status, 200);',
    "    assert.deepEqual(sim.body.map((d: { allowed: boolean; reason: string }) => [d.allowed, d.reason]), [[false, 'unknown'], [false, 'unknown'], [false, 'unknown']]);",
    '    for (const body of [',
    "      { roles: ['ROLE_ADMIN'], permissions: ['__proto__'] },",
    "      { roles: ['ROLE ADMIN'] },",
    "      { roles: 'ROLE_ADMIN' },",
    "      { roles: [], extra: true },",
    "      { roles: Array.from({ length: 51 }, (_, i) => 'ROLE_' + i) },",
    '    ]) {',
    "      assert.equal((await t.request('POST', '/api/admin/policies/simulate', { token: admin, body })).status, 400, JSON.stringify(body));",
    '    }',
    "    const polluted = await t.request('POST', '/api/admin/policies/simulate', { token: admin, raw: '{\"roles\":[],\"__proto__\":{\"allowed\":true}}', headers: { 'content-type': 'application/json' } });",
    '    assert.ok(polluted.status === 400 || polluted.body.every((d: { allowed: boolean; reason: string }) => d.allowed === (d.reason === \'public\')), JSON.stringify(polluted.body));',
    '  });',
    anyEntity ? lines(
      '',
      "  it('refuses prototype keys and unknown fields in list queries', async () => {",
      '    const admin = await t.admin();',
      `    for (const query of ['sort=constructor,asc', 'sort=__proto__,asc', 'sort=toString', 'constructor.equals=1', '__proto__.equals=1', 'hasOwnProperty.in=a', 'ownerSubject.equals=x']) {`,
      `      const res = await t.request('GET', \`/api/${anyEntity.resource}?\${query}\`, { token: admin });`,
      '      assert.equal(res.status, 400, `${query}: ${res.status}`);',
      '    }',
      '  });',
    ) : undefined,
    owner && ownerCanCreate ? lines(
      '',
      `  it('limits ${owner.name} to its owner (rows: owner) and lets ${owner.policy.rowsBypass.join(', ') || 'no role'} see every row', async () => {`,
      `    const base = '/api/${owner.resource}';`,
      `    const subA = 'owner-a-' + randomUUID();`,
      `    const alice = await t.token(${roleList(ownerRoles)}, { sub: subA });`,
      `    const bob = await t.token(${roleList(ownerRoles)}, { sub: 'owner-b-' + randomUUID() });`,
      `    const created = await t.request('POST', base, { token: alice, body: await ${owner.camel}Body(t.dataSource) });`,
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    const id = created.body.id as string;',
      m.tenancy.mode === 'database'
        ? `    const stored = await (await t.tenantDataSource()).query('SELECT owner_subject FROM ${q(owner.table).replace(/'/g, '"')} WHERE id = $1', [id]);`
        : m.tenancy.mode === 'schema'
        ? `    const stored = await t.dataSource.query(\`SELECT owner_subject FROM "t_\${t.tenantId.replace(/-/g, '')}".${q(owner.table).replace(/'/g, '"')} WHERE id = $1\`, [id]);`
        : `    const stored = await t.dataSource.query('SELECT owner_subject FROM ${owner.table.replace(/'/g, "''")} WHERE id = $1', [id]);`,
      '    assert.deepEqual(stored, [{ owner_subject: subA }]);',
      "    assert.equal(created.body.ownerSubject, undefined, 'the owner is not part of the API');",
      '    assert.equal((await t.request(\'GET\', `${base}/${id}`, { token: alice })).status, 200);',
      '    assert.equal((await t.request(\'GET\', `${base}/${id}`, { token: bob })).status, 404);',
      '    const listed = await t.request(\'GET\', `${base}?id.equals=${id}`, { token: bob });',
      '    assert.equal(listed.status, 200);',
      '    assert.equal(listed.body.total, 0);',
      "    const counted = await t.request('GET', `${base}/aggregate?id.equals=${id}`, { token: bob });",
      "    assert.equal(counted.status, 200);",
      "    assert.equal(counted.body.value, 0, 'aggregates count only the caller\\'s rows');",
      "    assert.equal((await t.request('GET', `${base}/aggregate?id.equals=${id}`, { token: alice })).body.value, 1);",
      "    const exported = async (token: string) => String((await t.request('GET', `${base}/export?fields=id&id.equals=${id}`, { token })).body);",
      "    assert.equal(await exported(bob), '\\uFEFFid\\r\\n', 'exports hold only the caller\\'s rows');",
      "    assert.equal(await exported(alice), `\\uFEFFid\\r\\n${id}\\r\\n`);",
      '    for (const [method, body] of [[\'PATCH\', {}], [\'PUT\', {}], [\'DELETE\', undefined]] as const) {',
      '      const res = await t.request(method, `${base}/${id}`, { token: bob, body });',
      '      assert.ok(res.status === 403 || res.status === 404 || res.status === 400, `${method} by another subject: ${res.status}`);',
      "      if (res.status === 400) assert.ok(method !== 'DELETE');",
      '    }',
      '    assert.equal((await t.request(\'GET\', `${base}/${id}`, { token: alice })).status, 200, \'still there\');',
      owner.actions.includes('delete') ? lines(
        "    const bulkDelete = await t.request('POST', `${base}/bulk-delete`, { token: bob, body: { ids: [id] } });",
        "    assert.ok(bulkDelete.status === 403 || bulkDelete.status === 404, `bulk delete by another subject: ${bulkDelete.status}`);",
        "    assert.equal((await t.request('GET', `${base}/${id}`, { token: alice })).status, 200, 'still there after a bulk delete by another subject');",
        ...(owner.actions.includes('update') ? [
          `    const bulkChange = await t.request('PATCH', \`\${base}/bulk\`, { token: bob, body: { items: [{ id${owner.versionField ? `, ${owner.versionField}: 1` : ''} }] } });`,
          "    assert.ok(bulkChange.status === 403 || bulkChange.status === 404, `bulk change by another subject: ${bulkChange.status}`);",
        ] : []),
      ) : undefined,
      `    const bulk = await t.request('POST', \`\${base}/bulk\`, { token: alice, body: { items: [await ${owner.camel}Body(t.dataSource)] } });`,
      '    assert.equal(bulk.status, 201, JSON.stringify(bulk.body));',
      "    assert.equal((await t.request('GET', `${base}/${bulk.body[0].id}`, { token: bob })).status, 404, 'bulk-created rows belong to their creator');",
      `    const forgedBulk = await t.request('POST', \`\${base}/bulk\`, { token: alice, body: { items: [{ ...(await ${owner.camel}Body(t.dataSource)), ownerSubject: 'someone-else' }] } });`,
      "    assert.equal(forgedBulk.status, 400, 'the owner cannot be set through a bulk create either');",
      `    const forged = await t.request('POST', base, { token: alice, body: { ...(await ${owner.camel}Body(t.dataSource)), ownerSubject: 'someone-else' } });`,
      "    assert.equal(forged.status, 400, 'the owner cannot be set from a request');",
      '    const all = await t.request(\'GET\', `${base}?id.equals=${id}`, { token: await t.admin() });',
      '    assert.equal(all.body.total, 1, \'bypass roles see every row\');',
      '  });',
    ) : undefined,
    fieldEntity && hidden && readers.length ? lines(
      '',
      `  it('hides ${fieldEntity.name}.${hidden.name} from callers without ${hidden.access!.read!.join(' or ')}', async () => {`,
      `    const row = await insert${fieldEntity.name}(t.dataSource);`,
      `    const reader = await t.token(${roleList(readers)});`,
      `    const one = await t.request('GET', \`/api/${fieldEntity.resource}/\${row.id}\`, { token: reader });`,
      '    assert.equal(one.status, 200, JSON.stringify(one.body));',
      `    assert.equal(${q(hidden.name)} in one.body, false);`,
      `    const page = await t.request('GET', \`/api/${fieldEntity.resource}?id.equals=\${row.id}\`, { token: reader });`,
      `    assert.equal(${q(hidden.name)} in page.body.items[0], false);`,
      hidden.filters.length ? `    assert.equal((await t.request('GET', \`/api/${fieldEntity.resource}?${hidden.name}.${hidden.filters[0]}=\${encodeURIComponent(String(${hidden.example}))}\`, { token: reader })).status, 400, 'no filtering on a hidden field');` : undefined,
      hidden.sortable ? `    assert.equal((await t.request('GET', '/api/${fieldEntity.resource}?sort=${hidden.name},desc', { token: reader })).status, 400, 'no sorting on a hidden field');` : undefined,
      hiddenGroup ? `    assert.equal((await t.request('GET', '/api/${fieldEntity.resource}/pivot?row=${hidden.name}&column=${hiddenGroup}', { token: reader })).status, 400, 'no pivot table of a hidden field');` : undefined,
      hidden.filters.length ? `    assert.equal((await t.request('GET', '/api/${fieldEntity.resource}/aggregate?groupBy=${hidden.name}', { token: reader })).status, 400, 'no grouping by a hidden field');` : undefined,
      `    assert.equal((await t.request('GET', '/api/${fieldEntity.resource}/export?fields=${hidden.name}', { token: reader })).status, 400, 'no export of a hidden field');`,
      `    const table = await t.request('GET', \`/api/${fieldEntity.resource}/export?format=ndjson&id.equals=\${row.id}\`, { token: reader });`,
      `    assert.equal(${q(hidden.name)} in (typeof table.body === 'string' ? JSON.parse(table.body) : table.body), false);`,
      `    const full = await t.request('GET', \`/api/${fieldEntity.resource}/\${row.id}\`, { token: await t.admin() });`,
      `    assert.equal(${q(hidden.name)} in full.body, true);`,
      m.frontend ? lines(
        "    const account = await t.request('GET', '/api/account', { token: reader });",
        `    assert.ok(account.body.fields[${q(fieldEntity.kebab)}].hidden.includes(${q(hidden.name)}));`,
      ) : undefined,
      '  });',
    ) : undefined,
    fieldEntity && locked && writers.length && fieldEntity.actions.includes('update') ? lines(
      '',
      `  it('keeps ${fieldEntity.name}.${locked.name} when a caller without ${locked.access!.write!.join(' or ')} sets it, and audits the attempt', async () => {`,
      `    const row = await insert${fieldEntity.name}(t.dataSource);`,
      `    const before = await t.request('GET', \`/api/${fieldEntity.resource}/\${row.id}\`, { token: await t.admin() });`,
      "    const subject = 'writer-' + randomUUID();",
      `    const writer = await t.token(${roleList(writers)}, { sub: subject });`,
      `    const res = await t.request('PATCH', \`/api/${fieldEntity.resource}/\${row.id}\`, { token: writer, body: { ${locked.name}: ${locked.example2}${fieldEntity.versionField ? `, ${fieldEntity.versionField}: before.body.${fieldEntity.versionField}` : ''} } });`,
      '    assert.equal(res.status, 200, JSON.stringify(res.body));',
      `    const after = await t.request('GET', \`/api/${fieldEntity.resource}/\${row.id}\`, { token: await t.admin() });`,
      `    assert.deepEqual(after.body.${locked.name}, before.body.${locked.name});`,
      "    const audit = await t.dataSource.query(\"SELECT details FROM audit_log WHERE actor = $1 AND action = 'policy.fields.ignored'\", [subject]);",
      `    assert.deepEqual(audit.map((r: { details: { fields: string[] } }) => r.details.fields), [[${q(locked.name)}]]);`,
      '  });',
    ) : undefined,
    lockedState ? lines(
      '',
      `  it('refuses to move ${lockedState.entity.name}.${lockedState.field} for a caller who may not set it', async () => {`,
      `    const row = await insert${lockedState.entity.name}(t.dataSource);`,
      `    const change = { ids: [row.id], field: ${q(lockedState.field)}, to: ${typeof lockedState.to === 'string' ? q(lockedState.to) : String(lockedState.to)} };`,
      `    const res = await t.request('POST', '/api/${lockedState.entity.resource}/bulk-transition', { token: await t.token(${roleList(lockedState.roles)}), body: change });`,
      "    assert.equal(res.status, 403, JSON.stringify(res.body));",
      `    assert.equal((await t.request('POST', '/api/${lockedState.entity.resource}/bulk-transition', { token: await t.admin(), body: change })).status, 200);`,
      '  });',
    ) : undefined,
    '',
    "  it('serves the audit history to administrators, filtered and paged, and audits the reading', async () => {",
    "    const subject = 'audited-' + randomUUID();",
    "    await t.request('POST', '/api/admin/policies/simulate', { token: await t.admin({ sub: subject }), body: { roles: [] } });",
    '    const admin = await t.admin();',
    "    const res = await t.request('GET', `/api/admin/audit?actor=${subject}&action=policy.simulated&size=5`, { token: admin });",
    '    assert.equal(res.status, 200, JSON.stringify(res.body));',
    '    assert.equal(res.body.total, 1);',
    "    assert.equal(res.body.items[0].outcome, 'success');",
    "    for (const query of ['size=1000', 'page=-1', 'bogus=1', \"action=x' OR '1'='1\", 'from=yesterday', 'outcome=maybe', 'actor=a&actor=b']) {",
    "      assert.equal((await t.request('GET', `/api/admin/audit?${query}`, { token: admin })).status, 400, query);",
    '    }',
    "    const reads = await t.dataSource.query(\"SELECT count(*)::int AS n FROM audit_log WHERE action = 'audit.read'\");",
    '    assert.ok(reads[0].n >= 1);',
    '  });',
    shared ? lines(
      '',
      "  it('shows a tenant administrator only their own tenant\\'s audit trail', async () => {",
      "    const subject = 'tenant-a-' + randomUUID();",
      "    await t.request('POST', '/api/admin/policies/simulate', { token: await t.admin({ sub: subject }), body: { roles: [] } });",
      '    const tenantB = await t.createTenant();',
      '    const adminB = await t.token(t.adminRoles, { member: tenantB });',
      "    const inB = await t.request('GET', `/api/admin/audit?actor=${subject}`, { token: adminB, tenant: tenantB });",
      '    assert.equal(inB.status, 200);',
      '    assert.equal(inB.body.total, 0);',
      "    const inA = await t.request('GET', `/api/admin/audit?actor=${subject}`, { token: await t.admin() });",
      '    assert.equal(inA.body.total, 1);',
      "    assert.equal((await t.request('GET', '/api/admin/audit', { token: adminB, tenant: t.tenantId })).status, 403, 'not a member of A');",
      '  });',
      '',
      "  it('never lets a tenant role reach a platform permission', async () => {",
      `    const tenantPlatform = await t.token([], { tenantRoles: [${q(platformRole)}] });`,
      "    assert.equal((await t.request('GET', '/api/platform/tenants', { token: tenantPlatform, tenant: null })).status, 403);",
      `    const sim = await t.request('POST', '/api/admin/policies/simulate', { token: await t.admin(), body: { roles: [], tenantRoles: [${q(platformRole)}], permissions: ['platform:tenants'] } });`,
      '    assert.equal(sim.body[0].allowed, false);',
      '  });',
    ) : undefined,
    '});',
  ));
}
