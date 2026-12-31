// Access rules at runtime (ADR 0072): they change who may do what while the service runs, within the limits of the code.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Api, model, multiTenant, pathEnding } from '../lib/api.mjs';

if (model.features.accessRules) describe('access rules', () => {
  const PATH = pathEnding('/access-rules');
  const entity = model.entities.find(e => !e.global && !e.operations.some(o => o.action === 'read' && o.open));
  const permission = `${entity.kebab}:read`;
  const [reader] = entity.roles.read;
  const outsider = 'ROLE_NOT_GRANTED';
  let api;
  let operator;
  let rules = [];
  before(async () => { api = await Api.connect(); operator = await api.operator(); });
  // A service reads the rules again within ACCESS_RULES_REFRESH_MS, also on another replica.
  afterEach(async () => {
    for (const rule of rules) await send('DELETE', `/${rule.id}`);
    rules = [];
    await sleep(150);
  });

  const send = (method, path = '', body = undefined, caller = operator) => api.request(method, PATH + path, { ...caller, body });
  const add = async rule => {
    const { status, body } = await send('POST', '', { permission, reason: 'conformance', ...rule });
    assert.equal(status, 201, JSON.stringify(body));
    rules.push(body);
    return body;
  };
  const reads = async (token, tenant) => (await api.request('GET', `/api/${entity.resource}`, { token, tenant })).status;

  it('take a permission from one role and give it to another, at once', async () => {
    const [mine, theirs] = [await api.token([reader]), await api.token([outsider])];
    assert.deepEqual([await reads(mine), await reads(theirs)], [200, 403]);
    await add({ effect: 'deny', role: reader });
    const allow = await add({ effect: 'allow', role: outsider });
    assert.deepEqual([await reads(mine), await reads(theirs)], [403, 200]);
    assert.equal((await send('DELETE', `/${allow.id}`)).status, 204);
    assert.equal(await reads(theirs), 403);
  });

  it('shut one person out of everything, and nobody else', async () => {
    const subject = `person-${randomUUID()}`;
    const token = await api.admin({ sub: subject });
    await add({ permission: '*', effect: 'deny', subject });
    assert.equal(await reads(token), 403);
    assert.equal((await api.request('GET', '/api/admin/policies', { token })).status, 403);
    assert.equal(await reads(await api.admin()), 200);
  });

  it('end at their time', async () => {
    const token = await api.token([reader]);
    await add({ effect: 'deny', role: reader, expiresAt: new Date(Date.now() + 1500).toISOString() });
    assert.equal(await reads(token), 403);
    await sleep(1600);
    assert.equal(await reads(token), 200);
  });

  if (multiTenant) it('stay in their tenant', async () => {
    const other = await api.createTenant();
    const token = await api.token([reader]);
    await add({ effect: 'deny', role: '*', tenantId: other });
    assert.equal(await reads(token), 200);
    await add({ effect: 'deny', role: '*', tenantId: api.tenant });
    assert.equal(await reads(token), 403);
    assert.equal((await send('POST', '', { permission, effect: 'deny', role: '*', reason: 'conformance', tenantId: randomUUID() })).status, 400);
  });

  it('show in the simulation what the service does', async () => {
    const subject = `person-${randomUUID()}`;
    const rule = await add({ effect: 'deny', subject });
    const simulate = async body => {
      const answer = await api.request('POST', '/api/admin/policies/simulate', { token: await api.admin(), body: { roles: [reader], ...(multiTenant ? { tenantRoles: [reader] } : {}), permissions: [permission], ...body } });
      return [answer.body[0].allowed, answer.body[0].reason, answer.body[0].rules];
    };
    assert.deepEqual(await simulate({ subject }), [false, 'rule', [rule.id]]);
    assert.deepEqual(await simulate({}), [true, 'granted', []]);
  });

  it('cannot open what the code keeps closed, or lock the administrators out', async () => {
    const wrong = [
      { effect: 'allow', role: '*' }, { effect: 'allow', role: outsider, permission: '*' }, { effect: 'allow', role: outsider, permission: 'nothing:read' },
      { effect: 'allow', role: outsider, permission: 'constructor' }, { effect: 'allow' }, { effect: 'allow', role: outsider, subject: 'x' }, { effect: 'maybe', role: outsider },
      { effect: 'deny', role: outsider, reason: '' }, { effect: 'deny', role: outsider, expiresAt: '2020-01-01T00:00:00Z' }, { effect: 'deny', role: outsider, extra: 1 },
      { effect: 'deny', role: '*', permission: `${multiTenant ? 'platform' : 'admin'}:access-rules` }, ...(multiTenant ? [{ effect: 'allow', role: outsider, permission: 'platform:tenants' }] : []),
    ];
    for (const rule of wrong) assert.equal((await send('POST', '', { permission, reason: 'conformance', ...rule })).status, 400, JSON.stringify(rule));
    await add({ permission: '*', effect: 'deny', role: '*' });
    assert.equal((await send('GET')).status, 200, '* does not cover the rules themselves');
  });

  if (!multiTenant) it('leave a trace', async () => {
    const { id } = await add({ effect: 'deny', role: outsider, reason: 'an investigation' });
    const { body } = await api.request('GET', '/api/admin/audit?action=access-rule.created', { token: await api.admin() });
    const { details } = body.items.find(entry => entry.details.id === id);
    assert.deepEqual([details.permission, details.effect, details.role, details.reason], [permission, 'deny', outsider, 'an investigation']);
  });

  it('are for operators only, and one change does not undo another', async () => {
    const { id, version } = await add({ effect: 'deny', role: outsider });
    const change = { permission, effect: 'deny', role: outsider, reason: 'came back', active: false, version };
    for (const [method, path, body] of [['GET', ''], ['POST', '', { permission, effect: 'deny', role: outsider, reason: 'conformance' }], ['PUT', `/${id}`, change], ['DELETE', `/${id}`]]) {
      assert.equal((await send(method, path, body, { token: await api.token([outsider]), tenant: multiTenant ? null : undefined })).status, 403, method);
    }
    const changed = await send('PUT', `/${id}`, change);
    assert.deepEqual([changed.status, changed.body.version, changed.body.active], [200, version + 1, false]);
    assert.equal((await send('PUT', `/${id}`, change)).status, 409);
    assert.equal((await send('PUT', `/${randomUUID()}`, change)).status, 404);
    assert.equal((await send('DELETE', `/${randomUUID()}`)).status, 404);
  });
});
