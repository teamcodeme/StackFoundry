// Usage metering (P5, ADR 0055): batched request counters per hour, tenant, caller and route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-metering-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const config = dir => at(dir, 'config/stackfoundry.config.yaml');

test('metering: counters, reports for admins and the platform, contract and migration', () => {
  const dir = project('tenant-store');
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const meter = read(dir, 'apps/api/src/observability/usage-meter.generated.ts');
    assert.match(meter, /ON CONFLICT \(period_start, tenant_id, subject, route\) DO UPDATE SET/);
    assert.match(meter, /context\?\.tenant\?\.id \?\? '00000000-0000-0000-0000-000000000000'/, 'only a verified tenant is charged');
    assert.match(meter, /const MAX_COUNTERS = 10_000;/);
    const bootstrap = read(dir, 'apps/api/src/bootstrap/bootstrap.generated.ts');
    assert.match(bootstrap, /if \(!route\?\.startsWith\('\/api\/health\/'\)\) meter\.record\(`\$\{request\.method\} \$\{route \?\? 'unmatched'\}`/);
    const controller = read(dir, 'apps/api/src/observability/usage.controller.generated.ts');
    assert.match(controller, /@RequirePermission\('admin:usage'\)/);
    assert.match(controller, /@TenantScope\('none'\)\n@Controller\('platform\/usage'\)/);
    assert.match(controller, /@RequirePermission\('platform:usage'\)/);
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'platform:usage': \{ public: false, roles: \['ROLE_PLATFORM_ADMIN'\] \}/);
    const contract = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
    assert.match(contract, /\/api\/admin\/usage/);
    assert.match(contract, /\/api\/platform\/usage/);
    assert.match(contract, /UsageReport:/);
    assert.match(read(dir, '.env.example'), /^METERING_ENABLED=true$/m);
    assert.match(read(dir, 'apps/api/src/database/migrations/0001-initial-schema.generated.ts'), /CREATE TABLE "usage_counter"/);
    assert.ok(existsSync(at(dir, 'tests/generated/usage/usage.test.ts')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('metering: off by default, single tenancy has no platform report, refused on Lambda', () => {
  const off = project('demo-store');
  try {
    assert.equal(cli(off, 'generate').exitCode, 0);
    assert.equal(existsSync(at(off, 'apps/api/src/observability/usage-meter.generated.ts')), false);
  } finally { rmSync(off, { recursive: true, force: true }); }
  const single = project('demo-store', d => writeFileSync(config(d), readFileSync(config(d), 'utf8').replace(/observability:\n/, 'observability:\n  metering: true\n')));
  try {
    const r = cli(single, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const controller = read(single, 'apps/api/src/observability/usage.controller.generated.ts');
    assert.doesNotMatch(controller, /platform\/usage/);
    assert.match(read(single, 'apps/api/src/observability/usage-meter.generated.ts'), /ON CONFLICT \(period_start, subject, route\)/);
  } finally { rmSync(single, { recursive: true, force: true }); }
  const lambda = project('schema-store', d => writeFileSync(config(d), readFileSync(config(d), 'utf8') + 'observability:\n  metering: true\n'));
  try {
    const r = cli(lambda, 'generate');
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /usage counts are batched in memory/);
  } finally { rmSync(lambda, { recursive: true, force: true }); }
});
