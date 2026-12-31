/** Generated tests of the reports and the bulk changes (ADR 0070): one suite per entity against the real database. */
import type { EntityModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { recordToolsOf, type RecordToolsModel } from './model.js';
import { entitySuite } from './tests.js';

const PATCHABLE = ['string', 'text', 'integer', 'long', 'boolean', 'enum', 'date'];

/** tests/generated/contract/<entity>.reports.test.ts */
export function reportsTest(e: EntityModel, m: ProjectModel): string {
  const title = q(`${e.name} reports and bulk changes`);
  const t = recordToolsOf(e, m);
  // Fields with a policy have their own tests: here every field is one the caller may see and set.
  const open = (name: string) => !e.fields.find(f => f.name === name)?.access;
  const text = [
    trendsTest(e, t.dates.filter(open)[0]),
    pivotTest(t.groups.filter(open)),
    changeTest(e, t), replaceTest(e, t), transitionTest(e, m, t, open),
  ].filter(b => b !== undefined).join('\n');
  if (e.exampleBlocker || !text) {
    const reason = e.exampleBlocker ? `skipped: ${e.exampleBlocker}` : 'nothing to report on';
    return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', `describe(${title}, () => {`, `  it.skip(${q(`reports and bulk changes (${reason})`)}, () => {});`, '});'));
  }
  return entitySuite(e, m, { about: `// Reports and bulk changes of ${e.name} (ADR 0070): trends, pivot tables, changes to many records, and changes of state.`, title, text, imports: [] });
}

function trendsTest(e: EntityModel, date: string | undefined): string | undefined {
  if (date === undefined) return undefined;
  const plain = e.fields.find(f => f.name === date)?.kind === 'date';
  return lines(
    '',
    "  it('shows a value per period over what the list returns', async () => {",
    '    const records = [await create(), await create()];',
    "    const filter = `id.in=${records.map(r => r.id).join(',')}`;",
    `    const dates: string[] = records.map(r => r.${date}).filter(date => date !== null).sort();`,
    `    const trend = await call('GET', \`\${BASE}/trends?date=${date}&interval=year&\${filter}\`);`,
    '    assert.equal(trend.status, 200, JSON.stringify(trend.body));',
    `    assert.deepEqual([trend.body.date, trend.body.interval, trend.body.timeZone, trend.body.fn, trend.body.field], [${q(date)}, 'year', ${plain ? 'null' : "'UTC'"}, 'count', null]);`,
    '    assert.equal(trend.body.points.reduce((sum: number, p: { value: number }) => sum + p.value, 0), dates.length);',
    "    if (dates.length) assert.equal(trend.body.points[0].start, dates[0]!.slice(0, 4) + '-01-01');",
    plain ? undefined : lines(
      '    // The day depends on the time zone in which it begins.',
      "    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Kiritimati' });",
      `    const local = await call('GET', \`\${BASE}/trends?date=${date}&interval=day&timeZone=Pacific/Kiritimati&\${filter}\`);`,
      '    assert.equal(local.status, 200, JSON.stringify(local.body));',
      '    if (dates.length) assert.equal(local.body.points[0].start, day.format(new Date(dates[0]!)));',
    ),
    `    for (const bad of ['', 'date=id', 'date=constructor', 'date=${date}&interval=decade', 'date=${date}&timeZone=%2B05:30', 'date=${date}&fn=sum', 'date=${date}&page=0', 'date=${date}&notAField.equals=1']) {`,
    "      assert.equal((await call('GET', `${BASE}/trends?${bad}`)).status, 400, bad);",
    '    }',
    '  });',
  );
}

function pivotTest(groups: readonly string[]): string | undefined {
  const [row, column] = groups;
  if (row === undefined || column === undefined) return undefined;
  return lines(
    '',
    "  it('shows a table of two fields with totals that agree with the aggregates', async () => {",
    '    const records = [await create(), await create()];',
    "    const filter = `id.in=${records.map(r => r.id).join(',')}`;",
    `    const pivot = await call('GET', \`\${BASE}/pivot?row=${row}&column=${column}&\${filter}\`);`,
    '    assert.equal(pivot.status, 200, JSON.stringify(pivot.body));',
    '    const table = pivot.body as { columns: { key: unknown; total: number }[]; rows: { key: unknown; values: number[]; total: number }[]; total: number };',
    '    const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);',
    '    assert.equal(table.total, 2);',
    '    assert.equal(sum(table.columns.map(c => c.total)), 2);',
    '    for (const r of table.rows) assert.equal(sum(r.values), r.total);',
    `    const groups = (await call('GET', \`\${BASE}/aggregate?groupBy=${row}&\${filter}\`)).body.groups as { key: unknown; value: number }[];`,
    '    const sorted = (pairs: unknown[][]) => pairs.map(pair => JSON.stringify(pair)).sort();',
    '    assert.deepEqual(sorted(table.rows.map(r => [r.key, r.total])), sorted(groups.map(g => [g.key, g.value])));',
    '    assert.deepEqual((await call(\'GET\', `${BASE}/pivot?row=' + row + '&column=' + column + '&id.equals=${randomUUID()}`)).body.rows, []);',
    `    for (const bad of ['row=${row}', 'row=${row}&column=${row}', 'row=${row}&column=notAField', 'row=${row}&column=__proto__', 'row=${row}&column=${column}&fn=median', 'row=${row}&column=${column}&sort=id,asc']) {`,
    "      assert.equal((await call('GET', `${BASE}/pivot?${bad}`)).status, 400, bad);",
    '    }',
    '  });',
  );
}

const versionOf = (e: EntityModel, record: string) => (e.versionField ? `, ${e.versionField}: ${record}.${e.versionField}` : '');

function changeTest(e: EntityModel, t: RecordToolsModel): string | undefined {
  if (!t.changeMany) return undefined;
  const states = t.transitions.map(x => x.field);
  const f = e.fields.find(x => !x.version && !x.unique && !x.access && x.example2 !== undefined && x.example2 !== x.example && !states.includes(x.name) && PATCHABLE.includes(x.kind));
  const item = (record: string, value = f?.example2) => `{ id: ${record}.id${versionOf(e, record)}${f ? `, ${f.name}: ${value}` : ''} }`;
  const back = f?.example;
  return lines(
    '',
    "  it('changes many records at once, or none', async () => {",
    '    const [a, b] = [await create(), await create()];',
    "    const change = (items: unknown) => call('PATCH', `${BASE}/bulk`, { items });",
    '    const unchanged = async () => {',
    "      for (const record of [a, b]) assert.deepEqual((await call('GET', `${BASE}/${record.id}`)).body, record);",
    '    };',
    `    assert.equal((await change([${item('a')}, { id: randomUUID()${e.versionField ? `, ${e.versionField}: 1` : ''} }])).status, 404);`,
    '    await unchanged();',
    e.versionField ? lines(
      `    assert.equal((await change([${item('a')}, { id: b.id, ${e.versionField}: b.${e.versionField} + 1 }])).status, 409, 'a stale version stops the whole request');`,
      '    await unchanged();',
    ) : undefined,
    `    for (const bad of [[], {}, [${item('a')}, ${item('a')}], [{ ...${item('a')}, notAField: 1 }], [{ ...${item('a')}, id: 'x' }], [null], Array.from({ length: 101 }, () => ({ ...${item('a')}, id: randomUUID() }))]) {`,
    '      assert.equal((await change(bad)).status, 400, JSON.stringify(bad).slice(0, 60));',
    '    }',
    '    await unchanged();',
    `    const done = await change([${item('b')}, ${item('a')}]);`,
    '    assert.equal(done.status, 200, JSON.stringify(done.body));',
    "    assert.deepEqual(done.body.map((r: { id: string }) => r.id), [b.id, a.id], 'in the order of the request');",
    f ? `    assert.deepEqual(done.body.map((r: { ${f.name}: unknown }) => r.${f.name}), [${f.example2}, ${f.example2}]);` : undefined,
    '    // Two requests for the same records in opposite order wait for each other; without the lock they could deadlock.',
    `    const [first, second] = [${item('done.body[0]', back)}, ${item('done.body[1]', back)}];`,
    '    const statuses = (await Promise.all([change([first, second]), change([second, first])])).map(res => res.status);',
    e.versionField && back !== undefined ? "    assert.deepEqual(statuses.sort(), [200, 409], 'the second one sees that the records have changed');" : "    assert.ok(statuses.every(status => status === 200 || status === 409), statuses.join(', '));",
    '  });',
  );
}

function replaceTest(e: EntityModel, t: RecordToolsModel): string | undefined {
  if (!t.replaceMany) return undefined;
  const kept = e.fields.find(f => f.required && !f.version && !f.access && ['string', 'integer', 'boolean', 'enum'].includes(f.kind));
  return lines(
    '',
    "  it('replaces many records at once, or none', async () => {",
    '    const [a, b] = [await create(), await create()];',
    `    const [x, y] = [await ${e.camel}Body(t.dataSource), await ${e.camel}Body(t.dataSource)];`,
    "    const refused = await call('PUT', `${BASE}/bulk`, { items: [{ id: a.id, ...x }, { id: randomUUID(), ...y }] });",
    '    assert.equal(refused.status, 404, JSON.stringify(refused.body));',
    "    assert.deepEqual((await call('GET', `${BASE}/${a.id}`)).body, a);",
    "    const done = await call('PUT', `${BASE}/bulk`, { items: [{ id: a.id, ...x }, { id: b.id, ...y }] });",
    '    assert.equal(done.status, 200, JSON.stringify(done.body));',
    '    assert.deepEqual(done.body.map((r: { id: string }) => r.id), [a.id, b.id]);',
    kept ? `    if (x[${q(kept.name)}] !== undefined) assert.deepEqual(done.body[0].${kept.name}, x[${q(kept.name)}]);` : undefined,
    '  });',
  );
}

function transitionTest(e: EntityModel, m: ProjectModel, t: RecordToolsModel, open: (name: string) => boolean): string | undefined {
  const state = t.transitions.find(x => open(x.field) && x.values.length > 1);
  if (!state) return undefined;
  const { field } = state;
  return lines(
    '',
    "  it('moves records to another state, only from the states that were named', async () => {",
    '    const [a, b] = [await create(), await create()];',
    '    const ids = [b.id, a.id];',
    "    const move = (body: object) => call('POST', `${BASE}/bulk-transition`, body);",
    `    const states: unknown[] = [${state.values.map(v => (typeof v === 'string' ? q(v) : String(v))).join(', ')}];`,
    `    const to = states.find(s => s !== a.${field} && s !== b.${field}) ?? states.find(s => s !== a.${field});`,
    `    assert.equal((await move({ ids, field: ${q(field)}, to, from: [to] })).status, 409, 'neither record is in that state yet');`,
    `    assert.equal((await move({ ids: [a.id, randomUUID()], field: ${q(field)}, to })).status, 404);`,
    `    for (const bad of [{ ids, to }, { ids, field: ${q(field)} }, { ids, field: 'id', to }, { ids, field: 'constructor', to }, { ids, field: ${q(field)}, to: 'NOT_A_STATE' }, { ids, field: ${q(field)}, to: null }, { ids, field: ${q(field)}, to, from: ['NOT_A_STATE'] }, { ids: [], field: ${q(field)}, to }, { ids, field: ${q(field)}, to, remarks: 'x'.repeat(501) }]) {`,
    '      assert.equal((await move(bad)).status, 400, JSON.stringify(bad).slice(0, 120));',
    '    }',
    "    for (const record of [a, b]) assert.deepEqual((await call('GET', `${BASE}/${record.id}`)).body, record, 'nothing changed so far');",
    `    const done = await move({ ids, field: ${q(field)}, to, remarks: 'Agreed on the phone' });`,
    '    assert.equal(done.status, 200, JSON.stringify(done.body));',
    `    assert.deepEqual(done.body.map((r: { id: string; ${field}: unknown }) => [r.id, r.${field}]), [[b.id, to], [a.id, to]]);`,
    m.security.auditLog ? lines(
      "    const [entry] = await t.dataSource.query(\"SELECT resource, details FROM audit_log WHERE action = 'data.transition' AND resource_id = $1\", [a.id]);",
      `    assert.deepEqual(entry, { resource: ${q(e.resource)}, details: { field: ${q(field)}, from: a.${field}, to, remarks: 'Agreed on the phone' } });`,
    ) : undefined,
    '  });',
  );
}
