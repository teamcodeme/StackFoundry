import type { ProjectModel } from '../model.js';
import { GENERATED_TS, SCAFFOLD_TS, file, lines, q } from '../shared/code.js';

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
export const TenantScope = (scope: 'tenant' | 'global' | 'none'): ${m.frontend ? 'ClassDecorator & MethodDecorator' : 'ClassDecorator'} => SetMetadata(TENANT_SCOPE, scope);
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
export function authenticationGuard(): string {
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
      if (ctx) ctx.principal = principal;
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
  const shared = m.tenancy.mode === 'shared';
  return file(`${GENERATED_TS}
// Global guard: deny by default. A non-public handler must declare a permission, and the caller must hold a role
// that grants it (security/policies/policies.generated.ts merged with policy-extensions.ts).${shared ? `
// Shared tenancy: roles come from the caller's membership in the selected tenant (tenant_member.roles). From the
// token only the platform role (${m.tenancy.platformRole}) counts, for the platform API and shared reference data.` : ''}
import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ${m.frontend ? 'AUTHENTICATED, ' : ''}IS_PUBLIC, PERMISSION } from '../decorators.generated.js';
import { isAllowed } from '../policies/policies.generated.js';
import { currentContext } from '../../common/request-context/request-context.generated.js';
import { AuditService } from '../../audit/audit.service.generated.js';

@Injectable()
export class AuthorizationGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly audit: AuditService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const permission = this.reflector.get<string | undefined>(PERMISSION, context.getHandler());
    const principal = currentContext()?.principal;${m.frontend ? `
    if (!permission && principal && this.reflector.get<boolean | undefined>(AUTHENTICATED, context.getHandler()) === true) return true;` : ''}
    if (permission && principal && isAllowed(${shared ? `[...(currentContext()?.tenant?.roles ?? []), ...principal.roles.filter(role => role === ${q(m.tenancy.platformRole)})]` : 'principal.roles'}, permission)) return true;
    await this.audit.security('authorization.denied', 'failure', { permission: permission ?? null });
    throw new ForbiddenException('You do not have permission to perform this action.');
  }
}
`);
}

/** apps/api/src/security/policies/policies.generated.ts — permissions per entity action from the IR. */
export function policies(m: ProjectModel): string {
  const rows = m.entities.flatMap(e => e.actions.map(a => {
    const perm = `${e.kebab}:${a}`;
    const isPublic = e.publicActions.includes(a);
    const platform = m.tenancy.mode === 'shared' && e.scope === 'global';
    const roles = platform
      ? (a === 'read' ? ['ROLE_USER', 'ROLE_ADMIN', m.tenancy.platformRole] : [m.tenancy.platformRole])
      : a === 'read' ? ['ROLE_USER', 'ROLE_ADMIN'] : ['ROLE_ADMIN'];
    return `  ${q(perm)}: { public: ${isPublic}, roles: [${roles.map(q).join(', ')}] },`;
  }));
  if (m.tenancy.mode === 'shared') {
    rows.push(`  'platform:tenants': { public: false, roles: [${q(m.tenancy.platformRole)}] },`);
  }
  return file(`${GENERATED_TS}
// Default policy: authenticated users may read, administrators may write. GDL \`open\` actions are public.${m.tenancy.mode === 'shared' ? `
// Shared tenancy: ROLE_USER/ROLE_ADMIN are tenant roles (membership); shared reference data and the platform API
// are written only with the platform role ${m.tenancy.platformRole} from the token.` : ''}
// Change grants in policy-extensions.ts (yours); this file is regenerated from the schema.
import { POLICY_EXTENSIONS } from './policy-extensions.js';

export interface PermissionPolicy {
  readonly public: boolean;
  readonly roles: readonly string[];
}

export const GENERATED_POLICIES: Readonly<Record<string, PermissionPolicy>> = {
${rows.join('\n')}
};

/** Effective policies: extensions replace the generated entry for the same permission. */
export const POLICIES: Readonly<Record<string, PermissionPolicy>> = Object.freeze({ ...GENERATED_POLICIES, ...POLICY_EXTENSIONS });

export function isAllowed(roles: readonly string[], permission: string): boolean {
  const policy = Object.prototype.hasOwnProperty.call(POLICIES, permission) ? POLICIES[permission] : undefined;
  if (!policy) return false;
  return policy.roles.some(role => roles.includes(role));
}
`);
}

/** apps/api/src/security/policies/policy-extensions.ts — custom, scaffolded once. */
export function policyExtensions(): string {
  return file(`${SCAFFOLD_TS}
// Override or add permission policies here. An entry replaces the generated policy with the same key, for example:
//   'post:create': { public: false, roles: ['ROLE_EDITOR', 'ROLE_ADMIN'] },
// Public access is decided by the schema (GDL \`open\`), not here: the \`public\` flag is informational.
import type { PermissionPolicy } from './policies.generated.js';

export const POLICY_EXTENSIONS: Readonly<Record<string, PermissionPolicy>> = {};
`);
}

/** apps/api/src/security/security.module.generated.ts */
export function securityModule(m: ProjectModel): string {
  const rl = m.security.rateLimiting;
  const shared = m.tenancy.mode === 'shared';
  return file(lines(
    GENERATED_TS,
    '// Registers the global guards in order: ' + (rl ? 'rate limit, ' : '') + 'authentication, ' + (shared ? 'tenant, ' : '') + 'authorization (deny by default).',
    "import { Global, Module } from '@nestjs/common';",
    "import { APP_GUARD } from '@nestjs/core';",
    rl && "import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';",
    rl && "import { loadConfig } from '../config/configuration.generated.js';",
    "import { TokenVerifier } from './auth/token-verifier.generated.js';",
    "import { AuthenticationGuard } from './guards/authentication.guard.generated.js';",
    "import { AuthorizationGuard } from './guards/authorization.guard.generated.js';",
    shared && "import { TenantGuard } from '../tenancy/tenant.guard.generated.js';",
    '',
    rl && 'const config = loadConfig();\n',
    '@Global()',
    '@Module({',
    rl ? `  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: config.rateLimit.perMinute }],
      skipIf: () => !config.rateLimit.enabled,
    }),
  ],` : '  imports: [],',
    '  providers: [',
    '    TokenVerifier,',
    rl && '    { provide: APP_GUARD, useClass: ThrottlerGuard },',
    '    { provide: APP_GUARD, useClass: AuthenticationGuard },',
    shared && '    { provide: APP_GUARD, useClass: TenantGuard },',
    '    { provide: APP_GUARD, useClass: AuthorizationGuard },',
    '  ],',
    '  exports: [TokenVerifier],',
    '})',
    'export class SecurityModule {}',
  ));
}
