/** Generated tests of the record tools (ADR 0069): one suite per entity against the real database, and the file formats. */
import type { EntityModel, FieldModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { recordToolsOf } from './model.js';

const PATCHABLE = ['string', 'text', 'integer', 'long', 'boolean', 'enum', 'date'];

/** tests/generated/contract/<entity>.records.test.ts */
export function recordToolsTest(e: EntityModel, m: ProjectModel): string {
  const title = q(`${e.name} record tools`);
  if (e.exampleBlocker) {
    return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', `describe(${title}, () => {`, `  it.skip(${q(`record tools (skipped: ${e.exampleBlocker})`)}, () => {});`, '});'));
  }
  const t = recordToolsOf(e, m);
  const blocks = [exportTest(e, t.columns.some(c => c.property === 'isDraft')), t.clone ? cloneTest(e, t.mustChange) : undefined, uniqueTest(e, t.unique), suggestTest(e, t.suggest), impactTest(e, m), t.timeline ? timelineTest(e) : undefined, anonymizeTest(e, m)].filter(b => b !== undefined);
  const other = blockingDependent(e, m);
  return entitySuite(e, m, {
    about: `// Record tools of ${e.name} (ADR 0069): export, clone, uniqueness check, suggestions, impact, timeline and anonymize.`,
    title, text: blocks.join('\n'), imports: other ? [`${other.entity.camel}Body`] : [],
  });
}

/** A suite against the running app, with `call` (as an administrator) and `create` (a new record) for its tests. */
export function entitySuite(e: EntityModel, m: ProjectModel, suite: { readonly about: string; readonly title: string; readonly text: string; readonly imports: readonly string[] }): string {
  const { text } = suite;
  const creates = e.actions.includes('create');
  // Shared reference data (global entities) is written with the platform role and no tenant header.
  const platform = m.tenancy.mode !== 'single' && e.scope === 'global';
  const imports = [text.includes(`${e.camel}Body(`) || creates ? `${e.camel}Body` : '', creates ? '' : `insert${e.name}`, ...suite.imports].filter(Boolean);
  return file(lines(
    GENERATED_TS,
    suite.about,
    "import assert from 'node:assert/strict';",
    text.includes('randomUUID(') ? "import { randomUUID } from 'node:crypto';" : undefined,
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { ${[...new Set(imports)].join(', ')} } from '../support/fixtures.generated.js';`,
    '',
    `const BASE = ${q(`/api/${e.resource}`)};`,
    '',
    `describe(${suite.title}, () => {`,
    '  let t: TestApp;',
    '  let admin: string;',
    '  // eslint-disable-next-line @typescript-eslint/no-explicit-any',
    `  const call = (method: string, url: string, body?: unknown): Promise<{ status: number; headers: any; body: any }> => t.request(method, url, { token: admin, body${platform ? ', tenant: null' : ''} });`,
    '  // eslint-disable-next-line @typescript-eslint/no-explicit-any',
    '  const create = async (): Promise<any> => {',
    ...(creates ? [
      `    const res = await call('POST', BASE, await ${e.camel}Body(t.dataSource));`,
      '    assert.equal(res.status, 201, JSON.stringify(res.body));',
      '    return res.body;',
    ] : [
      `    const row = await insert${e.name}(t.dataSource);`,
      '    return (await call(\'GET\', `${BASE}/${row.id}`)).body;',
    ]),
    '  };',
    '  before(async () => {',
    '    t = await startTestApp();',
    '    await t.reset();',
    `    admin = await t.${platform ? 'platformAdmin' : 'admin'}();`,
    '  });',
    '  after(async () => t.close());',
    text,
    '});',
  ));
}

function exportTest(e: EntityModel, drafts: boolean): string {
  return lines(
    '',
    "  it('exports what the list returns, in its order, as CSV, NDJSON or XLSX', async () => {",
    '    const ids = [(await create()).id, (await create()).id, (await create()).id].sort().reverse();',
    "    const filter = `id.in=${ids.join(',')}&sort=id,desc`;",
    "    const lines = await call('GET', `${BASE}/export?format=ndjson&fields=id&${filter}`);",
    '    assert.equal(lines.status, 200, JSON.stringify(lines.body));',
    "    assert.equal(lines.body, ids.map(id => JSON.stringify({ id }) + '\\n').join(''));",
    "    const csv = await call('GET', `${BASE}/export?${filter}`);",
    '    assert.equal(csv.status, 200, JSON.stringify(csv.body));',
    "    assert.match(csv.headers['content-type'], /^text\\/csv/);",
    `    assert.equal(csv.headers['content-disposition'], 'attachment; filename="${e.resource}.csv"');`,
    "    assert.ok(csv.body.replace('\\uFEFF', '').startsWith('id,'), csv.body.slice(0, 80));",
    '    assert.deepEqual(ids.map(id => csv.body.indexOf(id) > 0), [true, true, true]);',
    "    const xlsx = await call('GET', `${BASE}/export?format=xlsx&${filter}`);",
    '    assert.equal(xlsx.status, 200);',
    "    assert.ok(xlsx.body.startsWith('PK'), 'an XLSX file is a ZIP archive');",
    `    for (const bad of ['format=pdf', 'fields=notAField', 'fields=id,id', 'page=1', 'notAField.equals=1', 'fields=constructor']) {`,
    "      assert.equal((await call('GET', `${BASE}/export?${bad}`)).status, 400, bad);",
    '    }',
    '  });',
    drafts ? lines(
      '',
      "  it('leaves drafts out of an export unless it asks for them', async () => {",
      '    const { id } = await create();',
      '    const draft = await call(\'POST\', `${BASE}/${id}/draft`);',
      '    assert.equal(draft.status, 201, JSON.stringify(draft.body));',
      '    assert.equal((await call(\'GET\', `${BASE}/export?fields=id&id.equals=${draft.body.id}`)).body, \'\\uFEFFid\\r\\n\');',
      "    assert.equal((await call('GET', `${BASE}/export?fields=id&draftOfId.equals=${id}`)).body, `\\uFEFFid\\r\\n${draft.body.id}\\r\\n`);",
      '  });',
    ) : undefined,
  );
}

function cloneTest(e: EntityModel, mustChange: readonly string[]): string {
  const kept = e.fields.find(f => f.required && !f.unique && !f.version && !f.access && PATCHABLE.includes(f.kind));
  return lines(
    '',
    "  it('clones a record, checked like a create', async () => {",
    '    const source = await create();',
    mustChange.length ? lines(
      "    const refused = await call('POST', `${BASE}/${source.id}/clone`, {});",
      '    assert.equal(refused.status, 400);',
      `    assert.match(JSON.stringify(refused.body), /${mustChange[0]}/);`,
      `    const fresh = await ${e.camel}Body(t.dataSource);`,
      `    const changes = { ${mustChange.map(name => `${name}: fresh[${q(name)}]`).join(', ')} };`,
    ) : '    const changes = {};',
    "    const clone = await call('POST', `${BASE}/${source.id}/clone`, changes);",
    '    assert.equal(clone.status, 201, JSON.stringify(clone.body));',
    '    assert.notEqual(clone.body.id, source.id);',
    kept ? `    assert.deepEqual(clone.body.${kept.name}, source.${kept.name});` : undefined,
    "    assert.equal((await call('POST', `${BASE}/${source.id}/clone`, { ...changes, notAField: 1 })).status, 400);",
    "    assert.equal((await call('POST', `${BASE}/${randomUUID()}/clone`, changes)).status, 404);",
    '  });',
  );
}

function uniqueTest(e: EntityModel, unique: readonly string[]): string | undefined {
  const f = e.fields.find(x => unique.includes(x.name) && x.kind === 'string' && x.example !== undefined);
  if (!f) return undefined;
  return lines(
    '',
    "  it('says whether a unique value is free', async () => {",
    '    const record = await create();',
    `    const ask = (value: string, except = '') => call('GET', \`\${BASE}/check-unique?field=${f.name}&value=\${encodeURIComponent(value)}\${except && \`&except=\${except}\`}\`);`,
    `    assert.deepEqual((await ask(record.${f.name})).body, { field: ${q(f.name)}, available: false });`,
    `    assert.equal((await ask(record.${f.name}, record.id)).body.available, true, 'its own value is no conflict');`,
    '    assert.equal((await ask(\'free-\' + randomUUID())).body.available, true);',
    "    for (const bad of ['field=notAField&value=1', 'field=id&value=1', 'field=constructor&value=1', '" + `field=${f.name}` + "', '" + `field=${f.name}&value=1&except=x` + "']) {",
    "      assert.equal((await call('GET', `${BASE}/check-unique?${bad}`)).status, 400, bad);",
    '    }',
    '  });',
  );
}

function suggestTest(e: EntityModel, suggest: readonly string[]): string | undefined {
  const f = e.fields.find(x => suggest.includes(x.name) && x.example !== undefined);
  if (!f) return undefined;
  return lines(
    '',
    "  it('suggests values that contain a text, within the list filters', async () => {",
    '    const record = await create();',
    `    const value: string = record.${f.name};`,
    `    const ask = (text: string, filters: string) => call('GET', \`\${BASE}/autocomplete?field=${f.name}&q=\${encodeURIComponent(text)}&\${filters}\`);`,
    `    assert.deepEqual((await ask(value.slice(0, 3).toLowerCase(), 'id.equals=' + record.id)).body, { field: ${q(f.name)}, values: [value] });`,
    "    assert.deepEqual((await ask('', 'id.equals=' + record.id)).body.values, [value]);",
    "    assert.deepEqual((await ask(value, 'id.equals=' + randomUUID())).body.values, []);",
    "    assert.deepEqual((await ask('%', 'id.equals=' + record.id)).body.values, value.includes('%') ? [value] : [], 'wildcards are plain characters');",
    `    for (const bad of ['field=notAField', 'field=${f.name}&limit=0', 'field=${f.name}&limit=51', 'field=${f.name}&page=0', 'field=${f.name}&notAField.equals=1']) {`,
    "      assert.equal((await call('GET', `${BASE}/autocomplete?${bad}`)).status, 400, bad);",
    '    }',
    '  });',
  );
}

/** An entity whose records block the delete of an `e`, and that a test can create through the API. */
function blockingDependent(e: EntityModel, m: ProjectModel): { readonly entity: EntityModel; readonly relation: string; readonly property: string } | undefined {
  if (!e.actions.includes('create') || e.features.softDelete) return undefined;
  for (const x of m.entities) {
    if (x.name === e.name || x.scope !== e.scope || x.exampleBlocker || !x.actions.includes('create')) continue;
    const r = x.relations.find(y => y.target === e.name && y.joinColumn && y.required && y.dtoProperty);
    if (r) return { entity: x, relation: r.name, property: r.dtoProperty! };
  }
  return undefined;
}

function impactTest(e: EntityModel, m: ProjectModel): string | undefined {
  const t = recordToolsOf(e, m);
  if (!t.impact) return undefined;
  const other = blockingDependent(e, m);
  // Tenants may hold references to a global record; they cannot be counted from outside.
  const unknown = !e.features.softDelete && t.dependents.some(d => d.elsewhere && d.effect === 'blocks');
  return lines(
    '',
    "  it('shows what a delete would do to the records that point at one', async () => {",
    '    const record = await create();',
    "    const impact = await call('GET', `${BASE}/${record.id}/impact`);",
    '    assert.equal(impact.status, 200, JSON.stringify(impact.body));',
    `    assert.equal(impact.body.deletable, ${unknown ? 'null' : 'true'});`,
    `    assert.deepEqual(impact.body.dependents.map((d: { resource: string; relation: string; effect: string }) => [d.resource, d.relation, d.effect]), [${t.dependents.map(d => `[${q(d.resource)}, ${q(d.relation)}, ${q(d.effect)}]`).join(', ')}]);`,
    other ? lines(
      `    const holder = await call('POST', '/api/${other.entity.resource}', { ...(await ${other.entity.camel}Body(t.dataSource)), ${other.property}: record.id });`,
      '    assert.equal(holder.status, 201, JSON.stringify(holder.body));',
      "    const blocked = (await call('GET', `${BASE}/${record.id}/impact`)).body;",
      '    assert.equal(blocked.deletable, false);',
      `    assert.equal(blocked.dependents.find((d: { resource: string; relation: string }) => d.resource === ${q(other.entity.resource)} && d.relation === ${q(other.relation)}).count, 1);`,
      "    assert.equal((await call('DELETE', `${BASE}/${record.id}`)).status, 409, 'the delete is refused, as announced');",
    ) : unknown ? undefined : "    assert.equal((await call('DELETE', `${BASE}/${record.id}`)).status, 204, 'the delete succeeds, as announced');",
    "    assert.equal((await call('GET', `${BASE}/${randomUUID()}/impact`)).status, 404);",
    '  });',
  );
}

function timelineTest(e: EntityModel): string {
  const ver = e.versionField;
  return lines(
    '',
    "  it('tells what happened to a record, newest first, page by page', async () => {",
    '    const record = await create();',
    `    const changed = await call('PATCH', \`\${BASE}/\${record.id}\`, { ${ver ? `${ver}: record.${ver}` : ''} });`,
    '    assert.equal(changed.status, 200, JSON.stringify(changed.body));',
    "    const all = await call('GET', `${BASE}/${record.id}/timeline`);",
    '    assert.equal(all.status, 200, JSON.stringify(all.body));',
    '    assert.deepEqual(all.body.items.map((i: { action: string; text: string }) => [i.action, i.text]), [[\'data.update\', \'Changed\'], [\'data.create\', \'Created\']]);',
    '    assert.equal(all.body.next, null);',
    "    const first = (await call('GET', `${BASE}/${record.id}/timeline?limit=1`)).body;",
    "    const second = (await call('GET', `${BASE}/${record.id}/timeline?limit=1&before=${encodeURIComponent(first.next)}`)).body;",
    '    assert.deepEqual([...first.items, ...second.items], all.body.items);',
    '    assert.equal(second.next, null);',
    e.features.trackViews ? lines(
      "    const reader = 'reader-' + randomUUID();",
      "    assert.equal((await call('POST', `${BASE}/${record.id}/assign-receivers`, { receivers: [reader] })).status, 200);",
      "    const seen = await t.request('GET', `${BASE}/${record.id}/view`, { token: await t.token([...t.adminRoles], { sub: reader }) });",
      '    assert.equal(seen.status, 200, JSON.stringify(seen.body));',
      "    const latest = (await call('GET', `${BASE}/${record.id}/timeline`)).body.items[0];",
      "    assert.deepEqual([latest.type, latest.actor, latest.text], ['seen', reader, 'Seen']);",
    ) : undefined,
    "    assert.equal((await call('GET', `${BASE}/${record.id}/timeline?before=yesterday`)).status, 400);",
    "    assert.equal((await call('GET', `${BASE}/${randomUUID()}/timeline`)).status, 404);",
    '  });',
  );
}

function anonymizeTest(e: EntityModel, m: ProjectModel): string | undefined {
  const personal = recordToolsOf(e, m).personal.filter(p => p.rule !== 'file');
  if (!personal.length) return undefined;
  const kept = e.fields.find((f: FieldModel) => f.required && !f.version && !f.personal && PATCHABLE.includes(f.kind));
  return lines(
    '',
    "  it('removes the personal data of one record for good', async () => {",
    '    const record = await create();',
    '    const other = await create();',
    "    const done = await call('POST', `${BASE}/${record.id}/anonymize`);",
    '    assert.equal(done.status, 200, JSON.stringify(done.body));',
    '    assert.equal(done.body.records, 1);',
    "    const after = (await call('GET', `${BASE}/${record.id}`)).body;",
    ...personal.map(p => (p.rule === 'text' ? `    assert.match(after.${p.property}, /^anonymized-[0-9a-f]*${(p.suffix ?? '').replace(/\./g, '\\.')}$/);` : `    assert.equal(after.${p.property}, null);`)),
    kept ? `    assert.deepEqual(after.${kept.name}, record.${kept.name});` : undefined,
    "    assert.deepEqual((await call('GET', `${BASE}/${other.id}`)).body, other, 'no other record changes');",
    "    const [entry] = await t.dataSource.query(\"SELECT resource, details FROM audit_log WHERE action = 'data.anonymize' AND resource_id = $1\", [record.id]);",
    `    assert.deepEqual(entry, { resource: ${q(e.resource)}, details: null }, 'audited, without the values');`,
    "    assert.equal((await call('POST', `${BASE}/${randomUUID()}/anonymize`)).status, 404);",
    '  });',
  );
}

/** apps/api/src/common/records/table-writers.generated.spec.ts: the file formats, read back without the writers' own code. */
export function tableWritersSpec(): string {
  return file(`${GENERATED_TS}
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { csvCell, writeTable, type TableColumn, type TableFormat, type TableRow } from './table-writers.generated.js';

const COLUMNS: TableColumn[] = [{ name: 'name', kind: 'text' }, { name: 'amount', kind: 'number' }, { name: 'open', kind: 'boolean' }];
const ROWS: TableRow[] = [['Ann & <Bob>', 1.5, true], [null, null, false], ['=1+1', -2, true]];

async function* rowsOf(rows: readonly TableRow[]): AsyncIterable<TableRow> { yield* rows; }

async function render(format: TableFormat, rows: readonly TableRow[]): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of writeTable(format, COLUMNS, rowsOf(rows))) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** The files of a ZIP archive, found through its directory at the end as a spreadsheet does. */
function unzip(zip: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const [crc, packed, size, name, start] = [zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
    const data = start + 30 + zip.readUInt16LE(start + 26);
    const content = inflateRawSync(zip.subarray(data, data + packed));
    assert.equal(content.length, size);
    assert.equal(crc32(content), crc);
    files.set(zip.toString('utf8', at + 46, at + 46 + name), content.toString('utf8'));
    at += 46 + name;
  }
  assert.equal(at, end);
  return files;
}

describe('table writers', () => {
  it('writes CSV that a spreadsheet shows as text, never runs as a formula', async () => {
    assert.equal((await render('csv', ROWS)).toString('utf8'), '\\uFEFFname,amount,open\\r\\nAnn & <Bob>,1.5,true\\r\\n,,false\\r\\n\\'=1+1,-2,true\\r\\n');
    assert.equal(csvCell('say "hi", now'), '"say ""hi"", now"');
    assert.equal(csvCell('+94 77 123'), "'+94 77 123");
    assert.equal(csvCell('-12.50'), '-12.50');
    assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(csvCell(['a', 'b']), '"a;b"');
    assert.equal(csvCell({ a: 1 }), '"{""a"":1}"');
  });

  it('writes one JSON object per line', async () => {
    const lines = (await render('ndjson', ROWS)).toString('utf8').trimEnd().split('\\n').map(line => JSON.parse(line) as unknown);
    assert.deepEqual(lines[0], { name: 'Ann & <Bob>', amount: 1.5, open: true });
    assert.deepEqual(lines[1], { name: null, amount: null, open: false });
  });

  it('writes a complete XLSX file with typed cells and escaped text', async () => {
    const files = unzip(await render('xlsx', ROWS));
    assert.deepEqual([...files.keys()], ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml']);
    const sheet = files.get('xl/worksheets/sheet1.xml')!;
    assert.ok(sheet.includes('<t xml:space="preserve">Ann &amp; &lt;Bob&gt;</t>'));
    assert.ok(sheet.includes('<c><v>1.5</v></c><c t="b"><v>1</v></c>'));
    assert.ok(sheet.includes('<t xml:space="preserve">=1+1</t>'), 'text stays text');
    assert.equal(sheet.match(/<row>/g)!.length, 4);
  });

  it('removes what XML cannot hold and cuts what a cell cannot hold', async () => {
    const sheet = unzip(await render('xlsx', [['a\\u0000b\\uD800c', 0, true], ['x'.repeat(40_000), 0, true]])).get('xl/worksheets/sheet1.xml')!;
    assert.ok(sheet.includes('>abc</t>'));
    assert.ok(Math.max(...[...sheet.matchAll(/>([^<]*)<\\/t>/g)].map(match => match[1]!.length)) === 32_767);
  });

  it('streams many rows and gives the same bytes for the same rows', async () => {
    const many = Array.from({ length: 5000 }, (_, i): TableRow => ['row ' + i, i, i % 2 === 0]);
    const [first, second] = [await render('xlsx', many), await render('xlsx', many)];
    assert.ok(first.equals(second));
    assert.equal(unzip(first).get('xl/worksheets/sheet1.xml')!.match(/<row>/g)!.length, 5001);
  });

  it('passes on an error in the rows instead of ending the file early', async () => {
    async function* broken(): AsyncIterable<TableRow> { yield ROWS[0]!; throw new Error('database gone'); }
    for (const format of ['csv', 'ndjson', 'xlsx'] as const) {
      await assert.rejects(async () => { for await (const chunk of writeTable(format, COLUMNS, broken())) assert.ok(chunk); }, /database gone/);
    }
  });
});
`);
}

/** apps/api/src/common/records/record-tools.generated.spec.ts: the limits that need no database. */
export function recordToolsSpec(): string {
  return file(`${GENERATED_TS}
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { describe, it } from 'node:test';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { AuditService } from '../../audit/audit.service.generated.js';
import type { UnitOfWork } from '../../database/unit-of-work.generated.js';
import { MAX_EXPORT_ROWS, RecordTools } from './record-tools.generated.js';

interface Row { id: string }

class FakeTools extends RecordTools<Row, Row> {
  /** Sizes of the batches that were read. */
  readonly batches: number[] = [];

  constructor(count: number) {
    super({
      entity: 'row', name: 'Row', resource: 'rows', policyEntity: 'row', scope: 'tenant', owned: false, drafts: false,
      list: { alias: 'row', filters: {}, sortable: { id: 'id' }, defaultSort: 'id', maxPageSize: 100 },
      columns: [{ name: 'id', kind: 'text', property: 'id' }], suggest: [], unique: [], mustChange: [], dependents: [], personal: [],
    }, { run: async () => Array.from({ length: count }, (_, i) => 'id' + i) } as unknown as UnitOfWork, { security: async () => undefined } as unknown as AuditService);
  }

  protected async find(id: string): Promise<Row> { return { id }; }

  protected async rows(query: { where: readonly { value: unknown }[] }): Promise<Row[]> {
    const ids = query.where[0]!.value as string[];
    this.batches.push(ids.length);
    // The database answers in any order, and one record is gone since the export began.
    return ids.filter(id => id !== 'id1').reverse().map(id => ({ id }));
  }
}

describe('record tools', () => {
  it('reads an export in batches, in the order of the list, without records that are gone', async () => {
    const tools = new FakeTools(1201);
    const { stream } = await tools.export({ format: 'ndjson' });
    const lines = (await stream.toArray() as Buffer[]).join('').trimEnd().split('\\n').map(line => (JSON.parse(line) as Row).id);
    assert.deepEqual(tools.batches, [500, 500, 201]);
    assert.equal(lines.length, 1200);
    assert.deepEqual([lines[0], lines[1], lines.at(-1)], ['id0', 'id2', 'id1200']);
  });

  it('refuses an export that would be cut off', async () => {
    await assert.rejects(new FakeTools(MAX_EXPORT_ROWS + 1).export({}), BadRequestException);
  });

  it('runs a few exports at a time and frees the place of one that was cancelled', async () => {
    const tools = new FakeTools(10);
    const running = await Promise.all(Array.from({ length: 4 }, () => tools.export({})));
    await assert.rejects(tools.export({}), ServiceUnavailableException);
    running[0]!.stream.destroy();
    await once(running[0]!.stream, 'close');
    const next = await tools.export({});
    for (const { stream } of [...running.slice(1), next]) {
      const closed = once(stream, 'close');
      stream.destroy();
      await closed;
    }
  });
});
`);
}
