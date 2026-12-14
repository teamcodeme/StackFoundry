import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines } from '../shared/code.js';

/**
 * The signed-in caller as the web frontend needs it (P4, full-stack mode): GET /api/account returns the subject,
 * roles and the permissions the policies grant them (for the selected tenant in shared tenancy), and
 * GET /api/account/tenants lists the active tenants they belong to. The frontend only uses these to hide what the
 * API would refuse anyway: every request is still authorised by the API.
 */

/** apps/api/src/account/account.controller.generated.ts */
export function accountController(m: ProjectModel): string {
  const shared = m.tenancy.mode === 'shared';
  return file(lines(
    GENERATED_TS,
    "import { Controller, Get, UnauthorizedException } from '@nestjs/common';",
    "import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';",
    shared ? "import { InjectDataSource } from '@nestjs/typeorm';" : undefined,
    shared ? "import type { DataSource } from 'typeorm';" : undefined,
    `import { Authenticated${shared ? ', TenantScope' : ''} } from '../security/decorators.generated.js';`,
    "import { FIELD_POLICIES, POLICIES, effectiveRoles, hiddenFields, isAllowed, readOnlyFields } from '../security/policies/policies.generated.js';",
    "import { currentContext, type Principal } from '../common/request-context/request-context.generated.js';",
    '',
    'export interface AccountView {',
    '  subject: string;',
    '  username: string | null;',
    '  roles: string[];',
    shared ? '  /** The tenant the permissions apply to (X-Tenant-ID), or null without one. */\n  tenantId: string | null;' : undefined,
    '  permissions: string[];',
    '  /** Per entity with field policies: fields hidden from the caller, and fields they may not set. */',
    '  fields: Record<string, { hidden: string[]; readOnly: string[] }>;',
    '}',
    shared ? lines('', 'export interface TenantMembershipView {', '  id: string;', '  slug: string;', '  name: string;', '  roles: string[];', '}') : undefined,
    '',
    'function principal(): Principal {',
    '  const p = currentContext()?.principal;',
    "  if (!p) throw new UnauthorizedException('Authentication required.');",
    '  return p;',
    '}',
    '',
    "@ApiTags('Account')",
    '@ApiBearerAuth()',
    shared ? "@TenantScope('global')" : undefined,
    "@Controller('account')",
    'export class AccountController {',
    shared ? '  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}\n' : undefined,
    '  @Get()',
    '  @Authenticated()',
    '  me(): AccountView {',
    '    const p = principal();',
    shared
      ? `    const tenant = currentContext()?.tenant;\n    // Same rule as the authorization guard: tenant roles from membership, plus the platform role from the token.\n    const roles = (permission: string) => effectiveRoles(permission, p.roles, tenant?.roles ?? []);`
      : '    const roles = (permission: string) => effectiveRoles(permission, p.roles);',
    "    const username = typeof p.claims['preferred_username'] === 'string' ? p.claims['preferred_username'] : null;",
    '    return {',
    '      subject: p.subject,',
    '      username,',
    '      roles: [...p.roles],',
    shared ? '      tenantId: tenant?.id ?? null,' : undefined,
    '      permissions: Object.keys(POLICIES).filter(permission => isAllowed(roles(permission), permission)).sort(),',
    '      fields: Object.fromEntries(Object.keys(FIELD_POLICIES).sort().map(entity => [entity, {',
    '        hidden: hiddenFields(entity, roles(`${entity}:read`)),',
    '        readOnly: readOnlyFields(entity, roles(`${entity}:update`)),',
    '      }])),',
    '    };',
    '  }',
    shared ? lines(
      '',
      "  @Get('tenants')",
      '  @Authenticated()',
      "  @TenantScope('none')",
      '  async tenants(): Promise<TenantMembershipView[]> {',
      '    return this.dataSource.query(',
      "      \"SELECT t.id, t.slug, t.name, m.roles FROM tenant_member m JOIN tenant t ON t.id = m.tenant_id WHERE m.subject = $1 AND t.status = 'active' ORDER BY t.name, t.id LIMIT 200\",",
      '      [principal().subject],',
      '    );',
      '  }',
    ) : undefined,
    '}',
  ));
}

/** apps/api/src/account/account.module.generated.ts */
export function accountModule(): string {
  return file(`${GENERATED_TS}
import { Module } from '@nestjs/common';
import { AccountController } from './account.controller.generated.js';

@Module({ controllers: [AccountController] })
export class AccountModule {}
`);
}
