// Scheduled jobs (P5, ADR 0071): the generated runner, its API and contract, and what a project may choose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const read = (dir, path) => readFileSync(join(dir, path), 'utf8');

/** Generates a copy of a fixture and hands it to `check`. */
function generated(name, check, edit = text => text) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-jobs-'));
  const config = join(dir, 'config/stackfoundry.config.yaml');
  try {
    cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
    check(dir, cli(dir, 'generate'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('jobs: one tenancy has them under /api/admin, without a word about tenants', () => {
  generated('demo-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.doesNotMatch(read(dir, 'apps/api/src/jobs/job-runner.generated.ts'), /tenant/i);
    assert.doesNotMatch(read(dir, 'apps/api/src/jobs/job.types.generated.ts'), /tenant/i);
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'admin:jobs': \{ public: false, roles: \['ROLE_ADMIN'\] \}/);
    const contract = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
    for (const path of ['/api/admin/jobs', '/api/admin/jobs/{name}/runs', '/api/admin/jobs/{name}/run', '/api/jobs/run-due']) assert.ok(contract.includes(`"${path}":`), path);
    assert.match(read(dir, 'apps/api/package.json'), /"croner": "\d+\.\d+\.\d+"/);
    assert.match(read(dir, 'infrastructure/monitoring/alerts.generated.yaml'), /alert: DemoStoreJobFailed/);
    assert.match(read(dir, 'disaster-recovery/runbooks/scheduled-jobs.md'), /JOBS_SCHEDULER=false/);
  });
});

test('jobs: with tenants they need the platform role, and Cloud Run keeps an instance for them', () => {
  generated('tenant-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'platform:jobs': \{ public: false, roles: \['ROLE_PLATFORM_ADMIN'\] \}/);
    assert.match(read(dir, 'apps/api/src/jobs/jobs.controller.generated.ts'), /@TenantScope\('none'\)\n@Controller\('platform\/jobs'\)/);
    assert.match(read(dir, 'infrastructure/serverless/service.generated.yaml'), /minScale: '1'/);
  });
  // The tenant's own database is used only at the version of this build.
  generated('hybrid-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(read(dir, 'apps/api/src/jobs/job-runner.generated.ts'), /row\.placement === 'dedicated' && row\.schema_version === TENANT_SCHEMA_VERSION/);
  });
});

test('jobs: your definitions survive the next generation', () => {
  generated('demo-store', dir => {
    const file = join(dir, 'apps/api/src/jobs/jobs.ts');
    writeFileSync(file, '// mine\n' + readFileSync(file, 'utf8'));
    assert.equal(cli(dir, 'generate').exitCode, 0);
    assert.match(readFileSync(file, 'utf8'), /^\/\/ mine\n/);
  });
});

test('jobs: off by default, and refused on Lambda', () => {
  generated('demo-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(existsSync(join(dir, 'apps/api/src/jobs')), false);
    assert.doesNotMatch(read(dir, 'packages/contracts/openapi/openapi.generated.yaml'), /jobs/);
  }, text => text.replace('jobs: true\n', ''));
  generated('schema-store', (_dir, r) => {
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /a job may run longer than a request to Lambda/);
  }, text => text + 'jobs: true\n');
});
