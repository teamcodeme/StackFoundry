// go-duck entity features on NestJS (ADR 0025): model, schema, migrations and rendered code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCapabilities, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { buildModel, generateNest } from '../../packages/generators/nest/dist/index.js';
import { nest } from '../../packages/core/templates/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const options = { generatorVersion: '0.0.0' };
function config(extra = '') {
  const r = parseConfig(`configVersion: 1\nproject: { name: shop }\n${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
}
const model = (gdl, extra = '') => buildModel(ok('m.gdl', gdl), config(extra), options);
const ALL = '@Audited @SoftDelete @Draftable @TrackViews @ArchiveStatus @ActiveStatus';
const ARTICLE = `${ALL}\nentity Article {\n  string(80) slug required unique\n  string title required\n  @Version int revision\n}\nentity Author {\n  string name required\n}\nrelationship OneToOne {\n  Article{author} to Author\n}\n`;

test('entity features: every go-duck feature annotation is supported by the native NestJS generator', () => {
  const r = checkCapabilities(ok('m.gdl', ARTICLE), config());
  for (const c of ['feature.audited', 'feature.softDelete', 'feature.draftable', 'feature.trackViews', 'feature.archiveStatus', 'feature.activeStatus']) {
    assert.equal(r.findings.find(f => f.capability === c)?.status, 'supported', c);
  }
  assert.equal(r.generationReady, true);
});

test('entity features: the model carries the features and adds the archived / isActive fields with their defaults', () => {
  const { model: m, errors } = model(ARTICLE);
  assert.deepEqual(errors, []);
  const a = m.entities.find(e => e.name === 'Article');
  assert.deepEqual(a.features, { audited: true, softDelete: true, draftable: true, trackViews: true, archiveStatus: true, activeStatus: true, searchable: false, federated: false });
  assert.equal(a.receiptTable, 'article_read_receipt');
  const archived = a.fields.find(f => f.name === 'archived');
  const active = a.fields.find(f => f.name === 'isActive');
  assert.deepEqual([archived.kind, archived.required, archived.sqlDefault, archived.filters], ['boolean', true, 'false', ['equals', 'specified']]);
  assert.deepEqual([active.column, active.sqlDefault], ['is_active', 'true']);
  const plain = m.entities.find(e => e.name === 'Author');
  assert.ok(Object.values(plain.features).every(v => v === false));
  assert.equal(plain.receiptTable, undefined);
  // A declared boolean flag is reused (as go-duck does); any other type is refused.
  assert.deepEqual(model('@ArchiveStatus\nentity A {\n  boolean archived\n}\n').errors, []);
  assert.equal(model('@ArchiveStatus\nentity A {\n  boolean archived\n}\n').model.entities[0].fields.filter(f => f.name === 'archived').length, 1);
  assert.match(model('@ActiveStatus\nentity A {\n  string isActive\n}\n').errors.join('\n'), /isActive.*must be a boolean/);
});

test('entity features: properties and tables of the features cannot be claimed twice', () => {
  assert.match(model('@Audited\nentity A {\n  string createdBy\n}\n').errors.join('\n'), /'createdBy' is used by both/);
  assert.match(model('@Draftable\nentity A {\n  boolean isDraft\n}\n').errors.join('\n'), /'isDraft' is used by both/);
  assert.match(model('@SoftDelete\nentity A {\n  string deletedAt\n}\n').errors.join('\n'), /'deletedAt' is used by both/);
  assert.match(model('@TrackViews\nentity A {\n  string x\n}\nentity AReadReceipt {\n  string y\n}\n').errors.join('\n'), /AReadReceipt/);
});

test('entity features: the schema has audit stamps, deleted_at, drafts, read receipts and partial unique indexes', () => {
  const s = nest.schemaOf(model(ARTICLE).model);
  const t = s.tables.find(x => x.key === 'Article');
  const cols = Object.fromEntries(t.columns.map(c => [c.name, [c.type, c.notNull, c.default ?? null]]));
  assert.deepEqual(cols.created_by, ['varchar(255)', false, null]);
  assert.deepEqual(cols.created_date, ['timestamptz', true, 'now()']);
  assert.deepEqual(cols.last_modified_date, ['timestamptz', true, 'now()']);
  assert.deepEqual(cols.deleted_at, ['timestamptz', false, null]);
  assert.deepEqual(cols.is_draft, ['boolean', true, 'false']);
  assert.deepEqual(cols.draft_of_id, ['uuid', false, null]);
  // Unique values belong to live, published rows only: plain UNIQUE constraints become partial unique indexes.
  assert.ok(!t.constraints.some(c => c.kind === 'unique'));
  const live = '"deleted_at" IS NULL AND NOT "is_draft"';
  assert.deepEqual(t.indexes.filter(i => i.unique).map(i => [i.name, i.columns, i.where]), [['uq_article_slug', ['slug'], live], ['uq_article_author_id', ['author'], live]]);
  assert.ok(t.constraints.some(c => c.kind === 'fk' && c.name === 'fk_article_draft_of_id' && c.ref.table === 'Article' && c.onDelete === 'CASCADE'));
  const receipts = s.tables.find(x => x.key === 'Article.@read_receipt');
  assert.equal(receipts.name, 'article_read_receipt');
  assert.deepEqual(receipts.columns.map(c => c.name), ['record_id', 'receiver_subject', 'is_seen', 'seen_at', 'created_at']);
  assert.ok(receipts.constraints.some(c => c.kind === 'fk' && c.ref.table === 'Article' && c.onDelete === 'CASCADE'));
  const sql = nest.migrationSql(nest.diffSchemas({ ...nest.EMPTY_SCHEMA, tenancy: 'single' }, s).steps).up.join('\n');
  assert.match(sql, /CREATE UNIQUE INDEX "uq_article_slug" ON "article" \("slug"\) WHERE "deleted_at" IS NULL AND NOT "is_draft"/);
  assert.match(sql, /CHECK \("draft_of_id" IS NULL OR \("is_draft" AND "draft_of_id" <> "id"\)\)/);
  // Shared tenancy: receipts carry the tenant, reference the record within it and have row-level security.
  const shared = nest.schemaOf(model(ARTICLE, 'tenancy: { mode: shared }').model);
  const sr = shared.tables.find(x => x.key === 'Article.@read_receipt');
  assert.equal(sr.rlsPolicy, 'tenant_isolation_article_read_receipt');
  assert.deepEqual(sr.constraints.find(c => c.kind === 'fk').columns, ['tenant_id', '@record']);
  assert.deepEqual(shared.tables.find(x => x.key === 'Article').indexes.find(i => i.name === 'uq_article_slug').columns, ['tenant_id', 'slug']);
  // Schema and database tenancy: the receipt table lives with its record, in every tenant.
  for (const mode of ['schema', 'database']) assert.equal(nest.schemaOf(model(ARTICLE, `tenancy: { mode: ${mode} }`).model).tables.find(x => x.key === 'Article.@read_receipt').placement, 'tenant', mode);
});

test('entity features: adding @SoftDelete to an existing entity is a reviewed migration that keeps its data', () => {
  const before = nest.schemaOf(model('entity Book {\n  string isbn unique\n}\n').model);
  const after = nest.schemaOf(model('@SoftDelete\nentity Book {\n  string isbn unique\n}\n').model);
  const d = nest.diffSchemas(before, after);
  assert.deepEqual(d.errors, []);
  assert.deepEqual(d.steps.map(s => `${s.safety}:${s.id}`), [
    'safe:drop-constraint:Book.uq_book_isbn',
    'safe:add-column:Book.deletedAt',
    'may-fail:create-index:Book.uq_book_isbn',
    'safe:create-index:Book.ix_book_deleted_at',
  ]);
  const sql = nest.migrationSql(d.steps);
  assert.match(sql.up.join('\n'), /CREATE UNIQUE INDEX "uq_book_isbn" ON "book" \("isbn"\) WHERE "deleted_at" IS NULL/);
  assert.match(sql.down.join('\n'), /ADD CONSTRAINT "uq_book_isbn" UNIQUE \("isbn"\)/);
});

test('entity features: the rendered API has the feature endpoints, the receipts entity and a generated test suite', () => {
  const r = generateNest(ok('m.gdl', ARTICLE), config(), options);
  assert.ok(r.ok, JSON.stringify(r.errors));
  const file = p => r.files.find(f => f.path === p)?.content ?? assert.fail(`missing ${p}`);
  const dir = 'apps/api/src/modules/core/entities/article/';
  const controller = file(`${dir}controllers/article.controller.generated.ts`);
  for (const route of [":id/history'", ":id/restore'", ":id/draft'", ":id/publish'", ":id/assign-receivers'", ":id/view'", ":id/receipts'"]) assert.ok(controller.includes(route), route);
  // Each feature endpoint reuses the permission of the CRUD action it amounts to.
  assert.match(controller, /@Post\(':id\/restore'\)\n  @HttpCode\(200\)\n  @RequirePermission\(ARTICLE_PERMISSIONS\.delete\)/);
  assert.match(controller, /@Get\(':id\/receipts'\)\n  @RequirePermission\(ARTICLE_PERMISSIONS\.update\)/);
  assert.match(controller, /@Get\(':id\/view'\)\n  @RequirePermission\(ARTICLE_PERMISSIONS\.read\)/);
  const entity = file(`${dir}models/article.entity.generated.ts`);
  assert.match(entity, /@orm\.DeleteDateColumn\(\{ name: 'deleted_at'/);
  assert.match(entity, /export class ArticleReadReceipt \{/);
  assert.match(file(`${dir}article.module.generated.ts`), /TypeOrmModule\.forFeature\(\[Article, ArticleReadReceipt\]\)/);
  assert.match(file('apps/api/src/database/data-source.generated.ts'), /ArticleReadReceipt/);
  const service = file(`${dir}services/article.service.generated.ts`);
  assert.match(service, /manager\.softDelete\(Article/);
  assert.match(service, /entity\.isActive = true/);
  assert.match(file(`${dir}repositories/article.repository.generated.ts`), /qb\.andWhere\('article\.isDraft = false'\)/);
  assert.match(file('packages/contracts/openapi/openapi.generated.yaml'), /"\/api\/articles\/\{id\}\/publish":/);
  assert.ok(r.files.some(f => f.path === 'tests/generated/contract/article.features.test.ts'));
  assert.ok(!r.files.some(f => f.path === 'tests/generated/contract/author.features.test.ts'));
});

test('entity features: publishing keeps fields the caller may not write (field policies)', () => {
  const cfg = 'security:\n  policies:\n    Article:\n      fields:\n        title: { write: [ROLE_ADMIN] }\n';
  const r = generateNest(ok('m.gdl', ARTICLE), config(cfg), options);
  assert.ok(r.ok, JSON.stringify(r.errors));
  const service = r.files.find(f => f.path.endsWith('article.service.generated.ts')).content;
  assert.match(service, /this\.copyOf\(draft, new Set\(readOnlyFields\(POLICY_ENTITY, currentRoles\(`\$\{POLICY_ENTITY\}:update`\)\)\)\)/);
});
