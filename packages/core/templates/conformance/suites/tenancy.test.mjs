// Tenants: nobody sees or changes the records of another one, and the platform decides who belongs where.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, editOf, multiTenant, until, usable } from '../lib/api.mjs';
import { has } from '../lib/contract.mjs';

const TENANTS = '/api/platform/tenants';
const BROADCASTS = '/api/platform/broadcasts';
const own = usable(e => !e.global);

if (multiTenant) describe('tenants', () => {
  let api;
  let other;
  before(async () => { api = await Api.connect(); other = await api.createTenant(); });
  afterEach(() => api.clear());
  const status = (id, value) => api.operate('PATCH', `/${id}`, { status: value }, 200);

  for (const entity of own) it(`keep their ${entity.resource} to themselves`, async () => {
    const [here, there] = [api.records(entity.name), api.records(entity.name, other)];
    const [mine, theirs] = [await here.create(), await there.create()];
    const both = `id.in=${mine.id},${theirs.id}`;
    assert.deepEqual([await here.ids(both), await there.ids(both)], [[mine.id], [theirs.id]]);
    assert.equal((await here.expect(200, 'GET', `/aggregate?${both}`)).value, 1);
    await here.expect(404, 'GET', `/${theirs.id}`);
    if (entity.actions.includes('update')) {
      await here.expect(404, 'PATCH', `/${theirs.id}`, { ...editOf(entity), ...here.version(theirs) });
      await here.expect(404, 'PUT', `/${theirs.id}`, await here.body());
    }
    if (entity.actions.includes('delete')) {
      await here.expect(404, 'DELETE', `/${theirs.id}`);
      await here.expect(404, 'POST', '/bulk-delete', { ids: [mine.id, theirs.id] });
    }
    if (entity.tools) assert.equal(await here.expect(200, 'GET', `/export?format=ndjson&fields=id&${both}`), `${JSON.stringify({ id: mine.id })}\n`);
    assert.deepEqual(await there.read(theirs.id), theirs);
    const reference = entity.references.find(r => r.target && own.some(e => e.name === r.target));
    if (reference) {
      const foreign = await there.sibling(reference.target).create();
      await here.expect(400, 'POST', '', await here.body({ [reference.property]: reference.many ? [foreign.id] : foreign.id }));
    }
    const unique = entity.fields.find(f => f.unique && f.examples.length && !f.version);
    if (unique) assert.equal((await there.create({ [unique.name]: mine[unique.name] }))[unique.name], mine[unique.name], 'another tenant may use the same value');
  });

  it('stay apart when their requests come at the same time', async () => {
    const [here, there] = [api.records(own[0].name), api.records(own[0].name, other)];
    const [mine, theirs] = [await here.create(), await there.create()];
    const answers = await Promise.all(Array.from({ length: 24 }, (_, i) => (i % 2 ? there : here).ids(`id.in=${mine.id},${theirs.id}`)));
    assert.deepEqual(answers, answers.map((_, i) => [i % 2 ? theirs.id : mine.id]));
  });

  const guarded = own.find(e => !e.operations.some(o => o.action === 'read' && o.open));
  const visit = async (token, tenant) => (await api.request('GET', `/api/${guarded.resource}`, { token, tenant })).status;

  it('are chosen by a header that must name one of the caller\'s own', async () => {
    const token = await api.admin();
    const answers = [api.tenant, null, 'not-a-uuid', other, randomUUID()].map(tenant => visit(token, tenant));
    assert.deepEqual(await Promise.all(answers), [200, 400, 400, 403, 403]);
  });

  it('do not tell a stranger whether they exist', async () => {
    const token = await api.admin();
    const refusal = async tenant => {
      const { status, body } = await api.request('GET', `/api/${guarded.resource}`, { token, tenant });
      return { status, title: body.title, detail: body.detail };
    };
    assert.deepEqual(await refusal(other), await refusal(randomUUID()));
  });

  it('give the roles: those in the token do not count', async () => {
    const [reader] = guarded.roles.read;
    const sub = `member-${randomUUID()}`;
    const token = await api.token([reader], { sub });
    await api.join(other, sub, ['ROLE_NOT_GRANTED']);
    assert.deepEqual([await visit(token, api.tenant), await visit(token, other)], [200, 403]);
    assert.equal(await visit(await api.token([reader], { tenantRoles: [] })), 403);
  });

  it('are made, renamed, suspended and staffed by the platform only', async () => {
    const outsider = { token: await api.admin(), tenant: null };
    for (const [method, body] of [['GET'], ['POST', { slug: 'x', name: 'x' }]]) assert.equal((await api.request(method, TENANTS, { ...outsider, body })).status, 403);
    const id = await api.createTenant();
    const { slug } = await api.operate('GET', `/${id}`, undefined, 200);
    await api.operate('POST', '', { slug, name: 'Again' }, 409);
    await api.operate('POST', '', { slug: 'Bad Slug!', name: 'x' }, 400);
    await api.operate('PATCH', `/${id}`, { status: 'deleted' }, 400);
    await api.operate('GET', `/${randomUUID()}`, undefined, 404);
    assert.equal((await api.operate('PATCH', `/${id}`, { name: 'Renamed' }, 200)).name, 'Renamed');

    const [reader] = guarded.roles.read;
    const sub = `member-${randomUUID()}`;
    const token = await api.token([reader], { sub, member: null });
    assert.equal(await visit(token, id), 403, 'not a member yet');
    await api.join(id, sub, [reader]);
    assert.equal(await visit(token, id), 200);
    await status(id, 'suspended');
    assert.equal(await visit(token, id), 403, 'suspended');
    await status(id, 'active');
    assert.equal(await visit(token, id), 200);
    await api.operate('PUT', `/${id}/members/${sub}`, { roles: ['admin'] }, 400);
    await api.operate('PUT', `/${id}/members/bad%20subject`, { roles: [] }, 400);
    await api.operate('DELETE', `/${id}/members/${sub}`, undefined, 204);
    await api.operate('DELETE', `/${id}/members/${sub}`, undefined, 404);
    assert.equal(await visit(token, id), 403, 'no member any more');
  });

  it('have quotas that the platform sets', async () => {
    const { resource, name } = own[0];
    const records = api.records(name);
    const { total } = await records.expect(200, 'GET', '?size=1');
    const path = `/${api.tenant}/quotas`;
    assert.deepEqual(await api.operate('PUT', path, { quotas: { [resource]: total + 1 } }, 200), { quotas: { [resource]: total + 1 } });
    await records.create();
    await records.expect(409, 'POST', '', await records.body());
    for (const quotas of [{ unknown: 1 }, { [resource]: -1 }, { [resource]: 1.5 }]) await api.operate('PUT', path, { quotas }, 400);
    assert.equal((await api.request('PUT', TENANTS + path, { token: await api.admin(), tenant: null, body: { quotas: {} } })).status, 403);
    await api.operate('PUT', path, { quotas: {} }, 200);
    await records.create();
  });

  for (const entity of own.filter(e => has('GET', `/api/${e.resource}/federated`))) it(`let the platform, and nobody else, read all their ${entity.resource}`, async () => {
    const url = `/api/${entity.resource}/federated`;
    const [mine, theirs] = [await api.records(entity.name).create(), await api.records(entity.name, other).create()];
    const read = (query, token = api.platform()) => api.request('GET', `${url}?${query}`, { token, tenant: null });
    const seen = new Map((await read(`tenants=${api.tenant},${other}&size=100`)).body.items.map(item => [item.record.id, item.tenantId]));
    assert.deepEqual([seen.get(mine.id), seen.get(theirs.id)], [api.tenant, other]);
    assert.ok((await read(`tenants=${other}`)).body.items.every(item => item.tenantId === other));
    for (const bad of [randomUUID(), 'not-a-uuid', `${other},${other}`]) assert.equal((await read(`tenants=${bad}`)).status, 400, bad);
    assert.equal((await read('', await api.admin())).status, 403);
  });

  for (const entity of own.filter(e => has('POST', `/api/${e.resource}/broadcast`))) it(`get one of the ${entity.resource} from the platform at once`, async () => {
    const match = entity.fields.find(f => f.unique && f.filters.includes('equals')).name;
    const closed = new Set([...entity.references.map(r => r.property), ...entity.fields.filter(f => f.write).map(f => f.name)]);
    const record = Object.fromEntries(Object.entries(await api.records(entity.name).body()).filter(([name]) => !closed.has(name)));
    const tenants = [api.tenant, other];
    const call = (method, path, body, token = api.platform()) => api.request(method, path, { token, tenant: null, body });
    const send = body => call('POST', `/api/${entity.resource}/broadcast`, { match, record, tenants, ...body });
    const arrive = async () => {
      const { status: accepted, body } = await send({});
      assert.equal(accepted, 202, JSON.stringify(body));
      await until('the broadcast', async () => (await call('GET', `${BROADCASTS}/${body.id}/deliveries`)).body.every(d => d.status === 'succeeded'));
      return Promise.all(tenants.map(async tenant => (await api.records(entity.name, tenant).ids(`${match}.equals=${encodeURIComponent(record[match])}`)).join()));
    };
    const first = await arrive();
    assert.ok(first[0] && first[1] && first[0] !== first[1], 'one record in each tenant');
    assert.deepEqual(await arrive(), first, 'the second time replaces them');
    tenants.forEach((tenant, i) => api.made.push([api.records(entity.name, tenant), first[i]]));
    for (const bad of [{ match: 'id' }, { record: { ...record, nothing: 1 } }, { record: undefined }, { tenants: [randomUUID()] }, { tenants: [] }]) assert.equal((await send(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await call('GET', BROADCASTS, undefined, await api.admin())).status, 403);
  });
});
