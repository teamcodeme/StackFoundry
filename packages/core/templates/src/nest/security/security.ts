import { ASK_PERMISSION, askRoles } from '../ask/model.js';
import { SYNC_PERMISSION, syncRoles } from '../offline/model.js';
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, SCAFFOLD_TS, file, lines, q } from '../shared/code.js';
import { BROADCAST_PERMISSION, hasBroadcast } from '../broadcast/model.js';
import { jobsRoute } from '../jobs/model.js';
import { accessRulesRoute } from './access-rules.js';
import { hasSystemStatus, systemStatusRoute } from '../observability/status.js';
import { sharesRateLimits } from '../cache/rate-limit.js';

/** apps/api/src/security/decorators.generated.ts */
export function decorators(m: ProjectModel): string {
  return file(`${GENERATED_TS}
import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'stackfoundry:public';
export const PERMISSION = 'stackfoundry:permission';

/** Marks a handler as callable without authentication. Generated only for GDL \`open\` actions and health checks. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

/** The permission a handler needs. Handlers without one are denied (deny by default). */
export const RequirePermission = (permission: string): MethodDecorator => SetMetadata(PERMISSION, permission);

export const TENANT_SCOPE = 'stackfoundry:tenant-scope';
/**
 * Shared tenancy: which tenant a controller needs. \`tenant\` (the default, also when absent): the X-Tenant-ID header must
 * name an active tenant the caller is a member of. \`global\`: shared reference data; the header is optional.
 * \`none\`: no tenant (health, platform API). Ignored in single-tenant projects.
 */
export const TenantScope = (scope: 'tenant' | 'global' | 'none'): ${m.frontend || m.entities.some(e => e.features.federated) ? 'ClassDecorator & MethodDecorator' : 'ClassDecorator'} => SetMetadata(TENANT_SCOPE, scope);
${m.frontend ? `
export const AUTHENTICATED = 'stackfoundry:authenticated';
/** Any signed-in caller may call this handler (the caller's own account view); no data permission is involved. */
export const Authenticated = (): MethodDecorator => SetMetadata(AUTHENTICATED, true);
` : ''}`);
}

/** apps/api/src/security/auth/token-verifier.generated.ts — access token verification with jose. */
export function tokenVerifier(m: ProjectModel): string {
  const mode = m.auth.mode;
  const roles = mode === 'keycloak'
    ? `  const realm = (claims['realm_access'] as { roles?: unknown } | undefined)?.roles;
  const client = ((claims['resource_access'] as Record<string, { roles?: unknown }> | undefined) ?? {})[config.auth.clientId]?.roles;
  return [...strings(realm), ...strings(client)];`
    : mode === 'oidc'
      ? `  return [...strings(claims['roles']), ...strings(claims['groups'])];`
      : `  return strings(claims['roles']);`;
  const jwks = mode === 'jwt'
    ? `this.config.auth.jwksUrl ? createRemoteJWKSet(new URL(this.config.auth.jwksUrl), { timeoutDuration: 5000, cooldownDuration: 30000 }) : undefined`
    : mode === 'keycloak'
      ? `createRemoteJWKSet(new URL(this.config.auth.jwksUrl ?? \`\${this.config.auth.issuer}/protocol/openid-connect/certs\`), { timeoutDuration: 5000, cooldownDuration: 30000 })`
      : `createRemoteJWKSet(new URL(this.config.auth.jwksUrl ?? \`\${this.config.auth.issuer}/.well-known/jwks.json\`), { timeoutDuration: 5000, cooldownDuration: 30000 })`;
  return file(`${GENERATED_TS}
// Auth profile: ${mode}. Verifies signature, issuer, audience, expiry and not-before on every request.
// Only asymmetric algorithms are accepted from a JWKS${mode === 'jwt' ? '; HS256 only with a 32+ byte JWT_SECRET' : ''}.
import { Injectable } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { loadConfig, type AppConfig } from '../../config/configuration.generated.js';
import type { Principal } from '../../common/request-context/request-context.generated.js';

const ASYMMETRIC = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'EdDSA'];

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length <= 128) : [];
}

export function rolesFrom(claims: JWTPayload${mode === 'keycloak' ? ', config: AppConfig' : ''}): string[] {
${roles}
}

export class InvalidTokenError extends Error {}

@Injectable()
export class TokenVerifier {
  private readonly config: AppConfig = loadConfig();
  private readonly jwks: JWTVerifyGetKey${mode === 'jwt' ? ' | undefined' : ''} = ${jwks};
${mode === 'jwt' ? '  private readonly secret = this.config.auth.secret ? new TextEncoder().encode(this.config.auth.secret) : undefined;\n' : ''}
  async verify(token: string): Promise<Principal> {
    if (token.length > 8192 || token.split('.').length !== 3) throw new InvalidTokenError('malformed token');
    const options = {
      issuer: this.config.auth.issuer,
      audience: this.config.auth.audience,
      clockTolerance: this.config.auth.clockToleranceSeconds,
      requiredClaims: ['exp', 'sub'],
    };
    try {
      const { payload } = ${mode === 'jwt'
        ? `this.secret
        ? await jwtVerify(token, this.secret, { ...options, algorithms: ['HS256'] })
        : await jwtVerify(token, this.jwks!, { ...options, algorithms: ASYMMETRIC })`
        : 'await jwtVerify(token, this.jwks, { ...options, algorithms: ASYMMETRIC })'};
      if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 255) throw new InvalidTokenError('invalid subject');
      return { subject: payload.sub, roles: rolesFrom(payload${mode === 'keycloak' ? ', this.config' : ''}), claims: payload };
    } catch (error) {
      if (error instanceof InvalidTokenError) throw error;
      throw new InvalidTokenError('token rejected');
    }
  }
}
`).replace(/\n\n\n/g, '\n\n');
}

/** apps/api/src/security/guards/authentication.guard.generated.ts */
export function authenticationGuard(forwardCredentials = false): string {
  return file(`${GENERATED_TS}
// Global guard: every route needs a valid bearer token unless it is explicitly @Public().
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC } from '../decorators.generated.js';
import { TokenVerifier } from '../auth/token-verifier.generated.js';
import { currentContext } from '../../common/request-context/request-context.generated.js';
import { AuditService } from '../../audit/audit.service.generated.js';

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly verifier: TokenVerifier, private readonly audit: AuditService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const header = request.headers['authorization'];
    const match = typeof header === 'string' ? /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header) : null;
    if (!match) {
      await this.audit.security('authentication.missing', 'failure');
      throw new UnauthorizedException('Authentication required.');
    }
    try {
      const principal = await this.verifier.verify(match[1]!);
      const ctx = currentContext();
      if (ctx) ctx.principal = principal;${forwardCredentials ? '\n      if (ctx) ctx.credentials = match[1]!; // forwarded to other services by RemoteReferences (ADR 0035)' : ''}
      return true;
    } catch {
      await this.audit.security('authentication.invalid', 'failure');
      throw new UnauthorizedException('Invalid or expired token.');
    }
  }
}
`);
}

/** apps/api/src/security/guards/authorization.guard.generated.ts */
export function authorizationGuard(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(`${GENERATED_TS}
// Global guard: deny by default. A non-public handler must declare a permission, and the caller must hold a role
// that grants it (security/policies/policies.generated.ts merged with policy-extensions.ts).${shared ? `
// Shared tenancy: roles come from the caller's membership in the selected tenant (tenant_member.roles). From the
// token only the platform role (${m.tenancy.platformRole}) counts, and platform permissions take nothing else.` : ''}
import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ${m.frontend ? 'AUTHENTICATED, ' : ''}IS_PUBLIC, PERMISSION } from '../decorators.generated.js';
import { currentRoles, isAllowed } from '../policies/policies.generated.js';
import { currentContext } from '../../common/request-context/request-context.generated.js';
import { AuditService } from '../../audit/audit.service.generated.js';${m.security.accessRules ? "\nimport { AccessRulesService } from '../policies/access-rules.service.generated.js';" : ''}

@Injectable()
export class AuthorizationGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly audit: AuditService${m.security.accessRules ? ', private readonly rules: AccessRulesService' : ''}) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];${m.security.accessRules ? '\n    if (currentContext()?.principal) await this.rules.fresh();' : ''}
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const permission = this.reflector.get<string | undefined>(PERMISSION, context.getHandler());
    const principal = currentContext()?.principal;${m.frontend ? `
    if (!permission && principal && this.reflector.get<boolean | undefined>(AUTHENTICATED, context.getHandler()) === true) return true;` : ''}
    if (permission && principal && isAllowed(currentRoles(permission), permission)) return true;
    await this.audit.security('authorization.denied', 'failure', { permission: permission ?? null });
    throw new ForbiddenException('You do not have permission to perform this action.');
  }
}
`);
}

/** Who may open the stream of live events: every role that may read some resource. The stream shows each only its own. */
export const eventReaders = (m: ProjectModel): string[] => [...new Set(m.entities.flatMap(e => e.policy.roles['read'] ?? []))].sort();

/** Who may ask GraphQL: every role that may read some record or document. Each root field asks for its own permission, too. */
export const graphqlReaders = (m: ProjectModel): string[] =>
  [...new Set([...m.entities, ...(m.documents?.entities ?? [])].flatMap(e => e.policy.roles['read'] ?? []))].sort();

/** Admin permissions: the policy and audit APIs under /api/admin (ADR 0021). Never public. */
export const ADMIN_PERMISSIONS = ['admin:audit', 'admin:policies'] as const;

/** With tenants: what the platform role alone grants, whatever a membership or an extension says. */
export function platformPermissions(m: ProjectModel): readonly string[] {
  if (m.tenancy.mode === 'single') return [];
  const reference = [...m.entities, ...(m.documents?.entities ?? [])].filter(e => e.scope === 'global');
  return [
    'platform:tenants',
    ...(m.tenancy.mode === 'shared' && m.entities.some(e => e.features.federated) ? ['platform:federated'] : []),
    ...(hasBroadcast(m) ? [BROADCAST_PERMISSION] : []),
    ...(m.observability.metering ? ['platform:usage'] : []),
    ...(m.jobs ? [jobsRoute(m).permission] : []),
    ...(m.security.accessRules ? [accessRulesRoute(m).permission] : []),
    ...(hasSystemStatus(m) ? [systemStatusRoute(m).permission] : []),
    ...reference.flatMap(e => e.actions.filter(a => a !== 'read' && !e.publicActions.includes(a)).map(a => `${e.kebab}:${a}`)),
  ];
}

/** apps/api/src/security/policies/policies.generated.ts — RBAC, row and field policies from the IR and config. */
export function policies(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  // Document entities (ADR 0044) take the same permission and row policies as relational ones.
  const policyEntities = [...m.entities, ...(m.documents?.entities ?? [])];
  const rows = policyEntities.flatMap(e => e.actions.map(a => {
    const isPublic = e.publicActions.includes(a);
    return `  ${q(`${e.kebab}:${a}`)}: { public: ${isPublic}, roles: [${(e.policy.roles[a] ?? []).map(q).join(', ')}] },`;
  }));
  // Admin boundary: tenant administrators manage their own tenant; the platform API needs the platform role.
  rows.push(...ADMIN_PERMISSIONS.map(p => `  ${q(p)}: { public: false, roles: ['ROLE_ADMIN'] },`));
  // Live change events (ADR 0031): open to every role that may read some resource; the stream filters per resource.
  if (m.messaging) rows.push(`  'events:read': { public: false, roles: [${eventReaders(m).map(q).join(', ')}] },`);
  // Read-only GraphQL (ADR 0036): the endpoint is open to every role that may read some resource; each root field
  // checks its own <entity>:read.
  if (m.graphql) rows.push(`  'graphql:query': { public: false, roles: [${graphqlReaders(m).map(q).join(', ')}] },`);
  // Questions (ADR 0076): open to every role that may read something; the plan may only use what the caller may read.
  if (m.ask) rows.push(`  ${q(ASK_PERMISSION)}: { public: false, roles: [${askRoles(m).map(q).join(', ')}] },`);
  // Offline clients (ADR 0077): open to every role that may read a synced entity; the answer holds what the caller may read.
  if (m.offline) rows.push(`  ${q(SYNC_PERMISSION)}: { public: false, roles: [${syncRoles(m).map(q).join(', ')}] },`);
  // Live system status (ADR 0066): infrastructure is shared by all tenants, so with tenants it needs the platform role.
  const status = systemStatusRoute(m);
  if (hasSystemStatus(m)) rows.push(`  ${q(status.permission)}: { public: false, roles: [${q(status.role)}] },`);
  // Scheduled jobs (ADR 0071) belong to the deployment: with tenants only the platform role sees and starts them.
  const jobs = jobsRoute(m);
  if (m.jobs) rows.push(`  ${q(jobs.permission)}: { public: false, roles: [${q(jobs.role)}] },`);
  // Access rules (ADR 0072) can open what the code closes, so with tenants only the platform role makes them.
  const rules = accessRulesRoute(m);
  if (m.security.accessRules) rows.push(`  ${q(rules.permission)}: { public: false, roles: [${q(rules.role)}] },`);
  // Usage metering (ADR 0055): tenant administrators read their tenant's usage, the platform role every tenant's.
  if (m.observability.metering) rows.push(`  'admin:usage': { public: false, roles: ['ROLE_ADMIN'] },`);
  if (shared && m.observability.metering) rows.push(`  'platform:usage': { public: false, roles: [${q(m.tenancy.platformRole)}] },`);
  if (shared) rows.push(`  'platform:tenants': { public: false, roles: [${q(m.tenancy.platformRole)}] },`);
  // @Federated (ADR 0053): cross-tenant reads, platform role only.
  const federated = m.tenancy.mode === 'shared' && m.entities.some(e => e.features.federated);
  if (hasBroadcast(m)) rows.push(`  ${q(BROADCAST_PERMISSION)}: { public: false, roles: [${q(m.tenancy.platformRole)}] },`);
  if (federated) rows.push(`  'platform:federated': { public: false, roles: [${q(m.tenancy.platformRole)}] },`);
  const platform = platformPermissions(m);
  const rowPolicies = policyEntities.filter(e => e.policy.rows === 'owner')
    .map(e => `  ${q(e.kebab)}: { rows: 'owner', bypass: [${e.policy.rowsBypass.map(q).join(', ')}] },`);
  const fieldPolicies = [...m.entities, ...((m.documents?.entities ?? []) as unknown as typeof m.entities)].filter(e => e.fields.some(f => f.access)).map(e => lines(
    `  ${q(e.kebab)}: {`,
    ...e.fields.filter(f => f.access).flatMap(f => {
      const body = [f.access!.read ? `read: [${f.access!.read.map(q).join(', ')}]` : '', f.access!.write ? `write: [${f.access!.write.map(q).join(', ')}]` : ''].filter(Boolean).join(', ');
      // An image's content type travels with it.
      return [f.name, ...(f.kind === 'imageBlob' ? [`${f.name}ContentType`] : [])].map(name => `    ${name}: { ${body} },`);
    }),
    '  },',
  ));
  return file(`${GENERATED_TS}
// Access policies (ADR 0021), regenerated from the schema and security.policies in stackfoundry.config.yaml.
// Deny by default: a permission without an entry, or a caller without a granting role, is refused. GDL \`open\`
// actions are public. Change grants in policy-extensions.ts (yours) or in the config.${shared ? `
// Shared tenancy: ROLE_USER/ROLE_ADMIN are tenant roles (membership). Platform permissions (the platform API and
// writes to shared reference data) are granted only by the platform role ${m.tenancy.platformRole} from the token,
// whatever an extension says: the admin boundary is not configurable.` : ''}
import { POLICY_EXTENSIONS } from './policy-extensions.js';
import { currentContext } from '../../common/request-context/request-context.generated.js';${m.security.accessRules ? "\nimport { decide, type Caller } from './access-rules.generated.js';" : ''}

export interface PermissionPolicy {
  readonly public: boolean;
  readonly roles: readonly string[];
}

/** ABAC row policy: \`owner\` limits callers to the records they created, unless they hold a bypass role. */
export interface RowPolicy {
  readonly rows: 'owner';
  readonly bypass: readonly string[];
}

/** Who may see (read) and set (write) a field. Absent = everyone allowed the entity action. */
export interface FieldPolicy {
  readonly read?: readonly string[];
  readonly write?: readonly string[];
}

export const GENERATED_POLICIES: Readonly<Record<string, PermissionPolicy>> = {
${rows.join('\n')}
};

/** Permissions that only the platform role from the token can grant (admin boundary). */
export const PLATFORM_PERMISSIONS: ReadonlySet<string> = new Set([${platform.map(q).join(', ')}]);
const PLATFORM_ROLE = ${shared ? q(m.tenancy.platformRole) : 'undefined as string | undefined'};

/** Row policies per entity (kebab name). Entities without an entry: every permitted caller sees every row. */
export const ROW_POLICIES: Readonly<Record<string, RowPolicy>> = {${rowPolicies.length ? `\n${rowPolicies.join('\n')}\n` : ''}};

/** Field policies per entity (kebab name) and field. */
export const FIELD_POLICIES: Readonly<Record<string, Readonly<Record<string, FieldPolicy>>>> = {${fieldPolicies.length ? `\n${fieldPolicies.join('\n')}\n` : ''}};

/** Effective policies: extensions replace the generated entry for the same permission. */
export const POLICIES: Readonly<Record<string, PermissionPolicy>> = Object.freeze({ ...GENERATED_POLICIES, ...POLICY_EXTENSIONS });

const own = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);
const holds = (roles: readonly string[], granted: readonly string[] | undefined): boolean => granted === undefined || granted.some(role => roles.includes(role));

${m.security.accessRules ? `/** The permission to manage access rules. No rule changes it, so nobody can lock the administrators out. */
export const MANAGE_ACCESS_RULES = ${q(rules.permission)};

/** Whom access rules (ADR 0072) are about: the caller of the current request. */
export function currentCaller(): Caller {
  const ctx = currentContext();
  return { subject: ctx?.principal?.subject${shared ? ', tenantId: ctx?.tenant?.id' : ''} };
}

/** Access rules apply to everything except public access, platform permissions and the rules themselves. */
const ruled = (permission: string): boolean => permission !== MANAGE_ACCESS_RULES && !PLATFORM_PERMISSIONS.has(permission)
  && !(own(GENERATED_POLICIES, permission) && GENERATED_POLICIES[permission]!.public);

/**
 * True when \`caller\`, holding \`roles\`, may use \`permission\`: the policy of the code, changed by the access rules in
 * force. Exact, case-sensitive role names; unknown permissions are denied.
 */
export function isAllowed(roles: readonly string[], permission: string, caller: Caller = currentCaller()): boolean {
  const policy = own(POLICIES, permission) ? POLICIES[permission] : undefined;
  if (!policy || !Array.isArray(policy.roles)) return false;
  const granting = policy.roles.filter(role => typeof role === 'string' && role.length > 0);
  return ruled(permission) ? decide(permission, granting, roles, caller).allowed : granting.some(role => roles.includes(role));
}` : `/** True when one of \`roles\` grants \`permission\`. Exact, case-sensitive role names; unknown permissions are denied. */
export function isAllowed(roles: readonly string[], permission: string): boolean {
  const policy = own(POLICIES, permission) ? POLICIES[permission] : undefined;
  if (!policy || !Array.isArray(policy.roles)) return false;
  return policy.roles.some(role => typeof role === 'string' && role.length > 0 && roles.includes(role));
}`}

/**
 * The roles that count for \`permission\`.${shared ? ` Shared tenancy: membership roles in the selected tenant plus the
 * platform role from the token; platform permissions count the platform role from the token only.` : ' Single tenant: the token roles.'}
 */
export function effectiveRoles(permission: string, tokenRoles: readonly string[], tenantRoles: readonly string[] = []): string[] {
${shared ? `  const platform = tokenRoles.filter(role => role === PLATFORM_ROLE);
  return PLATFORM_PERMISSIONS.has(permission) ? platform : [...new Set([...tenantRoles, ...platform])];` : `  void permission;
  void tenantRoles;
  void PLATFORM_ROLE;
  return [...tokenRoles];`}
}

/** effectiveRoles for the caller of the current request (empty without a signed-in caller). */
export function currentRoles(permission: string): string[] {
  const ctx = currentContext();
  if (!ctx?.principal) return [];
  return effectiveRoles(permission, ctx.principal.roles${shared ? ', ctx.tenant?.roles ?? []' : ''});
}

/**
 * Row scope for an entity: undefined = all rows; otherwise the subject whose rows the caller may see and change.
 * Without a subject the result matches no row (fail closed).
 */
export function rowOwner(entity: string, roles: readonly string[], subject: string | undefined): string | undefined {
  const policy = own(ROW_POLICIES, entity) ? ROW_POLICIES[entity] : undefined;
  if (!policy) return undefined;
  if (policy.bypass.some(role => roles.includes(role))) return undefined;
  return subject ?? '';
}

/** rowOwner for the caller of the current request and the entity's \`action\` permission. */
export function currentRowOwner(entity: string, action: 'read' | 'create' | 'update' | 'delete'): string | undefined {
  return rowOwner(entity, currentRoles(\`\${entity}:\${action}\`), currentContext()?.principal?.subject);
}

/** Fields of \`entity\` the caller may not see. They are left out of responses and cannot be filtered or sorted on. */
export function hiddenFields(entity: string, roles: readonly string[]): string[] {
  const fields = own(FIELD_POLICIES, entity) ? FIELD_POLICIES[entity]! : {};
  return Object.keys(fields).filter(name => !holds(roles, fields[name]!.read)).sort();
}

/** Fields of \`entity\` the caller may not set. Values sent for them are ignored and the stored value is kept. */
export function readOnlyFields(entity: string, roles: readonly string[]): string[] {
  const fields = own(FIELD_POLICIES, entity) ? FIELD_POLICIES[entity]! : {};
  return Object.keys(fields).filter(name => !holds(roles, fields[name]!.write)).sort();
}

/** A copy of \`value\` without the fields in \`hidden\`. */
export function redact<T extends object>(value: T, hidden: readonly string[]): T {
  if (hidden.length === 0) return value;
  const copy = { ...value } as Record<string, unknown>;
  for (const name of hidden) delete copy[name];
  return copy as T;
}

/** Splits a request body into what the caller may set and the names of the fields that were dropped. */
export function writable<T extends object>(dto: T, readOnly: readonly string[]): { readonly dto: T; readonly ignored: string[] } {
  const ignored = readOnly.filter(name => own(dto, name) && (dto as Record<string, unknown>)[name] !== undefined);
  return { dto: ignored.length ? redact(dto, ignored) : dto, ignored };
}

export interface PolicyDecision {
  readonly permission: string;
  readonly allowed: boolean;
  /** public: open by schema; granted: a role grants it; denied: no role grants it; ${m.security.accessRules ? 'rule: an access rule decided; ' : ''}unknown: no such permission. */
  readonly reason: 'public' | 'granted' | 'denied' | ${m.security.accessRules ? "'rule' | " : ''}'unknown';
  /** Roles that grant the permission (any one is enough). */
  readonly requiredAnyOf: string[];
  /** The caller's roles that granted it. */
  readonly grantedBy: string[];${m.security.accessRules ? `
  /** The access rules (ADR 0072) that say something about this caller. */
  readonly rules: string[];` : ''}
  /** For entity permissions: the row scope and the field policies that would apply. */
  readonly rows?: 'all' | 'own';
  readonly hiddenFields?: string[];
  readonly readOnlyFields?: string[];
}

/**
 * Policy simulation (DuckGuard parity): what the API would decide for a caller with these roles. Uses exactly the
 * functions the guard and the services use, so the answer cannot drift from enforcement.
 */
export function simulate(permission: string, tokenRoles: readonly string[], tenantRoles: readonly string[] = []${m.security.accessRules ? `, caller: Caller = { subject: undefined${shared ? ', tenantId: undefined' : ''} }` : ''}): PolicyDecision {
  const policy = own(POLICIES, permission) ? POLICIES[permission] : undefined;
  const roles = effectiveRoles(permission, tokenRoles, tenantRoles);
  const entity = permission.includes(':') ? permission.slice(0, permission.indexOf(':')) : '';
  const scoped = entity.length > 0 && own(GENERATED_POLICIES, \`\${entity}:read\`)
    ? { rows: rowOwner(entity, roles, 'caller') === undefined ? 'all' as const : 'own' as const, hiddenFields: hiddenFields(entity, roles), readOnlyFields: readOnlyFields(entity, roles) }
    : {};
  if (!policy) return { permission, allowed: false, reason: 'unknown', requiredAnyOf: [], grantedBy: []${m.security.accessRules ? ', rules: []' : ''} };
  const grantedBy = policy.roles.filter(role => roles.includes(role)).sort();
  // Public access comes from the schema (the controller's @Public()), never from an extension's flag.
  if (own(GENERATED_POLICIES, permission) && GENERATED_POLICIES[permission]!.public) return { permission, allowed: true, reason: 'public', requiredAnyOf: [...policy.roles], grantedBy${m.security.accessRules ? ', rules: []' : ''}, ...scoped };
${m.security.accessRules ? `  const allowed = isAllowed(roles, permission, caller);
  const rules = ruled(permission) ? [...decide(permission, policy.roles, roles, caller).rules] : [];
  // The rule decided when the code alone would have answered the other way.
  const reason = allowed !== grantedBy.length > 0 ? 'rule' : allowed ? 'granted' : 'denied';
  return { permission, allowed, reason, requiredAnyOf: [...policy.roles].sort(), grantedBy, rules, ...scoped };` : `  const allowed = isAllowed(roles, permission);
  return { permission, allowed, reason: allowed ? 'granted' : 'denied', requiredAnyOf: [...policy.roles].sort(), grantedBy, ...scoped };`}
}
`);
}

/** apps/api/src/security/policies/policy-extensions.ts — custom, scaffolded once. */
export function policyExtensions(): string {
  return file(`${SCAFFOLD_TS}
// Override or add permission policies here. An entry replaces the generated policy with the same key, for example:
//   'post:create': { public: false, roles: ['ROLE_EDITOR', 'ROLE_ADMIN'] },
// Prefer security.policies in stackfoundry.config.yaml for entity actions: it is checked at generation time and
// shows up in every regeneration plan. Public access is decided by the schema (GDL \`open\`), not here.
import type { PermissionPolicy } from './policies.generated.js';

export const POLICY_EXTENSIONS: Readonly<Record<string, PermissionPolicy>> = {};
`);
}

/** apps/api/src/security/security.module.generated.ts */
export function securityModule(m: ProjectModel): string {
  const rl = m.security.rateLimiting;
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// Registers the global guards in order: ' + (rl ? 'rate limit, ' : '') + 'authentication, ' + (shared ? 'tenant, ' : '') + 'authorization (deny by default).',
    "import { Global, Module } from '@nestjs/common';",
    "import { APP_GUARD } from '@nestjs/core';",
    rl && "import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';",
    sharesRateLimits(m) && "import { CacheService } from '../cache/cache.service.generated.js';\nimport { SharedRateLimit } from '../cache/shared-rate-limit.generated.js';",
    rl && "import { loadConfig } from '../config/configuration.generated.js';",
    "import { TokenVerifier } from './auth/token-verifier.generated.js';",
    "import { AuthenticationGuard } from './guards/authentication.guard.generated.js';",
    "import { AuthorizationGuard } from './guards/authorization.guard.generated.js';",
    "import { PoliciesController } from './policies/policies.controller.generated.js';",
    m.security.accessRules && "import { AccessRulesController } from './policies/access-rules.controller.generated.js';\nimport { AccessRulesService } from './policies/access-rules.service.generated.js';",
    shared && "import { TenantGuard } from '../tenancy/tenant.guard.generated.js';",
    '',
    rl && 'const config = loadConfig();\n',
    '@Global()',
    '@Module({',
    sharesRateLimits(m) ? `  imports: [
    ThrottlerModule.forRootAsync({
      inject: [CacheService],
      useFactory: (cache: CacheService) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: config.rateLimit.perMinute }],
        skipIf: () => !config.rateLimit.enabled,
        storage: new SharedRateLimit(cache),
      }),
    }),
  ],` : rl ? `  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: config.rateLimit.perMinute }],
      skipIf: () => !config.rateLimit.enabled,
    }),
  ],` : '  imports: [],',
    m.security.accessRules ? '  controllers: [PoliciesController, AccessRulesController],' : '  controllers: [PoliciesController],',
    '  providers: [',
    '    TokenVerifier,',
    m.security.accessRules && '    AccessRulesService,',
    rl && '    { provide: APP_GUARD, useClass: ThrottlerGuard },',
    '    { provide: APP_GUARD, useClass: AuthenticationGuard },',
    shared && '    { provide: APP_GUARD, useClass: TenantGuard },',
    '    { provide: APP_GUARD, useClass: AuthorizationGuard },',
    '  ],',
    m.security.accessRules ? '  exports: [TokenVerifier, AccessRulesService],' : '  exports: [TokenVerifier],',
    '})',
    'export class SecurityModule {}',
  ));
}
