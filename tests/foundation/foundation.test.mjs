import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { detectDialect } from '../../packages/core/compiler/dist/index.js';
import { run } from '../../packages/core/cli/dist/index.js';

test('detects both file dialects, case-insensitively', () => {
  assert.deepEqual(detectDialect('a.jdl'), { ok: true, dialect: 'jdl' });
  assert.deepEqual(detectDialect('nested/a.GDL'), { ok: true, dialect: 'gdl' });
});
test('explicit dialect overrides extension', () => {
  assert.deepEqual(detectDialect('a.jdl', 'gdl'), { ok: true, dialect: 'gdl' });
});
test('rejects ambiguous or unsupported dialect', () => {
  assert.equal(detectDialect('a.txt').diagnostic.code, 'NK1002');
  assert.equal(detectDialect('a.jdl', 'unknown').diagnostic.code, 'NK1001');
  assert.equal(detectDialect('a.jdl', '').ok, false);
});
test('help and version are truthful', () => {
  const help = run([], '0.0.0').output;
  for (const c of ['validate', 'inspect', 'convert', 'generate']) assert.match(help, new RegExp(`stackfoundry ${c} `));
  assert.match(help, /disaster recovery/);
  assert.equal(run(['--version'], '0.0.0').output, '0.0.0');
  assert.equal(run(['deploy'], '0.0.0').exitCode, 2);
});
test('real executable returns nonzero for unknown commands', () => {
  const r = spawnSync(process.execPath, ['packages/core/cli/bin/stackfoundry.mjs', 'deploy'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Unsupported command/);
});
