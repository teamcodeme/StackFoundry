/**
 * Read-only GraphQL API (P5, ADR 0036): `api.graphql: true`. POST /api/graphql answers queries only, one root field
 * per readable entity for a record and one for a page. Every root field calls the same service method as the REST
 * endpoint, so roles, tenancy, row owners, drafts, soft deletes and field policies apply unchanged, and the caller
 * must hold `<entity>:read` for each root field. Documents are bounded (length, depth, field count, root fields) and
 * introspection is off in production.
 */
import type { DocumentEntityModel, DocumentFieldModel, EntityModel, FieldModel, ProjectModel, RelationModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

const camel = (kebab: string) => kebab.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Fields GraphQL exposes: scalars only. Binary, JSON and list fields stay on the REST API. */
export const graphqlFields = (e: EntityModel): FieldModel[] => e.fields.filter(f => !['json', 'blob', 'imageBlob', 'list'].includes(f.kind));

const scalarOf = (f: FieldModel): string =>
  f.kind === 'integer' ? 'Int' : f.kind === 'float' || f.kind === 'double' ? 'Float' : f.kind === 'boolean' ? 'Boolean' : f.kind === 'uuid' ? 'ID' : 'String';

const references = (e: EntityModel): RelationModel[] => e.relations.filter(r => r.writable);

export const graphqlEntities = (m: ProjectModel): EntityModel[] => m.entities.filter(e => e.actions.includes('read'));

/** Document entities (ADR 0044 part 12): top-level scalar and enum fields; nested objects and lists stay on REST. */
export const graphqlDocuments = (m: ProjectModel): DocumentEntityModel[] => (m.documents?.entities ?? []).filter(d => d.actions.includes('read'));
export const graphqlDocumentFields = (d: DocumentEntityModel): DocumentFieldModel[] => d.fields.filter(f => f.kind !== 'object' && f.kind !== 'list');
const docScalarOf = (f: DocumentFieldModel): string =>
  f.kind === 'integer' ? 'Int' : f.kind === 'float' || f.kind === 'double' ? 'Float' : f.kind === 'boolean' ? 'Boolean' : f.kind === 'uuid' ? 'ID' : 'String';

/** Root field names: `article` and `articles` (`articleList` when the plural is the singular). */
export function rootFields(e: Pick<EntityModel, 'camel' | 'resource'>): { one: string; many: string } {
  const one = e.camel;
  const plural = camel(e.resource);
  return { one, many: plural === one ? one + 'List' : plural };
}

/** The schema in SDL, generated from the model. */
export function graphqlSdl(m: ProjectModel): string {
  const types = graphqlEntities(m).map(e => lines(
    e.doc ? `"""${e.doc.replace(/"""/g, "'''")}"""` : undefined,
    `type ${e.name} {`,
    '  id: ID!',
    ...graphqlFields(e).map(f => `  ${f.name}: ${scalarOf(f)}`),
    ...references(e).map(r => r.side === 'many-to-many-owner' ? `  ${r.name}: [Reference!]` : `  ${r.name}: Reference`),
    '}',
    '',
    `type ${e.name}Page {`,
    `  items: [${e.name}!]!`,
    '  page: Int!',
    '  size: Int!',
    '  total: Int!',
    '}',
  ));
  const documents = graphqlDocuments(m).map(d => lines(
    d.doc ? `"""${d.doc.replace(/"""/g, "'''")}"""` : undefined,
    `type ${d.name} {`,
    '  id: ID!',
    ...graphqlDocumentFields(d).map(f => `  ${f.name}: ${docScalarOf(f)}`),
    ...(d.draftable ? ['  isDraft: Boolean', '  draftOfId: ID'] : []),
    ...(d.audited ? ['  createdBy: String', '  createdDate: String', '  lastModifiedBy: String', '  lastModifiedDate: String'] : []),
    '}',
    '',
    `type ${d.name}Page {`,
    `  items: [${d.name}!]!`,
    '  page: Int!',
    '  size: Int!',
    '  total: Int!',
    '}',
  ));
  return lines(
    '"""A referenced record: its id and, when the schema names a display field, that value as text."""',
    'type Reference {',
    '  id: ID!',
    '  label: String',
    '}',
    '',
    ...types.flatMap(t => [t, '']),
    ...documents.flatMap(t => [t, '']),
    'type Query {',
    ...graphqlEntities(m).flatMap(e => {
      const r = rootFields(e);
      return [
        `  ${r.one}(id: ID!): ${e.name}`,
        `  ${r.many}(page: Int, size: Int, sort: String): ${e.name}Page!`,
      ];
    }),
    ...graphqlDocuments(m).flatMap(d => {
      const r = rootFields(d);
      return [`  ${r.one}(id: ID!): ${d.name}`, `  ${r.many}(page: Int, size: Int, sort: String): ${d.name}Page!`];
    }),
    '}',
  );
}

const SPEC = (e: EntityModel) => `${e.name.toUpperCase()}_LIST_SPEC`;
const serviceImport = (m: ProjectModel, e: EntityModel) =>
  `import { ${e.name}Service } from '../modules/${m.domain}/entities/${e.kebab}/services/${e.kebab}.service.js';\nimport { ${SPEC(e)} } from '../modules/${m.domain}/entities/${e.kebab}/constants/${e.kebab}.constants.generated.js';`;

/** apps/api/src/graphql/graphql.schema.generated.ts — SDL, resolvers and limits. */
export function graphqlSchemaFile(m: ProjectModel): string {
  const entities = graphqlEntities(m);
  const documents = graphqlDocuments(m);
  const DSPEC = (d: DocumentEntityModel) => `${d.name.toUpperCase()}_LIST_SPEC`;
  const hides = documents.some(d => d.fields.some(f => f.access));
  return file(lines(
    GENERATED_TS,
    '// Read-only GraphQL schema (ADR 0036). Every root field checks `<entity>:read` and calls the entity service, the',
    '// same code path as GET /api/<resource>, so every access rule of the REST API applies.',
    "import { buildSchema, type GraphQLSchema } from 'graphql';",
    "import type { ModuleRef } from '@nestjs/core';",
    "import { ForbiddenException, ParseUUIDPipe } from '@nestjs/common';",
    "import { parseListQuery } from '../common/query/list-query.generated.js';",
    `import { currentRoles, ${hides ? 'hiddenFields, ' : ''}isAllowed } from '../security/policies/policies.generated.js';`,
    ...entities.map(e => serviceImport(m, e)),
    ...documents.map(d => `import { ${d.name}DocumentService } from '../modules/${m.domain}/documents/${d.kebab}/services/${d.kebab}.service.generated.js';\nimport { ${DSPEC(d)} } from '../modules/${m.domain}/documents/${d.kebab}/dto/${d.kebab}.dto.generated.js';`),
    documents.length ? "import type { ListSpec } from '../common/query/list-query.generated.js';" : undefined,
    '',
    'export const SDL = `',
    graphqlSdl(m).replace(/`/g, '\\`'),
    '`;',
    '',
    '/** Read permissions that are public in the policies: any authenticated caller of /api/graphql may use them. */',
    `const PUBLIC_READS: ReadonlySet<string> = new Set([${[...entities, ...documents].filter(e => e.publicActions.includes('read')).map(e => q(`${e.kebab}:read`)).join(', ')}]);`,
    '',
    'function requireRead(permission: string): void {',
    "  if (PUBLIC_READS.has(permission) || isAllowed(currentRoles(permission), permission)) return;",
    "  throw new ForbiddenException('You do not have permission to read this resource.');",
    '}',
    '',
    '/** Refuses an id that no record can have, as the REST API does, before it reaches the database. */',
    'const uuid = new ParseUUIDPipe();',
    "const recordId = async (id: string): Promise<string> => { await uuid.transform(id, { type: 'custom' }); return id; };",
    '',
    'type Row = Record<string, unknown>;',
    entities.some(e => references(e).length) ? lines(
      'const ref = (value: unknown, display: string | undefined): { id: string; label: string | null } | null => {',
      "  if (!value || typeof value !== 'object') return null;",
      '  const v = value as Row;',
      '  const label = display !== undefined && v[display] !== undefined && v[display] !== null ? String(v[display]) : null;',
      '  return { id: String(v[\'id\']), label };',
      '};',
    ) : undefined,
    '',
    ...entities.map(e => lines(
      `function shape${e.name}(row: unknown): Row {`,
      '  const r = row as Row;',
      '  return {',
      '    ...r,',
      ...references(e).map(rel => rel.side === 'many-to-many-owner'
        ? `    ${rel.name}: Array.isArray(r[${q(rel.name)}]) ? (r[${q(rel.name)}] as unknown[]).map(x => ref(x, ${rel.displayField ? q(rel.displayField) : 'undefined'})) : null,`
        : `    ${rel.name}: ref(r[${q(rel.name)}], ${rel.displayField ? q(rel.displayField) : 'undefined'}),`),
      '  };',
      '}',
      '',
    )),
    '/** The executable schema; resolvers get the services from the Nest container. */',
    'export function createSchema(modules: ModuleRef): { schema: GraphQLSchema; root: Record<string, unknown> } {',
    '  const schema = buildSchema(SDL);',
    ...entities.map(e => `  const ${e.camel}Service = modules.get(${e.name}Service, { strict: false });`),
    ...documents.map(d => `  const ${d.camel}Documents = modules.get(${d.name}DocumentService, { strict: false });`),
    '  const root: Record<string, unknown> = {',
    ...entities.flatMap(e => {
      const r = rootFields(e);
      return [
        `    ${r.one}: async ({ id }: { id: string }) => { requireRead(${q(`${e.kebab}:read`)}); return shape${e.name}(await ${e.camel}Service.findOne(await recordId(id))); },`,
        `    ${r.many}: async (args: { page?: number | null; size?: number | null; sort?: string | null }) => {`,
        `      requireRead(${q(`${e.kebab}:read`)});`,
        "      const raw: Record<string, unknown> = {};",
        "      if (args.page !== undefined && args.page !== null) raw['page'] = String(args.page);",
        "      if (args.size !== undefined && args.size !== null) raw['size'] = String(args.size);",
        "      if (args.sort) raw['sort'] = args.sort;",
        `      const result = await ${e.camel}Service.findAll(parseListQuery(raw, ${SPEC(e)}));`,
        `      return { ...result, items: result.items.map(shape${e.name}) };`,
        '    },',
      ];
    }),
    // Documents (ADR 0044 part 12): the document service's findOne/findAll, with its tenant, row and field rules.
    ...documents.flatMap(d => {
      const r = rootFields(d);
      return [
        `    ${r.one}: async ({ id }: { id: string }) => { requireRead(${q(`${d.kebab}:read`)}); return ${d.camel}Documents.findOne(await recordId(id)); },`,
        `    ${r.many}: async (args: { page?: number | null; size?: number | null; sort?: string | null }) => {`,
        `      requireRead(${q(`${d.kebab}:read`)});`,
        "      const raw: Record<string, unknown> = {};",
        "      if (args.page !== undefined && args.page !== null) raw['page'] = String(args.page);",
        "      if (args.size !== undefined && args.size !== null) raw['size'] = String(args.size);",
        "      if (args.sort) raw['sort'] = args.sort;",
        `      return ${d.camel}Documents.findAll(parseListQuery(raw, ${DSPEC(d)} as unknown as ListSpec${d.fields.some(f => f.access) ? `, hiddenFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:read`)}))` : ''}));`,
        '    },',
      ];
    }),
    '  };',
    '  return { schema, root };',
    '}',
  ));
}

/** apps/api/src/graphql/graphql.controller.generated.ts — POST /api/graphql. */
export function graphqlController(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// POST /api/graphql (ADR 0036): queries only, one operation per request, bounded documents. Errors carry a code',
    '// and, below 500, the same message the REST API would give; never a stack trace or an internal message.',
    "import { BadRequestException, Body, Controller, HttpCode, HttpException, Logger, Post, type OnModuleInit } from '@nestjs/common';",
    "import { ModuleRef } from '@nestjs/core';",
    "import * as api from '@nestjs/swagger';",
    "import { GraphQLError, NoSchemaIntrospectionCustomRule, execute, parse, specifiedRules, validate, type DocumentNode, type FragmentDefinitionNode, type GraphQLSchema, type SelectionSetNode } from 'graphql';",
    "import { RequirePermission } from '../security/decorators.generated.js';",
    shared ? "import { TenantScope } from '../security/decorators.generated.js';" : undefined,
    "import { loadConfig } from '../config/configuration.generated.js';",
    "import { createSchema } from './graphql.schema.generated.js';",
    '',
    "const CODES: Record<number, string> = { 400: 'BAD_USER_INPUT', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 429: 'RATE_LIMITED', 503: 'UNAVAILABLE' };",
    '',
    'interface Limits { readonly maxLength: number; readonly maxDepth: number; readonly maxFields: number; readonly maxRootFields: number }',
    '',
    'interface Size { readonly depth: number; readonly fields: number; readonly roots: number }',
    '',
    '/**',
    ' * What the operation asks for with its fragments written out: how deep it goes, how many fields it has, and how many of',
    ' * those are root fields. Every fragment is measured once, however often it is used: a short document can write out to more',
    ' * fields than there is time to count. Validation has refused fragments that contain themselves.',
    ' */',
    'export function measure(doc: DocumentNode): Size {',
    '  const fragments = new Map<string, FragmentDefinitionNode>();',
    "  for (const d of doc.definitions) if (d.kind === 'FragmentDefinition') fragments.set(d.name.value, d);",
    '  const known = new Map<string, Size>();',
    '  const fragment = (name: string): Size => {',
    '    const size = known.get(name) ?? of(fragments.get(name)?.selectionSet);',
    '    known.set(name, size);',
    '    return size;',
    '  };',
    '  const of = (set: SelectionSetNode | undefined): Size => {',
    '    let [depth, fields, roots] = [0, 0, 0];',
    '    for (const s of set?.selections ?? []) {',
    "      const inner = s.kind === 'FragmentSpread' ? fragment(s.name.value) : of(s.selectionSet);",
    "      const one = s.kind === 'Field' ? { depth: inner.depth + 1, fields: inner.fields + 1, roots: 1 } : inner;",
    '      [depth, fields, roots] = [Math.max(depth, one.depth), fields + one.fields, roots + one.roots];',
    '    }',
    '    return { depth, fields, roots };',
    '  };',
    "  const op = doc.definitions.find(d => d.kind === 'OperationDefinition');",
    "  return of(op?.kind === 'OperationDefinition' ? op.selectionSet : undefined);",
    '}',
    '',
    '@api.ApiTags(\'graphql\')',
    '@api.ApiBearerAuth()',
    shared ? "@TenantScope('tenant')" : undefined,
    "@Controller('graphql')",
    'export class GraphqlController implements OnModuleInit {',
    '  private readonly logger = new Logger(GraphqlController.name);',
    '  private readonly config = loadConfig().graphql;',
    '  private schema!: GraphQLSchema;',
    '  private root!: Record<string, unknown>;',
    '',
    '  constructor(private readonly modules: ModuleRef) {}',
    '',
    '  onModuleInit(): void {',
    '    ({ schema: this.schema, root: this.root } = createSchema(this.modules));',
    '  }',
    '',
    '  @Post()',
    '  @HttpCode(200)',
    "  @RequirePermission('graphql:query')",
    "  @api.ApiOperation({ summary: 'Read-only GraphQL query (ADR 0036)' })",
    '  async query(@Body() body: unknown): Promise<{ data?: unknown; errors?: unknown[] }> {',
    "    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Send one JSON object: { query, variables?, operationName? }.');",
    '    const { query, variables, operationName } = body as Record<string, unknown>;',
    "    if (typeof query !== 'string' || query.length === 0) throw new BadRequestException('query must be a non-empty string.');",
    '    const limits: Limits = this.config;',
    '    if (query.length > limits.maxLength) throw new BadRequestException(`query is longer than ${limits.maxLength} characters.`);',
    "    if (variables !== undefined && variables !== null && (typeof variables !== 'object' || Array.isArray(variables))) throw new BadRequestException('variables must be an object.');",
    "    if (operationName !== undefined && operationName !== null && typeof operationName !== 'string') throw new BadRequestException('operationName must be a string.');",
    '    let doc: DocumentNode;',
    '    try {',
    '      doc = parse(query, { maxTokens: 5000 });',
    '    } catch (error) {',
    "      throw new BadRequestException(error instanceof GraphQLError ? error.message : 'The query could not be parsed.');",
    '    }',
    "    const ops = doc.definitions.filter(d => d.kind === 'OperationDefinition');",
    "    if (ops.length !== 1) throw new BadRequestException('Send exactly one operation per request.');",
    "    if (ops[0]!.kind === 'OperationDefinition' && ops[0]!.operation !== 'query') throw new BadRequestException('Only queries are supported; use the REST API to change data.');",
    '    const rules = this.config.introspection ? specifiedRules : [...specifiedRules, NoSchemaIntrospectionCustomRule];',
    '    const invalid = validate(this.schema, doc, rules, { maxErrors: 10, hideSuggestions: !this.config.introspection }); // suggestions tell the schema, too',
    "    if (invalid.length) throw new BadRequestException({ message: invalid.map(e => e.message), error: 'Bad Request' });",
    '    const size = measure(doc);',
    '    if (size.depth > limits.maxDepth) throw new BadRequestException(`The query is nested deeper than ${limits.maxDepth} levels.`);',
    '    if (size.fields > limits.maxFields) throw new BadRequestException(`The query selects more than ${limits.maxFields} fields.`);',
    '    if (size.roots > limits.maxRootFields) throw new BadRequestException(`The query has more than ${limits.maxRootFields} root fields.`);',
    '    const result = await execute({ schema: this.schema, document: doc, rootValue: this.root, variableValues: (variables ?? undefined) as Record<string, unknown> | undefined, operationName: (operationName ?? undefined) as string | undefined });',
    '    return {',
    '      ...(result.data !== undefined ? { data: result.data } : {}),',
    '      ...(result.errors?.length ? { errors: result.errors.map(e => this.toError(e)) } : {}),',
    '    };',
    '  }',
    '',
    '  private toError(error: GraphQLError): { message: string; path?: readonly (string | number)[]; extensions: { code: string } } {',
    '    const original = error.originalError;',
    '    const path = error.path ? { path: error.path } : {};',
    '    if (original instanceof HttpException) {',
    '      const status = original.getStatus();',
    "      const response = original.getResponse() as { message?: unknown } | string;",
    "      const message = status >= 500 ? 'The service could not answer this field.' : typeof response === 'string' ? response : Array.isArray(response.message) ? response.message.join('; ') : String(response.message ?? original.message);",
    "      return { message, ...path, extensions: { code: CODES[status] ?? (status >= 500 ? 'INTERNAL' : 'BAD_REQUEST') } };",
    '    }',
    '    // The question itself is wrong, such as a variable that is missing.',
    "    if (!original || original instanceof GraphQLError) return { message: error.message, ...path, extensions: { code: 'BAD_USER_INPUT' } };",
    "    this.logger.error({ error: original.name, path: error.path?.join('.') });",
    "    return { message: 'Internal error.', ...path, extensions: { code: 'INTERNAL' } };",
    '  }',
    '}',
  ));
}

/** apps/api/src/graphql/graphql.module.generated.ts */
export function graphqlModule(): string {
  return file(lines(
    GENERATED_TS,
    "import { Module } from '@nestjs/common';",
    "import { GraphqlController } from './graphql.controller.generated.js';",
    '',
    '@Module({ controllers: [GraphqlController] })',
    'export class GraphqlModule {}',
  ));
}

/** The config loader lines. */
export function graphqlConfigLoader(): string {
  return lines(
    "function loadGraphqlConfig(env: NodeJS.ProcessEnv, production: boolean): AppConfig['graphql'] {",
    '  return {',
    "    // Introspection lets anyone with a token read the whole schema: off in production unless enabled.",
    "    introspection: bool(env, 'GRAPHQL_INTROSPECTION', !production),",
    "    maxLength: int(env, 'GRAPHQL_MAX_QUERY_LENGTH', 8000, 100, 100000),",
    "    maxDepth: int(env, 'GRAPHQL_MAX_DEPTH', 6, 2, 20),",
    "    maxFields: int(env, 'GRAPHQL_MAX_FIELDS', 200, 10, 5000),",
    "    maxRootFields: int(env, 'GRAPHQL_MAX_ROOT_FIELDS', 10, 1, 50),",
    '  };',
    '}',
    '',
  );
}

/** tests/generated/graphql/graphql.test.ts */
export function graphqlTest(m: ProjectModel): string {
  const e = graphqlEntities(m).find(x => x.exampleBlocker === undefined && x.actions.includes('read'));
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('graphql', () => {", "  it.skip('needs a readable entity with fixtures', () => {});", '});'));
  const r = rootFields(e);
  const field = graphqlFields(e).find(f => !f.access?.read && f.kind !== 'boolean') ?? graphqlFields(e).find(f => !f.access?.read);
  // Access rules (ADR 0072) do not apply to public reads.
  const ruled = m.security.accessRules ? graphqlEntities(m).find(x => x.actions.includes('read') && !x.publicActions.includes('read')) : undefined;
  const sel = field ? `id ${field.name}` : 'id';
  // A field policy (ADR 0021): a role that may read the entity but not the field gets null for it.
  const hidden = graphqlEntities(m).flatMap(x => x.exampleBlocker === undefined ? graphqlFields(x).filter(f => f.access?.read).map(f => {
    const role = (x.policy.roles['read'] ?? []).find(r => !f.access!.read!.includes(r) && r !== 'ROLE_ADMIN');
    return role ? { e: x, f, role } : undefined;
  }) : []).find(x => x !== undefined);
  return file(lines(
    GENERATED_TS,
    `// Read-only GraphQL API (ADR 0036) on ${e.name}: same records and rules as GET /api/${e.resource}, bounded documents.`,
    "import assert from 'node:assert/strict';",
    "import { after, before, describe, it } from 'node:test';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { ${[...new Set([e.name, ...(hidden ? [hidden.e.name] : [])])].map(n => `insert${n}`).join(', ')} } from '../support/fixtures.generated.js';`,
    '',
    "describe('graphql', () => {",
    '  let t: TestApp;',
    '  let admin: string;',
    "  const gql = (query: string, token?: string, variables?: Record<string, unknown>) => t.request('POST', '/api/graphql', { token, body: { query, ...(variables ? { variables } : {}) } });",
    '',
    '  before(async () => {',
    m.security.accessRules ? "    t = await startTestApp({ ACCESS_RULES_REFRESH_MS: '100' });" : '    t = await startTestApp();',
    '    await t.reset();',
    '    admin = await t.admin();',
    '  });',
    '  after(async () => t?.close());',
    '',
    `  it('returns the same ${e.name} as the REST API', async () => {`,
    `    const row = await insert${e.name}(t.dataSource);`,
    `    const rest = await t.request('GET', \`/api/${e.resource}/\${row.id}\`, { token: admin });`,
    '    assert.equal(rest.status, 200);',
    `    const res = await gql('query One($id: ID!) { ${r.one}(id: $id) { ${sel} } }', admin, { id: row.id });`,
    '    assert.equal(res.status, 200, JSON.stringify(res.body));',
    '    assert.equal(res.body.errors, undefined, JSON.stringify(res.body));',
    `    assert.equal(res.body.data.${r.one}.id, row.id);`,
    field ? `    assert.equal(String(res.body.data.${r.one}.${field.name}), String(rest.body.${field.name}));` : undefined,
    `    const list = await gql('{ ${r.many}(size: 5) { total size items { id } } }', admin);`,
    `    assert.ok(list.body.data.${r.many}.items.some((x: { id: string }) => x.id === row.id));`,
    `    assert.equal(list.body.data.${r.many}.size, 5);`,
    '  });',
    '',
    "  it('reports a missing record as NOT_FOUND', async () => {",
    `    const res = await gql('{ ${r.one}(id: "00000000-0000-4000-8000-000000000999") { id } }', admin);`,
    '    assert.equal(res.status, 200);',
    `    assert.equal(res.body.data.${r.one}, null);`,
    "    assert.equal(res.body.errors[0].extensions.code, 'NOT_FOUND');",
    '  });',
    '',
    "  it('needs a token and a role that may read', async () => {",
    `    assert.equal((await gql('{ ${r.many} { total } }')).status, 401);`,
    "    const nobody = await t.token(['ROLE_NOBODY']);",
    `    assert.equal((await gql('{ ${r.many} { total } }', nobody)).status, 403);`,
    '  });',
    '',
    ruled ? lines(
      "  it('follows access rules made at runtime (ADR 0072), for one field and for the endpoint', async () => {",
      "    const denied = async (permission: string) => {",
      "      await t.dataSource.query(\"INSERT INTO access_rule (permission, effect, role, reason) VALUES ($1, 'deny', '*', 'test')\", [permission]);",
      '      try {',
      '        await new Promise(resolve => setTimeout(resolve, 150));',
      `        return await gql('{ ${rootFields(ruled).many} { total } }', admin);`,
      "      } finally { await t.dataSource.query('DELETE FROM access_rule'); }",
      '    };',
      `    const field = await denied('${ruled.kebab}:read');`,
      "    assert.equal(field.body.errors?.[0]?.extensions?.code, 'FORBIDDEN', JSON.stringify(field.body));",
      "    assert.equal((await denied('graphql:query')).status, 403);",
      '    await new Promise(resolve => setTimeout(resolve, 150));',
      '  });',
      '',
    ) : undefined,
    "  it('refuses mutations, several operations, and bad input', async () => {",
    "    assert.equal((await gql('mutation { x }', admin)).status, 400);",
    `    assert.equal((await gql('query A { ${r.many} { total } } query B { ${r.many} { total } }', admin)).status, 400);`,
    "    assert.equal((await gql('{ nothing }', admin)).status, 400);",
    "    assert.equal((await gql('{', admin)).status, 400);",
    `    const bad = await gql('{ ${r.many}(size: 100000) { total } }', admin);`,
    "    assert.equal(bad.body.errors[0].extensions.code, 'BAD_USER_INPUT');",
    "    assert.equal((await t.request('POST', '/api/graphql', { token: admin, body: [{ query: '{ __typename }' }] })).status, 400);",
    '  });',
    '',
    m.tenancy.mode !== 'single' && e.scope === 'tenant' ? lines(
      "  it('shows another tenant nothing', async () => {",
      `    const row = await insert${e.name}(t.dataSource);`,
      '    const other = await t.createTenant();',
      '    const outsider = await t.admin({ member: other });',
      `    const list = await t.request('POST', '/api/graphql', { token: outsider, tenant: other, body: { query: '{ ${r.many}(size: 50) { items { id } } }' } });`,
      '    assert.equal(list.status, 200, JSON.stringify(list.body));',
      `    assert.equal(list.body.data.${r.many}.items.some((x: { id: string }) => x.id === row.id), false);`,
      `    const one = await t.request('POST', '/api/graphql', { token: outsider, tenant: other, body: { query: \`{ ${r.one}(id: "\${row.id}") { id } }\` } });`,
      `    assert.equal(one.body.data.${r.one}, null);`,
      "    assert.equal(one.body.errors[0].extensions.code, 'NOT_FOUND');",
      '  });',
      '',
    ) : undefined,
    hidden ? lines(
      `  it('returns null for ${hidden.e.name}.${hidden.f.name}, which ${hidden.role} may not read', async () => {`,
      `    const row = await insert${hidden.e.name}(t.dataSource);`,
      `    const query = \`{ ${rootFields(hidden.e).one}(id: "\${row.id}") { id ${hidden.f.name} } }\`;`,
      `    const limited = await gql(query, await t.token([${q(hidden.role)}]));`,
      '    assert.equal(limited.body.errors, undefined, JSON.stringify(limited.body));',
      `    assert.equal(limited.body.data.${rootFields(hidden.e).one}.${hidden.f.name}, null);`,
      `    const full = await gql(query, admin);`,
      `    assert.notEqual(full.body.data.${rootFields(hidden.e).one}.${hidden.f.name}, null);`,
      '  });',
      '',
    ) : undefined,
    "  it('bounds the size of a document', async () => {",
    `    const wide = '{ ' + Array.from({ length: 11 }, (_, i) => \`a\${i}: ${r.many} { total }\`).join(' ') + ' }';`,
    '    assert.equal((await gql(wide, admin)).status, 400);',
    "    const fields = '{ ' + Array.from({ length: 201 }, (_, i) => `f${i}: __typename`).join(' ') + ' }';",
    '    assert.equal((await gql(fields, admin)).status, 400);',
    "    assert.equal((await gql('{ __typename ' + ' '.repeat(9000) + '}', admin)).status, 400);",
    '  });',
    '});',
  ));
}

/** docs/api/graphql.generated.md */
export function graphqlDoc(m: ProjectModel): string {
  return file(`# GraphQL API (${m.title})

\`POST /api/graphql\` answers read-only queries (ADR 0036). Changes go through the REST API.

- Every root field needs the same permission as \`GET /api/<resource>\` (\`<entity>:read\`), and calling the endpoint at
  all needs \`graphql:query\` (every role that may read something). Tenancy, row owners, drafts, soft deletes and field
  policies apply exactly as on REST: a field you may not read comes back as null.
- One operation per request, queries only. Limits: \`GRAPHQL_MAX_QUERY_LENGTH\` (8000 characters), \`GRAPHQL_MAX_DEPTH\` (6),
  \`GRAPHQL_MAX_FIELDS\` (200, fragments expanded), \`GRAPHQL_MAX_ROOT_FIELDS\` (10, fragments expanded). Page sizes follow the REST limits.
- Introspection is off in production unless \`GRAPHQL_INTROSPECTION=true\`; this file is the schema.
- Binary, JSON and list fields are not in the schema: read them through REST.

## Schema

\`\`\`graphql
${graphqlSdl(m)}
\`\`\`
`);
}
