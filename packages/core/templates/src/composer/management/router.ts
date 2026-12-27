import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/router.generated.mjs */
export const routerModule = (): string => GENERATED_JS + String.raw`// Finds the API that serves a path (ADR 0059).
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** The served routes: exact segments win over parameters, so a lookup never depends on the order APIs were made in. */
export function router(apis) {
  const roots = {};
  const add = (key, params, api) => {
    let node = roots;
    for (const seg of key.split('/').slice(1)) node = node[seg] = own(node, seg) ? node[seg] : Object.create(null);
    node['='] = { api, params };
  };
  for (const api of apis) {
    const key = (api.exposure === 'open' ? '/open' : '/api/compose') + api.path.replace(/:[A-Za-z0-9]+/g, ':');
    if (!api.copy) { add(key, api.params, api); continue; }
    if (api.copy.operations.includes('list')) add(key, [], api);
    if (api.copy.operations.includes('get')) add(key + '/:', ['id'], api);
  }
  /** pathname: the raw (still encoded) path. Returns { api, params } or undefined. */
  return pathname => {
    let segments;
    try { segments = pathname.split('/').slice(1).map(decodeURIComponent); } catch { return undefined; }
    if (segments.length > 32) return undefined;
    const find = (node, i, values) => {
      if (i === segments.length) return node['='] ? { api: node['='].api, params: Object.fromEntries(node['='].params.map((p, n) => [p, values[n]])) } : undefined;
      const seg = segments[i];
      if (seg === '') return undefined;
      const exact = seg !== ':' && seg !== '=' && own(node, seg) ? find(node[seg], i + 1, values) : undefined;
      return exact || (own(node, ':') ? find(node[':'], i + 1, values.concat(seg)) : undefined);
    };
    return find(roots, 0, []);
  };
}
`;
