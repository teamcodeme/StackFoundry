// Live events (ADR 0031, 0038, 0041): callers hear of every change that they may read, and of nothing else.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { afterEach, before, describe, it } from 'node:test';
import { Api, model, multiTenant, until, usable } from '../lib/api.mjs';
import { has } from '../lib/contract.mjs';

const BASE_URL = process.env.CONFORMANCE_URL;
// The service has the broker of MESSAGING_URL. Continuous integration must have one.
const skip = process.env.MESSAGING_URL || process.env.CI ? false : 'set MESSAGING_URL to a disposable broker';
const deletable = e => e.actions.includes('delete');
const [entity] = usable(e => !e.owner && !e.global && deletable(e));

/** A stream of server-sent events. `events` grows while it is open. */
class Stream {
  events = [];
  #ending = new AbortController();

  static async open(headers) {
    const stream = new Stream();
    stream.answer = await fetch(`${BASE_URL}/api/events`, { headers, signal: stream.#ending.signal });
    if (stream.answer.ok) stream.#read().catch(() => undefined);
    return stream;
  }

  async #read() {
    let text = '';
    for await (const piece of this.answer.body.pipeThrough(new TextDecoderStream())) {
      text += piece;
      const blocks = text.split('\n\n');
      text = blocks.pop();
      for (const block of blocks) {
        const fields = Object.fromEntries(block.split('\n').filter(line => /^\w+:/.test(line)).map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
        if (fields.event && fields.event !== 'heartbeat') this.events.push({ ...fields, data: fields.data ? JSON.parse(fields.data) : undefined });
      }
    }
  }

  /** The changes of one record, as [action]. */
  actions(id) {
    return this.events.filter(e => e.data?.data.id === id).map(e => e.data.data.action);
  }

  hears(id, action = 'created') {
    return until(`the event ${action} of ${id}`, () => this.events.find(e => e.data?.data.id === id && e.data.data.action === action));
  }

  close() {
    this.#ending.abort();
  }
}

/** A WebSocket and what it brought. */
async function connect(hello) {
  const socket = new WebSocket(`${BASE_URL.replace('http', 'ws')}/api/events/ws`);
  const messages = [];
  socket.addEventListener('message', ({ data }) => messages.push(JSON.parse(data)));
  const closed = new Promise(resolve => socket.addEventListener('close', ({ code }) => resolve(code)));
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
  if (hello !== undefined) socket.send(typeof hello === 'string' ? hello : JSON.stringify(hello));
  return { socket, messages, closed, hears: id => until(`the event of ${id}`, () => messages.find(m => m.event?.data.id === id)) };
}

if (has('GET', '/api/events') && entity) describe('live events', { skip }, () => {
  let api;
  let records;
  const open = [];
  before(async () => {
    api = await Api.connect();
    records = api.records(entity.name);
    const token = await api.admin();
    await until('the connection to the broker', async () => {
      const { status } = await api.request('POST', '/api/events/tickets', { token });
      return status === 201;
    }, 30_000);
  });
  afterEach(async () => {
    for (const stream of open.splice(0)) stream.close();
    await api.clear();
  });

  const listen = async ({ token, tenant = api.tenant, after } = {}) => {
    const headers = { authorization: `Bearer ${token ?? await api.admin()}`, ...(tenant && multiTenant ? { [model.tenancy.header]: tenant } : {}), ...(after ? { 'last-event-id': after } : {}) };
    const stream = await Stream.open(headers);
    open.push(stream);
    return stream;
  };
  const ticketFor = async token => (await api.request('POST', '/api/events/tickets', { token })).body.ticket;

  it('tell which record changed and how, in order, and none of its fields', async () => {
    const stream = await listen();
    assert.equal(stream.answer.status, 200);
    assert.match(stream.answer.headers.get('content-type'), /^text\/event-stream/);
    const record = await records.create();
    await records.expect(204, 'DELETE', `/${record.id}`);
    await stream.hears(record.id, 'deleted');
    const [created, ...later] = stream.events.filter(e => e.data?.data.id === record.id);
    assert.deepEqual([created.data.data.action, later.at(-1).data.data.action], ['created', 'deleted']);
    const { id, type, time, data, ...rest } = created.data;
    assert.deepEqual(rest, { specversion: '1.0', source: `/${model.name}`, subject: record.id, datacontenttype: 'application/json', ...(rest.traceparent ? { traceparent: rest.traceparent } : {}) });
    assert.deepEqual(data, { resource: entity.kebab, action: 'created', id: record.id, ...(multiTenant ? { tenantId: api.tenant } : {}) });
    assert.deepEqual([created.id, created.event], [id, type]);
    assert.ok(type.endsWith(`.${entity.kebab}.created`), type);
    assert.ok(Math.abs(Date.parse(time) - Date.now()) < 60_000, time);
  });

  if (model.features.tracing) it('carry the trace of the request that made the change', async () => {
    const stream = await listen();
    const trace = randomUUID().replaceAll('-', '');
    const record = await records.expect(201, 'POST', '', await records.body(), { headers: { traceparent: `00-${trace}-b7ad6b7169203331-01` } });
    api.made.push([records, record.id]);
    const { data: event } = await stream.hears(record.id);
    assert.match(event.traceparent, new RegExp(`^00-${trace}-[0-9a-f]{16}-01$`));
    const other = await stream.hears((await records.create()).id);
    assert.ok(!other.data.traceparent?.includes(trace), 'each change has its own');
  });

  it('come again from the last one that the caller has seen', async () => {
    const stream = await listen();
    const first = await records.create();
    const seen = await stream.hears(first.id);
    stream.close();
    const missed = await records.create();
    const resumed = await listen({ after: seen.id });
    await resumed.hears(missed.id);
    const next = await records.create();
    await resumed.hears(next.id);
    assert.deepEqual([first, missed, next].map(r => resumed.actions(r.id).filter(a => a === 'created').length), [0, 1, 1]);
  });

  it('ask the caller to read anew when some cannot be told', async () => {
    for (const after of [randomUUID(), 'nonsense']) {
      const stream = await listen({ after });
      await until('the resync', () => stream.events.some(e => e.event === 'resync'));
    }
  });

  it('need a role that reads something', async () => {
    const token = await api.token(['ROLE_NOT_GRANTED']);
    assert.equal((await api.request('POST', '/api/events/tickets', { token })).status, 403);
    assert.equal((await api.request('GET', '/api/events', { token })).status, 403);
  });

  const everyone = [...new Set(model.entities.flatMap(e => e.roles.read ?? []))].filter(role => role !== model.tenancy.platformRole);
  for (const other of usable(e => !e.global && deletable(e) && !e.operations.some(o => o.action === 'read' && o.open))) {
    const may = role => other.roles.read.includes(role) && (!other.owner || other.owner.bypass.includes(role));
    const [readers, strangers] = [everyone.filter(may), everyone.filter(role => !may(role))];
    if (readers.length && strangers.length) it(`tell of a ${other.name} only those who may read all of them`, async () => {
      const [reader, stranger] = [await listen({ token: await api.token(readers) }), await listen({ token: await api.token(strangers) })];
      const { id } = await api.records(other.name).create();
      await reader.hears(id);
      // Both get events in the same order, so the stranger would have got this one before the next.
      const visible = usable(e => !e.global && !e.owner && deletable(e) && e.roles.read.some(role => strangers.includes(role)))[0];
      if (visible) await stranger.hears((await api.records(visible.name).create()).id);
      assert.deepEqual(stranger.actions(id), []);
    });
  }

  if (multiTenant) it('stay within the tenant; those of shared records reach all of them', async () => {
    const other = await api.createTenant();
    const [here, there] = [await listen(), await listen({ token: api.records(entity.name, other).caller.token, tenant: other })];
    const [mine, theirs] = [await records.create(), await api.records(entity.name, other).create()];
    await Promise.all([here.hears(mine.id), there.hears(theirs.id)]);
    const [shared] = usable(e => e.global);
    if (shared) {
      const { id } = await api.records(shared.name).create();
      const [told] = await Promise.all([here.hears(id), there.hears(id)]);
      assert.equal(told.data.data.tenantId, null);
    }
    assert.deepEqual([here.actions(theirs.id), there.actions(mine.id)], [[], []]);
    const seen = await there.hears(theirs.id);
    const spy = await listen({ after: seen.id });
    await until('the resync', () => spy.events.some(e => e.event === 'resync'));
  });

  it('are limited to a few streams for each caller', async () => {
    const token = await api.admin();
    const statuses = [];
    while (statuses.length < 101 && statuses.at(-1) !== 429) statuses.push((await listen({ token })).answer.status);
    assert.ok(statuses.length > 1 && statuses.at(-1) === 429, statuses.join(' '));
    assert.equal((await listen()).answer.status, 200, 'others are not affected');
  });

  it('come over a WebSocket too, with a ticket that works once', async () => {
    const token = await api.admin();
    const ticket = await ticketFor(token);
    const socket = await connect({ ticket });
    await until('the greeting', () => socket.messages[0]?.type === 'ready');
    const first = await records.create();
    const { type, event } = await socket.hears(first.id);
    assert.deepEqual([type, event.data.action], ['event', 'created']);
    assert.equal(await (await connect({ ticket })).closed, 4401, 'the ticket again');
    socket.socket.send('{}');
    assert.equal(await socket.closed, 4400, 'the socket only sends');
    const missed = await records.create();
    const resumed = await connect({ ticket: await ticketFor(token), lastEventId: event.id });
    await resumed.hears(missed.id);
    assert.ok(!resumed.messages.some(m => m.event?.id === event.id));
    resumed.socket.close();
  });

  it('are not given to a WebSocket without a ticket, or from another website', async () => {
    for (const [hello, code] of [['no json', 4400], [{}, 4400], [{ ticket: 'x'.repeat(43) }, 4401]]) assert.equal(await (await connect(hello)).closed, code, JSON.stringify(hello));
    const upgrade = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': randomUUID().replaceAll('-', '').slice(0, 22) + '==', origin: 'https://evil.example' };
    const status = await new Promise((resolve, reject) => {
      const call = request(`${BASE_URL}/api/events/ws`, { headers: upgrade }, answer => { answer.resume(); resolve(answer.statusCode); });
      call.on('upgrade', (answer, connection) => { connection.destroy(); resolve(answer.statusCode); }).on('error', reject).end();
    });
    assert.equal(status, 403);
  });
});
