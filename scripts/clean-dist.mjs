import { readdirSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const packages = fileURLToPath(new URL('../packages/', import.meta.url));
for (const dir of readdirSync(packages,{withFileTypes:true})) {
  if (dir.isSymbolicLink()) throw new Error('Unexpected workspace symlink');
  if (dir.isDirectory() && existsSync(join(packages,dir.name,'package.json'))) {
    rmSync(join(packages,dir.name,'dist'), {recursive:true,force:true});
  }
}
