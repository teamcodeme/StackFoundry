// Bundle the CLI with its workspace and runtime dependencies into dist/index.js, so the published package has
// no runtime dependencies (the compiler and generator-core packages are private). Licence comments are kept.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'eof',
  sourcemap: false,
  // Bundled CommonJS dependencies (yaml) call require() for Node built-ins.
  banner: { js: "import { createRequire as __stackfoundryCreateRequire } from 'node:module'; const require = __stackfoundryCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});
