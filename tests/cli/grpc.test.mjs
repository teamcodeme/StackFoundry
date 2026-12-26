// Read-only gRPC (P5, ADR 0037): a second listener over the entity services, with field numbers that never change,
// and gRPC-Web for browsers on the HTTP port (ADR 0051).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-grpc-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const config = dir => at(dir, 'config/stackfoundry.config.yaml');
const PROTO = 'packages/contracts/proto/api.generated.proto';
const numbers = proto => Object.fromEntries([...proto.matchAll(/^ {2}(?:optional |repeated )?\w+ (\w+) = (\d+);$/gm)].map(m => [m[1], m[2]]));

test('grpc: the contract, the guarded listener, and field numbers that survive new fields', () => {
  const dir = project('demo-store');
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const proto = read(dir, PROTO);
    assert.match(proto, /^syntax = "proto3";$/m);
    assert.match(proto, /service DemoStoreReadService \{\n {2}rpc GetAnnouncement\(GetAnnouncementRequest\) returns \(Announcement\);\n {2}rpc ListAnnouncements\(ListAnnouncementsRequest\) returns \(AnnouncementPage\);/);
    assert.doesNotMatch(proto, /rpc (Create|Update|Delete)/);
    const server = read(dir, 'apps/api/src/grpc/grpc.server.generated.ts');
    assert.match(server, /ListProducts: this\.unary\('product:read'/);
    assert.match(server, /TokenVerifier/);
    assert.match(server, /addService\(healthDefinition\[HEALTH_SERVICE\]/, 'standard health service');
    assert.match(read(dir, 'apps/api/src/grpc/grpc.definition.generated.ts'), /"HealthCheckRequest"/);
    assert.match(server, /'grpc\.max_receive_message_length': 65536/);
    // gRPC-Web (ADR 0051): same handlers on the HTTP port, off unless GRPC_WEB_ENABLED.
    assert.match(server, /scope\.post\('\/api\/grpc-web\/:service\/:method'/);
    assert.match(server, /if \(this\.config\.grpc\.webEnabled\) this\.mountGrpcWeb\(\);/);
    assert.match(server, /bodyLimit: 65_536/);
    assert.match(read(dir, 'apps/api/src/config/configuration.generated.ts'), /webEnabled: bool\(env, 'GRPC_WEB_ENABLED', false\)/);
    assert.match(read(dir, '.env.example'), /^GRPC_WEB_ENABLED=false$/m);
    assert.match(read(dir, 'apps/api/src/bootstrap/bootstrap.generated.ts'), /'x-grpc-web', 'x-user-agent'/);
    assert.match(read(dir, 'apps/api/src/config/configuration.generated.ts'), /gRPC needs GRPC_TLS_CERT_FILE and GRPC_TLS_KEY_FILE in production/);
    assert.match(read(dir, 'infrastructure/docker/compose.generated.yaml'), /127\.0\.0\.1:50051:50051/);
    assert.ok(existsSync(at(dir, 'tests/generated/grpc/grpc.test.ts')));
    const before = numbers(proto);
    // A new field in the middle of the entity renumbers nothing.
    const gdl = at(dir, 'gdl/content.gdl');
    writeFileSync(gdl, readFileSync(gdl, 'utf8').replace('entity Announcement {\n', 'entity Announcement {\n  subtitle String\n'));
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const after = numbers(read(dir, PROTO));
    for (const [name, n] of Object.entries(before)) if (name !== 'id' && after[name] !== undefined) assert.equal(after[name], n, name);
    assert.ok(after['subtitle']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('grpc: off by default, refused with schema tenancy', () => {
  const off = project('react-store');
  try {
    assert.equal(cli(off, 'generate').exitCode, 0);
    assert.equal(existsSync(at(off, 'apps/api/src/grpc')), false);
  } finally { rmSync(off, { recursive: true, force: true }); }
  for (const [name, why] of [['schema-store', /api\.grpc supports tenancy single and shared/]]) {
    // schema-store is also the serverless fixture (ADR 0054): take Lambda out so the tenancy refusal is the one left.
    const dir = project(name, d => writeFileSync(config(d), readFileSync(config(d), 'utf8').replace('deployment:\n  serverless: aws-lambda\n', '').replace('provider: aws-secrets-manager', 'provider: env') + 'api:\n  grpc: true\n'));
    try {
      const r = cli(dir, 'generate');
      assert.notEqual(r.exitCode, 0, name);
      assert.match(r.stderr, why);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('grpc: the Helm chart carries the gRPC port, reachable only from labelled clients', () => {
  const dir = project('kube-store', d => writeFileSync(config(d), readFileSync(config(d), 'utf8') + 'api:\n  grpc: true\n'));
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const chart = readdirSync(at(dir, 'deploy/helm'))[0];
    const values = readFileSync(at(dir, `deploy/helm/${chart}/values.yaml`), 'utf8');
    assert.match(values, /grpcPort: 50051/);
    assert.match(values, /GRPC_ENABLED: "?true"?/);
    assert.match(values, /"?stackfoundry\.io\/grpc-client"?: "?true"?/);
    const templates = readdirSync(at(dir, `deploy/helm/${chart}/templates`)).map(f => readFileSync(at(dir, `deploy/helm/${chart}/templates/${f}`), 'utf8')).join('\n');
    assert.match(templates, /- name: grpc\n\s+containerPort: \{\{ \$c\.grpcPort \}\}/);
    assert.match(templates, /appProtocol: grpc/);
    assert.match(templates, /toYaml \$root\.Values\.networkPolicy\.grpcClients/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
