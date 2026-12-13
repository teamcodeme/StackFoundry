import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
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
/** Loads a generator fixture: demo-store (single tenant, JWT) or tenant-store (shared tenancy, Keycloak). */
function fixture(name) {
  const base = new URL(`../fixtures/generator/${name}/`, import.meta.url);
  const parsed = parseConfig(read('config/stackfoundry.config.yaml', base), 'stackfoundry.config.yaml');
  const compiled = compile([{ file: 'jdl/store.jdl', source: read('jdl/store.jdl', base) }, { file: 'gdl/content.gdl', source: read('gdl/content.gdl', base) }]);
  assert.ok(parsed.ok && compiled.ok);
  return { ir: compiled.ir, config: parsed.config };
}
const demoStore = () => fixture('demo-store');
const errorsOf = (schema, extra = '') => buildModel(ok('m.jdl', schema), config(extra), options).errors;

for (const name of ['demo-store', 'tenant-store']) {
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
    'tests/generated/security/keycloak.integration.test.ts']) assert.ok(paths.has(p), p);
  assert.match(content('apps/api/src/database/unit-of-work.generated.ts'), /set_config\('app\.tenant_id', \$1, true\)/);
  assert.match(content('.github/workflows/ci.generated.yml'), /npm run test:keycloak/);
  assert.match(content('disaster-recovery/restore/restore-tenant.generated.sh'), /RESTORE_CONFIRM/);
  // Single-tenant projects get none of it, but share the unit of work.
  const single = new Set(generateNest(demoStore().ir, demoStore().config, options).files.map(f => f.path));
  for (const p of ['apps/api/src/tenancy/tenant.guard.generated.ts', 'disaster-recovery/restore/restore-tenant.generated.sh', 'tests/generated/security/keycloak.integration.test.ts']) {
    assert.ok(!single.has(p), p);
  }
  assert.ok(single.has('apps/api/src/database/unit-of-work.generated.ts'));
});

for (const [name, selection] of [['demo-store', { mode: 'api' }], ['tenant-store', { mode: 'api', tenancy: 'shared' }]]) test(`${name}: every generated file is in the planned stackfoundry-project-v1 layout`, () => {
  const { ir, config: cfg } = fixture(name);
  const files = generateNest(ir, cfg, options).files;
  const planned = new Map(planProjectLayout(selection).map(e => [e.path, e.ownership]));
  for (const f of files) {
    const generated = f.path.split('/').pop().includes('.generated') || f.path.startsWith('tests/generated/');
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
  assert.match(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: nextjs }\n')[0], /nextjs is not generated yet \(P4 follow-up\)/);
  assert.deepEqual(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: react }\n'), []);
  assert.match(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: angular, provider: crudforge }\n').join('\n'), /crudforge is not available yet.*#51/);
  assert.deepEqual(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: angular, provider: native }\n'), []);
  assert.match(errorsOf('entity A { name String }', 'auth: { mode: local }\n')[0], /local .* P4/);
  assert.match(errorsOf('entity A { name String }', 'tenancy: { mode: schema }\n')[0], /tenancy.mode schema .*P4/);
  assert.match(errorsOf('entity A { name String }', 'tenancy: { mode: shared, federation: true }\n').join('\n'), /federation .*P5/);
  assert.deepEqual(errorsOf('entity A { name String }', 'tenancy: { mode: shared }\n'), []);
  assert.match(errorsOf('@tenancy(global)\nentity G { name String }\nentity T { name String }\nrelationship ManyToOne { G{t} to T }', 'tenancy: { mode: shared }\n').join('\n'), /global .*tenant/i);
  assert.match(errorsOf('entity A { tenantId String }', 'tenancy: { mode: shared }\n').join('\n'), /reserved/);
  assert.match(errorsOf('entity TenantMember { name String }').join('\n'), /reserved/);
  assert.match(errorsOf('entity A { name String }', 'backend: { language: golang, framework: gin-kratos, provider: go-duck }\n')[0], /nodejs\/nestjs\/native/);
  assert.match(errorsOf('entity A { constructor String }').join('\n'), /reserved/);
  assert.match(errorsOf('entity AuditService { name String }').join('\n'), /reserved/);
  assert.match(errorsOf('entity A { name String }\nentity AService { x String }').join('\n'), /collides/);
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
