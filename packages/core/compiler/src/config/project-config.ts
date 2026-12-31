/**
 * Versioned project configuration (`stackfoundry.config.yaml`, also `.yml` or `.json`).
 * Strict: unknown keys are errors, so a typo never silently falls back to a default.
 * Secrets never belong here; credentials are referenced at runtime through the environment.
 */
import { AUTH_PROFILES, BACKEND_PROFILES, FRONTEND_TARGETS } from '@teamcodeme/stackfoundry-generator-core';
import { LineCounter, isNode, parseDocument, type Document } from 'yaml';
import { z } from 'zod';
import type { Diagnostic, SourceSpan } from '../validator/diagnostics.js';

export const CONFIG_FILE_NAMES = Object.freeze(['stackfoundry.config.yaml', 'stackfoundry.config.yml', 'stackfoundry.config.json'] as const);
export const MAX_CONFIG_LENGTH = 262_144;

const backendLanguages = [...new Set(BACKEND_PROFILES.map(p => p.language))] as [string, ...string[]];
const backendFrameworks = [...new Set(BACKEND_PROFILES.map(p => p.framework))] as [string, ...string[]];
const backendProviders = [...new Set(BACKEND_PROFILES.map(p => p.provider))] as [string, ...string[]];
const authModes = AUTH_PROFILES.map(p => p.mode) as unknown as [string, ...string[]];
const version = z.string().regex(/^\d+(\.(\d+|x))?(\.(\d+|x))?$/, 'expected a version such as 2.23.1, 2.23.x or 8');

const NamespaceSchema = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, 'expected the name of a Kubernetes namespace, such as shop');

export const BackendConfigSchema = z.strictObject({
  language: z.enum(backendLanguages),
  framework: z.enum(backendFrameworks),
  provider: z.enum(backendProviders),
  /** Provider version (external providers only); must be listed in the capability registry. */
  version: version.optional(),
});

export const FrontendConfigSchema = z.strictObject({
  framework: z.enum(FRONTEND_TARGETS as unknown as [string, ...string[]]),
  provider: z.enum(['native', 'crudforge']).default('native'),
  version: version.optional(),
});

/** Duration such as 5m, 1h, 24h or 7d. */
const duration = z.string().regex(/^[1-9]\d*(m|h|d)$/, 'expected a duration such as 15m, 4h or 1d');
export function durationMinutes(d: string): number {
  const n = Number(d.slice(0, -1));
  return d.endsWith('m') ? n : d.endsWith('h') ? n * 60 : n * 1440;
}

/** Recovery targets per tier (ADR 0013). Overrides may only tighten them. */
export const DR_TIERS = Object.freeze({
  critical: { rpo: '5m', rto: '30m' },
  standard: { rpo: '1h', rto: '4h' },
  basic: { rpo: '24h', rto: '24h' },
} as const);

/** A role name as it appears in tokens or tenant memberships (ROLE_EDITOR, editor, app:auditor). */
const roleName = z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/, 'expected a role name such as ROLE_EDITOR');
const roleList = z.array(roleName).min(1).max(32);

/**
 * Access policy for one entity (ADR 0021). Every key is optional; what is left out keeps the generated default
 * (read: ROLE_USER and ROLE_ADMIN, writes: ROLE_ADMIN). The generator checks entity, field and role references.
 */
export const EntityPolicyConfigSchema = z.strictObject({
  /** RBAC: roles that may perform the action. Replaces the default roles for that action. */
  read: roleList.optional(),
  create: roleList.optional(),
  update: roleList.optional(),
  delete: roleList.optional(),
  /** ABAC row policy. `owner`: callers see and change only the records they created; `rowsBypass` roles see all. */
  rows: z.enum(['all', 'owner']).optional(),
  /** Roles that are not limited by the row policy (default ROLE_ADMIN). */
  rowsBypass: z.array(roleName).max(32).optional(),
  /**
   * Field policies: who may see (read) and set (write) a field. Others never receive it, and their writes to it are ignored.
   * `personal: true` marks personal data, which POST /<resource>/<id>/anonymize removes (ADR 0069).
   */
  fields: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), z.strictObject({ read: roleList.optional(), write: roleList.optional(), personal: z.boolean().optional() })).optional(),
});

/**
 * High security is the default for every generated application (ADR 0013). Weakening any control needs
 * `level: standard` and an explicit `acceptReducedSecurity: true`, so it is always a visible, reviewed decision.
 */
export const SecurityConfigSchema = z.strictObject({
  level: z.enum(['high', 'standard']).default('high'),
  acceptReducedSecurity: z.boolean().default(false),
  encryptionAtRest: z.boolean().default(true),
  auditLog: z.boolean().default(true),
  rateLimiting: z.boolean().default(true),
  /** Rules an administrator can make while the application runs (ADR 0072): who may do what, on top of the policies. */
  accessRules: z.boolean().default(false),
  /** Where runtime secrets come from. Never the config file, never the repository. */
  secrets: z.strictObject({
    provider: z.enum(['env', 'kubernetes', 'vault', 'aws-secrets-manager', 'gcp-secret-manager', 'azure-key-vault']).default('env'),
  }).default({ provider: 'env' }),
  /** Explicit browser origins allowed by CORS; wildcards are refused. Empty = same origin only. */
  cors: z.strictObject({ origins: z.array(z.url({ protocol: /^https?$/ })).default([]) }).default({ origins: [] }),
  /** Access policies per entity name (ADR 0021). Deny by default still holds: policies only name who is allowed. */
  policies: z.record(z.string().regex(/^[A-Z][A-Za-z0-9_]{0,63}$/, 'expected an entity name'), EntityPolicyConfigSchema).optional(),
});

/**
 * Every generated application gets a disaster recovery plan (ADR 0013): encrypted backups, restore tooling,
 * RPO/RTO targets, scheduled restore drills and runbooks. It cannot be switched off.
 */
export const DisasterRecoveryConfigSchema = z.strictObject({
  tier: z.enum(['critical', 'standard', 'basic']).default('standard'),
  /** Maximum tolerated data loss. Defaults to the tier target; may only be tighter. */
  rpo: duration.optional(),
  /** Maximum tolerated downtime. Defaults to the tier target; may only be tighter. */
  rto: duration.optional(),
  backups: z.strictObject({
    retentionDays: z.number().int().min(7).max(3650).default(30),
    encrypted: z.literal(true).default(true),
    pointInTimeRecovery: z.boolean().default(true),
    offsite: z.boolean().default(true),
    immutable: z.boolean().default(true),
  }).default({ retentionDays: 30, encrypted: true, pointInTimeRecovery: true, offsite: true, immutable: true }),
  restoreDrill: z.enum(['weekly', 'monthly', 'quarterly']).default('monthly'),
  standby: z.enum(['none', 'warm', 'hot']).default('none'),
});

export const ProjectConfigSchema = z.strictObject({
  configVersion: z.literal(1),
  project: z.strictObject({
    name: z.string().regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'use lower-case kebab-case, e.g. my-shop'),
    description: z.string().max(500).optional(),
  }),
  /** Schema files or directories, relative to the config file. Directories contribute *.jdl and *.gdl files. */
  schema: z.array(z.string().min(1)).min(1).default(['domain']),
  mode: z.enum(['api', 'fullstack']).default('api'),
  backend: BackendConfigSchema.default({ language: 'nodejs', framework: 'nestjs', provider: 'native' }),
  frontend: FrontendConfigSchema.optional(),
  auth: z.strictObject({ mode: z.enum(authModes) }).default({ mode: 'jwt' }),
  tenancy: z.strictObject({
    mode: z.enum(['single', 'shared', 'schema', 'database', 'hybrid']).default('single'),
    /** Explicit opt-in to cross-tenant federation for entities marked @Federated (ADR 0006). */
    federation: z.boolean().default(false),
  }).default({ mode: 'single', federation: false }),
  persistence: z.strictObject({
    relational: z.enum(['postgresql']).default('postgresql'),
    document: z.enum(['mongodb']).optional(),
  }).default({ relational: 'postgresql' }),
  integrations: z.strictObject({
    search: z.enum(['elasticsearch']).optional(),
    cache: z.enum(['redis', 'valkey']).optional(),
    messaging: z.enum(['nats', 'mqtt', 'kafka']).optional(),
    // Binary fields in an S3-compatible bucket (AWS S3, MinIO, GCS XML API), ADR 0050.
    storage: z.enum(['s3']).optional(),
    // An apictl project for WSO2 API Manager built from the contract (ADR 0057).
    apiManager: z.enum(['wso2']).optional(),
  }).default({}),
  api: z.strictObject({
    rest: z.literal(true).default(true),
    graphql: z.boolean().default(false),
    grpc: z.boolean().default(false),
    // MessagePack next to JSON for request bodies and answers (ADR 0075).
    messagepack: z.boolean().default(false),
  }).default({ rest: true, graphql: false, grpc: false, messagepack: false }),
  /**
   * Questions in plain language at POST /api/ask (ADR 0076): a model picks one read request of the API, which runs with
   * the permissions of the caller. anthropic: the Claude API. openai-compatible: any server with the OpenAI chat
   * completions API and JSON schemas (OpenAI, Ollama, vLLM and others).
   */
  ai: z.strictObject({ provider: z.enum(['anthropic', 'openai-compatible']) }).optional(),
  /**
   * Clients that keep records on the device and work without a connection (ADR 0077): GET /api/sync, writes that can be
   * repeated, and the offline client of the SDK. `all`, or the names of the entities a device may keep.
   */
  offline: z.strictObject({ entities: z.union([z.literal('all'), z.array(z.string().regex(/^[A-Z][A-Za-z0-9_]{0,63}$/, 'expected an entity name')).min(1)]) }).optional(),
  // Prometheus metrics on a separate port, with alert rules for the API and its recovery signals (ADR 0032).
  observability: z.strictObject({
    metrics: z.boolean().default(true),
    // OpenTelemetry traces over OTLP/HTTP (ADR 0033), off by default: spans leave the process only when enabled.
    tracing: z.boolean().default(false),
    // Usage metering (ADR 0055): request counts per hour, tenant, caller and route, readable by administrators.
    metering: z.boolean().default(false),
  }).default({ metrics: true, tracing: false, metering: false }),
  /** Scheduled jobs (ADR 0071): written in apps/api/src/jobs/jobs.ts, each time runs once over all replicas. */
  jobs: z.boolean().default(false),
  /**
   * Gateway topologies: management (ADR 0059) adds an API to make, copy, open, close and version APIs and their
   * Keycloak clients while the gateway runs. exclude: entities those APIs may never read.
   * Kubernetes (ADR 0068): discover names the namespaces where the gateway looks for services of other projects;
   * discoverableBy names the namespaces whose gateway may find and call the services of this one.
   */
  gateway: z.strictObject({
    management: z.boolean().default(false),
    exclude: z.array(z.string().min(1).max(128)).max(200).default([]),
    discover: z.array(NamespaceSchema).max(50).default([]),
    discoverableBy: z.array(NamespaceSchema).max(50).default([]),
  }).default({ management: false, exclude: [], discover: [], discoverableBy: [] }),
  /**
   * Mobile apps (ADR 0056). ionic: an Angular SDK package (packages/sdk-angular) for Ionic/Capacitor apps, and the
   * Capacitor app origins (capacitor://localhost, https://localhost) in the CORS allow-list. Sign-in is OIDC with PKCE.
   */
  mobile: z.strictObject({ framework: z.enum(['ionic']) }).optional(),
  deployment: z.strictObject({
    docker: z.boolean().default(true),
    kubernetes: z.boolean().default(false),
    // AWS Lambda behind an API Gateway HTTP API (ADR 0054): a handler, an AWS SAM template and a packaging script.
    serverless: z.enum(['aws-lambda', 'google-cloud-run']).optional(),
  }).default({ docker: true, kubernetes: false }),
  security: SecurityConfigSchema.default({
    level: 'high', acceptReducedSecurity: false, encryptionAtRest: true, auditLog: true, rateLimiting: true, accessRules: false, secrets: { provider: 'env' }, cors: { origins: [] },
  }),
  disasterRecovery: DisasterRecoveryConfigSchema.default({
    tier: 'standard', backups: { retentionDays: 30, encrypted: true, pointInTimeRecovery: true, offsite: true, immutable: true }, restoreDrill: 'monthly', standby: 'none',
  }),
}).superRefine((c, ctx) => {
  const b = c.backend;
  if (!BACKEND_PROFILES.some(p => p.language === b.language && p.framework === b.framework && p.provider === b.provider)) {
    ctx.addIssue({ code: 'custom', path: ['backend'], message: `unsupported backend combination ${b.language}/${b.framework}/${b.provider}; supported: ${BACKEND_PROFILES.map(p => `${p.language}/${p.framework}/${p.provider}`).join(', ')}` });
  }
  if (b.provider === 'native' && b.version !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['backend', 'version'], message: 'native providers are versioned with StackFoundry; remove version' });
  }
  if (c.mode === 'api' && c.frontend) ctx.addIssue({ code: 'custom', path: ['frontend'], message: 'API-only mode does not take a frontend; set mode: fullstack' });
  if (c.integrations.storage && c.tenancy.mode !== 'single' && c.tenancy.mode !== 'shared') ctx.addIssue({ code: 'custom', path: ['integrations', 'storage'], message: 'object storage (ADR 0050) supports tenancy single and shared for now' });
  if (c.integrations.storage && c.deployment.kubernetes) ctx.addIssue({ code: 'custom', path: ['integrations', 'storage'], message: 'object storage (ADR 0050) is wired for Docker Compose for now; the Helm chart does not pass the STORAGE_* settings yet' });
  if (c.integrations.storage && c.mode === 'fullstack') ctx.addIssue({ code: 'custom', path: ['integrations', 'storage'], message: 'object storage (ADR 0050) supports mode: api for now; the web apps do not upload files yet' });
  if (c.mode === 'fullstack' && !c.frontend) ctx.addIssue({ code: 'custom', path: ['mode'], message: 'fullstack mode needs a frontend' });
  if (c.frontend?.provider === 'crudforge' && c.frontend.framework !== 'angular') {
    ctx.addIssue({ code: 'custom', path: ['frontend', 'provider'], message: 'CRUDForge is an Angular-only provider' });
  }
  if (c.frontend?.provider === 'native' && c.frontend.version !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['frontend', 'version'], message: 'native providers are versioned with StackFoundry; remove version' });
  }
  const sec = c.security;
  const weakened = (['encryptionAtRest', 'auditLog', 'rateLimiting'] as const).filter(k => !sec[k]);
  if (sec.level === 'high' && weakened.length) {
    ctx.addIssue({ code: 'custom', path: ['security', weakened[0]!], message: `high security requires ${weakened.join(', ')}; to weaken it set security.level: standard and security.acceptReducedSecurity: true` });
  }
  if (sec.accessRules && !sec.auditLog) {
    ctx.addIssue({ code: 'custom', path: ['security', 'accessRules'], message: 'access rules (ADR 0072) change who may do what while the application runs, so they need the audit log; set security.auditLog: true' });
  }
  if (sec.level === 'standard' && !sec.acceptReducedSecurity) {
    ctx.addIssue({ code: 'custom', path: ['security', 'level'], message: 'security.level: standard needs security.acceptReducedSecurity: true (high is the default)' });
  }
  if (c.gateway.management && c.auth.mode !== 'keycloak') {
    ctx.addIssue({ code: 'custom', path: ['gateway', 'management'], message: 'the managed gateway (ADR 0059) makes API clients in Keycloak; set auth.mode: keycloak' });
  }
  if (c.gateway.discover.length && !c.gateway.management) {
    ctx.addIssue({ code: 'custom', path: ['gateway', 'discover'], message: 'finding services (ADR 0068) is for the managed gateway; set gateway.management: true' });
  }
  for (const key of ['discover', 'discoverableBy'] as const) {
    if (!c.gateway[key].length) continue;
    if (!c.deployment.kubernetes) ctx.addIssue({ code: 'custom', path: ['gateway', key], message: 'services are found in Kubernetes (ADR 0068); set deployment.kubernetes: true' });
    if (c.auth.mode !== 'keycloak') ctx.addIssue({ code: 'custom', path: ['gateway', key], message: 'a gateway reads services of other projects with a Keycloak account (ADR 0068); set auth.mode: keycloak' });
  }
  if (c.mobile && c.auth.mode !== 'keycloak' && c.auth.mode !== 'oidc') {
    ctx.addIssue({ code: 'custom', path: ['mobile'], message: 'mobile apps (ADR 0056) sign in with OIDC and PKCE in the system browser; set auth.mode to keycloak or oidc (the built-in refresh cookie does not reach an app webview)' });
  }
  if (c.deployment.serverless === 'aws-lambda') {
    const why = (path: string[], message: string) => ctx.addIssue({ code: 'custom', path, message: `serverless (ADR 0054): ${message}` });
    if (c.mode !== 'api') why(['deployment', 'serverless'], 'supports mode: api; the web apps need a static host');
    if (c.deployment.kubernetes) why(['deployment', 'serverless'], 'choose either deployment.kubernetes or deployment.serverless');
    if (c.integrations.messaging) why(['integrations', 'messaging'], 'the outbox relay and event consumers need a long-running process');
    if (c.integrations.search) why(['integrations', 'search'], 'the search indexer needs a long-running process');
    if (c.integrations.cache) why(['integrations', 'cache'], 'the response cache is not wired for Lambda yet');
    if (c.observability.metering) why(['observability', 'metering'], 'usage counts are batched in memory and would be lost when an instance is frozen');
    if (c.jobs) why(['jobs'], 'a job may run longer than a request to Lambda; use Amazon EventBridge with a function of its own');
    if (c.api.grpc) why(['api', 'grpc'], 'API Gateway HTTP APIs carry HTTP/1.1 and HTTP/2 requests to Lambda, not gRPC listeners');
    if (c.persistence.document) why(['persistence', 'document'], 'document entities are not wired for Lambda yet');
    if (c.tenancy.mode === 'database' || c.tenancy.mode === 'hybrid') why(['tenancy', 'mode'], 'one connection pool per tenant database does not fit short-lived instances');
    if (sec.secrets.provider !== 'env' && sec.secrets.provider !== 'aws-secrets-manager') why(['security', 'secrets', 'provider'], 'secrets come from AWS Secrets Manager (aws-secrets-manager) or env');
    if (sec.level === 'high' && sec.secrets.provider !== 'aws-secrets-manager') why(['security', 'secrets', 'provider'], 'high security on Lambda needs security.secrets.provider: aws-secrets-manager');
  }
  if (c.deployment.serverless === 'google-cloud-run') {
    const why = (path: string[], message: string) => ctx.addIssue({ code: 'custom', path, message: `serverless (ADR 0067): ${message}` });
    if (c.mode !== 'api') why(['deployment', 'serverless'], 'supports mode: api; the web apps need a static host');
    if (c.deployment.kubernetes) why(['deployment', 'serverless'], 'choose either deployment.kubernetes or deployment.serverless');
    if (c.api.grpc) why(['api', 'grpc'], 'Cloud Run opens one port, and the API needs it for HTTP');
    if (c.tenancy.mode === 'database' || c.tenancy.mode === 'hybrid') why(['tenancy', 'mode'], 'one connection pool per tenant database does not fit instances that come and go');
    if (sec.secrets.provider !== 'gcp-secret-manager') why(['security', 'secrets', 'provider'], 'the service reads its secrets from Google Secret Manager; set security.secrets.provider: gcp-secret-manager');
  }
  if (sec.secrets.provider !== 'env' && !c.deployment.kubernetes && !(c.deployment.serverless === 'aws-lambda' && sec.secrets.provider === 'aws-secrets-manager') && !(c.deployment.serverless === 'google-cloud-run' && sec.secrets.provider === 'gcp-secret-manager')) {
    ctx.addIssue({ code: 'custom', path: ['security', 'secrets', 'provider'], message: `secret provider '${sec.secrets.provider}' is delivered through Kubernetes (Secrets or the External Secrets Operator); set deployment.kubernetes: true or use env` });
  }
  if (sec.level === 'high' && sec.secrets.provider === 'env' && c.deployment.kubernetes) {
    ctx.addIssue({ code: 'custom', path: ['security', 'secrets', 'provider'], message: 'high security on Kubernetes needs a secret store (kubernetes, vault or a cloud secret manager), not plain environment variables' });
  }
  const dr = c.disasterRecovery;
  // Refinements also run when a field already failed validation, so guard every lookup.
  const tier = (DR_TIERS as Record<string, { rpo: string; rto: string }>)[dr.tier];
  for (const key of ['rpo', 'rto'] as const) {
    const value = dr[key];
    if (tier && value !== undefined && /^[1-9]\d*(m|h|d)$/.test(value) && durationMinutes(value) > durationMinutes(tier[key])) {
      ctx.addIssue({ code: 'custom', path: ['disasterRecovery', key], message: `${key} ${value} is looser than the ${dr.tier} tier target ${tier[key]}; choose a lower tier instead` });
    }
  }
  if (dr.tier === 'critical' && dr.standby === 'none') {
    ctx.addIssue({ code: 'custom', path: ['disasterRecovery', 'standby'], message: 'the critical tier (RTO 30m) needs a warm or hot standby' });
  }
  if (dr.tier === 'critical' && !dr.backups.pointInTimeRecovery) {
    ctx.addIssue({ code: 'custom', path: ['disasterRecovery', 'backups', 'pointInTimeRecovery'], message: 'the critical tier (RPO 5m) needs point-in-time recovery' });
  }
  if (sec.level === 'high' && (!dr.backups.offsite || !dr.backups.immutable)) {
    ctx.addIssue({ code: 'custom', path: ['disasterRecovery', 'backups', dr.backups.offsite ? 'immutable' : 'offsite'], message: 'high security requires offsite, immutable backups (ransomware protection)' });
  }
  if (c.integrations.messaging && (c.tenancy.mode === 'schema' || c.tenancy.mode === 'database' || c.tenancy.mode === 'hybrid')) {
    ctx.addIssue({ code: 'custom', path: ['integrations', 'messaging'], message: `messaging (transactional outbox) supports tenancy single and shared for now; tenancy ${c.tenancy.mode} keeps tenant tables outside one outbox` });
  }
  if (c.tenancy.federation && c.tenancy.mode === 'single') {
    ctx.addIssue({ code: 'custom', path: ['tenancy', 'federation'], message: 'federation needs a multi-tenant mode' });
  }
});

export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export type ConfigResult =
  | { readonly ok: true; readonly config: ProjectConfig; readonly diagnostics: readonly Diagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

/** Parse and validate config text. YAML 1.2 is a superset of JSON, so one parser serves both formats. */
export function parseConfig(text: string, file: string): ConfigResult {
  if (typeof text !== 'string' || text.length > MAX_CONFIG_LENGTH) {
    return { ok: false, diagnostics: [{ code: 'NK1004', severity: 'error', message: `Config must be text of at most ${MAX_CONFIG_LENGTH} characters.` }] };
  }
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: true });
  const spanOf = (start: number, end: number): SourceSpan => {
    const a = lineCounter.linePos(start);
    const b = lineCounter.linePos(end);
    return { file, start: { offset: start, line: a.line, column: a.col }, end: { offset: end, line: b.line, column: b.col } };
  };
  if (doc.errors.length > 0) {
    return {
      ok: false,
      diagnostics: doc.errors.map(e => ({ code: 'NK5001' as const, severity: 'error' as const, message: `Config syntax error: ${e.message.split('\n')[0]}`, span: spanOf(e.pos[0], e.pos[1]) })),
    };
  }
  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 0 }); // YAML aliases are refused (no alias expansion)
  } catch {
    return { ok: false, diagnostics: [{ code: 'NK5001', severity: 'error', message: 'Config may not use YAML aliases or anchors.' }] };
  }
  const result = ProjectConfigSchema.safeParse(raw ?? {});
  if (result.success) return { ok: true, config: result.data, diagnostics: [] };
  return {
    ok: false,
    diagnostics: result.error.issues.map(issue => {
      const path = issue.path.map(String);
      const at = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
      const span = nodeSpan(doc, at as (string | number)[], spanOf);
      const where = path.length ? path.join('.') : '<root>';
      const message = issue.code === 'unrecognized_keys'
        ? `Unknown config key${issue.keys.length > 1 ? 's' : ''} ${issue.keys.map(k => `'${k}'`).join(', ')} in ${where}.`
        : `Invalid config at ${where}: ${issue.message}.`;
      return { code: 'NK5002' as const, severity: 'error' as const, message, ...(span ? { span } : {}) };
    }),
  };
}

function nodeSpan(doc: Document, path: (string | number)[], spanOf: (a: number, b: number) => SourceSpan): SourceSpan | undefined {
  for (let n = path.length; n >= 0; n--) {
    const node = n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true);
    if (isNode(node) && node.range) return spanOf(node.range[0], node.range[1]);
  }
  return undefined;
}

/** Effective recovery targets: explicit overrides, else the tier defaults. */
export function recoveryTargets(config: ProjectConfig): { readonly tier: string; readonly rpo: string; readonly rto: string } {
  const dr = config.disasterRecovery;
  return { tier: dr.tier, rpo: dr.rpo ?? DR_TIERS[dr.tier].rpo, rto: dr.rto ?? DR_TIERS[dr.tier].rto };
}
