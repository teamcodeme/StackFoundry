// Puts the runtimes of the Go and Java services (packages/generators/<language>/runtime, projects of their own with their
// tests) into modules, so that they end up in the one file that the CLI is bundled into.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

/** What a build leaves behind, and the file that keeps it out of Git here; a project has its own. */
const OUTPUT = /^(target\/|\.gitignore$)/;

function embed(language, constants) {
  const source = new URL(`../../generators/${language}/runtime/`, import.meta.url);
  const files = readdirSync(source, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => `${entry.parentPath}/${entry.name}`.replaceAll('//', '/').slice(source.pathname.length)).filter(path => !OUTPUT.test(path)).sort();
  const text = path => readFileSync(new URL(path, source), 'utf8');
  const target = new URL(`./src/${language}/runtime/`, import.meta.url);
  mkdirSync(target, { recursive: true });
  writeFileSync(new URL('./embedded.ts', target), `// Made by embed-runtime.mjs from packages/generators/${language}/runtime. Not in Git.
${constants(text)}
export const RUNTIME_FILES: Readonly<Record<string, string>> = ${JSON.stringify(Object.fromEntries(files.map(path => [path, text(path)])), null, 2)};
`);
}

embed('go', text => `export const RUNTIME_MODULE = ${JSON.stringify(/^module (\S+)$/m.exec(text('go.mod'))[1])};`);
embed('java', text => `export const RUNTIME_PACKAGE = ${JSON.stringify(/<start-class>(\S+)\.Application<\/start-class>/.exec(text('pom.xml'))[1])};`);
