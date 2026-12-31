// Questions in plain language (ADR 0076), with a stand-in for the provider: what is sent to it, what is accepted from it, and
// that an answer is exactly what the caller gets from the API without it. How well a real model understands questions is
// not tested here.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { Api, model, multiTenant, usable } from '../lib/api.mjs';
import { operationOf } from '../lib/contract.mjs';
import { KEY, Provider } from '../lib/provider.mjs';

const pairs = (parameters = []) => parameters.map(([name, value]) => ({ name, value }));

if (model.ask) describe('questions in plain language', () => {
  const askable = usable(e => !e.global && e.store === 'table' && e.actions.includes('read'));
  const [first] = askable;
  let api;
  let admin;
  const provider = new Provider(model.ask.provider);
  before(async () => {
    await provider.listen(Number(process.env.CONFORMANCE_PROVIDER_PORT));
    api = await Api.connect();
    admin = await api.admin();
  });
  beforeEach(() => provider.reset());
  afterEach(() => api.clear());
  after(() => provider.close());

  const plan = ({ resource = first.resource, action = 'list', parameters, related = [], ...others } = {}) => JSON.stringify({
    answerable: true, note: 'As I read it.', resource, action, parameters: pairs(parameters), related: related.map(r => ({ parameter: r.parameter, parameters: pairs(r.parameters) })), ...others,
  });
  const ask = (question = 'How many are there?', { token = admin, timeZone, tenant } = {}) => api.request('POST', '/api/ask', { token, tenant, body: { question, ...(timeZone === undefined ? {} : { timeZone }) } });
  /** The answer to a plan, after a look at what the request that it names answers without a model. */
  const same = async asked => {
    provider.says(plan(asked));
    const { status, body } = await ask();
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual([body.answerable, body.note, body.action, body.request.method], [true, 'As I read it.', asked.action ?? 'list', 'GET']);
    const direct = await api.request('GET', body.request.url, { token: admin });
    assert.equal(direct.status, 200, `${body.request.url}: ${JSON.stringify(direct.body)}`);
    assert.deepEqual(body.result, direct.body);
    return body;
  };
  /** The part of what the model reads that is about one resource. */
  const section = (told, resource) => told.join('\n').split('\n\n').find(part => part.startsWith(`${resource} (`));

  it('sends the question and the names of fields, never a record', async () => {
    const record = await api.records(first.name).create();
    provider.says(plan({ parameters: [['size', '5'], ['sort', 'id,desc']] }));
    const { status } = await ask('Which ones are new?', { timeZone: 'Asia/Colombo' });
    assert.equal(status, 200);
    assert.equal(provider.asked.length, 1);
    const [{ path, headers, text, told, schema }] = provider.asked;
    assert.equal(path, provider.wording.path);
    assert.equal(headers['x-api-key'] ?? headers.authorization.replace('Bearer ', ''), KEY);
    assert.match(told.at(-1), /^Time zone of the person: Asia\/Colombo\nTime there: \w+day, \d{4}-\d\d-\d\dT\d\d:\d\d:00\+05:30\n\nQuestion: Which ones are new\?$/);
    for (const entity of model.entities.filter(e => e.store === 'table' && e.actions.includes('read'))) {
      const about = section(told, entity.resource);
      assert.ok(about, entity.resource);
      assert.ok(schema.properties.resource.enum.includes(entity.resource));
      for (const field of entity.fields.filter(f => f.filters.length)) assert.match(about, new RegExp(`^  ${field.name} .*: ${field.filters.join(' ')}`, 'm'));
      for (const { property, target } of entity.references.filter(r => !r.many && r.target)) assert.match(about, new RegExp(`^  ${property} -> ${model.entities.find(e => e.name === target).resource} uuid: `, 'm'));
    }
    for (const secret of [record.id, admin, ...(api.tenant ? [api.tenant] : [])]) assert.equal(text.includes(secret), false);
  });

  it('gives exactly what the API gives: a list, in the order asked for', async () => {
    const records = api.records(first.name);
    const made = [await records.create(), await records.create(), await records.create()].map(r => r.id).sort().reverse();
    const { request, result } = await same({ parameters: [['sort', 'id,desc'], ['size', '2'], ['id.in', made.join(',')]] });
    assert.deepEqual(result.items.map(r => r.id), made.slice(0, 2));
    assert.match(request.url, new RegExp(`^/api/${first.resource}\\?`));
    assert.deepEqual([...new URL(request.url, 'http://service').searchParams], [['sort', 'id,desc'], ['size', '2'], ['id.in', made.join(',')]]);
  });

  it('gives exactly what the API gives: a number, a trend and a table', async () => {
    await api.records(first.name).create();
    assert.ok((await same({ action: 'aggregate' })).result.value >= 1);
    const dated = askable.find(e => e.tools.dates.length);
    if (dated) {
      await api.records(dated.name).create();
      assert.equal((await same({ resource: dated.resource, action: 'trends', parameters: [['date', dated.tools.dates[0]], ['interval', 'month']] })).result.interval, 'month');
    }
    const grouped = askable.find(e => e.tools.groups.length > 1);
    if (grouped) {
      await api.records(grouped.name).create();
      const [row, column] = grouped.tools.groups;
      assert.ok((await same({ resource: grouped.resource, action: 'pivot', parameters: [['row', row], ['column', column]] })).result.total >= 1);
    }
  });

  const refers = e => e.references.find(r => r.required && !r.many && askable.some(t => t.name === r.target));
  for (const entity of askable.filter(refers).slice(0, 1)) it(`finds ${entity.resource} by a condition on what they refer to`, async () => {
    const { name, property, target } = refers(entity);
    const records = api.records(entity.name);
    const record = await records.create();
    const { id } = record[name];
    const about = value => ({ resource: entity.resource, parameters: [['size', '100']], related: [{ parameter: property, parameters: [['id.equals', value]] }] });
    const { request, result } = await same(about(id));
    assert.ok(result.items.some(r => r.id === record.id));
    assert.ok(result.items.every(r => r[name].id === id));
    assert.equal(new URL(request.url, 'http://service').searchParams.get(`${property}.in`), id);
    assert.equal((await same(about(randomUUID()))).result.total, 0, `no ${target} matches`);
    // A condition that names nothing would silently mean everything.
    for (const related of [[{ parameter: property, parameters: [] }], [{ parameter: property, parameters: [['size', '1']] }]]) {
      const wrong = plan({ resource: entity.resource, related });
      provider.says(wrong, wrong);
      assert.equal((await ask()).status, 422);
    }
  });

  it('lets the model correct one mistake, and tells it what was wrong', async () => {
    provider.says(plan({ parameters: [['nothing.equals', '1']] }), plan({ action: 'aggregate' }));
    const { status, body } = await ask();
    assert.deepEqual([status, body.action, provider.asked.length], [200, 'aggregate', 2]);
    assert.match(provider.asked[1].told.at(-1), /^Time zone of the person: UTC\n[^]*Question: How many are there\?\n\nYou answered this before:\n\{[^]*\n\nThe API refused it: [^\n]*nothing\.equals/);
  });

  it('accepts nothing but a plan that the API can check', async () => {
    const wrong = [
      'SELECT 1', '[]', 'null', '{}', '"text"', `${plan()} ${plan()}`,
      plan({ answerable: 'true' }), plan({ note: null }), plan({ resource: null }), plan().replace('"related":[]', '"related":null'), plan().replace('"parameters":[]', '"parameters":null'),
      plan({ resource: 'pg_user' }), plan({ resource: '../admin' }), plan({ resource: '__proto__' }), plan({ action: 'delete' }), plan({ action: 'constructor' }),
      plan({ parameters: [['size', '1000000']] }), plan({ parameters: [['include', 'secrets']] }), plan({ parameters: [['sort', '__proto__,asc']] }),
      plan({ parameters: [['id.equals', "' OR 1=1 --"]] }), plan({ parameters: [['__proto__.equals', '1']] }), plan({ parameters: [['page', '0'], ['page', '1']] }),
      plan({ parameters: [['size', 1]] }), plan({ parameters: Array.from({ length: 41 }, () => ['sort', 'id']) }),
      plan({ action: 'aggregate', parameters: [['fn', 'pg_sleep']] }), plan({ related: [{ parameter: 'constructor', parameters: [['id.specified', 'true']] }] }),
      plan({ related: Array.from({ length: 4 }, () => ({ parameter: 'id', parameters: [['id.specified', 'true']] })) }),
    ];
    for (const text of wrong) {
      provider.reset();
      provider.says(text, text);
      const { status, body } = await ask();
      assert.deepEqual([status, provider.asked.length], [422, 2], text);
      assert.doesNotMatch(JSON.stringify(body), /pg_|SELECT/);
    }
  });

  it('says so when a question cannot be answered', async () => {
    provider.says(plan({ answerable: false, note: 'This is not about the data.' }));
    assert.deepEqual((await ask('What is the weather?')).body, { answerable: false, note: 'This is not about the data.', action: null, request: null, result: null });
    provider.answers(provider.declined);
    const { status, body } = await ask();
    assert.deepEqual([status, body.answerable, body.result], [200, false, null], 'the model declines');
  });

  it('needs a token and a role that may read something', async () => {
    assert.equal((await ask('How many?', { token: '' })).status, 401);
    assert.equal((await ask('How many?', { token: await api.token(['ROLE_NOT_GRANTED']) })).status, 403);
    assert.equal(provider.asked.length, 0);
  });

  const limited = askable.flatMap(entity => entity.fields.filter(f => f.read && f.filters.length).map(field => ({ entity, field, roles: entity.roles.read.filter(role => !field.read.includes(role)) }))).find(({ roles }) => roles.length);
  if (limited) it(`keeps ${limited.entity.name}.${limited.field.name} from who may not see it`, async () => {
    const { entity, field, roles } = limited;
    const wrong = plan({ resource: entity.resource, parameters: [[`${field.name}.specified`, 'true']] });
    provider.says(wrong, wrong, plan());
    assert.equal((await ask('How much?', { token: await api.token(roles) })).status, 422);
    const shown = new RegExp(`^  ${field.name} `, 'm');
    assert.doesNotMatch(section(provider.asked[0].told, entity.resource), shown);
    await ask();
    assert.match(section(provider.asked.at(-1).told, entity.resource), shown);
  });

  const open = entity => operationOf('GET', `/api/${entity.resource}`).security?.length === 0;
  const closed = askable.filter(entity => !open(entity)).flatMap(entity => askable.flatMap(other => other.roles.read.filter(role => !entity.roles.read.includes(role)).map(role => ({ entity, role }))))[0];
  if (closed) it(`does not name ${closed.entity.resource} to who may not read them`, async () => {
    const wrong = plan({ resource: closed.entity.resource });
    provider.says(wrong, wrong);
    assert.equal((await ask('Who are they?', { token: await api.token([closed.role]) })).status, 422);
    const [{ told, schema }] = provider.asked;
    assert.equal(section(told, closed.entity.resource), undefined);
    assert.equal(schema.properties.resource.enum.includes(closed.entity.resource), false);
    assert.doesNotMatch(told.join('\n'), new RegExp(`-> ${closed.entity.resource} `));
  });

  if (multiTenant) it('answers with the records of the own tenant only', async () => {
    const { id } = await api.records(first.name).create();
    const tenant = await api.createTenant();
    const token = await api.admin({ member: tenant });
    provider.says(plan({ parameters: [['id.equals', id]] }), plan({ parameters: [['id.equals', id]] }));
    assert.equal((await ask('Which one?', { token, tenant })).body.result.total, 0);
    assert.equal((await ask('Which one?', { token })).status, 403, 'who is no member asks nothing');
    assert.equal(provider.asked.length, 1);
  });

  it('checks the question before it costs anything', async () => {
    for (const question of ['', 7, null, 'x'.repeat(1001)]) assert.equal((await ask(question)).status, 400);
    for (const timeZone of ['Mars/Phobos', '', 5]) assert.equal((await ask('When?', { timeZone })).status, 400, String(timeZone));
    assert.equal((await api.request('POST', '/api/ask', { token: admin, body: { question: 'When?', sql: 'SELECT 1' } })).status, 400);
    assert.equal(provider.asked.length, 0);
  });

  it('answers 503 when the provider fails, and says nothing about why', async () => {
    const elsewhere = { status: 307, text: '{}', headers: { location: `http://127.0.0.1:${process.env.CONFORMANCE_PROVIDER_PORT}/elsewhere` } };
    const failures = [{ status: 400, text: JSON.stringify({ error: { message: 'secret detail' } }) }, { status: 401, text: '{}' }, elsewhere, { text: 'not json' }, provider.cut, { text: 'null' }, { text: '{}' }];
    for (const failure of failures) {
      provider.reset();
      provider.answers(failure);
      const { status, body } = await ask();
      assert.equal(status, 503, JSON.stringify(failure));
      assert.doesNotMatch(JSON.stringify(body), /secret|conformance-key|127\.0\.0\.1/);
      assert.ok(provider.asked.every(({ path }) => path === provider.wording.path), 'the key goes nowhere else');
    }
  });

  it('stops waiting for a slow provider, and never waits for too many', async () => {
    provider.answers({ silent: true }, { silent: true }, { silent: true });
    const start = performance.now();
    assert.deepEqual((await Promise.all([ask(), ask(), ask()])).map(({ status }) => status), [503, 503, 503]);
    assert.equal(provider.asked.length, 2, 'the third is refused at once');
    assert.ok(performance.now() - start < 6000);
    provider.reset();
    provider.says(plan({ action: 'aggregate' }));
    assert.equal((await ask()).status, 200, 'places are free again');
  });
});
