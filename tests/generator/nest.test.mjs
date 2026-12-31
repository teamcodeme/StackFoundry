import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { planProjectLayout, sha256 } from '../../packages/core/generator-core/dist/index.js';
import { CATALOG, buildModel, deriveDependencies, generateNest, importsOf, packageOf } from '../../packages/generators/nest/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const demo = new URL('../fixtures/generator/demo-store/', import.meta.url);
const read = (path, base = demo) => readFileSync(new URL(path, base), 'utf8');
const options = { generatorVersion: '0.0.0' };

function config(extra = '') {
  const r = parseConfig(`configVersion: 1\nproject: { name: shop }\n${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
}
/** Loads a generator fixture: demo-store (single tenant, JWT), tenant-store (shared tenancy, Keycloak) schema-store (schema per tenant, JWT) db-store (database per tenant, JWT) or hybrid-store (shared pool plus dedicated databases, JWT). */
function fixture(name) {
  const base = new URL(`../fixtures/generator/${name}/`, import.meta.url);
  const parsed = parseConfig(read('config/stackfoundry.config.yaml', base), 'stackfoundry.config.yaml');
  // Every schema file of the fixture, like the CLI reads them (jdl/ and gdl/).
  const gdl = readdirSync(new URL('gdl/', base)).filter(f => f.endsWith('.gdl')).sort();
  const compiled = compile([{ file: 'jdl/store.jdl', source: read('jdl/store.jdl', base) }, ...gdl.map(f => ({ file: `gdl/${f}`, source: read(`gdl/${f}`, base) }))]);
  assert.ok(parsed.ok && compiled.ok);
  return { ir: compiled.ir, config: parsed.config };
}
const demoStore = () => fixture('demo-store');
const errorsOf = (schema, extra = '') => buildModel(ok('m.jdl', schema), config(extra), options).errors;

for (const name of ['demo-store', 'tenant-store', 'schema-store', 'db-store', 'hybrid-store']) {
  test(`${name} output matches the golden file list and hashes`, () => {
    const goldenFile = new URL(`../fixtures/golden/nest/${name}.files.json`, import.meta.url);
    const { ir, config: cfg } = fixture(name);
    const r = generateNest(ir, cfg, options);
    assert.ok(r.ok, r.errors?.join('\n'));
    const actual = Object.fromEntries([...r.files].sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, `${f.ownership} ${sha256(f.content)}`]));
    if (process.env.UPDATE_GOLDEN) writeFileSync(goldenFile, JSON.stringify(actual, null, 2) + '\n');
    const golden = JSON.parse(readFileSync(goldenFile, 'utf8'));
    assert.deepEqual(Object.keys(actual), Object.keys(golden), 'file list changed: UPDATE_GOLDEN=1 npm test, then review');
    for (const [path, value] of Object.entries(actual)) assert.equal(value, golden[path], `${path} changed: UPDATE_GOLDEN=1 npm test, then review`);
    // Deterministic: a second run is byte-identical.
    assert.deepEqual(generateNest(ir, cfg, options).files, r.files);
  });
}

test('shared tenancy: row-level security, tenant guard, platform API, tenant restore and Keycloak tests', () => {
  const { ir, config: cfg } = fixture('tenant-store');
  const r = generateNest(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const content = path => { const f = r.files.find(x => x.path === path); assert.ok(f, path); return f.content; };
  const paths = new Set(r.files.map(f => f.path));
  const migration = content('apps/api/src/database/migrations/0001-initial-schema.generated.ts');
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /current_setting\('app\.tenant_id', true\)/);
  assert.match(migration, /tenant_isolation_/);
  // Global reference data (Tag is @tenancy(global)) gets no tenant policy.
  assert.doesNotMatch(migration, /tenant_isolation_tag\b/);
  for (const p of ['apps/api/src/tenancy/tenant.guard.generated.ts', 'apps/api/src/platform/platform.controller.generated.ts',
    'tests/generated/tenancy/tenant-isolation.test.ts', 'tests/generated/tenancy/row-level-security.test.ts', 'tests/generated/tenancy/platform-api.test.ts',
    'disaster-recovery/restore/restore-tenant.generated.sh', 'disaster-recovery/runbooks/tenant-restore.md',
    'tests/generated/disaster-recovery/tenant-restore.test.ts', 'tests/generated/disaster-recovery/point-in-time-recovery.test.ts',
    'tests/generated/security/keycloak.integration.test.ts', 'apps/api/src/tenancy/quotas.generated.ts',
    'disaster-recovery/export/export-tenant.generated.sh', 'disaster-recovery/runbooks/tenant-export.md', 'tests/generated/disaster-recovery/tenant-export.test.ts']) assert.ok(paths.has(p), p);
  // Quotas (P4): enforced in the create transaction of tenant-owned entities only; set through the platform API.
  assert.match(content('apps/api/src/modules/core/entities/product/services/product.service.generated.ts'), /await enforceQuota\(manager, RESOURCE, Product\);/);
  assert.doesNotMatch(content('apps/api/src/modules/core/entities/tag/services/tag.service.generated.ts'), /enforceQuota/);
  assert.match(content('apps/api/src/platform/platform.controller.generated.ts'), /@Put\(':id\/quotas'\)/);
  assert.match(content('disaster-recovery/export/export-tenant.generated.sh'), /EXPORT_AGE_RECIPIENT/);
  assert.match(content('apps/api/src/database/unit-of-work.generated.ts'), /set_config\('app\.tenant_id', \$1, true\)/);
  assert.match(content('.github/workflows/ci.generated.yml'), /npm run test:keycloak/);
  assert.match(content('disaster-recovery/restore/restore-tenant.generated.sh'), /RESTORE_CONFIRM/);
  // Single-tenant projects get none of it, but share the unit of work.
  const single = new Set(generateNest(demoStore().ir, demoStore().config, options).files.map(f => f.path));
  for (const p of ['apps/api/src/tenancy/tenant.guard.generated.ts', 'disaster-recovery/restore/restore-tenant.generated.sh', 'tests/generated/security/keycloak.integration.test.ts', 'apps/api/src/tenancy/quotas.generated.ts', 'disaster-recovery/export/export-tenant.generated.sh']) {
    assert.ok(!single.has(p), p);
  }
  assert.ok(single.has('apps/api/src/database/unit-of-work.generated.ts'));
});

test('schema tenancy (ADR 0022): search_path per transaction, provisioning, placement tests and schema restore', () => {
  const { ir, config: cfg } = fixture('schema-store');
  const r = generateNest(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const content = path => { const f = r.files.find(x => x.path === path); assert.ok(f, path); return f.content; };
  const paths = new Set(r.files.map(f => f.path));
  const uow = content('apps/api/src/database/unit-of-work.generated.ts');
  assert.match(uow, /set_config\('search_path', \$1, true\)/);
  assert.doesNotMatch(uow, /app\.tenant_id/);
  assert.match(uow, /return 't_' \+ tenantId\.replace\(\/-\/g, ''\);/);
  const migration = content('apps/api/src/database/migrations/0001-initial-schema.generated.ts');
  assert.doesNotMatch(migration, /ROW LEVEL SECURITY|current_tenant_id/);
  assert.match(migration, /provision_tenant_schema/);
  assert.match(content('apps/api/src/database/tenant-schemas.generated.ts'), /export async function inTenantSchemas/);
  assert.match(content('apps/api/src/platform/platform.service.generated.ts'), /SELECT provision_tenant_schema\(\$1\)/);
  assert.match(content('disaster-recovery/restore/restore-tenant.generated.sh'), /ALTER SCHEMA \\"\$staging\\" RENAME TO \\"\$schema\\"/);
  assert.match(content('infrastructure/docker/postgres-init.generated.sh'), /ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO app;/);
  assert.ok(paths.has('tests/generated/tenancy/tenant-schemas.test.ts') && !paths.has('tests/generated/tenancy/row-level-security.test.ts'));
  for (const p of ['tests/generated/tenancy/tenant-isolation.test.ts', 'tests/generated/tenancy/platform-api.test.ts', 'tests/generated/disaster-recovery/tenant-restore.test.ts']) assert.ok(paths.has(p), p);
  // Global (reference) entities are deleted with a plain DELETE: the rows pointing at them are in the tenant schemas.
  assert.match(content('apps/api/src/modules/core/entities/tag/services/tag.service.generated.ts'), /await manager\.delete\(Tag, \{ id: entity\.id \}\);/);
  // Shared tenancy keeps row-level security and none of the schema machinery.
  const shared = generateNest(fixture('tenant-store').ir, fixture('tenant-store').config, options).files;
  assert.ok(!shared.some(f => f.path === 'apps/api/src/database/tenant-schemas.generated.ts' || /provision_tenant_schema/.test(f.content)));
});

test('database tenancy (ADR 0023): tenant connection cache, tenant migrator, provisioner, tenant database backups and restore', () => {
  const { ir, config: cfg } = fixture('db-store');
  const r = generateNest(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const content = path => { const f = r.files.find(x => x.path === path); assert.ok(f, path); return f.content; };
  const paths = new Set(r.files.map(f => f.path));
  const uow = content('apps/api/src/database/unit-of-work.generated.ts');
  assert.match(uow, /\(await this\.tenants\.get\(tenantId\)\)\.transaction\(work\)/);
  assert.doesNotMatch(uow, /search_path|app\.tenant_id/);
  const migration = content('apps/api/src/database/migrations/0001-initial-schema.generated.ts');
  assert.match(migration, /static readonly tenantUp/);
  assert.doesNotMatch(migration, /ROW LEVEL SECURITY|provision_tenant_schema|inTenantSchemas/);
  // Tenant tables are created only by the tenant migrator, never in the control database.
  const up = migration.slice(migration.indexOf('async up('));
  assert.doesNotMatch(up, /CREATE TABLE "customer"/);
  assert.match(migration.slice(0, migration.indexOf('async up(')), /CREATE TABLE "customer"/);
  assert.match(content('apps/api/src/tenancy/tenant.guard.generated.ts'), /schema_version !== TENANT_SCHEMA_VERSION/);
  assert.match(content('apps/api/src/platform/platform.service.generated.ts'), /status: 'provisioning'/);
  assert.match(content('apps/api/src/database/tenant-migrator.generated.ts'), /REVOKE ALL ON DATABASE/);
  assert.match(content('apps/api/src/database/migrate.generated.ts'), /tenants\.migrate\(\)/);
  assert.match(content('infrastructure/docker/compose.generated.yaml'), /tenant-provisioner:/);
  assert.match(content('disaster-recovery/backup/backup.generated.sh'), /bundle\/tenants/);
  assert.match(content('disaster-recovery/restore/restore-tenant.generated.sh'), /ALTER DATABASE \\"\$staging\\" RENAME TO \\"\$db\\"/);
  assert.match(content('disaster-recovery/migrations/safe-migrate.generated.sh'), /RESTORE_TENANT_PREFIX="\$verify_prefix"/);
  assert.ok(paths.has('tests/generated/tenancy/tenant-databases.test.ts') && !paths.has('tests/generated/tenancy/tenant-schemas.test.ts') && !paths.has('tests/generated/tenancy/row-level-security.test.ts'));
  assert.match(content('apps/api/package.json'), /"tenants:migrate"/);
  // Other modes get none of it.
  const schema = generateNest(fixture('schema-store').ir, fixture('schema-store').config, options).files;
  assert.ok(!schema.some(f => f.path === 'apps/api/src/database/tenant-databases.generated.ts' || /tenantUp|RESTORE_TENANT_PREFIX/.test(f.content)));
});

for (const [name, selection] of [['demo-store', { mode: 'api' }], ['tenant-store', { mode: 'api', tenancy: 'shared' }], ['schema-store', { mode: 'api', tenancy: 'schema' }], ['db-store', { mode: 'api', tenancy: 'database' }], ['hybrid-store', { mode: 'api', tenancy: 'hybrid' }]]) test(`${name}: every generated file is in the planned stackfoundry-project-v1 layout`, () => {
  const { ir, config: cfg } = fixture(name);
  const files = generateNest(ir, cfg, options).files;
  const planned = new Map(planProjectLayout(selection).map(e => [e.path, e.ownership]));
  for (const f of files) {
    const generated = f.path.split('/').pop().includes('.generated') || f.path.startsWith('tests/generated/')
      || f.path.startsWith('deploy/helm/'); // Helm fixes the names; the whole chart belongs to the generator (ADR 0029)
    if (f.ownership === 'generated') assert.ok(generated, `${f.path} is generated but not named *.generated.*`);
    if (f.ownership === 'custom') assert.ok(!generated, `${f.path} is yours but named like a generated file`);
    if (planned.has(f.path)) assert.equal(planned.get(f.path), f.ownership, f.path);
  }
  const paths = new Set(files.map(f => f.path));
  for (const required of ['security/SECURITY.md', 'security/threat-model.md', 'disaster-recovery/dr-plan.md', 'disaster-recovery/backup/backup.generated.sh',
    'disaster-recovery/restore/restore-database.generated.sh', 'disaster-recovery/drills/restore-drill.generated.sh', 'apps/api/src/main.ts', '.github/workflows/ci.generated.yml']) {
    assert.ok(paths.has(required), required);
  }
  assert.ok(files.filter(f => f.path.endsWith('.sh')).every(f => f.executable === true));
});

test('security baseline and DR plan are always present, even on the standard level', () => {
  const ir = ok('a.jdl', 'entity Note { body String }');
  const files = generateNest(ir, config('security: { level: standard, acceptReducedSecurity: true }\n'), options).files;
  const text = path => files.find(f => f.path === path)?.content ?? '';
  assert.match(text('apps/api/src/security/guards/authentication.guard.generated.ts'), /IS_PUBLIC|isPublic/);
  assert.match(text('apps/api/src/app.module.generated.ts'), /SecurityModule/);
  assert.match(text('apps/api/src/security/security.module.generated.ts'), /APP_GUARD/);
  assert.match(text('disaster-recovery/backup/backup.generated.sh'), /age/);
  assert.match(text('disaster-recovery/dr-plan.md'), /RPO/);
  assert.match(text('apps/api/src/database/migrations/0001-initial-schema.generated.ts'), /audit_log/);
});

test('model errors are reported, not thrown', () => {
  assert.deepEqual(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: nextjs }\n'), []);
  assert.deepEqual(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: react }\n'), []);
  assert.match(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: angular, provider: crudforge }\n').join('\n'), /crudforge is not available yet.*#51/);
  assert.deepEqual(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: angular, provider: native }\n'), []);
  assert.match(errorsOf('entity A { name String }', 'auth: { mode: local }\n')[0], /local .* P4/);
  assert.deepEqual(errorsOf('entity A { name String }', 'tenancy: { mode: database }\n'), []);
  assert.deepEqual(errorsOf('entity A { name String }', 'tenancy: { mode: hybrid }\n'), [], 'hybrid tenancy (ADR 0058)');
  assert.match(errorsOf('@tenancy(global)\nentity G { name String }\nentity T { name String }\nrelationship ManyToOne { T{g} to G }', 'tenancy: { mode: hybrid }\n').join('\n'), /different databases/, 'dedicated tenant databases hold no global tables');
  // Database tenancy: no relationship or enum may span the control and tenant databases.
  assert.match(errorsOf('@tenancy(global)\nentity G { name String }\nentity T { name String }\nrelationship ManyToOne { T{g} to G }', 'tenancy: { mode: database }\n').join('\n'), /different databases/);
  assert.deepEqual(errorsOf('@tenancy(global)\nentity G { name String }\nentity T { name String }\nrelationship ManyToOne { T{g} to G }', 'tenancy: { mode: shared }\n'), []);
  assert.match(errorsOf('enum E { A, B }\n@tenancy(global)\nentity G { e E }\nentity T { e E }', 'tenancy: { mode: database }\n').join('\n'), /enum E: .*different databases/);
  assert.deepEqual(errorsOf('entity A { name String }', 'tenancy: { mode: shared, federation: true }\n'), [], 'federation is supported in shared tenancy (ADR 0053)');
  assert.deepEqual(errorsOf('@Federated\nentity A { code String unique }', 'tenancy: { mode: schema, federation: true }\n'), [], 'broadcasts work in every tenancy (ADR 0073)');
  assert.match(errorsOf('@Federated\nentity A { name String }', 'tenancy: { mode: schema, federation: true }\n').join('\n'), /A: @Federated has no effect with tenancy schema: .*no unique field/);
  assert.match(errorsOf('entity JobRun { name String }', 'jobs: true\n').join('\n'), /JobRun: table 'job_run' is reserved/);
  assert.deepEqual(errorsOf('entity A { name String }', 'tenancy: { mode: shared }\n'), []);
  assert.match(errorsOf('@tenancy(global)\nentity G { name String }\nentity T { name String }\nrelationship ManyToOne { G{t} to T }', 'tenancy: { mode: shared }\n').join('\n'), /global .*tenant/i);
  assert.match(errorsOf('entity A { tenantId String }', 'tenancy: { mode: shared }\n').join('\n'), /reserved/);
  assert.match(errorsOf('entity TenantMember { name String }').join('\n'), /reserved/);
  assert.match(errorsOf('entity A { name String }', 'backend: { language: golang, framework: gin-kratos, provider: go-duck }\n')[0], /nodejs\/nestjs\/native/);
  assert.match(errorsOf('entity A { constructor String }').join('\n'), /reserved/);
  assert.match(errorsOf('entity AuditService { name String }').join('\n'), /reserved/);
  assert.match(errorsOf('entity A { name String }\nentity AService { x String }').join('\n'), /collides/);
});

test('access policies from the config are checked at generation time (ADR 0021)', () => {
  const schema = 'entity Book { title String required, price BigDecimal, isbn String unique, @Version revision Integer }\nentity Shelf { name String }\nrelationship ManyToOne { Shelf{book(title)} to Book }';
  const pol = body => `security:\n  policies:\n${body}`;
  assert.deepEqual(errorsOf(schema, pol('    Book:\n      create: [ROLE_EDITOR, ROLE_ADMIN]\n      rows: owner\n      rowsBypass: [ROLE_AUDITOR]\n      fields:\n        price: { read: [ROLE_ADMIN, ROLE_EDITOR], write: [ROLE_ADMIN] }\n')), []);
  const errors = (body, s = schema, extra = '') => errorsOf(s, extra + pol(body)).join('\n');
  assert.match(errors('    Nope:\n      read: [ROLE_USER]\n'), /security\.policies\.Nope: there is no entity Nope/);
  assert.match(errors('    Book:\n      fields:\n        nope: { read: [ROLE_ADMIN] }\n'), /Book has no field nope/);
  assert.match(errors('    Shelf:\n      fields:\n        book: { read: [ROLE_ADMIN] }\n'), /relationship policies are not supported yet/);
  assert.match(errors('    Book:\n      fields:\n        price: { read: [ROLE_ADMIN], write: [ROLE_EDITOR] }\n'), /ROLE_EDITOR may write but not read/);
  assert.match(errors('    Book:\n      create: [ROLE_USER]\n      fields:\n        title: { write: [ROLE_ADMIN] }\n'), /title is required without a default, so everyone who may create Book must be able to write it \(missing: ROLE_USER\)/);
  assert.match(errors('    Book:\n      fields:\n        isbn: { read: [ROLE_ADMIN] }\n'), /unique field cannot be hidden/);
  assert.match(errors('    Book:\n      fields:\n        revision: { read: [ROLE_ADMIN] }\n'), /version field/);
  assert.match(errors('    Book:\n      fields:\n        title: { read: [ROLE_ADMIN] }\n'), /display field of Shelf\.book/);
  assert.match(errors('    Book:\n      rowsBypass: [ROLE_X]\n'), /only used with rows: owner/);
  const open = schema + '\nopen Book(read)';
  assert.match(errors('    Book:\n      read: [ROLE_USER]\n', open), /public by schema \(GDL open\), so it takes no roles/);
  assert.match(errors('    Book:\n      rows: owner\n', open), /owner rows need a signed-in caller/);
  assert.match(errors('    Book:\n      fields:\n        price: { read: [ROLE_ADMIN] }\n', open), /read is public, so a field policy could not hide price/);
  assert.match(errors('    Book:\n      update: [ROLE_USER]\n', 'readOnly Book\n' + schema.replace(/\nrelationship.*$/, '')), /does not expose update/);
  // Admin boundary: shared reference data is written only with the platform role.
  const global = '@tenancy(global)\nentity Tag { label String }';
  assert.match(errors('    Tag:\n      create: [ROLE_ADMIN]\n', global, 'tenancy: { mode: shared }\n'), /only ROLE_PLATFORM_ADMIN may change it/);
  assert.match(errors('    Tag:\n      rows: owner\n', global, 'tenancy: { mode: shared }\n'), /not available for global/);
  assert.deepEqual(errorsOf(global, 'tenancy: { mode: shared }\n' + pol('    Tag:\n      read: [ROLE_USER]\n')), []);
  // The config schema rejects malformed role names before the generator runs.
  assert.equal(parseConfig('configVersion: 1\nproject: { name: shop }\nsecurity:\n  policies:\n    Book:\n      read: [\'ROLE ADMIN\']\n', 'c.yaml').ok, false);
  assert.equal(parseConfig('configVersion: 1\nproject: { name: shop }\nsecurity:\n  policies:\n    Book:\n      read: []\n', 'c.yaml').ok, false);
  assert.equal(parseConfig('configVersion: 1\nproject: { name: shop }\nsecurity:\n  policies:\n    Book:\n      rows: mine\n', 'c.yaml').ok, false);
});

test('access policies shape the generated code: owner column, redaction, admin API and adversarial suite', () => {
  const { ir, config: cfg } = demoStore();
  const r = generateNest(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const file = path => r.files.find(f => f.path === path)?.content ?? assert.fail(`missing ${path}`);
  const entities = 'apps/api/src/modules/core/entities/';
  const policies = file('apps/api/src/security/policies/policies.generated.ts');
  assert.match(policies, /'product:create': \{ public: false, roles: \['ROLE_ADMIN', 'ROLE_EDITOR'\] \}/);
  assert.match(policies, /'product-order': \{ rows: 'owner', bypass: \['ROLE_ADMIN'\] \}/);
  assert.match(policies, /stock: \{ read: \['ROLE_ADMIN', 'ROLE_EDITOR'\], write: \['ROLE_ADMIN'\] \}/);
  assert.match(policies, /'admin:audit': \{ public: false, roles: \['ROLE_ADMIN'\] \}/);
  assert.match(file(`${entities}product-order/models/product-order.entity.generated.ts`), /name: 'owner_subject', type: 'varchar', length: 255, nullable: true, update: false/);
  assert.match(file(`${entities}product-order/repositories/product-order.repository.generated.ts`), /if \(owner !== undefined\) qb\.andWhere\('productOrder\.ownerSubject = :owner', \{ owner \}\);/);
  const service = file(`${entities}product/services/product.service.generated.ts`);
  assert.match(service, /redact\(toProductResponse\(entity\), hiddenFields\(POLICY_ENTITY/);
  assert.match(service, /policy\.fields\.ignored/);
  assert.match(file(`${entities}product/controllers/product.controller.generated.ts`), /parseListQuery\((?:query|rest), PRODUCT_LIST_SPEC, hiddenFields\(POLICY_ENTITY, currentRoles\(PRODUCT_PERMISSIONS\.read\)\)\)/);
  assert.match(file(`${entities}product/dto/product-response.dto.generated.ts`), /stock\?: number \| null;/);
  assert.doesNotMatch(file(`${entities}customer/services/customer.service.generated.ts`), /hiddenFields\(POLICY_ENTITY|currentRowOwner\(POLICY_ENTITY/, 'entities without policies are unchanged');
  assert.match(file('apps/api/src/security/policies/policies.controller.generated.ts'), /@Controller\('admin\/policies'\)/);
  assert.match(file('apps/api/src/audit/audit-history.controller.generated.ts'), /@RequirePermission\('admin:audit'\)/);
  const suite = file('tests/generated/security/policies.test.ts');
  assert.match(suite, /limits ProductOrder to its owner/);
  assert.match(suite, /hides Product\.stock from callers without ROLE_ADMIN or ROLE_EDITOR/);
  assert.match(suite, /simulates exactly what the API enforces/);
});

test('record tools (ADR 0069): personal fields must have something to become, and tools follow the model', () => {
  const build = (schema, policies) => buildModel(ok('m.jdl', schema), config(policies ? `security:\n  policies:\n    Person:\n      fields:\n${policies}` : ''), options);
  const person = 'entity Person { name String required, email String required unique pattern(/^[^@ ]+@[^@ ]+$/), code String required pattern(/^[A-Z]{2}$/), born LocalDate required, phone String }';
  const personal = name => `        ${name}: { personal: true }\n`;
  const good = build(person, personal('name') + personal('email') + personal('phone'));
  assert.deepEqual(good.errors, []);
  const fields = Object.fromEntries(good.model.entities[0].fields.map(f => [f.name, f.personal]));
  assert.deepEqual([fields.name, fields.email, fields.phone, fields.code], [{ suffix: '' }, { suffix: '@example.invalid' }, {}, undefined]);
  assert.match(build(person, personal('code')).errors.join('\n'), /Person\.fields\.code\.personal: .*no replacement text fits/);
  assert.match(build(person, personal('born')).errors.join('\n'), /born is required, so it cannot be emptied/);
  assert.match(build(person + '\nreadOnly Person', personal('phone')).errors.join('\n'), /only records that can be deleted can be anonymized/);
  assert.match(build(person, '        phone: {}\n').errors.join('\n'), /give read and\/or write roles, or personal: true/);

  const { ir, config: cfg } = demoStore();
  const r = generateNest(ir, cfg, options);
  assert.ok(r.ok, r.errors?.join('\n'));
  const controller = entity => r.files.find(f => f.path === `apps/api/src/modules/core/entities/${entity}/controllers/${entity}-tools.controller.generated.ts`).content;
  const routes = entity => [...controller(entity).matchAll(/@(Get|Post|Put|Patch)\('([^']+)'\)/g)].map(m => `${m[1]} ${m[2]}`);
  assert.deepEqual(routes('customer'), ['Get export', 'Get autocomplete', 'Get check-unique', 'Post :id/clone', 'Get :id/impact', 'Post :id/anonymize', 'Get trends', 'Get pivot', 'Patch bulk', 'Put bulk']);
  assert.deepEqual(routes('country'), ['Get export', 'Get autocomplete', 'Get pivot'], 'a read-only entity has only the reading tools');
  // Reports and bulk changes (ADR 0070): a state is an enum field or a flag of an entity feature.
  assert.ok(routes('product-order').includes('Post bulk-transition'));
  assert.ok(routes('article').includes('Post bulk-transition'));
  assert.match(r.files.find(f => f.path.endsWith('dto/bulk-country.dto.generated.ts')).content, /cannot be changed/);
  assert.ok(routes('article').includes('Get :id/timeline'));
  assert.doesNotMatch(controller('customer'), /@Public/);
  const contract = r.files.find(f => f.path === 'packages/contracts/openapi/openapi.generated.yaml').content;
  for (const id of ['exportCustomer', 'anonymizeCustomer', 'timelineArticle', 'trendsProductOrder', 'pivotProduct', 'updateManyCustomer', 'replaceManyCustomer', 'transitionProductOrder']) assert.ok(contract.includes(`operationId: ${id}\n`), id);
  assert.match(r.files.find(f => f.path === 'disaster-recovery/runbooks/full-restore.md').content, /Repeat those requests before users return/);
});

test('dependencies come from imports and the version catalog only', () => {
  assert.equal(packageOf('@nestjs/core'), '@nestjs/core');
  assert.equal(packageOf('@nestjs/common/decorators'), '@nestjs/common');
  assert.equal(packageOf('typeorm/browser'), 'typeorm');
  assert.equal(packageOf('./local.js'), undefined);
  assert.equal(packageOf('node:crypto'), undefined);
  assert.deepEqual(importsOf("import { A } from '@nestjs/common';\nimport type { B } from 'typeorm';\nexport * from './x.js';\nimport 'reflect-metadata';\nconst m = await import('jose');"),
    ['@nestjs/common', 'typeorm', 'reflect-metadata', 'jose']);
  const deps = deriveDependencies([{ path: 'apps/api/src/a.ts', content: "import { Controller } from '@nestjs/common';" }]);
  assert.equal(deps.dependencies['@nestjs/common'], CATALOG['@nestjs/common']);
  assert.throws(() => deriveDependencies([{ path: 'apps/api/src/a.ts', content: "import x from 'left-pad';" }]), /missing from the version catalog: left-pad/);
  for (const [name, version] of Object.entries(CATALOG)) assert.match(version, /^\d+\.\d+\.\d+$/, `${name} must be pinned exactly`);
});

test('a required field with a strict pattern still gets example values (contract tests run, imports stay used)', () => {
  const r = buildModel(ok('m.jdl', 'entity Book { isbn String required unique pattern(/^[0-9]{13}$/), code String required pattern(/^[A-Z]{2}-\\d{4}$/) }'), config(), options);
  assert.deepEqual(r.errors, []);
  const book = r.model.entities.find(e => e.name === 'Book');
  assert.equal(book.exampleBlocker, undefined);
  for (const f of book.fields.filter(x => x.name === 'isbn' || x.name === 'code')) {
    const re = new RegExp(f.name === 'isbn' ? '^[0-9]{13}$' : '^[A-Z]{2}-\\d{4}$');
    assert.ok(f.examples.length >= 2, f.name);
    for (const ex of f.examples) assert.match(JSON.parse(ex.replace(/^'|'$/g, '"')), re);
  }
});
