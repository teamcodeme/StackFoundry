import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const demo = new URL('../fixtures/generator/demo-store/', import.meta.url);
const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
const edit = (dir, path, fn) => writeFileSync(at(dir, path), fn(read(dir, path)));
const MIGRATIONS = 'apps/api/src/database/migrations/';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-regen-'));
  cpSync(demo, dir, { recursive: true });
  const first = cli(dir, 'generate');
  assert.equal(first.exitCode, 0, first.stderr);
  return dir;
}
const withProject = fn => () => { const dir = project(); try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); } };

test('regeneration: a schema change becomes a new immutable migration; destructive steps wait for approval', withProject(dir => {
  edit(dir, 'jdl/store.jdl', s => s.replace('  weight Double\n', '').replace('  phone String\n', '  phone String\n  nickname String\n'));
  const plan = cli(dir, 'plan');
  assert.equal(plan.exitCode, 0, plan.stderr);
  assert.match(plan.stdout, /Database migration 0002-schema-update\.generated\.ts \(2 step\(s\)\):/);
  assert.match(plan.stdout, /\[safe\] add-column:Customer\.nickname/);
  assert.match(plan.stdout, /\[destructive\] drop-column:Product\.weight: .*needs --approve drop-column:Product\.weight/);
  assert.match(plan.stdout, /breaking +Product: field weight is removed/);

  const blocked = cli(dir, 'generate', '--approve', 'drop-column:Product.weight');
  assert.equal(blocked.exitCode, 1);
  assert.match(blocked.stderr, /Nothing was written: the plan is blocked/);
  assert.match(blocked.stderr, /needs --approve breaking-api:Product\.weight\.removed/);
  assert.ok(!existsSync(at(dir, MIGRATIONS + '0002-schema-update.generated.ts')));

  const applied = cli(dir, 'generate', '--approve', 'destructive', '--approve', 'breaking-api');
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.match(applied.stdout, /New migration apps\/api\/src\/database\/migrations\/0002-schema-update\.generated\.ts/);
  const migration = read(dir, MIGRATIONS + '0002-schema-update.generated.ts');
  assert.match(migration, /ALTER TABLE "customer" ADD COLUMN "nickname" varchar\(255\)/);
  assert.match(migration, /ALTER TABLE "store_product" DROP COLUMN "weight"/);
  assert.match(read(dir, MIGRATIONS + 'index.generated.ts'), /export const MIGRATIONS = \[InitialSchema1000000000001, SchemaUpdate1000000000002\];/);
  const log = JSON.parse(read(dir, '.stackfoundry/changelog/0002.json'));
  assert.deepEqual(log.approvals, ['drop-column:Product.weight', 'breaking-api:Product.weight.removed', 'breaking-api:Product.weight.filters']);
  assert.equal(log.migration.file, MIGRATIONS + '0002-schema-update.generated.ts');

  assert.match(cli(dir, 'generate').stdout, /Nothing changed\.$/m, 'regenerating the same schema is a no-op');
  edit(dir, MIGRATIONS + '0001-initial-schema.generated.ts', s => s + '// tweak\n');
  const tampered = cli(dir, 'generate', '--force');
  assert.equal(tampered.exitCode, 1);
  assert.match(tampered.stderr, /0001-initial-schema\.generated\.ts: applied migrations are immutable but this one was edited/);
}));

test('regeneration: plan --save, then apply --plan refuses a stale plan', withProject(dir => {
  edit(dir, 'jdl/store.jdl', s => s.replace('  phone String\n', '  phone String\n  nickname String\n'));
  const saved = cli(dir, 'plan', '--save', 'plan.json');
  assert.equal(saved.exitCode, 0, saved.stderr);
  assert.match(saved.stdout, /Plan saved to plan\.json/);
  edit(dir, 'jdl/store.jdl', s => s.replace('  nickname String\n', '  nickname String\n  vip Boolean\n'));
  const stale = cli(dir, 'apply', '--plan', 'plan.json');
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stderr, /the saved plan is stale/);
  assert.equal(cli(dir, 'plan', '--save', 'plan.json').exitCode, 0);
  const ok = cli(dir, 'apply', '--plan', 'plan.json');
  assert.equal(ok.exitCode, 0, ok.stderr);
  assert.match(read(dir, MIGRATIONS + '0002-schema-update.generated.ts'), /"vip" boolean/);
  assert.equal(cli(dir, 'apply', '--plan', 'plan.json', '--force').exitCode, 2, '--force comes from the saved plan');
}));

test('regeneration: weakening security is refused unless the config accepts it', withProject(dir => {
  const config = 'config/stackfoundry.config.yaml';
  edit(dir, config, s => s.replace('      - https://shop.example.com\n', '      - https://shop.example.com\n      - https://partner.example.com\n'));
  const refused = cli(dir, 'generate');
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /weaker +corsOrigins: \["https:\/\/shop\.example\.com"\] -> \["https:\/\/partner\.example\.com","https:\/\/shop\.example\.com"\]  \(blocked\)/);
  assert.match(refused.stderr, /StackFoundry never lowers a security setting silently/);
  edit(dir, config, s => s.replace('security:\n', 'security:\n  acceptReducedSecurity: true\n'));
  const accepted = cli(dir, 'generate');
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.match(accepted.stdout, /accepted by security\.acceptReducedSecurity/);
  const log = JSON.parse(read(dir, '.stackfoundry/changelog/0002.json'));
  assert.equal(log.securityAccepted, true);
  assert.equal(log.security[0].setting, 'corsOrigins');
  // Strengthening needs nothing.
  edit(dir, config, s => s.replace('      - https://partner.example.com\n', '').replace('  acceptReducedSecurity: true\n', ''));
  const stronger = cli(dir, 'generate');
  assert.equal(stronger.exitCode, 0, stronger.stderr);
  assert.match(stronger.stdout, /stronger +corsOrigins/);
}));

test('regeneration: wider access needs --approve access; owner rows add a migration (ADR 0021)', withProject(dir => {
  const config = 'config/stackfoundry.config.yaml';
  // Wider: ROLE_USER may now update products, and stock is no longer hidden from ROLE_USER.
  edit(dir, config, s => s.replace('      update: [ROLE_EDITOR, ROLE_ADMIN]\n', '      update: [ROLE_EDITOR, ROLE_ADMIN, ROLE_USER]\n')
    .replace('        stock: { read: [ROLE_EDITOR, ROLE_ADMIN], write: [ROLE_ADMIN] }\n', '        stock: { write: [ROLE_ADMIN] }\n')
    .replace('      read: [ROLE_EDITOR, ROLE_ADMIN]\n', '      read: [ROLE_EDITOR, ROLE_ADMIN]\n      rows: owner\n'));
  const blocked = cli(dir, 'generate');
  assert.equal(blocked.exitCode, 1);
  assert.match(blocked.stderr, /weaker +access\.product:update: \["ROLE_ADMIN","ROLE_EDITOR"\] -> \["ROLE_ADMIN","ROLE_EDITOR","ROLE_USER"\]  \(wider access: needs --approve access:product:update or --approve access\)/);
  assert.match(blocked.stderr, /weaker +access\.fields\.product\.stock/);
  assert.match(blocked.stderr, /stronger +access\.rows\.customer: "all" -> \{"rows":"owner","bypass":\["ROLE_ADMIN"\]\}/);
  assert.doesNotMatch(blocked.stderr, /acceptReducedSecurity/, 'granting access is approved, not accepted as reduced security');
  const applied = cli(dir, 'generate', '--approve', 'access');
  assert.equal(applied.exitCode, 0, applied.stderr);
  const migration = read(dir, MIGRATIONS + '0002-schema-update.generated.ts');
  assert.match(migration, /ALTER TABLE "customer" ADD COLUMN "owner_subject" varchar\(255\)/);
  assert.match(migration, /CREATE INDEX "ix_customer_owner_subject"/);
  assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'product:update': \{ public: false, roles: \['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_USER'\] \}/);
  const log = JSON.parse(read(dir, '.stackfoundry/changelog/0002.json'));
  assert.ok(log.approvals.includes('access:product:update'));
  // Narrowing needs nothing.
  edit(dir, config, s => s.replace('      update: [ROLE_EDITOR, ROLE_ADMIN, ROLE_USER]\n', '      update: [ROLE_ADMIN]\n'));
  const narrower = cli(dir, 'generate');
  assert.equal(narrower.exitCode, 0, narrower.stderr);
  assert.match(narrower.stdout, /stronger +access\.product:update/);
}));

test('regeneration: your edits to shared files are 3-way merged; conflicts show the hunks', withProject(dir => {
  const plan = 'disaster-recovery/dr-plan.md';
  edit(dir, plan, s => s.replace('## Targets\n', '## Targets\n\nReviewed by the platform team.\n'));
  edit(dir, 'config/stackfoundry.config.yaml', s => s.replace('  restoreDrill: weekly\n', '  restoreDrill: weekly\n  rpo: 30m\n'));
  const merged = cli(dir, 'generate');
  assert.equal(merged.exitCode, 0, merged.stderr);
  assert.match(merged.stdout, /[1-9]\d* merged/);
  assert.match(read(dir, plan), /Reviewed by the platform team\./);
  assert.match(read(dir, plan), /\| standard \| 30m \|/);
  // Now both sides change the same line.
  edit(dir, plan, s => s.replace(/^(\| standard \|.*)$/m, '$1 <!-- mine -->'));
  edit(dir, 'config/stackfoundry.config.yaml', s => s.replace('  rpo: 30m\n', '  rpo: 30m\n  rto: 2h\n'));
  const conflict = cli(dir, 'generate', '--diff');
  assert.equal(conflict.exitCode, 1);
  assert.match(conflict.stderr, /dr-plan\.md: your edits and the regenerated file change the same lines \(1 region\(s\)\)/);
  assert.match(conflict.stderr, /yours +\| \| standard \| 30m \| 4h .*<!-- mine -->/);
  assert.match(conflict.stderr, /regenerated +\| \| standard \| 30m \| 2h/);
  const forced = cli(dir, 'generate', '--force');
  assert.equal(forced.exitCode, 0, forced.stderr);
  assert.match(forced.stdout, /Your overwritten versions are in \.stackfoundry\/backups\/0003\//);
  assert.match(read(dir, '.stackfoundry/backups/0003/' + plan), /<!-- mine -->/);
  assert.ok(readdirSync(at(dir, '.stackfoundry/baselines')).length > 0);
}));

test('regeneration: removing an entity deletes its untouched files and keeps your edited ones', withProject(dir => {
  const service = 'apps/api/src/modules/core/entities/country/services/country.service.ts';
  edit(dir, service, s => s + '// my business rule\n');
  edit(dir, 'jdl/store.jdl', s => s.replace(/entity Country \{\n(.*\n)*?\}\n/, '').replace('  Customer{country(name)} to Country\n', '').replace('readOnly Country\n', ''));
  const plan = cli(dir, 'plan');
  assert.equal(plan.exitCode, 0, plan.stderr);
  assert.match(plan.stdout, /\[destructive\] drop-table:Country/);
  assert.match(plan.stdout, /\[destructive\] drop-column:Customer\.country/);
  const r = cli(dir, 'generate', '--approve', 'destructive', '--approve', 'breaking-api');
  assert.equal(r.exitCode, 0, r.stderr);
  assert.ok(!existsSync(at(dir, 'apps/api/src/modules/core/entities/country/models/country.entity.generated.ts')));
  assert.ok(!existsSync(at(dir, 'apps/api/src/modules/core/entities/country/country.module.ts')), 'untouched scaffold goes too');
  assert.ok(!existsSync(at(dir, 'apps/api/src/modules/core/entities/country/models')), 'directories left empty go too');
  assert.ok(existsSync(at(dir, 'apps/api/src/modules/core/entities/country/services')), 'a directory with your file stays');
  assert.match(read(dir, service), /my business rule/);
  assert.match(r.stderr, /Left in place: apps\/api\/src\/modules\/core\/entities\/country\/services\/country\.service\.ts \(you edited it/);
}));

test('regeneration: projects generated before P3 (manifest v1) upgrade in place', withProject(dir => {
  // Turn the project into what Phase 2 wrote: manifest v1 without baselines, no schema/contract/security/history snapshots.
  const manifest = JSON.parse(read(dir, '.stackfoundry/manifest.json'));
  manifest.manifestVersion = 1;
  for (const e of Object.values(manifest.files)) { delete e.baseline; delete e.immutable; delete e.scaffolded; }
  for (const p of ['schema', 'contract', 'security', 'migrations']) { delete manifest.files[`.stackfoundry/snapshots/${p}.json`]; unlinkSync(at(dir, `.stackfoundry/snapshots/${p}.json`)); }
  writeFileSync(at(dir, '.stackfoundry/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  rmSync(at(dir, '.stackfoundry/baselines'), { recursive: true });
  edit(dir, 'jdl/store.jdl', s => s.replace('  phone String\n', '  phone String\n  nickname String\n'));
  const r = cli(dir, 'generate');
  assert.equal(r.exitCode, 0, r.stderr);
  assert.match(read(dir, MIGRATIONS + '0002-schema-update.generated.ts'), /ADD COLUMN "nickname"/);
  assert.equal(JSON.parse(read(dir, '.stackfoundry/manifest.json')).manifestVersion, 2);
  assert.ok(existsSync(at(dir, '.stackfoundry/snapshots/schema.json')));
}));

test('regeneration: --rename turns drop + add into a rename; unknown names are refused', withProject(dir => {
  edit(dir, 'jdl/store.jdl', s => s.replace('  phone String\n', '  mobile String\n'));
  const hint = cli(dir, 'plan');
  assert.match(hint.stdout, /hint: Customer\.phone is dropped and Customer\.mobile is added with the same type: if it is a rename, rerun with --rename Customer\.phone=mobile/);
  const r = cli(dir, 'generate', '--rename', 'Customer.phone=mobile', '--approve', 'breaking-api');
  assert.equal(r.exitCode, 0, r.stderr);
  assert.match(read(dir, MIGRATIONS + '0002-schema-update.generated.ts'), /ALTER TABLE "customer" RENAME COLUMN "phone" TO "mobile"/);
  edit(dir, 'jdl/store.jdl', s => s.replace('  mobile String\n', '  cell String\n'));
  const bad = cli(dir, 'plan', '--rename', 'Customer.nope=cell');
  assert.equal(bad.exitCode, 1);
  assert.match(bad.stderr, /--rename Customer\.nope=cell: Customer\.nope is not in the previous schema snapshot/);
  assert.equal(cli(dir, 'plan', '--rename', 'not a rename').exitCode, 2);
}));

test('regeneration: @Delete becomes a reviewed removal plan, never an automatic purge', withProject(dir => {
  edit(dir, 'gdl/content.gdl', s => s.replace('entity Announcement {', '@Delete entity Announcement {'));
  const plan = cli(dir, 'plan');
  assert.equal(plan.exitCode, 0, plan.stderr);
  assert.match(plan.stdout, /Marked @Delete: Announcement leaves the model/);
  assert.match(plan.stdout, /\[destructive\] drop-table:Announcement: .*needs --approve drop-table:Announcement/);
  assert.equal(cli(dir, 'generate').exitCode, 1, 'nothing is removed without approval');
  assert.ok(existsSync(at(dir, 'apps/api/src/modules/core/entities/announcement/models/announcement.entity.generated.ts')));
  const r = cli(dir, 'generate', '--approve', 'drop-table:Announcement', '--approve', 'breaking-api');
  assert.equal(r.exitCode, 0, r.stderr);
  assert.ok(!existsSync(at(dir, 'apps/api/src/modules/core/entities/announcement/models/announcement.entity.generated.ts')));
  assert.match(read(dir, MIGRATIONS + '0002-schema-update.generated.ts'), /DROP TABLE "announcement"/);
}));

for (const fixture of ['demo-store', 'tenant-store', 'schema-store', 'db-store', 'hybrid-store']) {
  test(`regeneration fixture ${fixture}: the CI plan applies with exactly its flags`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-regen-'));
    try {
      cpSync(new URL(`../fixtures/generator/${fixture}/`, import.meta.url), dir, { recursive: true });
      assert.equal(cli(dir, 'generate').exitCode, 0);
      cpSync(new URL(`../fixtures/regeneration/${fixture}/store.jdl`, import.meta.url), at(dir, 'jdl/store.jdl'));
      const flags = readFileSync(new URL(`../fixtures/regeneration/${fixture}/flags`, import.meta.url), 'utf8').trim().split(/\s+/);
      assert.equal(cli(dir, 'generate').exitCode, 1, 'without its flags the plan is blocked');
      const r = cli(dir, 'generate', ...flags, '--format', 'json');
      assert.equal(r.exitCode, 0, r.stdout);
      const body = JSON.parse(r.stdout);
      assert.equal(body.migration.file, MIGRATIONS + '0002-schema-update.generated.ts');
      assert.ok(body.approvals.every(a => a.approved));
      assert.deepEqual(body.unusedApprovals, []);
      if (fixture === 'tenant-store') assert.ok(body.migration.steps.some(s => s.id === 'rename-table:Category') && body.migration.steps.some(s => s.id === 'enable-rls:Review'));
      if (fixture === 'schema-store') {
        // Schema tenancy (ADR 0022): table changes run in every tenant schema; the provisioning function follows them.
        const migration = read(dir, MIGRATIONS + '0002-schema-update.generated.ts');
        assert.match(migration, /await inTenantSchemas\(queryRunner, \[\n\s+`ALTER TABLE "product_category" RENAME TO "category"`/);
        assert.match(migration, /CREATE OR REPLACE FUNCTION "provision_tenant_schema"/);
        assert.ok(!body.migration.steps.some(s => s.id.startsWith('enable-rls:')));
      }
      if (fixture === 'db-store') {
        // Database tenancy (ADR 0023): the table changes are tenantUp, applied by the tenant migrator; the control
        // database gets none of them.
        const migration = read(dir, MIGRATIONS + '0002-schema-update.generated.ts');
        const tenantUp = migration.slice(migration.indexOf('static readonly tenantUp'), migration.indexOf('static readonly tenantDown'));
        assert.match(tenantUp, /`ALTER TABLE "product_category" RENAME TO "category"`/);
        assert.match(tenantUp, /`CREATE TABLE "review"/);
        assert.match(migration, /async up\(_queryRunner: QueryRunner\)/);
        assert.doesNotMatch(migration, /inTenantSchemas|provision_tenant_schema/);
      }
      if (fixture === 'hybrid-store') {
        // Hybrid tenancy (ADR 0058): the pool gets every change (up), dedicated tenant databases the tenant part
        // (tenantUp), row-level security included.
        const migration = read(dir, MIGRATIONS + '0002-schema-update.generated.ts');
        const tenantUp = migration.slice(migration.indexOf('static readonly tenantUp'), migration.indexOf('static readonly tenantDown'));
        const up = migration.slice(migration.indexOf('async up('), migration.indexOf('async down('));
        for (const part of [tenantUp, up]) {
          assert.match(part, /`ALTER TABLE "product_category" RENAME TO "category"`/);
          assert.match(part, /CREATE TABLE "review"/);
          assert.match(part, /CREATE POLICY "tenant_isolation_review"/);
        }
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
