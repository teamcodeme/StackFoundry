// Puts the conformance suites (plain Node files, see conformance/) into a module, so that they end up in the one file that the
// CLI is bundled into. In a generated project every file has `.generated` in its name, also where one imports another.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const source = new URL('./conformance/', import.meta.url);
const files = readdirSync(source, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => `${entry.parentPath}/${entry.name}`.replaceAll('//', '/').slice(source.pathname.length)).sort();
const generatedName = path => path.replace(/(\.test)?\.mjs$/, '.generated$1.mjs');
const embedded = Object.fromEntries(files.map(path => [
  generatedName(path),
  readFileSync(new URL(path, source), 'utf8').replace(/(from '\.[^']*?)\.mjs'/g, "$1.generated.mjs'"),
]));
writeFileSync(new URL('./src/conformance/embedded.ts', import.meta.url), `// Made by embed-conformance.mjs from conformance/. Not in Git.
export const CONFORMANCE_FILES: Readonly<Record<string, string>> = ${JSON.stringify(embedded, null, 2)};
`);
