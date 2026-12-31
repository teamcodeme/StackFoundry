/**
 * Composed APIs (ADR 0046 build 3): reads `compositions/*.composition.yaml` at the project root and checks each one
 * against the topology before anything is generated: the services and resources exist, every expression points at
 * a path parameter or an earlier step, the fields exist on the entity, steps have no cycle, lists are bounded.
 */
import { parseComposition, type CompositionFile } from '@teamcodeme/stackfoundry-compiler';
import { composer, nest } from '@teamcodeme/stackfoundry-templates';
import type { ProjectFs } from '../utils/write-files.js';

export const COMPOSITIONS_DIR = 'compositions';
const FILTER_OPS = new Set(['equals', 'notEquals', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'specified']);
const PAGE_FIELDS = new Set(['items', 'page', 'size', 'total']);
const EXPR = /\{([^{}]+)\}/g;

interface ServiceInfo { readonly name: string; readonly model: nest.ProjectModel }

type ComposerNode = composer.CompositionResponseNode;

interface ResourceField {
  /** Filter operators; empty when it cannot be filtered on. */
  readonly filters: readonly string[];
  readonly sortable: boolean;
  /** The query parameter, when it is not the field's name (relations: categoryId). */
  readonly parameter?: string | undefined;
  /** A field policy hides it from some callers (ADR 0021). */
  readonly restricted: boolean;
}

/** What an entity's API returns, and how each field is filtered and sorted: the response and query of contracts.ts. */
function resourceFields(e: nest.EntityModel): Map<string, ResourceField> {
  const sortable = new Set(nest.sortableOf(e));
  const out = new Map<string, ResourceField>();
  const add = (name: string, over: Partial<ResourceField> = {}) => out.set(name, { filters: [], sortable: sortable.has(name), restricted: false, ...over });
  add('id', { filters: ['equals', 'in'] });
  for (const f of e.fields) {
    const restricted = f.access?.read !== undefined;
    add(f.name, { filters: f.filters, restricted });
    if (f.kind === 'imageBlob') add(`${f.name}ContentType`, { restricted });
  }
  for (const r of e.relations) {
    if (r.side === 'many-to-one' || r.side === 'one-to-one-owner') add(r.name, { filters: ['equals', 'in', 'specified'], parameter: r.dtoProperty });
    else if (r.side === 'many-to-many-owner') add(r.name);
  }
  for (const f of e.files ?? []) add(f.name, { restricted: f.access?.read !== undefined });
  for (const [name, filters] of nest.featureFilters(e)) add(name, { filters });
  return out;
}

/**
 * Whether APIs made at runtime may read an entity (ADR 0059). They read with the composer's own account, which would
 * see every owner's rows, so owner-scoped entities stay out, as do the ones the config excludes.
 */
export const managedEntity = (e: nest.EntityModel, exclude: readonly string[]): boolean =>
  e.actions.includes('read') && e.policy.rows !== 'owner' && !exclude.includes(e.name);

/** catalog.generated.json: the resources and fields the managed gateway offers. Fields with a read policy stay out. */
export function gatewayCatalog(services: readonly ServiceInfo[], exclude: readonly string[]): composer.GatewayCatalog {
  const resource = (e: nest.EntityModel) => ({
    entity: e.name,
    fields: Object.fromEntries([...resourceFields(e)].filter(([, f]) => !f.restricted)
      .map(([name, f]) => [name, { filters: f.filters, sortable: f.sortable, ...(f.parameter ? { parameter: f.parameter } : {}) }])),
  });
  return { services: Object.fromEntries(services
    .map(s => [s.name, s.model.entities.filter(e => managedEntity(e, exclude))] as const)
    .filter(([, entities]) => entities.length)
    .map(([name, entities]) => [name, Object.fromEntries(entities.map(e => [e.resource, resource(e)]))])) };
}

/** Service name of the composer's own account (client <name>-service). */
export const COMPOSER = 'composer';

/**
 * (service, resource) pairs the composer reads with its own account: steps with as: service and every step of an
 * open API. Read before the services are built, so the owners can accept service:<entity>:read for them. Files with
 * errors are skipped here; loadCompositions reports them.
 */
export function composerReads(fs: ProjectFs): { service: string; resource: string }[] {
  const out: { service: string; resource: string }[] = [];
  for (const f of fs.list(COMPOSITIONS_DIR).filter(x => x.endsWith('.composition.yaml'))) {
    const { composition: c } = parseComposition(fs.read(`${COMPOSITIONS_DIR}/${f}`) ?? '', f);
    if (!c) continue;
    for (const s of Object.values(c.steps)) {
      if (c.exposure !== 'open' && s.as !== 'service') continue;
      const m = /^GET \/api\/([a-z0-9-]+)/.exec(s.call);
      if (m) out.push({ service: s.service, resource: m[1]! });
    }
  }
  return out;
}

/** managed: gateway.management is on (ADR 0059), so there is a composer even without composition files. */
export function loadCompositions(fs: ProjectFs, services: readonly ServiceInfo[], authMode: string, errors: string[], managed?: { readonly exclude: readonly string[] }): composer.ComposerModel | undefined {
  const files = fs.list(COMPOSITIONS_DIR).filter(f => f.endsWith('.composition.yaml'));
  if (!files.length && !managed) return undefined;
  if (authMode !== 'keycloak' && authMode !== 'oidc') { errors.push('compositions need auth.mode keycloak or oidc'); return undefined; }
  const byResource = new Map<string, { service: string; model: nest.ProjectModel; entity: nest.EntityModel }>();
  for (const s of services) for (const e of s.model.entities) byResource.set(`${s.name}/${e.resource}`, { service: s.name, model: s.model, entity: e });
  const out: composer.CompositionModel[] = [];
  const names = new Set<string>();
  const paths = new Set<string>();
  for (const f of files) {
    const where = `${COMPOSITIONS_DIR}/${f}`;
    const parsed = parseComposition(fs.read(where) ?? '', where);
    errors.push(...parsed.errors);
    if (!parsed.composition) continue;
    const c = parsed.composition;
    const err = (msg: string) => errors.push(`${where}: ${msg}`);
    if (f !== `${c.name}.composition.yaml`) err(`the file must be named ${c.name}.composition.yaml`);
    if (names.has(c.name)) err(`another composition is named ${c.name}`);
    names.add(c.name);
    const routePath = c.path.replace(/\{([A-Za-z0-9]+)\}/g, ':$1');
    const shapeKey = (c.exposure === 'open' ? '/open' : '/api/compose') + routePath.replace(/:[A-Za-z0-9]+/g, ':');
    if (paths.has(shapeKey)) err(`another composition already serves ${c.path}`);
    paths.add(shapeKey);
    if (c.exposure === 'open') {
      // Open APIs (no token): always rate limited, always the composer's own account, never a caller's token.
      if (!c.rateLimit) err('an open API needs rateLimit (requests per minute per client address)');
      for (const [n, s] of Object.entries(c.steps)) if (s.as === 'caller') err(`steps.${n}.as: an open API has no caller; its steps use the composer's own account (as: service)`);
      if (c.clients?.length) err('clients: an open API needs no client; give clients to an authenticated API');
    }
    // A machine client's token carries only the composer audience and the API role: services would refuse it, so an
    // API with clients reads with the composer's own account. The API role stays the gate.
    if (c.exposure !== 'open' && c.clients?.length) {
      for (const [n, s] of Object.entries(c.steps)) if (s.as !== 'service') err(`steps.${n}.as: an API with clients reads with the composer's own account; set as: service (a client token is valid only at the composer)`);
    }
    const params = [...c.path.matchAll(/\{([A-Za-z0-9]+)\}/g)].map(m => m[1]!);
    const built = buildComposition(c, params, byResource, err);
    if (built) out.push({ ...built, path: routePath });
  }
  if (!out.length && !managed) return undefined;
  const catalog = managed ? gatewayCatalog(services, managed.exclude) : undefined;
  return {
    project: services[0]?.model.topology?.project ?? '',
    authMode,
    services: [...new Set([...out.flatMap(c => c.steps.map(s => s.service)), ...Object.keys(catalog?.services ?? {})])].sort(),
    compositions: out.sort((a, b) => (a.name < b.name ? -1 : 1)),
    ...(catalog ? { catalog } : {}),
  };
}

function buildComposition(
  c: CompositionFile, params: string[],
  byResource: Map<string, { service: string; model: nest.ProjectModel; entity: nest.EntityModel }>,
  err: (msg: string) => void,
): Omit<composer.CompositionModel, 'path'> | undefined {
  const stepNames = Object.keys(c.steps);
  const info = new Map<string, { kind: 'get' | 'list'; fields: string[]; queryable: Map<string, readonly string[]> }>();
  for (const [name, s] of Object.entries(c.steps)) {
    if (name === 'path' || name === 'query' || name === 'item') { err(`steps.${name}: '${name}' is reserved`); continue; }
    const m = /^GET \/api\/([a-z0-9-]+)(\/\{[^{}]+\})?$/.exec(s.call)!;
    const target = byResource.get(`${s.service}/${m[1]}`);
    if (!target) { err(`steps.${name}: the ${s.service} service has no resource /api/${m[1]}`); continue; }
    const fields = resourceFields(target.entity);
    info.set(name, {
      kind: m[2] ? 'get' : 'list',
      fields: [...fields.keys()],
      queryable: new Map([...fields].filter(([, x]) => x.filters.length).map(([n, x]) => [x.parameter ?? n, x.filters])),
    });
  }
  for (const p of Object.keys(c.request?.path ?? {})) if (!params.includes(p)) err(`request.path.${p}: the path has no parameter ${p}`);
  // Expressions: path.<param>, query.<name>, <step>.<field...>, item.<field> inside forEach, count(<list>).
  const deps = new Map<string, Set<string>>(stepNames.map(n => [n, new Set<string>()]));
  const check = (text: string, at: string, self: string | undefined, item: string[] | undefined) => {
    for (const m of text.matchAll(EXPR)) {
      let inner = m[1]!.trim();
      const fn = /^count\(([^()]+)\)$/.exec(inner);
      if (fn) inner = fn[1]!.trim();
      const parts = inner.split('.');
      const head = parts[0]!;
      if (head === 'path') { if (parts.length !== 2 || !params.includes(parts[1]!)) err(`${at}: {${m[1]}} is not a path parameter of ${c.path}`); continue; }
      if (head === 'query') { if (parts.length !== 2 || !Object.hasOwn(c.request?.query ?? {}, parts[1]!)) err(`${at}: {${m[1]}} is not declared in request.query`); continue; }
      if (head === 'item') {
        if (!item) { err(`${at}: {${m[1]}}: item is only defined inside forEach`); continue; }
        if (parts[1] && !item.includes(parts[1])) err(`${at}: {${m[1]}}: no field '${parts[1]}' (fields: ${item.join(', ')})`);
        continue;
      }
      const step = info.get(head);
      if (!step) { err(`${at}: {${m[1]}} names no step (steps: ${stepNames.join(', ')})`); continue; }
      if (self !== undefined) {
        if (head === self) { err(`${at}: a step cannot use its own value`); continue; }
        deps.get(self)!.add(head);
      }
      const field = parts[1];
      if (field === undefined) continue;
      const allowed = step.kind === 'get' ? step.fields : [...PAGE_FIELDS];
      if (!allowed.includes(field)) err(`${at}: {${m[1]}}: ${head} has no field '${field}' (fields: ${allowed.join(', ')})`);
    }
  };
  for (const [name, s] of Object.entries(c.steps)) {
    const m = /\/(\{[^{}]+\})$/.exec(s.call);
    if (m) check(m[1]!, `steps.${name}.call`, name, undefined);
    const step = info.get(name);
    for (const [k, v] of Object.entries(s.query ?? {})) {
      if (step?.kind === 'get') { err(`steps.${name}.query: a GET by id takes no query`); break; }
      const [field, op] = k.split('.');
      if (['page', 'size', 'sort'].includes(k)) { if (k === 'size' && (typeof v !== 'number' || v < 1 || v > 100)) err(`steps.${name}.query.size: 1 to 100`); }
      else if (!op || !FILTER_OPS.has(op)) err(`steps.${name}.query.${k}: expected <field>.<op> with op ${[...FILTER_OPS].join(', ')}`);
      else if (step && !step.queryable.has(field!)) err(`steps.${name}.query.${k}: no field '${field}' to filter on`);
      else if (step && !step.queryable.get(field!)!.includes(op)) err(`steps.${name}.query.${k}: ${field} takes ${step.queryable.get(field!)!.join(', ')}`);
      if (typeof v === 'string') check(v, `steps.${name}.query.${k}`, name, undefined);
    }
  }
  const walk = (node: unknown, at: string, item: string[] | undefined): void => {
    if (typeof node === 'string') { check(node, at, undefined, item); return; }
    if (node === null || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if ('forEach' in o || 'fields' in o) {
      if (typeof o['forEach'] !== 'string' || typeof o['fields'] !== 'object' || o['fields'] === null || Object.keys(o).length !== 2) { err(`${at}: forEach needs exactly forEach: "{<step>.items}" and fields`); return; }
      const list = /^\{\s*([a-zA-Z0-9]+)\.items\s*\}$/.exec(o['forEach']);
      const step = list ? info.get(list[1]!) : undefined;
      if (!step || step.kind !== 'list') { err(`${at}.forEach: expected {<list step>.items}`); return; }
      check(o['forEach'], `${at}.forEach`, undefined, undefined);
      walk(o['fields'], `${at}.fields`, step.fields);
      return;
    }
    for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`, item);
  };
  walk(c.response, 'response', undefined);
  // Order: no cycles (a step runs after the steps it uses).
  const order: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (n: string): boolean => {
    if (state.get(n) === 'done') return true;
    if (state.get(n) === 'visiting') { err(`steps: ${n} is part of a cycle`); return false; }
    state.set(n, 'visiting');
    for (const d of deps.get(n) ?? []) if (!visit(d)) return false;
    state.set(n, 'done');
    order.push(n);
    return true;
  };
  for (const n of stepNames) if (!visit(n)) break;
  if (info.size !== stepNames.length || order.length !== stepNames.length) return undefined;
  return {
    name: c.name,
    method: 'GET',
    params,
    exposure: c.exposure,
    role: composer.apiRole(c.name),
    clients: [...new Set((c.clients ?? []).map(x => x.clientId))].sort(),
    rateLimitPerMinute: c.rateLimit?.perMinute ?? 60,
    ownRateLimit: c.rateLimit !== undefined,
    timeoutMs: c.timeoutMs,
    steps: order.map(n => {
      const s = c.steps[n]!;
      const m = /^GET \/api\/([a-z0-9-]+)(?:\/(\{[^{}]+\}))?$/.exec(s.call)!;
      return {
        name: n, service: s.service, kind: m[2] ? 'get' as const : 'list' as const, resource: m[1]!,
        ...(m[2] ? { id: m[2] } : {}), query: s.query ?? {}, optional: s.optional, as: c.exposure === 'open' ? 'service' as const : (s.as ?? 'caller'), after: [...deps.get(n)!].sort(),
      };
    }),
    response: c.response as Record<string, ComposerNode>,
    ...(c.request ? { request: { path: c.request.path ?? {}, query: c.request.query ?? {} } } : {}),
    fields: Object.fromEntries(order.map(n => [n, info.get(n)!.fields])),
  };
}
