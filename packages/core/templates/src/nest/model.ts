/**
 * View model consumed by the NestJS templates. `@teamcodeme/stackfoundry-generator-nest` builds it from the IR and
 * the project config; templates only format it. Every name here is already normalised and safe to print into code.
 */

export type AuthMode = 'jwt' | 'keycloak' | 'oidc';
export type CrudAction = 'read' | 'create' | 'update' | 'delete';

export interface ProjectModel {
  readonly name: string;
  /** PascalCase project name, for titles and class prefixes. */
  readonly title: string;
  readonly description: string;
  readonly generator: { readonly name: string; readonly version: string; readonly layoutVersion: string; readonly entityLayoutVersion: string };
  readonly domain: string;
  /** The language of the API (ADR 0078). Undefined = nodejs. */
  readonly language?: 'nodejs' | 'golang' | 'java' | undefined;
  readonly auth: { readonly mode: AuthMode };
  readonly tenancy: TenancyModel;
  readonly security: SecurityModel;
  readonly dr: DisasterRecoveryModel;
  readonly enums: readonly EnumModel[];
  readonly entities: readonly EntityModel[];
  /** Fastify body limit in bytes: 1 MiB, raised to fit the largest declared blob (base64). */
  readonly bodyLimitBytes: number;
  readonly docker: boolean;
  /** deployment.kubernetes (or a JDL kubernetes deployment): Helm chart, kind setup and workflow (ADR 0029). */
  readonly kubernetes: boolean;
  /** deployment.serverless: AWS Lambda (ADR 0054: handler, SAM template, packaging) or Google Cloud Run (ADR 0067: the container image). */
  readonly serverless?: 'aws-lambda' | 'google-cloud-run' | undefined;
  /** mobile (ADR 0056): packages/sdk-angular for Ionic apps; the Capacitor origins are already in security.corsOrigins. */
  readonly mobile?: 'ionic' | undefined;
  /** integrations.apiManager (ADR 0057): infrastructure/wso2/ apictl project from the contract. */
  readonly apiManager?: 'wso2' | undefined;
  /** Full-stack mode (P4): the web frontend generated next to the API. Undefined in API-only mode. */
  readonly frontend?: FrontendModel | undefined;
  /**
   * Built-in identity (P4): auth.mode jwt in full-stack mode. The API stores users (scrypt password hashes), issues
   * short-lived access tokens and rotates refresh tokens held in an HttpOnly cookie. Other modes use the IdP's login.
   */
  readonly identity: boolean;
  /**
   * Response cache (P4, ADR 0026): `integrations.cache`. Reads are cached in Redis/Valkey under keys namespaced per
   * tenant and invalidated by per-resource version counters bumped after each write commits. Undefined = no cache.
   */
  readonly cache?: { readonly provider: 'redis' | 'valkey' } | undefined;
  /**
   * Object storage (P5, ADR 0050): `integrations.storage: s3`. Binary fields (Blob, ImageBlob, AnyBlob) move from
   * `fields` to `files`: the column keeps a reference, the bytes live in an S3-compatible bucket.
   */
  readonly storage?: { readonly provider: 's3' } | undefined;
  /** Full-text search (P5, ADR 0034) for @Searchable entities. */
  readonly search?: { readonly provider: 'elasticsearch' } | undefined;
  /** Read-only GraphQL API at POST /api/graphql (ADR 0036). */
  readonly graphql?: boolean | undefined;
  /** Entities that offline clients keep, with GET /api/sync and repeatable writes (ADR 0077). */
  readonly offline?: { readonly entities: readonly string[] } | undefined;
  /** Questions in plain language at POST /api/ask, answered through a model provider (ADR 0076). */
  readonly ask?: { readonly provider: 'anthropic' | 'openai-compatible' } | undefined;
  /** MessagePack next to JSON for request bodies and answers (ADR 0075). */
  readonly messagePack?: boolean | undefined;
  /** Read-only gRPC listener on GRPC_PORT (ADR 0037). */
  readonly grpc?: boolean | undefined;
  /**
   * Messaging (P5, ADR 0031): `integrations.messaging`. Every entity write adds a change event to `outbox_event` in the
   * same transaction (a trigger); the relay publishes it to NATS JetStream; `GET /api/events` streams it (SSE).
   */
  readonly messaging?: { readonly provider: 'nats' | 'mqtt' } | undefined;
  /** Observability (P5, ADR 0032): Prometheus metrics on METRICS_PORT (never the API port), alert rules. */
  /** metering (ADR 0055): request counts per hour, tenant, caller and route in usage_counter. */
  readonly observability: { readonly metrics: boolean; readonly tracing: boolean; readonly metering?: boolean | undefined };
  /** Scheduled jobs (P5, ADR 0071): `jobs: true`. The jobs are the project's own code; the runner is generated. */
  readonly jobs?: boolean | undefined;
  /**
   * Microservice mode (P5, ADR 0028): this project is one service of a gateway topology, generated into
   * `services/<service>/`. Its API joins the shared edge network as `<service>-api` and publishes no host port; the
   * database stays on the service's private network. Undefined = a standalone project.
   */
  readonly topology?: TopologyModel | undefined;
  /**
   * Document entities (P5, ADR 0044): `@Document` entities stored in MongoDB next to the relational ones. PostgreSQL
   * keeps everything else (identity, tenants, audit log). Undefined = no document entities.
   */
  readonly documents?: DocumentsModel | undefined;
}

export interface DocumentsModel {
  readonly provider: 'mongodb';
  readonly entities: readonly DocumentEntityModel[];
}

export type DocumentFieldKind =
  | 'string' | 'text' | 'integer' | 'long' | 'float' | 'double' | 'boolean' | 'date' | 'instant' | 'uuid' | 'enum' | 'list' | 'object';

/** A field of a document: a scalar, an enum, a list of scalars or enums, or a nested object of further fields. */
export interface DocumentFieldModel {
  readonly name: string;
  readonly kind: DocumentFieldKind;
  readonly required: boolean;
  readonly unique: boolean;
  /** @Version: optimistic lock, set by the service (1 on create, +1 on each change), required by PATCH. */
  readonly version?: boolean | undefined;
  /** Field policy (top-level fields): roles that may read / write it; others never see it, and their values are ignored. */
  readonly access?: { readonly read?: readonly string[] | undefined; readonly write?: readonly string[] | undefined } | undefined;
  /** Schema default (a TypeScript literal), top-level scalars and enums only: applied when create or PUT omits the field. */
  readonly tsDefault?: string | undefined;
  /** A ManyToOne reference (`<field>Id`): the service checks the caller can read the record before every write. */
  readonly reference?: DocumentReferenceModel | undefined;
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly pattern?: string | undefined;
  readonly enumName?: string | undefined;
  readonly enumValues?: readonly string[] | undefined;
  /** List element: scalar, enum, or a nested object (an @Embed entity, ADR 0052). */
  readonly element?: DocumentFieldModel | undefined;
  /** Nested object: its fields and the DTO class generated for it. */
  readonly fields?: readonly DocumentFieldModel[] | undefined;
  readonly className?: string | undefined;
  /** A valid example as a TypeScript/JSON literal, and a second different one. */
  readonly example: string;
  readonly example2: string;
  readonly doc?: string | undefined;
}

export interface DocumentReferenceModel {
  readonly entity: string;
  readonly kebab: string;
  /** true: another document entity (same module); false: a relational entity (its module is imported). */
  readonly document: boolean;
}

export interface DocumentEntityModel {
  readonly name: string;
  readonly kebab: string;
  readonly camel: string;
  readonly scope: 'tenant' | 'global';
  readonly resource: string;
  readonly collection: string;
  readonly doc?: string | undefined;
  readonly actions: readonly CrudAction[];
  readonly publicActions: readonly CrudAction[];
  readonly policy: EntityPolicyModel;
  /** @Audited: createdBy/createdDate/lastModifiedBy/lastModifiedDate stamped by the service. */
  readonly audited: boolean;
  /** @SoftDelete: DELETE stamps deletedAt, reads leave such documents out, POST /{id}/restore brings one back. */
  readonly softDelete?: boolean | undefined;
  /** @Draftable: POST /{id}/draft copies a document into a draft (isDraft, draftOfId); POST /{id}/publish writes it back. */
  readonly draftable?: boolean | undefined;
  /** @Searchable with integrations.search: top-level text fields every reader may see are indexed (ADR 0044 part 11). */
  readonly searchable?: boolean | undefined;
  /** The @Version field, if any (top level). */
  readonly versionField?: string | undefined;
  readonly fields: readonly DocumentFieldModel[];
  /** Top-level fields usable as list filters (`field.op=value`) and their operators. */
  readonly filters: readonly { readonly name: string; readonly kind: string; readonly ops: readonly FilterOp[]; readonly enumValues?: readonly string[] | undefined }[];
  readonly sortable: readonly string[];
  readonly dir: string;
}

export interface TopologyModel {
  /** This service's name (JDL baseName). */
  readonly service: string;
  /** The gateway's name. */
  readonly gateway: string;
  /** The topology's project name (also the shared Keycloak realm). */
  readonly project: string;
  /** Docker network shared by the gateway and every service API (created by the root compose file). */
  readonly edgeNetwork: string;
  /** Port the service would use outside containers (JDL serverPort), for local runs. */
  readonly port: number;
  /** References to records of other services (ADR 0035), checked through their APIs on every write. */
  readonly references?: readonly RemoteReferenceModel[] | undefined;
}

export interface RemoteReferenceModel {
  /** Entity of this service that stores the reference. */
  readonly entity: string;
  /** Its uuid field and request/response property, e.g. `productId`. */
  readonly property: string;
  /** Referenced entity and the service and resource path that own it. */
  readonly target: string;
  readonly service: string;
  readonly resource: string;
  readonly required: boolean;
  /** With api.grpc (ADR 0046): the check calls this read method of the other service's gRPC API instead of REST. */
  readonly rpc?: { readonly package: string; readonly service: string; readonly method: string } | undefined;
}

export interface FrontendModel {
  readonly framework: 'angular' | 'react' | 'nextjs';
  readonly provider: 'native';
  /** Origin path the web app is served from; the API stays under /api on the same origin. */
  readonly basePath: '/';
}

/**
 * `single`: one tenant, no tenant column. `shared`: one database, a `tenant_id` column on every tenant-owned table,
 * PostgreSQL row-level security keyed on the transaction setting `app.tenant_id` (fail closed when unset).
 * `schema` (ADR 0022): one PostgreSQL schema per tenant holding its tenant-owned tables; the unit of work points the
 * transaction's search_path at it (fail closed when unset: the tables do not exist in `public`).
 * `database` (ADR 0023): one PostgreSQL database per tenant; the control database keeps the registry, identity, audit
 * log and global entities, and the unit of work runs tenant work on the tenant's own connection pool.
 */
export interface TenancyModel {
  /** hybrid (ADR 0058): shared pool with RLS plus dedicated databases for chosen tenants (registry placement). */
  readonly mode: 'single' | 'shared' | 'schema' | 'database' | 'hybrid';
  /** Request header that selects the tenant (multi-tenant modes). */
  readonly header: string;
  /** Token role for the platform API (tenants, members) and for writing global entities. */
  readonly platformRole: string;
}

export interface SecurityModel {
  readonly level: 'high' | 'standard';
  readonly encryptionAtRest: boolean;
  readonly auditLog: boolean;
  readonly rateLimiting: boolean;
  /** Access rules made while the application runs (ADR 0072). */
  readonly accessRules?: boolean | undefined;
  readonly secretsProvider: string;
  readonly corsOrigins: readonly string[];
  /** Requests per minute per client before 429 (when rate limiting is on). */
  readonly rateLimitPerMinute: number;
  readonly maxPageSize: number;
}

export interface DisasterRecoveryModel {
  readonly tier: string;
  readonly rpo: string;
  readonly rto: string;
  readonly rpoMinutes: number;
  readonly rtoMinutes: number;
  readonly retentionDays: number;
  readonly pointInTimeRecovery: boolean;
  readonly offsite: boolean;
  readonly immutable: boolean;
  readonly restoreDrill: 'weekly' | 'monthly' | 'quarterly';
  readonly standby: string;
  /** Minutes between logical backups; with point-in-time recovery the archived WAL meets the RPO in between. */
  readonly backupIntervalMinutes: number;
  /** Cron expression for the scheduled backup (derived from the RPO). */
  readonly backupCron: string;
  /** Cron expression for the scheduled restore drill. */
  readonly drillCron: string;
}

export interface EnumModel {
  readonly name: string;
  readonly kebab: string;
  /** PostgreSQL type name. */
  readonly dbName: string;
  readonly values: readonly { readonly name: string; readonly value: string; readonly doc?: string | undefined }[];
  readonly doc?: string | undefined;
}

/** How a field is stored and validated. */
export type FieldKind =
  | 'string' | 'text' | 'integer' | 'long' | 'float' | 'double' | 'decimal' | 'boolean'
  | 'date' | 'time' | 'instant' | 'zonedDateTime' | 'duration' | 'uuid' | 'json' | 'blob' | 'imageBlob' | 'enum' | 'list';

export interface FieldModel {
  readonly name: string;
  /** snake_case column name. */
  readonly column: string;
  readonly kind: FieldKind;
  /** TypeScript type in entity and DTO classes. */
  readonly tsType: string;
  /** PostgreSQL column type for the migration. */
  readonly dbType: string;
  readonly enumName?: string | undefined;
  readonly required: boolean;
  readonly unique: boolean;
  readonly version: boolean;
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly min?: string | undefined;
  readonly max?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly minBytes?: number | undefined;
  readonly pattern?: string | undefined;
  /** SQL literal for the column default, or undefined. */
  readonly sqlDefault?: string | undefined;
  /** TypeScript literal for the DTO default, or undefined. */
  readonly tsDefault?: string | undefined;
  readonly doc?: string | undefined;
  /** Filter operators accepted on the list endpoint (`field.op=value`). Empty = not filterable. */
  readonly filters: readonly FilterOp[];
  readonly sortable: boolean;
  /** Example value as a TypeScript/JSON literal that satisfies every constraint, or undefined if none was found. */
  readonly example?: string | undefined;
  /** A second, different valid example (for updates and uniqueness), or undefined. */
  readonly example2?: string | undefined;
  /** Up to 50 distinct valid examples (TypeScript literals), used for unique fixtures. */
  readonly examples: readonly string[];
  /** OpenAPI schema (JSON-compatible). */
  readonly openapi: Readonly<Record<string, unknown>>;
  /**
   * Field policy (ADR 0021): roles that may see (`read`) and set (`write`) the field. Undefined = everyone who may
   * read or write the entity. Callers without a read role never receive the field and cannot filter or sort by it;
   * writes from callers without a write role are ignored (the stored value is kept) and audited.
   */
  readonly access?: { readonly read?: readonly string[] | undefined; readonly write?: readonly string[] | undefined } | undefined;
  /** Personal data (ADR 0069): anonymizing a record empties it, or replaces a required text by a random one ending in `suffix`. */
  readonly personal?: { readonly suffix?: string | undefined } | undefined;
}

/** A binary field whose bytes are in object storage (ADR 0050). The column holds `{ key, contentType, size, sha256 }`. */
export interface FileFieldModel {
  readonly name: string;
  readonly kebab: string;
  readonly column: string;
  /** imageBlob: only PNG, JPEG, GIF and WebP are accepted (checked by magic bytes). */
  readonly image: boolean;
  readonly maxBytes: number;
  readonly doc?: string | undefined;
  readonly access?: FieldModel['access'];
  readonly personal?: FieldModel['personal'];
}

export type FilterOp = 'equals' | 'notEquals' | 'in' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'specified';

export type RelationSide =
  | 'many-to-one' | 'one-to-many' | 'one-to-one-owner' | 'one-to-one-inverse' | 'many-to-many-owner' | 'many-to-many-inverse';

export interface RelationModel {
  /** Navigation property name on this entity. */
  readonly name: string;
  readonly side: RelationSide;
  readonly target: string;
  readonly targetKebab: string;
  /** Navigation property on the target, if the relationship is bidirectional (or synthesised for TypeORM). */
  readonly inverse?: string | undefined;
  readonly required: boolean;
  /** Field of the target shown in responses next to its id (JDL `(name)` display field). */
  readonly displayField?: string | undefined;
  /** FK column for owner sides (`blog_id`). */
  readonly joinColumn?: string | undefined;
  /** Join table for many-to-many owner sides. */
  readonly joinTable?: { readonly name: string; readonly ownerColumn: string; readonly targetColumn: string } | undefined;
  /** DTO property that carries the reference: `blogId` or `tagIds`. Undefined on inverse sides (not writable). */
  readonly dtoProperty?: string | undefined;
  /** true when the generated code exposes this relation (owner sides). Inverse sides exist only for TypeORM. */
  readonly writable: boolean;
}

export interface EntityModel {
  readonly name: string;
  readonly kebab: string;
  readonly camel: string;
  /** `tenant`: rows belong to one tenant (RLS in shared mode). `global`: shared reference data, platform-managed. */
  readonly scope: 'tenant' | 'global';
  /** REST resource path segment (kebab plural). */
  readonly resource: string;
  readonly table: string;
  readonly doc?: string | undefined;
  readonly readOnly: boolean;
  readonly publicActions: readonly CrudAction[];
  /** Actions the API exposes (readOnly entities expose read only). */
  readonly actions: readonly CrudAction[];
  readonly fields: readonly FieldModel[];
  /** Binary fields kept in object storage (ADR 0050); empty without `integrations.storage`. */
  readonly files?: readonly FileFieldModel[] | undefined;
  readonly relations: readonly RelationModel[];
  readonly versionField?: string | undefined;
  readonly pagination: 'pagination' | 'infinite-scroll';
  /** Base path of the entity folder inside apps/api/src. */
  readonly dir: string;
  /** Contract tests are generated as skipped when no valid example could be derived; this says why. */
  readonly exampleBlocker?: string | undefined;
  /** Access policy (ADR 0021): RBAC roles per action and the ABAC row policy. */
  readonly policy: EntityPolicyModel;
  /** go-duck entity features (ADR 0025). `archiveStatus` and `activeStatus` also add the `archived` / `isActive` fields. */
  readonly features: EntityFeaturesModel;
  /** Read-receipt table (trackViews): one row per assigned receiver and record. */
  readonly receiptTable?: string | undefined;
}

/**
 * Entity lifecycle features (ADR 0025), from go-duck's annotations:
 * - `audited` (@Audited): createdBy/createdDate/lastModifiedBy/lastModifiedDate stamped by the service, and
 *   GET /:id/history from the audit log.
 * - `softDelete` (@SoftDelete): DELETE sets deleted_at; deleted rows are invisible to every query and reference
 *   check; POST /:id/restore brings one back. Unique values are unique among rows that are not deleted.
 * - `draftable` (@Draftable): POST /:id/draft copies a record into a draft (is_draft, draft_of_id), lists hide drafts
 *   unless filtered on isDraft, POST /:id/publish copies a draft onto its original and removes the draft.
 * - `trackViews` (@TrackViews): POST /:id/assign-receivers, GET /:id/view marks the record seen for the caller,
 *   GET /:id/receipts lists who has seen it.
 * - `archiveStatus` / `activeStatus` (@ArchiveStatus / @ActiveStatus): an `archived` (default false) or `isActive`
 *   (always true on create) boolean field, filterable like any other.
 */
export interface EntityFeaturesModel {
  readonly audited: boolean;
  readonly softDelete: boolean;
  readonly draftable: boolean;
  readonly trackViews: boolean;
  readonly archiveStatus: boolean;
  readonly activeStatus: boolean;
  /** @Searchable: indexed in the search engine, GET /search (ADR 0034). */
  readonly searchable: boolean;
  /** @Federated (tenancy.federation), for the platform role: GET /federated in shared tenancy (ADR 0053), POST /broadcast (ADR 0073). */
  readonly federated: boolean;
}

/** Properties and columns the features add (not request fields; the service sets them). */
export const AUDIT_COLUMNS = [
  { property: 'createdBy', column: 'created_by' },
  { property: 'createdDate', column: 'created_date' },
  { property: 'lastModifiedBy', column: 'last_modified_by' },
  { property: 'lastModifiedDate', column: 'last_modified_date' },
] as const;
export const DELETED_COLUMN = 'deleted_at';
export const DRAFT_COLUMNS = { isDraft: 'is_draft', draftOfId: 'draft_of_id' } as const;
export const ARCHIVED_FIELD = 'archived';
export const ACTIVE_FIELD = 'isActive';

/** TypeORM entity classes of an entity: the entity and, with trackViews, its read receipts. */
export const entityClasses = (e: Pick<EntityModel, 'name' | 'features'>): string[] => [e.name, ...(e.features.trackViews ? [`${e.name}ReadReceipt`] : [])];

/** Tables that belong to an entity besides its own: many-to-many join tables and the read-receipt table. */
export const auxiliaryTables = (e: Pick<EntityModel, 'relations' | 'receiptTable'>): string[] =>
  [...e.relations.filter(r => r.joinTable).map(r => r.joinTable!.name), ...(e.receiptTable ? [e.receiptTable] : [])];

/**
 * Who may do what with an entity. `roles` holds the roles granted each exposed action (public actions need none).
 * `rows: owner` records the creator's subject in an `owner_subject` column and limits every query, load and
 * reference check to the caller's own rows, except for `rowsBypass` roles.
 */
export interface EntityPolicyModel {
  readonly roles: Readonly<Partial<Record<CrudAction, readonly string[]>>>;
  readonly rows: 'all' | 'owner';
  readonly rowsBypass: readonly string[];
}

/** Column and property that hold the creator's subject for `rows: owner`. */
export const OWNER_COLUMN = 'owner_subject';
export const OWNER_PROPERTY = 'ownerSubject';

/** A tenant registry, membership, the tenant guard and the platform API (every mode but `single`). */
export const multiTenant = (m: Pick<ProjectModel, 'tenancy'>): boolean => m.tenancy.mode !== 'single';
/** Tenant rows carry tenant_id behind RLS: shared, and hybrid in its pool and dedicated databases (ADR 0058). */
export const rowLevelTenancy = (m: Pick<ProjectModel, 'tenancy'>): boolean => m.tenancy.mode === 'shared' || m.tenancy.mode === 'hybrid';
/** Tenants (all, or the dedicated ones in hybrid) have their own database, migrator and provisioner (ADRs 0023, 0058). */
export const dedicatedDatabases = (m: Pick<ProjectModel, 'tenancy'>): boolean => m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid';
