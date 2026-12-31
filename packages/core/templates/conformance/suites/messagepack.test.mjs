// MessagePack next to JSON (ADR 0075): the same data and the same rules in another format.
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import { Api, model, usable } from '../lib/api.mjs';
import { TYPE, encode } from '../lib/messagepack.mjs';

if (model.features.messagePack) describe('MessagePack', () => {
  let api;
  let records;
  before(async () => { api = await Api.connect(); records = api.records(usable()[0].name); });
  afterEach(() => api.clear());
  const get = (accept, path = '?sort=id,asc') => records.call('GET', path, undefined, { headers: accept ? { accept } : {} });
  const post = bytes => records.call('POST', '', undefined, { raw: bytes, headers: { accept: TYPE, 'content-type': TYPE } });

  it('answers with the data of the JSON answer, in fewer bytes', async () => {
    for (let i = 0; i < 3; i += 1) await records.create();
    const [json, packed] = [await get('application/json'), await get(TYPE)];
    assert.deepEqual([json.status, packed.status, packed.headers['content-type']], [200, 200, TYPE]);
    assert.deepEqual(packed.body, json.body);
    assert.ok(packed.bytes.length < json.bytes.length);
    for (const { headers } of [json, packed]) assert.match(headers.vary, /\bAccept\b/i, 'a cache in between keeps the two apart');
  });

  it('comes only when it is preferred', async () => {
    const cases = {
      '*/*': false, 'application/json': false, [`${TYPE}, */*`]: true, [`${TYPE};q=0.5, application/json`]: false,
      [`${TYPE}, application/json;q=0.5`]: true, [`application/json, ${TYPE}`]: false, [`${TYPE};q=0`]: false, [`*/*, ${TYPE};q=0.1`]: false,
    };
    for (const [accept, packed] of Object.entries(cases)) assert.equal((await get(accept)).headers['content-type'] === TYPE, packed, accept);
  });

  it('is read with the checks of JSON, and errors stay problem+json', async () => {
    const body = await records.body();
    const created = await post(encode(body));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    api.made.push([records, created.body.id]);
    assert.deepEqual(await records.read(created.body.id), created.body);
    const refused = await post(encode({ ...body, notAField: 1 }));
    assert.deepEqual([refused.status, refused.headers['content-type'].split(';')[0]], [400, 'application/problem+json']);
  });

  it('is refused when it is not one plain value', async () => {
    const field = (name, ...value) => [0x81, 0xa0 | name.length, ...Buffer.from(name), ...value];
    const bad = {
      nothing: [], 'cut off': [0x82, 0xa1, 0x61], 'a list that claims 4 billion items': [0xdd, 0xff, 0xff, 0xff, 0xff, 0xc0],
      'text that claims 4 GB': [0xdb, 0xff, 0xff, 0xff, 0xff, 0x61], 'two values': [0x80, 0x80], 'nested without end': Array(5000).fill(0x91),
      'binary data': [0xc4, 0x01, 0x00], 'an extension type': [0xd6, 0xff, 0, 0, 0, 0], 'a number as a key': [0x81, 0x01, 0x01],
      'not a number': [0xca, 0x7f, 0xc0, 0, 0], 'a number that would be rounded': [0xcf, ...Array(8).fill(0xff)], 'text that is not UTF-8': [0xa1, 0xff],
      'a key that changes objects': field('__proto__', 0x80),
    };
    for (const [what, bytes] of Object.entries(bad)) assert.equal((await post(Buffer.from(bytes))).status, 400, what);
  });
});
