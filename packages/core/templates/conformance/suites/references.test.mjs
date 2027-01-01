// References to records of other services (ADR 0035): the owner is asked on behalf of the caller before anything is stored.
// A stand-in answers for the owner.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Api, model, until, usable } from '../lib/api.mjs';
import { answering } from '../lib/owner.mjs';

const pointing = usable(e => e.references.some(r => r.owner));

if (model.remote && pointing.length) describe('references to records of other services', () => {
  let api;
  /** What the owner was asked since the last time. */
  const asked = async () => (await fetch(process.env.CONFORMANCE_OWNER_LOG_URL)).json();
  before(async () => { api = await Api.connect(); });
  beforeEach(asked);
  after(() => api.clear());

  for (const entity of pointing) {
    const reference = entity.references.find(r => r.owner);
    const { property, owner: { service, path } } = reference;
    const records = () => api.records(entity.name);
    const total = async () => (await records().expect(200, 'GET', '?size=1')).total;
    const create = async (id, options) => records().call('POST', '', await records().body({ [property]: id }), options);

    it(`asks ${service} for the ${property} of a new ${entity.name} with the token of the caller`, async () => {
      const id = randomUUID();
      const mine = records();
      const trace = randomUUID().replaceAll('-', '');
      const record = await mine.expect(201, 'POST', '', await mine.body({ [property]: id }), { headers: { traceparent: `00-${trace}-b7ad6b7169203331-01` } });
      api.made.push([mine, record.id]);
      assert.equal(record[property], id);
      const questions = (await asked()).filter(q => q.id === id);
      assert.equal(questions.length, 1);
      const [{ headers, ...question }] = questions;
      assert.deepEqual(question, { path, id });
      assert.equal(headers.authorization, `Bearer ${mine.caller.token}`);
      assert.match(headers.requestId, /^[\w.-]{8,128}$/);
      if (model.features.tracing) assert.match(headers.traceparent ?? '', new RegExp(`^00-${trace}-[0-9a-f]{16}-01$`));
    });

    it(`stores no ${entity.name} without a yes of ${service}`, async () => {
      const before = await total();
      for (const [status, expected, detail] of [
        [404, 400, `${property} references an unknown record.`],
        [400, 400, `${property} references an unknown record.`],
        [403, 400, `${property} references a record you may not read.`],
        [401, 400, `${property} cannot be checked: the ${service} service does not accept the caller's token (it needs the ${service}-api audience).`],
      ]) {
        const answer = await create(answering(status));
        assert.deepEqual([answer.status, answer.body.detail], [expected, detail]);
      }
      const { status, body } = await create(answering(500));
      assert.equal(status, 503);
      assert.doesNotMatch(JSON.stringify(body), /127\.0\.0\.1|ECONN|Error/);
      assert.equal(await total(), before);
    });

    it(`asks nobody about a ${entity.name} that is refused anyway`, async () => {
      const id = answering(404);
      assert.equal((await create(id, { token: '' })).status, 401);
      assert.equal((await create('not-an-id')).status, 400);
      assert.equal((await asked()).some(q => q.id === id || q.id === 'not-an-id'), false);
    });

    if (entity.actions.includes('update')) it(`checks a ${property} that changes, and only that`, async () => {
      const record = await records().create();
      const unknown = answering(404);
      const version = records().version(record);
      assert.equal((await records().call('PATCH', `/${record.id}`, { [property]: unknown, ...version })).status, 400);
      assert.equal((await records().call('PUT', `/${record.id}`, { ...await records().body({ [property]: unknown }), ...version })).status, 400);
      assert.equal((await records().read(record.id))[property], record[property]);
      const id = randomUUID();
      const changed = await records().edit(record, { [property]: id });
      assert.equal(changed[property], id);
      await asked();
      await records().edit(changed);
      assert.deepEqual(await asked(), [], 'a change of another field needs no answer');
    });

    if (entity.operations.some(o => o.method === 'POST' && o.path.endsWith('/bulk'))) it(`stores none of many ${entity.resource} when one points at nothing`, async () => {
      const before = await total();
      const items = [await records().body(), await records().body({ [property]: answering(404) })];
      assert.equal((await records().call('POST', '/bulk', { items })).status, 400);
      assert.equal(await total(), before);
    });
  }

  if (model.remote.grpc) it('asks an owner that is away twice more, and leaves it alone while it stays away', async () => {
    const [entity] = pointing;
    const { property } = entity.references.find(r => r.owner);
    const records = api.records(entity.name);
    const create = async id => records.call('POST', '', await records.body({ [property]: id }));
    const away = answering(503);
    assert.equal((await create(away)).status, 503);
    assert.equal((await asked()).filter(q => q.id === away).length, 3);
    for (let i = 0; i < 4; i++) assert.equal((await create(answering(503))).status, 503);
    const id = randomUUID();
    assert.equal((await create(id)).status, 503);
    assert.equal((await asked()).some(q => q.id === id), false, 'no call while the owner is left alone');
    // After a while one call finds out that the owner is back. The suites after this one need it.
    await until('a check after the pause', async () => (await create(randomUUID())).status === 201, 20_000);
  });
});
