import { planBackend } from '../selection/backend.js';
import { delegateFrontend, validateSelection } from '../selection/frontend.js';
import { javaRoot, type LayoutEntry, type Ownership } from './entity-layout.js';

/**
 * Project-level layout of a generated application (docs/architecture/generated-source-layout.md).
 * Pure path contract, like planEntityLayout: it never writes files. Entity paths come from planEntityLayout.
 *
 * Conventions (CRUDForge-style):
 * - Generated files carry `.generated` in their name or live in a generator-owned tree (`tests/generated/`).
 * - Custom files are scaffolded once and never overwritten.
 * - Shared files are generated with `stackfoundry-custom-start` / `-end` merge zones that regeneration keeps.
 * - A path ending in `/` stands for a whole tree with one owner.
 * - Security and disaster recovery artifacts are planned for every selection; they cannot be switched off.
 */
export const PROJECT_LAYOUT_VERSION = 'stackfoundry-project-v1' as const;

export const MERGE_ZONE_MARKERS = Object.freeze({
  custom: Object.freeze(['stackfoundry-custom-start', 'stackfoundry-custom-end'] as const),
  routes: Object.freeze(['stackfoundry-routes-start', 'stackfoundry-routes-end'] as const),
});

const entry = (ownership: Ownership) => (path: string): LayoutEntry => ({ path, ownership });
const g = entry('generated');
const c = entry('custom');
const s = entry('shared');
/** shared (row-level security) and schema (schema per tenant) both have a tenant registry, guard and platform API. */
const multiTenant = (t: string | undefined): boolean => t !== undefined && t !== 'single';
const st = entry('state');
const ext = entry('external-provider');

/** Root files every project gets, whatever the stack. */
const ROOT: readonly LayoutEntry[] = [
  c('config/stackfoundry.config.yaml'),
  s('README.md'),
  s('AGENTS.md'),
  s('.gitignore'),
  s('.env.example'),
  s('sonar-project.properties'),
  g('packages/contracts/openapi/openapi.generated.yaml'),
  g('packages/contracts/postman/collection.generated.json'),
  g('packages/contracts/postman/environment.generated.json'),
  g('packages/contracts/src/index.generated.ts'),
  g('packages/contracts/src/sdk/client.generated.ts'),
  g('packages/contracts/src/sdk/index.generated.ts'),
  g('infrastructure/docker/compose.generated.yaml'),
  c('infrastructure/docker/compose.override.yaml'),
  s('docs/README.md'),
  g('docs/architecture.generated.md'),
];

/** One black-box suite for a service in any language (ADR 0063). */
const CONFORMANCE: readonly LayoutEntry[] = [
  'run.generated.mjs', 'model.generated.json', 'contract.generated.json',
  ...['api', 'contract', 'grpc', 'messagepack', 'owner', 'provider', 'redis', 's3', 'search', 'service'].map(name => `lib/${name}.generated.mjs`),
  ...['access', 'account', 'ask', 'cache', 'documents', 'events', 'files', 'graphql', 'grpc', 'http', 'identity', 'lifecycle', 'limits', 'messagepack', 'offline', 'operations', 'records', 'references', 'reports', 'rules', 'search', 'tenancy', 'tools'].map(name => `suites/${name}.generated.test.mjs`),
].map(name => g(`tests/conformance/${name}`));

/** High security by default (ADR 0013): resolved baseline, IR policies, threat model and security runbooks. */
const SECURITY: readonly LayoutEntry[] = [
  s('security/SECURITY.md'),
  g('security/baseline.generated.yaml'),
  g('security/policies/access-policies.generated.yaml'),
  c('security/policies/custom/.gitkeep'),
  c('security/threat-model.md'),
  s('security/runbooks/key-rotation.md'),
  s('security/runbooks/incident-response.md'),
];

/** Disaster recovery plan, always (ADR 0013): targets, backup, restore, drills and runbooks. */
const DISASTER_RECOVERY: readonly LayoutEntry[] = [
  s('disaster-recovery/dr-plan.md'),
  g('disaster-recovery/backup/backup-policy.generated.yaml'),
  g('disaster-recovery/backup/backup.generated.sh'),
  g('disaster-recovery/restore/restore-full.generated.sh'),
  g('disaster-recovery/restore/restore-database.generated.sh'),
  g('disaster-recovery/drills/restore-drill.generated.sh'),
  g('disaster-recovery/migrations/safe-migrate.generated.sh'),
  g('disaster-recovery/migrations/rollback-migration.generated.sh'),
  g('disaster-recovery/standby/standby-status.generated.sh'),
  g('disaster-recovery/standby/promote-standby.generated.sh'),
  s('disaster-recovery/runbooks/failover.md'),
  s('disaster-recovery/runbooks/migration-rollback.md'),
  s('disaster-recovery/runbooks/backup-verification.md'),
  s('disaster-recovery/runbooks/full-restore.md'),
  s('disaster-recovery/runbooks/region-loss.md'),
  s('disaster-recovery/runbooks/ransomware-response.md'),
  s('disaster-recovery/runbooks/incident-communication.md'),
];

/** Generated tests are rewritten on every run; tests/custom is never touched (CRUDForge tests/generated vs tests/custom). */
const TESTS: readonly LayoutEntry[] = [
  g('tests/generated/contract/'),
  g('tests/generated/security/'),
  g('tests/generated/disaster-recovery/'),
  c('tests/custom/.gitkeep'),
];

/** Generator state (CRUDForge `.crudforge/` equivalent). logs/ is git-ignored. */
const STATE: readonly LayoutEntry[] = [
  st('.stackfoundry/manifest.json'),
  st('.stackfoundry/snapshots/'),
  st('.stackfoundry/baselines/'),
  st('.stackfoundry/changelog/'),
  st('.stackfoundry/backups/'),
  st('.stackfoundry/logs/'),
];

const CI: readonly LayoutEntry[] = [
  g('.github/workflows/ci.generated.yml'),
  g('.github/workflows/security.generated.yml'),
  g('.github/workflows/dr-drill.generated.yml'),
];

/** What every native backend shares: the workspace, the contracts package and the image of the API. */
const NATIVE_API: readonly LayoutEntry[] = [
  s('package.json'),
  g('apps/api/Dockerfile.generated'),
  g('apps/api/Dockerfile.generated.dockerignore'),
  s('packages/contracts/package.json'),
  g('packages/contracts/tsconfig.generated.json'),
  g('infrastructure/docker/postgres-init.generated.sh'),
  g('infrastructure/docker/postgres-standby-init.generated.sh'),
  g('docs/observability.generated.md'),
];

/** Alert rules for the metrics (ADR 0032). */
const ALERT_RULES: readonly LayoutEntry[] = [g('infrastructure/monitoring/alerts.generated.yaml')];

/** What tenants add in every language: tests that they stay apart, and the recovery and export of one of them. */
const TENANTS: readonly LayoutEntry[] = [
  g('tests/generated/tenancy/'),
  g('disaster-recovery/restore/restore-tenant.generated.sh'),
  s('disaster-recovery/runbooks/tenant-restore.md'),
  g('disaster-recovery/export/export-tenant.generated.sh'),
  s('disaster-recovery/runbooks/tenant-export.md'),
];

/** NestJS reference backend: project-level wiring around apps/api/src/modules (entity paths come from planEntityLayout).
 * `.generated` files are rewritten; `tsconfig.json`, `eslint.config.mjs`, `main.ts`, `app.module.ts` and
 * `policy-extensions.ts` are yours and extend or import their generated counterpart. */
/** Shared-database tenancy (row-level security): tenant registry, tenant guard, platform API and isolation tests. */
const NEST_SHARED_TENANCY: readonly LayoutEntry[] = [
  g('apps/api/src/tenancy/tenant.entity.generated.ts'),
  g('apps/api/src/tenancy/tenant.guard.generated.ts'),
  g('apps/api/src/tenancy/tenancy.module.generated.ts'),
  g('apps/api/src/tenancy/quotas.generated.ts'),
  g('apps/api/src/platform/platform.controller.generated.ts'),
  g('apps/api/src/platform/platform.service.generated.ts'),
  g('apps/api/src/platform/dto/platform.dto.generated.ts'),
];

/** Response cache (ADR 0026): Redis/Valkey client with per-tenant key namespaces. */
const NEST_CACHE: readonly LayoutEntry[] = [
  g('apps/api/src/cache/cache.service.generated.ts'),
  g('apps/api/src/cache/cache.module.generated.ts'),
];

/** Object storage (ADR 0050): S3 client, raw-body uploads, and the check that every file a row names is in the bucket. */
const NEST_STORAGE: readonly LayoutEntry[] = [
  g('apps/api/src/storage/object-storage.generated.ts'),
  g('apps/api/src/storage/storage.module.generated.ts'),
  g('disaster-recovery/storage/check-objects.generated.mjs'),
  s('disaster-recovery/runbooks/object-storage-recovery.md'),
  g('tests/generated/storage/'),
];

/** Angular SDK package for Ionic apps (ADR 0056): providers and Observable clients over the contracts SDK. */
const NEST_MOBILE: readonly LayoutEntry[] = [
  s('packages/sdk-angular/package.json'),
  g('packages/sdk-angular/tsconfig.generated.json'),
  g('packages/sdk-angular/src/index.generated.ts'),
  g('packages/sdk-angular/src/observe.generated.ts'),
  g('packages/sdk-angular/src/provider.generated.ts'),
];

/** WSO2 API Manager (ADR 0057): apictl project from the contract, import script and README. */
const NEST_WSO2: readonly LayoutEntry[] = [
  g('infrastructure/wso2/api.generated.yaml'),
  g('infrastructure/wso2/swagger.generated.yaml'),
  g('infrastructure/wso2/deployment-environments.generated.yaml'),
  g('infrastructure/wso2/import.generated.sh'),
  s('infrastructure/wso2/README.md'),
];

/** Rate limits counted once for all replicas (ADR 0065). */
const NEST_SHARED_RATE_LIMITS: readonly LayoutEntry[] = [
  g('apps/api/src/cache/shared-rate-limit.generated.ts'),
];

/** Live system status (ADR 0066), on every target where an instance keeps running. */
const NEST_SYSTEM_STATUS: readonly LayoutEntry[] = [
  g('apps/api/src/observability/system-status.generated.ts'),
  g('apps/api/src/observability/system-status.controller.generated.ts'),
  g('apps/api/src/observability/system-status.module.generated.ts'),
];

/** Usage metering (ADR 0055): batched request counters, admin and platform reports, and their test. */
const NEST_METERING: readonly LayoutEntry[] = [
  g('apps/api/src/observability/usage-meter.generated.ts'),
  g('apps/api/src/observability/usage.controller.generated.ts'),
  g('apps/api/src/observability/usage.module.generated.ts'),
  g('tests/generated/usage/'),
];

/** Scheduled jobs (ADR 0071): the runner, its API, your job definitions, the runbook and the tests. */
const NEST_JOBS: readonly LayoutEntry[] = [
  g('apps/api/src/jobs/job.types.generated.ts'),
  g('apps/api/src/jobs/schedule.generated.ts'),
  g('apps/api/src/jobs/schedule.generated.spec.ts'),
  g('apps/api/src/jobs/job-runner.generated.ts'),
  g('apps/api/src/jobs/jobs.controller.generated.ts'),
  g('apps/api/src/jobs/jobs.module.generated.ts'),
  c('apps/api/src/jobs/jobs.ts'),
  g('tests/generated/contract/jobs.test.ts'),
  s('disaster-recovery/runbooks/scheduled-jobs.md'),
];

/** Clients that keep records on the device (ADR 0077), whatever the language: the client of the SDK and the runbook. */
const OFFLINE: readonly LayoutEntry[] = [
  g('packages/contracts/src/sdk/offline.generated.ts'),
  g('packages/contracts/src/sdk/offline-store.generated.ts'),
  s('disaster-recovery/runbooks/offline-clients.md'),
];

/** The changes, repeatable writes and tests of a NestJS service. */
const NEST_OFFLINE: readonly LayoutEntry[] = [
  ...['record-writes', 'sync.resources', 'sync.service', 'sync.controller', 'sync.module'].map(part => g(`apps/api/src/sync/${part}.generated.ts`)),
  g('tests/generated/contract/offline.test.ts'),
];

/** Questions in plain language (ADR 0076). */
const NEST_ASK: readonly LayoutEntry[] = [
  ...['resources', 'plan', 'model', 'service', 'controller', 'module'].map(part => g(`apps/api/src/ask/ask.${part}.generated.ts`)),
  g('tests/generated/contract/ask.test.ts'),
];

/** MessagePack next to JSON (ADR 0075): the codec of the SDK, for every backend. */
const MESSAGE_PACK: readonly LayoutEntry[] = [g('packages/contracts/src/sdk/messagepack.generated.ts')];

/** The codec of the API, the negotiation and its tests. */
const NEST_MESSAGE_PACK: readonly LayoutEntry[] = [
  g('apps/api/src/common/messagepack/codec.generated.ts'),
  g('apps/api/src/common/messagepack/negotiation.generated.ts'),
  g('tests/generated/contract/messagepack.test.ts'),
];

/** Access rules made while the service runs (ADR 0072): what to do after a restore, for every backend. */
const ACCESS_RULES: readonly LayoutEntry[] = [s('disaster-recovery/runbooks/access-rules.md')];

/** Access rules made while the application runs (ADR 0072): how they decide, their store and API, and tests. */
const NEST_ACCESS_RULES: readonly LayoutEntry[] = [
  g('apps/api/src/security/policies/access-rules.generated.ts'),
  g('apps/api/src/security/policies/access-rules.generated.spec.ts'),
  g('apps/api/src/security/policies/access-rules.service.generated.ts'),
  g('apps/api/src/security/policies/access-rules.controller.generated.ts'),
  g('tests/generated/security/access-rules.test.ts'),
];

/** Broadcasts (ADR 0073): one record saved in many tenants. */
const NEST_BROADCAST: readonly LayoutEntry[] = [
  g('apps/api/src/broadcast/broadcast-targets.generated.ts'),
  g('apps/api/src/broadcast/broadcast.service.generated.ts'),
  g('apps/api/src/broadcast/broadcast.controller.generated.ts'),
  g('apps/api/src/broadcast/broadcast.module.generated.ts'),
  g('tests/generated/tenancy/broadcast.test.ts'),
  s('disaster-recovery/runbooks/broadcasts.md'),
];

/** AWS Lambda (ADR 0054): AWS SAM template, packaging script, test and runbook. */
const AWS_LAMBDA: readonly LayoutEntry[] = [
  g('infrastructure/serverless/template.generated.yaml'),
  g('infrastructure/serverless/package.generated.sh'),
  g('tests/generated/serverless/'),
  s('disaster-recovery/runbooks/serverless-recovery.md'),
];

/** The NestJS handler for AWS Lambda. A service that is one program needs no file of its own for it. */
const NEST_SERVERLESS: readonly LayoutEntry[] = [g('apps/api/src/serverless/lambda.generated.ts'), ...AWS_LAMBDA];

/** Google Cloud Run (ADR 0067): service, migration job, deploy script, test and runbook around the container image. */
const CLOUD_RUN: readonly LayoutEntry[] = [
  g('infrastructure/serverless/service.generated.yaml'),
  g('infrastructure/serverless/migrate-job.generated.yaml'),
  g('infrastructure/serverless/deploy.generated.sh'),
  g('tests/generated/serverless/'),
  s('disaster-recovery/runbooks/serverless-recovery.md'),
];

/** Observability (ADR 0032): Prometheus metrics on their own port. */
const NEST_OBSERVABILITY: readonly LayoutEntry[] = [
  g('apps/api/src/observability/metrics.generated.ts'),
];

/** Tracing (ADR 0033): OpenTelemetry spans exported over OTLP/HTTP. */
const NEST_TRACING: readonly LayoutEntry[] = [
  g('apps/api/src/observability/tracing.generated.ts'),
];

/** Events between services (ADR 0031), whatever the language: AsyncAPI contract, replay script and runbook. */
const MESSAGING: readonly LayoutEntry[] = [
  g('packages/contracts/asyncapi/asyncapi.generated.yaml'),
  g('disaster-recovery/messaging/replay-events.generated.sh'),
  s('disaster-recovery/runbooks/messaging-recovery.md'),
];

/** Messaging (ADR 0031): broker, outbox relay and live events. */
const NEST_MESSAGING: readonly LayoutEntry[] = [
  ...MESSAGING,
  g('apps/api/src/messaging/events.generated.ts'),
  g('apps/api/src/messaging/broker.generated.ts'),
  g('apps/api/src/messaging/outbox-relay.generated.ts'),
  g('apps/api/src/messaging/events.controller.generated.ts'),
  g('apps/api/src/messaging/live-feed.generated.ts'),
  g('apps/api/src/messaging/events-socket.generated.ts'),
  g('apps/api/src/messaging/messaging.module.generated.ts'),
  g('tests/generated/messaging/'),
];

/** Event consumers (ADR 0039, 0040): the consumer runner and your handlers. */
const NEST_CONSUMERS: readonly LayoutEntry[] = [
  g('apps/api/src/messaging/event-consumer.generated.ts'),
  c('apps/api/src/messaging/event-handlers.ts'),
  // Sagas (ADR 0042): the runner and your saga definitions.
  g('apps/api/src/sagas/saga.types.generated.ts'),
  g('apps/api/src/sagas/saga-runner.generated.ts'),
  c('apps/api/src/sagas/sagas.ts'),
];

/** Search (ADR 0034): engine client, queue indexer, reindex script and runbook. */
/** Read-only gRPC API (ADR 0037). */
const NEST_GRPC: readonly LayoutEntry[] = [
  g('apps/api/src/grpc/grpc.definition.generated.ts'),
  g('apps/api/src/grpc/grpc.server.generated.ts'),
  g('apps/api/src/grpc/grpc.module.generated.ts'),
  g('packages/contracts/proto/api.generated.proto'),
  g('tests/generated/grpc/'),
];

/** Read-only GraphQL API (ADR 0036). */
const NEST_GRAPHQL: readonly LayoutEntry[] = [
  g('apps/api/src/graphql/graphql.schema.generated.ts'),
  g('apps/api/src/graphql/graphql.controller.generated.ts'),
  g('apps/api/src/graphql/graphql.module.generated.ts'),
  g('docs/api/graphql.generated.md'),
  g('tests/generated/graphql/'),
];

/** Cross-service references (ADR 0035): a service of a gateway topology that references another service's records. */
const NEST_REFERENCES: readonly LayoutEntry[] = [
  g('apps/api/src/federation/remote-references.generated.ts'),
  g('apps/api/src/federation/service-account.generated.ts'),
  g('apps/api/src/federation/federation.module.generated.ts'),
  g('disaster-recovery/federation/check-references.generated.sh'),
  s('disaster-recovery/runbooks/cross-service-references.md'),
  g('tests/generated/federation/'),
];

/** The same for a service that is one program (ADR 0097, 0117); the checks themselves are in its platform package. */
const SERVICE_REFERENCES: readonly LayoutEntry[] = [
  g('disaster-recovery/federation/check-references.generated.sh'),
  s('disaster-recovery/runbooks/cross-service-references.md'),
];

/** Document entities in MongoDB (ADR 0044): the store, the document modules, backups and their tests. */
const NEST_DOCUMENTS: readonly LayoutEntry[] = [
  g('apps/api/src/documents/'),
  g('apps/api/src/modules/core/documents/'),
  g('infrastructure/docker/mongo-init.generated.js'),
  g('disaster-recovery/mongodb/'),
  s('disaster-recovery/runbooks/mongodb-recovery.md'),
  g('tests/generated/documents/'),
];

/** The databases of documents, for a service in any language. */
const DOCUMENT_RECOVERY: readonly LayoutEntry[] = [
  g('infrastructure/docker/mongo-init.generated.js'),
  g('disaster-recovery/mongodb/'),
  s('disaster-recovery/runbooks/mongodb-recovery.md'),
];

/** Document entities of a Go service (ADR 0096): their descriptions, the contract of the collections and the recovery. */
const GO_DOCUMENTS: readonly LayoutEntry[] = [
  g('apps/api/internal/contract/documents.generated.go'),
  g('apps/api/internal/contract/documents.generated.json'),
  g('apps/api/internal/modules/core/documents/'),
  ...DOCUMENT_RECOVERY,
];

/** Document entities of a Java service (ADR 0116): their descriptions, the contract of the collections and the recovery. */
const JAVA_DOCUMENTS: readonly LayoutEntry[] = [
  g('apps/api/src/main/resources/contract/documents.generated.json'),
  g('apps/api/src/test/resources/documents/'),
  ...DOCUMENT_RECOVERY,
];

/** Search over document entities (ADR 0044 part 11): reindexing reads MongoDB. */
const NEST_DOCUMENT_SEARCH: readonly LayoutEntry[] = [g('disaster-recovery/search/reindex-documents.generated.mjs')];

const SEARCH_RECOVERY: readonly LayoutEntry[] = [g('disaster-recovery/search/reindex.generated.sh'), s('disaster-recovery/runbooks/search-recovery.md')];

const NEST_SEARCH: readonly LayoutEntry[] = [
  g('apps/api/src/search/search-client.generated.ts'),
  g('apps/api/src/search/search-indexer.generated.ts'),
  g('apps/api/src/search/search.module.generated.ts'),
  g('tests/generated/search/'),
];

/**
 * Kubernetes (ADR 0029): the Helm chart is a generator-owned tree (keep environment values outside it), plus the
 * namespace with Pod Security labels, the kind test setup, its workflow and the operator guide.
 */
export const KUBERNETES: readonly LayoutEntry[] = [
  g('deploy/helm/'),
  g('deploy/kubernetes/namespace.generated.yaml'),
  g('deploy/kind/kind-config.generated.yaml'),
  g('deploy/kind/databases.generated.yaml'),
  g('deploy/kind/up.generated.sh'),
  g('deploy/kind/cluster-loss-drill.generated.sh'),
  g('.github/workflows/kubernetes.generated.yml'),
  g('docs/kubernetes.generated.md'),
];

/** Schema tenancy (ADR 0022): migrations change every tenant schema through this helper. */
const NEST_SCHEMA_TENANCY: readonly LayoutEntry[] = [g('apps/api/src/database/tenant-schemas.generated.ts')];

/** Database tenancy (ADR 0023): tenant connection cache, tenant migrator and its operator CLI. */
const NEST_DATABASE_TENANCY: readonly LayoutEntry[] = [
  g('apps/api/src/database/tenant-databases.generated.ts'),
  g('apps/api/src/database/tenant-migrator.generated.ts'),
  g('apps/api/src/database/tenants.generated.ts'),
];

/** Hybrid tenancy (ADR 0058): tenants move between the pool and a database of their own. */
const HYBRID_TENANCY: readonly LayoutEntry[] = [s('disaster-recovery/runbooks/tenant-move.md')];
const KUBERNETES_TENANT_MOVES: readonly LayoutEntry[] = [g('deploy/kubernetes/move-tenant.generated.sh')];

const NEST_API: readonly LayoutEntry[] = [
  s('apps/api/package.json'),
  g('apps/api/tsconfig.generated.json'),
  c('apps/api/tsconfig.json'),
  g('apps/api/tsconfig.test.generated.json'),
  g('apps/api/eslint.config.generated.mjs'),
  c('apps/api/eslint.config.mjs'),
  c('apps/api/src/main.ts'),
  g('apps/api/src/app.module.generated.ts'),
  c('apps/api/src/app.module.ts'),
  g('apps/api/src/bootstrap/bootstrap.generated.ts'),
  g('apps/api/src/config/configuration.generated.ts'),
  g('apps/api/src/common/errors/problem.filter.generated.ts'),
  g('apps/api/src/common/query/list-query.generated.ts'),
  g('apps/api/src/common/request-context/request-context.generated.ts'),
  g('apps/api/src/observability/logging.generated.ts'),
  g('apps/api/src/security/security.module.generated.ts'),
  g('apps/api/src/security/decorators.generated.ts'),
  g('apps/api/src/security/auth/token-verifier.generated.ts'),
  g('apps/api/src/security/guards/authentication.guard.generated.ts'),
  g('apps/api/src/security/guards/authorization.guard.generated.ts'),
  g('apps/api/src/security/policies/policies.generated.ts'),
  c('apps/api/src/security/policies/policy-extensions.ts'),
  g('apps/api/src/security/policies/policies.controller.generated.ts'),
  g('apps/api/src/common/validation/validation-options.generated.ts'),
  g('apps/api/src/common/records/record-tools.generated.ts'),
  g('apps/api/src/common/records/record-tools.generated.spec.ts'),
  g('apps/api/src/common/records/reports.generated.ts'),
  g('apps/api/src/common/records/reports.generated.spec.ts'),
  g('apps/api/src/common/records/table-writers.generated.ts'),
  g('apps/api/src/common/records/table-writers.generated.spec.ts'),
  g('apps/api/src/audit/audit-history.controller.generated.ts'),
  g('apps/api/src/audit/audit.module.generated.ts'),
  g('apps/api/src/audit/audit.service.generated.ts'),
  g('apps/api/src/audit/audit-log.entity.generated.ts'),
  g('apps/api/src/database/data-source.generated.ts'),
  g('apps/api/src/database/migrate.generated.ts'),
  g('apps/api/src/database/unit-of-work.generated.ts'),
  g('apps/api/src/database/migrations/'),
  g('apps/api/src/health/health.controller.generated.ts'),
  g('apps/api/src/health/health.module.generated.ts'),
  g('tests/generated/support/'),
];

/** Full-stack mode adds the account endpoint to the NestJS API (P4). */
const NEST_FULLSTACK: readonly LayoutEntry[] = [
  g('apps/api/src/account/account.controller.generated.ts'),
  g('apps/api/src/account/account.module.generated.ts'),
];
/** What a web app knows of its caller, for every backend. */
const ACCOUNT_CONTRACT: readonly LayoutEntry[] = [g('packages/contracts/src/platform/account.contract.generated.ts')];

/** Built-in identity (auth jwt in full-stack mode): users, sessions, login/refresh/logout and the user CLI. */
const NEST_IDENTITY: readonly LayoutEntry[] = [
  g('apps/api/src/identity/password.generated.ts'),
  g('apps/api/src/identity/dto/login.dto.generated.ts'),
  g('apps/api/src/identity/identity.service.generated.ts'),
  g('apps/api/src/identity/identity.controller.generated.ts'),
  g('apps/api/src/identity/identity.module.generated.ts'),
  g('apps/api/src/identity/manage-users.generated.ts'),
];

/**
 * Go backend (ADR 0078). `internal/platform` is the runtime every Go service shares; `internal/app` puts this service
 * together. `cmd/api/main.go`, `extensions.go` and `policy-extensions.go` are yours. Entity paths come from planEntityLayout.
 */
const GO_API: readonly LayoutEntry[] = [
  s('apps/api/go.mod'),
  s('apps/api/go.sum'),
  c('apps/api/cmd/api/main.go'),
  g('apps/api/internal/platform/'),
  g('apps/api/internal/app/app.generated.go'),
  c('apps/api/internal/app/extensions.go'),
  g('apps/api/internal/contract/contract.generated.go'),
  g('apps/api/internal/contract/openapi.generated.json'),
  g('apps/api/internal/database/migrations/'),
  g('apps/api/internal/security/policies.generated.go'),
  c('apps/api/internal/security/policy-extensions.go'),
];

/**
 * apps/api of a native Java backend (ADR 0100), a Maven project. A Java file is named after its class, so its first line, not
 * its name, says whether it is generated. The files of the runtime are in the platform package.
 */
const javaApi = (root: string): readonly LayoutEntry[] => [
  s('apps/api/pom.xml'),
  s('apps/api/spotbugs-exclude.xml'),
  c(root + 'Application.java'),
  g(root + 'platform/'),
  g(root + 'app/ServiceDefinition.java'),
  c(root + 'app/OwnRoutes.java'),
  g(root + 'security/AccessPolicies.java'),
  c(root + 'security/OwnPolicies.java'),
  g(root.replace('/main/', '/test/') + 'platform/'),
  g('apps/api/src/main/resources/contract/openapi.generated.json'),
  g('apps/api/src/main/resources/db/migrations/'),
];

/** Your event handlers (ADR 0039) and sagas (ADR 0042) in a Java service. The rest is in the platform package. */
const javaMessaging = (root: string): readonly LayoutEntry[] => [...MESSAGING, c(root + 'app/OwnEventHandlers.java'), c(root + 'app/OwnSagas.java')];

/** Scheduled jobs (ADR 0071, 0107): your jobs. The runner is in the platform package. */
const javaJobs = (root: string): readonly LayoutEntry[] => [c(root + 'app/OwnJobs.java'), s('disaster-recovery/runbooks/scheduled-jobs.md')];

/** Read-only gRPC API (ADR 0037, 0105): the contract, and which read of the REST API each method is. */
const javaGrpc = (root: string): readonly LayoutEntry[] => [
  g(root + 'app/RemoteMethods.java'),
  g('apps/api/src/main/resources/contract/grpc.generated.json'),
  g('apps/api/src/test/resources/grpc/'),
  g('packages/contracts/proto/api.generated.proto'),
];

/** Read-only GraphQL API of a Java service (ADR 0112): the schema. The rest is part of the runtime. */
const JAVA_GRAPHQL: readonly LayoutEntry[] = [
  g('apps/api/src/main/resources/contract/graphql.generated.graphql'),
  g('docs/api/graphql.generated.md'),
];

/** Questions in plain language (ADR 0114): what the schema tells the model. The rest is part of the runtime. */
const javaAsk = (root: string): readonly LayoutEntry[] => [g(root + 'app/PlainQuestions.java')];

/** Your event handlers (ADR 0039) and sagas (ADR 0042); the runtime below internal/platform does the rest. */
const GO_MESSAGING: readonly LayoutEntry[] = [
  ...MESSAGING,
  c('apps/api/internal/app/event-handlers.go'),
  c('apps/api/internal/app/sagas.go'),
];

/** Scheduled jobs (ADR 0071, 0083): your jobs. The runner is part of the runtime. */
const GO_JOBS: readonly LayoutEntry[] = [c('apps/api/internal/app/jobs.go'), s('disaster-recovery/runbooks/scheduled-jobs.md')];

/** Broadcasts (ADR 0073, 0095). The sender is part of the runtime. */
const SERVICE_BROADCAST: readonly LayoutEntry[] = [s('disaster-recovery/runbooks/broadcasts.md')];

/** Files in object storage (ADR 0050). A service that is one program has the client and the check of the bucket in it. */
const SERVICE_STORAGE: readonly LayoutEntry[] = [s('disaster-recovery/runbooks/object-storage-recovery.md')];

/** Read-only GraphQL API (ADR 0036, 0088): the schema. The rest is part of the runtime. */
const GO_GRAPHQL: readonly LayoutEntry[] = [
  g('apps/api/internal/app/graphql.generated.go'),
  g('apps/api/internal/contract/graphql.generated.go'),
  g('apps/api/internal/contract/graphql.generated.graphql'),
  g('docs/api/graphql.generated.md'),
];

/** Questions in plain language (ADR 0076, 0091): the words of the schema and the instructions. The rest is part of the runtime. */
const GO_ASK: readonly LayoutEntry[] = [g('apps/api/internal/app/ask.generated.go'), g('apps/api/internal/contract/ask.generated.go')];

/** Read-only gRPC API (ADR 0037, 0081): the contract, and which read of the REST API each method is. */
const GO_GRPC: readonly LayoutEntry[] = [
  g('apps/api/internal/app/grpc.generated.go'),
  g('apps/api/internal/contract/grpc.generated.go'),
  g('apps/api/internal/contract/grpc.generated.json'),
  g('packages/contracts/proto/api.generated.proto'),
];

/** Every frontend: the app manifest, container image, browser E2E tests against the generated API. */
const WEB_COMMON: readonly LayoutEntry[] = [
  s('apps/web/package.json'),
  g('apps/web/Dockerfile.generated'),
  g('apps/web/Dockerfile.generated.dockerignore'),
  g('tests/generated/e2e/'),
];

/** Single-page apps (Angular, React) are served by nginx with a per-request CSP nonce and the /api proxy. */
const WEB_NGINX: readonly LayoutEntry[] = [
  g('apps/web/nginx/default.generated.conf.template'),
  g('apps/web/nginx/security-headers.generated.conf'),
  g('apps/web/nginx/runtime-config.generated.sh'),
  c('apps/web/public/runtime-config.json'),
];

/**
 * Native Angular (CRUDForge-style): core/ (config, auth, account, http, tenancy), layout/ (shell, navigation),
 * pages/, shared/ (base + ui generated, the rest yours) and features/<domain>/entities/<entity>/ from planEntityLayout.
 */
const ANGULAR: readonly LayoutEntry[] = [
  s('apps/web/angular.json'),
  g('apps/web/tsconfig.generated.json'),
  c('apps/web/tsconfig.json'),
  g('apps/web/tsconfig.app.generated.json'),
  g('apps/web/tsconfig.spec.generated.json'),
  g('apps/web/proxy.conf.generated.json'),
  s('apps/web/src/index.html'),
  c('apps/web/src/main.ts'),
  c('apps/web/src/styles.scss'),
  g('apps/web/src/styles/theme.generated.scss'),
  c('apps/web/src/app/app.ts'),
  g('apps/web/src/app/app.config.generated.ts'),
  c('apps/web/src/app/app.config.ts'),
  g('apps/web/src/app/app.routes.generated.ts'),
  s('apps/web/src/app/app.routes.ts'),
  g('apps/web/src/app/core/config/runtime-config.generated.ts'),
  g('apps/web/src/app/core/http/problem.generated.ts'),
  g('apps/web/src/app/core/auth/auth.service.generated.ts'),
  g('apps/web/src/app/core/auth/auth.interceptor.generated.ts'),
  g('apps/web/src/app/core/auth/auth.interceptor.generated.spec.ts'),
  g('apps/web/src/app/core/auth/auth.guard.generated.ts'),
  g('apps/web/src/app/core/auth/has-permission.directive.generated.ts'),
  g('apps/web/src/app/core/auth/login.component.generated.ts'),
  g('apps/web/src/app/core/auth/login.component.generated.html'),
  g('apps/web/src/app/core/account/account.service.generated.ts'),
  g('apps/web/src/app/layout/shell.component.generated.ts'),
  g('apps/web/src/app/layout/shell.component.generated.html'),
  g('apps/web/src/app/layout/shell.component.generated.scss'),
  g('apps/web/src/app/layout/navigation.generated.ts'),
  g('apps/web/src/app/pages/home.component.generated.ts'),
  g('apps/web/src/app/pages/not-found.component.generated.ts'),
  g('apps/web/src/app/shared/base/list-query.generated.ts'),
  g('apps/web/src/app/shared/base/list-query.generated.spec.ts'),
  g('apps/web/src/app/shared/ui/confirm-dialog.component.generated.ts'),
  c('apps/web/src/app/shared/.gitkeep'),
];

const ANGULAR_SHARED_TENANCY: readonly LayoutEntry[] = [
  g('apps/web/src/app/core/tenancy/tenant.service.generated.ts'),
  g('apps/web/src/app/core/tenancy/tenant-switcher.component.generated.ts'),
];

/**
 * Native React (Vite): app/ (router, routes with zones), core/ (config, state, navigation, api, auth, account, tenancy),
 * layout/, pages/, shared/ (base + ui generated, the rest yours) and features/<domain>/entities/<entity>/.
 */
const REACT: readonly LayoutEntry[] = [
  s('apps/web/index.html'),
  g('apps/web/vite.config.generated.ts'),
  c('apps/web/vite.config.ts'),
  g('apps/web/tsconfig.generated.json'),
  c('apps/web/tsconfig.json'),
  c('apps/web/src/main.tsx'),
  c('apps/web/src/styles.css'),
  g('apps/web/src/styles/theme.generated.css'),
  c('apps/web/src/app/app.tsx'),
  g('apps/web/src/app/router.generated.tsx'),
  s('apps/web/src/app/routes.tsx'),
  g('apps/web/src/app/routes.generated.tsx'),
  g('apps/web/src/core/config/runtime-config.generated.ts'),
  g('apps/web/src/core/state/store.generated.ts'),
  g('apps/web/src/core/navigation/navigator.generated.ts'),
  g('apps/web/src/core/navigation/navigator.generated.spec.ts'),
  g('apps/web/src/core/navigation/router.generated.tsx'),
  g('apps/web/src/core/api/api.generated.ts'),
  g('apps/web/src/core/auth/auth-client.generated.ts'),
  g('apps/web/src/core/auth/require-auth.generated.ts'),
  g('apps/web/src/core/auth/can.generated.tsx'),
  g('apps/web/src/core/auth/login-page.generated.tsx'),
  g('apps/web/src/core/account/account-store.generated.ts'),
  g('apps/web/src/layout/shell.generated.tsx'),
  g('apps/web/src/layout/navigation.generated.ts'),
  g('apps/web/src/pages/home.generated.tsx'),
  g('apps/web/src/pages/not-found.generated.tsx'),
  g('apps/web/src/pages/route-error.generated.tsx'),
  g('apps/web/src/shared/base/list-query.generated.ts'),
  g('apps/web/src/shared/base/list-query.generated.spec.ts'),
  g('apps/web/src/shared/base/rules.generated.ts'),
  g('apps/web/src/shared/base/format.generated.ts'),
  g('apps/web/src/shared/base/use-async.generated.ts'),
  g('apps/web/src/shared/base/use-title.generated.ts'),
  g('apps/web/src/shared/ui/confirm-dialog.generated.tsx'),
  g('apps/web/src/shared/ui/field.generated.tsx'),
  g('apps/web/src/shared/ui/pager.generated.tsx'),
  c('apps/web/src/shared/.gitkeep'),
];

const REACT_SHARED_TENANCY: readonly LayoutEntry[] = [
  g('apps/web/src/core/tenancy/tenant-store.generated.ts'),
  g('apps/web/src/core/tenancy/tenant-switcher.generated.tsx'),
];

/**
 * Next.js (App Router, standalone Node server): the React core/, layout/, pages/, shared/ and features/ code with a
 * Next router adapter; app/ holds the framework's route files (shared: thin, merged on regeneration), the proxy sets
 * the per-request CSP nonce and forwards /api. Entity pages under app/(app)/<resource>/ come from planEntityLayout.
 */
const NEXTJS_COMMON: readonly LayoutEntry[] = [
  g('apps/web/next.config.generated.ts'),
  c('apps/web/next.config.ts'),
  g('apps/web/tsconfig.generated.json'),
  c('apps/web/tsconfig.json'),
  g('apps/web/vitest.config.generated.ts'),
  c('apps/web/public/.gitkeep'),
  s('apps/web/src/proxy.ts'),
  g('apps/web/src/core/security/proxy.generated.ts'),
  g('apps/web/src/core/security/proxy.generated.spec.ts'),
  g('apps/web/src/core/config/runtime-config-route.generated.ts'),
  g('apps/web/src/core/config/start-gate.generated.tsx'),
  c('apps/web/src/styles.css'),
  c('apps/web/src/app/layout.tsx'),
  s('apps/web/src/app/not-found.tsx'),
  s('apps/web/src/app/healthz/route.ts'),
  s('apps/web/src/app/runtime-config.json/route.ts'),
  s('apps/web/src/app/login/page.tsx'),
  s('apps/web/src/app/(app)/layout.tsx'),
  s('apps/web/src/app/(app)/page.tsx'),
  s('apps/web/src/app/(app)/error.tsx'),
];

/**
 * The React building blocks a Next.js app reuses: everything React has except Vite, the router and the route loader.
 * src/pages/ is reserved by Next.js (Pages Router), so the start, not-found and error screens live in src/views/.
 */
const NEXTJS_REACT = REACT
  .filter(entry => !/\/(index\.html|vite\.config|tsconfig|main\.tsx|styles\.css|app\/|core\/auth\/require-auth)/.test(entry.path))
  .map(entry => ({ ...entry, path: entry.path.replace('apps/web/src/pages/', 'apps/web/src/views/') }));

const NEXTJS: readonly LayoutEntry[] = [
  ...NEXTJS_COMMON,
  ...NEXTJS_REACT,
  g('apps/web/src/core/auth/auth-gate.generated.tsx'),
];

const NEXTJS_OIDC: readonly LayoutEntry[] = [s('apps/web/src/app/auth/callback/page.tsx')];

/** Paths a frontend renderer writes (the rest of a full-stack project comes from the backend renderer). */
export function isFrontendPath(path: string): boolean {
  return path.startsWith('apps/web/') || path.startsWith('tests/generated/e2e/');
}

export function planProjectLayout(value: unknown): readonly LayoutEntry[] {
  const selection = validateSelection(value);
  const backend = planBackend(selection.backend);
  const delegation = delegateFrontend(selection);
  const paths: LayoutEntry[] = [...ROOT];
  // External providers own apps/api. Other native targets get paths once their renderer is designed.
  if (backend.ownership === 'native-layout') paths.push(...NATIVE_API, ...(selection.metrics ? ALERT_RULES : []), ...(selection.messagePack ? MESSAGE_PACK : []), ...(selection.accessRules ? ACCESS_RULES : []), ...(selection.offline ? OFFLINE : []));
  if (backend.ownership === 'native-layout' && backend.selection.language === 'golang') paths.push(...GO_API, ...(multiTenant(selection.tenancy) ? TENANTS : []), ...(selection.tenancy === 'hybrid' ? HYBRID_TENANCY : []), ...(selection.documents ? GO_DOCUMENTS : []), ...(multiTenant(selection.tenancy) || selection.cloudRun || selection.serverless || selection.documents ? [g('tests/generated/support/')] : []), ...(selection.serverless ? AWS_LAMBDA : []), ...(selection.cloudRun ? CLOUD_RUN : []), ...(selection.messaging ? GO_MESSAGING : []), ...(selection.graphql ? GO_GRAPHQL : []), ...(selection.ask ? GO_ASK : []), ...(selection.grpc ? GO_GRPC : []), ...(selection.references ? SERVICE_REFERENCES : []), ...(selection.jobs ? GO_JOBS : []), ...(selection.broadcast ? SERVICE_BROADCAST : []), ...(selection.storage ? SERVICE_STORAGE : []), ...(selection.search ? SEARCH_RECOVERY : []), ...(selection.wso2 ? NEST_WSO2 : []), ...(selection.mobile ? NEST_MOBILE : []));
  else if (backend.ownership === 'native-layout' && backend.selection.language === 'java') paths.push(...javaApi(javaRoot(selection)), ...(selection.messaging ? javaMessaging(javaRoot(selection)) : []), ...(selection.grpc ? javaGrpc(javaRoot(selection)) : []), ...(selection.references ? SERVICE_REFERENCES : []), ...(selection.graphql ? JAVA_GRAPHQL : []), ...(selection.ask ? javaAsk(javaRoot(selection)) : []), ...(selection.jobs ? javaJobs(javaRoot(selection)) : []), ...(selection.documents ? [...JAVA_DOCUMENTS, g(javaRoot(selection) + 'modules/core/documents/')] : []), ...(selection.storage ? SERVICE_STORAGE : []), ...(selection.search ? SEARCH_RECOVERY : []), ...(multiTenant(selection.tenancy) ? TENANTS : []), ...(multiTenant(selection.tenancy) || selection.cloudRun || selection.documents ? [g('tests/generated/support/')] : []), ...(selection.cloudRun ? CLOUD_RUN : []), ...(selection.tenancy === 'hybrid' ? HYBRID_TENANCY : []), ...(selection.broadcast ? SERVICE_BROADCAST : []), ...(selection.wso2 ? NEST_WSO2 : []), ...(selection.mobile ? NEST_MOBILE : []));
  else if (backend.ownership === 'native-layout') {
    paths.push(...NEST_API, ...(multiTenant(selection.tenancy) ? [...NEST_SHARED_TENANCY, ...TENANTS] : []), ...(selection.tenancy === 'hybrid' ? HYBRID_TENANCY : []), ...(selection.tenancy === 'schema' ? NEST_SCHEMA_TENANCY : []), ...(selection.tenancy === 'database' || selection.tenancy === 'hybrid' ? NEST_DATABASE_TENANCY : []), ...(selection.cache ? NEST_CACHE : []), ...(selection.messaging ? NEST_MESSAGING : []), ...(selection.messaging ? NEST_CONSUMERS : []), ...(selection.search ? [...NEST_SEARCH, ...SEARCH_RECOVERY] : []), ...(selection.documents ? NEST_DOCUMENTS : []), ...(selection.storage ? NEST_STORAGE : []), ...(selection.serverless ? NEST_SERVERLESS : NEST_SYSTEM_STATUS), ...(selection.cloudRun ? CLOUD_RUN : []), ...(selection.sharedRateLimits ? NEST_SHARED_RATE_LIMITS : []), ...(selection.metering ? NEST_METERING : []), ...(selection.jobs ? NEST_JOBS : []), ...(selection.messagePack ? NEST_MESSAGE_PACK : []), ...(selection.ask ? NEST_ASK : []), ...(selection.offline ? NEST_OFFLINE : []), ...(selection.accessRules ? NEST_ACCESS_RULES : []), ...(selection.broadcast ? NEST_BROADCAST : []), ...(selection.mobile ? NEST_MOBILE : []), ...(selection.wso2 ? NEST_WSO2 : []), ...(selection.search && selection.documents ? NEST_DOCUMENT_SEARCH : []), ...(selection.references ? NEST_REFERENCES : []), ...(selection.graphql ? NEST_GRAPHQL : []), ...(selection.grpc ? NEST_GRPC : []), ...(selection.metrics ? NEST_OBSERVABILITY : []), ...(selection.tracing ? NEST_TRACING : []));
    if (selection.mode === 'fullstack') paths.push(...NEST_FULLSTACK, ...((selection.auth ?? 'jwt') === 'jwt' ? NEST_IDENTITY : []));
  }
  else if (backend.ownership === 'external-provider') paths.push(ext('apps/api/'));
  if (selection.mode === 'fullstack') {
    if (backend.ownership === 'native-layout') paths.push(...ACCOUNT_CONTRACT);
    if (delegation !== null) paths.push(s(delegation.configPath), ext(delegation.outputRoot + '/'));
    else if (selection.frontend === 'angular') paths.push(...WEB_COMMON, ...WEB_NGINX, ...ANGULAR, ...(multiTenant(selection.tenancy) ? ANGULAR_SHARED_TENANCY : []));
    else if (selection.frontend === 'react') paths.push(...WEB_COMMON, ...WEB_NGINX, ...REACT, ...(multiTenant(selection.tenancy) ? REACT_SHARED_TENANCY : []));
    else {
      paths.push(...WEB_COMMON, ...NEXTJS, ...(multiTenant(selection.tenancy) ? REACT_SHARED_TENANCY : []));
      if ((selection.auth ?? 'jwt') !== 'jwt') paths.push(...NEXTJS_OIDC);
    }
  }
  // StackFoundry's own hardening and DR layer applies to every stack, including external providers.
  paths.push(...SECURITY, ...DISASTER_RECOVERY, ...TESTS, ...CONFORMANCE, ...STATE, ...CI, ...(selection.kubernetes ? [...KUBERNETES, ...(selection.tenancy === 'hybrid' ? KUBERNETES_TENANT_MOVES : [])] : []));
  return paths.map(p => ({ ...p }));
}
