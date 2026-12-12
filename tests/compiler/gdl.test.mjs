import { test } from 'node:test';
import assert from 'node:assert/strict';
import { c, codes, entity, field, fixture, ok } from '../helpers/compiler.mjs';

test('GDL: type keywords are case-insensitive and include go-duck aliases', () => {
  const ir = ok('t.gdl', `entity A {
    String a  text b  int c  Integer d  long e  float f  double g  BigDecimal h  bool i  boolean j
    date k  LocalDate l  time m  datetime n  Instant o  ZonedDateTime p  duration q  uuid r  json s  JSONB t
    blob u  anyblob v  imageblob w  textblob x
  }`);
  assert.deepEqual(entity(ir, 'A').fields.map(f => f.type.scalar), [
    'string', 'text', 'integer', 'integer', 'long', 'float', 'double', 'decimal', 'boolean', 'boolean',
    'date', 'date', 'time', 'instant', 'instant', 'zonedDateTime', 'duration', 'uuid', 'json', 'json',
    'blob', 'blob', 'imageBlob', 'text']);
});

test('GDL: sizes', () => {
  const ir = ok('t.gdl', 'entity A { string(100) a  int(32) b  int(64) c }');
  assert.deepEqual(field(ir, 'A', 'a').constraints, { maxLength: 100 });
  assert.equal(field(ir, 'A', 'b').type.scalar, 'integer');
  assert.equal(field(ir, 'A', 'c').type.scalar, 'long');
  assert.deepEqual(codes('t.gdl', 'entity A { int(16) a }'), ['NK3007']);
  assert.deepEqual(codes('t.gdl', 'entity A { bool(1) a }'), ['NK3006']);
  assert.deepEqual(codes('t.gdl', 'entity A { string(0) a }'), ['NK3007']);
  assert.deepEqual(codes('t.gdl', 'entity A { string(10) a maxlength(20) }'), ['NK3007']);
});

test('GDL: list forms are equivalent', () => {
  const ir = ok('t.gdl', '@Document entity A { [String] a  List(String) b  List<string> c  d [Integer] }');
  for (const name of ['a', 'b', 'c']) assert.deepEqual(field(ir, 'A', name).type, { kind: 'list', element: { kind: 'scalar', scalar: 'string' } });
  assert.deepEqual(field(ir, 'A', 'd').type, { kind: 'list', element: { kind: 'scalar', scalar: 'integer' } });
  assert.deepEqual(codes('t.gdl', 'entity A { string<int> a }'), ['NK3005']);
});

test('GDL: name-first fields (go-duck samples) are accepted deterministically', () => {
  const ir = ok('t.gdl', `enum Status { ON, OFF }
    entity A { name String  tags List(String)  mileage int(32) required  Status s  t Status }`);
  assert.deepEqual(entity(ir, 'A').fields.map(f => [f.name, f.type.kind === 'scalar' ? f.type.scalar : f.type.kind]), [
    ['name', 'string'], ['tags', 'list'], ['mileage', 'integer'], ['s', 'enum'], ['t', 'enum']]);
  assert.deepEqual(codes('t.gdl', 'entity A { string(1) int(2) }'), ['NK3005']);
});

test('GDL: modifiers, defaults and validation extensions', () => {
  const ir = ok('t.gdl', `enum S { A, B }
    entity E {
      string(20) code required unique default="X1"
      int qty default=0 min(0) max(10)
      bigdecimal price default=9.99
      bool flag default=FALSE
      S status default=B
      string name minlength(2) pattern("^[A-Z]")
    }`);
  assert.deepEqual(field(ir, 'E', 'code').default, { kind: 'string', value: 'X1' });
  assert.deepEqual(field(ir, 'E', 'qty').default, { kind: 'number', value: '0' });
  assert.deepEqual(field(ir, 'E', 'qty').constraints, { min: '0', max: '10' });
  assert.deepEqual(field(ir, 'E', 'price').default, { kind: 'number', value: '9.99' });
  assert.deepEqual(field(ir, 'E', 'flag').default, { kind: 'boolean', value: false });
  assert.deepEqual(field(ir, 'E', 'status').default, { kind: 'enum', value: 'B' });
  assert.deepEqual(field(ir, 'E', 'name').constraints, { minLength: 2, pattern: '^[A-Z]' });
});

test('GDL: defaults that do not fit the type are rejected', () => {
  assert.deepEqual(codes('t.gdl', 'entity E { int a default="x" }'), ['NK3008']);
  assert.deepEqual(codes('t.gdl', 'entity E { int a default=1.5 }'), ['NK3008']);
  assert.deepEqual(codes('t.gdl', 'entity E { string a default=DRAFT }'), ['NK3008']);
  assert.deepEqual(codes('t.gdl', 'enum S { A }\nentity E { S a default=C }'), ['NK3008']);
  assert.deepEqual(codes('t.gdl', 'entity E { uuid a default="x" }'), ['NK3008']);
});

test('GDL: entity annotations before and after the name', () => {
  const ir = ok('t.gdl', `@Searchable @Federated @Audited @Draftable entity A @SoftDelete @TrackViews @ArchiveStatus @ActiveStatus @Delete { string x }
    @isDocument @Embed entity B { string y }
    @IsActive @tenancy(global) entity C { string z }`);
  assert.deepEqual(entity(ir, 'A').features, {
    activeStatus: true, archiveStatus: true, audited: true, draftable: true, federated: true, markedForDeletion: true,
    searchable: true, softDelete: true, trackViews: true,
  });
  assert.equal(entity(ir, 'B').storage, 'document');
  assert.equal(entity(ir, 'B').embedded, true);
  assert.equal(entity(ir, 'C').tenancy, 'global');
  assert.deepEqual(entity(ir, 'C').features, { activeStatus: true });
  assert.deepEqual(codes('t.gdl', '@Frobnicate entity A { string x }'), ['NK4002']);
  assert.deepEqual(codes('t.gdl', '@tenancy(everyone) entity A { string x }'), ['NK3013']);
});

test('GDL: @Version on integer fields only', () => {
  const ir = ok('t.gdl', 'entity A { @Version long rev }');
  assert.equal(field(ir, 'A', 'rev').version, true);
  assert.deepEqual(codes('t.gdl', 'entity A { @Version string rev }'), ['NK3006']);
  assert.deepEqual(codes('t.gdl', 'entity A { @Indexed string rev }'), ['NK4002']);
});

test('GDL: nested document fields', () => {
  const ir = ok('t.gdl', '@Document entity P { string name  data { vitals { int bpm } history [String] } }');
  const data = field(ir, 'P', 'data');
  assert.equal(data.type.kind, 'object');
  assert.deepEqual(data.type.fields.map(f => f.name), ['vitals', 'history']);
  assert.equal(data.type.fields[0].type.fields[0].name, 'bpm');
  assert.deepEqual(codes('t.gdl', 'entity P { data { int x } }'), ['NK3012']);
  const deep = '@Document entity P { ' + 'a { '.repeat(9) + 'int x' + ' }'.repeat(9) + ' }';
  assert.deepEqual(codes('t.gdl', deep), ['NK3015']);
});

test('GDL: directives open, softDelete and archived', () => {
  const ir = ok('t.gdl', `entity A { string x }\nentity B { string y }\nentity C { string z }
    open A(read), B(read, create)
    open C
    open B(none)
    softDelete *
    archived A, C`);
  assert.deepEqual(entity(ir, 'A').publicActions, ['read']);
  assert.deepEqual(entity(ir, 'B').publicActions, ['read', 'create']);
  assert.deepEqual(entity(ir, 'C').publicActions, ['read', 'create', 'update', 'delete']);
  assert.deepEqual(ir.entities.map(e => e.features.softDelete), [true, true, true]);
  assert.deepEqual(ir.entities.map(e => e.features.archiveStatus ?? false), [true, false, true]);
});

test('GDL: directive errors', () => {
  const r = c('t.gdl', 'entity A { string x }\nopen A(read, list)');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostics[0].code, 'NK3013');
  assert.match(r.diagnostics[0].hint, /go-duck silently ignores/);
  assert.deepEqual(codes('t.gdl', 'entity A { string x }\nsoftDelete A(read)'), ['NK3013']);
  assert.deepEqual(codes('t.gdl', 'entity A { string x }\nopen *(read)'), ['NK3013']);
  assert.deepEqual(codes('t.gdl', 'entity A { string x }\nwhatever A'), ['NK4002']);
});

test('GDL: relationships default names follow go-duck (pluralised, bidirectional)', () => {
  const ir = ok('t.gdl', `entity Customer { string n }\nentity Car { string m }\nentity Category { string c }
    relationship OneToMany { Customer to Car }
    relationship ManyToMany { Car to Category }
    relationship OneToMany { Customer{favourites} to Category{fan} required }`);
  assert.deepEqual(ir.relationships.map(r => [r.from.entity, r.from.field, r.to.entity, r.to.field, r.from.required]), [
    ['Car', 'categories', 'Category', 'cars', false],
    ['Customer', 'cars', 'Car', 'customer', false],
    ['Customer', 'favourites', 'Category', 'fan', true],
  ]);
});

test('GDL: go-duck relationship arrow form is rejected (go-duck itself ignores it)', () => {
  assert.equal(c('t.gdl', 'entity A { string x }\nentity B { string y }\nrelationship A(b) -> B(a)').ok, false);
});

test('GDL: README showcase compiles', () => {
  const ir = ok('fixtures/dialects/gdl/go-duck-showcase.gdl', fixture('dialects/gdl/go-duck-showcase.gdl'));
  assert.deepEqual(ir.entities.map(e => e.name), ['Car', 'Customer', 'Patient']);
  assert.equal(entity(ir, 'Patient').storage, 'document');
  assert.equal(entity(ir, 'Customer').features.draftable, true);
  assert.deepEqual(entity(ir, 'Customer').publicActions, ['read', 'create']);
  assert.equal(field(ir, 'Car', 'revision').version, true);
  assert.equal(ir.relationships.length, 2);
});
