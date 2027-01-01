/** Kubernetes view models from a single project model or from a gateway topology (ADR 0029). */
import type { GatewayModel } from '../gateway/gateway.js';
import { COMPOSER_NAME, COMPOSER_PORT, upstreamVariable } from '../gateway/gateway.js';
import type { ProjectModel } from '../nest/model.js';
import { grpcReferences, referenceGrpcVariable, referenceUrlVariable, referencedServices } from '../nest/federation/references.js';
import type { KubeComponent, KubernetesModel } from './model.js';
import { stackOf } from '../nest/shared/stack.js';
import { composerUpstreamVariable } from '../composer/model.js';

const API_PROBES = { live: '/api/health/live', ready: '/api/health/ready' } as const;

/** Non-secret environment of an API container; everything secret or environment-specific is in its Secret. */
function apiEnv(m: ProjectModel): Record<string, string> {
  const env: Record<string, string> = {
    NODE_ENV: 'production',
    PORT: '3000',
    // Behind the ingress controller only (one proxy); kubernetesForProject/Topology raise it to 2 behind web or gateway.
    TRUST_PROXY: '1',
    DATABASE_MIGRATIONS_RUN: 'false',
    DATABASE_SSL: 'true',
  };
  if (m.observability.metrics) Object.assign(env, { METRICS_PORT: '9464', METRICS_AUTH_EXEMPT_PRIVATE_NETWORK: 'true' });
  // gRPC (ADR 0037): bearer tokens on every call; plaintext inside the namespace, where the NetworkPolicy admits only
  // pods labelled as gRPC clients. Set GRPC_TLS_CERT_FILE/GRPC_TLS_KEY_FILE in the Secret (and mount them) for TLS.
  if (m.grpc) Object.assign(env, { GRPC_ENABLED: 'true', GRPC_HOST: '0.0.0.0', GRPC_PORT: '50051', GRPC_TLS_EXEMPT_PRIVATE_NETWORK: 'true' });
  // References to other services (ADR 0035) go over in-cluster http; the NetworkPolicies allow only those pods.
  if (referencedServices(m).length) env['REFERENCES_TLS_EXEMPT_PRIVATE_NETWORK'] = 'true';
  if (m.auth.mode === 'jwt') Object.assign(env, { JWT_ISSUER: m.name, JWT_AUDIENCE: `${m.name}-api` });
  else Object.assign(env, { OIDC_AUDIENCE: `${m.name}-api`, ...(m.auth.mode === 'keycloak' ? { KEYCLOAK_CLIENT_ID: `${m.name}-api` } : {}) });
  return env;
}

function apiSecretKeys(m: ProjectModel): string[] {
  return [
    'DATABASE_URL',
    ...(m.auth.mode === 'jwt' ? ['JWT_SECRET'] : ['OIDC_ISSUER_URL']),
    ...(m.cache ? ['CACHE_URL', 'CACHE_ENCRYPTION_KEY'] : []),
    ...(m.messaging ? ['MESSAGING_URL'] : []),
    // Search (ADR 0034): empty = no engine (changes wait in search_queue, search answers 503).
    ...(m.search ? ['SEARCH_URL', 'SEARCH_API_KEY'] : []),
    // Document entities (ADR 0044): TLS and credentials are required in production (MONGO_TLS_EXEMPT_PRIVATE_NETWORK opts out).
    ...(m.documents ? ['MONGO_URL'] : []),
    // Questions (ADR 0076): empty = not set up, /api/ask answers 503.
    ...(m.ask ? ['AI_API_KEY', ...(m.ask.provider === 'openai-compatible' ? ['AI_BASE_URL', 'AI_MODEL'] : [])] : []),
  ];
}

function apiComponent(m: ProjectModel, over: Partial<KubeComponent> & Pick<KubeComponent, 'name' | 'image' | 'dockerfile' | 'context' | 'callers' | 'exposed'>): KubeComponent {
  return {
    role: 'api',
    port: 3000,
    ...API_PROBES,
    uid: stackOf(m).containerUid,
    env: apiEnv(m),
    secretKeys: apiSecretKeys(m),
    database: over.database ?? m.name,
    migrateCommand: [...stackOf(m).migrateInImage],
    tenantProvisioner: m.tenancy.mode === 'database',
    ...(m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid' ? { tenantsCommand: [...stackOf(m).tenants.inImage] } : {}),
    ...(m.tenancy.mode === 'hybrid' ? { tenantMoves: true } : {}),
    cache: m.cache?.provider,
    messaging: m.messaging?.provider,
    ...(m.observability.metrics ? { metricsPort: 9464 } : {}),
    ...(m.grpc ? { grpcPort: 50051 } : {}),
    ...(m.observability.tracing ? { tracing: true } : {}),
    identityProvider: m.auth.mode !== 'jwt',
    ...(m.search ? { search: true } : {}),
    ...(m.documents ? { documents: true } : {}),
    ...(m.ask ? { modelProvider: true } : {}),
    upstreams: [],
    memory: stackOf(m).containerMemory,
    cpu: '100m',
    ...over,
  };
}

const firstResource = (m: ProjectModel) => m.entities.find(e => !e.publicActions.includes('read'))?.resource ?? m.entities[0]?.resource;

/** A single application: api, plus web when full-stack. */
export function kubernetesForProject(m: ProjectModel): KubernetesModel {
  const web: KubeComponent | undefined = m.frontend ? {
    name: 'web',
    role: 'web',
    image: `${m.name}/web`,
    dockerfile: 'apps/web/Dockerfile.generated',
    context: '.',
    port: 8080,
    live: '/healthz',
    ready: '/healthz',
    uid: m.frontend.framework === 'nextjs' ? 1000 : 101,
    env: m.frontend.framework === 'nextjs' ? { NODE_ENV: 'production', PORT: '8080', HOSTNAME: '0.0.0.0' } : {},
    secretKeys: [],
    callers: [],
    upstreams: [{ env: 'API_UPSTREAM', component: 'api', port: 3000 }],
    exposed: true,
    memory: m.frontend.framework === 'nextjs' ? '256Mi' : '128Mi',
    cpu: '50m',
  } : undefined;
  const api = apiComponent(m, {
    name: 'api', image: `${m.name}/api`, dockerfile: 'apps/api/Dockerfile.generated', context: '.',
    callers: web ? ['web'] : [], exposed: !web,
    // Ingress controller and web container: two proxies, so the client is the entry the ingress controller wrote.
    ...(web ? { env: { ...apiEnv(m), TRUST_PROXY: '2' } } : {}),
  });
  return {
    name: m.name,
    title: m.title,
    version: '1.0.0',
    secretsProvider: m.security.secretsProvider,
    topology: false,
    tier: m.dr.tier, rpo: m.dr.rpo, rto: m.dr.rto, rpoMinutes: m.dr.rpoMinutes, rtoMinutes: m.dr.rtoMinutes, backupCron: m.dr.backupCron, retentionDays: m.dr.retentionDays,
    components: web ? [api, web] : [api],
    entry: web ? 'web' : 'api',
    smoke: undefined,
    sampleResource: firstResource(m),
    databases: [{ name: m.name, component: 'api', initScript: 'infrastructure/docker/postgres-init.generated.sh', tenancy: m.tenancy.mode }],
  };
}

/** A gateway topology: the gateway in front of one API per service, each with its own database. */
export function kubernetesForTopology(g: GatewayModel, services: readonly ProjectModel[]): KubernetesModel {
  const apis = services.map(m => apiComponent(m, {
    name: `${m.name}-api`, image: `${g.name}/${m.name}-api`,
    // Ingress controller and gateway: two proxies in front of every service.
    env: { ...apiEnv(m), TRUST_PROXY: '2' },
    dockerfile: `services/${m.name}/apps/api/Dockerfile.generated`, context: `services/${m.name}`,
    // Cross-service references (ADR 0035): a service may call the APIs it references, and only those.
    ...(g.offers?.catalogs[m.name] ? { gatewayCatalog: g.offers.catalogs[m.name] } : {}),
    callers: ['gateway', ...(g.composer?.services.includes(m.name) ? [COMPOSER_NAME] : []), ...services.filter(o => referencedServices(o).includes(m.name)).map(o => `${o.name}-api`)], exposed: false, database: m.name,
    upstreams: referencedServices(m).flatMap(s => [
      { env: referenceUrlVariable(s), component: `${s}-api`, port: 3000 },
      // Reference checks over gRPC (ADR 0046): egress to the target's gRPC port, which admits labelled clients only.
      ...(grpcReferences(m) ? [{ env: referenceGrpcVariable(s), component: `${s}-api`, port: 50051, grpc: true }] : []),
    ]),
  }));
  const gateway: KubeComponent = {
    name: 'gateway',
    role: 'gateway',
    image: `${g.name}/gateway`,
    dockerfile: 'apps/gateway/Dockerfile.generated',
    context: '.',
    port: 8080,
    live: '/healthz',
    ready: '/healthz',
    uid: 101,
    // nginx resolves upstream names per request through the cluster DNS (variables in proxy_pass, ADR 0028).
    env: { GATEWAY_RESOLVER: 'kube-dns.kube-system.svc.cluster.local' },
    secretKeys: [],
    callers: [],
    upstreams: [
      ...services.map(m => ({ env: upstreamVariable(m.name), component: `${m.name}-api`, port: 3000 })),
      ...(g.composer ? [{ env: upstreamVariable(COMPOSER_NAME), component: COMPOSER_NAME, port: COMPOSER_PORT }] : []),
    ],
    exposed: true,
    memory: '128Mi',
    cpu: '50m',
  };
  const management = g.composer?.management === true;
  // The composer (ADR 0046): called by the gateway only, calls the services it composes and the identity provider.
  const composer: KubeComponent | undefined = g.composer ? {
    name: COMPOSER_NAME,
    role: 'composer',
    image: `${g.name}/composer`,
    dockerfile: 'apps/composer/Dockerfile.generated',
    context: '.',
    port: COMPOSER_PORT,
    live: '/healthz',
    ready: '/healthz',
    uid: 1000,
    env: {
      NODE_ENV: 'production',
      PORT: String(COMPOSER_PORT),
      // Ingress controller and gateway: with fewer trusted hops every caller would share the ingress address and its limit.
      TRUST_PROXY: '2',
      // Plain HTTP to the services inside the namespace, where NetworkPolicies apply.
      COMPOSER_TLS_EXEMPT_PRIVATE_NETWORK: 'true',
      ...(management ? { DATABASE_SSL: 'true' } : {}),
    },
    secretKeys: ['OIDC_ISSUER_URL', 'COMPOSER_CLIENT_SECRET', ...(management ? ['DATABASE_URL', 'COMPOSER_ADMIN_CLIENT_SECRET'] : []), ...(g.composer.discover.length ? ['COMPOSER_DISCOVERY_CLIENT_SECRET'] : [])],
    ...(g.composer.discover.length ? { discover: g.composer.discover } : {}),
    // The gateway store (ADR 0059).
    ...(management ? { database: COMPOSER_NAME, migrateCommand: ['node', 'src/management/migrate.generated.mjs'] } : {}),
    callers: ['gateway'],
    // <SERVICE>_URL for each service it composes (set by the chart from upstreams, with the cluster DNS name).
    upstreams: g.composer.services.map(s => ({ env: composerUpstreamVariable(s), component: `${s}-api`, port: 3000 })),
    identityProvider: true,
    exposed: false,
    memory: '192Mi',
    cpu: '50m',
  } : undefined;
  const first = services[0]!;
  return {
    name: g.name,
    title: g.title,
    version: '1.0.0',
    secretsProvider: first.security.secretsProvider,
    topology: true,
    tier: first.dr.tier, rpo: first.dr.rpo, rto: first.dr.rto, rpoMinutes: first.dr.rpoMinutes, rtoMinutes: first.dr.rtoMinutes, backupCron: first.dr.backupCron, retentionDays: first.dr.retentionDays,
    ...(g.offers ? { gatewayAccess: g.offers.to } : {}),
    components: [gateway, ...(composer ? [composer] : []), ...apis],
    entry: 'gateway',
    smoke: { script: 'tests/generated/gateway/smoke.generated.sh', env: 'GATEWAY_URL' },
    sampleResource: firstResource(first),
    databases: [
      ...services.map(m => ({ name: m.name, component: `${m.name}-api`, initScript: `services/${m.name}/infrastructure/docker/postgres-init.generated.sh`, tenancy: m.tenancy.mode })),
      ...(management ? [{ name: COMPOSER_NAME, component: COMPOSER_NAME, initScript: 'infrastructure/docker/composer-db-init.generated.sh', tenancy: 'single' }] : []),
    ],
  };
}

/** Files of the Kubernetes deployment, keyed by path relative to the project root. */
export interface KubernetesFile { readonly path: string; readonly content: string; readonly executable?: boolean }
