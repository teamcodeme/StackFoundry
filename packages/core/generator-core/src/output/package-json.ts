/**
 * package.json is a shared file without comments, so it cannot carry merge zones. The generator owns the keys it
 * writes (scripts, dependencies, devDependencies entries and top-level fields); keys you add are kept.
 */
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export function mergePackageJson(generated: string, existing: string): string {
  const gen = JSON.parse(generated) as Json;
  let cur: unknown;
  try { cur = JSON.parse(existing); } catch { throw new Error('existing package.json is not valid JSON'); }
  if (!isObject(cur)) throw new Error('existing package.json is not a JSON object');
  const out: Json = { ...cur };
  for (const [key, value] of Object.entries(gen)) {
    if (['scripts', 'dependencies', 'devDependencies'].includes(key) && isObject(value) && isObject(cur[key])) {
      // Generated entries win and keep their order; entries you added follow them.
      const extras = Object.entries(cur[key] as Json).filter(([k]) => !(k in value));
      out[key] = { ...value, ...Object.fromEntries(extras) };
    } else {
      out[key] = value;
    }
  }
  // Keep the generator's key order first, then the keys you added.
  const ordered: Json = {};
  for (const k of Object.keys(gen)) ordered[k] = out[k];
  for (const k of Object.keys(out)) if (!(k in ordered)) ordered[k] = out[k];
  return JSON.stringify(ordered, null, 2) + '\n';
}
