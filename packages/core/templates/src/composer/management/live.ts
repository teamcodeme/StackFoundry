import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/live.generated.mjs: what this replica serves right now. */
export const liveModule = (): string => GENERATED_JS + String.raw`// The definitions this replica serves (ADR 0059): replaced as a whole when the store's revision changes, and kept as they
// are while the store cannot be read.
import { BlockList, isIP } from 'node:net';
import { runCopy } from './copies.generated.mjs';
import { compile, shapeKeys, versionOf } from './definitions.generated.mjs';
import { router } from './router.generated.mjs';

/** States whose APIs have an address: a blocked one answers 503, a deprecated one works and says so. */
const ROUTED = ['published', 'blocked', 'deprecated'];

export const addressParts = value => {
  const [ip, prefix, rest] = value.split('/');
  const family = isIP(ip);
  const max = family === 4 ? 32 : 128;
  if (!family || rest !== undefined || (prefix !== undefined && (!/^\d{1,3}$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > max))) return undefined;
  return { ip, prefix: prefix === undefined ? max : Number(prefix), family: 'ipv' + family };
};

/** Blocks in force at a moment: expired ones never match, even before anyone removes them. */
function blockCheck(rows) {
  const entries = rows.map(r => {
    const until = r.expires_at ? new Date(r.expires_at).getTime() : Infinity;
    if (r.kind !== 'address') return { until, matches: (ip, claims) => claims !== undefined && claims[r.kind === 'client' ? 'azp' : 'sub'] === r.value };
    const { ip, prefix, family } = addressParts(r.value);
    const list = new BlockList();
    list.addSubnet(ip, prefix, family);
    return { until, matches: address => isIP(address) !== 0 && list.check(address, 'ipv' + isIP(address)) };
  });
  return (ip, claims) => entries.some(e => e.until > Date.now() && e.matches(ip, claims));
}

export async function createLive({ store, catalog: own, upstreams, compositions, pollMs, log }) {
  const fileNames = new Set(compositions.map(c => c.name));
  const fileShapes = compositions.flatMap(shapeKeys);
  let current = { revision: undefined, find: undefined, clients: new Map(), isBlocked: () => false, catalog: own, upstreams };
  let loading;
  let failing = false;

  function compileAll(rows, catalog) {
    const taken = new Set(fileShapes);
    const served = [];
    for (const row of rows) {
      const { api, errors } = compile(row.definition, catalog);
      if (!errors.length && (fileNames.has(row.name) || shapeKeys(row.definition).some(k => taken.has(k)))) errors.push('a generated composition now has this name or path');
      if (errors.length) { log.warn({ api: row.name, errors }, 'gateway API is not served'); continue; }
      for (const k of shapeKeys(row.definition)) taken.add(k);
      served.push(Object.assign(api, versionOf(row.definition), { state: row.state, stateChangedAt: new Date(row.state_changed_at) }, api.copy ? { execute: runCopy } : {}));
    }
    // A deprecated version names the newest published one that came after it.
    for (const api of served) {
      if (api.state !== 'deprecated') continue;
      const newer = served.filter(o => o.state === 'published' && o.family === api.family && o.number > api.number).sort((a, b) => b.number - a.number);
      if (newer.length) api.successor = newer[0];
    }
    return served;
  }

  async function load() {
    const revision = await store.revision();
    if (revision === current.revision) return;
    const [apis, clients, blocks, services] = await Promise.all([
      store.query('SELECT name, definition, state, state_changed_at FROM gateway_api WHERE state = ANY($1) ORDER BY name', [ROUTED]),
      store.query('SELECT client_id, status, apis, per_minute, per_day, per_month, p.name AS plan FROM gateway_client c LEFT JOIN gateway_plan p ON p.name = c.plan'),
      store.query('SELECT kind, value, expires_at FROM gateway_block'),
      store.query('SELECT id, url, resources FROM gateway_service'),
    ]);
    // The services of the build, and the connected ones (ADR 0068).
    const catalog = { services: Object.assign({}, own.services, Object.fromEntries(services.map(s => [s.id, s.resources]))) };
    const served = compileAll(apis, catalog);
    current = { revision, find: router(served), clients: new Map(clients.map(c => [c.client_id, { status: c.status, apis: c.apis, plan: c.plan ? { name: c.plan, limits: { minute: c.per_minute, day: c.per_day, month: c.per_month } } : undefined }])), isBlocked: blockCheck(blocks), catalog, upstreams: Object.assign({}, upstreams, Object.fromEntries(services.map(s => [s.id, s.url]))) };
    log.info({ revision, apis: served.length, blocks: blocks.length }, 'gateway definitions loaded');
  }

  async function poll() {
    if (!loading) loading = load().finally(() => { loading = undefined; });
    try {
      await loading;
      failing = false;
    } catch (err) {
      if (!failing) log.error({ err: String(err.cause?.message || err.message) }, 'the gateway store cannot be read: serving the last known definitions');
      failing = true;
    }
  }

  await poll();
  const timer = setInterval(poll, pollMs);
  timer.unref();

  return {
    ready: () => current.find !== undefined,
    catalog: () => current.catalog,
    catalogWith: (id, resources) => ({ services: Object.assign({}, current.catalog.services, { [id]: resources }) }),
    upstreams: () => current.upstreams,
    find: pathname => current.find(pathname),
    isBlocked: (ip, claims) => current.isBlocked(ip, claims),
    /**
     * A client made here must still have the API assigned: taking an API or a client away works at once, not when its
     * last token expires. Other callers (people, clients of the realm import) are judged by their roles alone.
     */
    mayCall(claims, api) {
      const known = typeof claims.azp === 'string' ? current.clients.get(claims.azp) : undefined;
      return !known || (known.status === 'active' && known.apis.includes(api.name));
    },
    planOf(claims) {
      const known = typeof claims.azp === 'string' ? current.clients.get(claims.azp) : undefined;
      return known && known.plan;
    },
    /** The same call at the version that follows a deprecated one, when its path needs no parameter this call lacks. */
    successorUrl(api, given) {
      const next = api.successor;
      if (!next) return undefined;
      const missing = next.params.some(p => given[p] === undefined);
      const path = next.path.replace(/:([A-Za-z0-9]+)/g, (_, p) => encodeURIComponent(given[p]));
      const id = api.copy && next.copy && given.id !== undefined ? '/' + encodeURIComponent(given.id) : '';
      return missing ? undefined : (next.exposure === 'open' ? '/open' : '/api/compose') + path + id;
    },
    /** Reads the store now. Twice: a load that was already running may have started before the change. */
    async refresh() { await poll(); await poll(); },
    async close() { clearInterval(timer); await loading?.catch(() => {}); },
  };
}
`;
