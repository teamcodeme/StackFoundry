import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/clients.generated.mjs: the machines that may call closed APIs. */
export const clientsModule = (): string => GENERATED_JS + String.raw`// API clients (ADR 0059): a Keycloak client with an id and a secret, and the APIs it may call. Keycloak keeps the secret;
// the store keeps the assignment, which the gateway checks on every call next to the role in the token.
import { API_NAME } from './apis.generated.mjs';
import { Refused, body } from './http.generated.mjs';

const MAX_CLIENTS = 1000;
const CLIENT_ID = /^[a-z][a-z0-9-]{1,62}$/;
const COLUMNS = 'client_id, name, status, apis, plan, created_at, created_by, updated_at, updated_by';
const view = c => ({ clientId: c.client_id, name: c.name, apis: c.apis, plan: c.plan, createdAt: c.created_at, createdBy: c.created_by, updatedAt: c.updated_at, updatedBy: c.updated_by });

export function clientRoutes({ store, compositions, keycloak, tokenUrl, refresh, used, log }) {
  const files = new Map(compositions.map(c => [c.name, c]));

  const idOf = req => {
    if (!CLIENT_ID.test(req.params.clientId)) throw new Refused(404, 'No such client.');
    return req.params.clientId;
  };

  async function read(tx, clientId, active = true) {
    const [row] = await tx.query('SELECT ' + COLUMNS + ' FROM gateway_client WHERE client_id = $1', [clientId]);
    if (!row || (active && row.status !== 'active')) throw new Refused(404, 'No client is named ' + clientId + '.');
    return row;
  }

  /** The APIs a client may be given: closed, in service, and read with the composer's own account. */
  async function assignable(tx, apis, held = []) {
    if (!Array.isArray(apis) || apis.length > 200 || apis.some(a => typeof a !== 'string' || !API_NAME.test(a))) throw new Refused(400, 'apis: expected a list of API names.');
    const unique = Array.from(new Set(apis)).sort();
    const rows = new Map((await tx.query('SELECT name, definition, state FROM gateway_api WHERE name = ANY($1)', [unique])).map(r => [r.name, r]));
    for (const a of unique) {
      const file = files.get(a);
      const row = rows.get(a);
      if (!file && !row) throw new Refused(422, 'No API is named ' + a + '.');
      if ((file || row.definition).exposure === 'open') throw new Refused(422, a + ' is open: it needs no client.');
      if (file && file.steps.some(s => s.as !== 'service')) throw new Refused(422, a + ' forwards the caller\'s token to the services, which refuse a client\'s: set as: service on its steps.');
      if (row && ['deprecated', 'retired'].includes(row.state) && !held.includes(a)) throw new Refused(422, a + ' is ' + row.state + ': it takes no new clients.');
    }
    return unique;
  }

  const list = async () => ({ items: (await store.query('SELECT ' + COLUMNS + " FROM gateway_client WHERE status = 'active' ORDER BY client_id")).map(view) });
  /** used: calls in the current minute, day and month (UTC), counted while the client has a plan. */
  const get = async req => { const row = await read(store, idOf(req)); return Object.assign(view(row), { used: used(row.client_id) }); };

  async function planned(tx, plan) {
    if (plan === null) return;
    if (typeof plan !== 'string' || !(await tx.query('SELECT 1 FROM gateway_plan WHERE name = $1', [plan.slice(0, 64)])).length) throw new Refused(422, 'plan: expected the name of a plan, or null for none.');
  }

  /** { clientId, name?, apis?, plan? }: the answer holds the client secret, once. */
  async function create(req, who, reply) {
    const { clientId, name = clientId, apis = [], plan = null } = body(req, ['clientId', 'name', 'apis', 'plan']);
    if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) throw new Refused(400, 'clientId: expected a lower-case id such as partner-portal.');
    if (typeof name !== 'string' || !name.trim() || name.length > 200) throw new Refused(400, 'name: expected 1 to 200 characters.');
    const wanted = await assignable(store, apis);
    await planned(store, plan);
    await keycloak.createClient(clientId, name);
    try {
      const clientSecret = await keycloak.secret(clientId);
      await keycloak.assign(clientId, wanted);
      const row = await store.change(who, async tx => {
        await assignable(tx, wanted);
        await planned(tx, plan);
        if ((await tx.query("SELECT count(*)::int AS n FROM gateway_client WHERE status = 'active'"))[0].n >= MAX_CLIENTS) throw new Refused(409, 'At most ' + MAX_CLIENTS + ' clients can be made here.');
        // A revoked client's id may be used again: it starts over.
        const [made] = await tx.query("INSERT INTO gateway_client (client_id, name, apis, plan, created_by, updated_by) VALUES ($1, $2, $3, $5, $4, $4) ON CONFLICT (client_id) DO UPDATE SET name = excluded.name, status = 'active', apis = excluded.apis, plan = excluded.plan, created_at = now(), created_by = excluded.created_by, updated_at = now(), updated_by = excluded.updated_by RETURNING " + COLUMNS, [clientId, name, wanted, who.actor, plan]);
        return { result: made, action: 'client.create', target: clientId, detail: { apis: wanted, plan } };
      });
      reply.code(201);
      return Object.assign(view(row), { clientSecret, tokenUrl });
    } catch (err) {
      // Nobody has the secret yet: leave nothing behind.
      await keycloak.deleteClient(clientId).catch(() => log.error({ clientId }, 'a half-made client is left in Keycloak: delete it there'));
      throw err;
    }
  }

  /** { apis }: exactly these. */
  async function assign(req, who) {
    const clientId = idOf(req);
    const wanted = await assignable(store, body(req, ['apis']).apis, (await read(store, clientId)).apis);
    await keycloak.assign(clientId, wanted);
    return view(await store.change(who, async tx => {
      const row = await read(tx, clientId);
      await assignable(tx, wanted, row.apis);
      const [next] = await tx.query('UPDATE gateway_client SET apis = $2, updated_at = now(), updated_by = $3 WHERE client_id = $1 RETURNING ' + COLUMNS, [clientId, wanted, who.actor]);
      return { result: next, action: 'client.assign', target: clientId, detail: { before: row.apis, after: wanted } };
    }));
  }

  /** { plan }: the name of a plan, or null for none. */
  async function setPlan(req, who) {
    const clientId = idOf(req);
    const { plan = null } = body(req, ['plan']);
    return view(await store.change(who, async tx => {
      const row = await read(tx, clientId);
      await planned(tx, plan);
      const [next] = await tx.query('UPDATE gateway_client SET plan = $2, updated_at = now(), updated_by = $3 WHERE client_id = $1 RETURNING ' + COLUMNS, [clientId, plan, who.actor]);
      return { result: next, action: 'client.plan', target: clientId, detail: { before: row.plan, after: plan } };
    }));
  }

  async function rotateSecret(req, who) {
    const clientId = idOf(req);
    // Audited first: a rotation that Keycloak then refuses leaves an entry, never the other way round.
    await store.change(who, async tx => { await read(tx, clientId); return { action: 'client.rotate-secret', target: clientId }; });
    return { clientId, clientSecret: await keycloak.rotateSecret(clientId), tokenUrl };
  }

  async function remove(req, who, reply) {
    const clientId = idOf(req);
    // Revoked here first, so its tokens stop working even when Keycloak is down; then removed from Keycloak (repeatable).
    if ((await read(store, clientId, false)).status === 'active') {
      await store.change(who, async tx => {
        const row = await read(tx, clientId, false);
        await tx.query("UPDATE gateway_client SET status = 'revoked', apis = '{}', plan = NULL, updated_at = now(), updated_by = $2 WHERE client_id = $1", [clientId, who.actor]);
        return { action: 'client.delete', target: clientId, detail: { apis: row.apis } };
      });
      await refresh();
    }
    await keycloak.deleteClient(clientId);
    reply.code(204);
  }

  return [
    ['GET', '/clients', list],
    ['POST', '/clients', create],
    ['GET', '/clients/:clientId', get],
    ['DELETE', '/clients/:clientId', remove],
    ['PUT', '/clients/:clientId/apis', assign],
    ['PUT', '/clients/:clientId/plan', setPlan],
    ['POST', '/clients/:clientId/secret', rotateSecret],
  ];
}
`;
