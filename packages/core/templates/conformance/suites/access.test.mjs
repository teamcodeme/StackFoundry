// Who may do what: every route needs a valid token and a role that its policy names.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, blocker, entityNamed, model, multiTenant, usable } from '../lib/api.mjs';
import { operations } from '../lib/contract.mjs';

const WITH_BODY = ['POST', 'PUT', 'PATCH'];
const NOBODY = 'ROLE_NOT_GRANTED';

describe('access control', () => {
  let api;
  before(async () => { api = await Api.connect(); });
  afterEach(() => api.clear());

  const probe = (method, path, options = {}) => api.request(method, path.replace(/\{id\}/g, randomUUID()).replace(/\{\w+\}/g, 'x'), { ...options, ...(WITH_BODY.includes(method) ? { body: {} } : {}) });

  it('refuses callers without a valid token on every route that is not public', async () => {
    const bad = Object.entries(api.badTokens());
    for (const [method, path, operation] of operations()) {
      if (operation.security?.length === 0) continue;
      assert.equal((await probe(method, path)).status, 401, `${method} ${path} without a token`);
      const [[what, token]] = bad;
      assert.equal((await probe(method, path, { token })).status, 401, `${method} ${path} with a token ${what}`);
    }
    const [method, path] = operations().find(([verb, , operation]) => verb === 'GET' && operation.security?.length !== 0);
    for (const [what, token] of bad) assert.equal((await probe(method, path, { token })).status, 401, `a token ${what}`);
    assert.equal((await probe(method, path, { headers: { authorization: 'Basic YWRtaW46YWRtaW4=' } })).status, 401, 'another scheme');
  });

  for (const entity of model.entities) {
    it(`lets only the named roles use ${entity.name}`, async () => {
      const [none, other, platform] = [await api.token([]), await api.token([NOBODY]), api.platform()];
      const members = new Map(await Promise.all([...new Set(Object.values(entity.roles).flat())].map(async role => [role, await api.token([role])])));
      for (const { method, path, action, open } of entity.operations) {
        const url = `/api/${entity.resource}${path}`;
        const label = `${method} ${url}`;
        if (open) {
          assert.ok(![401, 403].includes((await probe(method, url)).status), `${label} is public`);
          continue;
        }
        const shared = multiTenant && entity.global && action !== 'read';
        for (const [name, token] of [['no role', none], ['another role', other]]) assert.equal((await probe(method, url, { token })).status, 403, `${label} with ${name}`);
        for (const [role, token] of members) {
          const allowed = shared ? role === model.tenancy.platformRole : entity.roles[action].includes(role);
          assert.equal((await probe(method, url, { token })).status !== 403, allowed, `${label} with ${role}`);
        }
        if (shared) assert.notEqual((await probe(method, url, { token: platform, tenant: null })).status, 403, `${label} for the platform`);
      }
    });
  }

  for (const entity of usable(e => e.owner)) {
    it(`shows a ${entity.name} only to its owner, and to the roles that see all`, async t => {
      const roles = entity.roles.read.filter(role => !entity.owner.bypass.includes(role) && ['create', 'delete'].every(a => !entity.roles[a] || entity.roles[a].includes(role)));
      if (roles.length === 0) return t.skip('no role without the bypass may create and delete');
      const records = api.records(entity.name);
      const [mine, theirs] = [records.as(await api.token(roles)), records.as(await api.token(roles))];
      const { id } = await mine.expect(201, 'POST', '', await records.body());
      assert.equal((await mine.read(id)).ownerSubject, undefined);
      await theirs.expect(404, 'GET', `/${id}`);
      assert.deepEqual([await theirs.ids(`id.equals=${id}`), await mine.ids(`id.equals=${id}`), await records.ids(`id.equals=${id}`)], [[], [id], [id]]);
      assert.equal((await theirs.expect(200, 'GET', `/aggregate?id.equals=${id}`)).value, 0);
      await theirs.expect(404, 'DELETE', `/${id}`);
      await theirs.expect(404, 'POST', '/bulk-delete', { ids: [id] });
      if (entity.tools) assert.equal(await theirs.expect(200, 'GET', `/export?format=ndjson&fields=id&id.equals=${id}`), undefined);
      await mine.expect(400, 'POST', '', { ...(await records.body()), ownerSubject: 'someone-else' });
      await mine.expect(204, 'DELETE', `/${id}`);
    });
  }

  for (const entity of usable()) for (const field of entity.fields.filter(f => f.read || f.write)) {
    it(`keeps ${entity.name}.${field.name} to the roles of its policy`, async t => {
      const records = api.records(entity.name);
      const record = await records.create();
      const outside = action => (entity.roles[action] ?? []).filter(role => !(field[action === 'read' ? 'read' : 'write'] ?? []).includes(role) && !entity.owner);
      const [readers, writers] = [field.read ? outside('read') : [], field.write ? outside('update').filter(role => entity.roles.read.includes(role)) : []];
      if (readers.length + writers.length === 0) return t.skip('every role is named by the policy');
      if (readers.length) {
        const reader = records.as(await api.token(readers));
        assert.ok(!(field.name in await reader.read(record.id)));
        assert.ok(!(field.name in (await reader.expect(200, 'GET', `?id.equals=${record.id}`)).items[0]));
        const queries = [`?sort=${field.name},asc`, `/aggregate?groupBy=${field.name}`, ...(field.filters.includes('equals') ? [`?${field.name}.equals=${encodeURIComponent(record[field.name])}`] : []), ...(entity.tools ? [`/export?fields=${field.name}`] : [])];
        for (const query of queries) await reader.expect(400, 'GET', query);
      }
      if (writers.length && field.examples.length > 1) {
        const writer = records.as(await api.token(writers));
        await writer.expect(200, 'PATCH', `/${record.id}`, { [field.name]: field.examples[1], ...records.version(record) });
        assert.deepEqual((await records.read(record.id))[field.name], record[field.name], 'the value is kept');
      }
    });
  }

  for (const entity of model.entities.filter(e => !e.operations.some(o => o.action === 'read' && o.open))) {
    for (const reference of entity.references.filter(r => r.include)) {
      const target = entityNamed(reference.target);
      const role = target.operations.some(o => o.action === 'read' && o.open) ? undefined : entity.roles.read.find(r => !target.roles.read.includes(r));
      if (role) it(`asks for the right to read ${target.name} before it includes one in ${entity.name}`, async () => {
        const reader = api.records(entity.name).as(await api.token([role]));
        await reader.expect(200, 'GET', '');
        await reader.expect(403, 'GET', `?include=${reference.name}`);
      });
    }
  }
});

describe('policies', () => {
  let api;
  before(async () => { api = await Api.connect(); });
  afterEach(() => api.clear());

  it('are shown to administrators only', async () => {
    for (const [method, path, body] of [['GET', '/api/admin/policies'], ['POST', '/api/admin/policies/simulate', { roles: [] }], ['GET', '/api/admin/audit']]) {
      assert.equal((await api.request(method, path, { body, token: await api.token(['role_admin', 'ROLE_ADMINISTRATOR', 'ADMIN'], { tenantRoles: [] }) })).status, 403, path);
      assert.equal((await api.request(method, path, { body, token: await api.admin() })).status, 200, path);
    }
  });

  it('are simulated exactly as they are enforced', async () => {
    const admin = await api.admin();
    const probes = model.entities.flatMap(e => ['read', 'create', 'update', 'delete'].flatMap(action => {
      const operation = e.operations.find(o => o.action === action);
      return operation ? [{ ...operation, permission: `${e.kebab}:${action}`, url: `/api/${e.resource}${operation.path.replace('{id}', randomUUID())}` }] : [];
    }));
    for (const roles of [[], ...model.roles.map(role => [role]), model.roles]) {
      const simulated = await api.request('POST', '/api/admin/policies/simulate', { token: admin, body: { roles, ...(multiTenant ? { tenantRoles: roles } : {}), permissions: probes.map(p => p.permission) } });
      const allowed = new Map(simulated.body.map(d => [d.permission, d.allowed]));
      const token = await api.token(roles);
      for (const { method, url, permission } of probes) {
        const answer = await api.request(method, url, { token, ...(WITH_BODY.includes(method) ? { body: {} } : {}) });
        assert.equal(allowed.get(permission), answer.status !== 403, `${permission} for ${roles.join(', ') || 'nobody'}: ${answer.status}`);
      }
    }
  });

  it('are not simulated for input that makes no sense', async () => {
    const simulate = async body => api.request('POST', '/api/admin/policies/simulate', { token: await api.admin(), body });
    const unknown = await simulate({ roles: model.roles, permissions: ['constructor:read', 'nothing:read', 'admin:everything'] });
    assert.deepEqual(unknown.body.map(d => [d.allowed, d.reason]), Array(3).fill([false, 'unknown']));
    for (const bad of [{ roles: ['ROLE_ADMIN'], permissions: ['__proto__'] }, { roles: ['ROLE ADMIN'] }, { roles: 'ROLE_ADMIN' }, { roles: [], extra: true }, { roles: Array.from({ length: 51 }, (_, i) => `ROLE_${i}`) }]) {
      assert.equal((await simulate(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
    }
  });

  const audited = model.auditLog ? model.entities.find(e => !blocker(e) && !(multiTenant && e.global)) : undefined;
  if (audited) it('leave a trail: who did what, for administrators', async () => {
    const actor = `auditor-${randomUUID()}`;
    const records = api.records(audited.name).as(await api.admin({ sub: actor }));
    const { id } = await records.create();
    const trail = await api.request('GET', `/api/admin/audit?actor=${actor}&action=data.create`, { token: await api.admin() });
    assert.deepEqual(trail.body.items.filter(entry => entry.resource === audited.resource).map(entry => [entry.resourceId, entry.outcome]), [[id, 'success']]);
    for (const bad of ['size=1000', 'page=-1', 'bogus=1', "action=x' OR '1'='1", 'from=yesterday', 'outcome=maybe', 'actor=a&actor=b']) {
      assert.equal((await api.request('GET', `/api/admin/audit?${encodeURI(bad)}`, { token: await api.admin() })).status, 400, bad);
    }
  });
});
