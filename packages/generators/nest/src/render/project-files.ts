import { conformance, kubernetes, nest } from '@teamcodeme/stackfoundry-templates';
import { FileList, type RenderedFile } from './files.js';

/**
 * The files of a project that do not depend on the language of its API (ADR 0078): documents, contracts and SDKs, compose,
 * security, recovery, conformance suites and CI. Where a text names a command or a folder of the API, it comes from `stackOf`.
 */
export function projectFiles(m: nest.ProjectModel, service: conformance.ServiceCommands): RenderedFile[] {
  const t = nest;
  const { files, put } = new FileList();

  // Project root, docs and infrastructure
  put('README.md', t.readme(m));
  put('AGENTS.md', t.agentsMd(m));
  put('.gitignore', t.gitignore(m));
  put('.env.example', t.envExample(m));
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
  if (m.messagePack) put('packages/contracts/src/sdk/messagepack.generated.ts', t.messagePackCodec());
  // Clients that keep records on the device (ADR 0077).
  if (m.offline) {
    put('packages/contracts/src/sdk/offline.generated.ts', t.offlineClient(m));
    put('packages/contracts/src/sdk/offline-store.generated.ts', t.offlineStore());
    put('disaster-recovery/runbooks/offline-clients.md', t.offlineRunbook(m));
  }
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

  put('docs/observability.generated.md', t.observabilityDoc(m));
  if (m.observability.metrics) put('infrastructure/monitoring/alerts.generated.yaml', t.alertRules(m));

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
  for (const [path, text] of Object.entries(conformance.conformanceFiles(m, service))) put(path, text);
  put('tests/generated/disaster-recovery/restore-drill.test.ts', t.drTest(m));
  put('tests/generated/disaster-recovery/point-in-time-recovery.test.ts', t.pointInTimeRecoveryTest(m));
  put('tests/generated/disaster-recovery/standby.test.ts', t.standbyTest(m));
  put('tests/custom/.gitkeep', '');

  // CI
  put('.github/workflows/ci.generated.yml', t.ciWorkflow(m));
  put('.github/workflows/security.generated.yml', t.securityWorkflow(m));
  put('sonar-project.properties', t.sonarProperties(m));
  put('.github/workflows/dr-drill.generated.yml', t.drDrillWorkflow(m));
  // Kubernetes (ADR 0029). A service of a gateway topology is deployed by the chart at the project root.
  if (m.kubernetes && !m.topology) for (const f of kubernetes.kubernetesFiles(kubernetes.kubernetesForProject(m))) put(f.path, f.content, f.executable === true);
  return files;
}
