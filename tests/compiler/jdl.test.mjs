import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codes, entity, field, fixture, ok, c } from '../helpers/compiler.mjs';

test('JDL: scalar types map to IR scalars', () => {
  const ir = ok('t.jdl', `entity A {
    a String, b Integer, c Long, d BigDecimal, e Float, f Double, g Boolean, h LocalDate,
    i ZonedDateTime, j Instant, k Duration, l UUID, m Blob, n AnyBlob, o ImageBlob, p TextBlob
  }`);
  const kinds = entity(ir, 'A').fields.map(f => f.type.scalar);
  assert.deepEqual(kinds, ['string', 'integer', 'long', 'decimal', 'float', 'double', 'boolean', 'date',
    'zonedDateTime', 'instant', 'duration', 'uuid', 'blob', 'blob', 'imageBlob', 'text']);
});

test('JDL: types are case-sensitive with a helpful hint', () => {
  const r = c('t.jdl', 'entity A { a string }');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostics[0].code, 'NK3005');
  assert.match(r.diagnostics[0].hint, /String/);
});

test('JDL: validations become constraints', () => {
  const ir = ok('t.jdl', `entity A {
    name String required unique minlength(2) maxlength(10) pattern(/^[a-z]+$/)
    qty Integer min(1) max(9)
    pic ImageBlob minbytes(1) maxbytes(1024)
  }`);
  assert.deepEqual(field(ir, 'A', 'name').constraints, { minLength: 2, maxLength: 10, pattern: '^[a-z]+$' });
  assert.equal(field(ir, 'A', 'name').required, true);
  assert.equal(field(ir, 'A', 'name').unique, true);
  assert.deepEqual(field(ir, 'A', 'qty').constraints, { min: '1', max: '9' });
  assert.deepEqual(field(ir, 'A', 'pic').constraints, { minBytes: 1, maxBytes: 1024 });
});

test('JDL: inapplicable or contradictory validations are rejected', () => {
  assert.deepEqual(codes('t.jdl', 'entity A { a Integer maxlength(3) }'), ['NK3006']);
  assert.deepEqual(codes('t.jdl', 'entity A { a String min(3) }'), ['NK3006']);
  assert.deepEqual(codes('t.jdl', 'entity A { a String minlength(5) maxlength(2) }'), ['NK3007']);
  assert.deepEqual(codes('t.jdl', 'entity A { a Integer min(1.5) }'), ['NK3007']);
  assert.deepEqual(codes('t.jdl', 'entity A { a String pattern(/[/) }'), ['NK3007']);
  assert.deepEqual(codes('t.jdl', 'entity A { a String required required }'), ['NK3007']);
  assert.deepEqual(codes('t.jdl', 'entity A { a String frobnicate(3) }'), ['NK4002']);
});

test('JDL: entity without body, table name and doc comments', () => {
  const ir = ok('t.jdl', `/** The A. */\nentity A (a_table)\n/** B docs */ entity B { /** f docs */ f String }`);
  assert.equal(entity(ir, 'A').tableName, 'a_table');
  assert.equal(entity(ir, 'A').doc, 'The A.');
  assert.deepEqual(entity(ir, 'A').fields, []);
  assert.equal(entity(ir, 'B').doc, 'B docs');
  assert.equal(field(ir, 'B', 'f').doc, 'f docs');
});

test('JDL: enums with custom values', () => {
  const ir = ok('t.jdl', 'enum Lang { FRENCH (fr), ENGLISH ("en-GB"), OTHER }\nentity A { l Lang }');
  assert.deepEqual(ir.enums[0].values, [{ name: 'FRENCH', value: 'fr' }, { name: 'ENGLISH', value: 'en-GB' }, { name: 'OTHER' }]);
  assert.deepEqual(field(ir, 'A', 'l').type, { kind: 'enum', enum: 'Lang' });
});

test('JDL: options apply with wildcards, lists and except', () => {
  const ir = ok('t.jdl', `entity A\nentity B\nentity C
    dto * with mapstruct
    service all with serviceImpl except B, C
    paginate A, B with infinite-scroll
    search C with elasticsearch
    readOnly C
    filter A
    skipClient B
    skipServer B`);
  assert.deepEqual(entity(ir, 'A').features, { dto: 'mapstruct', filterable: true, pagination: 'infinite-scroll', service: 'serviceImpl' });
  assert.deepEqual(entity(ir, 'B').features, { dto: 'mapstruct', pagination: 'infinite-scroll', skipClient: true, skipServer: true });
  assert.deepEqual(entity(ir, 'C').features, { dto: 'mapstruct', readOnly: true, searchable: true });
});

test('JDL: annotations equal option statements', () => {
  const a = ok('t.jdl', '@dto(mapstruct) @service(serviceClass) @paginate(pagination) @readOnly entity A');
  const b = ok('t.jdl', 'entity A\ndto A with mapstruct\nservice A with serviceClass\npaginate A with pagination\nreadOnly A');
  assert.deepEqual(entity(a, 'A').features, entity(b, 'A').features);
});

test('JDL: bad option values, unknown options and unknown targets are errors', () => {
  assert.deepEqual(codes('t.jdl', 'entity A\ndto A with lombok'), ['NK3013']);
  assert.deepEqual(codes('t.jdl', 'entity A\nfrobnicate A'), ['NK4002']);
  assert.deepEqual(codes('t.jdl', 'entity A\ndto B with mapstruct'), ['NK3009']);
  assert.deepEqual(codes('t.jdl', 'entity A\nmicroservice A with store_x'), ['NK3013']);
  assert.deepEqual(codes('t.jdl', '@readOnly(yes) entity A'), ['NK3013']);
});

test('JDL: Java-only options are accepted with a warning, not silently', () => {
  const r = c('t.jdl', 'entity A\nnoFluentMethod A\nangularSuffix A with mySuffix');
  assert.equal(r.ok, true);
  assert.deepEqual(r.diagnostics.map(d => [d.code, d.severity]), [['NK4101', 'warning'], ['NK4101', 'warning']]);
});

test('JDL: unsupported application and deployment types are rejected, not dropped', () => {
  const r = c('t.jdl', `application { config { baseName app, packageName com.x, applicationType reactive } entities * }
    deployment { deploymentType openshift appsFolders [app] }
    entity A`);
  assert.equal(r.ok, false);
  assert.deepEqual(r.diagnostics.map(d => d.code), ['NK4001', 'NK4001']);
  assert.equal(r.diagnostics[0].span.start.line, 1);
  assert.equal(r.diagnostics[1].span.start.line, 2);
});

test('JDL: relationships, display fields, required and default names', () => {
  const ir = ok('t.jdl', `entity A { name String }\nentity B { title String }
    relationship OneToMany { A{bs(title)} to B{owner(name) required} }
    relationship ManyToOne { B to A }
    relationship ManyToMany { A{tags} to B }`);
  assert.deepEqual(ir.relationships.map(r => [r.kind, r.from, r.to]), [
    ['OneToMany', { entity: 'A', field: 'bs', displayField: 'title', required: false }, { entity: 'B', field: 'owner', displayField: 'name', required: true }],
    ['ManyToMany', { entity: 'A', field: 'tags', required: false }, { entity: 'B', required: false }],
    // JHipster convention: an omitted owner-side name is lowerFirst(target); the inverse side stays unidirectional.
    ['ManyToOne', { entity: 'B', field: 'a', required: false }, { entity: 'A', required: false }],
  ]);
});

test('JDL: a defaulted relationship name that collides is reported', () => {
  assert.deepEqual(codes('t.jdl', 'entity A\nentity B\nrelationship OneToMany { A{bs} to B{a} }\nrelationship ManyToOne { B to A }'), ['NK3004']);
});

test('JDL: relationship errors', () => {
  assert.deepEqual(codes('t.jdl', 'entity A\nrelationship OneToMany { A to Missing }'), ['NK3009']);
  assert.deepEqual(codes('t.jdl', 'entity A\nentity B\nrelationship OneToLots { A to B }'), ['NK4001']);
  assert.deepEqual(codes('t.jdl', 'entity A\nentity B\nrelationship OneToOne { A{b} to B with builtInEntity }'), ['NK4001']);
  assert.deepEqual(codes('t.jdl', 'entity A\nentity B { x String }\nrelationship ManyToOne { A{b(nope)} to B }'), ['NK3016']);
  assert.deepEqual(codes('t.jdl', 'entity A { b String }\nentity B\nrelationship ManyToOne { A{b} to B }'), ['NK3004']);
});

test('JDL: store sample compiles with only the expected warning', () => {
  const r = c('fixtures/dialects/jdl/store.jdl', fixture('dialects/jdl/store.jdl'));
  assert.equal(r.ok, true);
  assert.deepEqual(r.diagnostics.map(d => d.code), ['NK4101']);
  const product = r.ir.entities.find(e => e.name === 'Product');
  assert.equal(product.tableName, 'store_product');
  assert.equal(product.features.pagination, 'infinite-scroll');
  assert.equal(product.features.filterable, true);
  assert.equal(r.ir.entities.find(e => e.name === 'ProductCategory').features.service, undefined);
});
