/**
 * Capability registry: what each generation provider (per version) can do with an IR + config.
 *
 * Rule: nothing is `supported` until a generator for it exists and is tested. Since P2 the native NestJS generator
 * supports the reference backend (see nestRules); everything else is `planned` with the roadmap phase that delivers
 * it. External providers are recorded from their public documentation as `planned` (the adapter is not built yet)
 * or `unsupported` (the tool cannot do it). `unsupported` is an error; `planned` blocks `stackfoundry generate`.
 */
import type { ProjectConfig } from '../config/project-config.js';
import type { Diagnostic, SourceSpan } from './diagnostics.js';
import type { Field, FieldType, SchemaIR } from '../ir/schema.js';

export type CapabilityStatus = 'supported' | 'planned' | 'unsupported' | 'not-applicable';
export type Phase = 'P2' | 'P3' | 'P4' | 'P5' | 'P6';

export interface CapabilityRule {
  readonly status: CapabilityStatus;
  readonly phase?: Phase;
  readonly note?: string;
}

export interface ProviderVersion {
  /** `stackfoundry` for native providers (versioned with StackFoundry itself); otherwise the external tool's version line. */
  readonly version: string;
  /** True only once StackFoundry has run this exact version in CI. */
  readonly verified: boolean;
  readonly source: string;
  /** Keys are capability ids, `prefix.*` wildcards, or `*`. The most specific key wins. */
  readonly rules: Readonly<Record<string, CapabilityRule>>;
}

export interface ProviderEntry {
  readonly id: string;
  readonly kind: 'backend' | 'frontend';
  readonly title: string;
  readonly match: Readonly<Record<string, string>>;
  readonly versions: readonly ProviderVersion[];
}

const planned = (phase: Phase, note?: string): CapabilityRule => ({ status: 'planned', phase, ...(note ? { note } : {}) });
const unsupported = (note: string): CapabilityRule => ({ status: 'unsupported', note });
const notApplicable = (note: string): CapabilityRule => ({ status: 'not-applicable', note });

const JAVA_ONLY = notApplicable('JHipster/Java-specific option');
const SUPPORTED: CapabilityRule = { status: 'supported' };
/** What the NestJS generator (P2, generator-nest) produces and tests today; the rest stays `planned` with its phase. */
const nestRules: Record<string, CapabilityRule> = {
  '*': planned('P2'),
  'entity.crud': SUPPORTED, 'access.public': SUPPORTED, 'field.default': SUPPORTED, 'field.version': SUPPORTED,
  'type.*': SUPPORTED, 'type.list': SUPPORTED, 'type.enum': SUPPORTED,
  'relationship.*': SUPPORTED,
  'feature.readOnly': SUPPORTED, 'feature.filterable': SUPPORTED, 'feature.pagination': SUPPORTED,
  'feature.skipClient': notApplicable('API-only generation has no client'), 'feature.skipServer': planned('P4', 'client-only entities'),
  'auth.jwt': SUPPORTED, 'auth.keycloak': SUPPORTED, 'auth.oidc': SUPPORTED, 'auth.local': planned('P4', 'server sessions'),
  'tenancy.single': SUPPORTED, 'tenancy.shared': SUPPORTED, 'tenancy.schema': SUPPORTED, 'tenancy.database': SUPPORTED,
  'deployment.docker': SUPPORTED,
  // Full-stack mode (P4): the API side (account endpoints, built-in sign-in for jwt); the UI is the frontend provider's.
  'mode.fullstack': SUPPORTED,
  // @Document entities in MongoDB next to PostgreSQL, with nested object fields (P5, ADR 0044).
  'storage.document': SUPPORTED, 'persistence.mongodb': SUPPORTED, 'type.object': SUPPORTED,
  // @Embed entities nested in documents as an object or a list of objects (P5, ADR 0052).
  'entity.embedded': SUPPORTED,
  // Hybrid tenancy: a shared pool plus dedicated databases for chosen tenants (P5, ADR 0058).
  'tenancy.hybrid': SUPPORTED,
  // @Federated: reads across tenants in shared tenancy (P5, ADR 0053), broadcasts to many tenants in every tenancy (ADR 0073).
  'tenancy.federation': SUPPORTED, 'feature.federated': SUPPORTED,
  'integration.*': planned('P5'),
  // Full-text search through Elasticsearch, kept in sync by a queue table (P5, ADR 0034).
  'feature.searchable': SUPPORTED, 'integration.search.elasticsearch': SUPPORTED,
  // Response cache with per-tenant key namespaces (P4, ADR 0026).
  'integration.cache.redis': SUPPORTED, 'integration.cache.valkey': SUPPORTED,
  // Binary fields in an S3-compatible bucket with presigned downloads (P5, ADR 0050).
  'integration.storage.s3': SUPPORTED,
  // WSO2 API Manager apictl project from the contract (ADR 0057).
  'integration.apiManager.wso2': SUPPORTED,
  // Transactional outbox to NATS JetStream with SSE change streams and AsyncAPI (P5, ADR 0031).
  'integration.messaging.nats': SUPPORTED, 'integration.messaging.mqtt': SUPPORTED,
  // Read-only GraphQL over the entity services (P5, ADR 0036).
  // Read-only gRPC listener with stable field numbers (P5, ADR 0037).
  'api.graphql': SUPPORTED, 'api.grpc': SUPPORTED,
  // MessagePack next to JSON for request bodies and answers (P5, ADR 0075).
  'api.messagepack': SUPPORTED,
  // Clients that keep records on the device (P5, ADR 0077).
  offline: SUPPORTED,
  // Questions in plain language (P5, ADR 0076).
  'ai.anthropic': SUPPORTED, 'ai.openai-compatible': SUPPORTED,
  // Helm chart with Pod Security restricted and default-deny NetworkPolicies (P5, ADR 0029).
  'deployment.kubernetes': SUPPORTED,
  // AWS Lambda behind an API Gateway HTTP API (ADR 0054).
  'deployment.serverless.*': SUPPORTED,
  // Angular SDK package and Capacitor app origins for Ionic apps (ADR 0056).
  'mobile.ionic': SUPPORTED,
  // Gateway topologies (P5, ADRs 0027 and 0028): an nginx gateway and one NestJS project per service.
  'topology.gateway': SUPPORTED, 'topology.microservice': SUPPORTED,
  // go-duck entity features (P4, ADR 0025): generated and tested behaviour on NestJS.
  'feature.audited': SUPPORTED, 'feature.softDelete': SUPPORTED, 'feature.draftable': SUPPORTED,
  'feature.trackViews': SUPPORTED, 'feature.archiveStatus': SUPPORTED, 'feature.activeStatus': SUPPORTED,
  'feature.markedForDeletion': SUPPORTED, 'entity.tenancy': SUPPORTED,
  'feature.dto': JAVA_ONLY, 'feature.service': JAVA_ONLY,
  // Security baseline and PostgreSQL backup/restore ship with the first backend (P2); see docs/roadmap.md.
  'security.level.high': SUPPORTED, 'security.level.standard': SUPPORTED, 'security.encryptionAtRest': SUPPORTED,
  'security.auditLog': SUPPORTED, 'security.rateLimiting': SUPPORTED, 'security.secrets.env': SUPPORTED,
  // Kubernetes Secrets, or secret managers synced by the External Secrets Operator (ADR 0029).
  'security.secrets.kubernetes': SUPPORTED, 'security.secrets.vault': SUPPORTED, 'security.secrets.aws-secrets-manager': SUPPORTED,
  'security.secrets.gcp-secret-manager': SUPPORTED, 'security.secrets.azure-key-vault': SUPPORTED,
  'dr.backup.postgresql': SUPPORTED, 'dr.pointInTimeRecovery': SUPPORTED, 'dr.offsite': SUPPORTED, 'dr.immutable': SUPPORTED,
  'dr.restore': SUPPORTED, 'dr.restoreDrill': SUPPORTED, 'dr.runbooks': SUPPORTED,
  'dr.backup.mongodb': SUPPORTED, 'dr.standby.warm': SUPPORTED, 'dr.standby.hot': SUPPORTED, 'dr.tenantRestore': SUPPORTED,
};

/** What the Go generator (generator-go, ADR 0078) produces and tests: the core of the contract. */
const goRules: Record<string, CapabilityRule> = {
  '*': planned('P5'),
  'entity.crud': SUPPORTED, 'access.public': SUPPORTED, 'field.default': SUPPORTED, 'field.version': SUPPORTED,
  'type.*': SUPPORTED, 'relationship.*': SUPPORTED, 'storage.document': SUPPORTED, 'persistence.mongodb': SUPPORTED, 'entity.embedded': SUPPORTED,
  'feature.readOnly': SUPPORTED, 'feature.filterable': SUPPORTED, 'feature.pagination': SUPPORTED,
  'feature.audited': SUPPORTED, 'feature.softDelete': SUPPORTED, 'feature.draftable': SUPPORTED,
  'feature.trackViews': SUPPORTED, 'feature.archiveStatus': SUPPORTED, 'feature.activeStatus': SUPPORTED, 'feature.markedForDeletion': SUPPORTED,
  'feature.skipClient': notApplicable('API-only generation has no client'), 'feature.dto': JAVA_ONLY, 'feature.service': JAVA_ONLY,
  'auth.jwt': SUPPORTED, 'auth.keycloak': SUPPORTED, 'auth.oidc': SUPPORTED, 'auth.local': planned('P5', 'server sessions'),
  'tenancy.single': SUPPORTED, 'tenancy.shared': SUPPORTED, 'tenancy.schema': SUPPORTED, 'tenancy.database': SUPPORTED, 'tenancy.hybrid': SUPPORTED, 'entity.tenancy': SUPPORTED,
  'tenancy.federation': SUPPORTED, 'feature.federated': SUPPORTED,
  'integration.messaging.nats': SUPPORTED, 'integration.messaging.mqtt': SUPPORTED, 'api.graphql': SUPPORTED, 'api.grpc': SUPPORTED, 'api.messagepack': SUPPORTED,
  'ai.anthropic': SUPPORTED, 'ai.openai-compatible': SUPPORTED, 'offline': SUPPORTED,
  'integration.cache.redis': SUPPORTED, 'integration.cache.valkey': SUPPORTED, 'integration.storage.s3': SUPPORTED,
  'feature.searchable': SUPPORTED, 'integration.search.elasticsearch': SUPPORTED,
  'mode.fullstack': SUPPORTED,
  'topology.gateway': SUPPORTED, 'topology.microservice': SUPPORTED,
  'deployment.docker': SUPPORTED, 'deployment.kubernetes': SUPPORTED, 'deployment.serverless.*': SUPPORTED, 'integration.apiManager.wso2': SUPPORTED, 'mobile.ionic': SUPPORTED,
  'security.level.high': SUPPORTED, 'security.level.standard': SUPPORTED, 'security.encryptionAtRest': SUPPORTED,
  'security.auditLog': SUPPORTED, 'security.rateLimiting': SUPPORTED, 'security.secrets.env': SUPPORTED,
  'security.secrets.kubernetes': SUPPORTED, 'security.secrets.vault': SUPPORTED, 'security.secrets.aws-secrets-manager': SUPPORTED,
  'security.secrets.gcp-secret-manager': SUPPORTED, 'security.secrets.azure-key-vault': SUPPORTED,
  'dr.*': SUPPORTED,
};

/** What the Java generator (generator-java, ADR 0100) produces and tests: the core of the contract with one tenant. */
const javaRules: Record<string, CapabilityRule> = {
  '*': planned('P5'),
  'entity.crud': SUPPORTED, 'access.public': SUPPORTED, 'field.default': SUPPORTED, 'field.version': SUPPORTED,
  'type.*': SUPPORTED, 'relationship.*': SUPPORTED, 'storage.document': SUPPORTED, 'persistence.mongodb': SUPPORTED, 'entity.embedded': SUPPORTED,
  'feature.readOnly': SUPPORTED, 'feature.filterable': SUPPORTED, 'feature.pagination': SUPPORTED,
  'feature.audited': SUPPORTED, 'feature.softDelete': SUPPORTED, 'feature.draftable': SUPPORTED,
  'feature.trackViews': SUPPORTED, 'feature.archiveStatus': SUPPORTED, 'feature.activeStatus': SUPPORTED, 'feature.markedForDeletion': SUPPORTED,
  'feature.skipClient': notApplicable('API-only generation has no client'), 'feature.dto': JAVA_ONLY, 'feature.service': JAVA_ONLY,
  'auth.jwt': SUPPORTED, 'auth.keycloak': SUPPORTED, 'auth.oidc': SUPPORTED, 'auth.local': planned('P5', 'server sessions'),
  'entity.tenancy': SUPPORTED, 'tenancy.single': SUPPORTED, 'tenancy.shared': SUPPORTED, 'tenancy.schema': SUPPORTED, 'tenancy.database': SUPPORTED, 'tenancy.hybrid': SUPPORTED,
  'tenancy.federation': SUPPORTED, 'feature.federated': SUPPORTED,
  'integration.messaging.nats': SUPPORTED, 'integration.messaging.mqtt': SUPPORTED, 'api.graphql': SUPPORTED, 'api.grpc': SUPPORTED, 'api.messagepack': SUPPORTED,
  'integration.cache.redis': SUPPORTED, 'integration.cache.valkey': SUPPORTED, 'integration.storage.s3': SUPPORTED,
  'ai.anthropic': SUPPORTED, 'ai.openai-compatible': SUPPORTED, 'offline': SUPPORTED,
  'feature.searchable': SUPPORTED, 'integration.search.elasticsearch': SUPPORTED,
  'topology.gateway': SUPPORTED, 'topology.microservice': SUPPORTED,
  'deployment.docker': SUPPORTED, 'deployment.kubernetes': SUPPORTED, 'deployment.serverless.google-cloud-run': SUPPORTED, 'integration.apiManager.wso2': SUPPORTED, 'mobile.ionic': SUPPORTED,
  'security.level.high': SUPPORTED, 'security.level.standard': SUPPORTED, 'security.encryptionAtRest': SUPPORTED,
  'security.auditLog': SUPPORTED, 'security.rateLimiting': SUPPORTED, 'security.secrets.env': SUPPORTED,
  'security.secrets.kubernetes': SUPPORTED, 'security.secrets.vault': SUPPORTED, 'security.secrets.aws-secrets-manager': SUPPORTED,
  'security.secrets.gcp-secret-manager': SUPPORTED, 'security.secrets.azure-key-vault': SUPPORTED,
  'dr.*': SUPPORTED,
};

/** What the native Angular and React generators (P4) produce and test: the UI-facing capabilities. */
const angularRules: Record<string, CapabilityRule> = {
  '*': planned('P4'),
  'entity.crud': SUPPORTED, 'type.*': SUPPORTED, 'type.list': SUPPORTED, 'type.enum': SUPPORTED,
  'type.object': planned('P5', 'nested documents need MongoDB'),
  'relationship.*': SUPPORTED, 'feature.pagination': SUPPORTED,
  'feature.skipClient': planned('P4', 'entities without screens'),
  'auth.jwt': SUPPORTED, 'auth.keycloak': SUPPORTED, 'auth.oidc': SUPPORTED, 'auth.local': planned('P4', 'server sessions'),
  'mode.fullstack': SUPPORTED,
};

/** For external providers StackFoundry wraps the generated service with its own security and DR layer. */
const WRAPPED: Record<string, CapabilityRule> = {
  'security.*': planned('P5', 'StackFoundry hardening layer around the provider output'),
  'dr.*': planned('P5', 'StackFoundry backup/restore layer around the provider output'),
};

export const PROVIDERS: readonly ProviderEntry[] = Object.freeze([
  {
    id: 'native-nestjs', kind: 'backend', title: 'StackFoundry NestJS (reference backend)',
    match: { language: 'nodejs', framework: 'nestjs', provider: 'native' },
    // verified: the generated-app CI job builds, lints and tests a generated project against real PostgreSQL.
    versions: [{ version: 'stackfoundry', verified: true, source: 'packages/generators/nest (P2), CI job generated-app', rules: nestRules }],
  },
  {
    id: 'native-gin', kind: 'backend', title: 'StackFoundry Go (Gin)',
    match: { language: 'golang', framework: 'gin', provider: 'native' },
    // verified: the CI job generated-go builds, lints and tests a generated service and runs the conformance suites on it.
    versions: [{ version: 'stackfoundry', verified: true, source: 'packages/generators/go (P5), CI job generated-go', rules: goRules }],
  },
  {
    id: 'native-spring-boot', kind: 'backend', title: 'StackFoundry Java (Spring Boot)',
    match: { language: 'java', framework: 'spring-boot', provider: 'native' },
    // verified: the CI job generated-java builds, analyses and tests a generated service and runs the conformance suites on it.
    versions: [{ version: 'stackfoundry', verified: true, source: 'packages/generators/java (P5), CI job generated-java', rules: javaRules }],
  },
  ...([['python', 'fastapi', 'FastAPI']] as const).map(([language, framework, title]) => ({
    id: `native-${framework}`, kind: 'backend' as const, title: `StackFoundry ${title}`,
    match: { language, framework, provider: 'native' },
    versions: [{ version: 'stackfoundry', verified: false, source: 'docs/roadmap.md (ADR 0060)', rules: { '*': planned('P5'), 'feature.dto': JAVA_ONLY, 'feature.service': JAVA_ONLY } }],
  })),
  {
    id: 'go-duck', kind: 'backend', title: 'GO-DUCK (Go, Gin + Kratos)',
    match: { language: 'golang', framework: 'gin-kratos', provider: 'go-duck' },
    versions: [{
      version: '2.23.x', verified: false,
      source: 'go-duck-cli 2.23.1 README and parser/generators at commit bed41b1',
      rules: {
        '*': planned('P5', 'go-duck adapter'),
        ...WRAPPED,
        'tenancy.shared': unsupported('go-duck isolates tenants by database only'),
        'tenancy.schema': unsupported('go-duck isolates tenants by database only'),
        'tenancy.hybrid': unsupported('go-duck isolates tenants by database only'),
        'auth.jwt': unsupported('go-duck validates Keycloak-issued JWTs; it does not issue its own'),
        'auth.local': unsupported('go-duck has no server-side sessions'),
        'integration.messaging.kafka': unsupported('go-duck supports MQTT and NATS'),
        'feature.dto': JAVA_ONLY, 'feature.service': JAVA_ONLY,
        'feature.pagination': notApplicable('go-duck always paginates'),
        'feature.filterable': notApplicable('go-duck always enables filters'),
        'feature.skipClient': notApplicable('go-duck generates no UI'),
        'feature.skipServer': notApplicable('go-duck is a backend generator'),
      },
    }],
  },
  {
    id: 'jhipster', kind: 'backend', title: 'JHipster (Java, Spring Boot)',
    match: { language: 'java', framework: 'spring-boot', provider: 'jhipster' },
    versions: [{
      version: '8.x', verified: false, source: 'JHipster 8 JDL documentation',
      rules: {
        '*': planned('P5', 'JHipster adapter'),
        ...WRAPPED,
        'type.json': unsupported('JDL has no JSON field type'),
        'type.list': unsupported('JDL has no list fields'),
        'type.object': unsupported('JDL has no nested document fields'),
        'feature.audited': unsupported('no per-entity audit option in JDL'),
        'feature.federated': unsupported('no tenant federation'),
        'feature.draftable': unsupported('no draft/publish option'),
        'feature.softDelete': unsupported('no soft delete option'),
        'feature.trackViews': unsupported('no read receipts'),
        'feature.archiveStatus': unsupported('no archive flag option'),
        'feature.activeStatus': unsupported('no active flag option'),
        'access.public': unsupported('no per-entity public endpoints'),
        'tenancy.shared': unsupported('no built-in multi-tenancy'),
        'tenancy.schema': unsupported('no built-in multi-tenancy'),
        'tenancy.database': unsupported('no built-in multi-tenancy'),
        'tenancy.hybrid': unsupported('no built-in multi-tenancy'),
        'tenancy.federation': unsupported('no built-in multi-tenancy'),
        'entity.tenancy': unsupported('no built-in multi-tenancy'),
        'integration.messaging.nats': unsupported('JHipster offers Kafka and Pulsar'),
        'integration.messaging.mqtt': unsupported('JHipster offers Kafka and Pulsar'),
        'api.grpc': unsupported('no gRPC generation'),
        'api.graphql': unsupported('no GraphQL generation'),
        'api.messagepack': unsupported('no MessagePack generation'),
        offline: unsupported('no offline clients'),
        'ai.anthropic': unsupported('no questions in plain language'),
        'ai.openai-compatible': unsupported('no questions in plain language'),
      },
    }],
  },
  {
    id: 'native-angular', kind: 'frontend', title: 'StackFoundry Angular',
    match: { framework: 'angular', provider: 'native' },
    // verified: the generated-app CI job builds and unit-tests the web app and runs the browser E2E tests against it.
    versions: [{ version: 'stackfoundry', verified: true, source: 'packages/generators/angular (P4), CI job generated-app', rules: angularRules }],
  },
  {
    id: 'native-react', kind: 'frontend', title: 'StackFoundry React (Vite)',
    match: { framework: 'react', provider: 'native' },
    // verified: the generated-app CI job builds and unit-tests the React app and runs the same browser E2E tests.
    versions: [{ version: 'stackfoundry', verified: true, source: 'packages/generators/react (P4), CI job generated-app', rules: angularRules }],
  },
  {
    id: 'native-nextjs', kind: 'frontend', title: 'StackFoundry Next.js',
    match: { framework: 'nextjs', provider: 'native' },
    // verified: the generated-app CI job builds the Next.js app, unit-tests it and runs the same browser E2E tests.
    versions: [{ version: 'stackfoundry', verified: true, source: 'packages/generators/react (P4, Next.js target), CI job generated-app', rules: angularRules }],
  },
  {
    id: 'crudforge', kind: 'frontend', title: 'CRUDForge (Angular)',
    match: { framework: 'angular', provider: 'crudforge' },
    versions: [{ version: 'unpinned', verified: false, source: 'ADR 0005; CLI version and licence not yet verified', rules: { '*': planned('P4', 'CRUDForge adapter') } }],
  },
]);

export interface Requirement {
  readonly capability: string;
  readonly reason: string;
  readonly span?: SourceSpan;
}

export interface CapabilityFinding {
  readonly provider: string;
  readonly version: string;
  readonly verified: boolean;
  readonly capability: string;
  readonly status: CapabilityStatus;
  readonly phase?: Phase;
  readonly note?: string;
  readonly reasons: readonly string[];
}

export interface CapabilityReport {
  readonly providers: readonly { readonly id: string; readonly kind: string; readonly version: string; readonly verified: boolean }[];
  readonly findings: readonly CapabilityFinding[];
  readonly diagnostics: readonly Diagnostic[];
  /** True when every requirement is `supported` by a verified provider, i.e. `stackfoundry generate` can run. */
  readonly generationReady: boolean;
}

export function ruleFor(version: ProviderVersion, capability: string): CapabilityRule {
  const rules = version.rules;
  if (rules[capability]) return rules[capability];
  const parts = capability.split('.');
  for (let n = parts.length - 1; n > 0; n--) {
    const key = `${parts.slice(0, n).join('.')}.*`;
    if (rules[key]) return rules[key];
  }
  return rules['*'] ?? { status: 'unsupported', note: 'not in the capability registry' };
}

/** Every capability the schema and config ask for, with the first place that asks for it. */
export function requiredCapabilities(ir: SchemaIR, config: ProjectConfig): Requirement[] {
  const out = new Map<string, Requirement>();
  const need = (capability: string, reason: string, span?: SourceSpan) => {
    if (!out.has(capability)) out.set(capability, { capability, reason, ...(span ? { span } : {}) });
  };
  const visitType = (t: FieldType, where: string, span?: SourceSpan) => {
    if (t.kind === 'scalar') need(`type.${t.scalar}`, where, span);
    else if (t.kind === 'enum') need('type.enum', where, span);
    else if (t.kind === 'list') { need('type.list', where, span); visitType(t.element, where, span); }
    else { need('type.object', where, span); for (const f of t.fields) visitField(f, where); }
  };
  const visitField = (f: Field, entity: string) => {
    const where = `${entity}.${f.name}`;
    visitType(f.type, where, f.span);
    if (f.default) need('field.default', where, f.span);
    if (f.version) need('field.version', where, f.span);
  };
  for (const e of ir.entities) {
    need('entity.crud', e.name, e.span);
    if (e.storage === 'document') need('storage.document', e.name, e.span);
    if (e.embedded) need('entity.embedded', e.name, e.span);
    if (e.tenancy !== 'inherit') need('entity.tenancy', e.name, e.span);
    if (e.publicActions.length) need('access.public', e.name, e.span);
    for (const [k, v] of Object.entries(e.features)) if (v !== undefined && v !== false) need(`feature.${k}`, e.name, e.span);
    for (const f of e.fields) visitField(f, e.name);
  }
  for (const r of ir.relationships) need(`relationship.${r.kind}`, `${r.from.entity} -> ${r.to.entity}`, r.span);
  for (const a of ir.applications ?? []) if (a.type !== 'monolith') need(`topology.${a.type}`, `application ${a.name}`, a.span);
  for (const e of ir.entities) if (e.service && !ir.applications?.length) need('topology.microservice', `microservice ${e.name} with ${e.service}`, e.span);
  for (const d of ir.deployments ?? []) need(d.type === 'kubernetes' ? 'deployment.kubernetes' : 'deployment.docker', `deployment ${d.type}`, d.span);
  need(`auth.${config.auth.mode}`, 'config auth.mode');
  need(`tenancy.${config.tenancy.mode}`, 'config tenancy.mode');
  if (config.tenancy.federation) need('tenancy.federation', 'config tenancy.federation');
  if (config.persistence.document) need('persistence.mongodb', 'config persistence.document');
  for (const [k, v] of Object.entries(config.integrations)) if (v) need(`integration.${k}.${v}`, `config integrations.${k}`);
  if (config.api.graphql) need('api.graphql', 'config api.graphql');
  if (config.api.grpc) need('api.grpc', 'config api.grpc');
  if (config.api.messagepack) need('api.messagepack', 'config api.messagepack');
  if (config.offline) need('offline', 'config offline');
  if (config.ai) need(`ai.${config.ai.provider}`, 'config ai.provider');
  if (config.deployment.docker) need('deployment.docker', 'config deployment.docker');
  if (config.deployment.kubernetes) need('deployment.kubernetes', 'config deployment.kubernetes');
  if (config.deployment.serverless) need(`deployment.serverless.${config.deployment.serverless}`, 'config deployment.serverless');
  if (config.mobile) need(`mobile.${config.mobile.framework}`, 'config mobile.framework');
  if (config.mode === 'fullstack') need('mode.fullstack', 'config mode');
  // Security baseline and disaster recovery apply to every generated application (ADR 0013).
  need(`security.level.${config.security.level}`, 'config security.level');
  if (config.security.encryptionAtRest) need('security.encryptionAtRest', 'config security.encryptionAtRest');
  if (config.security.auditLog) need('security.auditLog', 'config security.auditLog');
  if (config.security.rateLimiting) need('security.rateLimiting', 'config security.rateLimiting');
  need(`security.secrets.${config.security.secrets.provider}`, 'config security.secrets.provider');
  const dr = config.disasterRecovery;
  need(`dr.backup.${config.persistence.relational}`, 'disaster recovery (relational store)');
  if (config.persistence.document) need(`dr.backup.${config.persistence.document}`, 'disaster recovery (document store)');
  if (dr.backups.pointInTimeRecovery) need('dr.pointInTimeRecovery', 'config disasterRecovery.backups.pointInTimeRecovery');
  if (dr.backups.offsite) need('dr.offsite', 'config disasterRecovery.backups.offsite');
  if (dr.backups.immutable) need('dr.immutable', 'config disasterRecovery.backups.immutable');
  need('dr.restore', 'disaster recovery (restore tooling)');
  need('dr.restoreDrill', 'config disasterRecovery.restoreDrill');
  need('dr.runbooks', 'disaster recovery (runbooks)');
  if (dr.standby !== 'none') need(`dr.standby.${dr.standby}`, 'config disasterRecovery.standby');
  if (ir.entities.some(e => e.tenancy === 'tenant') || config.tenancy.mode !== 'single') need('dr.tenantRestore', 'multi-tenancy (per-tenant restore)');
  return [...out.values()].sort((a, b) => (a.capability < b.capability ? -1 : a.capability > b.capability ? 1 : 0));
}

function findProvider(kind: 'backend' | 'frontend', selection: Readonly<Record<string, unknown>>): ProviderEntry | undefined {
  return PROVIDERS.find(p => p.kind === kind && Object.entries(p.match).every(([k, v]) => selection[k] === v));
}

/** Check a compiled schema against the providers selected in the config. */
export function checkCapabilities(ir: SchemaIR, config: ProjectConfig): CapabilityReport {
  const diagnostics: Diagnostic[] = [];
  const findings: CapabilityFinding[] = [];
  const providers: { id: string; kind: string; version: string; verified: boolean }[] = [];

  // Schema/config consistency: the schema may not use what the project has not enabled.
  const anySpan = (pred: (e: SchemaIR['entities'][number]) => boolean) => ir.entities.find(pred);
  const consistency: [boolean, string, SchemaIR['entities'][number] | undefined][] = [
    [!config.persistence.document, 'Document entities need `persistence.document: mongodb` in the config.', anySpan(e => e.storage === 'document')],
    [!config.integrations.search, '@Searchable entities need `integrations.search: elasticsearch` in the config.', anySpan(e => e.features.searchable === true)],
    [!config.tenancy.federation, '@Federated entities need `tenancy.federation: true` in the config.', anySpan(e => e.features.federated === true)],
    [config.tenancy.mode === 'single', 'Entities with @tenancy need a multi-tenant `tenancy.mode` in the config.', anySpan(e => e.tenancy !== 'inherit')],
  ];
  for (const [condition, message, entity] of consistency) {
    if (condition && entity) diagnostics.push({ code: 'NK5103', severity: 'error', message: `${message} ('${entity.name}')`, ...(entity.span ? { span: entity.span } : {}) });
  }

  const requirements = requiredCapabilities(ir, config);
  const selections: ['backend' | 'frontend', Readonly<Record<string, unknown>>][] = [['backend', config.backend]];
  if (config.frontend) selections.push(['frontend', config.frontend]);
  for (const [kind, selection] of selections) {
    const provider = findProvider(kind, selection);
    if (!provider) {
      diagnostics.push({ code: 'NK5101', severity: 'error', message: `No ${kind} provider is registered for ${Object.values(selection).join('/')}.` });
      continue;
    }
    const wanted = typeof selection.version === 'string' ? selection.version : undefined;
    const version = wanted === undefined ? provider.versions[provider.versions.length - 1]! : provider.versions.find(v => versionMatches(v.version, wanted));
    if (!version) {
      diagnostics.push({ code: 'NK5102', severity: 'error', message: `${provider.title} version ${wanted} is not in the capability registry; known: ${provider.versions.map(v => v.version).join(', ')}.` });
      continue;
    }
    providers.push({ id: provider.id, kind, version: version.version, verified: version.verified });
    const relevant = kind === 'frontend' ? requirements.filter(r => FRONTEND_PREFIXES.some(p => r.capability.startsWith(p))) : requirements;
    const grouped = new Map<string, Requirement[]>();
    for (const r of relevant) grouped.set(r.capability, [...(grouped.get(r.capability) ?? []), r]);
    for (const [capability, reqs] of grouped) {
      const rule = ruleFor(version, capability);
      findings.push({
        provider: provider.id, version: version.version, verified: version.verified, capability, status: rule.status,
        ...(rule.phase ? { phase: rule.phase } : {}), ...(rule.note ? { note: rule.note } : {}), reasons: reqs.map(r => r.reason),
      });
      const first = reqs[0]!;
      if (rule.status === 'unsupported') {
        diagnostics.push({ code: 'NK5101', severity: 'error', message: `${provider.title} cannot provide '${capability}' (needed by ${first.reason})${rule.note ? `: ${rule.note}` : ''}.`, ...(first.span ? { span: first.span } : {}) });
      } else if (rule.status === 'not-applicable') {
        diagnostics.push({ code: 'NK5104', severity: 'warning', message: `'${capability}' has no effect with ${provider.title}${rule.note ? ` (${rule.note})` : ''}.`, ...(first.span ? { span: first.span } : {}) });
      }
    }
  }
  return {
    providers,
    findings,
    diagnostics,
    generationReady: diagnostics.every(d => d.severity !== 'error') && findings.every(f => f.status === 'supported' || f.status === 'not-applicable') && providers.every(p => p.verified),
  };
}

/** Frontend providers only care about the UI-facing part of the schema. */
const FRONTEND_PREFIXES = ['type.', 'entity.crud', 'relationship.', 'auth.', 'mode.', 'feature.pagination', 'feature.skipClient'];

function versionMatches(pattern: string, wanted: string): boolean {
  const p = pattern.split('.');
  const w = wanted.split('.');
  for (let i = 0; i < Math.min(p.length, w.length); i++) {
    if (p[i] === 'x' || w[i] === 'x') return true;
    if (p[i] !== w[i]) return false;
  }
  return true;
}
