import { GENERATED_JS } from '../management/header.js';

/** model.generated.mjs: a definition as the editor of combined APIs shows it, and back. No DOM, so the generated tests run it in Node. */
export const modelModule = (): string => GENERATED_JS + String.raw`// A combined API as a form: its address, what callers send, its sources and the fields it answers with. toForm gives
// undefined for a definition the form cannot show in full; the editor then offers it as text, so nothing is ever lost.
export const paramsOf = path => Array.from(path.matchAll(/\{([A-Za-z0-9]+)\}/g), m => m[1]);
export const camel = text => text.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')).replace(/^[A-Z]/, c => c.toLowerCase());
/** order-lines → orderLines for a list, orderLine for one record. */
export const sourceName = (resource, kind, taken) => {
  const plural = camel(resource);
  const name = kind === 'list' ? plural : plural.replace(/ies$/, 'y').replace(/(ss|x|ch|sh)es$/, '$1').replace(/([^s])s$/, '$1');
  let out = name;
  for (let n = 2; taken.includes(out) || ['path', 'query', 'item'].includes(out); n++) out = name + n;
  return out;
};

const number = v => (v === '' || v === undefined || v === null ? undefined : Number(v));
const kept = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function toDefinition(form, base = {}) {
  const query = Object.fromEntries(form.inputs.map(i => [i.name, kept({
    type: i.type, values: i.type === 'text' && i.values.trim() ? i.values.split(',').map(v => v.trim()).filter(Boolean) : undefined,
    min: i.type === 'integer' ? number(i.min) : undefined, max: i.type === 'integer' ? number(i.max) : undefined,
    required: i.required || undefined,
    default: i.required || i.default === '' ? undefined : i.type === 'integer' ? number(i.default) : i.type === 'boolean' ? i.default === 'true' : i.default,
  })]));
  const path = Object.fromEntries(Object.entries(form.pathTypes).filter(([p, type]) => type && paramsOf(form.path).includes(p)).map(([p, type]) => [p, { type }]));
  const request = kept({ path: Object.keys(path).length ? path : undefined, query: Object.keys(query).length ? query : undefined });
  const steps = {};
  const response = {};
  for (const src of form.sources) {
    const filters = src.filters.map(f => [f.parameter + '.' + f.op, f.value]);
    steps[src.name] = kept({
      service: src.service, call: 'GET /api/' + src.resource + (src.kind === 'get' ? '/' + src.id : ''),
      query: src.kind === 'list' ? Object.fromEntries(filters.concat(src.sort ? [['sort', src.sort]] : [], [['size', number(src.size) ?? 100]])) : undefined,
      optional: src.optional || undefined,
    });
    const from = src.kind === 'list' ? 'item' : src.name;
    const fields = Object.fromEntries(src.fields.map(f => [f.as, '{' + from + '.' + f.field + '}']));
    if (src.count) response[src.name + 'Count'] = '{' + src.name + '.total}';
    if (src.fields.length) response[src.name] = src.kind === 'list' ? { forEach: '{' + src.name + '.items}', fields } : fields;
  }
  return kept({
    kind: 'composition', name: form.name, description: form.description || undefined, path: form.path, version: base.version, versionOf: base.versionOf,
    exposure: form.exposure, rateLimit: number(form.perMinute) === undefined ? undefined : { perMinute: number(form.perMinute) }, timeoutMs: base.timeoutMs,
    request: Object.keys(request).length ? request : undefined, steps, response,
  });
}

export const emptyForm = () => ({ name: '', description: '', path: '', exposure: 'authenticated', perMinute: '', inputs: [], pathTypes: {}, sources: [] });

const sorted = v => (Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

export function toForm(def) {
  if (!def || def.kind !== 'composition') return undefined;
  try {
    const form = Object.assign(emptyForm(), { name: def.name, description: def.description || '', path: def.path, exposure: def.exposure || 'authenticated', perMinute: def.rateLimit ? String(def.rateLimit.perMinute) : '' });
    const text = v => (v === undefined ? '' : String(v));
    for (const [p, i] of Object.entries(def.request?.path ?? {})) form.pathTypes[p] = i.type || 'text';
    for (const [name, i] of Object.entries(def.request?.query ?? {})) form.inputs.push({ name, type: i.type || 'text', values: (i.values || []).join(', '), min: text(i.min), max: text(i.max), required: i.required === true, default: text(i.default) });
    for (const [name, step] of Object.entries(def.steps)) {
      const [, resource, id] = /^GET \/api\/([a-z0-9-]+)(?:\/(\{[^{}]+\}))?$/.exec(step.call);
      const { size, sort, ...filters } = step.query || {};
      const shown = def.response[name];
      const fields = id ? shown : shown && shown.fields;
      form.sources.push({
        name, service: step.service, resource, kind: id ? 'get' : 'list', id: id || '', optional: step.optional === true, size: text(size ?? 100), sort: text(sort),
        filters: Object.entries(filters).map(([k, value]) => ({ parameter: k.split('.')[0], op: k.split('.')[1], value })),
        fields: Object.entries(fields || {}).map(([as, v]) => ({ as, field: /^\{[A-Za-z0-9]+\.([A-Za-z0-9_]+)\}$/.exec(v)[1] })), count: def.response[name + 'Count'] !== undefined,
      });
    }
    // What the form writes must be what came in, defaults aside.
    const plain = d => ({ ...d, exposure: d.exposure || 'authenticated', request: d.request && { path: d.request.path ?? {}, query: d.request.query ?? {} }, steps: Object.fromEntries(Object.entries(d.steps).map(([n, st]) => { const { as: _, optional, query, ...rest } = st; return [n, { ...rest, optional: optional === true, query: /\}$/.test(st.call) ? {} : { size: 100, ...query } }]; })) });
    return same(plain(toDefinition(form, def)), plain(def)) ? form : undefined;
  } catch {
    return undefined;
  }
}

/** Values a source can use: what is in the address, what callers send, and the fields of the one-record sources. */
export function valuesFor(form, self, catalog) {
  const out = paramsOf(form.path).map(p => ['{path.' + p + '}', p + ' from the address']);
  for (const i of form.inputs) if (i.name) out.push(['{query.' + i.name + '}', i.name + ' that callers send']);
  for (const src of form.sources) {
    if (src === self || src.kind !== 'get') continue;
    for (const f of Object.keys(catalog.services[src.service]?.[src.resource]?.fields ?? {})) out.push(['{' + src.name + '.' + f + '}', f + ' of ' + src.name]);
  }
  return out;
}
`;
