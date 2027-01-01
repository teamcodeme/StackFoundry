import { FileList, type RenderedFile } from '@teamcodeme/stackfoundry-generator-nest';
import { java, nest } from '@teamcodeme/stackfoundry-templates';

/** The files of a Java API: its code, the runtime in the platform package, and the tests that need its program. */
export function javaFiles(m: nest.ProjectModel): RenderedFile[] {
  const { files, put } = new FileList();
  const api = 'apps/api/';
  const own = java.basePackage(m);
  const source = (folder: string, name: string, content: string) => put(api + java.sourceOf(folder, name), content);

  // The program and what puts it together
  for (const [path, content] of Object.entries(java.runtimeFiles(m))) put(api + path, content);
  source(own, 'Application', java.applicationFile(m));
  source(`${own}.app`, 'ServiceDefinition', java.definitionFile(m));
  source(`${own}.app`, 'OwnRoutes', java.routesFile(m));
  source(`${own}.security`, 'AccessPolicies', java.policiesFile(m));
  source(`${own}.security`, 'OwnPolicies', java.ownPoliciesFile(m));
  put(`${api}src/main/resources/contract/openapi.generated.json`, java.contractDocument(m));
  put(`${api}Dockerfile.generated`, java.dockerfile());
  put(`${api}Dockerfile.generated.dockerignore`, java.dockerignore());

  // Domain enums and entities
  for (const e of m.enums) source(java.enumPackage(m), e.name, java.enumFile(e, m));
  for (const e of m.entities) {
    const folder = java.entityPackage(m, e.kebab);
    const { record, description, rules } = java.entityClasses(e);
    source(folder, record, java.entityFile(e, m));
    source(folder, description, java.entityDescription(e, m));
    source(folder, rules, java.entityRules(e, m));
  }

  if (m.documents) {
    put(`${api}src/main/resources/contract/documents.generated.json`, java.documentsDocument(m));
    for (const d of m.documents.entities) source(java.documentPackage(d, m), java.documentClass(d), java.documentDescription(d, m));
    put('infrastructure/docker/mongo-init.generated.js', nest.mongoInit(m));
    put('disaster-recovery/mongodb/backup-mongodb.generated.sh', nest.mongoBackupScript(m), true);
    put('disaster-recovery/mongodb/restore-mongodb.generated.sh', nest.mongoRestoreScript(m), true);
    if (nest.tenantCollections(m).length) put('disaster-recovery/mongodb/restore-tenant-documents.generated.sh', nest.restoreTenantDocumentsScript(m), true);
    put('disaster-recovery/runbooks/mongodb-recovery.md', nest.mongoRunbook(m));
    put('tests/generated/disaster-recovery/documents-restore.test.ts', nest.serviceDocumentsRestoreTest(m));
  }

  if (m.messaging) {
    source(`${own}.app`, 'OwnEventHandlers', java.eventHandlersFile(m));
    source(`${own}.app`, 'OwnSagas', java.sagasFile(m));
    put('packages/contracts/asyncapi/asyncapi.generated.yaml', nest.asyncapi(m));
    put('disaster-recovery/messaging/replay-events.generated.sh', nest.replayEventsScript(m), true);
    put('tests/generated/disaster-recovery/replay-events.test.ts', nest.replayEventsTest(m));
    put('disaster-recovery/runbooks/messaging-recovery.md', nest.messagingRunbook(m));
  }
  if (m.grpc) {
    source(`${own}.app`, 'RemoteMethods', java.remoteMethodsFile(m));
    put(`${api}src/main/resources/contract/grpc.generated.json`, java.grpcDocument(m));
    put('packages/contracts/proto/api.generated.proto', nest.grpcProto(m));
  }
  if (m.graphql) {
    put(`${api}src/main/resources/contract/graphql.generated.graphql`, java.graphqlDocument(m));
    put('docs/api/graphql.generated.md', nest.graphqlDoc(m));
  }
  if (nest.remoteReferences(m).length) {
    put('disaster-recovery/federation/check-references.generated.sh', nest.referencesCheckScript(m), true);
    put('disaster-recovery/runbooks/cross-service-references.md', nest.referencesRunbook(m));
  }
  if (m.ask) source(`${own}.app`, 'PlainQuestions', java.plainQuestionsFile(m));
  if (m.jobs) {
    source(`${own}.app`, 'OwnJobs', java.jobsFile(m));
    put('disaster-recovery/runbooks/scheduled-jobs.md', nest.jobsRunbook(m));
  }
  if (m.storage) put('disaster-recovery/runbooks/object-storage-recovery.md', nest.storageRunbook(m));
  if (m.search) {
    put('disaster-recovery/search/reindex.generated.sh', nest.reindexScript(m), true);
    put('disaster-recovery/runbooks/search-recovery.md', nest.searchRunbook(m));
  }
  if (m.security.accessRules) put('disaster-recovery/runbooks/access-rules.md', nest.accessRulesRunbook(m));
  if (nest.hasBroadcast(m)) put('disaster-recovery/runbooks/broadcasts.md', nest.broadcastRunbook(m));
  if (m.serverless === 'google-cloud-run') {
    put('infrastructure/serverless/service.generated.yaml', nest.cloudRunService(m));
    put('infrastructure/serverless/migrate-job.generated.yaml', nest.cloudRunMigrateJob(m));
    put('infrastructure/serverless/deploy.generated.sh', nest.cloudRunDeployScript(m), true);
    put('tests/generated/serverless/cloud-run.test.ts', nest.cloudRunTest(m));
    put('disaster-recovery/runbooks/serverless-recovery.md', nest.cloudRunRunbook(m));
  }
  put('tests/generated/disaster-recovery/migration-rollback.test.ts', nest.migrationRollbackTest(m));
  if (m.tenancy.mode !== 'single' || m.serverless || m.documents) put('tests/generated/support/service-database.ts', nest.serviceDatabaseSupport(m));
  if (m.tenancy.mode !== 'single') {
    put('tests/generated/support/tenant-service.ts', nest.tenantServiceSupport(m));
    if (m.tenancy.mode === 'schema') put('tests/generated/tenancy/tenant-schemas.test.ts', nest.serviceTenantSchemasTest(m));
    else if (m.tenancy.mode === 'database') put('tests/generated/tenancy/tenant-databases.test.ts', nest.serviceTenantDatabasesTest(m));
    else put('tests/generated/tenancy/row-level-security.test.ts', nest.serviceRowLevelSecurityTest(m));
    if (m.tenancy.mode === 'hybrid') put('tests/generated/tenancy/tenant-placement.test.ts', nest.serviceTenantPlacementTest(m));
    put('tests/generated/tenancy/conformance.test.ts', nest.serviceTenantConformanceTest());
    put('tests/generated/disaster-recovery/tenant-restore.test.ts', nest.serviceTenantRestoreTest(m));
    put('tests/generated/disaster-recovery/tenant-export.test.ts', nest.serviceTenantExportTest(m));
  }
  return files;
}
