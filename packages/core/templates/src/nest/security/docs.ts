import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, file, lines, yaml, zone } from '../shared/code.js';
import { BROADCASTS_PATH, BROADCAST_PERMISSION, broadcastTargets } from '../broadcast/model.js';
import { jobsRoute } from '../jobs/model.js';
import { accessRulesRoute } from './access-rules.js';
import { hasSystemStatus, systemStatusRoute } from '../observability/status.js';

/** security/baseline.generated.yaml — the resolved security configuration of this application. */
export function baseline(m: ProjectModel): string {
  const s = m.security;
  return file(`${GENERATED_HASH}\n# Resolved security baseline (ADR 0013). Change it in config/stackfoundry.config.yaml, never here.\n${yaml({
    level: s.level,
    reducedSecurityAccepted: s.level !== 'high',
    authentication: {
      profile: m.auth.mode,
      verification: m.auth.mode === 'jwt' ? 'HS256 with a 32+ byte secret, or asymmetric keys from a JWKS' : 'asymmetric keys from the issuer JWKS',
      checks: ['signature', 'issuer', 'audience', 'expiry', 'not-before', 'subject'],
      clockToleranceSeconds: 30,
    },
    authorization: { default: 'deny', policies: 'security/policies/access-policies.generated.yaml', publicActions: m.entities.flatMap(e => e.publicActions.map(a => `${e.kebab}:${a}`)) },
    input: { validation: 'class-validator from schema constraints; unknown properties rejected', maxPageSize: s.maxPageSize, bodyLimitBytes: m.bodyLimitBytes, queries: 'whitelisted fields and operators, bound parameters only' },
    transport: { tls: 'required outside local development (terminate at the proxy)', hsts: 'max-age=31536000; includeSubDomains', cors: s.corsOrigins.length ? s.corsOrigins : 'disabled (same origin only)' },
    headers: { contentSecurityPolicy: "default-src 'none'; frame-ancestors 'none'", referrerPolicy: 'no-referrer', crossOriginResourcePolicy: 'same-origin', cacheControl: 'no-store' },
    abuse: { rateLimiting: s.rateLimiting, requestsPerMinute: s.rateLimiting ? s.rateLimitPerMinute : null },
    data: { encryptionAtRest: s.encryptionAtRest ? 'encrypted storage volumes and encrypted backups (age)' : 'off (accepted reduction)', databaseRole: 'least privilege: the api role cannot change the schema', primaryKeys: 'random UUIDs (no enumeration)' },
    secrets: { provider: s.secretsProvider, inRepository: false, inImages: false },
    audit: { enabled: s.auditLog, table: 'audit_log', appendOnly: true, events: ['data.create', 'data.update', 'data.delete', 'authentication.missing', 'authentication.invalid', 'authorization.denied', 'policy.fields.ignored', 'policy.simulated', 'audit.read'] },
    errors: { format: 'application/problem+json', stackTraces: false },
    containers: { user: 'node (non-root)', readOnlyRootFilesystem: true, capabilities: 'all dropped', noNewPrivileges: true },
    supplyChain: { lockfile: 'commit package-lock.json', audit: 'npm audit --audit-level=high in CI' },
    verification: { generatedTests: ['tests/generated/security/'], target: 'OWASP ASVS level 2' },
  })}`);
}

/** security/policies/access-policies.generated.yaml — the RBAC/ABAC matrix enforced by policies.generated.ts. */
export function accessPolicies(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  const permissions: Record<string, unknown> = {};
  for (const e of m.entities) {
    for (const a of e.actions) {
      permissions[`${e.kebab}:${a}`] = e.publicActions.includes(a)
        ? { public: true, endpoints: endpoints(e.resource, a) }
        : { public: false, roles: [...(e.policy.roles[a] ?? [])], endpoints: endpoints(e.resource, a) };
    }
  }
  permissions['admin:policies'] = { public: false, roles: ['ROLE_ADMIN'], endpoints: ['GET /api/admin/policies', 'POST /api/admin/policies/simulate'] };
  permissions['admin:audit'] = { public: false, roles: ['ROLE_ADMIN'], endpoints: ['GET /api/admin/audit'] };
  const status = systemStatusRoute(m);
  if (hasSystemStatus(m)) permissions[status.permission] = { public: false, roles: [status.role], endpoints: [`GET ${status.path}`, `GET ${status.path}/stream`] };
  const jobs = jobsRoute(m);
  if (m.jobs) permissions[jobs.permission] = { public: false, roles: [jobs.role], endpoints: [`GET ${jobs.path}`, `GET ${jobs.path}/{name}/runs`, `POST ${jobs.path}/{name}/run`] };
  const rules = accessRulesRoute(m);
  if (m.security.accessRules) permissions[rules.permission] = { public: false, roles: [rules.role], endpoints: [`GET ${rules.path}`, `POST ${rules.path}`, `PUT ${rules.path}/{id}`, `DELETE ${rules.path}/{id}`] };
  if (m.observability.metering) permissions['admin:usage'] = { public: false, roles: ['ROLE_ADMIN'], endpoints: ['GET /api/admin/usage'] };
  if (shared && m.observability.metering) permissions['platform:usage'] = { public: false, roles: [m.tenancy.platformRole], endpoints: ['GET /api/platform/usage'] };
  if (shared) permissions['platform:tenants'] = { public: false, roles: [m.tenancy.platformRole], endpoints: ['/api/platform/tenants'] };
  const federated = m.entities.filter(e => e.features.federated);
  const broadcasts = broadcastTargets(m);
  if (broadcasts.length) permissions[BROADCAST_PERMISSION] = { public: false, roles: [m.tenancy.platformRole], endpoints: [...broadcasts.map(x => `POST /api/${x.entity.resource}/broadcast`), `GET ${BROADCASTS_PATH}`, `GET ${BROADCASTS_PATH}/{id}`, `GET ${BROADCASTS_PATH}/{id}/deliveries`, `POST ${BROADCASTS_PATH}/{id}/retry`] };
  if (m.tenancy.mode === 'shared' && federated.length) permissions['platform:federated'] = { public: false, roles: [m.tenancy.platformRole], endpoints: federated.map(e => `/api/${e.resource}/federated`) };
  const rows: Record<string, unknown> = {};
  for (const e of m.entities.filter(x => x.policy.rows === 'owner')) rows[e.kebab] = { rows: 'owner', column: 'owner_subject', bypass: [...e.policy.rowsBypass] };
  const fields: Record<string, unknown> = {};
  for (const e of m.entities.filter(x => x.fields.some(f => f.access))) {
    const entry: Record<string, unknown> = {};
    for (const f of e.fields.filter(x => x.access)) entry[f.name] = { ...(f.access!.read ? { read: [...f.access!.read] } : {}), ...(f.access!.write ? { write: [...f.access!.write] } : {}) };
    fields[e.kebab] = entry;
  }
  return file(`${GENERATED_HASH}\n# Access policies (ADR 0021) from the schema and security.policies in config/stackfoundry.config.yaml.\n# Anything not listed is denied. Extra grants go in apps/api/src/security/policies/policy-extensions.ts; document\n# custom policies in security/policies/custom/. Check a role set with POST /api/admin/policies/simulate.\n${yaml({
    default: 'deny',
    ...(shared ? { adminBoundary: { platformRole: m.tenancy.platformRole, note: 'platform permissions are granted only by the platform role in the token, never by tenant membership or extensions' } } : {}),
    permissions,
    rows,
    fields,
  })}`);
}

function endpoints(resource: string, action: string): string[] {
  switch (action) {
    case 'read': return [`GET /api/${resource}`, `GET /api/${resource}/{id}`];
    case 'create': return [`POST /api/${resource}`];
    case 'update': return [`PUT /api/${resource}/{id}`, `PATCH /api/${resource}/{id}`];
    default: return [`DELETE /api/${resource}/{id}`];
  }
}

export function securityMd(m: ProjectModel): string {
  return file(lines(
    `# Security of ${m.title}`,
    '',
    `Security level: **${m.security.level}**. The full resolved baseline is in [baseline.generated.yaml](baseline.generated.yaml);`,
    'endpoint permissions are in [policies/access-policies.generated.yaml](policies/access-policies.generated.yaml).',
    '',
    '## Reporting a vulnerability',
    '',
    zone.md('security-contacts', 'Say how to report a vulnerability privately (address, expected response time).\n'),
    '',
    '## What is on by default',
    '',
    `- Every endpoint needs a valid bearer token (${m.auth.mode}) unless the schema marks the action \`open\`; authorization is deny by default.`,
    '- Role grants per action, owner-only rows and field visibility come from the schema and `security.policies` (ADR 0021);',
    '  administrators can read the matrix, simulate a role set and search the audit history under `/api/admin`.',
    m.security.accessRules ? `- Access rules (ADR 0072) change who may do what while the application runs: \`${accessRulesRoute(m).path}\`, ${accessRulesRoute(m).role} only,\n  every change audited. They cannot open public access, platform permissions, other tenants, rows or fields.` : undefined,
    '- Input is validated from the schema; unknown properties and query parameters are rejected; list sizes are capped.',
    '- Security headers (CSP, HSTS, no-referrer), strict CORS, body size limits' + (m.security.rateLimiting ? ', rate limiting' : '') + '.',
    m.security.auditLog ? '- Append-only audit log of data changes and security events.' : '- Audit logging is off (accepted reduction).',
    '- Errors never include stack traces or SQL. Containers run as a non-root user with a read-only filesystem.',
    `- Secrets come from \`${m.security.secretsProvider}\` at runtime and are never written to the repository or images.`,
    '- Backups are encrypted, offsite and immutable; see the [disaster recovery plan](../disaster-recovery/dr-plan.md).',
    '',
    '## Runbooks',
    '',
    '- [Key and credential rotation](runbooks/key-rotation.md)',
    '- [Security incident response](runbooks/incident-response.md)',
    '',
    zone.md('security-notes', ''),
  ));
}

export function threatModel(m: ProjectModel): string {
  return file(lines(
    `# Threat model: ${m.title}`,
    '',
    'Scaffolded once by StackFoundry. This file is yours: keep it current as the system changes.',
    '',
    '## Assets',
    '',
    ...m.entities.map(e => `- ${e.name} records (\`${e.table}\`)`),
    '- Audit log, database credentials, token signing keys, backups and their encryption keys',
    '',
    '## Trust boundaries',
    '',
    '- Internet -> TLS proxy -> API (bearer tokens)',
    '- API -> PostgreSQL (least-privilege role)',
    '- Backup job -> offsite immutable storage',
    '',
    '## Threats and mitigations (STRIDE)',
    '',
    '| Threat | Mitigation in the generated code | Your notes |',
    '|---|---|---|',
    '| Spoofing | Token signature, issuer, audience and expiry checks | |',
    '| Tampering | Validation, bound SQL parameters, optimistic locking where declared | |',
    '| Repudiation | Append-only audit log with actor and request id | |',
    '| Information disclosure | Deny-by-default permissions, no internals in errors, random ids | |',
    '| Denial of service | Rate limits, body limits, capped page sizes, statement timeout | |',
    '| Elevation of privilege | Per-action permissions, least-privilege database role | |',
    m.tenancy.mode !== 'single' ? `| Cross-tenant access | Row-level security (FORCE) on every tenant table, fail-closed tenant setting per transaction, \`${m.tenancy.header}\` checked against tenant membership, tenant-scoped foreign keys and unique keys; adversarial tests in \`tests/generated/tenancy/\` | |` : undefined,
  ));
}

export function keyRotationRunbook(m: ProjectModel): string {
  return file(lines(
    '# Runbook: key and credential rotation',
    '',
    `Applies to ${m.title}. Rotate on a schedule (at least yearly) and immediately after any suspected exposure.`,
    '',
    '| Secret | Where it lives | How to rotate |',
    '|---|---|---|',
    m.auth.mode === 'jwt'
      ? '| `JWT_SECRET` (or the JWKS signing key) | ' + m.security.secretsProvider + ' | Issue tokens with the new key, deploy the API with the new secret, wait for old tokens to expire; for JWKS publish the new key before signing with it |'
      : '| Identity provider signing keys | ' + (m.auth.mode === 'keycloak' ? 'Keycloak realm keys' : 'your OIDC provider') + ' | Rotate in the provider; the API picks up new keys from the JWKS automatically |',
    '| `APP_DB_PASSWORD` / database owner password | ' + m.security.secretsProvider + ' | `ALTER ROLE app PASSWORD ...`, update the secret, restart the API |',
    '| `BACKUP_AGE_RECIPIENT` key pair | offline / vault | Generate a new age key, switch the recipient, keep the old private key until all backups it protects have expired |',
    '| Offsite storage credentials | ' + m.security.secretsProvider + ' | Create new credentials, update the secret, revoke the old ones |',
    '',
    'After every rotation: run `npm run test:dr` and check the audit log for failures.',
    '',
    zone.md('key-rotation-notes', ''),
  ));
}

export function incidentResponseRunbook(m: ProjectModel): string {
  return file(lines(
    '# Runbook: security incident response',
    '',
    `Applies to ${m.title}.`,
    '',
    '1. **Detect and triage**: confirm the alert; note the time, affected endpoints and request ids (`x-request-id`).',
    '2. **Contain**: block the source at the proxy; revoke or rotate exposed credentials ([key rotation](key-rotation.md)); if data integrity is in doubt, stop writes.',
    '3. **Investigate**: query `audit_log` by time window, actor and request id; preserve logs and a fresh encrypted backup as evidence.',
    '4. **Recover**: fix the cause, redeploy; if data was altered, restore with the [disaster recovery plan](../../disaster-recovery/dr-plan.md).',
    '5. **Communicate**: follow [incident communication](../../disaster-recovery/runbooks/incident-communication.md); meet legal notification deadlines.',
    '6. **Learn**: write a blameless post-incident review and update the [threat model](../threat-model.md).',
    '',
    '## Contacts',
    '',
    zone.md('incident-contacts', '| Role | Name | Contact |\n|---|---|---|\n| Incident lead | | |\n| Security | | |\n'),
  ));
}
