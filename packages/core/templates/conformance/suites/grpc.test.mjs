// The read-only gRPC API (ADR 0037), also as gRPC-Web for browsers (ADR 0051): the records and rules of REST.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import { Api, model, multiTenant, usable } from '../lib/api.mjs';
import { Channel, HEALTH, STATUS, callWeb, encode, frame } from '../lib/grpc.mjs';

if (model.grpc) describe('gRPC', () => {
  const { service, messages, methods } = model.grpc;
  const offered = usable(e => !e.global && methods.some(m => m.entity === e.name));
  const pathOf = (entity, kind) => `/${service}/${methods.find(m => m.entity === entity.name && m.kind === kind).name}`;
  const isOpen = entity => entity.operations.some(o => o.action === 'read' && o.open);
  let api;
  let channel;
  let admin;
  before(async () => { api = await Api.connect(); channel = new Channel(); admin = await api.admin(); });
  afterEach(() => api.clear());
  after(() => channel.close());

  const metadata = (token = admin, tenant = api.tenant) => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), ...(multiTenant && tenant ? { [model.tenancy.header.toLowerCase()]: tenant } : {}) });
  const get = (entity, id, sent = metadata()) => channel.call(pathOf(entity, 'get'), { id }, sent);
  const list = (entity, query = {}, sent = metadata()) => channel.call(pathOf(entity, 'list'), query, sent);
  const answer = async call => {
    const { status, details, message } = await call;
    assert.equal(status, STATUS.OK, details);
    return message;
  };

  /** What the message of a record must hold, going by its JSON. */
  function shown(entity, record) {
    const reference = ({ id, ...rest }) => ({ id, ...Object.fromEntries(Object.values(rest).filter(v => v !== null).map(label => ['label', String(label)])) });
    const convert = { Reference: reference, string: String };
    return Object.fromEntries(messages[entity.name].flatMap(({ name, property, type, repeated }) => {
      const value = record[property];
      if (value === null || value === undefined) return repeated ? [[name, []]] : [];
      const one = convert[type] ?? (v => v);
      return [[name, repeated ? value.map(one) : one(value)]];
    }));
  }

  for (const entity of offered) it(`shows a ${entity.name} as REST does`, async () => {
    const records = api.records(entity.name);
    const record = await records.create();
    const expected = shown(entity, await records.read(record.id));
    assert.deepEqual(await answer(get(entity, record.id)), expected);
    const newest = await records.expect(200, 'GET', '?size=5&page=0&sort=id,desc');
    const page = await answer(list(entity, { size: 5, sort: 'id,desc' }));
    assert.deepEqual([page.size, page.page ?? 0, page.total], [5, 0, newest.total]);
    assert.deepEqual(page.items, newest.items.map(item => shown(entity, item)));
    const field = messages[entity.name].find(f => record[f.property] !== null && record[f.property] !== undefined && entity.fields.some(x => x.name === f.property && x.read && entity.roles.read?.some(role => !x.read.includes(role))));
    if (!field) return;
    const { read } = entity.fields.find(x => x.name === field.property);
    const limited = await answer(get(entity, record.id, metadata(await api.token(entity.roles.read.filter(role => !read.includes(role))))));
    assert.equal(limited[field.name], undefined, 'a field policy hides the value');
    assert.notEqual(expected[field.name], undefined);
  });

  const [entity] = offered;
  const guarded = model.entities.find(e => !e.global && !isOpen(e) && methods.some(m => m.entity === e.name));

  it('needs a token, also for what REST shows to everyone', async () => {
    for (const open of [entity, ...offered.filter(isOpen)]) assert.equal((await list(open, {}, metadata(''))).status, STATUS.UNAUTHENTICATED);
    for (const [what, token] of Object.entries(api.badTokens())) assert.equal((await list(entity, {}, metadata(token))).status, STATUS.UNAUTHENTICATED, what);
  });

  it('needs a role that may read', { skip: guarded ? false : 'everyone may read' }, async () => {
    const { status, message } = await list(guarded, {}, metadata(await api.token(['ROLE_NOT_GRANTED'])));
    assert.deepEqual([status, message], [STATUS.PERMISSION_DENIED, undefined]);
  });

  it('says what is wrong with a request', async () => {
    assert.equal((await get(entity, randomUUID())).status, STATUS.NOT_FOUND);
    for (const call of [get(entity, 'not-a-uuid'), get(entity, undefined), get(entity, '../health/live'), list(entity, { size: 100_000 }), list(entity, { size: -1 }), list(entity, { page: -1 }), list(entity, { sort: 'nothing,asc' })]) {
      const { status, details } = await call;
      assert.equal(status, STATUS.INVALID_ARGUMENT, details);
      assert.notEqual(details, '');
    }
    assert.equal((await list(entity, { sort: 'x'.repeat(70_000) })).status, STATUS.RESOURCE_EXHAUSTED);
    assert.equal((await channel.call(`/${service}/DeleteEverything`, {}, metadata())).status, STATUS.UNIMPLEMENTED);
  });

  it('answers the standard health check without a token', async () => {
    for (const name of [undefined, service]) assert.deepEqual(await answer(channel.call(`/${HEALTH}/Check`, { service: name })), { status: 1 });
    assert.equal((await channel.call(`/${HEALTH}/Check`, { service: 'no.such.Service' })).status, STATUS.NOT_FOUND);
    assert.equal((await channel.call(`/${HEALTH}/Watch`)).status, STATUS.UNIMPLEMENTED);
  });

  it('is about the tenant that the metadata names', { skip: multiTenant ? false : 'the project has one tenant' }, async () => {
    const other = await api.createTenant();
    const theirs = await api.records(entity.name, other).create();
    const own = guarded ?? entity;
    assert.equal((await list(entity, {}, { authorization: `Bearer ${admin}` })).status, STATUS.INVALID_ARGUMENT);
    assert.equal((await list(entity, {}, metadata(admin, 'not-a-uuid'))).status, STATUS.INVALID_ARGUMENT);
    if (!isOpen(own)) assert.equal((await list(own, {}, metadata(admin, other))).status, STATUS.PERMISSION_DENIED);
    assert.equal((await list(entity, {}, metadata(admin, randomUUID()))).status, STATUS.PERMISSION_DENIED);
    assert.equal((await get(entity, theirs.id)).status, STATUS.NOT_FOUND);
    assert.ok(!(await answer(list(entity, { size: 50 }))).items.some(item => item.id === theirs.id));
  });

  it('answers browsers with the same messages', async () => {
    const { id } = await api.records(entity.name).create();
    const path = pathOf(entity, 'get');
    const expected = await get(entity, id);
    for (const text of [false, true]) {
      const { http, type, ...answered } = await callWeb(path, { id }, metadata(), { text });
      assert.deepEqual([http, type.startsWith(`application/grpc-web${text ? '-text' : ''}`)], [200, true]);
      assert.deepEqual(answered, expected);
    }
    assert.equal((await callWeb(`/${HEALTH}/Check`)).message.status, 1);
    const request = encode(methods.find(m => m.entity === entity.name && m.kind === 'get').request, { id });
    const refused = [
      [STATUS.UNAUTHENTICATED, callWeb(path, { id }, metadata(''))],
      [STATUS.NOT_FOUND, callWeb(path, { id: randomUUID() }, metadata())],
      [STATUS.UNIMPLEMENTED, callWeb('/no.such.Service/Get', {}, metadata())],
      [STATUS.INVALID_ARGUMENT, callWeb(path, {}, metadata(), { body: frame(request, 1) })],
      [STATUS.INVALID_ARGUMENT, callWeb(path, {}, metadata(), { body: request })],
      [STATUS.INVALID_ARGUMENT, callWeb(path, {}, metadata(), { body: frame(Buffer.from([0x0a, 200])) })],
    ];
    for (const [status, call] of refused) {
      const answered = await call;
      assert.deepEqual([answered.http, answered.status, answered.message], [200, status, undefined], answered.details);
    }
  });

  it('lets browsers send what gRPC-Web clients add', async () => {
    const preflight = await fetch(`${process.env.CONFORMANCE_URL}/api/grpc-web${pathOf(entity, 'get')}`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    const allowed = preflight.headers.get('access-control-allow-headers')?.toLowerCase().split(/, */);
    if (allowed) for (const name of ['x-grpc-web', 'x-user-agent']) assert.ok(allowed.includes(name), name);
    assert.ok(!['*', 'https://evil.example'].includes(preflight.headers.get('access-control-allow-origin')));
  });
});
