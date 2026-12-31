/**
 * Read-only gRPC API (P5, ADR 0037): `api.grpc: true`. A second listener (GRPC_PORT, off unless GRPC_ENABLED) serves
 * Get<Entity> and List<Entities> per readable entity. Every call is authenticated with the same TokenVerifier as the
 * REST API, rate limited, checked against `<entity>:read`, and runs the entity service inside a request context, so
 * row owners, drafts, soft deletes and field policies apply as on REST. Field numbers are derived from field names,
 * so adding or reordering fields never renumbers existing ones.
 */
import type { DocumentEntityModel, DocumentFieldModel, EntityModel, FieldModel, ProjectModel, RelationModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

export const grpcEntities = (m: ProjectModel): EntityModel[] => m.entities.filter(e => e.actions.includes('read'));
/** Scalars only: binary, JSON and list fields stay on REST. */
export const grpcFields = (e: EntityModel): FieldModel[] => e.fields.filter(f => !['json', 'blob', 'imageBlob', 'list'].includes(f.kind));
/** Document entities (ADR 0044 part 13): top-level scalar and enum fields; nested objects and lists stay on REST. */
export const grpcDocuments = (m: ProjectModel): DocumentEntityModel[] => (m.documents?.entities ?? []).filter(d => d.actions.includes('read'));
export const grpcDocumentFields = (d: DocumentEntityModel): DocumentFieldModel[] => d.fields.filter(f => f.kind !== 'object' && f.kind !== 'list');
/** Draft and audit fields the document service adds to every response, as (name, proto type). */
const documentExtras = (d: DocumentEntityModel): [string, string][] => [
  ...(d.draftable ? [['isDraft', 'bool'], ['draftOfId', 'string']] as [string, string][] : []),
  ...(d.audited ? [['createdBy', 'string'], ['createdDate', 'string'], ['lastModifiedBy', 'string'], ['lastModifiedDate', 'string']] as [string, string][] : []),
];
const docProtoType = (f: DocumentFieldModel): string =>
  f.kind === 'integer' ? 'int32' : f.kind === 'long' ? 'int64' : f.kind === 'float' || f.kind === 'double' ? 'double' : f.kind === 'boolean' ? 'bool' : 'string';
type Target = Pick<EntityModel, 'name' | 'kebab' | 'camel' | 'scope' | 'resource' | 'publicActions'>;
const refs = (e: EntityModel): RelationModel[] => e.relations.filter(r => r.writable);
const protoType = (f: FieldModel): string =>
  f.kind === 'integer' ? 'int32' : f.kind === 'float' || f.kind === 'double' ? 'double' : f.kind === 'boolean' ? 'bool' : 'string';
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
const pascal = (kebab: string) => kebab.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('');

/** proto package: `<project>.v1`. */
export const grpcPackage = (m: ProjectModel): string => `${snake(m.name).replace(/[^a-z0-9_]/g, '_')}.v1`;
export const grpcService = (m: ProjectModel): string => `${m.title.replace(/[^A-Za-z0-9]/g, '')}ReadService`;

/**
 * Stable field numbers: 1 is the id, the others come from an FNV-1a hash of the field name in 16..100015 (outside
 * the reserved 19000-19999), so a field keeps its number when others are added, removed or reordered.
 */
export function fieldNumber(name: string): number {
  let h = 0x811c9dc5;
  for (const ch of name) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  let n = 16 + (h % 100000);
  if (n >= 19000 && n <= 19999) n += 1000;
  return n;
}

interface ProtoField {
  readonly name: string;
  readonly type: string;
  readonly id: number;
  readonly repeated?: boolean;
  readonly optional?: boolean;
  /** Its name in the JSON of the REST API, where that is another one. */
  readonly property?: string;
}
interface ProtoMessage { readonly name: string; readonly fields: readonly ProtoField[] }

/** Messages and methods, shared by the .proto text and the JSON descriptor the server loads. */
export function grpcContract(m: ProjectModel): { messages: ProtoMessage[]; methods: { name: string; request: string; response: string; entity: Target; kind: 'get' | 'list'; document: boolean }[]; errors: string[] } {
  const errors: string[] = [];
  const messages: ProtoMessage[] = [
    { name: 'Reference', fields: [{ name: 'id', type: 'string', id: 1 }, { name: 'label', type: 'string', id: 2, optional: true }] },
  ];
  const methods: ReturnType<typeof grpcContract>['methods'] = [];
  const add = (e: Target, fields: ProtoField[], document: boolean): void => {
    const seen = new Map<number, string>();
    for (const f of fields) {
      const other = seen.get(f.id);
      if (other) errors.push(`${e.name}: fields ${other} and ${f.name} hash to the same gRPC field number ${f.id} (api.grpc); rename one of them`);
      seen.set(f.id, f.name);
    }
    const plural = pascal(e.resource);
    const many = plural === e.name ? `${e.name}List` : plural;
    messages.push(
      { name: e.name, fields },
      { name: `Get${e.name}Request`, fields: [{ name: 'id', type: 'string', id: 1 }] },
      { name: `List${many}Request`, fields: [{ name: 'page', type: 'int32', id: 1 }, { name: 'size', type: 'int32', id: 2 }, { name: 'sort', type: 'string', id: 3 }] },
      { name: `${e.name}Page`, fields: [{ name: 'items', type: e.name, id: 1, repeated: true }, { name: 'page', type: 'int32', id: 2 }, { name: 'size', type: 'int32', id: 3 }, { name: 'total', type: 'int64', id: 4 }] },
    );
    methods.push({ name: `Get${e.name}`, request: `Get${e.name}Request`, response: e.name, entity: e, kind: 'get', document });
    methods.push({ name: `List${many}`, request: `List${many}Request`, response: `${e.name}Page`, entity: e, kind: 'list', document });
  };
  for (const e of grpcEntities(m)) {
    const fields: ProtoField[] = [{ name: 'id', type: 'string', id: 1 }];
    for (const f of grpcFields(e)) fields.push({ name: snake(f.name), type: protoType(f), id: fieldNumber(f.name), optional: true, property: f.name });
    for (const r of refs(e)) fields.push(r.side === 'many-to-many-owner'
      ? { name: snake(r.name), type: 'Reference', id: fieldNumber(r.name), repeated: true, property: r.name }
      : { name: snake(r.name), type: 'Reference', id: fieldNumber(r.name), optional: true, property: r.name });
    add(e, fields, false);
  }
  for (const d of grpcDocuments(m)) {
    const fields: ProtoField[] = [{ name: 'id', type: 'string', id: 1 }];
    for (const f of grpcDocumentFields(d)) fields.push({ name: snake(f.name), type: docProtoType(f), id: fieldNumber(f.name), optional: true, property: f.name });
    for (const [name, type] of documentExtras(d)) fields.push({ name: snake(name), type, id: fieldNumber(name), optional: true, property: name });
    add(d, fields, true);
  }
  return { messages, methods, errors };
}

/** packages/contracts/proto/<project>.proto — the published contract (the server loads the same definition). */
export function grpcProto(m: ProjectModel): string {
  const c = grpcContract(m);
  return file(lines(
    '// Generated by StackFoundry. Do not edit: this file is rewritten on every generation.',
    '// Read-only gRPC API (ADR 0037). Field numbers are derived from field names: they never change when fields are',
    '// added or reordered. Send `authorization: Bearer <token>` metadata on every call.',
    'syntax = "proto3";',
    '',
    `package ${grpcPackage(m)};`,
    '',
    `service ${grpcService(m)} {`,
    ...c.methods.map(x => `  rpc ${x.name}(${x.request}) returns (${x.response});`),
    '}',
    ...c.messages.flatMap(msg => [
      '',
      `message ${msg.name} {`,
      ...msg.fields.map(f => `  ${f.repeated ? 'repeated ' : f.optional ? 'optional ' : ''}${f.type} ${f.name} = ${f.id};`),
      '}',
    ]),
  ));
}

/** protobuf's names of the types in a .proto file. */
const TYPES: Readonly<Record<string, string>> = { string: 'TYPE_STRING', int32: 'TYPE_INT32', int64: 'TYPE_INT64', double: 'TYPE_DOUBLE', bool: 'TYPE_BOOL' };

/**
 * The contract as a FileDescriptorProto in JSON, which protobuf libraries of every language load without a compiler. The JSON
 * name of a field is its name in the REST API.
 */
export function grpcFileDescriptor(m: ProjectModel): unknown {
  const { messages, methods } = grpcContract(m);
  const named = (message: string) => `.${grpcPackage(m)}.${message}`;
  return {
    name: 'api.generated.proto', package: grpcPackage(m), syntax: 'proto3',
    messageType: messages.map(({ name, fields }) => {
      // An optional field of proto3 is one that has a group (oneof) to itself.
      const optional = fields.filter(f => f.optional);
      return {
        name,
        field: fields.map(f => ({
          name: f.name, number: f.id, label: f.repeated ? 'LABEL_REPEATED' : 'LABEL_OPTIONAL',
          ...(TYPES[f.type] ? { type: TYPES[f.type] } : { type: 'TYPE_MESSAGE', typeName: named(f.type) }),
          jsonName: f.property ?? f.name,
          ...(f.optional ? { proto3Optional: true, oneofIndex: optional.indexOf(f) } : {}),
        })),
        ...(optional.length ? { oneofDecl: optional.map(f => ({ name: `_${f.name}` })) } : {}),
      };
    }),
    service: [{ name: grpcService(m), method: methods.map(x => ({ name: x.name, inputType: named(x.request), outputType: named(x.response) })) }],
  };
}

/** The protobufjs JSON descriptor (what @grpc/proto-loader's fromJSON takes). */
function descriptor(m: ProjectModel): unknown {
  const c = grpcContract(m);
  const nested: Record<string, unknown> = {};
  for (const msg of c.messages) {
    nested[msg.name] = { fields: Object.fromEntries(msg.fields.map(f => [f.name, { type: f.type, id: f.id, ...(f.repeated ? { rule: 'repeated' } : {}) }])) };
  }
  nested[grpcService(m)] = { methods: Object.fromEntries(c.methods.map(x => [x.name, { requestType: x.request, responseType: x.response }])) };
  let root: Record<string, unknown> = nested;
  for (const part of grpcPackage(m).split('.').reverse()) root = { [part]: { nested: root } };
  return { nested: root };
}

const HEALTH_DESCRIPTOR = {
  nested: { grpc: { nested: { health: { nested: { v1: { nested: {
    HealthCheckRequest: { fields: { service: { type: 'string', id: 1 } } },
    HealthCheckResponse: {
      fields: { status: { type: 'ServingStatus', id: 1 } },
      nested: { ServingStatus: { values: { UNKNOWN: 0, SERVING: 1, NOT_SERVING: 2, SERVICE_UNKNOWN: 3 } } },
    },
    Health: { methods: { Check: { requestType: 'HealthCheckRequest', responseType: 'HealthCheckResponse' } } },
  } } } } } } },
};

/** apps/api/src/grpc/grpc.definition.generated.ts — the loaded package definition (server and tests). */
export function grpcDefinitionFile(m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    "import { fromJSON } from '@grpc/proto-loader';",
    "import { loadPackageDefinition, type ServiceClientConstructor } from '@grpc/grpc-js';",
    '',
    '/** Same contract as packages/contracts/proto, as a JSON descriptor (no file to ship next to the build). */',
    `const DESCRIPTOR = ${JSON.stringify(descriptor(m))};`,
    '',
    '// Plain values: int64 totals as numbers, enums as strings, unset fields left out.',
    'export const definition = fromJSON(DESCRIPTOR as Parameters<typeof fromJSON>[0], { keepCase: true, longs: Number, enums: String, defaults: false, oneofs: false });',
    '',
    `export const SERVICE_NAME = ${q(`${grpcPackage(m)}.${grpcService(m)}`)};`,
    '',
    '/** The client constructor for tests and tools. */',
    'export function serviceClient(): ServiceClientConstructor {',
    '  return clientOf(definition, SERVICE_NAME);',
    '}',
    '',
    '// Standard gRPC health checking (grpc.health.v1, ADR 0046): Check only; Watch answers UNIMPLEMENTED.',
    `const HEALTH_DESCRIPTOR = ${JSON.stringify(HEALTH_DESCRIPTOR)};`,
    'export const healthDefinition = fromJSON(HEALTH_DESCRIPTOR as Parameters<typeof fromJSON>[0], { keepCase: true, longs: Number, enums: String, defaults: true, oneofs: false });',
    "export const HEALTH_SERVICE = 'grpc.health.v1.Health';",
    '',
    '/** The health client constructor, for probes, other services and tests. */',
    'export function healthClient(): ServiceClientConstructor {',
    '  return clientOf(healthDefinition, HEALTH_SERVICE);',
    '}',
    '',
    'function clientOf(pkg: Parameters<typeof loadPackageDefinition>[0], name: string): ServiceClientConstructor {',
    '  let node: unknown = loadPackageDefinition(pkg);',
    "  for (const part of name.split('.')) node = (node as Record<string, unknown>)[part];",
    '  return node as ServiceClientConstructor;',
    '}',
  ));
}

/** apps/api/src/grpc/grpc.server.generated.ts */
export function grpcServerFile(m: ProjectModel): string {
  const c = grpcContract(m);
  const shared = m.tenancy.mode === 'shared';
  const header = m.tenancy.header.toLowerCase();
  const entities = grpcEntities(m);
  const documents = grpcDocuments(m);
  const hides = documents.some(d => d.fields.some(f => f.access));
  const SPEC = (e: Pick<EntityModel, 'name'>) => `${e.name.toUpperCase()}_LIST_SPEC`;
  // Documents (ADR 0044 part 13): responses come from the document service already redacted, with ISO dates.
  const docMapper = (d: DocumentEntityModel) => lines(
    `function to${d.name}Message(row: unknown): Msg {`,
    '  const r = row as Msg;',
    "  const out: Msg = { id: String(r['id']) };",
    ...[...grpcDocumentFields(d).map(f => [f.name, docProtoType(f)] as [string, string]), ...documentExtras(d)].map(([name, type]) => {
      const v = `r[${q(name)}]`;
      const conv = type === 'string' ? `(${v} instanceof Date ? ${v}.toISOString() : String(${v}))` : v;
      return `  if (${v} !== undefined && ${v} !== null) out[${q(snake(name))}] = ${conv};`;
    }),
    '  return out;',
    '}',
    '',
  );
  const mapper = (e: EntityModel) => lines(
    `function to${e.name}Message(row: unknown): Msg {`,
    '  const r = row as Msg;',
    "  const out: Msg = { id: String(r['id']) };",
    ...grpcFields(e).map(f => {
      const v = `r[${q(f.name)}]`;
      const conv = protoType(f) === 'string' ? `String(${v})` : v;
      return `  if (${v} !== undefined && ${v} !== null) out[${q(snake(f.name))}] = ${conv};`;
    }),
    ...refs(e).map(r => r.side === 'many-to-many-owner'
      ? `  if (Array.isArray(r[${q(r.name)}])) out[${q(snake(r.name))}] = (r[${q(r.name)}] as unknown[]).map(x => ref(x, ${r.displayField ? q(r.displayField) : 'undefined'}));`
      : `  if (r[${q(r.name)}]) out[${q(snake(r.name))}] = ref(r[${q(r.name)}], ${r.displayField ? q(r.displayField) : 'undefined'});`),
    '  return out;',
    '}',
    '',
  );
  return file(lines(
    GENERATED_TS,
    '// Read-only gRPC listener (ADR 0037). Each call: rate limit per peer, bearer token from metadata (same verifier',
    '// as REST), `<entity>:read`, then the entity service inside a request context, so every REST rule applies.',
    "import { readFileSync } from 'node:fs';",
    "import { Injectable, HttpException, Logger, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';",
    "import { HttpAdapterHost, ModuleRef } from '@nestjs/core';",
    "import type { FastifyInstance } from 'fastify';",
    shared ? "import { DataSource } from 'typeorm';" : undefined,
    "import { Metadata, Server, ServerCredentials, status, type MethodDefinition, type ServerUnaryCall, type sendUnaryData, type UntypedServiceImplementation } from '@grpc/grpc-js';",
    "import { loadConfig } from '../config/configuration.generated.js';",
    "import { currentContext, requestIdFrom, runWithContext } from '../common/request-context/request-context.generated.js';",
    "import { parseListQuery } from '../common/query/list-query.generated.js';",
    `import { currentRoles, ${hides ? 'hiddenFields, ' : ''}isAllowed } from '../security/policies/policies.generated.js';`,
    documents.length ? "import type { ListSpec } from '../common/query/list-query.generated.js';" : undefined,
    "import { TokenVerifier } from '../security/auth/token-verifier.generated.js';",
    m.security.accessRules ? "import { AccessRulesService } from '../security/policies/access-rules.service.generated.js';" : undefined,
    "import { AuditService } from '../audit/audit.service.generated.js';",
    "import { HEALTH_SERVICE, SERVICE_NAME, definition, healthDefinition } from './grpc.definition.generated.js';",
    ...entities.map(e => `import { ${e.name}Service } from '../modules/${m.domain}/entities/${e.kebab}/services/${e.kebab}.service.js';\nimport { ${SPEC(e)} } from '../modules/${m.domain}/entities/${e.kebab}/constants/${e.kebab}.constants.generated.js';`),
    ...documents.map(d => `import { ${d.name}DocumentService } from '../modules/${m.domain}/documents/${d.kebab}/services/${d.kebab}.service.generated.js';\nimport { ${SPEC(d)} } from '../modules/${m.domain}/documents/${d.kebab}/dto/${d.kebab}.dto.generated.js';`),
    '',
    'type Msg = Record<string, unknown>;',
    'type Unary = (call: ServerUnaryCall<Msg, Msg>, callback: sendUnaryData<Msg>) => void;',
    `const PUBLIC_READS: ReadonlySet<string> = new Set([${[...entities, ...documents].filter(e => e.publicActions.includes('read')).map(e => q(`${e.kebab}:read`)).join(', ')}]);`,
    "const STATUS: Record<number, status> = { 400: status.INVALID_ARGUMENT, 401: status.UNAUTHENTICATED, 403: status.PERMISSION_DENIED, 404: status.NOT_FOUND, 409: status.ALREADY_EXISTS, 429: status.RESOURCE_EXHAUSTED, 503: status.UNAVAILABLE };",
    '',
    '// gRPC-Web (ADR 0051): binary or base64 text framing, protobuf messages only.',
    "const GRPC_WEB_TYPE = /^application\\/grpc-web(-text)?(\\+proto)?$/;",
    `const GRPC_WEB_METADATA = [${['authorization', 'x-request-id', ...(shared ? [header] : [])].map(q).join(', ')}] as const;`,
    'const frame = (flag: number, payload: Buffer): Buffer => {',
    '  const head = Buffer.alloc(5);',
    '  head[0] = flag;',
    '  head.writeUInt32BE(payload.length, 1);',
    '  return Buffer.concat([head, payload]);',
    '};',
    '',
    'class GrpcError extends Error {',
    '  constructor(readonly code: status, message: string) { super(message); }',
    '}',
    '',
    ...(entities.some(e => refs(e).length) ? [
      'const ref = (value: unknown, display: string | undefined): Msg | null => {',
      "  if (!value || typeof value !== 'object') return null;",
      '  const v = value as Msg;',
      "  return { id: String(v['id']), ...(display !== undefined && v[display] !== undefined && v[display] !== null ? { label: String(v[display]) } : {}) };",
      '};',
      '',
    ] : []),
    ...entities.map(mapper),
    ...documents.map(docMapper),
    "const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;",
    'const uuid = (value: unknown): string => {',
    "  if (typeof value !== 'string' || !UUID.test(value)) throw new GrpcError(status.INVALID_ARGUMENT, 'id must be a UUID.');",
    '  return value;',
    '};',
    '',
    'const listArgs = (req: Msg): Record<string, unknown> => {',
    '  const raw: Record<string, unknown> = {};',
    "  if (typeof req['page'] === 'number') raw['page'] = String(req['page']);",
    "  if (typeof req['size'] === 'number' && req['size'] !== 0) raw['size'] = String(req['size']);",
    "  if (typeof req['sort'] === 'string' && req['sort']) raw['sort'] = req['sort'];",
    '  return raw;',
    '};',
    '',
    '@Injectable()',
    'export class GrpcServer implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {',
    '  private readonly logger = new Logger(GrpcServer.name);',
    '  private readonly config = loadConfig();',
    '  private server: Server | undefined;',
    '  /** Health (grpc.health.v1): SERVING from bootstrap until shutdown starts. */',
    '  private serving = false;',
    '  private readonly windows = new Map<string, { start: number; count: number }>();',
    '  /** The bound port (GRPC_PORT=0 picks a free one), or undefined when the listener is off. */',
    '  port: number | undefined;',
    '',
    '  private implementation: UntypedServiceImplementation | undefined;',
    '',
    '  constructor(private readonly modules: ModuleRef, private readonly adapterHost: HttpAdapterHost) {}',
    '',
    '  onModuleInit(): void {',
    '    if (this.config.grpc.webEnabled) this.mountGrpcWeb();',
    '  }',
    '',
    '  async onApplicationBootstrap(): Promise<void> {',
    '    const grpc = this.config.grpc;',
    '    if (!grpc.enabled) return;',
    "    const server = new Server({ 'grpc.max_receive_message_length': 65536, 'grpc.max_concurrent_streams': 100 });",
    `    const service = definition[SERVICE_NAME] as Parameters<Server['addService']>[0];`,
    '    server.addService(service, this.handlers());',
    `    server.addService(healthDefinition[HEALTH_SERVICE] as Parameters<Server['addService']>[0], { Check: this.health() });`,
    '    const credentials = grpc.tlsCertFile && grpc.tlsKeyFile',
    '      ? ServerCredentials.createSsl(null, [{ cert_chain: readFileSync(grpc.tlsCertFile), private_key: readFileSync(grpc.tlsKeyFile) }], false)',
    '      : ServerCredentials.createInsecure();',
    '    this.port = await new Promise<number>((resolve, reject) => server.bindAsync(`${grpc.host}:${grpc.port}`, credentials, (error, port) => (error ? reject(error) : resolve(port))));',
    '    this.server = server;',
    '    this.serving = true;',
    "    this.logger.log(`gRPC listening on ${grpc.host}:${this.port}${grpc.tlsCertFile ? ' (TLS)' : ''}`);",
    '  }',
    '',
    '  async onApplicationShutdown(): Promise<void> {',
    '    const server = this.server;',
    '    if (!server) return;',
    '    this.serving = false;',
    '    this.server = undefined;',
    '    await new Promise<void>(resolve => server.tryShutdown(() => resolve()));',
    '  }',
    '',
    '  /**',
    '   * gRPC-Web for browsers (ADR 0051): POST /api/grpc-web/<package.Service>/<Method> on the HTTP port, one unary',
    '   * message per call, answered with a message frame and a trailer frame. It runs the same handlers as the listener,',
    '   * so the token, tenant, permission, field-policy and rate-limit rules are the same.',
    '   */',
    '  private mountGrpcWeb(): void {',
    '    const routes = new Map<string, { method: MethodDefinition<Msg, Msg>; handler: () => Unary }>();',
    '    const service = definition[SERVICE_NAME] as unknown as Record<string, MethodDefinition<Msg, Msg>>;',
    '    for (const [name, method] of Object.entries(service)) routes.set(method.path, { method, handler: () => this.handlers()[name] as Unary });',
    '    const check = (healthDefinition[HEALTH_SERVICE] as unknown as Record<string, MethodDefinition<Msg, Msg>>)[\'Check\']!;',
    '    routes.set(check.path, { method: check, handler: () => this.health() });',
    '    const fastify = this.adapterHost.httpAdapter.getInstance<FastifyInstance>();',
    '    void fastify.register(async scope => {',
    "      scope.addContentTypeParser(GRPC_WEB_TYPE, { parseAs: 'buffer', bodyLimit: 65_536 }, (_request, body, done) => done(null, body));",
    "      scope.post('/api/grpc-web/:service/:method', async (request, reply) => {",
    "        const text = String(request.headers['content-type']).startsWith('application/grpc-web-text');",
    "        void reply.header('content-type', text ? 'application/grpc-web-text+proto' : 'application/grpc-web+proto');",
    '        const send = (code: status, details: string, message?: Buffer) => {',
    '          const trailer = Buffer.from(`grpc-status:${code}\\r\\ngrpc-message:${encodeURIComponent(details)}\\r\\n`);',
    '          const body = Buffer.concat([...(message ? [frame(0, message)] : []), frame(0x80, trailer)]);',
    "          return reply.code(200).send(text ? body.toString('base64') : body);",
    '        };',
    '        const { service: name, method } = request.params as { service: string; method: string };',
    '        const route = routes.get(`/${name}/${method}`);',
    "        if (!route) return send(status.UNIMPLEMENTED, 'Unknown method.');",
    '        let raw: unknown = request.body;',
    "        if (!Buffer.isBuffer(raw)) return send(status.INVALID_ARGUMENT, 'Send one gRPC-Web message frame.');",
    "        if (text) raw = Buffer.from((raw as Buffer).toString('ascii'), 'base64');",
    '        const bytes = raw as Buffer;',
    "        if (bytes.length < 5 || bytes[0] !== 0 || bytes.readUInt32BE(1) !== bytes.length - 5) return send(status.INVALID_ARGUMENT, 'Send one uncompressed gRPC-Web message frame.');",
    '        let message: Msg;',
    "        try { message = route.method.requestDeserialize(bytes.subarray(5)); } catch { return send(status.INVALID_ARGUMENT, 'The request message could not be decoded.'); }",
    '        const metadata = new Metadata();',
    '        for (const key of GRPC_WEB_METADATA) {',
    '          const value = request.headers[key];',
    "          if (typeof value === 'string') metadata.set(key, value);",
    '        }',
    "        const peer = request.ip.includes(':') ? `ipv6:[${request.ip}]:0` : `ipv4:${request.ip}:0`;",
    '        const call = { request: message, metadata, getPeer: () => peer } as unknown as ServerUnaryCall<Msg, Msg>;',
    '        const result = await new Promise<{ error: { code?: status; details?: string } | null; value: Msg | null | undefined }>(resolve =>',
    '          route.handler()(call, (error, value) => resolve({ error: error as { code?: status; details?: string } | null, value })));',
    "        if (result.error) return send(result.error.code ?? status.UNKNOWN, result.error.details ?? '');",
    "        return send(status.OK, '', route.method.responseSerialize(result.value ?? {}));",
    '      });',
    '    });',
    '  }',
    '',
    '  private handlers(): UntypedServiceImplementation {',
    '    return (this.implementation ??= this.createHandlers());',
    '  }',
    '',
    '  private createHandlers(): UntypedServiceImplementation {',
    ...entities.map(e => `    const ${e.camel} = this.modules.get(${e.name}Service, { strict: false });`),
    ...documents.map(d => `    const ${d.camel}Documents = this.modules.get(${d.name}DocumentService, { strict: false });`),
    '    return {',
    ...c.methods.filter(x => !x.document).map(x => x.kind === 'get'
      ? `      ${x.name}: this.unary(${q(`${x.entity.kebab}:read`)}, ${q(x.entity.scope)}, async req => to${x.entity.name}Message(await ${x.entity.camel}.findOne(uuid(req['id'])))),`
      : `      ${x.name}: this.unary(${q(`${x.entity.kebab}:read`)}, ${q(x.entity.scope)}, async req => { const p = await ${x.entity.camel}.findAll(parseListQuery(listArgs(req), ${SPEC(x.entity)})); return { items: p.items.map(to${x.entity.name}Message), page: p.page, size: p.size, total: p.total }; }),`),
    ...c.methods.filter(x => x.document).map(x => {
      const d = documents.find(y => y.name === x.entity.name)!;
      const svc = `${d.camel}Documents`;
      const hidden = d.fields.some(f => f.access) ? `, hiddenFields(${q(d.kebab)}, currentRoles(${q(`${d.kebab}:read`)}))` : '';
      return x.kind === 'get'
        ? `      ${x.name}: this.unary(${q(`${d.kebab}:read`)}, ${q(d.scope)}, async req => to${d.name}Message(await ${svc}.findOne(uuid(req['id'])))),`
        : `      ${x.name}: this.unary(${q(`${d.kebab}:read`)}, ${q(d.scope)}, async req => { const p = await ${svc}.findAll(parseListQuery(listArgs(req), ${SPEC(d)} as unknown as ListSpec${hidden})); return { items: p.items.map(to${d.name}Message), page: p.page, size: p.size, total: p.total }; }),`;
    }),
    '    };',
    '  }',
    '',
    '  /** grpc.health.v1 Check: no token (probes and load balancers), rate limited; "" or this service\'s name. */',
    '  private health() {',
    "    return (call: ServerUnaryCall<Msg, Msg>, callback: sendUnaryData<Msg>): void => {",
    "      const ip = call.getPeer().replace(/:\\d+$/, '').replace(/^ipv[46]:/, '').replace(/^\\[|\\]$/g, '');",
    "      if (!this.allow(ip)) return callback({ code: status.RESOURCE_EXHAUSTED, details: 'Too many requests.' });",
    "      const name = typeof call.request?.['service'] === 'string' ? call.request['service'] : '';",
    "      if (name !== '' && name !== SERVICE_NAME) return callback({ code: status.NOT_FOUND, details: 'Unknown service.' });",
    "      callback(null, { status: this.serving ? 'SERVING' : 'NOT_SERVING' });",
    '    };',
    '  }',
    '',
    '  /** Wraps a read: limit, authenticate, authorize, run in a request context, map errors to gRPC status codes. */',
    "  private unary(permission: string, scope: 'tenant' | 'global', handle: (req: Msg) => Promise<Msg>) {",
    '    return (call: ServerUnaryCall<Msg, Msg>, callback: sendUnaryData<Msg>): void => {',
    "      const ip = call.getPeer().replace(/:\\d+$/, '').replace(/^ipv[46]:/, '').replace(/^\\[|\\]$/g, '');",
    "      const requestId = requestIdFrom(call.metadata.get('x-request-id')[0]);",
    '      void runWithContext({ requestId, ip }, async () => {',
    '        try {',
    "          if (!this.allow(ip)) throw new GrpcError(status.RESOURCE_EXHAUSTED, 'Too many requests.');",
    '          currentContext()!.principal = await this.authenticate(call.metadata);',
    shared ? "          await this.selectTenant(call.metadata, scope, PUBLIC_READS.has(permission));" : "          void scope; // single tenancy: every entity is in the one database",
    m.security.accessRules ? '          await this.modules.get(AccessRulesService, { strict: false }).fresh();' : undefined,
    '          if (!PUBLIC_READS.has(permission) && !isAllowed(currentRoles(permission), permission)) {',
    "            await this.modules.get(AuditService, { strict: false }).security('authorization.denied', 'failure', { permission, transport: 'grpc' });",
    "            throw new GrpcError(status.PERMISSION_DENIED, 'You do not have permission to perform this action.');",
    '          }',
    '          callback(null, await handle(call.request ?? {}));',
    '        } catch (error) {',
    '          callback(this.toStatus(error, requestId));',
    '        }',
    '      });',
    '    };',
    '  }',
    '',
    shared ? lines(
      `  /** Shared tenancy: the ${m.tenancy.header} metadata selects the tenant, with the same membership check as the REST TenantGuard. */`,
      "  private async selectTenant(metadata: Metadata, scope: 'tenant' | 'global', isPublic: boolean): Promise<void> {",
      `    const raw = metadata.get(${q(header)})[0];`,
      "    if (raw === undefined && scope === 'global') return;",
      `    if (typeof raw !== 'string' || !UUID.test(raw)) throw new GrpcError(status.INVALID_ARGUMENT, ${q(`Send the ${header} metadata with the id of your tenant.`)});`,
      '    const tenantId = raw.toLowerCase();',
      '    const ctx = currentContext()!;',
      '    const subject = ctx.principal?.subject ?? null;',
      '    const rows: { status: string; quotas: Record<string, number>; roles: string[] | null }[] = await this.modules.get(DataSource, { strict: false }).query(',
      "      'SELECT t.status, t.quotas, m.roles FROM tenant t LEFT JOIN tenant_member m ON m.tenant_id = t.id AND m.subject = $2 WHERE t.id = $1',",
      '      [tenantId, subject],',
      '    );',
      '    const row = rows[0];',
      "    if (!row || row.status !== 'active' || (!isPublic && row.roles === null)) {",
      "      await this.modules.get(AuditService, { strict: false }).security('tenant.denied', 'failure', { tenant: tenantId, transport: 'grpc' });",
      "      throw new GrpcError(status.PERMISSION_DENIED, 'You are not a member of an active tenant with this id.');",
      '    }',
      '    ctx.tenant = { id: tenantId, roles: [...(row.roles ?? [])], quotas: { ...row.quotas } };',
      '  }',
      '',
    ) : undefined,
    '  private async authenticate(metadata: Metadata) {',
    "    const header = metadata.get('authorization')[0];",
    "    const match = typeof header === 'string' ? /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header) : null;",
    '    const audit = this.modules.get(AuditService, { strict: false });',
    '    if (!match) {',
    "      await audit.security('authentication.missing', 'failure', { transport: 'grpc' });",
    "      throw new GrpcError(status.UNAUTHENTICATED, 'Authentication required.');",
    '    }',
    '    try {',
    '      return await this.modules.get(TokenVerifier, { strict: false }).verify(match[1]!);',
    '    } catch {',
    "      await audit.security('authentication.invalid', 'failure', { transport: 'grpc' });",
    "      throw new GrpcError(status.UNAUTHENTICATED, 'Invalid or expired token.');",
    '    }',
    '  }',
    '',
    '  /** Fixed one-minute window per peer address, with the REST limit (RATE_LIMIT_PER_MINUTE). */',
    '  private allow(ip: string): boolean {',
    '    if (!this.config.rateLimit.enabled) return true;',
    '    const now = Date.now();',
    '    const w = this.windows.get(ip);',
    '    if (!w || now - w.start >= 60_000) {',
    '      if (this.windows.size > 10_000) this.windows.clear();',
    '      this.windows.set(ip, { start: now, count: 1 });',
    '      return true;',
    '    }',
    '    w.count++;',
    '    return w.count <= this.config.rateLimit.perMinute;',
    '  }',
    '',
    '  private toStatus(error: unknown, requestId: string): { code: status; details: string } {',
    '    if (error instanceof GrpcError) return { code: error.code, details: error.message };',
    '    if (error instanceof HttpException) {',
    '      const code = error.getStatus();',
    '      const body = error.getResponse() as { message?: unknown } | string;',
    "      const details = code >= 500 ? 'The service could not answer.' : typeof body === 'string' ? body : Array.isArray(body.message) ? body.message.join('; ') : String(body.message ?? error.message);",
    '      return { code: STATUS[code] ?? (code >= 500 ? status.INTERNAL : status.INVALID_ARGUMENT), details };',
    '    }',
    "    this.logger.error({ requestId, error: error instanceof Error ? error.name : 'unknown' });",
    "    return { code: status.INTERNAL, details: 'Internal error.' };",
    '  }',
    '}',
  ));
}

export function grpcModule(): string {
  return file(lines(
    GENERATED_TS,
    "import { Module } from '@nestjs/common';",
    "import { GrpcServer } from './grpc.server.generated.js';",
    '',
    '@Module({ providers: [GrpcServer], exports: [GrpcServer] })',
    'export class GrpcModule {}',
  ));
}

export function grpcConfigLoader(): string {
  return lines(
    "function loadGrpcConfig(env: NodeJS.ProcessEnv, production: boolean): AppConfig['grpc'] {",
    "  const tlsCertFile = env['GRPC_TLS_CERT_FILE'] || undefined;",
    "  const tlsKeyFile = env['GRPC_TLS_KEY_FILE'] || undefined;",
    "  if ((tlsCertFile === undefined) !== (tlsKeyFile === undefined)) throw new ConfigError('Set both GRPC_TLS_CERT_FILE and GRPC_TLS_KEY_FILE, or neither');",
    "  const enabled = bool(env, 'GRPC_ENABLED', false);",
    "  if (enabled && production && !tlsCertFile && !bool(env, 'GRPC_TLS_EXEMPT_PRIVATE_NETWORK', false)) throw new ConfigError('gRPC needs GRPC_TLS_CERT_FILE and GRPC_TLS_KEY_FILE in production (or GRPC_TLS_EXEMPT_PRIVATE_NETWORK=true behind a TLS-terminating proxy on a private network)');",
    "  return { enabled, webEnabled: bool(env, 'GRPC_WEB_ENABLED', false), host: read(env, 'GRPC_HOST', production ? '0.0.0.0' : '127.0.0.1'), port: int(env, 'GRPC_PORT', 50051, 0, 65535), tlsCertFile, tlsKeyFile };",
    '}',
    '',
  );
}

/** tests/generated/grpc/grpc.test.ts */
export function grpcTest(m: ProjectModel): string {
  const c = grpcContract(m);
  const e = grpcEntities(m).find(x => x.exampleBlocker === undefined);
  if (!e) return file(lines(GENERATED_TS, "import { describe, it } from 'node:test';", '', "describe('grpc', () => {", "  it.skip('needs a readable entity with fixtures', () => {});", '});'));
  const get = c.methods.find(x => x.entity === e && x.kind === 'get')!.name;
  const list = c.methods.find(x => x.entity === e && x.kind === 'list')!.name;
  const field = grpcFields(e).find(f => !f.access?.read && f.kind !== 'boolean');
  // A list whose read permission is not public, for the PERMISSION_DENIED check.
  const guarded = c.methods.find(x => x.kind === 'list' && !x.entity.publicActions.includes('read'))?.name;
  const hidden = grpcEntities(m).flatMap(x => x.exampleBlocker === undefined ? grpcFields(x).filter(f => f.access?.read).map(f => {
    const role = (x.policy.roles['read'] ?? []).find(r => !f.access!.read!.includes(r) && r !== 'ROLE_ADMIN');
    return role ? { e: x, f, role, get: c.methods.find(y => y.entity === x && y.kind === 'get')!.name } : undefined;
  }) : []).find(x => x !== undefined);
  return file(lines(
    GENERATED_TS,
    `// Read-only gRPC API (ADR 0037) on ${e.name}: same records and rules as GET /api/${e.resource}.`,
    "import assert from 'node:assert/strict';",
    "import { after, before, describe, it } from 'node:test';",
    "import { Metadata, credentials, status, type Client, type MethodDefinition, type ServiceError } from '@grpc/grpc-js';",
    "import { startTestApp, type TestApp } from '../support/test-app.js';",
    `import { ${[...new Set([e.name, ...(hidden ? [hidden.e.name] : [])])].map(n => `insert${n}`).join(', ')} } from '../support/fixtures.generated.js';`,
    "import { SERVICE_NAME, definition, healthClient, serviceClient } from '../../../apps/api/src/grpc/grpc.definition.generated.js';",
    "import { GrpcServer } from '../../../apps/api/src/grpc/grpc.server.generated.js';",
    '',
    'type Msg = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any',
    '',
    "describe('grpc', () => {",
    '  let t: TestApp;',
    '  let client: Client;',
    '  let admin: string;',
    `  const call = (method: string, req: Msg, token?: string${m.tenancy.mode === 'shared' ? ', tenant: string | null = t.tenantId' : ''}): Promise<Msg> => new Promise((resolve, reject) => {`,
    '    const md = new Metadata();',
    "    if (token) md.set('authorization', `Bearer ${token}`);",
    m.tenancy.mode === 'shared' ? `    if (tenant) md.set(${q(m.tenancy.header.toLowerCase())}, tenant);` : undefined,
    '    (client as unknown as Record<string, (r: Msg, m: Metadata, cb: (e: ServiceError | null, v: Msg) => void) => void>)[method]!(req, md, (err, value) => (err ? reject(err) : resolve(value)));',
    '  });',
    '  const code = async (p: Promise<unknown>): Promise<number> => { try { await p; return status.OK; } catch (e) { return (e as ServiceError).code; } };',
    '',
    '  before(async () => {',
    "    t = await startTestApp({ GRPC_ENABLED: 'true', GRPC_PORT: '0', GRPC_WEB_ENABLED: 'true'" + (m.security.accessRules ? ", ACCESS_RULES_REFRESH_MS: '100'" : '') + ' });',
    '    await t.reset();',
    '    admin = await t.admin();',
    '    const port = t.app.get(GrpcServer).port;',
    '    const Ctor = serviceClient();',
    '    client = new Ctor(`127.0.0.1:${port}`, credentials.createInsecure());',
    '  });',
    '  after(async () => { client?.close(); await t?.close(); });',
    '',
    `  it('returns the same ${e.name} as the REST API', async () => {`,
    `    const row = await insert${e.name}(t.dataSource);`,
    `    const rest = await t.request('GET', \`/api/${e.resource}/\${row.id}\`, { token: admin });`,
    `    const got = await call(${q(get)}, { id: row.id }, admin);`,
    '    assert.equal(got.id, row.id);',
    field ? `    assert.equal(String(got[${q(snake(field.name))}]), String(rest.body.${field.name}));` : undefined,
    `    const page = await call(${q(list)}, { size: 5 }, admin);`,
    '    assert.equal(page.size, 5);',
    '    assert.ok(page.items.some((x: Msg) => x.id === row.id));',
    '  });',
    '',
    "  it('needs a token and a role that may read', async () => {",
    `    assert.equal(await code(call(${q(list)}, {})), status.UNAUTHENTICATED);`,
    `    assert.equal(await code(call(${q(list)}, {}, await t.foreignToken())), status.UNAUTHENTICATED);`,
    guarded ? `    assert.equal(await code(call(${q(guarded)}, {}, await t.token(['ROLE_NOBODY']))), status.PERMISSION_DENIED);` : undefined,
    '  });',
    '',
    m.security.accessRules && guarded ? lines(
      "  it('follows access rules made at runtime (ADR 0072)', async () => {",
      `    assert.equal(await code(call(${q(guarded)}, {}, admin)), status.OK);`,
      "    await t.dataSource.query(\"INSERT INTO access_rule (permission, effect, role, reason) VALUES ('*', 'deny', '*', 'test')\");",
      '    try {',
      '      await new Promise(resolve => setTimeout(resolve, 150));',
      `      assert.equal(await code(call(${q(guarded)}, {}, admin)), status.PERMISSION_DENIED);`,
      "    } finally { await t.dataSource.query('DELETE FROM access_rule'); }",
      '    await new Promise(resolve => setTimeout(resolve, 150));',
      `    assert.equal(await code(call(${q(guarded)}, {}, admin)), status.OK);`,
      '  });',
      '',
    ) : undefined,
    "  it('answers the standard health check (grpc.health.v1) without a token', async () => {",
    '    const Health = healthClient();',
    '    const health = new Health(`127.0.0.1:${t.app.get(GrpcServer).port}`, credentials.createInsecure());',
    '    const check = (service: string): Promise<Msg> => new Promise((resolve, reject) => (health as unknown as Record<string, (r: Msg, cb: (e: ServiceError | null, v: Msg) => void) => void>)[\'Check\']!({ service }, (err, value) => (err ? reject(err) : resolve(value))));',
    '    try {',
    "      assert.equal((await check('')).status, 'SERVING');",
    "      assert.equal(await code(check('no.such.Service')), status.NOT_FOUND);",
    '    } finally { health.close(); }',
    '  });',
    '',
    `  it('answers the same calls over gRPC-Web on the HTTP port (ADR 0051)', async () => {`,
    `    const row = await insert${e.name}(t.dataSource);`,
    `    const method = (definition[SERVICE_NAME] as unknown as Record<string, MethodDefinition<Msg, Msg>>)[${q(get)}]!;`,
    '    const framed = (b: Buffer): Buffer => { const h = Buffer.alloc(5); h.writeUInt32BE(b.length, 1); return Buffer.concat([h, b]); };',
    '    const web = async (path: string, payload: Buffer | string, headers: Record<string, string>) => {',
    "      const res = await t.app.getHttpAdapter().getInstance().inject({ method: 'POST', url: `/api/grpc-web${path}`, headers, payload });",
    "      const text = String(res.headers['content-type']).startsWith('application/grpc-web-text');",
    "      const raw = text ? Buffer.from(res.body, 'base64') : res.rawPayload;",
    '      const out: { status: number; message?: Msg; trailers: Record<string, string> } = { status: res.statusCode, trailers: {} };',
    '      for (let at = 0; at + 5 <= raw.length;) {',
    '        const flag = raw[at]!;',
    '        const body = raw.subarray(at + 5, at + 5 + raw.readUInt32BE(at + 1));',
    '        at += 5 + body.length;',
    '        if (flag === 0) out.message = path === method.path ? method.responseDeserialize(body) : {};',
    "        else for (const line of body.toString().split('\\r\\n')) if (line) out.trailers[line.slice(0, line.indexOf(':'))] = decodeURIComponent(line.slice(line.indexOf(':') + 1));",
    '      }',
    '      return out;',
    '    };',
    `    const auth = { authorization: \`Bearer \${admin}\`${m.tenancy.mode === 'shared' ? `, ${q(m.tenancy.header.toLowerCase())}: t.tenantId` : ''} };`,
    '    const body = framed(method.requestSerialize({ id: row.id }));',
    `    const path = method.path;`,
    "    const binary = await web(path, body, { ...auth, 'content-type': 'application/grpc-web+proto' });",
    '    assert.equal(binary.status, 200);',
    "    assert.equal(binary.trailers['grpc-status'], '0');",
    '    assert.equal(binary.message?.id, row.id);',
    "    const text = await web(path, body.toString('base64'), { ...auth, 'content-type': 'application/grpc-web-text' });",
    '    assert.equal(text.message?.id, row.id);',
    "    const anonymous = await web(path, body, { 'content-type': 'application/grpc-web+proto' });",
    "    assert.equal(anonymous.trailers['grpc-status'], String(status.UNAUTHENTICATED));",
    '    assert.equal(anonymous.message, undefined);',
    "    assert.equal((await web('/no.such.Service/Get', body, { ...auth, 'content-type': 'application/grpc-web+proto' })).trailers['grpc-status'], String(status.UNIMPLEMENTED));",
    "    assert.equal((await web(path, Buffer.from([1, 0, 0, 0, 0]), { ...auth, 'content-type': 'application/grpc-web+proto' })).trailers['grpc-status'], String(status.INVALID_ARGUMENT), 'compressed frames are refused');",
    "    const health = await web('/grpc.health.v1.Health/Check', framed(Buffer.alloc(0)), { 'content-type': 'application/grpc-web+proto' });",
    "    assert.equal(health.trailers['grpc-status'], '0');",
    '  });',
    '',
    "  it('maps missing records and bad arguments to gRPC codes', async () => {",
    `    assert.equal(await code(call(${q(get)}, { id: '00000000-0000-4000-8000-000000000999' }, admin)), status.NOT_FOUND);`,
    `    assert.equal(await code(call(${q(get)}, { id: 'not-a-uuid' }, admin)), status.INVALID_ARGUMENT);`,
    `    assert.equal(await code(call(${q(list)}, { size: 100000 }, admin)), status.INVALID_ARGUMENT);`,
    '  });',
    m.tenancy.mode === 'shared' && e.scope === 'tenant' ? lines(
      '',
      "  it('selects the tenant from metadata, with the REST membership rules', async () => {",
      `    const row = await insert${e.name}(t.dataSource);`,
      `    assert.equal(await code(call(${q(list)}, {}, admin, null)), status.INVALID_ARGUMENT);`,
      '    const other = await t.createTenant();',
      guarded ? `    assert.equal(await code(call(${q(guarded)}, {}, admin, other)), status.PERMISSION_DENIED, 'not a member of the other tenant');` : undefined,
      '    const outsider = await t.admin({ member: other });',
      `    const page = await call(${q(list)}, { size: 50 }, outsider, other);`,
      '    assert.equal((page.items ?? []).some((x: Msg) => x.id === row.id), false);',
      `    assert.equal(await code(call(${q(get)}, { id: row.id }, outsider, other)), status.NOT_FOUND);`,
      '  });',
    ) : undefined,
    hidden ? lines(
      '',
      `  it('leaves out ${hidden.e.name}.${hidden.f.name}, which ${hidden.role} may not read', async () => {`,
      `    const row = await insert${hidden.e.name}(t.dataSource);`,
      `    const limited = await call(${q(hidden.get)}, { id: row.id }, await t.token([${q(hidden.role)}]));`,
      `    assert.equal(limited[${q(snake(hidden.f.name))}], undefined);`,
      `    const full = await call(${q(hidden.get)}, { id: row.id }, admin);`,
      `    assert.notEqual(full[${q(snake(hidden.f.name))}], undefined);`,
      '  });',
    ) : undefined,
    '});',
  ));
}
