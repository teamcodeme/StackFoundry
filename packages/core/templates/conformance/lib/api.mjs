// The service as its callers see it: requests, access tokens, tenants, and records made through the API.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkAnswer, operations } from './contract.mjs';
import { TYPE as MESSAGE_PACK, decode } from './messagepack.mjs';
import { createKey, run, signToken } from './service.mjs';

export const model = JSON.parse(readFileSync(new URL('../model.generated.json', import.meta.url), 'utf8'));
export const multiTenant = model.tenancy.mode !== 'single';

const BASE_URL = process.env.CONFORMANCE_URL;
if (!BASE_URL) throw new Error('Start the suites with tests/conformance/run.generated.mjs.');
const secrets = JSON.parse(process.env.CONFORMANCE_SECRETS);
const PLATFORM = '/api/platform/tenants';
const PROJECT = new URL('../../../', import.meta.url);

/** Why no record of an entity can be made through the API, or undefined. */
export function blocker(entity, path = []) {
  if (!entity.actions.includes('create')) return `${entity.name} is read-only`;
  if (entity.blocker) return entity.blocker;
  if (path.includes(entity)) return `${entity.name} requires itself`;
  return entity.references.filter(r => r.required).map(r => (r.target ? blocker(entityNamed(r.target), [...path, entity]) : undefined)).find(Boolean);
}

export function entityNamed(name) {
  const entity = model.entities.find(e => e.name === name);
  assert.ok(entity, `the model has no ${name}`);
  return entity;
}

/** Entities whose records the suites can make, and that satisfy a condition. */
export const usable = (condition = () => true) => model.entities.filter(e => !blocker(e) && condition(e));

/** The path of an operation that belongs to the platform where there are tenants, and to the administrators where not. */
export function pathEnding(end) {
  const found = operations().find(([, path]) => path.endsWith(end));
  assert.ok(found, `the contract has no ${end}`);
  return found[1];
}

/** Waits until a condition holds, and fails when it takes too long. */
export async function until(what, condition, limitMs = 10_000) {
  for (const limit = Date.now() + limitMs; Date.now() < limit; await sleep(50)) {
    const result = await condition();
    if (result) return result;
  }
  return assert.fail(`${what} did not happen within ${limitMs / 1000} seconds`);
}

/** A field that a change can set to another value: [name, value]. */
export function editOf(entity) {
  const field = entity.fields.find(f => !f.version && !f.unique && f.examples.length > 1 && !f.write && !f.read);
  return field ? { [field.name]: field.examples[1] } : {};
}

const used = new Map();
/** A valid value of a field; values of unique fields differ from call to call. */
export function valueOf(field) {
  if (!field.unique) return field.examples[0];
  const counter = (used.get(field) ?? 0) + 1;
  used.set(field, counter);
  if (field.kind === 'uuid') return randomUUID();
  if (field.kind === 'integer' || field.kind === 'long') return field.examples[0] + counter;
  if (!field.free) return field.examples[counter % field.examples.length];
  const suffix = `-${counter}-${randomUUID().slice(0, 8)}`;
  const max = field.maxLength ?? 255;
  return (String(field.examples[0]).slice(0, Math.max(0, max - suffix.length)) + suffix).slice(0, max);
}

const EPOCH = new Set(['instant', 'zonedDateTime']);
/** Fails unless the service gave back a value as it was sent. */
export function assertSame(field, actual, expected) {
  if (expected === null || actual === null) return assert.equal(actual, expected, field.name);
  if (EPOCH.has(field.kind)) return assert.equal(Date.parse(actual), Date.parse(expected), field.name);
  if (field.kind === 'decimal') return assert.equal(Number(actual), Number(expected), field.name);
  if (field.kind === 'float' || field.kind === 'double') return assert.ok(Math.abs(actual - expected) < 1e-3, `${field.name}: ${actual} is not ${expected}`);
  return assert.deepEqual(actual, expected, field.name);
}

/** Records of one entity, as one caller in one tenant sees them. */
class Records {
  constructor(api, entity, caller) {
    this.api = api;
    this.entity = entity;
    this.base = `/api/${entity.resource}`;
    this.caller = caller;
  }

  call(method, path = '', body = undefined, options = {}) {
    return this.api.request(method, this.base + path, { ...this.caller, body, ...options });
  }

  /** The body of an answer that must have this status. */
  async expect(status, method, path, body, options) {
    const response = await this.call(method, path, body, options);
    assert.equal(response.status, status, `${method} ${this.base}${path ?? ''}: ${response.status} ${JSON.stringify(response.body)?.slice(0, 500)}`);
    return response.body;
  }

  /** A body that the create accepts. Records that it must refer to are made first; other services know every id. */
  async body(changes = {}) {
    const out = {};
    for (const field of this.entity.fields) {
      if (field.version || field.examples.length === 0) continue;
      out[field.name] = valueOf(field);
      if (field.kind === 'imageBlob') out[`${field.name}ContentType`] = 'image/png';
    }
    for (const reference of this.entity.references.filter(r => r.required && r.target && !(r.property in changes))) {
      const target = reference.single ? await this.sibling(reference.target).create() : await this.sibling(reference.target).standing();
      out[reference.property] = reference.many ? [target.id] : target.id;
    }
    return { ...out, ...changes };
  }

  async create(changes = {}) {
    const record = await this.expect(201, 'POST', '', await this.body(changes));
    this.api.made.push([this, record.id]);
    return record;
  }

  /** A record that others may refer to: always the same one, because the valid values of a unique field can be few. */
  async standing() {
    const key = `${this.entity.name} ${this.caller.tenant}`;
    if (!this.api.standing.has(key)) this.api.standing.set(key, await this.create());
    return this.api.standing.get(key);
  }

  /** A changed record. */
  edit(record, changes = editOf(this.entity)) {
    return this.expect(200, 'PATCH', `/${record.id}`, { ...changes, ...this.version(record) });
  }

  read(id) {
    return this.expect(200, 'GET', `/${id}`);
  }

  async ids(query) {
    return (await this.expect(200, 'GET', `?${query}`)).items.map(item => item.id);
  }

  /** Another entity in the same tenant. */
  sibling(name) {
    return this.api.records(name, this.caller.tenant ?? this.api.tenant);
  }

  /** The same records as another caller sees them. */
  as(token) {
    return new Records(this.api, this.entity, { ...this.caller, token });
  }

  /** The version that a change must name, if the entity has one. */
  version(record) {
    const { version } = this.entity;
    return version ? { [version]: record[version] } : {};
  }
}

export class Api {
  /** A client with a tenant of its own, where the service has tenants. */
  static async connect() {
    const api = new Api();
    if (multiTenant) api.tenant = await api.createTenant();
    return api;
  }

  made = [];
  standing = new Map();
  tenant = undefined;

  /**
   * One request. `tenant`: null sends none, undefined sends the tenant of this client. The answer must be one that the
   * contract describes.
   */
  async request(method, path, { token, tenant = this.tenant, body, raw, headers = {} } = {}) {
    const sent = { ...headers };
    if (token) sent.authorization = `Bearer ${token}`;
    if (tenant && model.tenancy.header) sent[model.tenancy.header] = tenant;
    if (body !== undefined) sent['content-type'] ??= 'application/json';
    const answer = await fetch(BASE_URL + path, { method, headers: sent, redirect: 'manual', body: body === undefined ? raw : JSON.stringify(body) });
    const bytes = Buffer.from(await answer.arrayBuffer());
    const type = answer.headers.get('content-type') ?? '';
    // Text, because a TextDecoder drops the byte order mark of a CSV file.
    const text = bytes.toString('utf8');
    const parsed = () => {
      if (bytes.length === 0) return undefined;
      if (type === MESSAGE_PACK) return decode(bytes);
      return /json(;|$)/.test(type) && !type.includes('ndjson') ? JSON.parse(text) : text;
    };
    const response = { status: answer.status, headers: Object.fromEntries(answer.headers), bytes, body: parsed() };
    checkAnswer(method, path, response);
    return response;
  }

  /** An access token. Where there are tenants, its subject becomes a member of `member` with `tenantRoles`. */
  async token(roles = [], { sub = `user-${randomUUID()}`, member = this.tenant, tenantRoles = roles, ...claims } = {}) {
    if (member) await this.join(member, sub, tenantRoles.filter(role => role !== model.tenancy.platformRole));
    return this.sign(roles, { sub, ...claims });
  }

  /** Every role of the policies but the platform's: a caller who may do everything within a tenant. */
  admin(claims) {
    return this.token(model.roles, claims);
  }

  platform() {
    return this.sign([model.tenancy.platformRole], { sub: 'platform-operator' });
  }

  sign(roles, claims, key = secrets.key) {
    const now = Math.floor(Date.now() / 1000);
    return signToken(key, { iss: secrets.issuer, aud: secrets.audience, iat: now, exp: now + 600, jti: randomUUID(), ...(model.auth === 'keycloak' ? { realm_access: { roles } } : { roles }), ...claims });
  }

  /** An administrator of the platform where there are tenants, of the service where not: [token, tenant]. */
  async operator(claims) {
    return multiTenant ? { token: this.sign([model.tenancy.platformRole], { sub: `operator-${randomUUID()}`, ...claims }), tenant: null } : { token: await this.admin(claims) };
  }

  /** Tokens that nobody may accept, by what is wrong with them. */
  badTokens() {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const stranger = { ...createKey(model.auth === 'jwt'), ...(secrets.key.kid ? { kid: secrets.key.kid } : {}) };
    const unsigned = this.sign(model.roles, { sub: 'x' }).split('.');
    unsigned[0] = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    return {
      'signed by a stranger': this.sign(model.roles, { sub: 'x' }, stranger),
      expired: this.sign(model.roles, { sub: 'x', iat: past, exp: past + 60 }),
      'for another audience': this.sign(model.roles, { sub: 'x', aud: 'someone-else' }),
      'of another issuer': this.sign(model.roles, { sub: 'x', iss: 'https://evil.example' }),
      unsigned: `${unsigned[0]}.${unsigned[1]}.`,
      'not a token': 'not.a.jwt',
    };
  }

  async operate(method, path, body, status) {
    const response = await this.request(method, PLATFORM + path, { token: this.platform(), tenant: null, body });
    assert.equal(response.status, status, `${method} ${PLATFORM}${path}: ${JSON.stringify(response.body)}`);
    return response.body;
  }

  /** A new tenant that is ready for work. Returns its id. */
  async createTenant() {
    const { id } = await this.operate('POST', '', { slug: `conformance-${randomUUID().slice(0, 8)}`, name: 'Conformance' }, 201);
    if (model.service.provision) {
      await run([...model.service.provision, id], { cwd: new URL(`${model.service.directory}/`, PROJECT), env: { ...process.env, DATABASE_URL: process.env.CONFORMANCE_OWNER_DATABASE_URL ?? process.env.DATABASE_URL } });
    }
    await this.join(id, this.administratorOf(id), model.roles);
    return id;
  }

  join(tenant, subject, roles) {
    return this.operate('PUT', `/${tenant}/members/${subject}`, { roles }, 200);
  }

  /** Records of an entity as an administrator sees them. Shared reference data belongs to the platform, not to a tenant. */
  records(name, tenant = this.tenant) {
    const entity = entityNamed(name);
    if (multiTenant && entity.global) return new Records(this, entity, { token: this.platform(), tenant: null });
    return new Records(this, entity, { token: this.sign(model.roles, { sub: this.administratorOf(tenant) }), tenant });
  }

  administratorOf(tenant) {
    return tenant ? `administrator-${tenant}` : 'administrator';
  }

  /** Removes what a test made, newest first: some unique fields have few valid values. */
  async clear() {
    this.standing.clear();
    for (const [records, id] of this.made.splice(0).reverse()) if (records.entity.actions.includes('delete')) await records.call('DELETE', `/${id}`);
  }
}
