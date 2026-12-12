import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { compile, parseConfig } from '../../packages/core/compiler/dist/index.js';
import { planProjectLayout, sha256 } from '../../packages/core/generator-core/dist/index.js';
import { CATALOG, buildModel, deriveDependencies, generateNest, importsOf, packageOf } from '../../packages/generators/nest/dist/index.js';
import { ok } from '../helpers/compiler.mjs';

const demo = new URL('../fixtures/generator/demo-store/', import.meta.url);
const goldenFile = new URL('../fixtures/golden/nest/demo-store.files.json', import.meta.url);
const read = path => readFileSync(new URL(path, demo), 'utf8');
const options = { generatorVersion: '0.0.0' };

function config(extra = '') {
  const r = parseConfig(`configVersion: 1\nproject: { name: shop }\n${extra}`, 'c.yaml');
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.config;
}
function demoStore() {
  const parsed = parseConfig(read('config/stackfoundry.config.yaml'), 'stackfoundry.config.yaml');
  const compiled = compile([{ file: 'jdl/store.jdl', source: read('jdl/store.jdl') }, { file: 'gdl/content.gdl', source: read('gdl/content.gdl') }]);
  assert.ok(parsed.ok && compiled.ok);
  return { ir: compiled.ir, config: parsed.config };
}
const errorsOf = (schema, extra = '') => buildModel(ok('m.jdl', schema), config(extra), options).errors;

test('demo-store output matches the golden file list and hashes', () => {
  const { ir, config: cfg } = demoStore();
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

test('every generated file is in the planned stackfoundry-project-v1 layout', () => {
  const { ir, config: cfg } = demoStore();
  const files = generateNest(ir, cfg, options).files;
  const planned = new Map(planProjectLayout({ mode: 'api' }).map(e => [e.path, e.ownership]));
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
  assert.deepEqual(errorsOf('entity A { name String }', 'mode: fullstack\nfrontend: { framework: react }\n'), ['fullstack mode is planned for P4; set mode: api']);
  assert.match(errorsOf('entity A { name String }', 'auth: { mode: local }\n')[0], /local .* P4/);
  assert.match(errorsOf('entity A { name String }', 'tenancy: { mode: shared }\n')[0], /tenancy.mode shared/);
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
