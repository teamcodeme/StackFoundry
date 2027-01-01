// What a web application asks about its caller: who they are, what they may do and where. Only a hint for the display; every
// request is authorised on its own.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { Api, model, multiTenant } from '../lib/api.mjs';

const PLATFORM = model.tenancy.platformRole;

describe('account', { skip: model.features.account ? false : 'the project has no web application' }, () => {
  let api;
  before(async () => { api = await Api.connect(); });

  const account = async (token, tenant) => {
    const { status, body } = await api.request('GET', '/api/account', { token, tenant });
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };
  const sharedWrite = (entity, action) => multiTenant && entity.global && action !== 'read';
  const rolesFor = (entity, action) => (sharedWrite(entity, action) ? [PLATFORM] : entity.roles[action]);

  it('tells who the caller is', async () => {
    const sub = `user-${randomUUID()}`;
    const { subject, username, roles, tenantId } = await account(await api.token(['ROLE_USER'], { sub, preferred_username: 'maria' }));
    assert.deepEqual({ subject, username, roles }, { subject: sub, username: 'maria', roles: ['ROLE_USER'] });
    assert.equal(tenantId, api.tenant);
    for (const preferred_username of [undefined, 7]) assert.equal((await account(await api.token([], { preferred_username }))).username, null, `${preferred_username}`);
  });

  it('names exactly the permissions that the policies grant', async () => {
    const granting = [...new Set(model.entities.flatMap(e => Object.values(e.roles).flat()))].filter(role => role !== PLATFORM);
    for (const roles of [[], ...granting.map(role => [role]), model.roles]) {
      const { permissions } = await account(await api.token(roles));
      assert.deepEqual(permissions, [...permissions].sort(), 'in a fixed order');
      for (const entity of model.entities) {
        for (const action of Object.keys(entity.roles)) {
          const name = `${entity.kebab}:${action}`;
          assert.equal(permissions.includes(name), rolesFor(entity, action).some(role => roles.includes(role)), `${name} with ${roles.join(', ') || 'no role'}`);
        }
      }
    }
  });

  it('names the fields that the caller may not see or set', async () => {
    const guarded = model.entities.filter(e => e.fields.some(f => f.read || f.write));
    for (const roles of [[], model.roles]) {
      const { fields } = await account(await api.token(roles));
      const without = kind => entity => entity.fields.filter(f => f[kind] && !f[kind].some(role => roles.includes(role))).map(f => f.name).sort();
      for (const entity of guarded) {
        const view = fields[entity.kebab];
        assert.deepEqual([...view.hidden].sort(), without('read')(entity), `hidden in ${entity.name}`);
        if (!sharedWrite(entity, 'update')) assert.deepEqual([...view.readOnly].sort(), without('write')(entity), `read-only in ${entity.name}`);
      }
    }
  });

  describe('where there are tenants', { skip: multiTenant ? false : 'the project has no tenants' }, () => {
    const tenants = async token => (await api.request('GET', '/api/account/tenants', { token, tenant: null })).body;

    it('grants nothing of a tenant to a caller who names none', async () => {
      const { tenantId, permissions } = await account(await api.admin(), null);
      assert.equal(tenantId, null);
      for (const entity of model.entities.filter(e => !e.global)) assert.ok(!permissions.includes(`${entity.kebab}:read`), entity.name);
      const shared = model.entities.find(e => e.global && e.roles.create);
      if (shared) assert.ok((await account(api.platform(), null)).permissions.includes(`${shared.kebab}:create`), 'the platform keeps its own');
    });

    it('refuses a tenant that the caller does not belong to', async () => {
      const stranger = await api.token(model.roles, { member: null });
      assert.equal((await api.request('GET', '/api/account', { token: stranger })).status, 403);
    });

    it('lists the active tenants of the caller', async () => {
      const sub = `user-${randomUUID()}`;
      const token = await api.token([], { sub, tenantRoles: ['ROLE_USER'] });
      assert.deepEqual(await tenants(await api.token([], { member: null })), []);
      const suspended = await api.createTenant();
      await api.join(suspended, sub, []);
      assert.deepEqual((await tenants(token)).map(t => t.id).sort(), [api.tenant, suspended].sort());
      await api.operate('PATCH', `/${suspended}`, { status: 'suspended' }, 200);
      const [mine, ...others] = await tenants(token);
      assert.deepEqual(others, []);
      assert.deepEqual({ id: mine.id, roles: mine.roles, name: mine.name }, { id: api.tenant, roles: ['ROLE_USER'], name: 'Conformance' });
      assert.match(mine.slug, /^conformance-/);
    });
  });
});
