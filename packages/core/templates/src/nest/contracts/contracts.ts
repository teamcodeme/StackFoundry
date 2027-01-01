import type { EntityModel, FieldModel, ProjectModel } from '../model.js';
import { GENERATED_HASH, GENERATED_TS, file, lines, yaml } from '../shared/code.js';
import { BROADCASTS_PATH, DELIVERY_STATUSES, broadcastSchemas, broadcastTargets, hasBroadcast } from '../broadcast/model.js';
import { accessRuleSchemas, accessRulesRoute } from '../security/access-rules.js';
import { JOBS_TRIGGER_PATH, JOB_STATUSES, jobSchemas, jobsRoute } from '../jobs/model.js';
import { hasSystemStatus, systemStatusRoute, systemStatusSchemas } from '../observability/status.js';
import { tenancyContract } from '../tenancy/contract.js';
import { documentsContract } from '../documents/contract.js';
import { addMessagePack } from '../messagepack/contract.js';
import { askContract } from '../ask/contract.js';
import { addWriteHeaders, offlineContract } from '../offline/contract.js';
import { graphqlContract } from '../graphql/contract.js';
import { liveEventsContract } from '../messaging/contract.js';
import type { ContractPart } from './openapi-parts.js';
import { dtoType } from '../entity/types.js';
import { includableRelations } from '../entity/includes.js';
import { referencesOf } from '../federation/references.js';
import { featureFilters } from '../entity/model-files.js';
import { stackOf } from '../shared/stack.js';
import { bulkItemSchema, EXPORT_MEDIA_TYPES, RECORD_TOOL_SCHEMAS, toolOperations, toolStatus } from '../records/operations.js';

const ownerSingle = (e: EntityModel) => e.relations.filter(r => r.side === 'many-to-one' || r.side === 'one-to-one-owner');
const ownerMany = (e: EntityModel) => e.relations.filter(r => r.side === 'many-to-many-owner');

const hasFederatedReads = (e: EntityModel, m: ProjectModel): boolean => m.tenancy.mode === 'shared' && e.features.federated;

interface Operation { readonly tags: readonly string[]; parameters?: { readonly name: string }[]; readonly responses: Record<string, unknown> }

/** Names the tenant header on every route that reads it. Reference data belongs to no tenant, so there it is optional, and so it is for the account. */
function addTenantHeader(m: ProjectModel, paths: Record<string, Record<string, Operation>>): void {
  const all = [...m.entities, ...(m.documents?.entities ?? [])];
  for (const [path, methods] of Object.entries(paths)) {
    if (path === '/api/account/tenants' || /\/(broadcast|federated)$/.test(path)) continue;
    for (const operation of Object.values(methods)) {
      if (operation.tags.some(tag => ['Auth', 'Health', 'Platform', 'Jobs'].includes(tag)) || operation.parameters?.some(p => p.name === m.tenancy.header)) continue;
      const optional = operation.tags[0] === 'Account' || all.some(e => e.name === operation.tags[0] && e.scope === 'global');
      operation.parameters = [{ name: m.tenancy.header, in: 'header', required: !optional, schema: { type: 'string', format: 'uuid' } } as { name: string }, ...(operation.parameters ?? [])];
    }
  }
}

/** A tenant with a database of its own is not served while that database is moved or brought up to date (ADR 0023, 0058). */
function addUnreadyTenant(m: ProjectModel, paths: Record<string, Record<string, Operation>>, answer: unknown): void {
  for (const operation of Object.values(paths).flatMap(methods => Object.values(methods))) {
    if (operation.parameters?.some(p => p.name === m.tenancy.header)) operation.responses['503'] ??= answer;
  }
}

/** A write that points at a record of another service fails while that service cannot answer (ADR 0035). */
function addUnansweredOwner(m: ProjectModel, paths: Record<string, Record<string, Operation>>, answer: unknown): void {
  for (const e of m.entities.filter(e => referencesOf(m, e).length)) {
    const operations = ['', '/{id}', '/bulk', '/{id}/clone'].map(end => paths[`/api/${e.resource}${end}`]);
    for (const { post, put, patch } of operations.filter(methods => methods !== undefined)) {
      for (const operation of [post, put, patch]) if (operation) operation.responses['503'] ??= answer;
    }
  }
}

/** Values for a copy (ADR 0069): the body of an update, without the version, because the copy starts at 1. */
const cloneSchema = (e: EntityModel): string => (e.actions.includes('create') && e.fields.some(f => f.version) ? `Clone${e.name}` : `Update${e.name}`);

function fieldSchema(f: FieldModel): Record<string, unknown> {
  const s: Record<string, unknown> = { ...f.openapi };
  if (f.doc) s['description'] = f.doc;
  return s;
}

function schemas(m: ProjectModel): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const en of m.enums) out[en.name] = { type: 'string', enum: en.values.map(v => v.name) };
  for (const e of m.entities) {
    const write = (create: boolean) => {
      const props: Record<string, unknown> = {};
      const required: string[] = [];
      for (const f of e.fields) {
        if (f.version) { if (!create) { props[f.name] = { type: 'integer', minimum: 1 }; required.push(f.name); } continue; }
        props[f.name] = f.required ? fieldSchema(f) : { ...fieldSchema(f), nullable: true };
        if (create && f.required && f.tsDefault === undefined) required.push(f.name);
        if (f.kind === 'imageBlob') props[f.name + 'ContentType'] = { type: 'string', enum: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'], nullable: true };
      }
      for (const r of ownerSingle(e)) { props[r.dtoProperty!] = { type: 'string', format: 'uuid', ...(r.required ? {} : { nullable: true }) }; if (create && r.required) required.push(r.dtoProperty!); }
      for (const r of ownerMany(e)) props[r.dtoProperty!] = { type: 'array', maxItems: 1000, items: { type: 'string', format: 'uuid' } };
      return { type: 'object', additionalProperties: false, ...(required.length ? { required } : {}), properties: props };
    };
    const resp: Record<string, unknown> = { id: { type: 'string', format: 'uuid' } };
    for (const f of e.fields) {
      resp[f.name] = f.version ? { type: 'integer' } : f.required ? fieldSchema(f) : { ...fieldSchema(f), nullable: true };
      if (f.kind === 'imageBlob') resp[f.name + 'ContentType'] = { type: 'string', nullable: true };
    }
    const includable = includableRelations(e, m);
    for (const r of [...ownerSingle(e), ...ownerMany(e)]) {
      const ref: Record<string, unknown> = { type: 'object', ...(includable.includes(r) ? { description: `With include=${r.name}: every field of the ${r.target}`, additionalProperties: true } : {}), required: ['id'], properties: { id: { type: 'string', format: 'uuid' }, ...(r.displayField && r.displayField !== 'id' ? { [r.displayField]: {} } : {}) } };
      resp[r.name] = r.side === 'many-to-many-owner' ? { type: 'array', items: ref } : { ...ref, ...(r.required ? {} : { nullable: true }) };
    }
    // Stored files (ADR 0050): what the API checked, never the bucket key.
    for (const f of e.files ?? []) resp[f.name] = { $ref: '#/components/schemas/StoredFile', nullable: true };
    if (e.features.audited) Object.assign(resp, { createdBy: { type: 'string', nullable: true }, createdDate: { type: 'string', format: 'date-time' }, lastModifiedBy: { type: 'string', nullable: true }, lastModifiedDate: { type: 'string', format: 'date-time' } });
    if (e.features.draftable) Object.assign(resp, { isDraft: { type: 'boolean' }, draftOfId: { type: 'string', format: 'uuid', nullable: true } });
    if (e.features.audited) out[`${e.name}HistoryEntry`] = { type: 'object', required: ['occurredAt', 'actor', 'action'], properties: { occurredAt: { type: 'string', format: 'date-time' }, actor: { type: 'string', nullable: true }, action: { type: 'string' } } };
    if (e.features.trackViews) {
      out[`${e.name}Receivers`] = { type: 'object', additionalProperties: false, required: ['receivers'], properties: { receivers: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 255 } } } };
      out[`${e.name}Receipt`] = { type: 'object', required: ['receiver', 'seen', 'seenAt'], properties: { receiver: { type: 'string' }, seen: { type: 'boolean' }, seenAt: { type: 'string', format: 'date-time', nullable: true } } };
    }
    // Fields with a read policy are left out for callers who may not see them (ADR 0021), so they are optional.
    const hideable = new Set([...e.fields.filter(f => f.access?.read).flatMap(f => [f.name, ...(f.kind === 'imageBlob' ? [f.name + 'ContentType'] : [])]), ...(e.files ?? []).filter(f => f.access?.read).map(f => f.name)]);
    out[e.name] = { type: 'object', required: Object.keys(resp).filter(k => !hideable.has(k)), properties: resp };
    if (e.actions.includes('create')) out[`Create${e.name}`] = write(true);
    if (e.actions.includes('update')) out[`Update${e.name}`] = write(false);
    if (cloneSchema(e) !== `Update${e.name}`) {
      const { required: _version, properties, ...body } = write(false);
      out[cloneSchema(e)] = { ...body, properties: Object.fromEntries(Object.entries(properties).filter(([name]) => !e.fields.some(f => f.version && f.name === name))) };
    }
    // Items of the bulk changes (ADR 0070): the same bodies with the id of the record.
    const withId = (body: { readonly required?: string[]; readonly properties: Record<string, unknown> }) =>
      ({ ...body, required: ['id', ...(body.required ?? [])], properties: { id: { type: 'string', format: 'uuid' }, ...body.properties } });
    if (e.actions.includes('update')) out[bulkItemSchema('Update', e)] = withId(write(false));
    if (e.actions.includes('update') && e.actions.includes('create')) out[bulkItemSchema('Replace', e)] = withId(write(true));
    out[`${e.name}Page`] = { type: 'object', required: ['items', 'page', 'size', 'total'], properties: { items: { type: 'array', items: { $ref: `#/components/schemas/${e.name}` } }, page: { type: 'integer' }, size: { type: 'integer' }, total: { type: 'integer' } } };
  }
  if (m.entities.some(e => e.files?.length)) out['StoredFile'] = { type: 'object', required: ['contentType', 'size', 'sha256'], properties: { contentType: { type: 'string' }, size: { type: 'integer', minimum: 0 }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } } };
  if (m.frontend) {
    const names = { type: 'array', items: { type: 'string' } };
    out['Account'] = { type: 'object', required: ['subject', 'username', 'roles', 'permissions', 'fields', ...(m.tenancy.mode !== 'single' ? ['tenantId'] : [])], properties: { subject: { type: 'string' }, username: { type: 'string', nullable: true }, roles: names, ...(m.tenancy.mode !== 'single' ? { tenantId: { type: 'string', format: 'uuid', nullable: true } } : {}), permissions: names, fields: { type: 'object', description: 'Per entity: fields hidden from the caller and fields they may not set (field policies)', additionalProperties: { type: 'object', required: ['hidden', 'readOnly'], properties: { hidden: names, readOnly: names } } } } };
    if (m.tenancy.mode !== 'single') out['TenantMembership'] = { type: 'object', required: ['id', 'slug', 'name', 'roles'], properties: { id: { type: 'string', format: 'uuid' }, slug: { type: 'string' }, name: { type: 'string' }, roles: { type: 'array', items: { type: 'string' } } } };
  }
  if (m.identity) {
    out['LoginRequest'] = { type: 'object', additionalProperties: false, required: ['username', 'password'], properties: { username: { type: 'string', minLength: 1, maxLength: 64 }, password: { type: 'string', minLength: 1, maxLength: 256, format: 'password' } } };
    out['TokenResponse'] = { type: 'object', required: ['accessToken', 'tokenType', 'expiresIn'], properties: { accessToken: { type: 'string' }, tokenType: { type: 'string', enum: ['Bearer'] }, expiresIn: { type: 'integer' } } };
  }
  const strings = { type: 'array', items: { type: 'string' } };
  out['PolicyMatrix'] = { type: 'object', required: ['permissions', 'rows', 'fields'], properties: {
    permissions: { type: 'array', items: { type: 'object', required: ['permission', 'public', 'roles', 'platformOnly'], properties: { permission: { type: 'string' }, public: { type: 'boolean' }, roles: strings, platformOnly: { type: 'boolean' } } } },
    rows: { type: 'object', additionalProperties: { type: 'object', required: ['rows', 'bypass'], properties: { rows: { type: 'string', enum: ['owner'] }, bypass: strings } } },
    fields: { type: 'object', additionalProperties: { type: 'object', additionalProperties: { type: 'object', properties: { read: strings, write: strings } } } },
  } };
  out['SimulatePolicy'] = { type: 'object', additionalProperties: false, required: ['roles'], properties: { roles: { ...strings, maxItems: 50 }, ...(m.tenancy.mode !== 'single' ? { tenantRoles: { ...strings, maxItems: 50 } } : {}), ...(m.security.accessRules ? { subject: { type: 'string', maxLength: 255 } } : {}), permissions: { ...strings, maxItems: 200 } } };
  out['PolicyDecision'] = { type: 'object', required: ['permission', 'allowed', 'reason', 'requiredAnyOf', 'grantedBy', ...(m.security.accessRules ? ['rules'] : [])], properties: {
    permission: { type: 'string' }, allowed: { type: 'boolean' }, reason: { type: 'string', enum: ['public', 'granted', 'denied', ...(m.security.accessRules ? ['rule'] : []), 'unknown'] }, requiredAnyOf: strings, grantedBy: strings, ...(m.security.accessRules ? { rules: strings } : {}),
    rows: { type: 'string', enum: ['all', 'own'] }, hiddenFields: strings, readOnlyFields: strings,
  } };
  out['AuditEntry'] = { type: 'object', required: ['id', 'occurredAt', 'requestId', 'actor', 'action', 'resource', 'resourceId', 'outcome', 'details'], properties: {
    id: { type: 'string' }, occurredAt: { type: 'string', format: 'date-time' }, requestId: { type: 'string', nullable: true }, actor: { type: 'string', nullable: true }, action: { type: 'string' },
    resource: { type: 'string', nullable: true }, resourceId: { type: 'string', nullable: true }, outcome: { type: 'string', enum: ['success', 'failure'] }, details: { type: 'object', nullable: true },
  } };
  const aggValue = { nullable: true, oneOf: [{ type: 'number' }, { type: 'string' }] };
  Object.assign(out, RECORD_TOOL_SCHEMAS);
  out['AggregateResult'] = { type: 'object', required: ['fn', 'field', 'groupBy'], properties: { fn: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'] }, field: { type: 'string', nullable: true }, groupBy: { type: 'string', nullable: true }, value: aggValue, truncated: { type: 'boolean' }, groups: { type: 'array', items: { type: 'object', required: ['key', 'value'], properties: { key: {}, value: aggValue } } } } };
  if (hasSystemStatus(m)) Object.assign(out, systemStatusSchemas());
  if (m.jobs) Object.assign(out, jobSchemas(m));
  if (hasBroadcast(m)) Object.assign(out, broadcastSchemas(m));
  if (m.security.accessRules) Object.assign(out, accessRuleSchemas(m));
  if (m.observability.metering) {
    out['UsageRow'] = { type: 'object', required: ['key', 'requests', 'clientErrors', 'serverErrors', 'meanMs'], properties: { key: { type: 'string' }, requests: { type: 'integer' }, clientErrors: { type: 'integer' }, serverErrors: { type: 'integer' }, meanMs: { type: 'integer' } } };
    out['UsageReport'] = { type: 'object', required: ['from', 'to', 'groupBy', 'items'], properties: { from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' }, groupBy: { type: 'string' }, items: { type: 'array', items: { $ref: '#/components/schemas/UsageRow' } } } };
  }
  out['AuditPage'] = { type: 'object', required: ['items', 'page', 'size', 'total'], properties: { items: { type: 'array', items: { $ref: '#/components/schemas/AuditEntry' } }, page: { type: 'integer' }, size: { type: 'integer' }, total: { type: 'integer' } } };
  for (const e of m.entities.filter(x => hasFederatedReads(x, m))) out[`${e.name}FederatedPage`] = { type: 'object', required: ['items', 'page', 'size', 'total'], properties: { items: { type: 'array', items: { type: 'object', required: ['tenantId', 'record'], properties: { tenantId: { type: 'string', format: 'uuid' }, record: { $ref: `#/components/schemas/${e.name}` } } } }, page: { type: 'integer' }, size: { type: 'integer' }, total: { type: 'integer' } } };
  for (const part of contractParts(m)) Object.assign(out, part.schemas);
  out['Problem'] = { type: 'object', required: ['type', 'title', 'status'], properties: { type: { type: 'string' }, title: { type: 'string' }, status: { type: 'integer' }, detail: { type: 'string' }, errors: { type: 'array', items: { type: 'string' } }, requestId: { type: 'string' } } };
  return out;
}

/** Features that describe their own routes. */
const contractParts = (m: ProjectModel): ContractPart[] => [tenancyContract(m), documentsContract(m), graphqlContract(m), askContract(m), offlineContract(m), liveEventsContract(m)];

/** packages/contracts/openapi/openapi.generated.yaml — the API contract, derived from the same model as the code. */
export function openapi(m: ProjectModel): string {
  return file(`${GENERATED_HASH}\n${yaml(openapiDocument(m))}`);
}

/** The OpenAPI 3.0.3 document as an object (the contract file, and the WSO2 API definition, ADR 0057). */
export function openapiDocument(m: ProjectModel): { readonly paths: Record<string, unknown> } & Record<string, unknown> {
  const problem = (d: string) => ({ description: d, content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } } });
  const json = (ref: string) => ({ 'application/json': { schema: { $ref: `#/components/schemas/${ref}` } } });
  const paths: Record<string, unknown> = {};
  const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
  for (const e of m.entities) {
    const sec = (a: string) => (e.publicActions.includes(a as never) ? { security: [] } : {});
    const errs = (a: string) => ({ '400': problem('Invalid input'), ...(e.publicActions.includes(a as never) ? {} : { '401': problem('Missing or invalid token'), '403': problem('Not allowed') }), '429': problem('Too many requests') });
    const listParams: unknown[] = [
      { name: 'page', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
      { name: 'size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: m.security.maxPageSize, default: Math.min(20, m.security.maxPageSize) } },
      { name: 'sort', in: 'query', schema: { type: 'array', items: { type: 'string' } }, description: 'field,asc|desc' },
      ...e.fields.flatMap(f => f.filters.map(op => ({ name: `${f.name}.${op}`, in: 'query', schema: { type: 'string' } }))),
      ...ownerSingle(e).flatMap(r => ['equals', 'in', 'specified'].map(op => ({ name: `${r.dtoProperty}.${op}`, in: 'query', schema: { type: 'string' } }))),
      ...featureFilters(e).flatMap(([name, ops]) => ops.map(op => ({ name: `${name}.${op}`, in: 'query', schema: { type: 'string' } }))),
    ];
    const col: Record<string, unknown> = {
      get: { tags: [e.name], operationId: `list${e.name}`, ...sec('read'), parameters: listParams, responses: { '200': { description: 'OK', content: json(`${e.name}Page`) }, ...errs('read') } },
    };
    const item: Record<string, unknown> = {
      get: { tags: [e.name], operationId: `get${e.name}`, ...sec('read'), parameters: [idParam], responses: { '200': { description: 'OK', content: json(e.name) }, '404': problem('Not found'), ...errs('read') } },
    };
    if (e.actions.includes('create')) {
      col['post'] = { tags: [e.name], operationId: `create${e.name}`, ...sec('create'), requestBody: { required: true, content: json(`Create${e.name}`) }, responses: { '201': { description: 'Created', content: json(e.name) }, '409': problem('Conflict'), ...errs('create') } };
      item['put'] = { tags: [e.name], operationId: `replace${e.name}`, ...sec('update'), parameters: [idParam], requestBody: { required: true, content: json(`Create${e.name}`) }, responses: { '200': { description: 'OK', content: json(e.name) }, '404': problem('Not found'), '409': problem('Conflict'), ...errs('update') } };
    }
    if (e.actions.includes('update')) item['patch'] = { tags: [e.name], operationId: `update${e.name}`, ...sec('update'), parameters: [idParam], requestBody: { required: true, content: json(`Update${e.name}`) }, responses: { '200': { description: 'OK', content: json(e.name) }, '404': problem('Not found'), '409': problem('Conflict'), ...errs('update') } };
    if (e.actions.includes('delete')) item['delete'] = { tags: [e.name], operationId: `delete${e.name}`, ...sec('delete'), parameters: [idParam], responses: { '204': { description: 'Deleted' }, '404': problem('Not found'), '409': problem('Still referenced'), ...errs('delete') } };
    addWriteHeaders(m, e, col, item);
    // ?include= (ADR 0049), aggregates (ADR 0047) and bulk writes (ADR 0048).
    const includes = includableRelations(e, m);
    if (includes.length) {
      const include = { name: 'include', in: 'query', schema: { type: 'string' }, description: `Comma-separated relations to show as full records: ${includes.map(r => r.name).join(', ')}` };
      (col['get'] as { parameters: unknown[] }).parameters.push(include);
      (item['get'] as { parameters: unknown[] }).parameters = [idParam, include];
      for (const op of [col['get'], item['get']] as { responses: Record<string, unknown> }[]) op.responses['403'] = problem('Not allowed (also: no read permission for an included relation)');
    }
    paths[`/api/${e.resource}`] = col;
    paths[`/api/${e.resource}/{id}`] = item;
    paths[`/api/${e.resource}/aggregate`] = { get: { tags: [e.name], operationId: `aggregate${e.name}`, ...sec('read'), parameters: [
      { name: 'fn', in: 'query', schema: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'], default: 'count' } },
      { name: 'field', in: 'query', schema: { type: 'string' }, description: 'Numeric field to measure (not for count)' },
      { name: 'groupBy', in: 'query', schema: { type: 'string' }, description: 'Field to group by (at most 100 groups, largest first)' },
      ...listParams.slice(3),
    ], responses: { '200': { description: 'The aggregate over the rows a list with the same filters returns', content: json('AggregateResult') }, ...errs('read') } } };
    if (hasFederatedReads(e, m)) paths[`/api/${e.resource}/federated`] = { get: { tags: [e.name], operationId: `listFederated${e.name}`, description: 'The list across tenants, for the platform role (ADR 0053).',
      parameters: [{ name: 'tenants', in: 'query', schema: { type: 'string' }, description: 'Comma-separated tenant ids, at most 1000 (default: every active tenant)' }, ...listParams],
      responses: { '200': { description: 'Records with the tenant they belong to', content: json(`${e.name}FederatedPage`) }, '400': problem('Invalid input'), '401': problem('Missing or invalid token'), '403': problem('Not allowed') } } };
    if (e.actions.includes('create')) paths[`/api/${e.resource}/bulk`] = { post: { tags: [e.name], operationId: `createMany${e.name}`, ...sec('create'),
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', minItems: 1, maxItems: 100, items: { $ref: `#/components/schemas/Create${e.name}` } } } } } } },
      responses: { '201': { description: 'Created, in request order (all or none)', content: { 'application/json': { schema: { type: 'array', items: { $ref: `#/components/schemas/${e.name}` } } } } }, '409': problem('Conflict'), ...errs('create') } } };
    if (e.actions.includes('delete')) paths[`/api/${e.resource}/bulk-delete`] = { post: { tags: [e.name], operationId: `deleteMany${e.name}`, ...sec('delete'),
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', format: 'uuid' } } } } } } },
      responses: { '204': { description: 'Deleted (all or none)' }, '404': problem('One of the records was not found; nothing was deleted'), '409': problem('Still referenced'), ...errs('delete') } } };
    // Record tools (ADR 0069): always for a signed-in caller, also where the plain action is public.
    for (const op of toolOperations(e, m)) {
      const path = `/api/${e.resource}/${op.path.replace(':id', '{id}')}`;
      // Several methods can share a path (POST, PATCH and PUT /bulk).
      paths[path] = { ...(paths[path] as object | undefined), [op.method.toLowerCase()]: {
        tags: [e.name], operationId: `${op.name}${e.name}`, summary: op.summary,
        parameters: [
          ...(op.record ? [idParam] : []),
          ...op.query.map(p => ({ name: p.name, in: 'query', ...(p.required ? { required: true } : {}), schema: p.schema, description: p.description })),
          ...listParams.slice(op.filters === 'none' ? listParams.length : op.filters === 'filters' ? 3 : 2),
        ],
        ...(op.name === 'clone' ? { requestBody: { required: false, description: 'Values that differ from the original', content: json(cloneSchema(e)) } } : {}),
        ...(op.bulk ? { requestBody: { required: true, content: { 'application/json': { schema: op.bulk.schema } } } } : {}),
        responses: {
          [toolStatus(op)]: {
            description: op.resultText,
            content: op.result === 'file' ? Object.fromEntries(EXPORT_MEDIA_TYPES.map(type => [type, { schema: { type: 'string', format: 'binary' } }])) : op.result === 'records' ? { 'application/json': { schema: { type: 'array', items: { $ref: `#/components/schemas/${e.name}` } } } } : json(op.result === 'record' ? e.name : op.result),
          },
          '400': problem('Invalid input'), '401': problem('Missing or invalid token'), '403': problem('Not allowed'), '429': problem('Too many requests'),
          ...(op.record ? { '404': problem('Not found') } : {}),
          ...(op.bulk ? { '404': problem('One of the records was not found; nothing was changed'), '409': problem('A record is in another state or version, or a unique value is taken; nothing was changed') } : {}),
          ...(op.name === 'clone' ? { '409': problem('A unique value is taken') } : {}),
          ...(op.name === 'export' ? { '503': problem('Too many exports are running') } : {}),
        },
      } };
    }
    // Stored files (ADR 0050): raw-body upload, presigned download, delete.
    if (e.actions.includes('update')) for (const f of e.files ?? []) {
      const cap = f.name[0]!.toUpperCase() + f.name.slice(1);
      const types = f.image ? ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] : ['application/octet-stream'];
      paths[`/api/${e.resource}/{id}/${f.kebab}`] = {
        put: { tags: [e.name], operationId: `put${e.name}${cap}`, ...sec('update'), parameters: [idParam],
          description: `The file as the raw request body, at most ${f.maxBytes} bytes${f.image ? '; PNG, JPEG, GIF or WebP, matching Content-Type' : '; send its own media type'}.`,
          requestBody: { required: true, content: Object.fromEntries(types.map(t => [t, { schema: { type: 'string', format: 'binary' } }])) },
          responses: { '200': { description: 'Stored', content: json(e.name) }, '404': problem('Not found'), '413': problem('File too large'), '415': problem('Wrong or missing media type'), '503': problem('File storage unavailable'), ...errs('update') } },
        get: { tags: [e.name], operationId: `get${e.name}${cap}`, ...sec('read'), parameters: [idParam],
          responses: { '302': { description: 'Redirect to a short-lived presigned URL of the file', headers: { Location: { schema: { type: 'string', format: 'uri' } } } }, '404': problem('Not found, or no file'), ...errs('read') } },
        delete: { tags: [e.name], operationId: `delete${e.name}${cap}`, ...sec('update'), parameters: [idParam],
          responses: { '204': { description: 'File removed' }, '404': problem('Not found, or no file'), ...errs('update') } },
      };
      paths[`/api/${e.resource}/{id}/${f.kebab}/url`] = { get: { tags: [e.name], operationId: `get${e.name}${cap}Url`, ...sec('read'), parameters: [idParam],
        responses: { '200': { description: 'The presigned URL as JSON, for browser apps', content: { 'application/json': { schema: { type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri' } } } } } }, '404': problem('Not found, or no file'), ...errs('read') } } };
    }
    // Full-text search (ADR 0034).
    if (m.search && e.features.searchable) paths[`/api/${e.resource}/search`] = { get: { tags: [e.name], operationId: `search${e.name}`, ...sec('read'), parameters: [
      { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 1, maxLength: 200 } },
      { name: 'page', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
      { name: 'size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: Math.min(50, m.security.maxPageSize), default: Math.min(20, m.security.maxPageSize) } },
    ], responses: { '200': { description: 'Matches the caller may read, best first', content: json(`${e.name}Page`) }, '503': problem('Search engine not available'), ...errs('read') } } };
    // Entity features (ADR 0025).
    const action = (op: string, a: string, extra: Record<string, unknown>) => ({ tags: [e.name], operationId: op, ...sec(a), parameters: [idParam], ...extra });
    const list = (ref: string) => ({ 'application/json': { schema: { type: 'array', items: { $ref: `#/components/schemas/${ref}` } } } });
    if (e.features.audited) paths[`/api/${e.resource}/{id}/history`] = { get: action(`history${e.name}`, 'read', { responses: { '200': { description: 'Changes from the audit log, newest first', content: list(`${e.name}HistoryEntry`) }, '404': problem('Not found'), ...errs('read') } }) };
    if (e.features.softDelete && e.actions.includes('delete')) paths[`/api/${e.resource}/{id}/restore`] = { post: action(`restore${e.name}`, 'delete', { responses: { '200': { description: 'Restored', content: json(e.name) }, '404': problem('Not found among deleted records'), '409': problem('A unique value is taken'), ...errs('delete') } }) };
    if (e.features.draftable && e.actions.includes('update')) {
      paths[`/api/${e.resource}/{id}/draft`] = { post: action(`draft${e.name}`, 'update', { responses: { '201': { description: 'A new draft', content: json(e.name) }, '404': problem('Not found'), ...errs('update') } }) };
      paths[`/api/${e.resource}/{id}/publish`] = { post: action(`publish${e.name}`, 'update', { responses: { '200': { description: 'The original, with the draft published into it', content: json(e.name) }, '404': problem('Not found'), ...errs('update') } }) };
    }
    if (e.features.trackViews) {
      paths[`/api/${e.resource}/{id}/assign-receivers`] = { post: action(`assignReceivers${e.name}`, 'update', { requestBody: { required: true, content: json(`${e.name}Receivers`) }, responses: { '200': { description: 'Every receiver of the record', content: list(`${e.name}Receipt`) }, '404': problem('Not found'), ...errs('update') } }) };
      paths[`/api/${e.resource}/{id}/view`] = { get: action(`view${e.name}`, 'read', { responses: { '200': { description: 'The record; marked seen for the caller', content: json(e.name) }, '404': problem('Not found'), ...errs('read') } }) };
      paths[`/api/${e.resource}/{id}/receipts`] = { get: action(`receipts${e.name}`, 'update', { responses: { '200': { description: 'Who has seen the record', content: list(`${e.name}Receipt`) }, '404': problem('Not found'), ...errs('update') } }) };
    }
  }
  if (m.frontend) {
    paths['/api/account'] = { get: { tags: ['Account'], operationId: 'getAccount', responses: { '200': { description: 'The signed-in caller and their permissions', content: json('Account') }, '401': problem('Missing or invalid token'), ...(m.tenancy.mode === 'single' ? {} : { '403': problem('Not a member of the selected tenant') }) } } };
    if (m.tenancy.mode !== 'single') paths['/api/account/tenants'] = { get: { tags: ['Account'], operationId: 'listMyTenants', responses: { '200': { description: 'Active tenants the caller belongs to', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/TenantMembership' } } } } }, '401': problem('Missing or invalid token') } } };
  }
  if (m.identity) {
    const cookie = 'Sets the refresh token in the HttpOnly sf_refresh cookie (Path=/api/auth, Secure, SameSite=Strict).';
    const csrf = { name: 'x-stackfoundry-csrf', in: 'header', required: true, schema: { type: 'string', enum: ['1'] } };
    paths['/api/auth/login'] = { post: { tags: ['Auth'], operationId: 'login', security: [], description: cookie, requestBody: { required: true, content: json('LoginRequest') }, responses: { '200': { description: 'Signed in', content: json('TokenResponse') }, '400': problem('Invalid input'), '401': problem('Invalid username or password'), '429': problem('Too many requests') } } };
    paths['/api/auth/refresh'] = { post: { tags: ['Auth'], operationId: 'refresh', security: [], description: 'Rotates the refresh token from the sf_refresh cookie. ' + cookie, parameters: [csrf], responses: { '200': { description: 'New access token', content: json('TokenResponse') }, '401': problem('Session ended'), '403': problem('Missing CSRF header'), '429': problem('Too many requests') } } };
    paths['/api/auth/logout'] = { post: { tags: ['Auth'], operationId: 'logout', security: [], description: 'Ends the session of the sf_refresh cookie.', parameters: [csrf], responses: { '204': { description: 'Signed out' }, '403': problem('Missing CSRF header') } } };
  }
  paths['/api/health/live'] = { get: { tags: ['Health'], operationId: 'live', security: [], responses: { '200': { description: 'Up' } } } };
  // Admin API (ADR 0021): policies, policy simulation and the audit history.
  const tenantParam = m.tenancy.mode !== 'single' ? [{ name: m.tenancy.header, in: 'header', required: true, schema: { type: 'string', format: 'uuid' } }] : [];
  const q = (name: string, schema: Record<string, unknown>) => ({ name, in: 'query', required: false, schema });
  paths['/api/admin/policies'] = { get: { tags: ['Admin'], operationId: 'listPolicies', parameters: tenantParam, responses: { '200': { description: 'Effective policies', content: json('PolicyMatrix') }, '401': problem('Unauthorized'), '403': problem('Forbidden') } } };
  paths['/api/admin/policies/simulate'] = { post: { tags: ['Admin'], operationId: 'simulatePolicies', parameters: tenantParam, requestBody: { required: true, content: json('SimulatePolicy') }, responses: { '200': { description: 'One decision per permission', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/PolicyDecision' } } } } }, '400': problem('Invalid input'), '401': problem('Unauthorized'), '403': problem('Forbidden') } } };
  paths['/api/admin/audit'] = { get: { tags: ['Admin'], operationId: 'listAuditEntries', parameters: [...tenantParam, q('page', { type: 'integer', minimum: 0 }), q('size', { type: 'integer', minimum: 1, maximum: 100 }), ...['action', 'resource', 'resourceId', 'actor'].map(n => q(n, { type: 'string', maxLength: 255 })), q('outcome', { type: 'string', enum: ['success', 'failure'] }), q('from', { type: 'string', format: 'date-time' }), q('to', { type: 'string', format: 'date-time' })], responses: { '200': { description: 'Audit entries, newest first', content: json('AuditPage') }, '400': problem('Invalid input'), '401': problem('Unauthorized'), '403': problem('Forbidden') } } };
  if (hasSystemStatus(m)) {
    // Live system status (ADR 0066).
    const status = systemStatusRoute(m);
    const tags = [m.tenancy.mode === 'single' ? 'Admin' : 'Platform'];
    paths[status.path] = { get: { tags, operationId: 'systemStatus', responses: { '200': { description: 'Load, requests of the last minute and dependencies of the instance that answers', content: json('SystemStatus') }, '401': problem('Unauthorized'), '403': problem('Forbidden') } } };
    paths[status.path + '/stream'] = { get: { tags, operationId: 'systemStatusStream', responses: { '200': { description: 'The same every two seconds, as events of type status', content: { 'text/event-stream': { schema: { type: 'string' } } } }, '401': problem('Unauthorized'), '403': problem('Forbidden'), '429': problem('Too many open streams') } } };
  }
  if (m.security.accessRules) {
    // Access rules made while the application runs (ADR 0072).
    const { path } = accessRulesRoute(m);
    const tags = [m.tenancy.mode !== 'single' ? 'Platform' : 'Admin'];
    const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
    const errors = { '400': problem('Invalid input'), '401': problem('Unauthorized'), '403': problem('Forbidden') };
    const body = (schema: string) => ({ required: true, content: json(schema) });
    paths[path] = {
      get: { tags, operationId: 'listAccessRules', parameters: ['permission', 'subject', 'role'].map(name => q(name, { type: 'string', maxLength: 255 })), responses: { '200': { description: 'Every rule, also those that are switched off or have ended', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/AccessRule' } } } } }, ...errors } },
      post: { tags, operationId: 'createAccessRule', requestBody: body('CreateAccessRule'), responses: { '201': { description: 'The rule; in force on every replica within seconds', content: json('AccessRule') }, ...errors, '409': problem('Too many rules') } },
    };
    paths[`${path}/{id}`] = {
      put: { tags, operationId: 'replaceAccessRule', parameters: [id], requestBody: body('ReplaceAccessRule'), responses: { '200': { description: 'The changed rule', content: json('AccessRule') }, ...errors, '404': problem('Not found'), '409': problem('Somebody else changed it') } },
      delete: { tags, operationId: 'deleteAccessRule', parameters: [id], responses: { '204': { description: 'Deleted' }, ...errors, '404': problem('Not found') } },
    };
  }
  if (hasBroadcast(m)) {
    // Broadcasts (ADR 0073).
    const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
    const errors = { '400': problem('Invalid input'), '401': problem('Unauthorized'), '403': problem('Forbidden') };
    const missing = { ...errors, '404': problem('Not found') };
    const list = (schema: string) => ({ 'application/json': { schema: { type: 'array', items: { $ref: `#/components/schemas/${schema}` } } } });
    const tags = ['Platform'];
    for (const { entity: e } of broadcastTargets(m)) paths[`/api/${e.resource}/broadcast`] = { post: { tags: [e.name], operationId: `broadcast${e.name}`, description: 'Saves one record in many tenants (platform role).', requestBody: { required: true, content: json(`Broadcast${e.name}`) }, responses: { '202': { description: 'Stored; each tenant gets the record within seconds', content: json('Broadcast') }, ...errors } } };
    paths[BROADCASTS_PATH] = { get: { tags, operationId: 'listBroadcasts', parameters: [q('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 })], responses: { '200': { description: 'Broadcasts, newest first', content: list('Broadcast') }, ...errors } } };
    paths[`${BROADCASTS_PATH}/{id}`] = { get: { tags, operationId: 'getBroadcast', parameters: [id], responses: { '200': { description: 'One broadcast', content: json('Broadcast') }, ...missing } } };
    paths[`${BROADCASTS_PATH}/{id}/deliveries`] = { get: { tags, operationId: 'listBroadcastDeliveries', parameters: [id, q('limit', { type: 'integer', minimum: 1, maximum: 1000, default: 100 }), q('after', { type: 'string', format: 'uuid' }), q('status', { type: 'string', enum: DELIVERY_STATUSES })], responses: { '200': { description: 'The result for each tenant, in the order of their ids', content: list('BroadcastDelivery') }, ...missing } } };
    paths[`${BROADCASTS_PATH}/{id}/retry`] = { post: { tags, operationId: 'retryBroadcast', parameters: [id], responses: { '202': { description: 'The tenants that failed or were skipped wait again', content: json('Broadcast') }, ...missing } } };
  }
  if (m.jobs) {
    // Scheduled jobs (ADR 0071).
    const { path } = jobsRoute(m);
    const multi = m.tenancy.mode !== 'single';
    const tags = [multi ? 'Platform' : 'Admin'];
    const job = { name: 'name', in: 'path', required: true, schema: { type: 'string' } };
    const list = (schema: string) => ({ 'application/json': { schema: { type: 'array', items: { $ref: `#/components/schemas/${schema}` } } } });
    const denied = { '401': problem('Unauthorized'), '403': problem('Forbidden') };
    paths[path] = { get: { tags, operationId: 'listJobs', responses: { '200': { description: 'Every job with its next time, its waiting and running runs, and its last result', content: list('ScheduledJob') }, ...denied } } };
    paths[`${path}/{name}/runs`] = { get: { tags, operationId: 'listJobRuns', parameters: [job, q('limit', { type: 'integer', minimum: 1, maximum: 100, default: 50 }), q('status', { type: 'string', enum: JOB_STATUSES })], responses: { '200': { description: 'Runs of a job, newest first', content: list('JobRun') }, '400': problem('Invalid input'), ...denied, '404': problem('Not found') } } };
    paths[`${path}/{name}/run`] = { post: { tags, operationId: 'runJob', parameters: [job, ...(multi ? [{ ...q('tenant', { type: 'string', format: 'uuid' }), description: 'Only this tenant (jobs that run for each tenant); without it every active tenant' }] : [])], responses: { '202': { description: 'The runs that wait now', content: json('JobRequest') }, '400': problem('Invalid input'), ...denied, '404': problem('Not found') } } };
    paths[JOBS_TRIGGER_PATH] = { post: { tags: ['Jobs'], operationId: 'runDueJobs', security: [], description: 'For a scheduler outside the application: runs what is due and answers when it has ended. Off unless JOBS_TRIGGER_TOKEN is set.', parameters: [{ name: 'X-Jobs-Token', in: 'header', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'What the runs came to', content: json('JobsRunDue') }, '401': problem('Missing or wrong token'), '404': problem('Off') } } };
  }
  if (m.observability.metering) {
    // Usage metering (ADR 0055).
    const usage = [q('from', { type: 'string', format: 'date-time' }), q('to', { type: 'string', format: 'date-time' })];
    paths['/api/admin/usage'] = { get: { tags: ['Admin'], operationId: 'usageReport', parameters: [...tenantParam, ...usage, q('groupBy', { type: 'string', enum: ['route', 'subject', 'hour'] })], responses: { '200': { description: 'Requests, grouped', content: json('UsageReport') }, '400': problem('Invalid input'), '401': problem('Unauthorized'), '403': problem('Forbidden') } } };
    if (m.tenancy.mode !== 'single') paths['/api/platform/usage'] = { get: { tags: ['Platform'], operationId: 'platformUsageReport', parameters: [...usage, q('groupBy', { type: 'string', enum: ['tenant', 'route', 'subject', 'hour'] }), q('tenant', { type: 'string', format: 'uuid' })], responses: { '200': { description: 'Requests across tenants, grouped', content: json('UsageReport') }, '400': problem('Invalid input'), '401': problem('Unauthorized'), '403': problem('Forbidden') } } };
  }
  paths['/api/health/ready'] = { get: { tags: ['Health'], operationId: 'ready', security: [], responses: { '200': { description: 'Ready' }, '503': problem('Not ready') } } };
  for (const part of contractParts(m)) Object.assign(paths, part.paths);
  if (m.tenancy.mode !== 'single') addTenantHeader(m, paths as Record<string, Record<string, Operation>>);
  if (m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') addUnreadyTenant(m, paths as Record<string, Record<string, Operation>>, problem('The database of the tenant is being moved or upgraded; try again shortly'));
  if (m.topology?.references?.length) addUnansweredOwner(m, paths as Record<string, Record<string, Operation>>, problem('A service whose record this one points at does not answer; try again shortly'));
  if (m.messagePack) addMessagePack(paths);
  const doc = {
    openapi: '3.0.3',
    info: { title: `${m.title} API`, version: '1.0.0', description: m.description || `Generated by StackFoundry from the ${m.name} model.` },
    security: [{ bearer: [] }],
    paths,
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }, schemas: schemas(m) },
  };
  return doc;
}

/** packages/contracts/src/<domain>/<entity>.contract.generated.ts — TypeScript types for API clients. */
export function entityContract(e: EntityModel, m: ProjectModel): string {
  const enums = [...new Set(e.fields.filter(f => f.enumName).map(f => f.enumName!))].sort();
  const t = (f: FieldModel) => dtoType(f).replace(/^unknown$/, 'unknown');
  const body = (create: boolean) => [
    ...e.fields.filter(f => !f.version).map(f => `  ${f.name}${create && f.required && f.tsDefault === undefined ? '' : '?'}: ${t(f)}${f.required ? '' : ' | null'};`),
    ...e.fields.filter(f => f.version && !create).map(f => `  ${f.name}: number;`),
    ...e.fields.filter(f => f.kind === 'imageBlob').map(f => `  ${f.name}ContentType?: string | null;`),
    ...ownerSingle(e).map(r => `  ${r.dtoProperty}${create && r.required ? '' : '?'}: string${r.required ? '' : ' | null'};`),
    ...ownerMany(e).map(r => `  ${r.dtoProperty}?: string[];`),
  ];
  return file(lines(
    GENERATED_TS,
    ...enums.map(n => `import type { ${n} } from './${m.enums.find(x => x.name === n)!.kebab}.enum.contract.generated.js';`),
    e.files?.length ? "import type { StoredFile } from '../index.generated.js';" : undefined,
    '',
    `export interface ${e.name} {`,
    '  id: string;',
    ...e.fields.map(f => `${f.access?.read ? '  /** Only for callers who may see it (field policy). */\n' : ''}  ${f.name}${f.access?.read ? '?' : ''}: ${f.version ? 'number' : t(f)}${f.required || f.version ? '' : ' | null'};`),
    ...e.fields.filter(f => f.kind === 'imageBlob').map(f => `  ${f.name}ContentType${f.access?.read ? '?' : ''}: string | null;`),
    ...ownerSingle(e).map(r => `  ${r.name}: { id: string${r.displayField && r.displayField !== 'id' ? `; ${r.displayField}?: unknown` : ''} }${r.required ? '' : ' | null'};`),
    ...ownerMany(e).map(r => `  ${r.name}: { id: string${r.displayField && r.displayField !== 'id' ? `; ${r.displayField}?: unknown` : ''} }[];`),
    ...(e.features.audited ? ['  createdBy: string | null;', '  createdDate: string;', '  lastModifiedBy: string | null;', '  lastModifiedDate: string;'] : []),
    ...(e.features.draftable ? ['  isDraft: boolean;', '  draftOfId: string | null;'] : []),
    ...(e.files ?? []).map(f => `${f.access?.read ? '  /** Only for callers who may see it (field policy). */\n' : ''}  /** In object storage: GET ${e.resource}/{id}/${f.kebab} redirects to it. */\n  ${f.name}${f.access?.read ? '?' : ''}: StoredFile | null;`),
    '}',
    e.features.audited ? lines('', `/** GET ${e.resource}/{id}/history (@Audited) */`, `export interface ${e.name}HistoryEntry {`, '  occurredAt: string;', '  actor: string | null;', '  action: string;', '}') : undefined,
    e.features.trackViews ? lines('', `/** Read receipts (@TrackViews) */`, `export interface ${e.name}Receipt {`, '  receiver: string;', '  seen: boolean;', '  seenAt: string | null;', '}') : undefined,
    e.actions.includes('create') ? lines('', `export interface Create${e.name} {`, ...body(true), '}') : undefined,
    e.actions.includes('update') ? lines('', `export interface Update${e.name} {`, ...body(false), '}') : undefined,
    '',
    `export const ${e.name.toUpperCase()}_PATH = '/api/${e.resource}';`,
  ));
}

export function enumContract(en: ProjectModel['enums'][number]): string {
  return file(lines(GENERATED_TS, `export type ${en.name} = ${en.values.map(v => `'${v.name}'`).join(' | ')};`, '', `export const ${en.name.toUpperCase()}_VALUES = [${en.values.map(v => `'${v.name}'`).join(', ')}] as const;`));
}

export function contractsIndex(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    '',
    'export interface Page<T> {',
    '  items: T[];',
    '  page: number;',
    '  size: number;',
    '  total: number;',
    '}',
    '',
    'export interface Problem {',
    '  type: string;',
    '  title: string;',
    '  status: number;',
    '  detail?: string;',
    '  errors?: string[];',
    '  requestId?: string;',
    '}',
    m.entities.some(e => e.files?.length) ? lines('', '/** What the API knows about a stored file (ADR 0050). The bucket key is never shown. */', 'export interface StoredFile {', '  contentType: string;', '  size: number;', '  sha256: string;', '}') : undefined,
    '',
    m.frontend ? "export * from './platform/account.contract.generated.js';" : undefined,
    ...m.enums.map(en => `export * from './${m.domain}/${en.kebab}.enum.contract.generated.js';`),
    ...m.entities.map(e => `export * from './${m.domain}/${e.kebab}.contract.generated.js';`),
    "export * from './sdk/index.generated.js';",
  ));
}

/** The same version as in the catalogue of the NestJS service (generator-nest). */
const TYPESCRIPT = '6.0.3';

export function contractsPackageJson(m: ProjectModel): string {
  return file(JSON.stringify({
    name: `@${m.name}/contracts`,
    version: '0.1.0',
    private: true,
    license: 'UNLICENSED',
    type: 'module',
    types: './src/index.generated.ts',
    exports: { '.': './src/index.generated.ts', './openapi.yaml': './openapi/openapi.generated.yaml' },
    // The NestJS service brings the compiler for its own code.
    ...(stackOf(m).language === 'nodejs' ? {} : { scripts: { typecheck: 'tsc -p tsconfig.generated.json' }, devDependencies: { typescript: TYPESCRIPT } }),
  }, null, 2));
}

export function contractsTsconfig(): string {
  return file(JSON.stringify({
    $comment: 'Generated by StackFoundry. Do not edit.',
    compilerOptions: { target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, skipLibCheck: true, types: [] },
    include: ['src/**/*.ts'],
  }, null, 2));
}

/** packages/contracts/src/platform/account.contract.generated.ts — account, tenant membership and login types (full-stack mode). */
export function accountContract(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '',
    '/** GET /api/account: the signed-in caller. Permissions are a display hint; the API authorises every request. */',
    'export interface Account {',
    '  subject: string;',
    '  username: string | null;',
    '  roles: string[];',
    shared ? '  tenantId: string | null;' : undefined,
    '  permissions: string[];',
    '  /** Per entity (kebab name) with field policies: fields hidden from the caller and fields they may not set. */',
    '  fields: Record<string, FieldAccess>;',
    '}',
    '',
    '/** What the field policies let the caller do with one entity\'s fields. The API enforces it; this is a display hint. */',
    'export interface FieldAccess {',
    '  hidden: string[];',
    '  readOnly: string[];',
    '}',
    "export const ACCOUNT_PATH = '/api/account';",
    shared ? lines('', '/** GET /api/account/tenants */', 'export interface TenantMembership {', '  id: string;', '  slug: string;', '  name: string;', '  roles: string[];', '}', "export const ACCOUNT_TENANTS_PATH = '/api/account/tenants';", `export const TENANT_HEADER = ${JSON.stringify(m.tenancy.header).replace(/"/g, "'")};`) : undefined,
    m.identity ? lines(
      '',
      '/** Built-in identity: POST /api/auth/login. The refresh token is an HttpOnly cookie and never visible here. */',
      'export interface LoginRequest {',
      '  username: string;',
      '  password: string;',
      '}',
      '',
      'export interface TokenResponse {',
      '  accessToken: string;',
      "  tokenType: 'Bearer';",
      '  expiresIn: number;',
      '}',
      "export const AUTH_PATH = '/api/auth';",
      "/** /refresh and /logout need this header with the value '1'. */",
      "export const CSRF_HEADER = 'x-stackfoundry-csrf';",
    ) : undefined,
  ));
}
