/**
 * What the conformance suites (ADR 0063) know about a project: names, policies, features and valid values, but nothing of the
 * language that the service is written in. It is written to tests/conformance/model.generated.json.
 */
import { type DocumentEntityModel, type EntityModel, type ProjectModel, multiTenant } from '../nest/model.js';
import { includableRelations } from '../nest/entity/includes.js';
import { type EntityOperation, crudOperations, entityOperations } from '../nest/entity/operations.js';
import { ownerMany, ownerSingle } from '../nest/entity/types.js';
import { graphqlDocumentFields, graphqlFields, rootFields } from '../nest/graphql/graphql.js';
import { grpcContract, grpcPackage, grpcService } from '../nest/grpc/grpc.js';
import { documentIncludes } from '../nest/documents/documents.js';
import { recordToolsOf } from '../nest/records/model.js';
import { documentSearchFields, searchFields } from '../nest/search/search.js';
import { exampleValue } from '../nest/shared/code.js';
import { grpcReferences, referenceGrpcVariable, referenceUrlVariable, referencedServices, remotePath } from '../nest/federation/references.js';
import { adminRoles } from '../nest/tests/support.js';

/** How the service of a backend language is started. Commands run in `directory`, relative to the project. */
export interface ServiceCommands {
  readonly directory: string;
  readonly start: readonly string[];
  /** Gives a new tenant, whose id is added, its own database, as the owner of the database. Only where the service may not. */
  readonly provision?: readonly string[] | undefined;
  /** Manages the users that the service keeps itself: `create <name> ROLE_A,ROLE_B`, `password`, `disable`, `enable`. */
  readonly users?: readonly string[] | undefined;
  /** Compares the files of the records with the bucket (ADR 0050); `--orphans` names the objects of no record, too. */
  readonly files?: readonly string[] | undefined;
}

interface Field {
  readonly name: string;
  readonly kind: string;
  readonly required: boolean;
  readonly unique: boolean;
  readonly version: boolean;
  readonly hasDefault: boolean;
  /** Any text up to maxLength fits, so a new unique value can be made up. */
  readonly free: boolean;
  readonly maxLength?: number | undefined;
  readonly filters: readonly string[];
  readonly examples: readonly unknown[];
  readonly read?: readonly string[] | undefined;
  readonly write?: readonly string[] | undefined;
}

interface Reference {
  readonly name: string;
  readonly property: string;
  /** Undefined: a record of another service. */
  readonly target?: string | undefined;
  /** That service, and where it is asked: a resource of its REST API or a method of its gRPC API. */
  readonly owner?: { readonly service: string; readonly path: string } | undefined;
  readonly required: boolean;
  readonly many: boolean;
  readonly single: boolean;
  readonly include: boolean;
}

const FREE_TEXT = ['string', 'text'];
const examplesOf = (...literals: readonly (string | undefined)[]): unknown[] => {
  const values = literals.map(exampleValue).filter(value => value !== undefined).map(value => JSON.stringify(value));
  return [...new Set(values)].map(value => JSON.parse(value) as unknown);
};

function recordEntity(e: EntityModel, m: ProjectModel) {
  const tools = recordToolsOf(e, m);
  const includes = includableRelations(e, m);
  const remote = (m.topology?.references ?? []).filter(r => r.entity === e.name);
  return {
    name: e.name, kebab: e.kebab, resource: e.resource, store: 'table',
    global: e.scope === 'global', actions: e.actions, version: e.versionField, blocker: e.exampleBlocker,
    roles: e.policy.roles,
    owner: e.policy.rows === 'owner' ? { bypass: e.policy.rowsBypass } : undefined,
    fields: e.fields.map((f): Field => ({
      name: f.name, kind: f.kind, required: f.required, unique: f.unique, version: f.version, hasDefault: f.tsDefault !== undefined,
      free: FREE_TEXT.includes(f.kind) && f.pattern === undefined, maxLength: f.maxLength, filters: f.filters,
      examples: f.version ? [] : examplesOf(f.example, f.example2, ...(f.unique ? f.examples : [])), read: f.access?.read, write: f.access?.write,
    })),
    files: (e.files ?? []).map(f => ({ name: f.name, path: f.kebab, image: f.image, maxBytes: f.maxBytes, read: f.access?.read, write: f.access?.write, personal: f.personal !== undefined })),
    references: [
      ...e.relations.filter(r => ownerSingle(r) || ownerMany(r)).map((r): Reference => ({
        name: r.name, property: r.dtoProperty!, target: r.target, required: r.required, many: ownerMany(r), single: r.side === 'one-to-one-owner', include: includes.includes(r),
      })),
      ...remote.map((r): Reference => ({ name: r.property, property: r.property, owner: { service: r.service, path: remotePath(r) }, required: r.required, many: false, single: false, include: false })),
    ],
    features: { ...e.features, searchable: e.features.searchable && m.search !== undefined },
    search: m.search && e.features.searchable ? searchFields(e).map(f => f.name) : [],
    tools: {
      ...tools, columns: tools.columns.map(c => c.name), copied: tools.copied.map(([property]) => property),
      dependents: tools.dependents.map(({ resource, relation, effect }) => ({ resource, relation, effect })),
      personal: tools.personal.map(({ property, rule, suffix }) => ({ property, rule, suffix })),
      transitions: tools.transitions.map(({ field, values }) => ({ field, values })),
    },
    graphql: { ...rootFields(e), fields: graphqlFields(e).map(f => f.name) },
    operations: entityOperations(e, m),
  };
}

function documentEntity(d: DocumentEntityModel, m: ProjectModel) {
  const includes = documentIncludes(d, m).map(i => i.name);
  const nameOf = (property: string) => property.replace(/Id$/, '');
  return {
    name: d.name, kebab: d.kebab, resource: d.resource, store: 'document',
    global: d.scope === 'global', actions: d.actions, version: d.versionField, blocker: undefined,
    roles: d.policy.roles,
    owner: d.policy.rows === 'owner' ? { bypass: d.policy.rowsBypass } : undefined,
    fields: d.fields.filter(f => !f.reference).map((f): Field => ({
      name: f.name, kind: f.kind, required: f.required, unique: f.unique, version: f.version === true, hasDefault: f.tsDefault !== undefined,
      free: FREE_TEXT.includes(f.kind) && f.pattern === undefined, maxLength: f.maxLength, filters: d.filters.find(x => x.name === f.name)?.ops ?? [],
      examples: f.version ? [] : examplesOf(f.example, f.example2), read: f.access?.read, write: f.access?.write,
    })),
    references: d.fields.filter(f => f.reference).map((f): Reference => ({
      name: nameOf(f.name), property: f.name, target: f.reference!.entity, required: f.required, many: false, single: false, include: includes.includes(nameOf(f.name)),
    })),
    features: { audited: d.audited, softDelete: d.softDelete === true, draftable: d.draftable === true, searchable: d.searchable === true && m.search !== undefined },
    search: m.search && d.searchable ? documentSearchFields(d).map(f => f.name) : [],
    graphql: { ...rootFields(d), fields: graphqlDocumentFields(d).filter(f => !f.reference).map(f => f.name) },
    operations: crudOperations(d) as readonly EntityOperation[],
  };
}

/** The messages and methods of the gRPC API (ADR 0037), so that a client needs no compiler for its .proto file. */
function grpcModel(m: ProjectModel) {
  const { messages, methods } = grpcContract(m);
  return {
    service: `${grpcPackage(m)}.${grpcService(m)}`,
    messages: Object.fromEntries(messages.map(({ name, fields }) => [name, fields.map(f => ({ name: f.name, property: f.property ?? f.name, type: f.type, id: f.id, repeated: f.repeated === true }))])),
    methods: methods.map(({ name, request, response, entity, kind }) => ({ name, request, response, entity: entity.name, kind })),
  };
}

export function conformanceModel(m: ProjectModel, service: ServiceCommands) {
  return {
    name: m.name,
    service,
    auth: m.auth.mode,
    tenancy: { mode: m.tenancy.mode, ...(multiTenant(m) ? { header: m.tenancy.header, platformRole: m.tenancy.platformRole } : {}) },
    roles: adminRoles(m),
    maxPageSize: m.security.maxPageSize,
    bodyLimitBytes: m.bodyLimitBytes,
    auditLog: m.security.auditLog,
    rateLimiting: m.security.rateLimiting,
    features: {
      accessRules: m.security.accessRules === true, graphql: m.graphql === true, messagePack: m.messagePack === true, jobs: m.jobs === true,
      offline: m.offline?.entities ?? [], metrics: m.observability.metrics, metering: m.observability.metering === true, tracing: m.observability.tracing,
      cache: m.cache !== undefined, storage: m.storage !== undefined, search: m.search !== undefined, account: m.frontend !== undefined, identity: m.identity,
    },
    ...(m.grpc ? { grpc: grpcModel(m) } : {}),
    ...(m.topology?.references?.length ? { remote: {
      grpc: grpcReferences(m),
      owners: referencedServices(m).map(s => ({ service: s, url: referenceUrlVariable(s), address: referenceGrpcVariable(s) })),
    } } : {}),
    ...(m.ask ? { ask: { provider: m.ask.provider } } : {}),
    entities: [...m.entities.map(e => recordEntity(e, m)), ...(m.documents?.entities ?? []).map(d => documentEntity(d, m))],
  };
}
