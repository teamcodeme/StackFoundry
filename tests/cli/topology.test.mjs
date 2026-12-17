// Gateway topologies (P5, ADR 0028): one NestJS project per service under services/<service>/, the gateway and the
// workflows at the root, one plan/apply for all of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const fixture = new URL('../fixtures/generator/micro-store/', import.meta.url);
const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-topo-'));
  cpSync(fixture, dir, { recursive: true });
  return dir;
}

test('topology: generates the gateway, one project per service, and changes nothing the second time', () => {
  const dir = project();
  try {
    const first = cli(dir, 'generate');
    assert.equal(first.exitCode, 0, first.stderr);
    assert.match(first.stdout, /^Generated \. \(gateway \+ 2 NestJS services, stackfoundry-project-v1\)/);
    for (const f of [
      'apps/gateway/Dockerfile.generated', 'apps/gateway/nginx/gateway.generated.conf.template', 'infrastructure/docker/compose.generated.yaml',
      'infrastructure/docker/topology.generated.sh', 'tests/generated/gateway/smoke.generated.sh', 'docs/topology.generated.md',
      '.github/workflows/gateway.generated.yml', '.github/workflows/catalog-ci.generated.yml', '.github/workflows/orders-dr-drill.generated.yml',
      '.stackfoundry/manifest.json',
    ]) assert.ok(existsSync(at(dir, f)), f);
    for (const s of ['catalog', 'orders']) {
      for (const f of ['apps/api/src/main.ts', 'security/SECURITY.md', 'disaster-recovery/dr-plan.md', '.stackfoundry/manifest.json', '.stackfoundry/snapshots/schema.json']) {
        assert.ok(existsSync(at(dir, `services/${s}/${f}`)), `${s}/${f}`);
      }
      // Workflows run from the repository root, so none stay inside the service.
      assert.equal(existsSync(at(dir, `services/${s}/.github`)), false);
    }
    // Each service has only its own entities.
    assert.ok(existsSync(at(dir, 'services/catalog/apps/api/src/modules/core/entities/product')));
    assert.equal(existsSync(at(dir, 'services/catalog/apps/api/src/modules/core/entities/purchase-order')), false);
    assert.ok(existsSync(at(dir, 'services/orders/apps/api/src/modules/core/entities/order-line')));
    assert.doesNotMatch(read(dir, 'services/orders/.stackfoundry/snapshots/ir.json'), /"Product"/);

    const again = cli(dir, 'generate');
    assert.equal(again.exitCode, 0, again.stderr);
    assert.match(again.stdout, /Nothing changed\./);
    assert.doesNotMatch(again.stdout, / [1-9]\d* (created|updated|merged)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: routes, edge network and service workflows', () => {
  const dir = project();
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const nginx = read(dir, 'apps/gateway/nginx/gateway.generated.conf.template');
    for (const [r, s] of [['categories', 'CATALOG'], ['products', 'CATALOG'], ['order-lines', 'ORDERS'], ['purchase-orders', 'ORDERS']]) {
      assert.match(nginx, new RegExp(`location ~ \\^/api/${r}\\(/\\|\\$\\) \\{[^}]*set \\$up_\\w+ \\$\\{${s}_UPSTREAM\\};`), r);
    }
    assert.match(nginx, /return 404 '\{"type":"about:blank"/);
    assert.match(nginx, /resolver \$\{GATEWAY_RESOLVER\}/);
    const compose = read(dir, 'services/catalog/infrastructure/docker/compose.generated.yaml');
    assert.match(compose, /aliases: \[catalog-api\]/);
    assert.match(compose, /name: micro-store-edge\n    external: true/);
    assert.doesNotMatch(compose, /127\.0\.0\.1:(3000|5432)/, 'services publish no host ports');
    assert.match(read(dir, 'infrastructure/docker/compose.generated.yaml'), /name: micro-store-edge/);
    const ci = read(dir, '.github/workflows/catalog-ci.generated.yml');
    assert.match(ci, /^name: catalog CI$/m);
    assert.match(ci, /defaults:\n  run:\n    working-directory: services\/catalog\n/);
    assert.match(ci, /group: catalog-ci-/);
    assert.match(read(dir, 'services/orders/.env.example'), /OIDC_ISSUER_URL=http:\/\/localhost:8080\/realms\/micro-store/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: unsupported combinations are refused before anything is written', () => {
  const dir = project();
  try {
    const cfg = at(dir, 'config/stackfoundry.config.yaml');
    const original = readFileSync(cfg, 'utf8');
    writeFileSync(cfg, original.replace('mode: keycloak', 'mode: jwt'));
    const jwt = cli(dir, 'generate');
    assert.equal(jwt.exitCode, 1);
    assert.match(jwt.stderr, /needs auth.mode keycloak or oidc/);
    writeFileSync(cfg, `${original}tenancy:\n  mode: shared\n`);
    const shared = cli(dir, 'generate');
    assert.equal(shared.exitCode, 1);
    assert.match(shared.stderr, /tenancy.mode single/);
    assert.equal(existsSync(at(dir, 'services')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('topology: a plan saved for all services applies only while every part is unchanged', () => {
  const dir = project();
  try {
    const plan = cli(dir, 'plan', '--save', 'plan.json');
    assert.equal(plan.exitCode, 0, plan.stderr);
    assert.match(plan.stdout, /Plan for service catalog \(services\/catalog\)/);
    writeFileSync(at(dir, 'jdl/store.jdl'), read(dir, 'jdl/store.jdl').replace('stock Integer required min(0)', 'stock Integer required min(0)\n  weight Float'));
    const stale = cli(dir, 'apply', '--plan', 'plan.json');
    assert.equal(stale.exitCode, 1);
    assert.match(stale.stderr, /stale/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
