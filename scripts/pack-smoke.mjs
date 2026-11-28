import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'nexkernel-pack-'));
function exec(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(r.stderr || r.stdout || 'command failed');
  return r.stdout;
}
try {
  const [packed] = JSON.parse(exec('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], resolve('packages/cli')));
  const paths = packed.files.map(f => f.path);
  assert(paths.includes('dist/index.js'));
  assert(paths.includes('bin/nexkernel.mjs'));
  assert(paths.every(p => /^(bin\/|dist\/|README\.md$|package\.json$)/.test(p)), 'unexpected package file');
  writeFileSync(join(dir, 'package.json'), '{"name":"nexkernel-smoke","version":"0.0.0","private":true}');
  exec('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(dir, packed.filename)], dir);
  const installed = join(dir, 'node_modules/@teamcodeme/nexkernel/bin/nexkernel.mjs');
  assert.match(exec(process.execPath, [installed, '--help'], dir), /NexKernel/);
  assert.equal(exec(process.execPath, [installed, '--version'], dir).trim(), packed.version);
  console.log('NexKernel tarball smoke passed (local only; nothing published).');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
