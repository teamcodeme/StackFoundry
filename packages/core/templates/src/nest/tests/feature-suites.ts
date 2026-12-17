/**
 * Generated tests of the go-duck entity features (ADR 0025, roadmap P4 #33): audit stamps and history, soft delete
 * and restore, drafts and publishing, read receipts, and the archived / isActive flags. One file per entity that
 * declares a feature, run against the real database like the contract tests.
 */
import type { EntityModel, FieldModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

/** True when the entity declares any feature this suite covers. */
export const hasEntityFeatures = (e: EntityModel): boolean => Object.values(e.features).some(Boolean);

const PATCHABLE = ['string', 'text', 'integer', 'long', 'boolean', 'enum', 'date', 'decimal'];
const same = (f: FieldModel, a: string, b: string) => (f.kind === 'decimal' ? `assert.equal(Number(${a}), Number(${b}))` : `assert.deepEqual(${a}, ${b})`);

/** tests/generated/contract/<entity>.features.test.ts */
export function entityFeaturesTest(e: EntityModel, m: ProjectModel): string {
  const f = e.features;
  const base = `/api/${e.resource}`;
  const title = q(`${e.name} entity features`);
  if (e.exampleBlocker) {
    return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', `describe(${title}, () => {`, `  it.skip(${q(`entity features (skipped: ${e.exampleBlocker})`)}, () => {});`, '});'));
  }
  const shared = m.tenancy.mode !== 'single';
  // Shared reference data (global entities) is written with the platform role and no tenant header.
  const platform = shared && e.scope === 'global';
  const ver = e.versionField;
  const patchField = e.fields.find(x => !x.version && !x.unique && !x.access && x.example2 !== undefined && x.example2 !== x.example
    && x.name !== 'archived' && x.name !== 'isActive' && PATCHABLE.includes(x.kind));
  const uniqueField = e.fields.find(x => x.unique && !x.version && x.example !== undefined);
  const many = e.relations.find(r => r.side === 'many-to-many-owner' && !m.entities.find(x => x.name === r.target)?.exampleBlocker && r.target !== e.name);
  const manyTarget = many ? m.entities.find(x => x.name === many.target)! : undefined;
  const verOf = (v: string) => (ver ? `, ${ver}: ${v}.${ver}` : '');
  const tokenFor = (sub: string) => (platform ? `t.token([${q(m.tenancy.platformRole)}], { sub: ${sub}, member: false })` : `t.admin({ sub: ${sub} })`);
  const updateRoles = e.policy.roles.update ?? [];
  const userCannotUpdate = !e.publicActions.includes('update') && !updateRoles.includes('ROLE_USER');
  const imports = [`${e.camel}Body`, ...(manyTarget ? [`insert${manyTarget.name}`] : [])];
  return file(lines(
    GENERATED_TS,
    `// Entity features of ${e.name} (ADR 0025): ${Object.entries(f).filter(([, on]) => on).map(([k]) => k).join(', ')}.`,
    "import assert from 'node:assert/strict';",
    "import { randomUUID } from 'node:crypto';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { ${imports.join(', ')} } from '../support/fixtures.generated.js';`,
    '',
    `const BASE = ${q(base)};`,
    '',
    `describe(${title}, () => {`,
    '  let t: TestApp;',
    '  let admin: string;',
    '  // eslint-disable-next-line @typescript-eslint/no-explicit-any',
    `  const call = (method: string, url: string, token: string, body?: unknown): Promise<{ status: number; body: any }> => t.request(method, url, { token, body${platform ? ', tenant: null' : ''} });`,
    '  const create = async (token: string, extra: Record<string, unknown> = {}) => {',
    `    const body = { ...(await ${e.camel}Body(t.dataSource)), ...extra };`,
    "    const res = await call('POST', BASE, token, body);",
    '    assert.equal(res.status, 201, JSON.stringify(res.body));',
    '    return { body, created: res.body };',
    '  };',
    '  before(async () => {',
    '    t = await startTestApp();',
    '    await t.reset();',
    `    admin = await ${tokenFor("'admin-' + randomUUID()")};`,
    '  });',
    '  after(async () => t.close());',
    f.audited ? lines(
      '',
      "  it('stamps who created and who last changed a record (@Audited), and keeps them out of requests', async () => {",
      "    const author = 'author-' + randomUUID();",
      "    const editor = 'editor-' + randomUUID();",
      `    const { created } = await create(await ${tokenFor('author')});`,
      '    assert.equal(created.createdBy, author);',
      '    assert.equal(created.lastModifiedBy, author);',
      '    assert.ok(Date.parse(created.createdDate) <= Date.now() && created.createdDate === created.lastModifiedDate);',
      `    const changed = await call('PATCH', \`\${BASE}/\${created.id}\`, await ${tokenFor('editor')}, { ${ver ? `${ver}: created.${ver}` : ''} });`,
      '    assert.equal(changed.status, 200, JSON.stringify(changed.body));',
      '    assert.equal(changed.body.createdBy, author);',
      '    assert.equal(changed.body.createdDate, created.createdDate);',
      '    assert.equal(changed.body.lastModifiedBy, editor);',
      '    assert.ok(Date.parse(changed.body.lastModifiedDate) >= Date.parse(created.createdDate));',
      '    const found = await call(\'GET\', `${BASE}?createdBy.equals=${author}&sort=lastModifiedDate,desc`, admin);',
      '    assert.equal(found.status, 200);',
      '    assert.deepEqual(found.body.items.map((x: { id: string }) => x.id), [created.id]);',
      `    for (const forged of [{ createdBy: 'someone-else' }, { lastModifiedDate: '2000-01-01T00:00:00Z' }]) {`,
      `      assert.equal((await call('POST', BASE, admin, { ...(await ${e.camel}Body(t.dataSource)), ...forged })).status, 400, JSON.stringify(forged));`,
      '    }',
      '  });',
      m.security.auditLog ? lines(
        '',
        "  it('lists a record\\'s history from the audit log, newest first', async () => {",
        "    const editor = 'editor-' + randomUUID();",
        '    const { created } = await create(admin);',
        `    assert.equal((await call('PATCH', \`\${BASE}/\${created.id}\`, await ${tokenFor('editor')}, { ${ver ? `${ver}: created.${ver}` : ''} })).status, 200);`,
        "    const history = await call('GET', `${BASE}/${created.id}/history`, admin);",
        '    assert.equal(history.status, 200, JSON.stringify(history.body));',
        "    assert.deepEqual(history.body.map((h: { action: string }) => h.action), ['data.update', 'data.create']);",
        '    assert.equal(history.body[0].actor, editor);',
        "    assert.equal((await call('GET', `${BASE}/${randomUUID()}/history`, admin)).status, 404);",
        '  });',
      ) : undefined,
    ) : undefined,
    f.softDelete && e.actions.includes('delete') ? lines(
      '',
      "  it('soft-deletes: the record disappears from reads and lists and can be restored (@SoftDelete)', async () => {",
      '    const { created } = await create(admin);',
      "    assert.equal((await call('DELETE', `${BASE}/${created.id}`, admin)).status, 204);",
      "    assert.equal((await call('GET', `${BASE}/${created.id}`, admin)).status, 404);",
      "    assert.equal((await call('GET', `${BASE}?id.equals=${created.id}`, admin)).body.total, 0);",
      "    assert.equal((await call('DELETE', `${BASE}/${created.id}`, admin)).status, 404, 'deleting twice');",
      `    assert.equal((await call('PATCH', \`\${BASE}/\${created.id}\`, admin, { ${ver ? `${ver}: created.${ver}` : ''} })).status, 404, 'a deleted record cannot be changed');`,
      "    const restored = await call('POST', `${BASE}/${created.id}/restore`, admin);",
      '    assert.equal(restored.status, 200, JSON.stringify(restored.body));',
      '    assert.equal(restored.body.id, created.id);',
      "    assert.equal((await call('GET', `${BASE}/${created.id}`, admin)).status, 200);",
      "    assert.equal((await call('POST', `${BASE}/${created.id}/restore`, admin)).status, 404, 'only deleted records can be restored');",
      "    assert.equal((await call('POST', `${BASE}/${randomUUID()}/restore`, admin)).status, 404);",
      '  });',
      uniqueField ? lines(
        '',
        `  it('frees the unique ${uniqueField.name} of a deleted record, and refuses a restore that would duplicate it', async () => {`,
        '    const { body, created } = await create(admin);',
        "    assert.equal((await call('DELETE', `${BASE}/${created.id}`, admin)).status, 204);",
        "    const again = await call('POST', BASE, admin, body);",
        '    assert.equal(again.status, 201, JSON.stringify(again.body));',
        `    assert.deepEqual(again.body.${uniqueField.name}, created.${uniqueField.name});`,
        "    assert.equal((await call('POST', `${BASE}/${created.id}/restore`, admin)).status, 409);",
        '  });',
      ) : undefined,
    ) : undefined,
    f.draftable && e.actions.includes('update') ? lines(
      '',
      "  it('makes a draft, hides it from lists, and publishes it into the original (@Draftable)', async () => {",
      manyTarget ? `    const related = await insert${manyTarget.name}(t.dataSource);` : undefined,
      `    const { created } = await create(admin${manyTarget ? `, { ${many!.dtoProperty}: [related.id] }` : ''});`,
      "    const draft = await call('POST', `${BASE}/${created.id}/draft`, admin);",
      '    assert.equal(draft.status, 201, JSON.stringify(draft.body));',
      '    assert.notEqual(draft.body.id, created.id);',
      '    assert.equal(draft.body.isDraft, true);',
      '    assert.equal(draft.body.draftOfId, created.id);',
      '    assert.equal(created.isDraft, false);',
      ...e.fields.filter(x => !x.version && x.example !== undefined && !x.access).map(x => `    assert.deepEqual(draft.body.${x.name}, created.${x.name});`),
      manyTarget ? `    assert.deepEqual(draft.body.${many!.name}.map((x: { id: string }) => x.id), [related.id]);` : undefined,
      "    assert.equal((await call('GET', `${BASE}?id.equals=${draft.body.id}`, admin)).body.total, 0, 'lists leave drafts out');",
      "    assert.equal((await call('GET', `${BASE}?isDraft.equals=true&id.equals=${draft.body.id}`, admin)).body.total, 1);",
      "    assert.equal((await call('GET', `${BASE}?draftOfId.equals=${created.id}`, admin)).body.total, 1);",
      "    assert.equal((await call('POST', `${BASE}/${draft.body.id}/draft`, admin)).status, 400, 'no draft of a draft');",
      "    assert.equal((await call('POST', `${BASE}/${created.id}/publish`, admin)).status, 400, 'only drafts are published');",
      patchField ? lines(
        `    const edit = { ${patchField.name}: ${patchField.example2}${verOf('draft.body')} };`,
        "    const edited = await call('PATCH', `${BASE}/${draft.body.id}`, admin, edit);",
        '    assert.equal(edited.status, 200, JSON.stringify(edited.body));',
        `    ${same(patchField, `(await call('GET', \`\${BASE}/\${created.id}\`, admin)).body.${patchField.name}`, `created.${patchField.name}`)}; // the original is unchanged`,
      ) : undefined,
      "    const published = await call('POST', `${BASE}/${draft.body.id}/publish`, admin);",
      '    assert.equal(published.status, 200, JSON.stringify(published.body));',
      '    assert.equal(published.body.id, created.id);',
      '    assert.equal(published.body.isDraft, false);',
      patchField ? `    ${same(patchField, `published.body.${patchField.name}`, `edit.${patchField.name}`)};` : undefined,
      manyTarget ? `    assert.deepEqual(published.body.${many!.name}.map((x: { id: string }) => x.id), [related.id]);` : undefined,
      ver ? `    assert.ok(published.body.${ver} > created.${ver}, 'publishing is a change of the original');` : undefined,
      "    assert.equal((await call('GET', `${BASE}/${draft.body.id}`, admin)).status, 404, 'the draft is gone');",
      '  });',
    ) : undefined,
    f.trackViews ? lines(
      '',
      "  it('tracks receivers and marks a record seen when a receiver views it (@TrackViews)', async () => {",
      "    const reader = 'reader-' + randomUUID();",
      "    const other = 'other-' + randomUUID();",
      '    const { created } = await create(admin);',
      "    const assigned = await call('POST', `${BASE}/${created.id}/assign-receivers`, admin, { receivers: [reader, other, reader] });",
      '    assert.equal(assigned.status, 200, JSON.stringify(assigned.body));',
      '    assert.deepEqual(assigned.body.map((r: { receiver: string; seen: boolean }) => [r.receiver, r.seen]).sort(), [[other, false], [reader, false]]);',
      `    const viewed = await call('GET', \`\${BASE}/\${created.id}/view\`, await ${tokenFor('reader')});`,
      '    assert.equal(viewed.status, 200, JSON.stringify(viewed.body));',
      '    assert.equal(viewed.body.id, created.id);',
      "    const receipts = await call('GET', `${BASE}/${created.id}/receipts`, admin);",
      '    assert.equal(receipts.status, 200);',
      '    const byReceiver = new Map(receipts.body.map((r: { receiver: string }) => [r.receiver, r]));',
      '    const seen = byReceiver.get(reader) as { seen: boolean; seenAt: string };',
      '    assert.equal(seen.seen, true);',
      '    assert.ok(Date.parse(seen.seenAt) > 0);',
      '    assert.equal((byReceiver.get(other) as { seen: boolean }).seen, false);',
      '    // Assigning again keeps what was seen; viewing again keeps the first time.',
      "    await call('POST', `${BASE}/${created.id}/assign-receivers`, admin, { receivers: [reader] });",
      `    await call('GET', \`\${BASE}/\${created.id}/view\`, await ${tokenFor('reader')});`,
      "    const again = (await call('GET', `${BASE}/${created.id}/receipts`, admin)).body.find((r: { receiver: string }) => r.receiver === reader);",
      '    assert.deepEqual(again, seen);',
      "    assert.equal((await call('GET', `${BASE}/${randomUUID()}/view`, admin)).status, 404);",
      '  });',
      '',
      "  it('validates receivers and keeps receipts for callers who may update the record', async () => {",
      '    const { created } = await create(admin);',
      '    const url = `${BASE}/${created.id}/assign-receivers`;',
      "    for (const body of [{ receivers: [] }, { receivers: 'x' }, { receivers: [''] }, { receivers: ['x'.repeat(256)] }, { receivers: [1] }, { receivers: ['a'], extra: true }, ['a']]) {",
      "      assert.equal((await call('POST', url, admin, body)).status, 400, JSON.stringify(body));",
      '    }',
      userCannotUpdate ? lines(
        '    const user = await t.user();',
        "    assert.equal((await call('POST', url, user, { receivers: ['a'] })).status, 403);",
        "    assert.equal((await call('GET', `${BASE}/${created.id}/receipts`, user)).status, 403);",
      ) : undefined,
      "    assert.equal((await t.request('GET', `${BASE}/${created.id}/receipts`, {})).status, 401);",
      '  });',
      shared && e.scope === 'tenant' ? lines(
        '',
        "  it('keeps read receipts inside the tenant', async () => {",
        '    const { created } = await create(admin);',
        "    await call('POST', `${BASE}/${created.id}/assign-receivers`, admin, { receivers: ['someone'] });",
        '    const other = await t.createTenant();',
        "    const outsider = await t.admin({ sub: 'outsider-' + randomUUID(), member: other });",
        "    for (const path of ['view', 'receipts']) assert.equal((await t.request('GET', `${BASE}/${created.id}/${path}`, { token: outsider, tenant: other })).status, 404, path);",
        "    assert.equal((await t.request('POST', `${BASE}/${created.id}/assign-receivers`, { token: outsider, tenant: other, body: { receivers: ['x'] } })).status, 404);",
        '  });',
      ) : undefined,
    ) : undefined,
    f.archiveStatus ? lines(
      '',
      "  it('starts records unarchived and filters on archived (@ArchiveStatus)', async () => {",
      `    const body = await ${e.camel}Body(t.dataSource);`,
      '    delete body.archived;',
      "    const created = await call('POST', BASE, admin, body);",
      '    assert.equal(created.status, 201, JSON.stringify(created.body));',
      '    assert.equal(created.body.archived, false);',
      `    const archived = await call('PATCH', \`\${BASE}/\${created.body.id}\`, admin, { archived: true${verOf('created.body')} });`,
      '    assert.equal(archived.status, 200, JSON.stringify(archived.body));',
      '    assert.equal(archived.body.archived, true);',
      "    assert.equal((await call('GET', `${BASE}?archived.equals=true&id.equals=${created.body.id}`, admin)).body.total, 1);",
      "    assert.equal((await call('GET', `${BASE}?archived.equals=false&id.equals=${created.body.id}`, admin)).body.total, 0);",
      '  });',
    ) : undefined,
    f.activeStatus ? lines(
      '',
      "  it('creates every record active and lets an update deactivate it (@ActiveStatus)', async () => {",
      '    const { created } = await create(admin, { isActive: false });',
      '    assert.equal(created.isActive, true);',
      `    const off = await call('PATCH', \`\${BASE}/\${created.id}\`, admin, { isActive: false${verOf('created')} });`,
      '    assert.equal(off.status, 200, JSON.stringify(off.body));',
      '    assert.equal(off.body.isActive, false);',
      "    assert.equal((await call('GET', `${BASE}?isActive.equals=false&id.equals=${created.id}`, admin)).body.total, 1);",
      '  });',
    ) : undefined,
    '});',
  ));
}
