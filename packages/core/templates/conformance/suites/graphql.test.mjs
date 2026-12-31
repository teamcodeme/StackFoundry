// The read-only GraphQL API (ADR 0036): the records and rules of REST, with bounds on what one question may cost.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, model, usable } from '../lib/api.mjs';

if (model.features.graphql) describe('GraphQL', () => {
  let api;
  let admin;
  before(async () => { api = await Api.connect(); admin = await api.admin(); });
  afterEach(() => api.clear());
  const ask = (query, { token = admin, variables, tenant } = {}) => api.request('POST', '/api/graphql', { token, tenant, body: { query, ...(variables ? { variables } : {}) } });
  const data = async (query, options) => {
    const { status, body } = await ask(query, options);
    assert.deepEqual([status, body.errors], [200, undefined], JSON.stringify(body));
    return body.data;
  };

  for (const entity of usable(e => !e.global)) it(`shows a ${entity.name} as REST does`, async () => {
    const { one, many, fields } = entity.graphql;
    const records = api.records(entity.name);
    const record = await records.create();
    const shown = fields.filter(name => name in record);
    const found = (await data(`query One($id: ID!) { ${one}(id: $id) { id ${shown.join(' ')} } }`, { variables: { id: record.id } }))[one];
    assert.equal(found.id, record.id);
    for (const name of shown) assert.equal(String(found[name]), String(record[name]), name);
    const list = (await data(`{ ${many}(size: 5) { total size items { id } } }`))[many];
    assert.deepEqual([list.size, list.total], [5, (await records.expect(200, 'GET', '?size=1')).total]);
    const field = entity.fields.find(f => f.read && fields.includes(f.name) && record[f.name] !== null && entity.roles.read.some(role => !f.read.includes(role)));
    if (!field) return;
    const limited = await api.token(entity.roles.read.filter(role => !field.read.includes(role)));
    assert.equal((await data(`{ ${one}(id: "${record.id}") { ${field.name} } }`, { token: limited }))[one][field.name], null, 'a field policy hides the value');
  });

  const [entity] = usable(e => !e.global);
  const { one, many } = entity.graphql;

  it('says NOT_FOUND for a record that does not exist', async () => {
    const { status, body } = await ask(`{ ${one}(id: "${randomUUID()}") { id } }`);
    assert.deepEqual([status, body.data[one], body.errors[0].extensions.code], [200, null, 'NOT_FOUND']);
  });

  it('needs a token and a role', async () => {
    assert.equal((await ask(`{ ${many} { total } }`, { token: '' })).status, 401);
    assert.equal((await ask(`{ ${many} { total } }`, { token: await api.token(['ROLE_NOT_GRANTED']) })).status, 403);
  });

  it('refuses what is not one bounded question', async () => {
    const wide = Array.from({ length: 11 }, (_, i) => `a${i}: ${many} { total }`).join(' ');
    const long = Array.from({ length: 201 }, (_, i) => `f${i}: __typename`).join(' ');
    for (const query of ['mutation { x }', `query A { ${many} { total } } query B { ${many} { total } }`, '{ nothing }', '{', `{ ${wide} }`, `{ ${long} }`, `{ __typename ${' '.repeat(9000)}}`]) {
      assert.equal((await ask(query)).status, 400, query.slice(0, 60));
    }
    assert.equal((await ask(`{ ${many}(size: 100000) { total } }`)).body.errors[0].extensions.code, 'BAD_USER_INPUT');
    assert.equal((await api.request('POST', '/api/graphql', { token: admin, body: [{ query: '{ __typename }' }] })).status, 400);
  });
});
