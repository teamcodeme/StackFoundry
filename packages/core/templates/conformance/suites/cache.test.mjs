// Answers from a cache (ADR 0026): never older than a change through the API, and never those of somebody else.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, editOf, entityNamed, model, multiTenant, usable } from '../lib/api.mjs';
import { ask } from '../lib/redis.mjs';

const { cache } = JSON.parse(process.env.CONFORMANCE_SECRETS);
const missing = cache.url || process.env.CI ? false : 'set CACHE_URL to a disposable Redis or Valkey server';
const skip = model.features.cache ? missing : 'the project has no cache';

const changeable = entity => entity.actions.includes('update') && Object.keys(editOf(entity)).length > 0;
const own = usable(e => e.store === 'table' && changeable(e) && !e.global);
const example = own.find(e => !e.operations.some(o => o.action === 'read' && o.open));

describe('cache', { skip }, () => {
  let api;
  before(async () => { api = await Api.connect(); });
  afterEach(() => api.clear());

  /** Asks often enough for an answer to be kept and given again. */
  const settle = async question => {
    await question();
    await question();
    return question();
  };
  const space = tenant => `${cache.prefix}:${multiTenant ? `t:${tenant}` : 'single'}`;

  for (const entity of usable(changeable).filter(e => e.store === 'table')) {
    it(`shows a change of ${entity.name} at once`, async () => {
      const records = api.records(entity.name);
      const created = await records.create();
      const one = () => records.read(created.id);
      const list = async () => (await records.expect(200, 'GET', `?id.equals=${created.id}`)).items[0];
      await settle(one);
      await settle(list);
      const changed = await records.edit(created);
      const [field, value] = Object.entries(editOf(entity))[0];
      assert.notDeepEqual(created[field], changed[field], `${field} is ${JSON.stringify(value)}`);
      assert.deepEqual((await one())[field], changed[field]);
      assert.deepEqual((await list())[field], changed[field]);
      if (!entity.actions.includes('delete')) return;
      await settle(one);
      await records.expect(204, 'DELETE', `/${created.id}`);
      await records.expect(404, 'GET', `/${created.id}`);
      assert.equal(await list(), undefined);
    });
  }

  // A reference shows a property of the other record, such as its name.
  for (const entity of own) {
    for (const reference of entity.references.filter(r => r.target && !r.many && r.target !== entity.name)) {
      const target = entityNamed(reference.target);
      if (!target.actions.includes('create') || !target.actions.includes('update') || target.store !== 'table') continue;
      it(`shows a change of ${target.name} in ${entity.name}.${reference.name}`, async t => {
        const [records, targets] = [api.records(entity.name), api.records(target.name)];
        const other = await targets.create();
        const created = await records.create({ [reference.property]: other.id });
        const shown = async () => (await records.read(created.id))[reference.name];
        const field = target.fields.find(f => f.name in ((created[reference.name]) ?? {}) && f.name !== 'id' && f.free && !f.write && !f.read);
        if (!field) return t.skip('the reference shows only the id');
        await settle(shown);
        const text = `new ${randomUUID()}`.slice(0, field.maxLength ?? 255);
        await targets.edit(other, { [field.name]: text });
        assert.equal((await shown())[field.name], text);
      });
    }
  }

  for (const entity of usable(e => e.store === 'table' && e.fields.some(f => f.read && f.examples.length))) {
    const field = entity.fields.find(f => f.read && f.examples.length);
    const others = entity.roles.read?.filter(role => !field.read.includes(role) && role !== model.tenancy.platformRole) ?? [];
    const open = entity.roles.read === undefined || others.length > 0;
    it(`does not give ${entity.name}.${field.name} to a caller who may not see it`, { skip: open ? false : 'every reader may see it' }, async () => {
      const records = api.records(entity.name);
      const created = await records.create();
      const full = await settle(() => records.read(created.id));
      assert.ok(field.name in full, 'an administrator sees it');
      const reader = records.as(await api.token(others.slice(0, 1)));
      const seen = await settle(async () => (await reader.call('GET', `/${created.id}`)).body);
      assert.ok(!(field.name in seen), JSON.stringify(seen));
      assert.ok(field.name in (await records.read(created.id)));
    });
  }

  it('asks who calls before it looks', { skip: example ? false : 'no entity fits' }, async () => {
    const records = api.records(example.name);
    const created = await records.create();
    await settle(() => records.read(created.id));
    assert.equal((await records.as(api.badTokens().expired).call('GET', `/${created.id}`)).status, 401);
    if (!multiTenant) return;
    const tenant = await api.createTenant();
    const theirs = api.records(example.name, tenant);
    await settle(() => theirs.expect(404, 'GET', `/${created.id}`));
    assert.deepEqual((await theirs.expect(200, 'GET', `?id.equals=${created.id}`)).items, []);
  });

  it('keeps answers below the keys of the tenant, for a short time, and encrypted', { skip: example ? false : 'no entity fits' }, async () => {
    const records = api.records(example.name);
    const created = await records.create();
    await settle(() => records.read(created.id));
    const start = `${space(api.tenant)}:${example.resource}:d:`;
    const [keys] = await ask(cache.url, ['KEYS', `${start}*`]);
    assert.ok(keys.length > 0, 'nothing was kept');
    const values = await ask(cache.url, ...keys.flatMap(key => [['GET', key], ['PTTL', key]]));
    for (let i = 0; i < values.length; i += 2) {
      if (values[i] === null) continue; // it has just ended
      assert.match(values[i], /^v1\./);
      assert.ok(!values[i].includes(created.id) && !Buffer.from(values[i].slice(3), 'base64').includes(created.id), 'readable');
      assert.ok(values[i + 1] > 0 && values[i + 1] <= 3_600_000, `it ends in ${values[i + 1]} ms`);
    }
    const [all] = await ask(cache.url, ['KEYS', `${cache.prefix}:*`]);
    assert.ok(all.every(key => !key.includes(created.id)), 'an id is part of a key');
  });
});
