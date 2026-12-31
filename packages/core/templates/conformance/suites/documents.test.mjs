// Documents (ADR 0044, 0052): objects and lists inside a record are checked, stored and given back like its other fields.
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import { Api, usable } from '../lib/api.mjs';

const nested = usable(e => e.store === 'document' && e.actions.includes('create') && e.fields.some(f => ['object', 'list'].includes(f.kind) && f.examples.length));

if (nested.length) describe('documents', () => {
  let api;
  before(async () => { api = await Api.connect(); });
  afterEach(() => api.clear());

  for (const entity of nested) {
    const objects = entity.fields.filter(f => f.kind === 'object' && f.examples.length);
    const lists = entity.fields.filter(f => f.kind === 'list' && f.examples.length);
    const inside = Object.fromEntries([...objects, ...lists].map(f => [f.name, f.examples[0]]));

    it(`keeps what is inside a ${entity.name}`, async () => {
      const records = api.records(entity.name);
      const made = await records.create(inside);
      const stored = await records.read(made.id);
      for (const [name, value] of Object.entries(inside)) assert.deepEqual(stored[name], value, name);
      const cleared = Object.fromEntries([...objects, ...lists].filter(f => !f.required).map(f => [f.name, null]));
      const changed = await records.expect(200, 'PATCH', `/${made.id}`, { ...cleared, ...records.version(made) });
      for (const name of Object.keys(cleared)) assert.equal(changed[name] ?? null, null, `${name} is gone`);
    });

    it(`refuses what does not belong inside a ${entity.name}`, async () => {
      const records = api.records(entity.name);
      const refused = async (name, value) => assert.equal((await records.call('POST', '', await records.body({ [name]: value }))).status, 400, `${name}: ${JSON.stringify(value).slice(0, 80)}`);
      for (const { name, examples: [value] } of objects) for (const bad of [{ ...value, notAField: 1 }, { ...value, $where: '1' }, [value], 'text']) await refused(name, bad);
      for (const { name, examples: [value] } of lists) for (const bad of [[{ $ne: null }], [null], { 0: value[0] }, 'text', Array.from({ length: 1001 }, () => value[0])]) await refused(name, bad);
    });

    it(`does not take operators of the database from the query of a ${entity.name}`, async () => {
      const records = api.records(entity.name);
      for (const query of ['$where=1', `${entity.fields[0].name}[$ne]=x`, `${[...objects, ...lists][0].name}.equals=x`, 'tenantId.equals=x', '_id.equals=x']) {
        assert.equal((await records.call('GET', `?${encodeURI(query)}`)).status, 400, query);
      }
    });
  }
});
