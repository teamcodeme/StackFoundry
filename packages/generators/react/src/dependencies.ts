import { importsOf } from '@teamcodeme/stackfoundry-generator-nest';
import { WEB_CATALOG, WEB_IMPLIED } from './catalog.js';

interface Source {
  readonly path: string;
  readonly content: string;
}

export interface WebDependencies {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
}

/** Runtime: what apps/web/src imports outside specs. Dev: specs, config, E2E tests and the build/test toolchain. */
export function deriveWebDependencies(sources: readonly Source[], target: 'react' | 'nextjs' = 'react'): WebDependencies {
  const runtime = new Set<string>();
  const dev = new Set<string>();
  for (const s of sources) {
    if (!/\.tsx?$/.test(s.path)) continue;
    const isRuntime = s.path.startsWith('apps/web/src/') && !/\.spec\.tsx?$/.test(s.path);
    for (const pkg of importsOf(s.content)) {
      if (pkg.startsWith('@') && pkg.endsWith('/contracts')) continue; // the project's own contracts (alias)
      if (pkg.startsWith('@/')) continue; // '@/…' is the app's own src/ (Next.js path alias)
      (isRuntime ? runtime : dev).add(pkg);
    }
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const pkg of [...runtime]) for (const extra of WEB_IMPLIED.runtime[pkg] ?? []) if (!runtime.has(extra)) { runtime.add(extra); changed = true; }
  }
  for (const pkg of WEB_IMPLIED.dev[target]) dev.add(pkg);
  for (const pkg of runtime) dev.delete(pkg);
  const unknown = [...runtime, ...dev].filter(p => !(p in WEB_CATALOG));
  if (unknown.length) throw new Error(`generated web code imports packages missing from the version catalog: ${unknown.sort().join(', ')}`);
  const pick = (set: Set<string>) => Object.fromEntries([...set].sort().map(p => [p, WEB_CATALOG[p]!]));
  return { dependencies: pick(runtime), devDependencies: pick(dev) };
}
