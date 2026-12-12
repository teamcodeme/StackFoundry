import type { EntityModel, FieldModel, ProjectModel } from '../model.js';
import { GENERATED_HASH, GENERATED_TS, file, lines, yaml } from '../shared/code.js';
import { dtoType } from '../entity/types.js';

const ownerSingle = (e: EntityModel) => e.relations.filter(r => r.side === 'many-to-one' || r.side === 'one-to-one-owner');
const ownerMany = (e: EntityModel) => e.relations.filter(r => r.side === 'many-to-many-owner');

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
    for (const r of [...ownerSingle(e), ...ownerMany(e)]) {
      const ref: Record<string, unknown> = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' }, ...(r.displayField && r.displayField !== 'id' ? { [r.displayField]: {} } : {}) } };
      resp[r.name] = r.side === 'many-to-many-owner' ? { type: 'array', items: ref } : { ...ref, ...(r.required ? {} : { nullable: true }) };
    }
    out[e.name] = { type: 'object', required: Object.keys(resp), properties: resp };
    if (e.actions.includes('create')) out[`Create${e.name}`] = write(true);
    if (e.actions.includes('update')) out[`Update${e.name}`] = write(false);
    out[`${e.name}Page`] = { type: 'object', required: ['items', 'page', 'size', 'total'], properties: { items: { type: 'array', items: { $ref: `#/components/schemas/${e.name}` } }, page: { type: 'integer' }, size: { type: 'integer' }, total: { type: 'integer' } } };
  }
  out['Problem'] = { type: 'object', required: ['type', 'title', 'status'], properties: { type: { type: 'string' }, title: { type: 'string' }, status: { type: 'integer' }, detail: { type: 'string' }, errors: { type: 'array', items: { type: 'string' } }, requestId: { type: 'string' } } };
  return out;
}

/** packages/contracts/openapi/openapi.generated.yaml — the API contract, derived from the same model as the code. */
export function openapi(m: ProjectModel): string {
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
    paths[`/api/${e.resource}`] = col;
    paths[`/api/${e.resource}/{id}`] = item;
  }
  paths['/api/health/live'] = { get: { tags: ['Health'], operationId: 'live', security: [], responses: { '200': { description: 'Up' } } } };
  paths['/api/health/ready'] = { get: { tags: ['Health'], operationId: 'ready', security: [], responses: { '200': { description: 'Ready' }, '503': problem('Not ready') } } };
  const doc = {
    openapi: '3.0.3',
    info: { title: `${m.title} API`, version: '1.0.0', description: m.description || `Generated by StackFoundry from the ${m.name} model.` },
    security: [{ bearer: [] }],
    paths,
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }, schemas: schemas(m) },
  };
  return file(`${GENERATED_HASH}\n${yaml(doc)}`);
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
    '',
    `export interface ${e.name} {`,
    '  id: string;',
    ...e.fields.map(f => `  ${f.name}: ${f.version ? 'number' : t(f)}${f.required || f.version ? '' : ' | null'};`),
    ...e.fields.filter(f => f.kind === 'imageBlob').map(f => `  ${f.name}ContentType: string | null;`),
    ...ownerSingle(e).map(r => `  ${r.name}: { id: string${r.displayField && r.displayField !== 'id' ? `; ${r.displayField}?: unknown` : ''} }${r.required ? '' : ' | null'};`),
    ...ownerMany(e).map(r => `  ${r.name}: { id: string${r.displayField && r.displayField !== 'id' ? `; ${r.displayField}?: unknown` : ''} }[];`),
    '}',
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
    '',
    ...m.enums.map(en => `export * from './${m.domain}/${en.kebab}.enum.contract.generated.js';`),
    ...m.entities.map(e => `export * from './${m.domain}/${e.kebab}.contract.generated.js';`),
  ));
}

export function contractsPackageJson(m: ProjectModel): string {
  return file(JSON.stringify({
    name: `@${m.name}/contracts`,
    version: '0.1.0',
    private: true,
    license: 'UNLICENSED',
    type: 'module',
    types: './src/index.generated.ts',
    exports: { '.': './src/index.generated.ts', './openapi.yaml': './openapi/openapi.generated.yaml' },
  }, null, 2));
}

export function contractsTsconfig(): string {
  return file(JSON.stringify({
    $comment: 'Generated by StackFoundry. Do not edit.',
    compilerOptions: { target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, skipLibCheck: true, types: [] },
    include: ['src/**/*.ts'],
  }, null, 2));
}
