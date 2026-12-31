// Puts the runtime of the Go services (packages/generators/go/runtime, a Go module of its own with its tests) into a module,
// so that it ends up in the one file that the CLI is bundled into.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const source = new URL('../../generators/go/runtime/', import.meta.url);
const files = readdirSync(source, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => `${entry.parentPath}/${entry.name}`.replaceAll('//', '/').slice(source.pathname.length)).sort();
const text = path => readFileSync(new URL(path, source), 'utf8');
const target = new URL('./src/go/runtime/', import.meta.url);
mkdirSync(target, { recursive: true });
writeFileSync(new URL('./embedded.ts', target), `// Made by embed-runtime.mjs from packages/generators/go/runtime. Not in Git.
export const RUNTIME_MODULE = ${JSON.stringify(/^module (\S+)$/m.exec(text('go.mod'))[1])};
export const RUNTIME_FILES: Readonly<Record<string, string>> = ${JSON.stringify(Object.fromEntries(files.map(path => [path, text(path)])), null, 2)};
`);
