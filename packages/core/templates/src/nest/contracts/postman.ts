/**
 * The API as a Postman collection (ADR 0074), format v2.1: Postman, Newman, Insomnia and Bruno import it. It is made from the
 * OpenAPI document, so it always has the same requests; the model adds bodies that pass validation.
 */
import type { ProjectModel } from '../model.js';
import { exampleValue, file } from '../shared/code.js';
import { openapiDocument } from './contracts.js';

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
/** Headers that carry a secret of the environment. */
const HEADERS: Readonly<Record<string, string>> = { 'X-Jobs-Token': '{{jobsToken}}' };
/** An id that no record has. */
const NO_ID = '00000000-0000-4000-8000-000000000000';

interface Schema {
  readonly $ref?: string;
  readonly type?: string;
  readonly format?: string;
  readonly enum?: readonly unknown[];
  readonly default?: unknown;
  readonly minimum?: number;
  readonly minLength?: number;
  readonly minItems?: number;
  readonly nullable?: boolean;
  readonly items?: Schema;
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, Schema>>;
}
interface Parameter { readonly name: string; readonly in: 'path' | 'query' | 'header'; readonly required?: boolean; readonly schema: Schema; readonly description?: string }
interface Operation {
  readonly tags: readonly string[];
  readonly operationId: string;
  readonly summary?: string;
  readonly description?: string;
  readonly security?: readonly unknown[];
  readonly parameters?: readonly Parameter[];
  readonly requestBody?: { readonly content: Readonly<Record<string, { readonly schema: Schema }>> };
  readonly responses: Readonly<Record<string, { readonly description?: string; readonly content?: Readonly<Record<string, unknown>> }>>;
}
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** `updateManyProduct` -> `Update many product`. */
const label = (id: string): string => {
  const words = id.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words[0]!.toUpperCase() + words.slice(1);
};
const idVariable = (e: Pick<Resource, 'camel'>): string => `{{${e.camel}Id}}`;
const script = (listen: 'test' | 'prerequest', ...exec: string[]) => ({ listen, script: { type: 'text/javascript', exec } });
const json = (value: unknown): string => file(JSON.stringify(value, null, 2));

/** The body of a request that makes another record next to the first one differs in every unique value. */
const COPIES: Readonly<Record<string, number>> = { clone: 1, createMany: 2 };
/** JSON has no variables, so a number of the environment is written as "<<name>>" first. */
const numberVariable = (name: string): string => `<<${name}>>`;
const bodyText = (value: unknown): string => JSON.stringify(value, null, 2).replace(/"<<(\w+)>>"/g, '{{$1}}');

/** What the collection needs to know of an entity, relational or document. */
interface Resource {
  readonly name: string;
  readonly camel: string;
  readonly creatable: boolean;
  /** Ids, besides the first one, of records that a run makes. */
  readonly extra: readonly ('CopyId' | 'BulkId')[];
  readonly version: string | undefined;
  /** Valid values: `more` holds others for a unique field, `media` the type of an image. */
  readonly fields: readonly { readonly name: string; readonly value: unknown; readonly more: readonly unknown[] | undefined; readonly media?: string | undefined }[];
  readonly references: readonly { readonly property: string; readonly target: string; readonly required: boolean }[];
}

function resources(m: ProjectModel): Resource[] {
  const relational = m.entities.map((e): Resource => ({
    name: e.name, camel: e.camel, creatable: e.actions.includes('create'), extra: ['CopyId', 'BulkId'], version: e.fields.find(f => f.version)?.name,
    fields: e.fields.filter(f => !f.version).map(f => ({ name: f.name, value: exampleValue(f.example), more: f.unique ? f.examples.slice(1).map(exampleValue) : undefined, media: f.kind === 'imageBlob' ? `${f.name}ContentType` : undefined })),
    references: e.relations.filter(r => r.dtoProperty && r.side !== 'many-to-many-owner').map(r => ({ property: r.dtoProperty!, target: r.target, required: r.required })),
  }));
  const documents = (m.documents?.entities ?? []).map((d): Resource => ({
    name: d.name, camel: d.camel, creatable: d.actions.includes('create'), extra: ['BulkId'], version: d.versionField,
    fields: d.fields.filter(f => !f.version && !f.reference).map(f => ({ name: f.name, value: exampleValue(f.example), more: f.unique ? [exampleValue(f.example2)] : undefined })),
    references: d.fields.filter(f => f.reference).map(f => ({ property: f.name, target: f.reference!.entity, required: f.required })),
  }));
  return referencedFirst([...relational, ...documents]);
}

/** Values the model knows better than the schema: valid examples of the fields, and variables for the references. */
function knownValues(all: readonly Resource[], e: Resource, operation: string): Map<string, unknown> {
  const copy = COPIES[operation];
  const known = new Map<string, unknown>([['id', idVariable(e)], ['ids', operation === 'deleteMany' ? e.extra.map(id => `{{${e.camel}${id}}}`) : [idVariable(e)]]]);
  for (const f of e.fields) {
    if (operation === 'clone' && !f.more) continue;
    const value = copy !== undefined && f.more ? f.more[copy - 1] : f.value;
    if (value === undefined) continue;
    known.set(f.name, value);
    if (f.media) known.set(f.media, 'image/png');
  }
  if (operation === 'clone') return known;
  if (e.version) known.set(e.version, numberVariable(`${e.camel}Version`));
  for (const r of e.references) {
    const target = all.find(x => x.name === r.target);
    if (target) known.set(r.property, idVariable(target));
  }
  return known;
}

/** A value that fits a schema. Optional properties appear only where the model has an example for them. */
function sample(schema: Schema, document: Record<string, unknown>, known: ReadonlyMap<string, unknown>): unknown {
  if (schema.$ref) {
    const all = (document['components'] as { schemas: Record<string, Schema> }).schemas;
    return sample(all[schema.$ref.split('/').pop()!]!, document, known);
  }
  if (schema.default !== undefined) return schema.default;
  if (schema.enum) return schema.enum[0];
  switch (schema.type) {
    case 'object': {
      const required = new Set(schema.required ?? []);
      return Object.fromEntries(Object.entries(schema.properties ?? {}).flatMap(([name, property]) => {
        const reference = property.format === 'uuid' && name !== 'id';
        if (!required.has(name) && (reference || !known.has(name))) return [];
        return [[name, known.has(name) ? known.get(name) : sample(property, document, known)]];
      }));
    }
    case 'array': return schema.items && schema.minItems ? [sample(schema.items, document, known)] : [];
    case 'integer': case 'number': return schema.minimum ?? 1;
    case 'boolean': return true;
    default:
      if (schema.format === 'uuid') return NO_ID;
      if (schema.format === 'date-time') return '2027-01-01T00:00:00.000Z';
      return 'text'.padEnd(schema.minLength ?? 0, 'x');
  }
}

/** What later requests need of an answer: the ids of the records it made, and the version that the next change must name. */
function remember(e: Resource, action: string): string[] {
  const { version } = e;
  const versions = version === undefined || !['create', 'get', 'replace', 'update', 'replaceMany', 'updateMany'].includes(action) ? [] : [['Version', version]];
  const ids = action === 'create' ? [['Id', 'id']] : action === 'clone' ? [['CopyId', 'id']] : action === 'createMany' ? [['BulkId', 'id']] : [];
  const set = [...ids, ...versions].map(([suffix, field]) => `  pm.environment.set('${e.camel}${suffix}', record.${field});`);
  return set.length ? ['if (pm.response.code < 300) {', '  const record = [].concat(pm.response.json())[0];', ...set, '}'] : [];
}

/** Another state than the first, for the field that the request moves. */
function secondState(m: ProjectModel, e: Resource, schema: Schema): unknown {
  const field = m.entities.find(x => x.name === e.name)?.fields.find(f => f.name === schema.properties?.['field']?.enum?.[0]);
  return exampleValue(field?.example2) ?? exampleValue(field?.example);
}

function request(m: ProjectModel, all: readonly Resource[], document: Record<string, unknown>, path: string, method: Method, operation: Operation): Record<string, unknown> {
  const entity = all.find(e => operation.tags[0] === e.name);
  const parameters = operation.parameters ?? [];
  const [media, content] = Object.entries(operation.requestBody?.content ?? {})[0] ?? [];
  const action = entity ? operation.operationId.slice(0, -entity.name.length) : operation.operationId;
  const known = entity ? knownValues(all, entity, action) : new Map<string, unknown>();
  if (/tenant/i.test(operation.operationId)) { known.set('id', '{{tenantId}}'); known.set('slug', 'example-tenant'); known.set('name', 'Example tenant'); }
  // A pivot needs two different fields; an example rule must not change what anybody may do.
  const column = parameters.find(p => p.name === 'column')?.schema.enum;
  if (column?.[1] !== undefined) known.set('column', column[1]);
  if (action === 'transition') known.set('to', secondState(m, entity!, content!.schema));
  if (action === 'createAccessRule' || action === 'replaceAccessRule') { known.set('permission', `${m.entities[0]!.kebab}:read`); known.set('role', 'ROLE_EXAMPLE'); }
  if (operation.operationId === 'login') { known.set('username', '{{username}}'); known.set('password', '{{password}}'); }
  const text = (p: Parameter): string => String(known.get(p.name) ?? sample(p.schema, document, known));
  const described = (p: Parameter) => (p.description === undefined ? {} : { description: p.description });
  const about = [operation.summary, operation.description].filter(Boolean);

  const header: Record<string, unknown>[] = parameters.filter(p => p.in === 'header').map(p => ({ key: p.name, value: HEADERS[p.name] ?? (p.name === m.tenancy.header ? '{{tenantId}}' : text(p)), ...described(p), ...(p.required || p.name in HEADERS || p.name === m.tenancy.header ? {} : { disabled: true }) }));

  const segments = path.slice(1).split('/').map(s => s.replace(/^\{(.+)\}$/, ':$1'));
  // Optional parameters are listed but switched off.
  const query = parameters.filter(p => p.in === 'query').map(p => ({ key: p.name, value: p.schema.default === undefined && !p.required && !p.schema.enum ? '' : text(p), ...described(p), ...(p.required ? {} : { disabled: true }) }));
  const variable = parameters.filter(p => p.in === 'path').map(p => ({ key: p.name, value: text(p), ...described(p) }));
  const used = query.filter(p => !('disabled' in p)).map(p => `${p.key}=${p.value}`);

  let body: Record<string, unknown> | undefined;
  if (media && content) {
    header.push({ key: 'Content-Type', value: media });
    body = content.schema.format === 'binary' ? { mode: 'file', file: {} }
      : { mode: 'raw', raw: bodyText(sample(content.schema, document, known)), options: { raw: { language: 'json' } } };
  }

  const statuses = Object.keys(operation.responses);
  const events = [`pm.test('answers as the contract says', () => { pm.expect([${statuses.join(', ')}]).to.include(pm.response.code); });`];
  if (operation.operationId === 'login' || operation.operationId === 'refresh') events.push("if (pm.response.code === 200) pm.environment.set('accessToken', pm.response.json().accessToken);");
  if (entity) events.push(...remember(entity, action));

  return {
    name: label(operation.operationId),
    event: [script('test', ...events)],
    request: {
      method: method.toUpperCase(),
      header,
      ...(operation.security?.length === 0 ? { auth: { type: 'noauth' } } : {}),
      ...(body ? { body } : {}),
      url: { raw: `{{baseUrl}}/${segments.join('/')}${used.length ? `?${used.join('&')}` : ''}`, host: ['{{baseUrl}}'], path: segments, ...(query.length ? { query } : {}), ...(variable.length ? { variable } : {}) },
      ...(about.length ? { description: about.join('\n\n') } : {}),
    },
    response: [],
  };
}

/** Keycloak and OIDC: a token for the client of the environment, for scripts and pipelines. */
const clientToken = (): Record<string, unknown> => ({
  name: 'Get an access token',
  event: [script('test',
    "pm.test('signed in', () => { pm.expect(pm.response.code).to.equal(200); });",
    "if (pm.response.code === 200) pm.environment.set('accessToken', pm.response.json().access_token);")],
  request: {
    method: 'POST',
    auth: { type: 'noauth' },
    header: [],
    body: { mode: 'urlencoded', urlencoded: [{ key: 'grant_type', value: 'client_credentials' }, { key: 'client_id', value: '{{clientId}}' }, { key: 'client_secret', value: '{{clientSecret}}' }] },
    url: '{{tokenUrl}}',
    description: 'For a client with a service account. To act as a person, sign in to the application and put that access token in the environment.',
  },
  response: [],
});

/** Entities in the order in which their records can be created. */
function referencedFirst(entities: readonly Resource[]): Resource[] {
  const out: Resource[] = [];
  const visit = (e: Resource, path: readonly Resource[]): void => {
    if (out.includes(e) || path.includes(e)) return;
    for (const r of e.references) {
      const target = r.required ? entities.find(x => x.name === r.target) : undefined;
      if (target) visit(target, [...path, e]);
    }
    out.push(e);
  };
  for (const e of entities) visit(e, []);
  return out;
}

/** packages/contracts/postman/collection.generated.json */
export function postmanCollection(m: ProjectModel): string {
  const document = openapiDocument(m);
  const folders = new Map<string, Record<string, unknown>[]>();
  if (m.auth.mode !== 'jwt') folders.set('Auth', [clientToken()]);
  else if (m.identity) folders.set('Auth', []);
  const all = resources(m);
  for (const e of all) folders.set(e.name, []);
  const operations = Object.entries(document.paths as Record<string, Partial<Record<Method, Operation>>>)
    .flatMap(([path, methods]) => (Object.entries(methods) as [Method, Operation][]).map(([method, operation]) => ({ path, method, operation })))
    // A stream of events has no end, so it would stop a run of the collection.
    .filter(({ operation }) => !Object.values(operation.responses).some(r => r.content?.['text/event-stream']));
  // Every record is created before others refer to it. Deletes come last, in the opposite order, so a run of the whole
  // collection works and leaves little behind.
  const creates = (o: Operation): boolean => o.operationId === `create${o.tags[0]}`;
  const deletes = (path: string, method: Method): boolean => method === 'delete' || path.endsWith('/bulk-delete');
  const rank = (o: Operation): number => all.findIndex(e => e.name === o.tags[0]);
  for (const { path, method, operation } of [...operations].sort((a, b) => Number(creates(b.operation)) - Number(creates(a.operation)))) {
    if (deletes(path, method)) continue;
    const folder = operation.tags[0]!;
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder)!.push(request(m, all, document, path, method, operation));
  }
  folders.set('Delete', operations.filter(o => deletes(o.path, o.method)).sort((a, b) => rank(b.operation) - rank(a.operation))
    .map(({ path, method, operation }) => request(m, all, document, path, method, operation)));
  return json({
    info: {
      name: `${m.title} API`,
      schema: SCHEMA,
      description: 'Generated by StackFoundry from the API contract. Do not edit: this file is rewritten on every generation. Import it together with environment.generated.json.',
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
    item: [...folders].filter(([, item]) => item.length).map(([name, item]) => ({ name, item })),
  });
}

/** packages/contracts/postman/environment.generated.json: a local environment. Secrets are empty and marked as such. */
export function postmanEnvironment(m: ProjectModel): string {
  const plain = (key: string, value = '') => ({ key, value, type: 'default', enabled: true });
  const secret = (key: string) => ({ key, value: '', type: 'secret', enabled: true });
  return json({
    name: `${m.title} (local)`,
    values: [
      plain('baseUrl', 'http://localhost:3000'),
      ...(m.auth.mode === 'jwt' ? [] : [
        plain('tokenUrl', m.auth.mode === 'keycloak' ? `http://localhost:8080/realms/${m.topology?.project ?? m.name}/protocol/openid-connect/token` : ''),
        plain('clientId'), secret('clientSecret'),
      ]),
      ...(m.identity ? [plain('username'), secret('password')] : []),
      secret('accessToken'),
      ...(m.tenancy.mode === 'single' ? [] : [plain('tenantId')]),
      ...(m.jobs ? [secret('jobsToken')] : []),
      // The requests fill these in: the ids of the records they made, and the version.
      ...resources(m).flatMap(e => [plain(`${e.camel}Id`, NO_ID), ...(e.creatable ? e.extra.map(id => plain(`${e.camel}${id}`, NO_ID)) : []), ...(e.version ? [plain(`${e.camel}Version`, '1')] : [])]),
    ],
    _postman_variable_scope: 'environment',
  });
}
