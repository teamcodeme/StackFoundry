import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/copies.generated.mjs */
export const copiesModule = (): string => GENERATED_JS + String.raw`// Copies (ADR 0059): list and read one existing resource with the composer's own account, reduced to a field allowlist.
import { SourceError, call } from '../engine.generated.mjs';

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const pick = (record, fields) => Object.fromEntries(fields.map(f => [f, isObject(record) && own(record, f) ? record[f] : null]));

/** Query parameters of a copy's list: paging, sorting and filters on the returned fields. Anything else is refused. */
export function copyQuery(copy, query) {
  const out = {};
  const bad = detail => { throw Object.assign(new SourceError('query', 400, 'bad-request'), { detail }); };
  for (const [k, v] of Object.entries(query)) {
    if (typeof v !== 'string' || v.length > 1000) bad("Parameter '" + k.slice(0, 80) + "' must be given once.");
    if (k === 'page') { if (!/^\d{1,9}$/.test(v)) bad("Parameter 'page' must be a non-negative integer."); }
    else if (k === 'size') { if (!/^\d{1,3}$/.test(v) || Number(v) < 1 || Number(v) > 100) bad("Parameter 'size' must be between 1 and 100."); }
    else if (k === 'sort') { const m = /^([A-Za-z0-9_]+)(,(asc|desc))?$/.exec(v); if (!m || !copy.sortable.includes(m[1])) bad("Cannot sort by '" + v.slice(0, 80) + "'."); }
    else {
      const [field, op, rest] = k.split('.');
      if (rest !== undefined || !own(copy.filters, field) || !copy.filters[field].includes(op)) bad("Unknown query parameter '" + k.slice(0, 80) + "'.");
    }
    out[k] = v;
  }
  return out;
}

/** Runs a copy: a page of records or one record, reduced to the allowed fields. */
export async function runCopy(api, params, ctx, query) {
  const copy = api.copy;
  const step = { name: copy.resource, service: copy.service, resource: copy.resource, as: 'service', raw: true };
  if (params.id !== undefined) return { body: pick(await call(Object.assign(step, { kind: 'get', id: params.id }), ctx, {}), copy.fields), partial: [] };
  const page = await call(Object.assign(step, { kind: 'list', query: Object.assign({ size: '20' }, copyQuery(copy, query)) }), ctx, {});
  const items = Array.isArray(page.items) ? page.items : [];
  return { body: { items: items.map(r => pick(r, copy.fields)), page: page.page, size: page.size, total: page.total }, partial: [] };
}
`;
