// WSO2 API Manager (P5, ADR 0057): an apictl API project generated from the contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(name, edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-wso2-'));
  cpSync(new URL(`../fixtures/generator/${name}/`, import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const config = dir => at(dir, 'config/stackfoundry.config.yaml');

test('wso2: api.yaml matches the contract, definition, environments and import script', () => {
  const dir = project('demo-store');
  try {
    const r = cli(dir, 'generate');
    assert.equal(r.exitCode, 0, r.stderr);
    const api = parse(read(dir, 'infrastructure/wso2/api.generated.yaml'));
    assert.equal(api.type, 'api');
    assert.equal(api.data.name, 'DemoStoreAPI');
    assert.equal(api.data.context, '/demo-store');
    assert.deepEqual(api.data.transport, ['https']);
    assert.equal(api.data.visibility, 'PRIVATE');
    assert.equal(api.data.enableSchemaValidation, true);
    assert.equal(api.data.corsConfiguration.accessControlAllowCredentials, false);
    assert.equal(api.data.endpointConfig.production_endpoints.url, 'https://backend.invalid');
    const contract = parse(read(dir, 'packages/contracts/openapi/openapi.generated.yaml'));
    const expected = Object.entries(contract.paths).filter(([p]) => !p.startsWith('/api/health/'))
      .flatMap(([p, item]) => ['get', 'post', 'put', 'patch', 'delete'].filter(v => item[v]).map(v => `${v.toUpperCase()} ${p}`));
    assert.deepEqual(api.data.operations.map(o => `${o.verb} ${o.target}`), expected);
    const pub = api.data.operations.find(o => o.verb === 'GET' && o.target === '/api/articles');
    assert.equal(pub?.authType, contract.paths['/api/articles'].get.security?.length === 0 ? 'None' : 'Application & Application User');
    assert.ok(api.data.operations.some(o => o.authType === 'Application & Application User'));
    assert.deepEqual(parse(read(dir, 'infrastructure/wso2/swagger.generated.yaml')), contract);
    assert.equal(parse(read(dir, 'infrastructure/wso2/deployment-environments.generated.yaml')).type, 'deployment_environments');
    const script = at(dir, 'infrastructure/wso2/import.generated.sh');
    assert.ok(statSync(script).mode & 0o100, 'import script is executable');
    execFileSync('bash', ['-n', script]);
    assert.match(read(dir, 'infrastructure/wso2/import.generated.sh'), /\^https:\/\/\[A-Za-z0-9\.-\]\+/);
    let err = '';
    try { execFileSync('bash', [script], { env: { PATH: process.env.PATH, WSO2_ENV: 'prod', WSO2_BACKEND_URL: 'http://api.example.com' }, stdio: 'pipe' }); } catch (e) { err = String(e.stderr); }
    assert.match(err, /WSO2_BACKEND_URL must be an https origin/);
    assert.match(read(dir, 'infrastructure/wso2/README.md'), /remove_outbound_auth_header = false/);
    // A stand-in apictl records the project layout and the params it is given.
    const bin = mkdtempSync(join(tmpdir(), 'stackfoundry-apictl-'));
    writeFileSync(join(bin, 'apictl'), '#!/usr/bin/env bash\nset -e\nfile="$4"; params="$8"\n{ echo "$@"; (cd "$file" && find . -type f | sort); cat "$params"; } > "$APICTL_LOG"\n', { mode: 0o755 });
    const log = join(bin, 'log');
    execFileSync('bash', [script], { env: { PATH: `${bin}:${process.env.PATH}`, APICTL_LOG: log, WSO2_ENV: 'prod', WSO2_BACKEND_URL: 'https://api.internal.example.com' }, stdio: 'pipe' });
    const out = readFileSync(log, 'utf8');
    assert.match(out, /^import api --file \S+\/api --environment prod --params \S+ --update --rotate-revision --preserve-provider=false$/m);
    assert.match(out, /^\.\/Definitions\/swagger\.yaml\n\.\/api\.yaml\n\.\/deployment_environments\.yaml$/m);
    assert.match(out, /url: https:\/\/api\.internal\.example\.com/);
    assert.match(out, /deploymentEnvironment: Default/);
    rmSync(bin, { recursive: true, force: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('wso2: off by default and refused in gateway topologies', () => {
  const off = project('tenant-store');
  try {
    assert.equal(cli(off, 'generate').exitCode, 0);
    assert.equal(existsSync(at(off, 'infrastructure/wso2/api.generated.yaml')), false);
  } finally { rmSync(off, { recursive: true, force: true }); }
  const micro = project('micro-store', d => writeFileSync(config(d), readFileSync(config(d), 'utf8') + 'integrations:\n  apiManager: wso2\n'));
  try {
    const r = cli(micro, 'generate');
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /integrations\.apiManager \(ADR 0057\)/);
  } finally { rmSync(micro, { recursive: true, force: true }); }
});
