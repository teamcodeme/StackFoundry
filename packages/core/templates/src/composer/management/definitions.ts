import { GENERATED_JS } from './header.js';

/** What the build knows about the services: every resource the composer's own account may read. */
export interface GatewayCatalog {
  readonly services: Readonly<Record<string, Readonly<Record<string, {
    readonly entity: string;
    readonly fields: Readonly<Record<string, { readonly filters: readonly string[]; readonly sortable: boolean; /** Query parameter, when it is not the field's name (relations: categoryId). */ readonly parameter?: string | undefined }>>;
  }>>>>;
}

/** apps/composer/src/management/definitions.generated.mjs: checks a definition. It mirrors the CLI's checks of composition files
 * (cli/src/regeneration/compositions.ts); tests/cli/gateway-management.test.mjs holds both to the same results. */
export const definitionsModule = (): string => GENERATED_JS + String.raw`// API definitions made at runtime (ADR 0059). Two kinds:
// - copy: list and read one existing resource, with a field allowlist;
// - composition: the same steps and response mapping as compositions/*.composition.yaml.
// Both read with the composer's own account, so what they may reach is what catalog.generated.json lists.
import { readInput } from '../engine.generated.mjs';

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const STEP = /^[a-z][A-Za-z0-9]{0,62}$/;
const PATH = /^(\/([a-z0-9-]+|\{[A-Za-z][A-Za-z0-9]{0,62}\}))+$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const CALL = /^GET \/api\/([a-z0-9-]+)(?:\/(\{[^{}]+\}))?$/;
const QUERY_KEY = /^[A-Za-z][A-Za-z0-9]*(\.[a-zA-Z]+)?$/;
const EXPR = /\{([^{}]+)\}/g;
const OPS = ['equals', 'notEquals', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'specified'];
const PAGE_FIELDS = ['items', 'page', 'size', 'total'];
const MAX_NODES = 1000;
const MAX_DEPTH = 10;
const INPUT_NAME = /^[A-Za-z][A-Za-z0-9]{0,62}$/;
const MAX_INTEGER = 1e12;
const VERSION = /^v[1-9]\d{0,2}$/;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The part of a URL two APIs may not share: the prefix and the path with every parameter blanked. */
export function shapeKeys(def) {
  const base = (def.exposure === 'open' ? '/open' : '/api/compose') + def.path.replace(/\{[A-Za-z0-9]+\}|:[A-Za-z0-9]+/g, ':');
  if (def.kind !== 'copy') return [base];
  const ops = def.operations || ['list', 'get'];
  return [].concat(ops.includes('list') ? [base] : [], ops.includes('get') ? [base + '/:'] : []);
}

function strict(o, allowed, at, err) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) err((at ? at + '.' : '') + k + ': unknown key');
}

function integer(v, at, min, max, err) {
  if (!Number.isInteger(v) || v < min || v > max) { err(at + ': expected an integer from ' + min + ' to ' + max); return false; }
  return true;
}

/**
 * Checks a definition against the catalog. Returns { errors, api }: api is what the server runs (the shape of
 * compositions.generated.json, plus copy), undefined when there are errors.
 */
export function compile(def, catalog) {
  const errors = [];
  const err = m => { if (errors.length < 50) errors.push(m); };
  if (!isObject(def)) return { errors: ['expected an object'] };
  const copy = def.kind === 'copy';
  if (!copy && def.kind !== 'composition') return { errors: ["kind: expected 'copy' or 'composition'"] };
  const common = ['kind', 'name', 'description', 'path', 'exposure', 'rateLimit', 'timeoutMs', 'version', 'versionOf'];
  strict(def, common.concat(copy ? ['source', 'fields', 'filters', 'operations'] : ['method', 'request', 'steps', 'response']), '', err);
  if (typeof def.name !== 'string' || !NAME.test(def.name)) err('name: expected a lower-case name such as owner-overview');
  if (def.description !== undefined && (typeof def.description !== 'string' || def.description.length > 500)) err('description: expected at most 500 characters');
  if (typeof def.path !== 'string' || def.path.length > 300 || !PATH.test(def.path)) err('path: expected a path such as /owners/{ownerId}/overview');
  if (def.method !== undefined && def.method !== 'GET') err('method: only GET is supported');
  const exposure = def.exposure === undefined ? 'authenticated' : def.exposure;
  if (exposure !== 'authenticated' && exposure !== 'open') err("exposure: expected 'authenticated' or 'open'");
  if (def.rateLimit !== undefined) {
    if (!isObject(def.rateLimit)) err('rateLimit: expected { perMinute }');
    else { strict(def.rateLimit, ['perMinute'], 'rateLimit', err); integer(def.rateLimit.perMinute, 'rateLimit.perMinute', 1, 100000, err); }
  } else if (exposure === 'open') err('an open API needs rateLimit (requests per minute per client address)');
  if (def.timeoutMs !== undefined) integer(def.timeoutMs, 'timeoutMs', 100, 30000, err);
  if (def.version !== undefined || def.versionOf !== undefined) {
    if (typeof def.version !== 'string' || !VERSION.test(def.version)) err('version: expected v1 to v999');
    else if (typeof def.versionOf !== 'string' || !NAME.test(def.versionOf)) err('versionOf: expected the name of the first version');
    else {
      if (def.name !== def.versionOf + '-' + def.version) err('name: ' + def.version + ' of ' + def.versionOf + ' is named ' + def.versionOf + '-' + def.version);
      if (typeof def.path === 'string' && !def.path.startsWith('/' + def.version + '/')) err('path: ' + def.version + ' is served below /' + def.version + '/');
    }
  }
  if (errors.length) return { errors };
  const params = Array.from(def.path.matchAll(/\{([A-Za-z0-9]+)\}/g), m => m[1]);
  if (new Set(params).size !== params.length) err('path: a parameter is used twice');
  const base = {
    name: def.name, method: 'GET', path: def.path.replace(/\{([A-Za-z0-9]+)\}/g, ':$1'), params, exposure,
    role: 'api:' + def.name, clients: [], rateLimitPerMinute: def.rateLimit ? def.rateLimit.perMinute : 60, ownRateLimit: def.rateLimit !== undefined, timeoutMs: def.timeoutMs === undefined ? 5000 : def.timeoutMs,
  };
  const built = copy ? compileCopy(def, params, catalog, err) : compileComposition(def, params, catalog, err);
  return errors.length ? { errors } : { errors, api: Object.assign(base, built) };
}

/** The family an API belongs to and its place in it: the first version has no version key and counts as 1. */
export const versionOf = def => ({ family: def.versionOf || def.name, number: def.version ? Number(def.version.slice(1)) : 1 });

const INPUT_TYPES = ['text', 'uuid', 'integer', 'boolean', 'date'];

/** request: { path?, query? }: what callers may send. Returns { path, query } for the engine. */
function compileRequest(request, params, err) {
  if (!isObject(request)) { err('request: expected { path, query }'); return undefined; }
  strict(request, ['path', 'query'], 'request', err);
  const out = { path: {}, query: {} };
  for (const where of ['path', 'query']) {
    if (request[where] === undefined) continue;
    if (!isObject(request[where]) || Object.keys(request[where]).length > 50) { err('request.' + where + ': expected at most 50 parameters'); continue; }
    for (const [name, given] of Object.entries(request[where])) {
      const at = 'request.' + where + '.' + name.slice(0, 64);
      if (!INPUT_NAME.test(name)) { err(at + ': expected a name such as status'); continue; }
      if (!isObject(given)) { err(at + ': expected { type }'); continue; }
      const input = Object.assign({ type: 'text' }, given);
      strict(given, ['type', 'values', 'maxLength', 'min', 'max'].concat(where === 'query' ? ['required', 'default'] : []), at, err);
      if (where === 'path' && !params.includes(name)) err(at + ': the path has no parameter ' + name);
      if (!INPUT_TYPES.includes(input.type)) { err(at + '.type: expected ' + INPUT_TYPES.join(', ')); continue; }
      const before = counting(err);
      if (input.values !== undefined && (input.type !== 'text' || !Array.isArray(input.values) || !input.values.length || input.values.length > 100 || input.values.some(v => typeof v !== 'string' || !v.length || v.length > 200))) before.err(at + '.values: expected 1 to 100 texts, for type text');
      if (input.maxLength !== undefined) { if (input.type !== 'text') before.err(at + '.maxLength: for type text only'); else integer(input.maxLength, at + '.maxLength', 1, 1000, before.err); }
      for (const k of ['min', 'max']) if (input[k] !== undefined) { if (input.type !== 'integer') before.err(at + '.' + k + ': for type integer only'); else integer(input[k], at + '.' + k, -MAX_INTEGER, MAX_INTEGER, before.err); }
      if (Number.isInteger(input.min) && Number.isInteger(input.max) && input.min > input.max) before.err(at + ': min is above max');
      if (input.required !== undefined && typeof input.required !== 'boolean') before.err(at + '.required: expected true or false');
      if (input.default !== undefined) {
        if (input.required === true) before.err(at + '.default: a required parameter has none');
        else if (!before.any() && (!['string', 'number', 'boolean'].includes(typeof input.default) || !readInput(input, String(input.default)).ok)) before.err(at + '.default: not a value this parameter takes');
      }
      out[where][name] = input;
    }
  }
  return out;
}

/** Reports problems and remembers whether there were any. */
const counting = err => { let n = 0; return { err: m => { n += 1; err(m); }, any: () => n > 0 }; };

function resourceOf(catalog, service, resource) {
  const s = typeof service === 'string' && own(catalog.services, service) ? catalog.services[service] : undefined;
  return s && typeof resource === 'string' && own(s, resource) ? s[resource] : undefined;
}

function compileCopy(def, params, catalog, err) {
  if (params.length) err('path: a copy takes no path parameters (records are read at <path>/{id})');
  if (!isObject(def.source)) { err('source: expected { service, resource }'); return undefined; }
  strict(def.source, ['service', 'resource'], 'source', err);
  const target = resourceOf(catalog, def.source.service, def.source.resource);
  if (!target) { err('source: no resource /api/' + String(def.source.resource).slice(0, 100) + ' in the service ' + String(def.source.service).slice(0, 100)); return undefined; }
  const names = Object.keys(target.fields);
  if (!Array.isArray(def.fields) || !def.fields.length || def.fields.length > 200) { err('fields: name the fields this API returns'); return undefined; }
  const fields = [];
  for (const f of def.fields) {
    if (typeof f !== 'string' || !names.includes(f)) err('fields: no field ' + JSON.stringify(f) + ' (fields: ' + names.join(', ') + ')');
    else if (!fields.includes(f)) fields.push(f);
  }
  // Filtering or sorting on a field that is not returned would leak its value: only returned fields qualify.
  const filterable = fields.filter(f => target.fields[f].filters.length);
  const filters = def.filters === undefined ? filterable : [];
  if (def.filters !== undefined) {
    if (!Array.isArray(def.filters)) err('filters: expected a list of field names');
    else for (const f of def.filters) {
      if (!fields.includes(f)) err('filters: ' + JSON.stringify(f) + ' is not one of the returned fields');
      else if (!filterable.includes(f)) err('filters: ' + f + ' cannot be filtered on');
      else if (!filters.includes(f)) filters.push(f);
    }
  }
  const operations = def.operations === undefined ? ['list', 'get'] : def.operations;
  if (!Array.isArray(operations) || !operations.length || operations.some(o => o !== 'list' && o !== 'get')) err("operations: expected 'list', 'get' or both");
  return {
    copy: {
      service: def.source.service, resource: def.source.resource, fields, operations,
      filters: Object.fromEntries(filters.map(f => [target.fields[f].parameter || f, target.fields[f].filters])),
      sortable: fields.filter(f => target.fields[f].sortable),
    },
    steps: [], response: {},
  };
}

function compileComposition(def, params, catalog, err) {
  if (!isObject(def.steps) || !Object.keys(def.steps).length || Object.keys(def.steps).length > 20) { err('steps: expected 1 to 20 steps'); return undefined; }
  if (!isObject(def.response) || !Object.keys(def.response).length) { err('response: expected the fields to return'); return undefined; }
  const request = def.request === undefined ? undefined : compileRequest(def.request, params, err);
  const names = Object.keys(def.steps);
  const info = new Map();
  const deps = new Map(names.map(n => [n, new Set()]));
  for (const name of names) {
    const s = def.steps[name];
    if (!STEP.test(name)) { err('steps.' + name.slice(0, 64) + ': expected a camelCase step name'); continue; }
    if (name === 'path' || name === 'query' || name === 'item') { err('steps.' + name + ": '" + name + "' is reserved"); continue; }
    if (!isObject(s)) { err('steps.' + name + ': expected { service, call }'); continue; }
    strict(s, ['service', 'call', 'query', 'optional', 'as'], 'steps.' + name, err);
    if (s.optional !== undefined && typeof s.optional !== 'boolean') err('steps.' + name + '.optional: expected true or false');
    if (s.as !== undefined && s.as !== 'service') err('steps.' + name + ".as: APIs made at runtime read with the composer's own account (as: service)");
    const m = typeof s.call === 'string' ? CALL.exec(s.call) : null;
    if (!m) { err('steps.' + name + '.call: expected GET /api/<resource> or GET /api/<resource>/{expression}'); continue; }
    const target = resourceOf(catalog, s.service, m[1]);
    if (!target) { err('steps.' + name + ': the ' + String(s.service).slice(0, 100) + ' service has no resource /api/' + m[1]); continue; }
    info.set(name, { kind: m[2] ? 'get' : 'list', fields: Object.keys(target.fields), queryable: new Map(Object.entries(target.fields).filter(e => e[1].filters.length).map(e => [e[1].parameter || e[0], e[1].filters])), resource: m[1], id: m[2] });
  }
  const check = (text, at, self, item) => {
    if (text.length > 500) { err(at + ': longer than 500 characters'); return; }
    for (const m of text.matchAll(EXPR)) {
      let inner = m[1].trim();
      const fn = /^count\(([^()]+)\)$/.exec(inner);
      if (fn) inner = fn[1].trim();
      const parts = inner.split('.');
      const head = parts[0];
      const shown = '{' + m[1] + '}';
      if (head === 'path') { if (parts.length !== 2 || !params.includes(parts[1])) err(at + ': ' + shown + ' is not a path parameter of ' + def.path); continue; }
      if (head === 'query') { if (parts.length !== 2 || !request || !own(request.query, parts[1])) err(at + ': ' + shown + ' is not declared in request.query'); continue; }
      if (head === 'item') {
        if (!item) err(at + ': ' + shown + ': item is only defined inside forEach');
        else if (parts[1] && !item.includes(parts[1])) err(at + ': ' + shown + ": no field '" + parts[1] + "' (fields: " + item.join(', ') + ')');
        continue;
      }
      const step = info.get(head);
      if (!step) { err(at + ': ' + shown + ' names no step (steps: ' + names.join(', ') + ')'); continue; }
      if (self !== undefined) {
        if (head === self) { err(at + ': a step cannot use its own value'); continue; }
        deps.get(self).add(head);
      }
      if (parts[1] === undefined) continue;
      const allowed = step.kind === 'get' ? step.fields : PAGE_FIELDS;
      if (!allowed.includes(parts[1])) err(at + ': ' + shown + ': ' + head + " has no field '" + parts[1] + "' (fields: " + allowed.join(', ') + ')');
    }
  };
  const literal = v => v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
  for (const name of info.keys()) {
    const s = def.steps[name];
    const step = info.get(name);
    if (step.id) check(step.id, 'steps.' + name + '.call', name, undefined);
    if (s.query === undefined) continue;
    if (!isObject(s.query)) { err('steps.' + name + '.query: expected parameters'); continue; }
    if (step.kind === 'get' && Object.keys(s.query).length) { err('steps.' + name + '.query: a GET by id takes no query'); continue; }
    for (const [k, v] of Object.entries(s.query)) {
      const at = 'steps.' + name + '.query.' + k.slice(0, 80);
      const [field, op] = k.split('.');
      if (!QUERY_KEY.test(k) || !literal(v)) { err(at + ': expected <field>.<op> and a plain value'); continue; }
      if (['page', 'size', 'sort'].includes(k)) { if (k === 'size' && (typeof v !== 'number' || v < 1 || v > 100)) err('steps.' + name + '.query.size: 1 to 100'); }
      else if (!op || !OPS.includes(op)) err(at + ': expected <field>.<op> with op ' + OPS.join(', '));
      else if (!step.queryable.has(field)) err(at + ": no field '" + field + "' to filter on");
      else if (!step.queryable.get(field).includes(op)) err(at + ': ' + field + ' takes ' + step.queryable.get(field).join(', '));
      if (typeof v === 'string') check(v, at, name, undefined);
    }
  }
  let nodes = 0;
  const walk = (node, at, item, depth) => {
    nodes += 1;
    if (nodes > MAX_NODES) { if (nodes === MAX_NODES + 1) err('response: more than ' + MAX_NODES + ' values'); return; }
    if (depth > MAX_DEPTH) { err(at + ': nested deeper than ' + MAX_DEPTH + ' levels'); return; }
    if (typeof node === 'string') { check(node, at, undefined, item); return; }
    if (literal(node)) return;
    if (!isObject(node)) { err(at + ': expected a value or an object'); return; }
    if (own(node, 'forEach') || own(node, 'fields')) {
      if (typeof node.forEach !== 'string' || !isObject(node.fields) || Object.keys(node).length !== 2) { err(at + ': forEach needs exactly forEach: "{<step>.items}" and fields'); return; }
      const list = /^\{\s*([a-zA-Z0-9]+)\.items\s*\}$/.exec(node.forEach);
      const step = list ? info.get(list[1]) : undefined;
      if (!step || step.kind !== 'list') { err(at + '.forEach: expected {<list step>.items}'); return; }
      walk(node.fields, at + '.fields', step.fields, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (!KEY.test(k) || k === '__proto__') err(at + ': ' + JSON.stringify(k.slice(0, 64)) + ' is not a valid name');
      else walk(v, at + '.' + k, item, depth + 1);
    }
  };
  walk(def.response, 'response', undefined, 0);
  const order = [];
  const state = new Map();
  const visit = n => {
    if (state.get(n) === 'done') return true;
    if (state.get(n) === 'visiting') { err('steps: ' + n + ' is part of a cycle'); return false; }
    state.set(n, 'visiting');
    for (const d of deps.get(n) || []) if (!visit(d)) return false;
    state.set(n, 'done');
    order.push(n);
    return true;
  };
  for (const n of names) if (!visit(n)) break;
  if (info.size !== names.length || order.length !== names.length) return undefined;
  return {
    steps: order.map(n => {
      const s = def.steps[n];
      const i = info.get(n);
      return Object.assign({ name: n, service: s.service, kind: i.kind, resource: i.resource }, i.id ? { id: i.id } : {}, { query: s.query || {}, optional: s.optional === true, as: 'service', after: Array.from(deps.get(n)).sort() });
    }),
    response: def.response,
    ...(request ? { request } : {}),
  };
}
`;
