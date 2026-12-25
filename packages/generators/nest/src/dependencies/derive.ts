/**
 * Dependency manifests are derived from what the rendered code imports (roadmap P2 exit criterion): no hard-coded
 * duplicate lists. Every imported package must be in the version catalog, so an unknown import fails generation.
 */
import { CATALOG, IMPLIED } from './catalog.js';

interface Source {
  readonly path: string;
  readonly content: string;
}

const SPECIFIER = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

export function packageOf(specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) return undefined;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

export function importsOf(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(SPECIFIER)) {
    const pkg = packageOf(m[1] ?? m[2] ?? m[3] ?? '');
    if (pkg) out.add(pkg);
  }
  return [...out];
}

/** Runtime code is everything compiled into apps/api/dist: src/ without specs. Tests, specs and tooling are dev-only. */
const isRuntime = (path: string) => path.startsWith('apps/api/src/') && !path.endsWith('.spec.ts');
// Browser E2E tests (tests/generated/e2e) belong to the web app's toolchain, not the API's.
const isApiTooling = (path: string) => path.startsWith('apps/api/') || (path.startsWith('tests/') && !path.startsWith('tests/generated/e2e/'));

export interface Dependencies {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
}

export function deriveDependencies(sources: readonly Source[]): Dependencies {
  const runtime = new Set<string>();
  const dev = new Set<string>();
  for (const s of sources) {
    if (!/\.(ts|mjs|js)$/.test(s.path) || !isApiTooling(s.path)) continue;
    for (const pkg of importsOf(s.content)) (isRuntime(s.path) ? runtime : dev).add(pkg);
  }
  // Packages loaded at runtime without a static import (drivers, peers, CLIs used by the scripts).
  const close = (set: Set<string>, kind: 'runtime' | 'dev') => {
    for (let changed = true; changed;) {
      changed = false;
      for (const pkg of [...set]) for (const extra of IMPLIED[kind][pkg] ?? []) if (!set.has(extra)) { set.add(extra); changed = true; }
    }
  };
  close(runtime, 'runtime');
  for (const pkg of IMPLIED.always.dev) dev.add(pkg);
  for (const pkg of runtime) for (const types of IMPLIED.types[pkg] ?? []) dev.add(types);
  close(dev, 'dev');
  for (const pkg of runtime) dev.delete(pkg);
  const unknown = [...runtime, ...dev].filter(p => !(p in CATALOG));
  if (unknown.length) throw new Error(`generated code imports packages missing from the version catalog: ${unknown.sort().join(', ')}`);
  const pick = (set: Set<string>) => Object.fromEntries([...set].sort().map(p => [p, CATALOG[p]!]));
  return { dependencies: pick(runtime), devDependencies: pick(dev) };
}
