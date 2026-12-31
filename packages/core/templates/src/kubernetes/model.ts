/**
 * Kubernetes/Helm view model (P5, ADR 0029). One chart per project: a single application (api, and web when
 * full-stack) or a gateway topology (gateway plus one api per service). The chart templates are generic; everything
 * specific to the project is in the generated values.yaml, so operators override values, never templates.
 */
export type KubeRole = 'api' | 'web' | 'gateway' | 'composer';

export interface KubeComponent {
  /** Workload, Service and ServiceAccount name: api, web, gateway, composer or <service>-api. */
  readonly name: string;
  readonly role: KubeRole;
  /** Image repository without registry or tag, e.g. micro-store/catalog-api. */
  readonly image: string;
  /** docker build -f <dockerfile> <context>, relative to the project root. */
  readonly dockerfile: string;
  readonly context: string;
  /** Container port: 3000 for APIs, 8080 for nginx and Next.js. */
  readonly port: number;
  /** Probes: liveness and readiness paths on the container port. */
  readonly live: string;
  readonly ready: string;
  /** Run as this UID (Node.js 1000, Go 65532, nginx-unprivileged 101): Pod Security restricted needs a numeric non-root user. */
  readonly uid: number;
  /** Plain, non-secret environment. Secrets come from <name>-secrets. */
  readonly env: Readonly<Record<string, string>>;
  /** Keys the runtime secret must hold (documented in values.yaml, checked by the kind script). */
  readonly secretKeys: readonly string[];
  /** Database name (pod label stackfoundry.io/database-client) and a migration hook Job. */
  readonly database?: string | undefined;
  /** What the migration Job runs in the component's image. */
  readonly migrateCommand?: readonly string[] | undefined;
  /** Database tenancy: the tenant provisioner runs next to the API with the owner role (ADR 0023). */
  readonly tenantProvisioner?: boolean | undefined;
  /** The tool for databases of tenants in this image. */
  readonly tenantsCommand?: readonly string[] | undefined;
  /** Hybrid tenancy (ADR 0058): a suspended CronJob with the owner role is the template of the Jobs that move a tenant. */
  readonly tenantMoves?: boolean | undefined;
  readonly cache?: 'redis' | 'valkey' | undefined;
  /** Messaging (ADR 0031): the API publishes change events to NATS or MQTT, so it needs egress to the broker. */
  readonly messaging?: 'nats' | 'mqtt' | undefined;
  /** Observability (ADR 0032): Prometheus metrics port (scraped from the monitoring namespace only). */
  readonly metricsPort?: number | undefined;
  /** gRPC reads (ADR 0037): the listener's port, reachable only from networkPolicy.grpcClients peers. */
  readonly grpcPort?: number | undefined;
  /** Tracing (ADR 0033): OTLP/HTTP export to a collector in the monitoring namespace (port 4318). */
  readonly tracing?: boolean | undefined;
  /** Document entities (ADR 0044): the API stores them in MongoDB (documentPeers, port 27017). */
  readonly documents?: boolean | undefined;
  /** Search (ADR 0034): egress to the engine (networkPolicy.search peers and ports). */
  readonly search?: boolean | undefined;
  /** Questions in plain language (ADR 0076): egress to the model provider (networkPolicy.modelProvider peers and ports). */
  readonly modelProvider?: boolean | undefined;
  /** Verifies tokens against an external identity provider (keycloak/oidc), so it needs egress to it. */
  readonly identityProvider?: boolean | undefined;
  /** What it offers to gateways of other projects (ADR 0068), as JSON. */
  readonly gatewayCatalog?: string | undefined;
  /** The composer: namespaces where it looks for services of other projects (ADR 0068). */
  readonly discover?: readonly string[] | undefined;
  /** Components allowed to call this one (NetworkPolicy ingress). */
  readonly callers: readonly string[];
  /** Components this one calls: the gateway's services, the web container's api. */
  readonly upstreams: readonly { readonly env: string; readonly component: string; readonly port: number; readonly grpc?: boolean | undefined }[];
  /** Reachable from the ingress controller: the gateway, the web container, or the api of an API-only project. */
  readonly exposed: boolean;
  readonly memory: string;
  readonly cpu: string;
}

export interface KubernetesModel {
  /** Project name: chart name, namespace and image prefix. */
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly secretsProvider: string;
  readonly topology: boolean;
  readonly tier: string;
  readonly rpo: string;
  readonly rto: string;
  readonly rpoMinutes: number;
  readonly rtoMinutes: number;
  /** Cron of the scheduled backup and days backups are kept (Velero schedule, ADR 0030). */
  readonly backupCron: string;
  readonly retentionDays: number;
  readonly components: readonly KubeComponent[];
  /** Namespaces whose gateway may find and call the services that have a gatewayCatalog (ADR 0068). */
  readonly gatewayAccess?: readonly string[] | undefined;
  /** The component the ingress (or a port-forward) points at. */
  readonly entry: string;
  /** Script that checks a running deployment through the entry component (relative to the project root). */
  readonly smoke: { readonly script: string; readonly env: string } | undefined;
  /** First REST resource of the first API, for the smoke checks of a single application. */
  readonly sampleResource: string | undefined;
  /** Where the database init script of each database lives (relative to the project root). */
  readonly databases: readonly { readonly name: string; readonly component: string; readonly initScript: string; readonly tenancy: string }[];
}
