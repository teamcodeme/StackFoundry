import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/apis.generated.mjs: APIs, their lifecycle and their revisions. */
export const apisModule = (): string => GENERATED_JS + String.raw`// APIs made at runtime (ADR 0059): copies and compositions, their lifecycle and their revisions.
import { run } from '../engine.generated.mjs';
import { runCopy } from './copies.generated.mjs';
import { compile, shapeKeys, versionOf } from './definitions.generated.mjs';
import { Refused, body } from './http.generated.mjs';

const MAX_APIS = 1000;
export const API_NAME = /^[a-z][a-z0-9-]{0,62}$/;

/** The lifecycle, as in WSO2 API Manager. Retired is final: only deleting is left. */
export const LIFECYCLE = {
  draft: ['published'],
  published: ['draft', 'blocked', 'deprecated'],
  blocked: ['published', 'deprecated', 'retired'],
  deprecated: ['published', 'retired'],
  retired: [],
};
const COLUMNS = 'name, definition, state, state_changed_at, revision, created_at, created_by, updated_at, updated_by';
const exposureOf = def => def.exposure || 'authenticated';
const urlOf = def => (exposureOf(def) === 'open' ? '/open' : '/api/compose') + def.path;

export function apiRoutes({ store, catalog, compositions, keycloak, preview }) {
  const files = new Map(compositions.map(c => [c.name, c]));
  const fileShapes = new Map(compositions.flatMap(c => shapeKeys(c).map(k => [k, c.name])));

  const nameOf = req => {
    if (!API_NAME.test(req.params.name)) throw new Refused(404, 'No such API.');
    return req.params.name;
  };
  const checked = def => {
    const { api, errors } = compile(def, catalog);
    if (errors.length) throw new Refused(422, 'The definition has ' + errors.length + (errors.length === 1 ? ' problem.' : ' problems.'), errors);
    return api;
  };
  const view = row => ({
    name: row.name, source: 'runtime', kind: row.definition.kind, version: 'v' + versionOf(row.definition).number, versionOf: row.definition.versionOf || null, state: row.state, next: LIFECYCLE[row.state], exposure: exposureOf(row.definition), url: urlOf(row.definition),
    role: exposureOf(row.definition) === 'open' ? null : 'api:' + row.name, revision: row.revision, definition: row.definition, problems: compile(row.definition, catalog).errors,
    stateChangedAt: row.state_changed_at, createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at, updatedBy: row.updated_by,
  });
  const fileView = c => ({
    name: c.name, source: 'file', kind: 'composition', state: 'published', next: [], exposure: c.exposure, role: c.exposure === 'open' ? null : c.role,
    url: urlOf({ exposure: c.exposure, path: c.path.replace(/:([A-Za-z0-9]+)/g, '{$1}') }),
  });

  async function read(tx, name) {
    const [row] = await tx.query('SELECT ' + COLUMNS + ' FROM gateway_api WHERE name = $1', [name]);
    if (!row) throw new Refused(404, files.has(name) ? name + ' comes from compositions/' + name + '.composition.yaml: change it there.' : 'No API is named ' + name + '.');
    return row;
  }

  /** Names and paths are unique, drafts included, so publishing never fails on a path. Runs under the state lock. */
  async function assertFree(tx, def) {
    if (files.has(def.name)) throw new Refused(409, 'compositions/' + def.name + '.composition.yaml already has this name.');
    const others = await tx.query('SELECT name, definition, state FROM gateway_api WHERE name <> $1', [def.name]);
    if (others.length >= MAX_APIS) throw new Refused(409, 'At most ' + MAX_APIS + ' APIs can be made here.');
    const taken = new Map(others.filter(o => o.state !== 'retired').flatMap(o => shapeKeys(o.definition).map(k => [k, o.name])));
    for (const k of shapeKeys(def)) {
      const other = fileShapes.get(k) || taken.get(k);
      if (other) throw new Refused(409, 'The API ' + other + ' already serves this path.');
    }
  }

  /** People get a closed API through its role in Keycloak, so the role exists before the API is served. */
  const ensureRole = async (name, def, state) => { if (exposureOf(def) !== 'open' && !['draft', 'retired'].includes(state)) await keycloak.ensureRole(name); };

  /** Saves a definition as the next revision. */
  async function saveRevision(tx, row, def, who) {
    if (row.state === 'retired') throw new Refused(409, row.name + ' is retired.');
    checked(def);
    await assertFree(tx, def);
    const [saved] = await tx.query('UPDATE gateway_api SET definition = $2, revision = revision + 1, updated_at = now(), updated_by = $3 WHERE name = $1 RETURNING ' + COLUMNS, [row.name, JSON.stringify(def), who.actor]);
    await tx.query('INSERT INTO gateway_revision (api_name, revision, definition, created_by) VALUES ($1, $2, $3, $4)', [saved.name, saved.revision, JSON.stringify(def), who.actor]);
    return saved;
  }

  const list = async () => ({ items: compositions.map(fileView).concat((await store.query('SELECT ' + COLUMNS + ' FROM gateway_api ORDER BY name')).map(view)) });

  const get = async req => {
    const name = nameOf(req);
    return files.has(name) ? fileView(files.get(name)) : view(await read(store, name));
  };

  /** { definition } */
  async function create(req, who, reply) {
    const def = body(req, ['definition']).definition;
    checked(def);
    const row = await store.change(who, async tx => {
      await assertFree(tx, def);
      if ((await tx.query('SELECT 1 FROM gateway_api WHERE name = $1', [def.name])).length) throw new Refused(409, 'An API is already named ' + def.name + '.');
      const [made] = await tx.query('INSERT INTO gateway_api (name, definition, created_by, updated_by) VALUES ($1, $2, $3, $3) RETURNING ' + COLUMNS, [def.name, JSON.stringify(def), who.actor]);
      await tx.query('INSERT INTO gateway_revision (api_name, revision, definition, created_by) VALUES ($1, 1, $2, $3)', [def.name, JSON.stringify(def), who.actor]);
      return { result: made, action: 'api.create', target: def.name, detail: { definition: def } };
    });
    reply.code(201);
    return view(row);
  }

  /** { definition, revision }: revision is the one that was read, so no one else's change is lost. */
  async function update(req, who) {
    const name = nameOf(req);
    const { definition, revision } = body(req, ['definition', 'revision']);
    checked(definition);
    if (definition.name !== name) throw new Refused(400, 'An API keeps its name: its role and clients depend on it. Make a new one instead.');
    if (!Number.isInteger(revision)) throw new Refused(400, 'revision: send the revision you read, so no one else\'s change is lost.');
    await ensureRole(name, definition, (await read(store, name)).state);
    return view(await store.change(who, async tx => {
      const row = await read(tx, name);
      if (revision !== row.revision) throw new Refused(409, name + ' was changed by someone else (now at revision ' + row.revision + '). Read it again.');
      const saved = await saveRevision(tx, row, definition, who);
      return { result: saved, action: 'api.update', target: name, detail: { revision: saved.revision } };
    }));
  }

  /** { exposure: 'open' | 'authenticated', rateLimit?: { perMinute } }: opens or closes an API. */
  async function setExposure(req, who) {
    const name = nameOf(req);
    const b = body(req, ['exposure', 'rateLimit']);
    const next = def => Object.assign({}, def, { exposure: b.exposure }, b.rateLimit === undefined ? {} : { rateLimit: b.rateLimit });
    const before = await read(store, name);
    checked(next(before.definition));
    await ensureRole(name, next(before.definition), before.state);
    return view(await store.change(who, async tx => {
      const row = await read(tx, name);
      const saved = await saveRevision(tx, row, next(row.definition), who);
      return { result: saved, action: b.exposure === 'open' ? 'api.open' : 'api.close', target: name, detail: { revision: saved.revision, before: exposureOf(row.definition) } };
    }));
  }

  /** { version }: a draft of the next version, next to this one. Each version has its own role, clients and lifecycle. */
  async function addVersion(req, who, reply) {
    const { version } = body(req, ['version']);
    const { definition: from } = await read(store, nameOf(req));
    const { family, number } = versionOf(from);
    const wanted = typeof version === 'string' && /^v[1-9]\d{0,2}$/.test(version) ? Number(version.slice(1)) : 0;
    if (wanted < 2 || wanted === number) throw new Refused(400, 'version: expected the version to make, such as v' + (number + 1) + '.');
    const path = from.version ? from.path.slice(from.version.length + 1) : from.path;
    const def = Object.assign({}, from, { name: family + '-' + version, versionOf: family, version, path: '/' + version + path });
    return create({ body: { definition: def } }, who, reply);
  }

  /** { state, deprecateOlder? }: publishing a version can deprecate the published ones before it in the same step. */
  async function setState(req, who) {
    const name = nameOf(req);
    const { state, deprecateOlder = false } = body(req, ['state', 'deprecateOlder']);
    if (typeof deprecateOlder !== 'boolean' || (deprecateOlder && state !== 'published')) throw new Refused(400, 'deprecateOlder: true or false, when publishing.');
    if (typeof state !== 'string' || !Object.prototype.hasOwnProperty.call(LIFECYCLE, state)) throw new Refused(400, 'state: expected ' + Object.keys(LIFECYCLE).join(', ') + '.');
    const before = await read(store, name);
    if (state === 'published') checked(before.definition);
    await ensureRole(name, before.definition, state);
    return view(await store.change(who, async tx => {
      const row = await read(tx, name);
      if (!LIFECYCLE[row.state].includes(state)) throw new Refused(409, 'A ' + row.state + ' API cannot become ' + state + ' (next: ' + (LIFECYCLE[row.state].join(', ') || 'nothing') + ').');
      if (state === 'published') { checked(row.definition); await assertFree(tx, row.definition); }
      const [saved] = await tx.query('UPDATE gateway_api SET state = $2, state_changed_at = now(), updated_at = now(), updated_by = $3 WHERE name = $1 RETURNING ' + COLUMNS, [name, state, who.actor]);
      const detail = { before: row.state };
      if (deprecateOlder) {
        const own = versionOf(row.definition);
        const published = await tx.query("SELECT name, definition FROM gateway_api WHERE state = 'published' AND name <> $1 AND (name = $2 OR definition->>'versionOf' = $2)", [name, own.family]);
        detail.deprecated = published.filter(o => versionOf(o.definition).number < own.number).map(o => o.name);
        await tx.query("UPDATE gateway_api SET state = 'deprecated', state_changed_at = now(), updated_at = now(), updated_by = $2 WHERE name = ANY($1)", [detail.deprecated, who.actor]);
      }
      return { result: saved, action: 'api.' + state, target: name, detail };
    }));
  }

  async function revisions(req) {
    const name = nameOf(req);
    await read(store, name);
    return { items: await store.query('SELECT revision, definition, created_at AS "createdAt", created_by AS "createdBy" FROM gateway_revision WHERE api_name = $1 ORDER BY revision DESC LIMIT 200', [name]) };
  }

  /** Brings an earlier revision back as a new one, so the history stays complete. */
  async function restore(req, who) {
    const name = nameOf(req);
    const wanted = Number(req.params.revision);
    const revision = async tx => {
      const [found] = Number.isInteger(wanted) && wanted > 0 && wanted < 2 ** 31 ? await tx.query('SELECT definition FROM gateway_revision WHERE api_name = $1 AND revision = $2', [name, wanted]) : [];
      if (!found) throw new Refused(404, name + ' has no such revision.');
      return found.definition;
    };
    await ensureRole(name, await revision(store), (await read(store, name)).state);
    return view(await store.change(who, async tx => {
      const saved = await saveRevision(tx, await read(tx, name), await revision(tx), who);
      return { result: saved, action: 'api.restore', target: name, detail: { from: wanted, revision: saved.revision } };
    }));
  }

  async function remove(req, who, reply) {
    const name = nameOf(req);
    const assertGone = row => { if (!['draft', 'retired'].includes(row.state)) throw new Refused(409, name + ' is ' + row.state + ': retire it, or take it back to draft, first.'); };
    assertGone(await read(store, name));
    // The role goes first: a later API with this name must not inherit who could call this one.
    await keycloak.deleteRole(name);
    await store.change(who, async tx => {
      const row = await read(tx, name);
      assertGone(row);
      await tx.query('DELETE FROM gateway_api WHERE name = $1', [name]);
      await tx.query('UPDATE gateway_client SET apis = array_remove(apis, $1) WHERE $1 = ANY(apis)', [name]);
      return { action: 'api.delete', target: name, detail: { definition: row.definition } };
    });
    reply.code(204);
  }

  const texts = (v, what) => {
    if (v === undefined) return {};
    if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.values(v).some(x => typeof x !== 'string' || !x.length || x.length > 200)) throw new Refused(400, what + ': expected text values.');
    return v;
  };

  /** { definition, params?, query? }: runs a definition once without saving it. */
  async function tryOut(req, who) {
    const b = body(req, ['definition', 'params', 'query']);
    const api = checked(b.definition);
    const params = texts(b.params, 'params');
    const missing = api.params.filter(p => !Object.prototype.hasOwnProperty.call(params, p));
    if (missing.length) throw new Refused(400, 'params: missing ' + missing.join(', ') + '.');
    req.log.info({ actor: who.actor, api: api.name, requestId: who.requestId }, 'gateway preview');
    const ctx = preview(api, who.requestId);
    const { body: data, partial } = api.copy ? await runCopy(api, params, ctx, texts(b.query, 'query')) : await run(api, params, ctx, texts(b.query, 'query'));
    return { data, partial };
  }

  return [
    ['GET', '/catalog', async () => catalog],
    ['GET', '/apis', list],
    ['POST', '/apis', create],
    ['POST', '/preview', tryOut],
    ['GET', '/apis/:name', get],
    ['PUT', '/apis/:name', update],
    ['DELETE', '/apis/:name', remove],
    ['POST', '/apis/:name/exposure', setExposure],
    ['POST', '/apis/:name/state', setState],
    ['POST', '/apis/:name/versions', addVersion],
    ['GET', '/apis/:name/revisions', revisions],
    ['POST', '/apis/:name/revisions/:revision/restore', restore],
  ];
}
`;
