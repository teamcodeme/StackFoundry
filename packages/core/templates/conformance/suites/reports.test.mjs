// Reports and changes to many records (ADR 0070): trends, pivot tables, bulk change, bulk replace, change of state.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, assertSame, editOf, model, usable } from '../lib/api.mjs';

const sum = values => values.reduce((a, b) => a + b, 0);
const sorted = pairs => pairs.map(pair => JSON.stringify(pair)).sort();

for (const entity of usable(e => e.tools)) {
  describe(`${entity.name} reports and bulk changes`, () => {
    const { tools } = entity;
    let api;
    let records;
    before(async () => { api = await Api.connect(); records = api.records(entity.name); });
    afterEach(() => api.clear());
    const two = async () => [await records.create(), await records.create()];
    const refuses = async (path, queries) => { for (const query of queries) await records.expect(400, 'GET', `/${path}?${query}`); };
    const unchanged = async made => { for (const record of made) assert.deepEqual(await records.read(record.id), record); };

    const [date] = tools.dates;
    if (date) it(`counts per period of ${date}`, async () => {
      const made = await two();
      const filter = `id.in=${made.map(r => r.id)}`;
      const values = made.map(r => r[date]).filter(value => value !== null).sort();
      const trend = await records.expect(200, 'GET', `/trends?date=${date}&interval=year&${filter}`);
      assert.deepEqual([trend.date, trend.interval, trend.fn, trend.field], [date, 'year', 'count', null]);
      assert.equal(sum(trend.points.map(p => p.value)), values.length);
      if (values.length) assert.equal(trend.points[0].start, `${values[0].slice(0, 4)}-01-01`);
      if (values[0]?.includes('T')) {
        const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Kiritimati' }).format(new Date(values[0]));
        const local = await records.expect(200, 'GET', `/trends?date=${date}&interval=day&timeZone=Pacific/Kiritimati&${filter}`);
        assert.equal(local.points[0].start, day, 'a day begins where the reader is');
      }
      await refuses('trends', ['', 'date=id', 'date=constructor', ...['interval=decade', 'timeZone=%2B05:30', 'fn=sum', 'page=0', 'notAField.equals=1'].map(bad => `date=${date}&${bad}`)]);
    });

    const [row, column] = tools.groups;
    if (column) it(`shows a table of ${row} and ${column} whose totals agree with the aggregates`, async () => {
      const filter = `id.in=${(await two()).map(r => r.id)}`;
      const table = await records.expect(200, 'GET', `/pivot?row=${row}&column=${column}&${filter}`);
      assert.deepEqual([table.total, sum(table.columns.map(c => c.total))], [2, 2]);
      for (const line of table.rows) assert.equal(sum(line.values), line.total);
      const { groups } = await records.expect(200, 'GET', `/aggregate?groupBy=${row}&${filter}`);
      assert.deepEqual(sorted(table.rows.map(r => [r.key, r.total])), sorted(groups.map(g => [g.key, g.value])));
      assert.deepEqual((await records.expect(200, 'GET', `/pivot?row=${row}&column=${column}&id.equals=${randomUUID()}`)).rows, []);
      await refuses('pivot', [`row=${row}`, ...[row, 'notAField', '__proto__', `${column}&fn=median`, `${column}&sort=id,asc`].map(bad => `row=${row}&column=${bad}`)]);
    });

    if (tools.changeMany) it('changes many at once, or none', async () => {
      const [a, b] = await two();
      const edit = editOf(entity);
      const item = record => ({ id: record.id, ...edit, ...records.version(record) });
      await records.expect(404, 'PATCH', '/bulk', { items: [item(a), { ...item(b), id: randomUUID() }] });
      for (const items of [[], {}, [item(a), item(a)], [{ ...item(a), notAField: 1 }], [{ ...item(a), id: 'x' }], [null], Array.from({ length: 101 }, () => item(a))]) await records.expect(400, 'PATCH', '/bulk', { items });
      await unchanged([a, b]);
      const done = await records.expect(200, 'PATCH', '/bulk', { items: [item(b), item(a)] });
      assert.deepEqual(done.map(r => r.id), [b.id, a.id], 'in the order of the request');
      for (const field of entity.fields) if (field.name in edit) for (const record of done) assertSame(field, record[field.name], edit[field.name]);
      const both = done.map(item);
      const answers = await Promise.all([both, both.toReversed()].map(items => records.call('PATCH', '/bulk', { items })));
      assert.ok(answers.every(r => [200, 409].includes(r.status)), 'two requests for the same records wait for each other');
    });

    if (tools.replaceMany) it('replaces many at once, or none', async () => {
      const [a, b] = await two();
      const [x, y] = [await records.body(), await records.body()];
      await records.expect(404, 'PUT', '/bulk', { items: [{ id: a.id, ...x }, { id: randomUUID(), ...y }] });
      await unchanged([a, b]);
      const done = await records.expect(200, 'PUT', '/bulk', { items: [{ id: a.id, ...x }, { id: b.id, ...y }] });
      assert.deepEqual(done.map(r => r.id), [a.id, b.id]);
      for (const field of entity.fields.filter(f => f.name in x && !['blob', 'imageBlob'].includes(f.kind) && f.name !== 'isActive')) assertSame(field, done[0][field.name], x[field.name]);
    });

    for (const { field, values } of tools.transitions) it(`moves many to another ${field}, only from where they may be`, async () => {
      const made = await two();
      const ids = made.map(r => r.id).reverse();
      const to = values.find(value => made.every(r => r[field] !== value)) ?? values.find(value => value !== made[0][field]);
      const move = (status, body) => records.expect(status, 'POST', '/bulk-transition', body);
      await move(409, { ids, field, to, from: [to] });
      await move(404, { ids: [ids[0], randomUUID()], field, to });
      for (const bad of [{ ids, to }, { ids, field }, { ids, field: 'id', to }, { ids, field: 'constructor', to }, { ids, field, to: 'NOT_A_STATE' }, { ids, field, to: null }, { ids, field, to, from: ['NOT_A_STATE'] }, { ids: [], field, to }, { ids: [ids[0], ids[0]], field, to }]) await move(400, bad);
      await unchanged(made);
      const done = await move(200, { ids, field, to, remarks: 'Agreed on the phone' });
      assert.deepEqual(done.map(r => [r.id, r[field]]), ids.map(id => [id, to]));
      if (!model.auditLog || entity.global) return;
      const trail = await api.request('GET', `/api/admin/audit?action=data.transition&resourceId=${ids[0]}`, { token: await api.admin() });
      assert.deepEqual(trail.body.items.map(entry => entry.details), [{ field, from: made[1][field], to, remarks: 'Agreed on the phone' }]);
    });
  });
}
