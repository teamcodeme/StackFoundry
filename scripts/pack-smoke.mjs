import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-pack-'));
function exec(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(r.stderr || r.stdout || 'command failed');
  return r.stdout;
}
try {
  const [packed] = JSON.parse(exec('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], resolve('packages/core/cli')));
  const paths = packed.files.map(f => f.path);
  assert(paths.includes('dist/index.js'));
  assert(paths.includes('bin/stackfoundry.mjs'));
  assert(paths.every(p => /^(bin\/|dist\/|README\.md$|package\.json$)/.test(p)), 'unexpected package file');
  writeFileSync(join(dir, 'package.json'), '{"name":"stackfoundry-smoke","version":"0.0.0","private":true}');
  exec('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(dir, packed.filename)], dir);
  const installed = join(dir, 'node_modules/@teamcodeme/stackfoundry/bin/stackfoundry.mjs');
  assert.match(exec(process.execPath, [installed, '--help'], dir), /StackFoundry/);
  assert.equal(exec(process.execPath, [installed, '--version'], dir).trim(), packed.version);
  // The CLI bundles the compiler: validating a schema must work from the installed tarball alone (offline).
  writeFileSync(join(dir, 'smoke.jdl'), 'entity Smoke { name String required }\n');
  assert.match(exec(process.execPath, [installed, 'validate', 'smoke.jdl'], dir), /^OK: 1 entity/);
  // The NestJS generator and its templates are bundled too: generate a project offline.
  mkdirSync(join(dir, 'app/config'), { recursive: true });
  writeFileSync(join(dir, 'app/config/stackfoundry.config.yaml'), 'configVersion: 1\nproject: { name: smoke }\nschema: [../smoke.jdl]\n');
  copyFileSync(join(dir, 'smoke.jdl'), join(dir, 'app/smoke.jdl'));
  assert.match(exec(process.execPath, [installed, 'generate', '--config', 'app/config/stackfoundry.config.yaml'], dir), /created/);
  for (const f of ['apps/api/src/main.ts', 'security/SECURITY.md', 'disaster-recovery/dr-plan.md', '.stackfoundry/manifest.json']) {
    assert.ok(existsSync(join(dir, 'app', f)), f);
  }
  if (process.platform !== 'win32') {
    const bin = join(dir, 'node_modules/.bin/stackfoundry');
    assert.equal(exec(bin, ['--version'], dir).trim(), packed.version);
    const failed = spawnSync(bin, ['frobnicate'], { cwd: dir, encoding: 'utf8', timeout: 10000 });
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /Unsupported command/);
    assert.equal(failed.stdout, '');
  }
  console.log('StackFoundry tarball smoke passed (local only; nothing published).');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
