import { FileList, type RenderedFile } from '@teamcodeme/stackfoundry-generator-nest';
import { go, nest } from '@teamcodeme/stackfoundry-templates';

/** The files of a Go API: its code, the runtime below internal/platform, and the tests that need its program. */
export function goFiles(m: nest.ProjectModel): RenderedFile[] {
  const { files, put } = new FileList();
  const api = 'apps/api/';

  // The program and what puts it together
  for (const [path, content] of Object.entries(go.runtimeFiles(m))) put(api + path, content);
  put(`${api}cmd/api/main.go`, go.mainFile(m));
  put(`${api}internal/app/app.generated.go`, go.appFile(m));
  put(`${api}internal/app/extensions.go`, go.extensionsFile(m));
  put(`${api}internal/contract/contract.generated.go`, go.contractPackage());
  put(`${api}internal/contract/openapi.generated.json`, go.contractDocument(m));
  put(`${api}internal/security/policies.generated.go`, go.policiesFile(m));
  put(`${api}internal/security/policy-extensions.go`, go.policyExtensionsFile(m));
  put(`${api}Dockerfile.generated`, go.dockerfile());
  put(`${api}Dockerfile.generated.dockerignore`, go.dockerignore());

  // Domain enums and entities
  const names = go.enumNames(m.enums);
  for (const e of m.enums) put(`${api}internal/enums/${e.kebab}.generated.go`, go.enumFile(e, names));
  for (const e of m.entities) {
    const folder = nest.stackOf(m).entityFolder(m.domain, e.kebab);
    put(`${folder}${e.kebab}.generated.go`, go.entityFile(e, m));
    put(`${folder}${e.kebab}.go`, go.entityRules(e, m));
  }

  if (m.frontend) put('packages/contracts/src/platform/account.contract.generated.ts', nest.accountContract(m));

  if (m.documents) {
    put(`${api}internal/contract/documents.generated.go`, go.documentsContractFile());
    put(`${api}internal/contract/documents.generated.json`, go.documentsDocument(m));
    for (const d of m.documents.entities) put(`${go.documentFolder(d, m)}${d.kebab}.generated.go`, go.documentFile(d, m));
    put('infrastructure/docker/mongo-init.generated.js', nest.mongoInit(m));
    put('disaster-recovery/mongodb/backup-mongodb.generated.sh', nest.mongoBackupScript(m), true);
    put('disaster-recovery/mongodb/restore-mongodb.generated.sh', nest.mongoRestoreScript(m), true);
    if (nest.tenantCollections(m).length) put('disaster-recovery/mongodb/restore-tenant-documents.generated.sh', nest.restoreTenantDocumentsScript(m), true);
    put('disaster-recovery/runbooks/mongodb-recovery.md', nest.mongoRunbook(m));
    put('tests/generated/disaster-recovery/documents-restore.test.ts', nest.serviceDocumentsRestoreTest(m));
  }

  if (m.messaging) {
    put(`${api}internal/app/event-handlers.go`, go.eventHandlersFile(m));
    put(`${api}internal/app/sagas.go`, go.sagasFile(m));
    put('packages/contracts/asyncapi/asyncapi.generated.yaml', nest.asyncapi(m));
    put('disaster-recovery/messaging/replay-events.generated.sh', nest.replayEventsScript(m), true);
    put('tests/generated/disaster-recovery/replay-events.test.ts', nest.replayEventsTest(m));
    put('disaster-recovery/runbooks/messaging-recovery.md', nest.messagingRunbook(m));
  }

  if (m.graphql) {
    put(`${api}internal/app/graphql.generated.go`, go.graphqlFile(m));
    put(`${api}internal/contract/graphql.generated.go`, go.graphqlContractFile());
    put(`${api}internal/contract/graphql.generated.graphql`, go.graphqlDocument(m));
    put('docs/api/graphql.generated.md', nest.graphqlDoc(m));
  }

  if (m.ask) {
    put(`${api}internal/app/ask.generated.go`, go.askFile(m));
    put(`${api}internal/contract/ask.generated.go`, go.askContractFile());
  }

  if (m.grpc) {
    put(`${api}internal/app/grpc.generated.go`, go.grpcFile(m));
    put(`${api}internal/contract/grpc.generated.go`, go.grpcContractFile());
    put(`${api}internal/contract/grpc.generated.json`, go.grpcDocument(m));
    put('packages/contracts/proto/api.generated.proto', nest.grpcProto(m));
  }

  if (nest.remoteReferences(m).length) {
    put('disaster-recovery/federation/check-references.generated.sh', nest.referencesCheckScript(m), true);
    put('disaster-recovery/runbooks/cross-service-references.md', nest.referencesRunbook(m));
  }

  if (m.jobs) {
    put(`${api}internal/app/jobs.go`, go.jobsFile(m));
    put('disaster-recovery/runbooks/scheduled-jobs.md', nest.jobsRunbook(m));
  }

  if (nest.hasBroadcast(m)) put('disaster-recovery/runbooks/broadcasts.md', nest.broadcastRunbook(m));
  if (m.storage) put('disaster-recovery/runbooks/object-storage-recovery.md', nest.storageRunbook(m));
  if (m.search) {
    put('disaster-recovery/search/reindex.generated.sh', nest.reindexScript(m), true);
    put('disaster-recovery/runbooks/search-recovery.md', nest.searchRunbook(m));
  }
  if (m.security.accessRules) put('disaster-recovery/runbooks/access-rules.md', nest.accessRulesRunbook(m));

  if (m.serverless === 'google-cloud-run') {
    put('infrastructure/serverless/service.generated.yaml', nest.cloudRunService(m));
    put('infrastructure/serverless/migrate-job.generated.yaml', nest.cloudRunMigrateJob(m));
    put('infrastructure/serverless/deploy.generated.sh', nest.cloudRunDeployScript(m), true);
    put('tests/generated/serverless/cloud-run.test.ts', nest.cloudRunTest(m));
    put('disaster-recovery/runbooks/serverless-recovery.md', nest.cloudRunRunbook(m));
  }

  if (m.serverless === 'aws-lambda') {
    put('infrastructure/serverless/template.generated.yaml', nest.samTemplate(m));
    put('infrastructure/serverless/package.generated.sh', nest.serverlessPackageScript(m), true);
    put('tests/generated/support/lambda-runtime.ts', nest.lambdaRuntimeSupport());
    put('tests/generated/serverless/lambda.test.ts', nest.lambdaProgramTest(m));
    put('disaster-recovery/runbooks/serverless-recovery.md', nest.serverlessRunbook(m));
  }
  if (m.tenancy.mode !== 'single' || m.serverless || m.documents) put('tests/generated/support/service-database.ts', nest.serviceDatabaseSupport(m));
  put('tests/generated/disaster-recovery/migration-rollback.test.ts', nest.migrationRollbackTest(m));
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
