import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = p => JSON.parse(readFileSync(join(root,p),'utf8'));
const pkg = read('package.json');
assert.deepEqual(pkg.workspaces, ['packages/*'], 'review workspace expansion before changing');
const manifests = ['package.json'];
for (const dir of readdirSync(join(root,'packages'), {withFileTypes:true})) {
  assert(!dir.isSymbolicLink(), 'workspace symlink not allowed');
  if (!dir.isDirectory()) continue;
  const relative = 'packages/'+dir.name+'/package.json';
  try { read(relative); manifests.push(relative); } catch(e) { if(e.code!=='ENOENT') throw e; }
}
for (const path of manifests) {
  const manifest = read(path);
  assert.equal(manifest.private,true,path+' must remain private');
  assert.equal(manifest.license,'UNLICENSED',path+' must remain unlicensed pending approval');
}
const legacy = spawnSync('git',['rev-parse','HEAD:legacy/nhipster'],{cwd:root,encoding:'utf8'});
assert.equal(legacy.status,0,'legacy tree missing (run inside Git checkout)');
assert.equal(legacy.stdout.trim(),'640f551cb9dc4f1b3735befa7fbb2b0804cc11f1','legacy tracked tree changed');
const diff = spawnSync('git',['status','--porcelain','--untracked-files=all','--','legacy/nhipster'],{cwd:root,encoding:'utf8'});
assert.equal(diff.status,0,'cannot inspect legacy tree');
assert.equal(diff.stdout.trim(),'','legacy working tree modified');
console.log('Foundation guard: '+manifests.length+' private manifests and exact legacy tree verified.');
