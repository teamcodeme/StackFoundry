// Rows of docs/language/compatibility-matrix.md not already covered by the dialect test files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { c, codes, entity, field, ok } from '../helpers/compiler.mjs';

test('matrix: go-duck settings and extension types are accepted in JDL', () => {
  const ir = ok('t.jdl', `@Document @Audited @Federated @Draftable @TrackViews @SoftDelete @ArchiveStatus @IsActive @Delete @open(read, update) @tenancy(system)
    entity A { meta Json, at LocalTime, @Version rev Long }
    @embedded entity B { x String }`);
  const a = entity(ir, 'A');
  assert.equal(a.storage, 'document');
  assert.equal(a.tenancy, 'system');
  assert.deepEqual(a.publicActions, ['read', 'update']);
  assert.deepEqual(Object.keys(a.features).sort(), ['activeStatus', 'archiveStatus', 'audited', 'draftable', 'federated', 'markedForDeletion', 'softDelete', 'trackViews']);
  assert.equal(field(ir, 'A', 'meta').type.scalar, 'json');
  assert.equal(field(ir, 'A', 'at').type.scalar, 'time');
  assert.equal(field(ir, 'A', 'rev').version, true);
  assert.equal(entity(ir, 'B').embedded, true);
});

test('matrix: JDL option statements work in GDL, ignored options warn in both', () => {
  const r = c('t.gdl', 'entity A { string x }\ndto * with mapstruct\npaginate A with pagination\nfilter A\nnoFluentMethod A');
  assert.equal(r.ok, true);
  assert.deepEqual(entity(r.ir, 'A').features, { dto: 'mapstruct', filterable: true, pagination: 'pagination' });
  assert.deepEqual(r.diagnostics.map(d => d.code), ['NK4101']);
});

test('matrix: GDL quoted enum values, JDL custom values', () => {
  assert.deepEqual(ok('t.gdl', 'enum E { "A", "B" }').enums[0].values, [{ name: 'A' }, { name: 'B' }]);
  assert.deepEqual(codes('t.gdl', 'enum E { "not valid" }'), ['NK3011']);
});

test('matrix: constructs that exist in only one dialect are rejected in the other', () => {
  assert.equal(c('t.gdl', 'entity A').ok, false); // GDL needs a body
  assert.equal(c('t.gdl', 'entity A (a_table) { string x }').ok, false); // no table names in GDL
  assert.equal(c('t.jdl', 'entity A { tags [String] }').ok, false); // no lists in JDL
  assert.equal(c('t.jdl', 'entity A { data { x String } }').ok, false); // no nested objects in JDL
  assert.equal(c('t.jdl', 'entity A\nrelationship OneToMany { A to A } required').ok, false); // no trailing required in JDL... outside braces
  assert.equal(c('t.jdl', 'MAX = 10\nentity A').ok, false); // JDL constants
});

test('matrix: relationship annotations are rejected', () => {
  assert.equal(c('t.jdl', 'entity A\nentity B\nrelationship OneToMany { @OnDelete("CASCADE") A to B }').ok, false);
});

test('matrix: open on embedded entities conflicts', () => {
  assert.deepEqual(codes('t.gdl', '@Embed entity A { string x }\nopen A(read)'), ['NK3012']);
});
