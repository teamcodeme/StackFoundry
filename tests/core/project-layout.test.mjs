import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKEND_PROFILES, FRONTEND_TARGETS, MERGE_ZONE_MARKERS, PROJECT_LAYOUT_VERSION, planEntityLayout, planProjectLayout,
} from '../../packages/core/generator-core/dist/index.js';

const api = { mode: 'api' };
const full = frontend => ({ mode: 'fullstack', frontend });
const crudforge = { mode: 'fullstack', frontend: 'angular', frontendGenerator: 'crudforge' };
const selections = [
  api, crudforge, ...FRONTEND_TARGETS.map(full),
  ...BACKEND_PROFILES.map(backend => ({ mode: 'api', backend })),
  ...BACKEND_PROFILES.map(backend => ({ mode: 'fullstack', frontend: 'react', backend })),
];
const paths = selection => planProjectLayout(selection).map(x => x.path);
const owner = (selection, path) => planProjectLayout(selection).find(x => x.path === path)?.ownership;

const SECURITY_AND_DR = [
  'security/SECURITY.md', 'security/baseline.generated.yaml', 'security/policies/access-policies.generated.yaml',
  'security/threat-model.md', 'security/runbooks/key-rotation.md', 'security/runbooks/incident-response.md',
  'disaster-recovery/dr-plan.md', 'disaster-recovery/backup/backup-policy.generated.yaml',
  'disaster-recovery/backup/backup.generated.sh', 'disaster-recovery/restore/restore-full.generated.sh',
  'disaster-recovery/restore/restore-database.generated.sh', 'disaster-recovery/drills/restore-drill.generated.sh',
  'disaster-recovery/runbooks/full-restore.md', 'disaster-recovery/runbooks/ransomware-response.md',
  'tests/generated/security/', 'tests/generated/disaster-recovery/',
  '.github/workflows/security.generated.yml', '.github/workflows/dr-drill.generated.yml',
];

test('version and merge-zone markers are stable', () => {
  assert.equal(PROJECT_LAYOUT_VERSION, 'stackfoundry-project-v1');
  assert.deepEqual([...MERGE_ZONE_MARKERS.custom], ['stackfoundry-custom-start', 'stackfoundry-custom-end']);
  assert.deepEqual([...MERGE_ZONE_MARKERS.routes], ['stackfoundry-routes-start', 'stackfoundry-routes-end']);
});

test('every selection gets the security baseline and the disaster recovery plan', () => {
  for (const selection of selections) {
    const planned = paths(selection);
    for (const path of SECURITY_AND_DR) assert(planned.includes(path), JSON.stringify(selection) + ' misses ' + path);
  }
});

test('paths are relative, portable, unique and deterministic', () => {
  for (const selection of selections) {
    const plan = planProjectLayout(selection);
    assert.deepEqual(plan, planProjectLayout(selection));
    assert.equal(new Set(plan.map(x => x.path)).size, plan.length);
    for (const { path } of plan) {
      assert(!path.startsWith('/') && !path.includes('\\') && !path.split('/').includes('..'), path);
    }
  }
});

test('ownership follows the generated/custom/shared conventions', () => {
  for (const selection of selections) {
    for (const { path, ownership } of planProjectLayout(selection)) {
      const name = path.endsWith('/') ? path : path.slice(path.lastIndexOf('/') + 1);
      // A Java file has the name of its class; its first line says whose it is (ADR 0100).
      if (ownership === 'generated') assert(name.includes('.generated') || name.endsWith('.java') || path.startsWith('tests/generated/') || path.endsWith('/'), path);
      if (ownership === 'custom' || ownership === 'shared') assert(!name.includes('.generated'), path);
      if (ownership === 'state') assert(path.startsWith('.stackfoundry/'), path);
      if (path.startsWith('.stackfoundry/')) assert.equal(ownership, 'state', path);
      if (path.startsWith('tests/custom/')) assert.equal(ownership, 'custom', path);
    }
  }
  assert.equal(owner(api, 'config/stackfoundry.config.yaml'), 'custom');
  assert.equal(owner(api, 'disaster-recovery/dr-plan.md'), 'shared');
});

test('API-only has no frontend; each native frontend has its own app shell', () => {
  assert(paths(api).every(p => !p.startsWith('apps/web')));
  assert(paths(full('angular')).includes('apps/web/src/app/app.routes.ts'));
  assert(paths(full('react')).includes('apps/web/src/app/routes.tsx'));
  assert(paths(full('nextjs')).includes('apps/web/src/proxy.ts'));
  assert(paths(full('nextjs')).includes('apps/web/src/views/home.generated.tsx'), 'src/pages is the Next.js Pages Router');
  assert(!paths(full('nextjs')).some(p => p.startsWith('apps/web/src/pages/') || p.startsWith('apps/web/nginx/')));
  for (const frontend of FRONTEND_TARGETS) assert.equal(owner(full(frontend), 'apps/web/Dockerfile.generated'), 'generated');
});

test('CRUDForge owns apps/web; StackFoundry only plans its config', () => {
  const plan = planProjectLayout(crudforge);
  assert.equal(owner(crudforge, 'apps/web/'), 'external-provider');
  assert.equal(owner(crudforge, 'config/crudforge.config.yml'), 'shared');
  assert(plan.filter(x => x.path.startsWith('apps/web/')).length === 1);
});

test('backend roots follow the provider: native NestJS, Go or Java layout, external tree, or reserved', () => {
  for (const backend of BACKEND_PROFILES) {
    const planned = planProjectLayout({ mode: 'api', backend }).filter(x => x.path.startsWith('apps/api/'));
    if (backend.provider !== 'native') assert.deepEqual(planned, [{ path: 'apps/api/', ownership: 'external-provider' }]);
    else if (backend.language === 'nodejs') assert(planned.some(x => x.path === 'apps/api/src/app.module.generated.ts'));
    else if (backend.language === 'golang') {
      assert(planned.some(x => x.path === 'apps/api/cmd/api/main.go'));
      assert(planned.every(x => !x.path.endsWith('.ts')));
    } else if (backend.language === 'java') {
      assert(planned.some(x => x.path === 'apps/api/src/main/java/app/api/Application.java'));
      assert(planned.every(x => !x.path.endsWith('.ts')));
    } else assert.deepEqual(planned, []);
  }
});

test('project and entity layouts never collide', () => {
  for (const selection of selections) {
    const all = [...planProjectLayout(selection), ...planEntityLayout('finance', 'invoice', selection)].map(x => x.path);
    assert.equal(new Set(all).size, all.length);
    const trees = planProjectLayout(selection).filter(x => x.ownership === 'external-provider').map(x => x.path);
    for (const tree of trees) assert(all.filter(p => p.startsWith(tree)).length === 1, tree + ' must be owned by its provider only');
  }
});

test('invalid selections are rejected like the entity planner', () => {
  for (const selection of [{ mode: 'fullstack' }, full('vue'), { mode: 'api', frontend: 'angular' }, { ...full('react'), frontendGenerator: 'crudforge' }]) {
    assert.throws(() => planProjectLayout(selection));
  }
});

test('shared tenancy adds the tenancy, platform and tenant-restore paths; single tenancy does not', () => {
  const shared = paths({ mode: 'api', tenancy: 'shared' });
  const single = paths({ mode: 'api', tenancy: 'single' });
  assert.deepEqual(single, paths(api));
  for (const p of ['apps/api/src/tenancy/tenant.guard.generated.ts', 'apps/api/src/platform/platform.controller.generated.ts',
    'tests/generated/tenancy/', 'disaster-recovery/restore/restore-tenant.generated.sh', 'disaster-recovery/runbooks/tenant-restore.md']) {
    assert.ok(shared.includes(p), p);
    assert.ok(!single.includes(p), p);
  }
  assert.equal(owner({ mode: 'api', tenancy: 'shared' }, 'disaster-recovery/runbooks/tenant-restore.md'), 'shared');
  assert.ok(single.includes('apps/api/src/database/unit-of-work.generated.ts'));
  const schema = paths({ mode: 'api', tenancy: 'schema' });
  assert.ok(schema.includes('apps/api/src/database/tenant-schemas.generated.ts') && schema.includes('apps/api/src/tenancy/tenant.guard.generated.ts'));
  assert.ok(!shared.includes('apps/api/src/database/tenant-schemas.generated.ts'));
  const database = paths({ mode: 'api', tenancy: 'database' });
  for (const p of ['apps/api/src/database/tenant-databases.generated.ts', 'apps/api/src/database/tenant-migrator.generated.ts', 'apps/api/src/database/tenants.generated.ts', 'apps/api/src/tenancy/tenant.guard.generated.ts']) assert.ok(database.includes(p), p);
  assert.ok(!database.includes('apps/api/src/database/tenant-schemas.generated.ts') && !schema.includes('apps/api/src/database/tenant-databases.generated.ts'));
  // Hybrid (ADR 0058): shared-tenancy paths plus the dedicated-database tooling.
  const hybrid = paths({ mode: 'api', tenancy: 'hybrid' });
  for (const p of ['apps/api/src/database/tenant-databases.generated.ts', 'apps/api/src/database/tenant-migrator.generated.ts', 'apps/api/src/tenancy/tenant.guard.generated.ts']) assert.ok(hybrid.includes(p), p);
  assert.throws(() => planProjectLayout({ mode: 'api', tenancy: 'pooled' }), /tenancy/);
});
