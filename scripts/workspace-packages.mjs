// Lists workspace package directories under packages/<group>/<package>. Groups mirror CRUDForge's
// responsibility-based layout (docs/architecture/repository-layout.md); a package outside a known group fails.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export const PACKAGE_GROUPS = Object.freeze(['core', 'generators', 'integrations', 'runtime', 'adapters']);

export function workspacePackageDirs(packagesRoot) {
  const dirs = [];
  for (const group of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (group.isSymbolicLink()) throw new Error('workspace symlink not allowed: packages/' + group.name);
    if (!group.isDirectory()) throw new Error('unexpected file in packages/: ' + group.name);
    if (!PACKAGE_GROUPS.includes(group.name)) throw new Error('unknown package group packages/' + group.name + ' (allowed: ' + PACKAGE_GROUPS.join(', ') + ')');
    for (const pkg of readdirSync(join(packagesRoot, group.name), { withFileTypes: true })) {
      if (pkg.isSymbolicLink()) throw new Error('workspace symlink not allowed: packages/' + group.name + '/' + pkg.name);
      if (pkg.isDirectory()) dirs.push(group.name + '/' + pkg.name);
    }
  }
  return dirs.sort();
}
