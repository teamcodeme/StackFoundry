import type { KubernetesFile } from './build.js';
import { chartYaml, externalSecretsTpl, gatewayAccessTpl, helmignore, helpersTpl, ingressTpl, migrationsTpl, networkPoliciesTpl, notesTxt, valuesYaml, veleroScheduleTpl, workloadsTpl } from './chart.js';
import { clusterLossDrill, kindConfig, kindDatabases, kindScript, kubernetesDoc, kubernetesWorkflow, moveTenantScript, namespaceYaml } from './deploy.js';
import type { KubernetesModel } from './model.js';

export * from './model.js';
export * from './build.js';
export * from './chart.js';
export * from './deploy.js';

/** Every file of the Kubernetes deployment of a project (ADR 0029), relative to the project root. */
export function kubernetesFiles(k: KubernetesModel): KubernetesFile[] {
  const chart = `deploy/helm/${k.name}/`;
  return [
    { path: chart + 'Chart.yaml', content: chartYaml(k) },
    { path: chart + 'values.yaml', content: valuesYaml(k) },
    { path: chart + '.helmignore', content: helmignore() },
    { path: chart + 'templates/_helpers.tpl', content: helpersTpl() },
    { path: chart + 'templates/workloads.yaml', content: workloadsTpl() },
    { path: chart + 'templates/migrations.yaml', content: migrationsTpl() },
    { path: chart + 'templates/network-policies.yaml', content: networkPoliciesTpl() },
    { path: chart + 'templates/gateway-access.yaml', content: gatewayAccessTpl() },
    { path: chart + 'templates/external-secrets.yaml', content: externalSecretsTpl() },
    { path: chart + 'templates/ingress.yaml', content: ingressTpl(k) },
    { path: chart + 'templates/velero-schedule.yaml', content: veleroScheduleTpl() },
    { path: chart + 'templates/NOTES.txt', content: notesTxt(k) },
    { path: 'deploy/kubernetes/namespace.generated.yaml', content: namespaceYaml(k) },
    ...(k.components.some(c => c.tenantMoves) ? [{ path: 'deploy/kubernetes/move-tenant.generated.sh', content: moveTenantScript(k), executable: true }] : []),
    { path: 'deploy/kind/kind-config.generated.yaml', content: kindConfig(k) },
    { path: 'deploy/kind/databases.generated.yaml', content: kindDatabases(k) },
    { path: 'deploy/kind/up.generated.sh', content: kindScript(k), executable: true },
    { path: 'deploy/kind/cluster-loss-drill.generated.sh', content: clusterLossDrill(k), executable: true },
    { path: '.github/workflows/kubernetes.generated.yml', content: kubernetesWorkflow(k) },
    { path: 'docs/kubernetes.generated.md', content: kubernetesDoc(k) },
  ];
}
