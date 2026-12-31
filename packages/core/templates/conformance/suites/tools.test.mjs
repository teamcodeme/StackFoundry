// Tools for people who work with records (ADR 0069): export, clone, free values, suggestions, impact, timeline, anonymize.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, usable } from '../lib/api.mjs';

const BOM = '\uFEFF';

for (const entity of usable(e => e.tools)) {
  describe(`${entity.name} tools`, () => {
    const { tools } = entity;
    let api;
    let records;
    before(async () => { api = await Api.connect(); records = api.records(entity.name); });
    afterEach(() => api.clear());
    const refuses = async (path, queries) => { for (const query of queries) await records.expect(400, 'GET', `/${path}?${query}`); };

    it('exports what a list returns, in its order, as CSV, NDJSON and XLSX', async () => {
      const ids = [(await records.create()).id, (await records.create()).id].sort().reverse();
      const filter = `id.in=${ids}&sort=id,desc`;
      assert.equal(await records.expect(200, 'GET', `/export?format=ndjson&fields=id&${filter}`), ids.map(id => `${JSON.stringify({ id })}\n`).join(''));
      assert.equal(await records.expect(200, 'GET', `/export?fields=id&${filter}`), `${BOM}id\r\n${ids.map(id => `${id}\r\n`).join('')}`);
      const csv = await records.call('GET', `/export?${filter}`);
      assert.equal(csv.headers['content-disposition'], `attachment; filename="${entity.resource}.csv"`);
      assert.equal(csv.body.split('\r\n')[0], BOM + tools.columns.join(','));
      const xlsx = await records.call('GET', `/export?format=xlsx&${filter}`);
      assert.deepEqual([xlsx.status, xlsx.bytes.subarray(0, 2).toString()], [200, 'PK'], 'an XLSX file is a ZIP archive');
      await refuses('export', ['format=pdf', 'fields=notAField', 'fields=id,id', 'page=1', 'notAField.equals=1', 'fields=constructor']);
    });

    if (tools.clone) it('clones a record, with the checks of a create', async () => {
      const source = await records.create();
      if (tools.mustChange.length) await records.expect(400, 'POST', `/${source.id}/clone`, {});
      const fresh = await records.body();
      const changes = Object.fromEntries(tools.mustChange.map(name => [name, fresh[name]]));
      const clone = await records.expect(201, 'POST', `/${source.id}/clone`, changes);
      api.made.push([records, clone.id]);
      assert.notEqual(clone.id, source.id);
      for (const name of tools.copied) if (name in source) assert.deepEqual(clone[name], source[name], name);
      await records.expect(400, 'POST', `/${source.id}/clone`, { ...changes, notAField: 1 });
      await records.expect(404, 'POST', `/${randomUUID()}/clone`, changes);
    });

    const unique = entity.fields.find(f => tools.unique.includes(f.name) && f.examples.length);
    if (unique) it('says whether a unique value is free', async () => {
      const record = await records.create();
      const value = encodeURIComponent(record[unique.name]);
      const ask = query => records.expect(200, 'GET', `/check-unique?field=${unique.name}&${query}`);
      assert.deepEqual(await ask(`value=${value}`), { field: unique.name, available: false });
      assert.equal((await ask(`value=${value}&except=${record.id}`)).available, true, 'its own value is no conflict');
      if (unique.free) assert.equal((await ask(`value=${randomUUID().slice(0, unique.maxLength ?? 36)}`)).available, true);
      await refuses('check-unique', ['field=notAField&value=1', 'field=id&value=1', 'field=constructor&value=1', `field=${unique.name}`, `field=${unique.name}&value=${value}&except=x`]);
    });

    const suggest = entity.fields.find(f => tools.suggest.includes(f.name) && f.examples.length);
    if (suggest) it('suggests values that contain a text, among the records of a filter', async () => {
      const record = await records.create();
      const value = record[suggest.name];
      const ask = async (text, id) => (await records.expect(200, 'GET', `/autocomplete?field=${suggest.name}&q=${encodeURIComponent(text)}&id.equals=${id}`)).values;
      assert.deepEqual(await ask(value.slice(0, 3).toLowerCase(), record.id), [value]);
      assert.deepEqual(await ask('', record.id), [value]);
      assert.deepEqual(await ask(value, randomUUID()), []);
      assert.deepEqual(await ask('%', record.id), value.includes('%') ? [value] : [], 'wildcards are plain characters');
      await refuses('autocomplete', ['field=notAField', ...['limit=0', 'limit=51', 'page=0', 'notAField.equals=1'].map(bad => `field=${suggest.name}&${bad}`)]);
    });

    if (tools.impact) it('tells what a delete would do to other records', async () => {
      const record = await records.create();
      const impact = await records.expect(200, 'GET', `/${record.id}/impact`);
      assert.equal(impact.deletable, true);
      assert.deepEqual(impact.dependents.map(({ resource, relation, effect }) => ({ resource, relation, effect })), tools.dependents);
      await records.expect(204, 'DELETE', `/${record.id}`);
      await records.expect(404, 'GET', `/${randomUUID()}/impact`);
    });

    for (const other of usable(e => e.global === entity.global)) {
      const reference = tools.impact && !entity.features.softDelete ? other.references.find(r => r.target === entity.name && r.required && !r.many) : undefined;
      if (reference) it(`cannot be deleted while a ${other.name} needs it`, async () => {
        const record = await records.create();
        const dependent = await records.sibling(other.name).create({ [reference.property]: record.id });
        const impact = await records.expect(200, 'GET', `/${record.id}/impact`);
        const row = impact.dependents.find(d => d.resource === other.resource && d.relation === reference.name);
        assert.deepEqual([impact.deletable, row.count], [false, 1]);
        await records.expect(409, 'DELETE', `/${record.id}`);
        assert.equal((await records.sibling(other.name).read(dependent.id)).id, dependent.id);
      });
    }

    if (tools.timeline) it('tells what happened, newest first, page by page', async () => {
      const record = await records.create();
      await records.edit(record, {});
      const read = query => records.expect(200, 'GET', `/${record.id}/timeline?${query}`);
      const all = await read('');
      assert.deepEqual([all.items.map(i => [i.action, i.text]), all.next], [[['data.update', 'Changed'], ['data.create', 'Created']], null]);
      const first = await read('limit=1');
      const second = await read(`limit=1&before=${encodeURIComponent(first.next)}`);
      assert.deepEqual([[...first.items, ...second.items], second.next], [all.items, null]);
      if (entity.features.trackViews) {
        const reader = `reader-${randomUUID()}`;
        await records.expect(200, 'POST', `/${record.id}/assign-receivers`, { receivers: [reader] });
        await records.as(await api.admin({ sub: reader })).expect(200, 'GET', `/${record.id}/view`);
        const [latest] = (await read('')).items;
        assert.deepEqual([latest.type, latest.actor, latest.text], ['seen', reader, 'Seen']);
      }
      await records.expect(400, 'GET', `/${record.id}/timeline?before=yesterday`);
      await records.expect(404, 'GET', `/${randomUUID()}/timeline`);
    });

    if (tools.personal.length) it('forgets a person, and nobody else', async () => {
      const [record, other] = [await records.create(), await records.create()];
      assert.equal((await records.expect(200, 'POST', `/${record.id}/anonymize`)).records, 1);
      const now = await records.read(record.id);
      for (const { property, rule, suffix } of tools.personal) {
        if (rule === 'text') assert.ok(/^anonymized-[0-9a-f]*/.test(now[property]) && now[property].endsWith(suffix), `${property}: ${now[property]}`);
        else assert.equal(now[property] ?? null, null, property);
      }
      assert.deepEqual(await records.read(other.id), other);
      await records.expect(404, 'POST', `/${randomUUID()}/anonymize`);
    });
  });
}
