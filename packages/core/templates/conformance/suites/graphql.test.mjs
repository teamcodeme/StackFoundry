// The read-only GraphQL API (ADR 0036): the records and rules of REST, with bounds on what one question may cost.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, entityNamed, model, multiTenant, usable } from '../lib/api.mjs';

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

  const makeable = reference => reference.target && entityNamed(reference.target).actions.includes('create');
  for (const entity of usable(e => !e.global && e.store === 'table' && e.references.some(makeable))) it(`shows what a ${entity.name} refers to`, async () => {
    const records = api.records(entity.name);
    const references = entity.references.filter(makeable);
    const changes = {};
    for (const reference of references) {
      const target = records.sibling(reference.target);
      const { id } = reference.single ? await target.create() : await target.standing();
      changes[reference.property] = reference.many ? [id] : id;
    }
    const record = await records.create(changes);
    const shown = (await data(`{ ${entity.graphql.one}(id: "${record.id}") { ${references.map(r => `${r.name} { id label }`).join(' ')} } }`))[entity.graphql.one];
    const expected = ({ id, ...rest }) => ({ id, label: Object.values(rest).map(value => value === null ? null : String(value))[0] ?? null });
    for (const { name, many } of references) assert.deepEqual(shown[name], many ? record[name].map(expected) : expected(record[name]), name);
  });

  const [entity] = usable(e => !e.global);
  const { one, many } = entity.graphql;

  it('says NOT_FOUND for a record that does not exist', async () => {
    const { status, body } = await ask(`{ ${one}(id: "${randomUUID()}") { id } }`);
    assert.deepEqual([status, body.data[one], body.errors[0].extensions.code], [200, null, 'NOT_FOUND']);
  });

  it('says which field had no answer, and answers the others', async () => {
    const { id } = await api.records(entity.name).create();
    const { status, body } = await ask(`{ good: ${one}(id: "${id}") { id } bad: ${one}(id: "no-id") { id } }`);
    assert.deepEqual([status, body.data], [200, { good: { id }, bad: null }]);
    assert.deepEqual(body.errors.map(e => [e.path, e.extensions.code]), [[['bad'], 'BAD_USER_INPUT']]);
  });

  it('understands other names, fragments, conditions and variables', async () => {
    const { id } = await api.records(entity.name).create();
    const { name } = entity;
    const query = `query Q($id: ID!, $size: Int, $no: Boolean!) {
      first: ${one}(id: $id) { ...Shown other: id @include(if: $no) }
      page: ${many}(size: $size) { size } page: ${many}(size: $size) { ... on ${name}Page { kind: __typename } }
      ... @skip(if: $no) { __typename }
      missing: __typename @include(if: $no)
    } fragment Shown on ${name} { id __typename }`;
    assert.deepEqual(await data(query, { variables: { id, size: 3, no: false } }), { first: { id, __typename: name }, page: { size: 3, kind: `${name}Page` }, __typename: 'Query' });
    const { status, body } = await ask(query, { variables: { size: 3, no: false } });
    assert.deepEqual([status, body.data, body.errors[0].extensions.code], [200, undefined, 'BAD_USER_INPUT'], 'a variable is missing');
  });

  it('tells its schema to tools, outside production', async () => {
    const { __schema: schema, __type: type } = await data(`{ __schema { queryType { name } mutationType { name } } __type(name: "${entity.name}") { kind fields { name } } }`);
    assert.deepEqual(schema, { queryType: { name: 'Query' }, mutationType: null });
    assert.equal(type.kind, 'OBJECT');
    for (const name of ['id', ...entity.graphql.fields]) assert.ok(type.fields.some(f => f.name === name), name);
  });

  if (multiTenant) it('shows another tenant nothing', async () => {
    const { id } = await api.records(entity.name).create();
    const tenant = await api.createTenant();
    const token = await api.admin({ member: tenant });
    const { status, body } = await ask(`{ ${many} { total items { id } } ${one}(id: "${id}") { id } }`, { token, tenant });
    assert.deepEqual([status, body.data, body.errors[0].extensions.code], [200, { [many]: { total: 0, items: [] }, [one]: null }, 'NOT_FOUND']);
    assert.equal((await ask(`{ ${many} { total } }`, { token })).status, 403, 'who is no member asks nothing');
  });

  it('needs a token and a role', async () => {
    assert.equal((await ask(`{ ${many} { total } }`, { token: '' })).status, 401);
    assert.equal((await ask(`{ ${many} { total } }`, { token: await api.token(['ROLE_NOT_GRANTED']) })).status, 403);
  });

  it('refuses what is not one bounded question', async () => {
    const wide = Array.from({ length: 11 }, (_, i) => `a${i}: ${many} { total }`).join(' ');
    const long = Array.from({ length: 201 }, (_, i) => `f${i}: __typename`).join(' ');
    const written = `{ ...F0 } ${Array.from({ length: 60 }, (_, i) => `fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`).join(' ')} fragment F60 on Query { __typename }`;
    for (const query of [`{ ...Wide } fragment Wide on Query { ${wide} }`, written, 'mutation { x }', `query A { ${many} { total } } query B { ${many} { total } }`, '{ nothing }', '{', `{ ${wide} }`, `{ ${long} }`, `{ __typename ${' '.repeat(9000)}}`]) {
      assert.equal((await ask(query)).status, 400, query.slice(0, 60));
    }
    assert.equal((await ask(`{ ${many}(size: 100000) { total } }`)).body.errors[0].extensions.code, 'BAD_USER_INPUT');
    assert.equal((await api.request('POST', '/api/graphql', { token: admin, body: [{ query: '{ __typename }' }] })).status, 400);
  });
});
