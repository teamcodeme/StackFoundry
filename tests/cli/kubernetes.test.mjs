// Kubernetes (P5, ADR 0029): a hardened Helm chart for single applications and gateway topologies, a namespace with
// Pod Security "restricted", a kind setup with throwaway databases and checks, and a CI workflow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';
import { parseConfig } from '../../packages/core/compiler/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-k8s-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  return dir;
}
/** helm is optional locally; CI runs the real chart checks and the kind deploy (job generated-kubernetes). */
const helm = (() => { try { execFileSync('helm', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const render = (dir, chart, ...set) => execFileSync('helm', ['template', 'x', at(dir, chart), '-n', 'x', '--kube-version', '1.33.0', '--set', 'global.imageTag=ci', ...set.flatMap(s => ['--set', s])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const FILES = [
  'Chart.yaml', 'values.yaml', 'templates/_helpers.tpl', 'templates/workloads.yaml', 'templates/migrations.yaml',
  'templates/network-policies.yaml', 'templates/external-secrets.yaml', 'templates/ingress.yaml', 'templates/gateway-access.yaml',
];

test('kubernetes: a single full-stack app gets a hardened chart, the namespace, kind setup, workflow and guide', () => {
  const dir = project('kube-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    for (const f of FILES) assert.ok(existsSync(at(dir, `deploy/helm/kube-store/${f}`)), f);
    for (const f of ['deploy/kubernetes/namespace.generated.yaml', 'deploy/kind/kind-config.generated.yaml', 'deploy/kind/databases.generated.yaml',
      'deploy/kind/up.generated.sh', '.github/workflows/kubernetes.generated.yml', 'docs/kubernetes.generated.md']) assert.ok(existsSync(at(dir, f)), f);
    assert.ok(statSync(at(dir, 'deploy/kind/up.generated.sh')).mode & 0o100, 'kind script is executable');
    assert.match(read(dir, 'deploy/kubernetes/namespace.generated.yaml'), /pod-security\.kubernetes\.io\/enforce: restricted/);

    const values = read(dir, 'deploy/helm/kube-store/values.yaml');
    // web is the entry; the api is reached only by web; the api reaches its database and its cache.
    assert.match(values, /\n  api:\n    role: api\n/);
    assert.match(values, /\n  web:\n    role: web\n/);
    assert.match(values, /callers:\n      - web\n/);
    assert.match(values, /upstreams:\n      - env: API_UPSTREAM\n        component: api\n        port: 3000/);
    assert.match(values, /"stackfoundry\.io\/database": kube-store/);
    assert.match(values, /"stackfoundry\.io\/cache": api/);
    assert.match(values, /api-secrets: DATABASE_URL, JWT_SECRET, CACHE_URL, CACHE_ENCRYPTION_KEY/);
    assert.match(values, /api-migrate-secrets: DATABASE_URL \(schema owner role/);
    // No secret values in values.yaml, ever.
    assert.doesNotMatch(values, /(PASSWORD|SECRET|KEY)\s*:/);

    const workloads = read(dir, 'deploy/helm/kube-store/templates/workloads.yaml');
    for (const rule of ['automountServiceAccountToken: false', 'runAsNonRoot: true', 'readOnlyRootFilesystem: true', 'allowPrivilegeEscalation: false', 'drop: [ALL]', 'type: RuntimeDefault']) {
      assert.ok(workloads.includes(rule) || read(dir, 'deploy/helm/kube-store/templates/_helpers.tpl').includes(rule), rule);
    }
    assert.match(read(dir, 'deploy/helm/kube-store/templates/network-policies.yaml'), /podSelector: \{\}\n  policyTypes: \[Ingress, Egress\]/);
    assert.match(read(dir, 'deploy/helm/kube-store/templates/migrations.yaml'), /helm\.sh\/hook: pre-install,pre-upgrade/);

    const kind = read(dir, 'deploy/kind/up.generated.sh');
    // Helm 4 can stop waiting while a pod is still starting, so kubectl decides when the release is up.
    assert.doesNotMatch(kind, /^ +--wait/m);
    assert.match(kind, /--timeout 6m\n  # [^\n]+\n  kubectl -n "\$NS" rollout status deploy -l "app\.kubernetes\.io\/instance=\$RELEASE" --timeout=6m\n  check\n/);
    assert.match(kind, /CACHE_TLS_EXEMPT_PRIVATE_NETWORK=true/);
    assert.match(kind, /pods outside the release are denied/);
    assert.match(kind, /web cannot reach the database/);

    const again = cli(dir, 'generate');
    assert.equal(again.exitCode, 0, again.stderr);
    assert.match(again.stdout, /Nothing changed\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [language, name, memory, migrate, settings] of [
  ['Go', 'go-kube-store', '512Mi', ['/app/api', 'migrate'], 'apps/api/internal/platform/config'],
  ['Java', 'java-kube-store', '768Mi', ['java', '-jar', '/app/api.jar', 'migrate'], 'apps/api/src/main/java/javakubestore/api/platform/config'],
]) test(`kubernetes: a ${language} service gets the same chart, with the user and the commands of its own image`, () => {
  const dir = project(name);
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const chart = `deploy/helm/${name}`;
    for (const f of FILES) assert.ok(existsSync(at(dir, `${chart}/${f}`)), f);

    // The chart runs the image as the user that the image was built for.
    const values = read(dir, `${chart}/values.yaml`);
    const user = /^USER (\d+):\d+$/m.exec(read(dir, 'apps/api/Dockerfile.generated'))[1];
    assert.match(values, new RegExp(`\\n    uid: ${user}\\n`));
    assert.match(values, new RegExp(`\\n +limits:\\n +memory: "${memory}"\\n`));
    const command = /migrateCommand:\n((?: +- \S+\n)+)/.exec(values)[1].match(/[^\s"]+(?="?\n)/g);
    assert.deepEqual(command, migrate);
    // Every plain setting of the chart is one that the service reads.
    const config = execFileSync('grep', ['-rhoE', '"[A-Z][A-Z0-9_]+"', at(dir, settings)], { encoding: 'utf8' });
    const env = /\n    env:\n((?: {6}\S.*\n)+)/.exec(values)[1].match(/[A-Z][A-Z0-9_]+(?=:)/g);
    assert.ok(env.includes('GRPC_ENABLED') && env.includes('METRICS_PORT'), env.join());
    for (const name of env) assert.ok(config.includes(`"${name}"`), `${name} is not read by the service`);
    assert.match(cli(dir, 'generate').stdout, /Nothing changed\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kubernetes: a gateway topology gets one chart at the root, none inside the services', () => {
  const dir = project('micro-store');
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const values = read(dir, 'deploy/helm/micro-store/values.yaml');
    for (const c of ['gateway', 'catalog-api', 'orders-api']) assert.match(values, new RegExp(`\\n  ${c}:\\n    role: `), c);
    assert.match(values, /- env: CATALOG_UPSTREAM\n        component: catalog-api/);
    assert.match(values, /GATEWAY_RESOLVER: kube-dns\.kube-system\.svc\.cluster\.local/);
    assert.match(values, /dockerfile|image: micro-store\/catalog-api/);
    for (const s of ['catalog', 'orders']) assert.equal(existsSync(at(dir, `services/${s}/deploy`)), false, `services/${s}/deploy`);
    const kind = read(dir, 'deploy/kind/up.generated.sh');
    assert.match(kind, /build catalog-api micro-store\/catalog-api services\/catalog\/apps\/api\/Dockerfile\.generated services\/catalog/);
    assert.match(kind, /GATEWAY_URL="\$URL" bash tests\/generated\/gateway\/smoke\.generated\.sh/);
    assert.match(kind, /gateway cannot reach the database/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kubernetes: external secret stores need Kubernetes; high security on Kubernetes needs a secret store', () => {
  const cfg = extra => parseConfig(`configVersion: 1\nproject:\n  name: x\n${extra}`, 'stackfoundry.config.yaml');
  const vaultOnDocker = cfg('security:\n  secrets:\n    provider: vault\n');
  assert.equal(vaultOnDocker.ok, false);
  assert.match(JSON.stringify(vaultOnDocker.diagnostics), /delivered through Kubernetes/);
  const envOnK8s = cfg('deployment:\n  kubernetes: true\n');
  assert.equal(envOnK8s.ok, false);
  assert.match(JSON.stringify(envOnK8s.diagnostics), /needs a secret store/);
  const ok = cfg('deployment:\n  kubernetes: true\nsecurity:\n  secrets:\n    provider: vault\n');
  assert.ok(ok.ok, JSON.stringify(ok.diagnostics));
});

test('kubernetes: a JDL kubernetes deployment alone is refused with a hint to switch it on in the config', () => {
  const dir = project('micro-store');
  try {
    const config = read(dir, 'config/stackfoundry.config.yaml').replace('  kubernetes: true\n', '  kubernetes: false\n').replace(/  secrets:\n    provider: kubernetes\n/, '');
    writeFileSync(at(dir, 'config/stackfoundry.config.yaml'), config);
    const jdl = at(dir, 'jdl/store.jdl');
    writeFileSync(jdl, readFileSync(jdl, 'utf8').replace('deploymentType docker-compose', 'deploymentType kubernetes'));
    const out = cli(dir, 'generate');
    assert.notEqual(out.exitCode, 0);
    assert.match(out.stderr, /set deployment\.kubernetes: true/);
    assert.equal(existsSync(at(dir, 'deploy')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kubernetes: the chart renders and refuses unsafe settings', { skip: helm ? false : 'helm is not installed' }, () => {
  const dir = project('micro-store');
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const chart = 'deploy/helm/micro-store';
    const out = render(dir, chart);
    assert.match(out, /kind: NetworkPolicy\nmetadata:\n  name: x-default-deny/);
    assert.match(out, /value: "http:\/\/catalog-api\.x\.svc\.cluster\.local:3000"/);
    assert.match(out, /helm\.sh\/hook: pre-install,pre-upgrade/);
    assert.doesNotMatch(out, /kind: ExternalSecret/);
    assert.throws(() => render(dir, chart, 'global.imageTag=latest'), /latest is refused/);
    assert.throws(() => render(dir, chart, 'ingress.enabled=true', 'ingress.host=a.example.com'), /HTTPS only/);
    assert.match(render(dir, chart, 'ingress.enabled=true', 'ingress.host=a.example.com', 'ingress.tlsSecretName=tls'), /kind: Ingress[\s\S]*name: gateway/);
    // Secret managers through the External Secrets Operator; the migration secret exists before the hook Job.
    assert.throws(() => render(dir, chart, 'secrets.externalSecrets.enabled=true'), /storeName is required/);
    const es = render(dir, chart, 'secrets.externalSecrets.enabled=true', 'secrets.externalSecrets.storeName=vault');
    assert.match(es, /kind: ExternalSecret\nmetadata:\n  name: catalog-api-secrets/);
    assert.match(es, /name: catalog-api-migrate-secrets[\s\S]*?helm\.sh\/hook-weight: "-10"/);
    assert.match(es, /key: micro-store\/catalog-api-migrate-secrets/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kubernetes: the chart makes, upgrades and moves databases of tenants with the program of the language', () => {
  for (const [name, command] of [['hybrid-store', ['node', 'dist/database/tenants.generated.js']], ['go-hybrid-store', ['/app/api', 'tenants']]]) {
    const dir = project(name);
    try {
      assert.equal(cli(dir, 'generate').exitCode, 0);
      const [, items] = /\n    tenantsCommand:\n((?: {6}- .*\n)+)/.exec(read(dir, `deploy/helm/${name}/values.yaml`));
      assert.deepEqual(items.trim().split(/\s*\n\s*/).map(x => x.slice(2).replaceAll('"', '')), command);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('kubernetes: hybrid tenancy gets a suspended template for tenant moves, other modes do not', () => {
  const dir = project('hybrid-store');
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    assert.match(read(dir, 'deploy/helm/hybrid-store/values.yaml'), /\n    tenantProvisioner: false\n    tenantMoves: true\n/);
    assert.match(read(dir, 'deploy/helm/hybrid-store/templates/migrations.yaml'), /kind: CronJob[\s\S]*suspend: true[\s\S]*backoffLimit: 0/);
    assert.ok(statSync(at(dir, 'deploy/kubernetes/move-tenant.generated.sh')).mode & 0o100, 'the script is executable');
    assert.match(read(dir, 'deploy/kind/cluster-loss-drill.generated.sh'), /DATABASES="hybrid-store:hybrid_store:hybrid"/);
    assert.ok(existsSync(at(dir, 'disaster-recovery/runbooks/tenant-move.md')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const other = project('kube-store');
  try {
    assert.equal(cli(other, 'generate').exitCode, 0);
    assert.doesNotMatch(read(other, 'deploy/helm/kube-store/values.yaml'), /tenantMoves/);
    assert.equal(existsSync(at(other, 'deploy/kubernetes/move-tenant.generated.sh')), false);
  } finally { rmSync(other, { recursive: true, force: true }); }
});
