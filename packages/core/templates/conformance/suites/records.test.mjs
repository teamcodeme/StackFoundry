// Records over REST: create, read, list, filter, aggregate, include, change and delete, for every entity.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, assertSame, blocker, entityNamed, model } from '../lib/api.mjs';

const NUMBERS = ['integer', 'long', 'float', 'double', 'decimal'];

for (const entity of model.entities) {
  describe(entity.name, () => {
    let api;
    let records;
    before(async () => { api = await Api.connect(); records = api.records(entity.name); });
    afterEach(() => api.clear());

    it('lists a page, and refuses what it cannot understand', async () => {
      const page = await records.expect(200, 'GET', '?page=0&size=5');
      assert.deepEqual([page.page, page.size], [0, 5]);
      for (const bad of ['unknown=1', 'id.like=x', `size=${model.maxPageSize + 1}`, 'size=0', 'page=-1', 'sort=nope,asc', "id.equals=1'%20OR%20'1'='1", 'page=1&page=2', 'sort=__proto__,asc', 'constructor.equals=1']) {
        assert.equal((await records.call('GET', `?${bad}`)).status, 400, bad);
      }
    });

    if (!entity.actions.includes('create')) {
      it('is read-only', async () => assert.equal((await records.call('POST', '', {})).status, 404));
      return;
    }
    const reason = blocker(entity);
    if (reason) return it('keeps records', { skip: reason }, () => undefined);

    it('gives back what was created', async () => {
      const body = await records.body();
      const created = await records.create(body);
      for (const field of entity.fields) if (field.name in body && field.kind !== 'blob' && field.kind !== 'imageBlob') assertSame(field, created[field.name], body[field.name]);
      assert.deepEqual(await records.read(created.id), created);
      assert.equal((await records.call('GET', `/${randomUUID()}`)).status, 404);
      assert.equal((await records.call('GET', '/not-a-uuid')).status, 400);
    });

    it('refuses bodies that the contract does not allow', async () => {
      const body = await records.body();
      const refused = await records.call('POST', '', { ...body, unexpectedProperty: 'x' });
      assert.equal(refused.status, 400);
      assert.equal(refused.headers['content-type'].split(';')[0], 'application/problem+json');
      for (const field of entity.fields.filter(f => f.required && !f.version && !f.hasDefault)) {
        assert.equal((await records.call('POST', '', { ...body, [field.name]: undefined })).status, 400, `without ${field.name}`);
        assert.equal((await records.call('POST', '', { ...body, [field.name]: null })).status, 400, `${field.name} is null`);
      }
      for (const field of entity.fields.filter(f => f.name in body && f.kind !== 'json')) {
        assert.equal((await records.call('POST', '', { ...body, [field.name]: { $ne: null } })).status, 400, `${field.name} is an object`);
      }
      for (const reference of entity.references.filter(r => r.target)) {
        assert.equal((await records.call('POST', '', { ...body, [reference.property]: reference.many ? [randomUUID()] : randomUUID() })).status, 400, `unknown ${reference.property}`);
      }
    });

    it('filters and sorts', async () => {
      const [a, b] = [await records.create(), await records.create()];
      const both = [a.id, b.id].sort();
      assert.deepEqual(await records.ids(`id.equals=${a.id}`), [a.id]);
      assert.deepEqual(await records.ids(`id.in=${both}&sort=id,asc`), both);
      assert.deepEqual(await records.ids(`id.in=${both}&sort=id,desc`), both.toReversed());
      assert.deepEqual(await records.ids(`id.in=${both}&sort=id,asc&size=1&page=1`), [both[1]]);
      for (const field of entity.fields.filter(f => f.filters.includes('equals') && a[f.name] !== null)) {
        const matching = [a, b].filter(r => JSON.stringify(r[field.name]) === JSON.stringify(a[field.name])).map(r => r.id).sort();
        assert.deepEqual(await records.ids(`id.in=${both}&sort=id,asc&${field.name}.equals=${encodeURIComponent(a[field.name])}`), matching, field.name);
        if (field.filters.includes('specified')) assert.deepEqual(await records.ids(`id.equals=${a.id}&${field.name}.specified=false`), [], field.name);
      }
    });

    it('aggregates what a list returns', async () => {
      const [a, b] = [await records.create(), await records.create()];
      const aggregate = query => records.expect(200, 'GET', `/aggregate?${query}`);
      assert.equal((await aggregate('')).value, (await records.expect(200, 'GET', '?size=1')).total);
      const grouped = await aggregate(`groupBy=id&id.in=${a.id},${b.id}`);
      assert.deepEqual([grouped.groups.map(g => [g.key, g.value]).sort(), grouped.truncated], [[a.id, b.id].sort().map(id => [id, 1]), false]);
      const number = entity.fields.find(f => NUMBERS.includes(f.kind) && f.filters.length && !f.version && typeof a[f.name] !== 'undefined');
      if (number) {
        const sum = await aggregate(`fn=sum&field=${number.name}&id.in=${a.id},${b.id}`);
        assert.ok(Math.abs(Number(sum.value) - Number(a[number.name]) - Number(b[number.name])) < 1e-3, number.name);
      }
      for (const bad of ['fn=median', 'fn=sum', 'fn=count&field=id', 'groupBy=notAField', 'groupBy=constructor', 'fn=sum&field=__proto__', 'page=1', 'notAField.equals=1']) {
        assert.equal((await records.call('GET', `/aggregate?${bad}`)).status, 400, bad);
      }
    });

    for (const { name, target, property, many } of entity.references.filter(r => r.include && !blocker(entityNamed(r.target)))) {
      it(`shows ${name} as its own read does, when asked to include it`, async () => {
        const other = await records.sibling(target).create();
        const record = await records.create({ [property]: many ? [other.id] : other.id });
        const expected = { ...other };
        for (const r of entityNamed(target).references) if (r.many) delete expected[r.name];
        const one = await records.expect(200, 'GET', `/${record.id}?include=${name}`);
        assert.deepEqual(one, { ...record, [name]: many ? [expected] : expected });
        assert.deepEqual((await records.expect(200, 'GET', `?id.equals=${record.id}&include=${name}`)).items, [one]);
        for (const bad of ['notARelation', `${name},${name}`, 'constructor', '__proto__', '']) {
          assert.equal((await records.call('GET', `/${record.id}?include=${bad}`)).status, 400, bad);
          assert.equal((await records.call('GET', `?include=${bad}`)).status, 400, bad);
        }
      });
    }

    it('creates and deletes many at once, or none', async () => {
      const total = async () => (await records.expect(200, 'GET', '?size=1')).total;
      const [one, two] = [await records.body(), await records.body()];
      const start = await total();
      const made = await records.expect(201, 'POST', '/bulk', { items: [one, two] });
      assert.equal(await total(), start + 2);
      await records.expect(400, 'POST', '/bulk', { items: [await records.body(), { notAField: 1 }] });
      for (const bad of [{}, { items: [] }, { items: 'x' }, { items: Array.from({ length: 101 }, () => one) }]) await records.expect(400, 'POST', '/bulk', bad);
      if (entity.fields.some(f => f.unique && f.name in one)) {
        const twice = await records.body();
        await records.expect(409, 'POST', '/bulk', { items: [await records.body(), twice, twice] });
      }
      assert.equal(await total(), start + 2);
      if (!entity.actions.includes('delete')) return;
      const ids = made.map(record => record.id);
      await records.expect(404, 'POST', '/bulk-delete', { ids: [...ids, randomUUID()] });
      for (const bad of [{}, { ids: [] }, { ids: ['not-a-uuid'] }, { ids: [ids[0], ids[0]] }]) await records.expect(400, 'POST', '/bulk-delete', bad);
      assert.equal(await total(), start + 2);
      await records.expect(204, 'POST', '/bulk-delete', { ids });
      assert.equal(await total(), start);
    });

    if (entity.actions.includes('update')) it('replaces and changes', async () => {
      const created = await records.create();
      const body = { ...(await records.body()), ...Object.fromEntries(entity.fields.filter(f => f.unique && f.name in created).map(f => [f.name, created[f.name]])) };
      const replaced = await records.expect(200, 'PUT', `/${created.id}`, body);
      assert.equal(replaced.id, created.id);
      const field = entity.fields.find(f => !f.version && !f.unique && f.examples.length > 1 && !f.write);
      const change = { ...(field ? { [field.name]: field.examples[1] } : {}), ...records.version(replaced) };
      const changed = await records.expect(200, 'PATCH', `/${created.id}`, change);
      if (field) assertSame(field, changed[field.name], field.examples[1]);
      if (entity.version) {
        assert.equal(changed[entity.version], replaced[entity.version] + 1, 'each change counts the version up');
        await records.expect(409, 'PATCH', `/${created.id}`, change);
        await records.expect(400, 'PATCH', `/${created.id}`, { ...change, [entity.version]: undefined });
      }
      await records.expect(404, 'PUT', `/${randomUUID()}`, body);
      await records.expect(404, 'PATCH', `/${randomUUID()}`, change);
    });

    const unique = entity.fields.find(f => f.unique && f.examples.length && !f.version);
    if (unique) it(`keeps ${unique.name} unique`, async () => {
      const record = await records.create();
      await records.expect(409, 'POST', '', await records.body({ [unique.name]: record[unique.name] }));
    });

    if (entity.actions.includes('delete')) it('deletes', async () => {
      const record = await records.create();
      await records.expect(204, 'DELETE', `/${record.id}`);
      for (const method of ['GET', 'DELETE']) await records.expect(404, method, `/${record.id}`);
    });
  });
}
