import type { GeneratedFile, LayoutEntry } from '@teamcodeme/stackfoundry-generator-core';
import { isFrontendPath, planEntityLayout, planEnumLayout, planProjectLayout } from '@teamcodeme/stackfoundry-generator-core';
import { conformance, kubernetes, nest } from '@teamcodeme/stackfoundry-templates';
import { deriveDependencies } from '../dependencies/derive.js';

type ProjectModel = nest.ProjectModel;
type Rendered = Omit<GeneratedFile, 'ownership'>;
/** Migration files and their index, planned by regeneration/migrations.ts. */
export type MigrationFiles = readonly GeneratedFile[];

/** The selection the layout planners need, from the model (mode, frontend, auth and tenancy). */
export function selectionOf(m: ProjectModel): Record<string, unknown> {
  const cache = { ...(m.cache ? { cache: m.cache.provider } : {}), ...(m.messaging ? { messaging: m.messaging.provider } : {}), ...(m.observability.metrics ? { metrics: true } : {}), ...(m.observability.tracing ? { tracing: true } : {}), ...(m.search ? { search: true } : {}), ...(m.topology?.references?.length ? { references: true } : {}), ...(m.graphql ? { graphql: true } : {}), ...(m.grpc ? { grpc: true } : {}), ...(m.documents ? { documents: true } : {}), ...(m.storage ? { storage: true } : {}), ...(m.kubernetes && !m.topology ? { kubernetes: true } : {}), ...(m.serverless === 'aws-lambda' ? { serverless: true } : m.serverless ? { cloudRun: true } : {}), ...(m.observability.metering ? { metering: true } : {}), ...(m.jobs ? { jobs: true } : {}), ...(m.messagePack ? { messagePack: true } : {}), ...(m.ask ? { ask: true } : {}), ...(m.offline ? { offline: true } : {}), ...(m.security.accessRules ? { accessRules: true } : {}), ...(nest.hasBroadcast(m) ? { broadcast: true } : {}), ...(nest.sharesRateLimits(m) ? { sharedRateLimits: true } : {}), ...(m.mobile ? { mobile: true } : {}), ...(m.apiManager ? { wso2: true } : {}) };
  return m.frontend
    ? { mode: 'fullstack', frontend: m.frontend.framework, frontendGenerator: m.frontend.provider, auth: m.auth.mode, tenancy: m.tenancy.mode, ...cache }
    : { mode: 'api', auth: m.auth.mode, tenancy: m.tenancy.mode, ...cache };
}

/** Every file of the project except package manifests, keyed by path. Templates decide content, this decides paths. */
function renderSources(m: ProjectModel): Rendered[] {
  const t = nest;
  const out: Rendered[] = [];
  const put = (path: string, content: string, executable = false) => out.push({ path, content, ...(executable ? { executable } : {}) });
  const api = 'apps/api/';
  const src = 'apps/api/src/';

  // Project root, docs and infrastructure
  put('README.md', t.readme(m));
  put('AGENTS.md', t.agentsMd(m));
  put('.gitignore', t.gitignore(m));
  put('.env.example', t.envExample(m));
  put(api + 'Dockerfile.generated.dockerignore', t.apiDockerignore());
  put('docs/README.md', t.docsReadme(m));
  put('docs/architecture.generated.md', t.architectureDoc(m));
  put('infrastructure/docker/compose.generated.yaml', t.compose(m));
  put('infrastructure/docker/compose.override.yaml', t.composeOverride());
  put('infrastructure/docker/postgres-init.generated.sh', t.postgresInit(m), true);
  put('infrastructure/docker/postgres-standby-init.generated.sh', t.standbyInit(m), true);

  // Contracts
  put('packages/contracts/openapi/openapi.generated.yaml', t.openapi(m));
  put('packages/contracts/postman/collection.generated.json', t.postmanCollection(m));
  put('packages/contracts/postman/environment.generated.json', t.postmanEnvironment(m));
  put('packages/contracts/src/index.generated.ts', t.contractsIndex(m));
  put('packages/contracts/tsconfig.generated.json', t.contractsTsconfig());
  for (const en of m.enums) put(`packages/contracts/src/${m.domain}/${en.kebab}.enum.contract.generated.ts`, t.enumContract(en));
  for (const e of m.entities) put(`packages/contracts/src/${m.domain}/${e.kebab}.contract.generated.ts`, t.entityContract(e, m));
  put('packages/contracts/src/sdk/client.generated.ts', t.sdkClient(m));
  put('packages/contracts/src/sdk/index.generated.ts', t.sdkIndex(m));
  for (const e of m.entities) put(`packages/contracts/src/sdk/${m.domain}/${e.kebab}.client.generated.ts`, t.sdkEntityClient(e, m));
  // WSO2 API Manager project (ADR 0057).
  if (m.apiManager === 'wso2') {
    put('infrastructure/wso2/api.generated.yaml', t.wso2ApiYaml(m));
    put('infrastructure/wso2/swagger.generated.yaml', t.wso2Definition(m));
    put('infrastructure/wso2/deployment-environments.generated.yaml', t.wso2DeploymentEnvironments());
    put('infrastructure/wso2/import.generated.sh', t.wso2ImportScript(m), true);
    put('infrastructure/wso2/README.md', t.wso2Readme(m));
  }
  // Angular SDK for Ionic apps (ADR 0056).
  if (m.mobile) {
    put('packages/sdk-angular/tsconfig.generated.json', t.sdkAngularTsconfig());
    put('packages/sdk-angular/src/index.generated.ts', t.sdkAngularIndex());
    put('packages/sdk-angular/src/observe.generated.ts', t.sdkAngularObserve());
    put('packages/sdk-angular/src/provider.generated.ts', t.sdkAngularProvider(m));
  }

  // API tooling and wiring
  put(api + 'Dockerfile.generated', t.dockerfile());
  put(api + 'tsconfig.generated.json', t.apiTsconfigGenerated());
  put(api + 'tsconfig.json', t.apiTsconfigCustom());
  put(api + 'tsconfig.test.generated.json', t.apiTsconfigTest(m));
  put(api + 'eslint.config.generated.mjs', t.eslintGenerated());
  put(api + 'eslint.config.mjs', t.eslintCustom());
  put(src + 'main.ts', t.mainFile());
  put(src + 'app.module.generated.ts', t.appModuleGenerated(m));
  put(src + 'app.module.ts', t.appModuleCustom());
  put(src + 'bootstrap/bootstrap.generated.ts', t.bootstrapFile(m));
  put(src + 'config/configuration.generated.ts', t.configuration(m));
  put(src + 'common/errors/problem.filter.generated.ts', t.problemFilter());
  put(src + 'common/query/list-query.generated.ts', t.listQuery());
  put(src + 'common/request-context/request-context.generated.ts', t.requestContext(t.remoteReferences(m).length > 0, m.tenancy.mode === 'hybrid', m.offline !== undefined));
  put(src + 'security/security.module.generated.ts', t.securityModule(m));
  put(src + 'security/decorators.generated.ts', t.decorators(m));
  put(src + 'security/auth/token-verifier.generated.ts', t.tokenVerifier(m));
  put(src + 'security/guards/authentication.guard.generated.ts', t.authenticationGuard(t.remoteReferences(m).length > 0));
  put(src + 'security/guards/authorization.guard.generated.ts', t.authorizationGuard(m));
  put(src + 'security/policies/policies.generated.ts', t.policies(m));
  put(src + 'security/policies/policy-extensions.ts', t.policyExtensions());
  put(src + 'security/policies/policies.controller.generated.ts', t.policiesController(m));
  put(src + 'common/validation/validation-options.generated.ts', t.validationOptions());
  put(src + 'common/records/record-tools.generated.ts', t.recordTools());
  put(src + 'common/records/record-tools.generated.spec.ts', t.recordToolsSpec());
  put(src + 'common/records/reports.generated.ts', t.reports());
  put(src + 'common/records/reports.generated.spec.ts', t.reportsSpec());
  put(src + 'common/records/table-writers.generated.ts', t.tableWriters());
  put(src + 'common/records/table-writers.generated.spec.ts', t.tableWritersSpec());
  put(src + 'audit/audit-history.controller.generated.ts', t.auditHistoryController(m));
  put(src + 'audit/audit.module.generated.ts', t.auditModule());
  put(src + 'audit/audit.service.generated.ts', t.auditService(m));
  put(src + 'audit/audit-log.entity.generated.ts', t.auditEntity(m));
  if (m.documents) {
    put(src + 'documents/mongo-store.generated.ts', t.mongoStore(m));
    put(src + 'documents/collections.generated.ts', t.documentCollections(m));
    put(src + 'documents/documents.module.generated.ts', t.documentsModule(m));
    if (t.anyTracked(m)) put(src + 'documents/document-events.generated.ts', t.documentEvents(m));
    for (const d of m.documents.entities) {
      const base = `${src}modules/${m.domain}/documents/${d.kebab}/`;
      put(`${base}dto/${d.kebab}.dto.generated.ts`, t.documentDto(d, m));
      put(`${base}services/${d.kebab}.service.generated.ts`, t.documentService(d, m));
      put(`${base}controllers/${d.kebab}.controller.generated.ts`, t.documentController(d, m));
    }
    put('infrastructure/docker/mongo-init.generated.js', t.mongoInit(m));
    put('disaster-recovery/mongodb/backup-mongodb.generated.sh', t.mongoBackupScript(m), true);
    put('disaster-recovery/mongodb/restore-mongodb.generated.sh', t.mongoRestoreScript(m), true);
    put('disaster-recovery/runbooks/mongodb-recovery.md', t.mongoRunbook(m));
    if (t.tenantCollections(m).length) {
      put('disaster-recovery/mongodb/tenant-documents.generated.mjs', t.tenantDocumentsTool(m), true);
      put('disaster-recovery/mongodb/restore-tenant-documents.generated.sh', t.restoreTenantDocumentsScript(m), true);
    }
    put('tests/generated/documents/documents.test.ts', t.documentsTest(m));
    put('tests/generated/disaster-recovery/documents-restore.test.ts', t.documentsDrTest(m));
  }
  if (m.cache) {
    put(src + 'cache/cache.service.generated.ts', t.cacheService(m));
    put(src + 'cache/cache.module.generated.ts', t.cacheModule());
    if (t.sharesRateLimits(m)) put(src + 'cache/shared-rate-limit.generated.ts', t.sharedRateLimitFile(m));
  }
  put(src + 'observability/logging.generated.ts', t.loggingFile(m));
  if (m.observability.metrics) {
    put(src + 'observability/metrics.generated.ts', t.metricsFile(m));
    put('infrastructure/monitoring/alerts.generated.yaml', t.alertRules(m));
  }
  if (m.observability.tracing) put(src + 'observability/tracing.generated.ts', t.tracingFile(m));
  if (m.grpc) {
    put(src + 'grpc/grpc.definition.generated.ts', t.grpcDefinitionFile(m));
    put(src + 'grpc/grpc.server.generated.ts', t.grpcServerFile(m));
    put(src + 'grpc/grpc.module.generated.ts', t.grpcModule());
    put('packages/contracts/proto/api.generated.proto', t.grpcProto(m));
  }
  if (m.graphql) {
    put(src + 'graphql/graphql.schema.generated.ts', t.graphqlSchemaFile(m));
    put(src + 'graphql/graphql.controller.generated.ts', t.graphqlController(m));
    put(src + 'graphql/graphql.module.generated.ts', t.graphqlModule());
    put('docs/api/graphql.generated.md', t.graphqlDoc(m));
  }
  if (t.remoteReferences(m).length) {
    put(src + 'federation/remote-references.generated.ts', t.referencesClient(m));
    put(src + 'federation/service-account.generated.ts', t.serviceAccountFile(m));
    put(src + 'federation/federation.module.generated.ts', t.referencesModule());
    put('disaster-recovery/federation/check-references.generated.sh', t.referencesCheckScript(m), true);
    put('disaster-recovery/runbooks/cross-service-references.md', t.referencesRunbook(m));
  }
  if (m.storage) {
    put(src + 'storage/object-storage.generated.ts', t.objectStorage(m));
    put(src + 'storage/storage.module.generated.ts', t.storageModule());
    put('disaster-recovery/storage/check-objects.generated.mjs', t.checkObjectsTool(m), true);
    put('disaster-recovery/runbooks/object-storage-recovery.md', t.storageRunbook(m));
  }
  if (t.hasSystemStatus(m)) {
    put(src + 'observability/system-status.generated.ts', t.systemStatusFile(m));
    put(src + 'observability/system-status.controller.generated.ts', t.systemStatusController(m));
    put(src + 'observability/system-status.module.generated.ts', t.systemStatusModule());
    put('tests/generated/security/system-status.test.ts', t.systemStatusTest(m));
  }
  if (m.observability.metering) {
    put(src + 'observability/usage-meter.generated.ts', t.usageMeter(m));
    put(src + 'observability/usage.controller.generated.ts', t.usageController(m));
    put(src + 'observability/usage.module.generated.ts', t.usageModule(m));
    put('tests/generated/usage/usage.test.ts', t.usageTest(m));
  }
  if (m.security.accessRules) {
    put(src + 'security/policies/access-rules.generated.ts', t.accessRules(m));
    put(src + 'security/policies/access-rules.generated.spec.ts', t.accessRulesSpec(m));
    put(src + 'security/policies/access-rules.service.generated.ts', t.accessRulesService(m));
    put(src + 'security/policies/access-rules.controller.generated.ts', t.accessRulesController(m));
    put('tests/generated/security/access-rules.test.ts', t.accessRulesTest(m));
    put('disaster-recovery/runbooks/access-rules.md', t.accessRulesRunbook(m));
  }
  if (t.hasBroadcast(m)) {
    put(src + 'broadcast/broadcast-targets.generated.ts', t.broadcastTargetsFile(m));
    put(src + 'broadcast/broadcast.service.generated.ts', t.broadcastService(m));
    put(src + 'broadcast/broadcast.controller.generated.ts', t.broadcastController(m));
    put(src + 'broadcast/broadcast.module.generated.ts', t.broadcastModule());
    put('tests/generated/tenancy/broadcast.test.ts', t.broadcastTest(m));
    put('disaster-recovery/runbooks/broadcasts.md', t.broadcastRunbook(m));
  }
  if (m.ask) {
    put(src + 'ask/ask.resources.generated.ts', t.askResourcesFile(m));
    put(src + 'ask/ask.plan.generated.ts', t.askPlan());
    put(src + 'ask/ask.model.generated.ts', t.askModel(m));
    put(src + 'ask/ask.service.generated.ts', t.askService());
    put(src + 'ask/ask.controller.generated.ts', t.askController(m));
    put(src + 'ask/ask.module.generated.ts', t.askModule());
    put('tests/generated/contract/ask.test.ts', t.askTest(m));
  }
  if (m.offline) {
    put(src + 'sync/record-writes.generated.ts', t.recordWrites(m));
    put(src + 'sync/sync.resources.generated.ts', t.syncResources(m));
    put(src + 'sync/sync.service.generated.ts', t.syncService(m));
    put(src + 'sync/sync.controller.generated.ts', t.syncController());
    put(src + 'sync/sync.module.generated.ts', t.syncModule());
    put('packages/contracts/src/sdk/offline.generated.ts', t.offlineClient(m));
    put('packages/contracts/src/sdk/offline-store.generated.ts', t.offlineStore());
    put('tests/generated/contract/offline.test.ts', t.offlineTest(m));
    put('disaster-recovery/runbooks/offline-clients.md', t.offlineRunbook(m));
  }
  if (m.messagePack) {
    put(src + 'common/messagepack/codec.generated.ts', t.messagePackCodec());
    put(src + 'common/messagepack/negotiation.generated.ts', t.messagePackNegotiation());
    put('packages/contracts/src/sdk/messagepack.generated.ts', t.messagePackCodec());
    put('tests/generated/contract/messagepack.test.ts', t.messagePackTest(m));
  }
  if (m.jobs) {
    put(src + 'jobs/job.types.generated.ts', t.jobTypes(m));
    put(src + 'jobs/schedule.generated.ts', t.jobSchedule());
    put(src + 'jobs/schedule.generated.spec.ts', t.jobScheduleSpec());
    put(src + 'jobs/job-runner.generated.ts', t.jobRunner(m));
    put(src + 'jobs/jobs.controller.generated.ts', t.jobsController(m));
    put(src + 'jobs/jobs.module.generated.ts', t.jobsModule());
    put(src + 'jobs/jobs.ts', t.jobsScaffold(m));
    put('tests/generated/contract/jobs.test.ts', t.jobsTest(m));
    put('disaster-recovery/runbooks/scheduled-jobs.md', t.jobsRunbook(m));
  }
  if (m.serverless === 'google-cloud-run') {
    put('infrastructure/serverless/service.generated.yaml', t.cloudRunService(m));
    put('infrastructure/serverless/migrate-job.generated.yaml', t.cloudRunMigrateJob(m));
    put('infrastructure/serverless/deploy.generated.sh', t.cloudRunDeployScript(m), true);
    put('tests/generated/serverless/cloud-run.test.ts', t.cloudRunTest(m));
    put('disaster-recovery/runbooks/serverless-recovery.md', t.cloudRunRunbook(m));
  }
  if (m.serverless === 'aws-lambda') {
    put(src + 'serverless/lambda.generated.ts', t.lambdaHandler(m));
    put('infrastructure/serverless/template.generated.yaml', t.samTemplate(m));
    put('infrastructure/serverless/package.generated.sh', t.serverlessPackageScript(), true);
    put('tests/generated/serverless/lambda.test.ts', t.lambdaTest(m));
    put('disaster-recovery/runbooks/serverless-recovery.md', t.serverlessRunbook(m));
  }
  if (m.search) {
    put(src + 'search/search-client.generated.ts', t.searchClient(m));
    put(src + 'search/search-indexer.generated.ts', t.searchIndexer(m));
    put(src + 'search/search.module.generated.ts', t.searchModule());
    put('disaster-recovery/search/reindex.generated.sh', t.reindexScript(m), true);
    if (m.documents) put('disaster-recovery/search/reindex-documents.generated.mjs', t.reindexDocumentsTool(m), true);
    put('disaster-recovery/runbooks/search-recovery.md', t.searchRunbook(m));
  }
  put('docs/observability.generated.md', t.observabilityDoc(m));
  if (m.messaging) {
    put(src + 'messaging/events.generated.ts', t.messagingEvents(m));
    put(src + 'messaging/broker.generated.ts', t.messagingBroker(m));
    put(src + 'messaging/outbox-relay.generated.ts', t.outboxRelay(m));
    put(src + 'messaging/events.controller.generated.ts', t.eventsController());
    put(src + 'messaging/live-feed.generated.ts', t.liveFeed(m));
    put(src + 'messaging/events-socket.generated.ts', t.eventsSocket(m));
    put(src + 'messaging/messaging.module.generated.ts', t.messagingModule());
    put(src + 'sagas/saga.types.generated.ts', t.sagaTypes());
    put(src + 'sagas/saga-runner.generated.ts', t.sagaRunner(m));
    put(src + 'sagas/sagas.ts', t.sagasScaffold());
    put('tests/generated/messaging/sagas.test.ts', t.sagasTest(m));
    if (t.hasConsumers(m)) {
      put(src + 'messaging/event-consumer.generated.ts', t.eventConsumer(m));
      put(src + 'messaging/event-handlers.ts', t.eventHandlersScaffold(m));
    }
    put('packages/contracts/asyncapi/asyncapi.generated.yaml', t.asyncapi(m));
    put('disaster-recovery/messaging/replay-events.generated.sh', t.replayEventsScript(m), true);
    put('disaster-recovery/runbooks/messaging-recovery.md', t.messagingRunbook(m));
  }
  put(src + 'database/data-source.generated.ts', t.dataSource(m));
  put(src + 'database/migrate.generated.ts', t.migrateScript(m));
  put(src + 'database/unit-of-work.generated.ts', t.unitOfWork(m));
  if (m.tenancy.mode === 'schema') put(src + 'database/tenant-schemas.generated.ts', t.tenantSchemasHelper());
  if (m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') {
    put(src + 'database/tenant-databases.generated.ts', t.tenantDatabasesRuntime(m));
    put(src + 'database/tenant-migrator.generated.ts', t.tenantMigrator(m));
    put(src + 'database/tenants.generated.ts', t.tenantsCli(m.tenancy.mode === 'hybrid'));
  }
  put(src + 'health/health.controller.generated.ts', t.healthController(m.documents !== undefined));
  put(src + 'health/health.module.generated.ts', t.healthModule());
  if (m.tenancy.mode !== 'single') {
    put(src + 'tenancy/tenant.entity.generated.ts', t.tenantEntities(m));
    put(src + 'tenancy/tenant.guard.generated.ts', t.tenantGuard(m));
    put(src + 'tenancy/tenancy.module.generated.ts', t.tenancyModule());
    put(src + 'tenancy/quotas.generated.ts', t.quotasFile());
    put(src + 'platform/platform.controller.generated.ts', t.platformController(m));
    put(src + 'platform/platform.service.generated.ts', t.platformService(m));
    put(src + 'platform/dto/platform.dto.generated.ts', t.platformDtos(m));
  }

  if (m.frontend) {
    put(src + 'account/account.controller.generated.ts', t.accountController(m));
    put(src + 'account/account.module.generated.ts', t.accountModule());
    put('packages/contracts/src/platform/account.contract.generated.ts', t.accountContract(m));
  }
  if (m.identity) {
    put(src + 'identity/password.generated.ts', t.passwordFile());
    put(src + 'identity/dto/login.dto.generated.ts', t.loginDto());
    put(src + 'identity/identity.service.generated.ts', t.identityService());
    put(src + 'identity/identity.controller.generated.ts', t.identityController(m));
    put(src + 'identity/identity.module.generated.ts', t.identityModule());
    put(src + 'identity/manage-users.generated.ts', t.manageUsers());
  }

  // Domain enums and entities
  for (const en of m.enums) put(`${src}modules/${m.domain}/enums/${en.kebab}.enum.generated.ts`, t.enumFile(en));
  for (const e of m.entities) {
    const d = e.dir + '/';
    const k = e.kebab;
    put(`${d}models/${k}.entity.generated.ts`, t.entityFile(e, m));
    put(`${d}dto/create-${k}.dto.generated.ts`, t.requestDto(e, m, 'create'));
    put(`${d}dto/update-${k}.dto.generated.ts`, t.requestDto(e, m, 'update'));
    put(`${d}dto/bulk-${k}.dto.generated.ts`, t.bulkChangesDto(e, m));
    put(`${d}dto/${k}-response.dto.generated.ts`, t.responseDto(e, m));
    put(`${d}dto/${k}-query.dto.generated.ts`, t.queryDto(e));
    put(`${d}repositories/${k}.repository.generated.ts`, t.repositoryFile(e, m));
    put(`${d}services/${k}.service.generated.ts`, t.serviceFile(e, m));
    put(`${d}services/${k}.service.ts`, t.customService(e));
    put(`${d}services/${k}-tools.service.generated.ts`, t.toolsService(e, m));
    put(`${d}controllers/${k}.controller.generated.ts`, t.controllerFile(e, m));
    put(`${d}controllers/${k}-tools.controller.generated.ts`, t.toolsController(e, m));
    put(`${d}mappers/${k}.mapper.generated.ts`, t.mapperFile(e));
    put(`${d}validators/${k}.validator.generated.ts`, t.validatorFile(e));
    put(`${d}constants/${k}.constants.generated.ts`, t.constantsFile(e, m));
    put(`${d}testing/${k}.generated.spec.ts`, t.unitSpec(e, m));
    put(`${d}${k}.module.generated.ts`, t.generatedModule(e));
    put(`${d}${k}.module.ts`, t.customModule(e));
  }

  // Security and disaster recovery: always present (ADR 0013)
  put('security/SECURITY.md', t.securityMd(m));
  put('security/baseline.generated.yaml', t.baseline(m));
  put('security/policies/access-policies.generated.yaml', t.accessPolicies(m));
  put('security/policies/custom/.gitkeep', '');
  put('security/threat-model.md', t.threatModel(m));
  put('security/runbooks/key-rotation.md', t.keyRotationRunbook(m));
  put('security/runbooks/incident-response.md', t.incidentResponseRunbook(m));
  put('disaster-recovery/dr-plan.md', t.drPlan(m));
  put('disaster-recovery/backup/backup-policy.generated.yaml', t.backupPolicy(m));
  put('disaster-recovery/backup/backup.generated.sh', t.backupScript(m), true);
  put('disaster-recovery/restore/restore-full.generated.sh', t.restoreFullScript(m), true);
  put('disaster-recovery/restore/restore-database.generated.sh', t.restoreDatabaseScript(m), true);
  if (m.tenancy.mode !== 'single') {
    put('disaster-recovery/restore/restore-tenant.generated.sh', m.tenancy.mode === 'schema' ? t.restoreTenantSchemaScript(m) : m.tenancy.mode === 'database' ? t.restoreTenantDatabaseScript(m) : m.tenancy.mode === 'hybrid' ? t.restoreTenantHybridScript(m) : t.restoreTenantScript(m), true);
    put('disaster-recovery/runbooks/tenant-restore.md', t.tenantRestoreRunbook(m));
    put('disaster-recovery/export/export-tenant.generated.sh', t.exportTenantScript(m), true);
    put('disaster-recovery/runbooks/tenant-export.md', t.tenantExportRunbook(m));
    if (m.tenancy.mode === 'hybrid') put('disaster-recovery/runbooks/tenant-move.md', t.tenantMoveRunbook(m));
  }
  put('disaster-recovery/drills/restore-drill.generated.sh', t.restoreDrillScript(m), true);
  put('disaster-recovery/migrations/safe-migrate.generated.sh', t.safeMigrateScript(m), true);
  put('disaster-recovery/migrations/rollback-migration.generated.sh', t.rollbackMigrationScript(m), true);
  put('disaster-recovery/runbooks/migration-rollback.md', t.migrationRollbackRunbook(m));
  put('disaster-recovery/runbooks/backup-verification.md', t.backupVerificationRunbook(m));
  put('disaster-recovery/runbooks/full-restore.md', t.fullRestoreRunbook(m));
  put('disaster-recovery/runbooks/region-loss.md', t.regionLossRunbook(m));
  put('disaster-recovery/runbooks/failover.md', t.failoverRunbook(m));
  put('disaster-recovery/standby/standby-status.generated.sh', t.standbyStatusScript(m), true);
  put('disaster-recovery/standby/promote-standby.generated.sh', t.promoteStandbyScript(m), true);
  put('disaster-recovery/runbooks/ransomware-response.md', t.ransomwareRunbook(m));
  put('disaster-recovery/runbooks/incident-communication.md', t.incidentCommunicationRunbook(m));

  // Tests: tests/generated is rewritten on every run; tests/custom is yours
  for (const [path, text] of Object.entries(conformance.conformanceFiles(m, {
    directory: 'apps/api', start: ['node', 'dist/main.js'], provision: m.tenancy.mode === 'database' ? ['node', 'dist/database/tenants.generated.js', 'provision'] : undefined,
  }))) put(path, text);
  put('tests/generated/support/test-app.ts', t.testApp(m));
  put('tests/generated/support/fixtures.generated.ts', t.fixtures(m));
  for (const e of m.entities) put(`tests/generated/contract/${e.kebab}.contract.test.ts`, t.contractTest(e, m));
  for (const e of m.entities) put(`tests/generated/contract/${e.kebab}.records.test.ts`, t.recordToolsTest(e, m));
  for (const e of m.entities) put(`tests/generated/contract/${e.kebab}.reports.test.ts`, t.reportsTest(e, m));
  // Entity features (ADR 0025): one suite per entity that declares any.
  for (const e of m.entities.filter(t.hasEntityFeatures)) put(`tests/generated/contract/${e.kebab}.features.test.ts`, t.entityFeaturesTest(e, m));
  put('tests/generated/security/access-control.test.ts', t.accessControlTest(m));
  put('tests/generated/security/http-hardening.test.ts', t.hardeningTest(m));
  put('tests/generated/security/rate-limit.test.ts', t.rateLimitTest(m));
  put('tests/generated/security/trusted-proxy.test.ts', t.trustedProxyTest(m));
  put('tests/generated/security/audit-log.test.ts', t.auditTest(m));
  put('tests/generated/security/policies.test.ts', t.policiesTest(m));
  if (m.cache) put('tests/generated/security/cache.test.ts', t.cacheTest(m));
  if (m.messaging) put('tests/generated/messaging/outbox.test.ts', t.messagingTest(m));
  if (t.hasConsumers(m)) put('tests/generated/messaging/consumers.test.ts', t.consumersTest(m));
  put('tests/generated/security/logging.test.ts', t.loggingTest(m));
  if (m.observability.metrics) put('tests/generated/security/metrics.test.ts', t.metricsTest(m));
  if (m.observability.tracing) put('tests/generated/security/tracing.test.ts', t.tracingTest(m));
  if (m.search) put('tests/generated/search/search.test.ts', t.searchTest(m));
  if (m.storage) put('tests/generated/storage/object-storage.test.ts', t.storageTest(m));
  if (m.graphql) put('tests/generated/graphql/graphql.test.ts', t.graphqlTest(m));
  if (m.grpc) put('tests/generated/grpc/grpc.test.ts', t.grpcTest(m));
  if (t.remoteReferences(m).length) put('tests/generated/federation/references.test.ts', t.referencesTest(m));
  if (m.auth.mode === 'keycloak') put('tests/generated/security/keycloak.integration.test.ts', t.keycloakIntegrationTest(m));
  if (m.frontend) put('tests/generated/security/account.test.ts', t.accountTest(m));
  if (m.identity) put('tests/generated/security/identity.test.ts', t.identityTest(m));
  put('tests/generated/disaster-recovery/restore-drill.test.ts', t.drTest(m));
  put('tests/generated/disaster-recovery/point-in-time-recovery.test.ts', t.pointInTimeRecoveryTest(m));
  put('tests/generated/disaster-recovery/migration-rollback.test.ts', t.migrationRollbackTest(m));
  put('tests/generated/disaster-recovery/standby.test.ts', t.standbyTest(m));
  if (m.tenancy.mode !== 'single') {
    put('tests/generated/tenancy/tenant-isolation.test.ts', t.tenantIsolationTest(m));
    if (m.tenancy.mode === 'schema') put('tests/generated/tenancy/tenant-schemas.test.ts', t.tenantSchemasTest(m));
    else if (m.tenancy.mode === 'database') put('tests/generated/tenancy/tenant-databases.test.ts', t.tenantDatabasesTest(m));
    else if (m.tenancy.mode === 'hybrid') put('tests/generated/tenancy/tenant-placement.test.ts', t.tenantPlacementTest(m));
    else put('tests/generated/tenancy/row-level-security.test.ts', t.rowLevelSecurityTest(m));
    put('tests/generated/tenancy/platform-api.test.ts', t.platformApiTest(m));
    put('tests/generated/disaster-recovery/tenant-restore.test.ts', t.tenantRestoreTest(m));
    put('tests/generated/disaster-recovery/tenant-export.test.ts', t.tenantExportTest(m));
  }
  put('tests/custom/.gitkeep', '');

  // CI
  put('.github/workflows/ci.generated.yml', t.ciWorkflow(m));
  put('.github/workflows/security.generated.yml', t.securityWorkflow());
  put('sonar-project.properties', t.sonarProperties(m.name));
  put('.github/workflows/dr-drill.generated.yml', t.drDrillWorkflow(m));
  // Kubernetes (ADR 0029). A service of a gateway topology is deployed by the chart at the project root.
  if (m.kubernetes && !m.topology) for (const f of kubernetes.kubernetesFiles(kubernetes.kubernetesForProject(m))) put(f.path, f.content, f.executable === true);
  return out;
}

/** The layout this project must have: project plan + every entity and enum. */
export function plannedLayout(m: ProjectModel): LayoutEntry[] {
  const selection = selectionOf(m);
  return [
    ...planProjectLayout(selection),
    ...m.entities.flatMap(e => planEntityLayout(m.domain, e.kebab, selection, { route: e.resource })),
    ...m.enums.flatMap(en => planEnumLayout(m.domain, en.kebab, selection)),
  ];
}

/**
 * Render the NestJS project (everything but the frontend tree in full-stack mode). Every path is checked against the layout planners: the generator writes exactly
 * what they plan (ADR 0014), with the ownership they plan. A mismatch is a generator bug and throws.
 */
export function renderNestProject(m: ProjectModel, migrations: MigrationFiles): GeneratedFile[] {
  const sources = [...renderSources(m), ...migrations.map(({ ownership: _o, ...f }) => f)];
  const manifests: Rendered[] = [
    { path: 'package.json', content: nest.rootPackageJson(m) },
    { path: 'packages/contracts/package.json', content: nest.contractsPackageJson(m) },
    ...(m.mobile ? [{ path: 'packages/sdk-angular/package.json', content: nest.sdkAngularPackageJson(m) }] : []),
    { path: 'apps/api/package.json', content: nest.apiPackageJson(m, deriveDependencies(sources)) },
  ];
  const rendered = [...manifests, ...sources];
  // The frontend renderer writes and checks apps/web/ and tests/generated/e2e/ itself.
  const plan = plannedLayout(m).filter(p => !isFrontendPath(p.path));
  const exact = new Map(plan.filter(p => !p.path.endsWith('/')).map(p => [p.path, p.ownership]));
  const trees = plan.filter(p => p.path.endsWith('/'));
  const files: GeneratedFile[] = [];
  const unplanned: string[] = [];
  for (const r of rendered) {
    const ownership = exact.get(r.path) ?? trees.find(t => r.path.startsWith(t.path))?.ownership;
    if (!ownership || ownership === 'external-provider') { unplanned.push(r.path); continue; }
    files.push({ ...r, ownership });
  }
  if (unplanned.length) throw new Error(`renderer produced paths the layout does not plan: ${unplanned.join(', ')}`);
  const written = new Set(rendered.map(r => r.path));
  const writerOwned = new Set(['config/stackfoundry.config.yaml', '.stackfoundry/manifest.json']);
  const missing = [...exact.keys()].filter(p => !written.has(p) && !writerOwned.has(p));
  if (missing.length) throw new Error(`layout plans files the renderer did not produce: ${missing.join(', ')}`);
  return files;
}
