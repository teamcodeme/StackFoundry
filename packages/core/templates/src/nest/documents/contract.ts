/** Document entities (MongoDB, ADR 0044) in the API contract. */
import type { DocumentEntityModel, DocumentFieldModel, ProjectModel } from '../model.js';
import { type ContractPart, type Schema, body, denied, idParam, instant, json, jsonList, object, problem, query, uuid } from '../contracts/openapi-parts.js';
import { exampleValue } from '../shared/code.js';
import { MAX_LIST, documentIncludes, objectClasses } from './documents.js';
import { searchableDocuments } from '../search/search.js';

function fieldSchema(f: DocumentFieldModel): Schema {
  const numeric = { ...(f.min === undefined ? {} : { minimum: f.min }), ...(f.max === undefined ? {} : { maximum: f.max }) };
  const doc = f.doc ? { description: f.doc } : {};
  switch (f.kind) {
    case 'string': case 'text':
      return { type: 'string', ...(f.minLength === undefined ? {} : { minLength: f.minLength }), maxLength: f.maxLength ?? (f.kind === 'text' ? 65535 : 255), ...(f.pattern ? { pattern: f.pattern } : {}), ...doc };
    case 'integer': case 'long': return { type: 'integer', ...numeric, ...doc };
    case 'float': case 'double': return { type: 'number', ...numeric, ...doc };
    case 'boolean': return { type: 'boolean', ...doc };
    case 'date': return { type: 'string', format: 'date', ...doc };
    case 'instant': return { ...instant, ...doc };
    case 'uuid': return { ...uuid, ...doc };
    case 'enum': return { type: 'string', enum: f.enumValues!, ...doc };
    case 'list': return { type: 'array', maxItems: MAX_LIST, items: fieldSchema(f.element!), ...doc };
    case 'object': return { $ref: `#/components/schemas/${f.className}` };
  }
}

/** Fields as the properties of a body or an answer. `optional`: nothing has to be there, as in a PATCH. */
function fields(all: readonly DocumentFieldModel[], optional = false): { properties: Record<string, Schema>; required: string[] } {
  return {
    properties: Object.fromEntries(all.map(f => [f.name, fieldSchema(f)])),
    required: optional ? [] : all.filter(f => f.required).map(f => f.name),
  };
}

function documentSchemas(d: DocumentEntityModel, m: ProjectModel): Record<string, Schema> {
  const out: Record<string, Schema> = {};
  for (const nested of objectClasses(d.fields)) {
    const { properties, required } = fields(nested.fields!);
    out[nested.className!] = { ...object(properties, required), additionalProperties: false };
  }
  const written = d.fields.filter(f => !f.version);
  const create = fields(written);
  for (const f of written) if (f.tsDefault !== undefined) create.properties[f.name] = { ...create.properties[f.name], default: exampleValue(f.tsDefault) };
  const update = fields(written, true);
  const version = d.versionField;
  const answer = fields(d.fields);
  const nullable = (schema: Schema): Schema => ({ ...schema, nullable: true });
  if (d.actions.includes('create')) out[`Create${d.name}`] = { ...object(create.properties, create.required.filter(name => create.properties[name]!['default'] === undefined)), additionalProperties: false };
  if (d.actions.includes('update')) out[`Update${d.name}`] = { ...object({ ...update.properties, ...(version ? { [version]: { type: 'integer', minimum: 1 } } : {}) }, version ? [version] : []), additionalProperties: false };
  const hidden = new Set(d.fields.filter(f => f.access?.read).map(f => f.name));
  out[d.name] = object({
    id: uuid, ...answer.properties,
    ...Object.fromEntries(documentIncludes(d, m).map(i => [i.name, { type: 'object', description: `Only with include=${i.name}: the ${i.field.reference!.entity}`, required: ['id'], properties: { id: uuid }, additionalProperties: true }])),
    ...(d.draftable ? { isDraft: { type: 'boolean' }, draftOfId: nullable(uuid) } : {}),
    ...(d.audited ? { createdBy: nullable({ type: 'string' }), createdDate: instant, lastModifiedBy: nullable({ type: 'string' }), lastModifiedDate: instant } : {}),
  }, ['id', ...answer.required.filter(name => !hidden.has(name)), ...(d.draftable ? ['isDraft'] : []), ...(d.audited ? ['createdDate', 'lastModifiedDate'] : [])]);
  out[`${d.name}Page`] = object({ items: { type: 'array', items: { $ref: `#/components/schemas/${d.name}` } }, page: { type: 'integer' }, size: { type: 'integer' }, total: { type: 'integer' } });
  return out;
}

function documentPaths(d: DocumentEntityModel, m: ProjectModel): ContractPart['paths'] {
  const max = m.security.maxPageSize;
  const page = (most: number) => [query('page', { type: 'integer', minimum: 0, default: 0 }), query('size', { type: 'integer', minimum: 1, maximum: most, default: Math.min(20, max) })];
  const filters = d.filters.flatMap(f => f.ops.map(op => query(`${f.name}.${op}`, { type: 'string' })));
  const names = documentIncludes(d, m).map(i => i.name);
  const include = names.length ? [query('include', { type: 'string' }, `Comma-separated references to show as full records: ${names.join(', ')}`)] : [];
  /** One operation: who may call it follows the policy of `action`. */
  const op = (id: string, action: DocumentEntityModel['actions'][number], status: string, success: Record<string, unknown>, more: Record<string, unknown> = {}, errors: Record<string, string> = {}) => ({
    tags: [d.name], operationId: `${id}${d.name}`, ...(d.publicActions.includes(action) ? { security: [] } : {}), ...more,
    responses: {
      [status]: success, '400': problem('Invalid input'), ...(d.publicActions.includes(action) ? {} : denied),
      ...Object.fromEntries(Object.entries(errors).map(([code, text]) => [code, problem(text)])),
      '429': problem('Too many requests'), '503': problem('Document store not available'),
    },
  });
  const one = { description: 'The document', content: json(d.name) };
  const missing = { '404': 'Not found' };
  const conflict = { '409': d.versionField ? 'A unique value is taken, or somebody else changed the document' : 'A unique value is taken' };
  const base = `/api/${d.resource}`;
  const collection: Record<string, unknown> = { get: op('list', 'read', '200', { description: 'OK', content: json(`${d.name}Page`) }, { parameters: [...page(max), query('sort', { type: 'array', items: { type: 'string' } }, `field,asc|desc; sortable: ${d.sortable.join(', ')}`), ...filters, ...include] }) };
  const item: Record<string, unknown> = { get: op('get', 'read', '200', one, { parameters: [idParam, ...include] }, missing) };
  const paths: Record<string, Record<string, unknown>> = {
    [base]: collection,
    [`${base}/{id}`]: item,
    [`${base}/aggregate`]: { get: op('aggregate', 'read', '200', { description: 'The aggregate over the documents a list with the same filters returns', content: json('AggregateResult') }, { parameters: [
      query('fn', { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'], default: 'count' }),
      query('field', { type: 'string' }, 'Numeric field to measure (not for count)'),
      query('groupBy', { type: 'string' }, 'Field to group by (at most 100 groups, largest first)'),
      ...filters,
    ] }) },
  };
  if (m.search && searchableDocuments(m).includes(d)) {
    paths[`${base}/search`] = { get: op('search', 'read', '200', { description: 'Matches the caller may read, best first', content: json(`${d.name}Page`) }, { parameters: [{ ...query('q', { type: 'string', minLength: 1, maxLength: 200 }), required: true }, ...page(Math.min(50, max))] }) };
  }
  if (!d.actions.includes('create')) return paths;
  const many = (property: string, items: Schema, unique = false): Schema => ({ required: true, content: { 'application/json': { schema: { ...object({ [property]: { type: 'array', minItems: 1, maxItems: 100, ...(unique ? { uniqueItems: true } : {}), items } }), additionalProperties: false } } } });
  collection['post'] = op('create', 'create', '201', one, { requestBody: body(`Create${d.name}`) }, conflict);
  item['put'] = op('replace', 'update', '200', one, { parameters: [idParam], requestBody: body(`Create${d.name}`) }, { ...missing, ...conflict });
  item['patch'] = op('update', 'update', '200', one, { parameters: [idParam], requestBody: body(`Update${d.name}`) }, { ...missing, ...conflict });
  item['delete'] = op('delete', 'delete', '204', { description: 'Deleted' }, { parameters: [idParam] }, missing);
  paths[`${base}/bulk`] = { post: op('createMany', 'create', '201', { description: 'Created, in request order (all or none)', content: jsonList(d.name) }, { requestBody: many('items', { $ref: `#/components/schemas/Create${d.name}` }) }, conflict) };
  paths[`${base}/bulk-delete`] = { post: op('deleteMany', 'delete', '204', { description: 'Deleted (all or none)' }, { requestBody: many('ids', uuid, true) }, { '404': 'One of the documents was not found; nothing was deleted' }) };
  if (d.draftable) {
    paths[`${base}/{id}/draft`] = { post: op('draft', 'update', '201', { description: 'A new draft', content: json(d.name) }, { parameters: [idParam] }, missing) };
    paths[`${base}/{id}/publish`] = { post: op('publish', 'update', '200', { description: 'The original, with the draft published into it', content: json(d.name) }, { parameters: [idParam] }, { ...missing, ...conflict }) };
  }
  if (d.softDelete) paths[`${base}/{id}/restore`] = { post: op('restore', 'delete', '200', { description: 'Restored', content: json(d.name) }, { parameters: [idParam] }, { '404': 'Not found among deleted documents', '409': 'A unique value is taken' }) };
  return paths;
}

export function documentsContract(m: ProjectModel): ContractPart {
  const all = m.documents?.entities ?? [];
  return { paths: Object.assign({}, ...all.map(d => documentPaths(d, m))), schemas: Object.assign({}, ...all.map(d => documentSchemas(d, m))) };
}
