// Access rules at runtime (P5, ADR 0072): where they are managed, what the contract says, and what a project may choose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');
const OPTION = '  accessRules: true\n';

/** Generates a copy of a fixture and hands it to `check`. */
function generated(name, check, edit = text => text) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-access-rules-'));
  const config = join(dir, 'config/stackfoundry.config.yaml');
  try {
    cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
    writeFileSync(config, edit(readFileSync(config, 'utf8')));
    check(dir, run(['generate'], '0.0.0', { cwd: dir }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('access rules: one tenancy manages them under /api/admin, without a word about tenants', () => {
  generated('demo-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    const policies = 'apps/api/src/security/policies/';
    for (const file of ['access-rules.generated.ts', 'access-rules.service.generated.ts', 'access-rules.controller.generated.ts']) assert.doesNotMatch(read(dir, policies + file), /tenant/i, file);
    assert.match(read(dir, policies + 'policies.generated.ts'), /'admin:access-rules': \{ public: false, roles: \['ROLE_ADMIN'\] \}/);
    const contract = read(dir, 'packages/contracts/openapi/openapi.generated.yaml');
    for (const path of ['/api/admin/access-rules', '/api/admin/access-rules/{id}']) assert.ok(contract.includes(`"${path}":`), path);
    assert.match(read(dir, 'disaster-recovery/runbooks/access-rules.md'), /the deny rules first/);
  });
});

test('access rules: with tenants they belong to the platform role', () => {
  generated('tenant-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    const policies = read(dir, 'apps/api/src/security/policies/policies.generated.ts');
    assert.match(policies, /'platform:access-rules': \{ public: false, roles: \['ROLE_PLATFORM_ADMIN'\] \}/);
    assert.match(policies, /PLATFORM_PERMISSIONS[^\n]*'platform:access-rules'/);
    assert.match(read(dir, 'apps/api/src/security/policies/access-rules.controller.generated.ts'), /@TenantScope\('none'\)\n@Controller\('platform\/access-rules'\)/);
  });
});

test('access rules: every way in reads them before it decides', () => {
  generated('demo-store', dir => {
    for (const file of ['security/guards/authorization.guard.generated.ts', 'grpc/grpc.server.generated.ts']) {
      const text = read(dir, 'apps/api/src/' + file);
      const fresh = text.indexOf('.fresh()');
      assert.ok(fresh > 0 && fresh < text.indexOf('isAllowed(currentRoles('), file);
    }
  });
});

test('access rules: off by default, and not without the audit log', () => {
  generated('demo-store', (dir, r) => {
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(existsSync(join(dir, 'apps/api/src/security/policies/access-rules.generated.ts')), false);
    assert.doesNotMatch(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /rule/i);
    assert.doesNotMatch(read(dir, 'packages/contracts/openapi/openapi.generated.yaml'), /access-rules/);
  }, text => text.replace(OPTION, ''));
  generated('demo-store', (_dir, r) => {
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /they need the audit log/);
  }, text => text.replace(OPTION, OPTION + '  level: standard\n  acceptReducedSecurity: true\n  auditLog: false\n'));
});
