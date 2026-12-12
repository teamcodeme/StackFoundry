import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { workspacePackageDirs } from './workspace-packages.mjs';
const packages = fileURLToPath(new URL('../packages/', import.meta.url));
for (const dir of workspacePackageDirs(packages)) {
  if (existsSync(join(packages, dir, 'package.json'))) rmSync(join(packages, dir, 'dist'), { recursive: true, force: true });
}
