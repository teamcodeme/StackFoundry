import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/services.generated.mjs: connecting discovered services (ADR 0068). */
export const servicesModule = (): string => GENERATED_JS + String.raw`// Services of other projects (ADR 0068): found in the cluster, connected by an administrator. A connection keeps the resources
// as they were when it was made, so a change in the other project reaches no API here before someone looked at it.
import { compile } from './definitions.generated.mjs';
import { SERVICE_ID } from './discovery.generated.mjs';
import { Refused, body } from './http.generated.mjs';

const MAX_SERVICES = 200;
const COLUMNS = 'id, url, project, resources, connected_at, connected_by';

/** The services an API reads. */
export const servicesOf = def => (def.kind === 'copy' ? [def.source?.service] : Object.values(def.steps || {}).map(s => s?.service));

/** Names that came, went or changed between two catalogs: 'products', or 'products.price' for a field. */
export function difference(before, after) {
  const flat = c => new Map(Object.entries(c).flatMap(([r, v]) => [[r, v.entity]].concat(Object.entries(v.fields).map(([f, x]) => [r + '.' + f, JSON.stringify([[...x.filters].sort(), x.sortable, x.parameter])]))));
  const [a, b] = [flat(before), flat(after)];
  return { added: [...b.keys()].filter(k => !a.has(k)), removed: [...a.keys()].filter(k => !b.has(k)), changed: [...b.keys()].filter(k => a.has(k) && a.get(k) !== b.get(k)) };
}

export function serviceRoutes({ store, discovery, live, check }) {
  const idOf = req => {
    if (!SERVICE_ID.test(req.params.id)) throw new Refused(404, 'No such service.');
    return req.params.id;
  };
  const summary = resources => Object.entries(resources).map(([name, r]) => ({ name, entity: r.entity, fields: Object.keys(r.fields) }));
  const usersOf = (apis, id) => apis.filter(a => a.state !== 'retired' && servicesOf(a.definition).includes(id));

  function view(id, found, connected, apis) {
    const changes = found?.resources && connected ? difference(connected.resources, found.resources) : undefined;
    const changed = changes && Object.values(changes).some(l => l.length);
    const state = found?.problem ? 'unreadable' : !found ? 'missing' : !connected ? 'found' : changed || found.url !== connected.url ? 'changed' : 'connected';
    const [, name, namespace] = SERVICE_ID.exec(id);
    return {
      id, name, namespace, project: (found || connected).project, state, connected: connected !== undefined, problem: found?.problem || null,
      resources: summary(connected?.resources || found.resources || {}), changes: changed ? changes : null,
      usedBy: usersOf(apis, id).map(a => a.name), connectedAt: connected?.connected_at || null, connectedBy: connected?.connected_by || null,
    };
  }

  async function read(db, own) {
    const [connected, apis] = [await db.query('SELECT ' + COLUMNS + ' FROM gateway_service ORDER BY id'), await db.query('SELECT name, definition, state FROM gateway_api')];
    const found = new Map(discovery.all().map(s => [s.id, s]));
    const known = new Map(connected.map(c => [c.id, c]));
    const ids = own ? [own].filter(id => found.has(id) || known.has(id)) : [...new Set([...found.keys(), ...known.keys()])].sort();
    return ids.map(id => view(id, found.get(id), known.get(id), apis));
  }

  const list = async () => ({ items: await read(store), namespaces: discovery.namespaces(), lookedAt: discovery.lookedAt() });

  async function look() {
    await discovery.look();
    return list();
  }

  async function get(req) {
    const [item] = await read(store, idOf(req));
    if (!item) throw new Refused(404, 'No such service.');
    return item;
  }

  /** Connects a service, or takes over what changed in it. Answers whether the gateway's account may read it. */
  async function connect(req, who) {
    const id = idOf(req);
    body(req, []);
    const found = discovery.all().find(s => s.id === id);
    if (!found) throw new Refused(404, 'No service ' + id + ' is offered to this gateway now.');
    if (found.problem) throw new Refused(422, 'The service ' + id + ' cannot be connected: ' + found.problem + '.');
    await store.change(who, async tx => {
      const [before] = await tx.query('SELECT ' + COLUMNS + ' FROM gateway_service WHERE id = $1', [id]);
      if (!before && (await tx.query('SELECT count(*)::int AS n FROM gateway_service'))[0].n >= MAX_SERVICES) throw new Refused(409, 'At most ' + MAX_SERVICES + ' services can be connected.');
      const catalog = live.catalogWith(id, found.resources);
      const broken = usersOf(await tx.query('SELECT name, definition, state FROM gateway_api'), id).map(a => ({ name: a.name, errors: compile(a.definition, catalog).errors })).filter(a => a.errors.length);
      if (broken.length) throw new Refused(409, 'These APIs use what the service no longer has. Change them first: ' + broken.map(a => a.name).join(', ') + '.', broken.flatMap(a => a.errors.map(e => a.name + ': ' + e)));
      await tx.query('INSERT INTO gateway_service (id, url, project, resources, connected_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET url = excluded.url, project = excluded.project, resources = excluded.resources, connected_at = now(), connected_by = excluded.connected_by', [id, found.url, found.project, JSON.stringify(found.resources), who.actor]);
      return { action: before ? 'service.update' : 'service.connect', target: id, detail: before ? difference(before.resources, found.resources) : { resources: Object.keys(found.resources) } };
    });
    return Object.assign(await get(req), { access: await check(id, found, who.requestId) });
  }

  async function disconnect(req, who, reply) {
    const id = idOf(req);
    await store.change(who, async tx => {
      const users = usersOf(await tx.query('SELECT name, definition, state FROM gateway_api'), id);
      if (users.length) throw new Refused(409, 'These APIs still use it: ' + users.map(a => a.name).join(', ') + '.');
      if (!(await tx.query('DELETE FROM gateway_service WHERE id = $1 RETURNING id', [id])).length) throw new Refused(404, 'The service ' + id + ' is not connected.');
      return { action: 'service.disconnect', target: id };
    });
    reply.code(204);
  }

  return [
    ['GET', '/services', list],
    ['POST', '/services/look', look],
    ['GET', '/services/:id', get],
    ['POST', '/services/:id/connect', connect],
    ['DELETE', '/services/:id', disconnect],
  ];
}
`;
