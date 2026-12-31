import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

/** tests/generated/contract/messagepack.test.ts */
export function messagePackTest(m: ProjectModel): string {
  const usable = m.entities.filter(e => e.exampleBlocker === undefined && e.actions.includes('read') && (m.tenancy.mode === 'single' || e.scope !== 'global'));
  const e = usable.find(x => x.actions.includes('create')) ?? usable[0];
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('MessagePack', () => {", "  it.skip('needs a readable entity with fixtures', () => {});", '});'));
  const creates = e.actions.includes('create');
  const tenant = m.tenancy.mode === 'single' ? '' : `${q(m.tenancy.header.toLowerCase())}: t.tenantId, `;
  return file(`${GENERATED_TS}
// MessagePack next to JSON (ADR 0075), on ${e.name}: the same data and the same rules in another format.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { decodeMessagePack, encodeMessagePack } from '../../../apps/api/src/common/messagepack/codec.generated.js';
import { messagePackFor } from '../../../apps/api/src/common/messagepack/negotiation.generated.js';
import { startTestApp, type TestApp } from '../support/test-app.js';
import { ${[`insert${e.name}`, ...(creates ? [`${e.camel}Body`] : [])].join(', ')} } from '../support/fixtures.generated.js';

const BASE = ${q(`/api/${e.resource}`)};
const TYPE = 'application/msgpack';

describe('MessagePack', () => {
  let t: TestApp;
  let admin: string;
  const send = async (method: 'GET' | 'POST', url: string, options: { accept?: string; payload?: Uint8Array } = {}) => {
    const { accept = TYPE, payload } = options;
    const res = await t.app.inject({
      method, url, headers: { authorization: \`Bearer \${admin}\`, ${tenant}accept, ...(payload ? { 'content-type': TYPE } : {}) },
      ...(payload ? { payload: Buffer.from(payload) } : {}),
    });
    const type = String(res.headers['content-type']);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = type === TYPE ? decodeMessagePack(res.rawPayload) : JSON.parse(res.body);
    return { status: res.statusCode, type, vary: String(res.headers['vary']), size: res.rawPayload.length, body };
  };

  before(async () => {
    t = await startTestApp();
    await t.reset();
    admin = await t.admin();
    for (let i = 0; i < 3; i++) await insert${e.name}(t.dataSource);
  });
  after(async () => t?.close());

  it('answers with exactly the data of the JSON answer, in fewer bytes', async () => {
    const url = BASE + '?sort=id,asc';
    const json = await send('GET', url, { accept: 'application/json' });
    const packed = await send('GET', url);
    assert.deepEqual([json.status, packed.status, packed.type], [200, 200, TYPE]);
    assert.equal(json.body.items.length, 3);
    assert.deepEqual(packed.body, json.body);
    assert.ok(packed.size < json.size);
    // A cache in between must keep the two apart.
    assert.match(packed.vary, /\\bAccept\\b/);
    assert.match(json.vary, /\\bAccept\\b/);
  });

  it('answers in JSON unless MessagePack is preferred', () => {
    const cases: [string | undefined, string | undefined][] = [
      [undefined, undefined], ['*/*', undefined], ['application/json', undefined], ['application/msgpackish', undefined],
      [TYPE, TYPE], ['application/vnd.msgpack', 'application/vnd.msgpack'], [TYPE + ', */*', TYPE],
      [TYPE + ';q=0.5, application/json', undefined], [TYPE + ', application/json;q=0.5', TYPE], ['application/json, ' + TYPE, undefined],
      [TYPE + ';q=0', undefined], [TYPE + ';q=x', undefined], ['*/*, ' + TYPE + ';q=0.1', undefined],
    ];
    for (const [accept, type] of cases) assert.equal(messagePackFor(accept), type, String(accept));
  });
${creates ? `
  it('reads a request body, with the validation of JSON', async () => {
    const body = await ${e.camel}Body(t.dataSource);
    const created = await send('POST', BASE, { payload: encodeMessagePack(body) });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual((await send('GET', \`\${BASE}/\${created.body.id}\`, { accept: 'application/json' })).body, created.body);
    const refused = await send('POST', BASE, { payload: encodeMessagePack({ ...body, notAField: 1 }) });
    assert.deepEqual([refused.status, refused.type.split(';')[0]], [400, 'application/problem+json'], 'errors stay problem+json');
    assert.match(JSON.stringify(refused.body.errors), /notAField/);
  });
` : ''}
  it('refuses what is not one plain value, before any handler sees it', async () => {
    const nested = new Uint8Array(5000).fill(0x91);
    const key = (name: string, ...value: number[]) => [0x81, 0xa0 | name.length, ...new TextEncoder().encode(name), ...value];
    const bad: [string, Uint8Array][] = [
      ['nothing', new Uint8Array()],
      ['cut off', Uint8Array.of(0x82, 0xa1, 0x61)],
      ['a list that claims 4 billion items', Uint8Array.of(0xdd, 0xff, 0xff, 0xff, 0xff, 0xc0)],
      ['text that claims 4 GB', Uint8Array.of(0xdb, 0xff, 0xff, 0xff, 0xff, 0x61)],
      ['two values', Uint8Array.of(0x80, 0x80)],
      ['nested without end', nested],
      ['binary data', Uint8Array.of(0xc4, 0x01, 0x00)],
      ['an extension type', Uint8Array.of(0xd6, 0xff, 0, 0, 0, 0)],
      ['a number as a key', Uint8Array.of(0x81, 0x01, 0x01)],
      ['not a number', Uint8Array.of(0xca, 0x7f, 0xc0, 0, 0)],
      ['a number that would be rounded', Uint8Array.of(0xcf, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)],
      ['text that is not UTF-8', Uint8Array.of(0xa1, 0xff)],
      ['a key that changes objects', Uint8Array.from(key('__proto__', 0x80))],
      ['another one', Uint8Array.from(key('constructor', ...key('prototype', 0x80)))],
    ];
    for (const [name, payload] of bad) {
      assert.throws(() => decodeMessagePack(payload), { name: 'MessagePackError' }, name);
      const res = await send('POST', ${creates ? 'BASE' : "'/api/admin/policies/simulate'"}, { payload });
      assert.equal(res.status, 400, \`\${name}: \${JSON.stringify(res.body)}\`);
    }
    const big = await send('POST', ${creates ? 'BASE' : "'/api/admin/policies/simulate'"}, { payload: encodeMessagePack('x'.repeat(${m.bodyLimitBytes})) });
    assert.equal(big.status, 413);
  });

  it('means the same as JSON for every value', () => {
    const values: unknown[] = [
      null, true, false, 0, -0, 1, 127, 128, 255, 256, 65_535, 65_536, 4_294_967_295, 4_294_967_296, Number.MAX_SAFE_INTEGER,
      -1, -32, -33, -128, -129, -32_768, -32_769, -2_147_483_648, -2_147_483_649, Number.MIN_SAFE_INTEGER, 1.5, 1e300, NaN, Infinity,
      '', 'é漢😀', 'x'.repeat(31), 'x'.repeat(32), 'x'.repeat(255), 'x'.repeat(256), 'x'.repeat(65_536),
      [], Array.from({ length: 16 }, (_, i) => i), Array.from({ length: 65_536 }, () => 0),
      Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['k' + i, i])),
      { date: new Date(0), missing: undefined, none: null, call: () => 1, list: [undefined, () => 1, new Date(1)], deep: { bytes: Buffer.from('hi') } },
    ];
    for (const value of values) {
      assert.deepEqual(decodeMessagePack(encodeMessagePack(value)), JSON.parse(JSON.stringify(value)));
    }
    // The buffer of the writer grows at any byte.
    for (let n = 990; n < 1030; n++) {
      const value = ['x'.repeat(n), true, 'ab', 300, -5, [70_000]];
      assert.deepEqual(decodeMessagePack(encodeMessagePack(value)), value);
    }
    assert.throws(() => encodeMessagePack(1n), TypeError);
  });
});
`);
}
