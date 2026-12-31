// Offline clients (ADR 0077): GET /api/sync gives every change, and writes can be sent twice.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import { Api, editOf, model, multiTenant, until, usable } from '../lib/api.mjs';

const kept = e => model.features.offline.includes(e.name) && !e.owner;
const linkOf = e => e.references.find(r => r.many && r.target && r.target !== e.name && usable(x => x.name === r.target).length > 0);
const [linked] = usable(e => kept(e) && e.actions.includes('update') && linkOf(e));
const [entity] = usable(e => kept(e) && Object.keys(editOf(e)).length > 0);

if (entity) describe('offline clients', () => {
  let api;
  let records;
  let cursor;
  before(async () => { api = await Api.connect(); records = api.records(entity.name); });
  afterEach(() => api.clear());

  const pull = (query = {}, token = records.caller.token) => api.request('GET', `/api/sync?${new URLSearchParams(query)}`, { token });
  /** Every change since the cursor, page by page. */
  const changesSince = async (from, size = '100') => {
    const changes = [];
    for (let next = from; ;) {
      const { status, body } = await pull({ resources: entity.resource, size, ...(next ? { cursor: next } : {}) });
      assert.equal(status, 200, JSON.stringify(body));
      changes.push(...body.changes);
      next = body.cursor;
      if (!body.more) { cursor = next; return changes; }
    }
  };
  /** Every change after `from` (undefined for all records) up to the one of this record: it comes once no older transaction is open. */
  const changesUntil = async (id, from, size = '100') => {
    const changes = [];
    cursor = from;
    await until(`the change of ${id}`, async () => {
      changes.push(...await changesSince(cursor, size));
      return changes.some(c => c.id === id);
    });
    return changes;
  };
  const write = (method, path, headers, body) => records.call(method, path, body, { headers });
  const change = record => ({ ...editOf(entity), ...records.version(record) });

  it('get every record, and then only what changed, as the API shows it', async () => {
    const [a, b] = [await records.create(), await records.create()];
    let all;
    await until('a time without open transactions', async () => {
      all = new Map((await changesSince(undefined, '1')).map(c => [c.id, c.record]));
      return all.has(a.id) && all.has(b.id) && (await changesSince(cursor)).length === 0;
    });
    assert.deepEqual([all.get(a.id), all.get(b.id)], [a, b]);
    const edited = await records.edit(a);
    await records.expect(204, 'DELETE', `/${b.id}`);
    const c = await records.create();
    assert.deepEqual((await changesUntil(c.id, cursor, '1')).map(x => [x.id, x.record]), [[a.id, edited], [b.id, null], [c.id, c]]);
  });

  it('miss nothing that changes while they fetch', async () => {
    for (let i = 0; i < 4; i += 1) await records.create();
    let first;
    await until('a record that no open transaction holds back', async () => {
      first = (await pull({ resources: entity.resource, size: '1' })).body;
      return first.changes.length > 0;
    });
    const { id } = first.changes[0];
    const edited = await records.edit(await records.read(id));
    assert.deepEqual((await changesUntil(id, first.cursor)).filter(x => x.id === id).at(-1).record, edited);
  });

  if (linked) it('get a record again when only its links change', async () => {
    const [own, link] = [api.records(linked.name), linkOf(linked)];
    const target = await own.sibling(link.target).create();
    const record = await own.create();
    const changesOf = async from => {
      const page = (await pull({ resources: linked.resource, ...(from ? { cursor: from } : {}) })).body;
      const rest = page.more ? await changesOf(page.cursor) : { cursor: page.cursor, changes: [] };
      return { cursor: rest.cursor, changes: [...page.changes, ...rest.changes] };
    };
    let last;
    await until('the new record', async () => { last = await changesOf(last?.cursor); return last.changes.some(c => c.id === record.id); });
    const changed = await own.edit(record, { [link.property]: [target.id] });
    await until('the change of its links', async () => { last = await changesOf(last.cursor); return last.changes.some(c => c.id === record.id); });
    assert.deepEqual(last.changes.findLast(c => c.id === record.id).record, changed);
  });

  it('make one record of a create that is sent more than once', async () => {
    const [key, body] = [randomUUID(), await records.body()];
    api.made.push([records, key]);
    const send = () => write('POST', '', { 'idempotency-key': key }, body);
    const answers = [...await Promise.all([send(), send(), send()]), await send()];
    assert.deepEqual(answers.map(a => [a.status, a.body.id]), answers.map(() => [201, key]));
    assert.deepEqual((await changesUntil(key, undefined)).filter(c => c.id === key).map(c => c.revision), [key]);
  });

  it('change a record once, and only the revision they saw', async () => {
    const record = await records.create();
    const revisionOf = async () => (await changesUntil(record.id, undefined)).find(c => c.id === record.id).revision;
    const [seen, key] = [await revisionOf(), randomUUID()];
    const send = () => write('PATCH', `/${record.id}`, { 'idempotency-key': key, 'if-match': `"${seen}"` }, change(record));
    const [first, again] = [await send(), await send()];
    assert.deepEqual([first.status, again.status, again.body], [200, 200, first.body]);
    assert.equal(await revisionOf(), key);
    assert.equal((await write('PATCH', `/${record.id}`, { 'if-match': `"${seen}"` }, change(first.body))).status, 412);
    assert.equal((await write('DELETE', `/${record.id}`, { 'if-match': `"${seen}"` })).status, 412);
    assert.equal((await write('DELETE', `/${record.id}`, { 'if-match': `"${key}"` })).status, 204);
  });

  it('hear about headers and cursors that make no sense', async () => {
    const { id } = await records.create();
    const body = await records.body();
    for (const key of ['1', '00000000-0000-0000-0000-000000000000', randomUUID().toUpperCase()]) assert.equal((await write('POST', '', { 'idempotency-key': key }, body)).status, 400, key);
    for (const match of ['*', id, `W/"${id}"`, `"${id}", "${id}"`]) assert.equal((await write('DELETE', `/${id}`, { 'if-match': match })).status, 400, match);
    for (const query of [{ cursor: 'x' }, { cursor: Buffer.from('{}').toString('base64url') }, { resources: 'nothing' }, { size: '0' }, { size: '100000' }, { other: '1' }]) assert.equal((await pull(query)).status, 400, JSON.stringify(query));
  });

  it('start again when what they may see is another thing now', async () => {
    await changesSince();
    assert.equal((await pull({ cursor })).status, 410, 'other resources than before');
  });

  it('get nothing that their user may not read', async () => {
    const { id } = await records.create();
    const stranger = await api.token(['ROLE_NOT_GRANTED']);
    assert.equal((await pull({ resources: entity.resource }, stranger)).status, 403);
    const all = await pull({}, stranger);
    assert.ok(all.status === 403 || !all.body.changes.some(c => c.id === id));
  });

  if (multiTenant && !entity.global) it('get nothing of another tenant, and learn nothing from its cursor', async () => {
    const { id } = await records.create();
    const tenant = await api.createTenant();
    const other = { token: await api.admin({ member: tenant }), tenant };
    const ask = (query = {}) => api.request('GET', `/api/sync?${new URLSearchParams({ resources: entity.resource, ...query })}`, other);
    let page = await ask();
    await records.edit(await records.read(id));
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual([page.status, page.body.changes], [200, []]);
      page = await ask({ cursor: page.body.cursor });
    }
    assert.equal((await pull({ resources: entity.resource, cursor: page.body.cursor })).status, 410);
    const key = { 'idempotency-key': id };
    assert.equal((await api.request('POST', `/api/${entity.resource}`, { ...other, headers: key, body: await api.records(entity.name, tenant).body() })).status, 409, 'the id of a record of another tenant');
  });
});
