/**
 * Access rules at runtime (ADR 0072): `security.accessRules: true`. The policies of the code stay the base; an administrator
 * can change, while the application runs, which roles grant a permission and what one person may do.
 */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines } from '../shared/code.js';

const multi = (m: ProjectModel): boolean => m.tenancy.mode !== 'single';

/** Rules can widen access for everyone, so with tenants only the platform role manages them. */
export function accessRulesRoute(m: ProjectModel): { readonly controller: string; readonly path: string; readonly permission: string; readonly role: string } {
  const area = multi(m) ? 'platform' : 'admin';
  return { controller: `${area}/access-rules`, path: `/api/${area}/access-rules`, permission: `${area}:access-rules`, role: multi(m) ? m.tenancy.platformRole : 'ROLE_ADMIN' };
}

/** apps/api/src/security/policies/access-rules.generated.ts */
export function accessRules(m: ProjectModel): string {
  const tenants = multi(m);
  return file(`${GENERATED_TS}
// Access rules (ADR 0072): how rules made at runtime change the policies of the code. A role rule changes which roles grant
// a permission; a rule for a person is about that person only, and a person who is denied stays denied. Rules never change
// field policies, row policies${tenants ? ', tenants' : ''} or public access.

export interface AccessRule {
  readonly id: string;
  /** A permission (article:update), every permission of an entity (article:*), or * (deny only). */
  readonly permission: string;
  readonly effect: 'allow' | 'deny';
  /** Exactly one of role and subject. The role * stands for every role (deny only). */
  readonly role: string | null;
  readonly subject: string | null;${tenants ? '\n  /** Only in this tenant; null: in every tenant. */\n  readonly tenantId: string | null;' : ''}
  readonly expiresAt: Date | null;
}

export interface Caller {
  readonly subject: string | undefined;${tenants ? '\n  readonly tenantId: string | undefined;' : ''}
}

export interface RuleDecision {
  readonly allowed: boolean;
  /** The rules that say something about this caller. Empty: the policy of the code decided alone. */
  readonly rules: readonly string[];
}

const covers = (pattern: string, permission: string): boolean => pattern === '*' || pattern === permission || (pattern.endsWith(':*') && permission.startsWith(pattern.slice(0, -1)));

let active: readonly AccessRule[] = [];

/** Puts the rules into force in this process. */
export function useAccessRules(rules: readonly AccessRule[]): void {
  active = rules;
}

/** Decides for a caller who holds \`roles\`, when \`granting\` are the roles of the policy in the code. */
export function decide(permission: string, granting: readonly string[], roles: readonly string[], caller: Caller, rules: readonly AccessRule[] = active, now = Date.now()): RuleDecision {
  const inForce = rules.filter(r => covers(r.permission, permission) && (r.expiresAt === null || r.expiresAt.getTime() > now)${tenants ? ' && (r.tenantId === null || r.tenantId === caller.tenantId)' : ''});
  const personal = caller.subject === undefined ? [] : inForce.filter(r => r.subject === caller.subject);
  if (personal.length) return { allowed: personal.every(r => r.effect === 'allow'), rules: personal.map(r => r.id) };
  const named = (effect: string): Set<string | null> => new Set(inForce.filter(r => r.role !== null && r.effect === effect).map(r => r.role));
  const denied = named('deny');
  const grants = [...(denied.has('*') ? [] : granting), ...named('allow')].filter(role => !denied.has(role));
  return {
    allowed: grants.some(role => role !== null && roles.includes(role)),
    rules: inForce.filter(r => r.role === '*' || (r.role !== null && roles.includes(r.role))).map(r => r.id),
  };
}
`);
}

/** apps/api/src/security/policies/access-rules.generated.spec.ts */
export function accessRulesSpec(m: ProjectModel): string {
  const tenants = multi(m);
  return file(`${GENERATED_TS}
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decide, type AccessRule } from './access-rules.generated.js';

const NOW = Date.parse('2026-01-01T00:00:00Z');
let id = 0;
const rule = (effect: 'allow' | 'deny', who: Partial<AccessRule>): AccessRule => ({ id: String(id += 1), permission: 'article:update', effect, role: null, subject: null,${tenants ? ' tenantId: null,' : ''} expiresAt: null, ...who });
/** Whether 'ann' with these roles may, when the code grants the permission to EDITOR and ADMIN. */
const may = (roles: string[], rules: AccessRule[], permission = 'article:update'): boolean => decide(permission, ['EDITOR', 'ADMIN'], roles, { subject: 'ann'${tenants ? ", tenantId: 'one'" : ''} }, rules, NOW).allowed;

describe('access rules', () => {
  it('leave the policy of the code alone when nothing applies', () => {
    assert.deepEqual([may(['EDITOR'], []), may(['USER'], [])], [true, false]);
    const other = [rule('deny', { role: 'EDITOR', permission: 'article:delete' }), rule('allow', { role: 'USER', permission: 'articles:*' }), rule('deny', { subject: 'bob' })];
    assert.deepEqual([may(['EDITOR'], other), may(['USER'], other)], [true, false]);
  });

  it('change which roles grant a permission; another role of the same person still counts', () => {
    const rules = [rule('deny', { role: 'EDITOR' }), rule('allow', { role: 'USER' })];
    assert.deepEqual([may(['EDITOR'], rules), may(['USER'], rules), may(['EDITOR', 'ADMIN'], rules)], [false, true, true]);
  });

  it('close a permission for everyone except one role', () => {
    const rules = [rule('deny', { role: '*' }), rule('allow', { role: 'FINANCE' })];
    assert.deepEqual([may(['ADMIN'], rules), may(['FINANCE'], rules)], [false, true]);
  });

  it('deny when the same role is both allowed and denied', () => {
    assert.equal(may(['USER'], [rule('allow', { role: 'USER' }), rule('deny', { role: 'USER' })]), false);
  });

  it('put a person before the roles, and a denied person stays denied', () => {
    assert.equal(may(['ADMIN'], [rule('deny', { subject: 'ann' })]), false);
    assert.equal(may([], [rule('allow', { subject: 'ann' }), rule('deny', { role: '*' })]), true);
    assert.equal(may(['ADMIN'], [rule('allow', { subject: 'ann' }), rule('deny', { subject: 'ann' })]), false);
  });

  it('take patterns, end at their time${tenants ? ', and stay in their tenant' : ''}', () => {
    assert.equal(may(['ADMIN'], [rule('deny', { subject: 'ann', permission: 'article:*' })]), false);
    assert.equal(may(['ADMIN'], [rule('deny', { subject: 'ann', permission: '*' })]), false);
    assert.equal(may(['ADMIN'], [rule('deny', { subject: 'ann', expiresAt: new Date(NOW) })]), true);
    assert.equal(may(['ADMIN'], [rule('deny', { subject: 'ann', expiresAt: new Date(NOW + 1) })]), false);${tenants ? `
    assert.equal(may(['ADMIN'], [rule('deny', { subject: 'ann', tenantId: 'two' })]), true);
    assert.equal(may(['ADMIN'], [rule('deny', { subject: 'ann', tenantId: 'one' })]), false);` : ''}
  });

  it('name the rules that spoke about the caller', () => {
    const [mine, other] = [rule('deny', { role: 'USER' }), rule('deny', { role: 'GUEST' })];
    assert.deepEqual(decide('article:update', ['USER'], ['USER'], { subject: undefined${tenants ? ', tenantId: undefined' : ''} }, [mine, other], NOW), { allowed: false, rules: [mine.id] });
  });
});
`);
}

/** apps/api/src/security/policies/access-rules.service.generated.ts */
export function accessRulesService(m: ProjectModel): string {
  const tenants = multi(m);
  const fields = [['permission', 'rule.permission'], ['effect', 'rule.effect'], ['role', 'rule.role ?? null'], ['subject', 'rule.subject ?? null'], ...(tenants ? [['tenant_id', 'rule.tenantId ?? null']] : []), ['reason', 'rule.reason'], ['active', 'rule.active ?? true'], ['expires_at', 'rule.expiresAt ?? null']] as const;
  const columns = fields.map(([column]) => column).join(', ');
  const count = fields.length;
  const marks = fields.map((_, i) => `$${i + 1}`).join(', ');
  const assignments = fields.map(([column], i) => `${column} = $${i + 1}`).join(', ');
  const values = `[${fields.map(([, value]) => value).join(', ')}`;
  return file(`${GENERATED_TS}
// Stores access rules and keeps them in memory (ADR 0072). The guards ask fresh() before they decide: a change made on
// another replica counts here after at most ACCESS_RULES_REFRESH_MS, also on a platform that freezes idle processes.
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AuditService } from '../../audit/audit.service.generated.js';
import { currentContext } from '../../common/request-context/request-context.generated.js';
import { loadConfig } from '../../config/configuration.generated.js';
import { useAccessRules, type AccessRule } from './access-rules.generated.js';
import { GENERATED_POLICIES, MANAGE_ACCESS_RULES, PLATFORM_PERMISSIONS, POLICIES } from './policies.generated.js';

export interface AccessRuleInput {
  permission: string;
  effect: 'allow' | 'deny';
  role?: string | null;
  subject?: string | null;${tenants ? '\n  tenantId?: string | null;' : ''}
  reason: string;
  active?: boolean;
  expiresAt?: string | null;
}

export interface AccessRuleView {
  id: string;
  permission: string;
  effect: 'allow' | 'deny';
  role: string | null;
  subject: string | null;${tenants ? '\n  tenantId: string | null;' : ''}
  reason: string;
  active: boolean;
  expiresAt: string | null;
  version: number;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

interface Row {
  id: string; permission: string; effect: 'allow' | 'deny'; role: string | null; subject: string | null;${tenants ? ' tenant_id: string | null;' : ''} reason: string; active: boolean;
  expires_at: Date | null; version: number; created_at: Date; created_by: string | null; updated_at: Date; updated_by: string | null;
}

const MAX_RULES = 1000;
/** While the database cannot be read, the last known rules hold for this long. After that nobody gets in. */
const LONGEST_STALE_MS = 5 * 60_000;
const COLUMNS = 'id, ${columns}, version, created_at, created_by, updated_at, updated_by';

const view = (r: Row): AccessRuleView => ({
  id: r.id, permission: r.permission, effect: r.effect, role: r.role, subject: r.subject,${tenants ? ' tenantId: r.tenant_id,' : ''} reason: r.reason, active: r.active,
  expiresAt: r.expires_at === null ? null : new Date(r.expires_at).toISOString(), version: r.version,
  createdAt: new Date(r.created_at).toISOString(), createdBy: r.created_by, updatedAt: new Date(r.updated_at).toISOString(), updatedBy: r.updated_by,
});
const actor = (): string | null => currentContext()?.principal?.subject ?? null;

@Injectable()
export class AccessRulesService {
  private readonly refreshMs = loadConfig().accessRules.refreshMs;
  private readonly logger = new Logger('AccessRules');
  private checkedAt = -Infinity;
  private loadedAt = -Infinity;
  private loading: Promise<void> | undefined;

  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly audit: AuditService) {}

  /** Returns when the rules in memory are recent enough to decide with. */
  async fresh(): Promise<void> {
    if (Date.now() - this.checkedAt < this.refreshMs) return;
    this.loading ??= this.load().finally(() => { this.loading = undefined; });
    await this.loading;
  }

  async list(filter: { permission?: string | undefined; subject?: string | undefined; role?: string | undefined }): Promise<AccessRuleView[]> {
    const rows: Row[] = await this.dataSource.query(
      \`SELECT \${COLUMNS} FROM access_rule WHERE ($1::text IS NULL OR permission = $1) AND ($2::text IS NULL OR subject = $2) AND ($3::text IS NULL OR role = $3) ORDER BY created_at, id\`,
      [filter.permission ?? null, filter.subject ?? null, filter.role ?? null],
    );
    return rows.map(view);
  }

  async create(rule: AccessRuleInput): Promise<AccessRuleView> {
    await this.check(rule);
    const row = await this.dataSource.transaction(async manager => {
      // One at a time, so that the limit holds.
      await manager.query("SELECT pg_advisory_xact_lock(hashtext('stackfoundry:access_rule'))");
      const [{ n }] = await manager.query('SELECT count(*)::int AS n FROM access_rule') as [{ n: number }];
      if (n >= MAX_RULES) throw new ConflictException(\`There can be at most \${MAX_RULES} access rules. Delete old ones first.\`);
      const [created] = await manager.query(
        \`INSERT INTO access_rule (${columns}, created_by, updated_by) VALUES (${marks}, $${count + 1}, $${count + 1}) RETURNING \${COLUMNS}\`,
        ${values}, actor()],
      ) as Row[];
      return created!;
    });
    return this.changed('created', row);
  }

  /** Replaces a rule. \`version\` is the one the caller read, so that two administrators do not overwrite each other. */
  async replace(id: string, version: number, rule: AccessRuleInput): Promise<AccessRuleView> {
    await this.check(rule);
    const [rows] = await this.dataSource.query(
      \`UPDATE access_rule SET ${assignments}, version = version + 1, updated_at = now(), updated_by = $${count + 1}
       WHERE id = $${count + 2} AND version = $${count + 3} RETURNING \${COLUMNS}\`,
      ${values}, actor(), id, version],
    ) as [Row[], number];
    if (!rows[0]) {
      const known: unknown[] = await this.dataSource.query('SELECT 1 FROM access_rule WHERE id = $1', [id]);
      if (known.length === 0) throw new NotFoundException('There is no access rule with this id.');
      throw new ConflictException('Somebody else changed this rule. Read it again and repeat your change.');
    }
    return this.changed('updated', rows[0]);
  }

  async remove(id: string): Promise<void> {
    const [rows] = await this.dataSource.query(\`DELETE FROM access_rule WHERE id = $1 RETURNING \${COLUMNS}\`, [id]) as [Row[], number];
    if (!rows[0]) throw new NotFoundException('There is no access rule with this id.');
    await this.changed('deleted', rows[0]);
  }

  /** Refuses rules that would do nothing, open what the code keeps closed, or lock the administrators out. */
  private async check(rule: AccessRuleInput): Promise<void> {
    const { permission, effect } = rule;
    if ((rule.role ?? null) === null === ((rule.subject ?? null) === null)) throw new BadRequestException('Name either a role or a subject.');
    if (rule.expiresAt != null && Date.parse(rule.expiresAt) <= Date.now()) throw new BadRequestException('expiresAt must be in the future.');
    if (effect === 'allow' && (permission === '*' || rule.role === '*')) throw new BadRequestException('The wildcard * is for deny rules only. Allow named permissions to named roles.');
    if (permission === MANAGE_ACCESS_RULES || PLATFORM_PERMISSIONS.has(permission)) throw new BadRequestException('This permission is decided by the code only.');
    if (permission.endsWith(':*')) {
      if (!Object.keys(POLICIES).some(p => p.startsWith(permission.slice(0, -1)))) throw new BadRequestException('There is no such permission.');
    } else if (permission !== '*') {
      if (!Object.hasOwn(POLICIES, permission)) throw new BadRequestException('There is no such permission.');
      if (Object.hasOwn(GENERATED_POLICIES, permission) && GENERATED_POLICIES[permission]!.public) throw new BadRequestException('This permission is public: nobody signs in for it, so no rule can apply.');
    }${tenants ? `
    if (rule.tenantId != null) {
      const known: unknown[] = await this.dataSource.query('SELECT 1 FROM tenant WHERE id = $1', [rule.tenantId]);
      if (known.length === 0) throw new BadRequestException('There is no tenant with this id.');
    }` : '\n    await Promise.resolve();'}
  }

  /** Writes a change to the audit log and puts it into force here at once. */
  private async changed(what: 'created' | 'updated' | 'deleted', row: Row): Promise<AccessRuleView> {
    const rule = view(row);
    const { id, permission, effect, role, subject, reason, active, expiresAt } = rule;
    await this.audit.security(\`access-rule.\${what}\`, 'success', { id, permission, effect, role, subject,${tenants ? ' tenant: rule.tenantId,' : ''} reason, active, expiresAt });
    this.checkedAt = -Infinity;
    // A load that began before the change does not count.
    await this.loading?.catch(() => undefined);
    this.checkedAt = -Infinity;
    await this.fresh();
    return rule;
  }

  private async load(): Promise<void> {
    try {
      const rows: Row[] = await this.dataSource.query(\`SELECT \${COLUMNS} FROM access_rule WHERE active AND (expires_at IS NULL OR expires_at > now())\`);
      useAccessRules(rows.map((r): AccessRule => ({ id: r.id, permission: r.permission, effect: r.effect, role: r.role, subject: r.subject,${tenants ? ' tenantId: r.tenant_id,' : ''} expiresAt: r.expires_at === null ? null : new Date(r.expires_at) })));
      this.loadedAt = Date.now();
    } catch (error) {
      this.logger.error({ msg: 'access rules not read', error: error instanceof Error ? error.message : String(error) });
      if (Date.now() - this.loadedAt > LONGEST_STALE_MS) throw new ServiceUnavailableException('Access cannot be checked at the moment. Try again shortly.');
    }
    this.checkedAt = Date.now();
  }
}
`);
}

/** apps/api/src/security/policies/access-rules.controller.generated.ts */
export function accessRulesController(m: ProjectModel): string {
  const tenants = multi(m);
  const r = accessRulesRoute(m);
  return file(lines(
    GENERATED_TS,
    `// Access rules for ${r.role} (ADR 0072). Every change needs a reason and is in the audit log.`,
    "import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';",
    "import * as api from '@nestjs/swagger';",
    "import * as v from 'class-validator';",
    `import { RequirePermission${tenants ? ', TenantScope' : ''} } from '../decorators.generated.js';`,
    "import { AccessRulesService, type AccessRuleView } from './access-rules.service.generated.js';",
    '',
    'const ROLE = /^(\\*|[A-Za-z][A-Za-z0-9_.:-]{0,63})$/;',
    'const PERMISSION = /^(\\*|[a-z][a-z0-9-]*:(\\*|[a-z][a-z0-9-]*))$/;',
    "const FILTERS = ['permission', 'subject', 'role'];",
    '',
    'export class AccessRuleDto {',
    "  @api.ApiProperty({ maxLength: 128, description: 'A permission such as article:update, article:* for all of an entity, or * (deny only)' })",
    '  @v.MaxLength(128)',
    '  @v.Matches(PERMISSION)',
    '  permission!: string;',
    '',
    "  @api.ApiProperty({ enum: ['allow', 'deny'] })",
    "  @v.IsIn(['allow', 'deny'])",
    "  effect!: 'allow' | 'deny';",
    '',
    "  @api.ApiPropertyOptional({ type: String, nullable: true, description: 'Either a role (* for every role, deny only) or a subject' })",
    '  @v.IsOptional()',
    '  @v.Matches(ROLE)',
    '  role?: string | null;',
    '',
    "  @api.ApiPropertyOptional({ type: String, nullable: true, maxLength: 255, description: 'The sub claim of one person or client' })",
    '  @v.IsOptional()',
    '  @v.IsString()',
    '  @v.Length(1, 255)',
    '  subject?: string | null;',
    '',
    ...(tenants ? [
      "  @api.ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'Only in this tenant; empty for every tenant' })",
      '  @v.IsOptional()',
      '  @v.IsUUID()',
      '  tenantId?: string | null;',
      '',
    ] : []),
    "  @api.ApiProperty({ minLength: 3, maxLength: 500, description: 'Why; kept in the audit log' })",
    '  @v.IsString()',
    '  @v.Length(3, 500)',
    '  reason!: string;',
    '',
    '  @api.ApiPropertyOptional({ default: true })',
    '  @v.IsOptional()',
    '  @v.IsBoolean()',
    '  active?: boolean;',
    '',
    "  @api.ApiPropertyOptional({ type: String, format: 'date-time', nullable: true, description: 'The rule ends by itself at this time' })",
    '  @v.IsOptional()',
    '  @v.IsISO8601({ strict: true, strictSeparator: true })',
    '  @v.Matches(/T.*(Z|[+-]\\d{2}:\\d{2})$/)',
    '  expiresAt?: string | null;',
    '}',
    '',
    'export class ReplaceAccessRuleDto extends AccessRuleDto {',
    "  @api.ApiProperty({ minimum: 1, description: 'The version you read; if it changed since, the answer is 409' })",
    '  @v.IsInt()',
    '  @v.Min(1)',
    '  version!: number;',
    '}',
    '',
    `@api.ApiTags('${tenants ? 'Platform' : 'Admin'}')`,
    '@api.ApiBearerAuth()',
    tenants && "@TenantScope('none')",
    `@Controller('${r.controller}')`,
    'export class AccessRulesController {',
    '  constructor(private readonly rules: AccessRulesService) {}',
    '',
    '  @Get()',
    `  @RequirePermission('${r.permission}')`,
    "  @api.ApiOkResponse({ description: 'Every rule, also those that are switched off or have ended, oldest first' })",
    '  list(@Query() query: Record<string, unknown>): Promise<AccessRuleView[]> {',
    '    for (const [name, value] of Object.entries(query)) {',
    "      if (!FILTERS.includes(name)) throw new BadRequestException(`Unknown parameter '${name}'.`);",
    "      if (typeof value !== 'string' || value.length > 255) throw new BadRequestException(`Parameter '${name}' must be given once, as text.`);",
    '    }',
    '    return this.rules.list(query as { permission?: string; subject?: string; role?: string });',
    '  }',
    '',
    '  @Post()',
    `  @RequirePermission('${r.permission}')`,
    "  @api.ApiCreatedResponse({ description: 'The rule; in force on every replica within seconds' })",
    '  create(@Body() body: AccessRuleDto): Promise<AccessRuleView> {',
    '    return this.rules.create(body);',
    '  }',
    '',
    "  @Put(':id')",
    `  @RequirePermission('${r.permission}')`,
    "  @api.ApiOkResponse({ description: 'The changed rule' })",
    "  @api.ApiConflictResponse({ description: 'Somebody else changed it' })",
    "  replace(@Param('id', ParseUUIDPipe) id: string, @Body() body: ReplaceAccessRuleDto): Promise<AccessRuleView> {",
    '    const { version, ...rule } = body;',
    '    return this.rules.replace(id, version, rule);',
    '  }',
    '',
    "  @Delete(':id')",
    '  @HttpCode(204)',
    `  @RequirePermission('${r.permission}')`,
    "  @api.ApiNoContentResponse({ description: 'Deleted' })",
    "  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {",
    '    return this.rules.remove(id);',
    '  }',
    '}',
  ));
}

/** The access rule part of the OpenAPI contract. */
export function accessRuleSchemas(m: ProjectModel): Record<string, unknown> {
  const text = { type: 'string' };
  const time = { type: 'string', format: 'date-time' };
  const nullable = (schema: Record<string, unknown>) => ({ ...schema, nullable: true });
  const input = {
    permission: { type: 'string', maxLength: 128 }, effect: { type: 'string', enum: ['allow', 'deny'] }, role: nullable({ type: 'string', maxLength: 64 }), subject: nullable({ type: 'string', maxLength: 255 }),
    ...(multi(m) ? { tenantId: nullable({ type: 'string', format: 'uuid' }) } : {}), reason: { type: 'string', minLength: 3, maxLength: 500 }, active: { type: 'boolean', default: true }, expiresAt: nullable(time),
  };
  const view = { id: { type: 'string', format: 'uuid' }, ...input, version: { type: 'integer' }, createdAt: time, createdBy: nullable(text), updatedAt: time, updatedBy: nullable(text) };
  return {
    AccessRule: { type: 'object', required: Object.keys(view), properties: view },
    CreateAccessRule: { type: 'object', additionalProperties: false, required: ['permission', 'effect', 'reason'], properties: input },
    ReplaceAccessRule: { type: 'object', additionalProperties: false, required: ['permission', 'effect', 'reason', 'version'], properties: { ...input, version: { type: 'integer', minimum: 1 } } },
  };
}

/** disaster-recovery/runbooks/access-rules.md */
export function accessRulesRunbook(m: ProjectModel): string {
  const r = accessRulesRoute(m);
  return file(`# Access rules (${m.title})

Rules made while the application runs are in the table \`access_rule\` (ADR 0072). They are part of every database backup.
\`GET ${r.path}\` (${r.role}) lists them.

## After a restore: check this before you open the application

A restore brings back the rules of the restore point. **Somebody who was denied after that point has access again**, and
access that was given later is gone.

1. Keep the audit log of the damaged database if it can still be read:
   \`SELECT occurred_at, actor, action, details FROM audit_log WHERE action LIKE 'access-rule.%' AND occurred_at > '<restore point>' ORDER BY id;\`
   If it cannot, use the logs of your platform or ask the administrators.
2. Make the later changes again, **the deny rules first**.
3. Only then let users in.

## Somebody must lose access now

Create a rule with \`"effect": "deny"\`, \`"permission": "*"\` and their \`subject\`. It counts on every replica within
ACCESS_RULES_REFRESH_MS (5 seconds). Open event streams end after at most 15 minutes; restart the API to end them at once.
Then disable the account at the identity provider, which is what stops them everywhere.

## A rule locked out the wrong people

Set \`active\` to \`false\` or delete the rule. The permission to manage rules cannot be denied by a rule, so ${r.role} always gets
in. If nobody has that role: \`UPDATE access_rule SET active = false;\` as the owner of the database.

## The API answers 503 "Access cannot be checked"

The rules could not be read from the database for five minutes. The API refuses everybody instead of guessing. Restore the
connection to the database.
`);
}

/** tests/generated/security/access-rules.test.ts */
export function accessRulesTest(m: ProjectModel): string {
  const tenants = multi(m);
  const r = accessRulesRoute(m);
  const none = tenants ? ', tenant: null' : '';
  const e = m.entities.find(x => x.scope === 'tenant' && x.actions.includes('read') && x.actions.includes('delete') && !x.publicActions.length && x.policy.rows !== 'owner')
    ?? m.entities.find(x => x.actions.includes('read') && !x.publicActions.includes('read'))!;
  const read = `${e.kebab}:read`;
  const role = (e.policy.roles['read'] ?? ['ROLE_USER'])[0]!;
  const open = m.entities.flatMap(x => x.publicActions.map(a => `${x.kebab}:${a}`))[0];
  return file(`${GENERATED_TS}
// Access rules at runtime (ADR 0072): they change who may do what within the limits of the code, on every replica, and every
// change is in the audit log.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import { DataSource } from 'typeorm';
import { AuditService } from '../../../apps/api/src/audit/audit.service.generated.js';
import { useAccessRules } from '../../../apps/api/src/security/policies/access-rules.generated.js';
import { AccessRulesService, type AccessRuleView } from '../../../apps/api/src/security/policies/access-rules.service.generated.js';
import { startTestApp, type TestApp } from '../support/test-app.js';

const RULES = '${r.path}';
const LIST = '/api/${e.resource}';

describe('access rules', () => {
  let t: TestApp;
  let manager: string;

  before(async () => {
    t = await startTestApp({ ACCESS_RULES_REFRESH_MS: '200' });
    manager = await t.${tenants ? 'platformAdmin' : 'admin'}();
  });
  afterEach(async () => {
    await t.dataSource.query('DELETE FROM access_rule');
    await new Promise(resolve => setTimeout(resolve, 210));
  });
  after(async () => { await t?.close(); });

  const send = (method: string, path: string, body?: unknown, token = manager) => t.request(method, RULES + path, { token, body${none} });
  const add = async (rule: Record<string, unknown>): Promise<AccessRuleView> => {
    const res = await send('POST', '', { permission: '${read}', reason: 'test', ...rule });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body as AccessRuleView;
  };
  const reads = async (token: string): Promise<number> => (await t.request('GET', LIST, { token })).status;

  it('take a role its permission and give it to another, at once', async () => {
    const [reader, support] = [await t.token(['${role}']), await t.token(['ROLE_SUPPORT'])];
    assert.deepEqual([await reads(reader), await reads(support)], [200, 403]);
    await add({ effect: 'deny', role: '${role}' });
    const allow = await add({ effect: 'allow', role: 'ROLE_SUPPORT' });
    assert.deepEqual([await reads(reader), await reads(support)], [403, 200]);
    assert.equal((await send('DELETE', '/' + allow.id)).status, 204);
    assert.equal(await reads(support), 403);
  });

  it('shut one person out of everything without touching the others', async () => {
    const subject = 'rule-' + randomUUID();
    const token = await t.admin({ sub: subject });
    assert.equal(await reads(token), 200);
    await add({ permission: '*', effect: 'deny', subject });
    assert.equal(await reads(token), 403);
    assert.equal((await t.request('GET', '/api/admin/policies', { token })).status, 403);
    assert.equal(await reads(await t.admin()), 200);
  });

  it('count after a change on another replica, and end at their time', async () => {
    const token = await t.token(['${role}']);
    assert.equal(await reads(token), 200);
    await t.dataSource.query("INSERT INTO access_rule (permission, effect, role, reason, expires_at) VALUES ('${read}', 'deny', '*', 'test', now() + interval '900 milliseconds')");
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(await reads(token), 403);
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.equal(await reads(token), 200);
  });
${tenants ? `
  it('stay in their tenant', async () => {
    const other = await t.createTenant();
    const token = await t.token(['${role}']);
    await add({ effect: 'deny', role: '*', tenantId: other });
    assert.equal(await reads(token), 200);
    await add({ effect: 'deny', role: '*', tenantId: t.tenantId });
    assert.equal(await reads(token), 403);
    assert.equal((await send('POST', '', { permission: '${read}', effect: 'deny', role: '*', reason: 'test', tenantId: randomUUID() })).status, 400);
  });
` : ''}
  it('show in the simulation exactly what the API does', async () => {
    const subject = 'rule-' + randomUUID();
    const rule = await add({ effect: 'deny', subject });
    const admin = await t.admin();
    const simulate = async (body: Record<string, unknown>) => ((await t.request('POST', '/api/admin/policies/simulate', { token: admin, body: { roles: ['${role}'],${tenants ? ` tenantRoles: ['${role}'],` : ''} permissions: ['${read}'], ...body } })).body as { allowed: boolean; reason: string; rules: string[] }[])[0]!;
    const mine = await simulate({ subject });
    assert.deepEqual([mine.allowed, mine.reason, mine.rules], [false, 'rule', [rule.id]]);
    const others = await simulate({});
    assert.deepEqual([others.allowed, others.reason, others.rules], [true, 'granted', []]);
    assert.equal(await reads(await t.token(['${role}'], { sub: subject })), 403);
  });

  it('cannot open what the code keeps closed, or lock the administrators out', async () => {
    const wrong: Record<string, unknown>[] = [
      { effect: 'allow', role: '*' }, { effect: 'allow', role: 'ROLE_X', permission: '*' }, { effect: 'deny', role: '*', permission: '${r.permission}' },
      { effect: 'allow', role: 'ROLE_X', permission: 'nothing:read' }, { effect: 'allow', role: 'ROLE_X', permission: 'nothing:*' }, { effect: 'allow', role: 'ROLE_X', permission: 'constructor' },
      { effect: 'allow' }, { effect: 'allow', role: 'ROLE_X', subject: 'x' }, { effect: 'maybe', role: 'ROLE_X' }, { effect: 'deny', role: 'ROLE_X', reason: '' },
      { effect: 'deny', role: 'ROLE_X', expiresAt: '2020-01-01T00:00:00Z' }, { effect: 'deny', role: 'ROLE_X', extra: 1 },${tenants ? `
      { effect: 'allow', role: 'ROLE_X', permission: 'platform:tenants' },` : ''}${open ? `
      { effect: 'deny', role: '*', permission: '${open}' },` : ''}
    ];
    for (const rule of wrong) assert.equal((await send('POST', '', { permission: '${read}', reason: 'test', ...rule })).status, 400, JSON.stringify(rule));
    await add({ permission: '*', effect: 'deny', role: '*' });
    assert.equal((await send('GET', '')).status, 200, '* does not cover the rules themselves');
  });

  it('are for ${r.role} only, and each change says who and why', async () => {
    const outsider = await t.${tenants ? 'admin()' : "token(['ROLE_USER'])"};
    const rule = await add({ effect: 'deny', role: 'ROLE_X', reason: 'left the company' });
    for (const [method, path, body] of [['GET', '', undefined], ['POST', '', { permission: '${read}', effect: 'allow', role: 'ROLE_X', reason: 'test' }], ['PUT', '/' + rule.id, { ...rule }], ['DELETE', '/' + rule.id, undefined]] as const) {
      assert.equal((await send(method, path, body, outsider)).status, 403, method);
      assert.equal((await t.request(method, RULES + path, { body${none} })).status, 401, method);
    }
    const { permission, effect, role } = rule;
    const change = { permission, effect, role, reason: 'came back', active: false, version: rule.version };
    const changed = await send('PUT', '/' + rule.id, change);
    assert.deepEqual([changed.status, (changed.body as AccessRuleView).version, (changed.body as AccessRuleView).active], [200, 2, false]);
    assert.equal((await send('PUT', '/' + rule.id, change)).status, 409);
    assert.equal((await send('PUT', '/' + randomUUID(), change)).status, 404);
    assert.equal((await send('DELETE', '/' + rule.id)).status, 204);
    assert.equal((await send('DELETE', '/' + rule.id)).status, 404);
    const log = await t.dataSource.query("SELECT action, actor, details->>'reason' AS reason FROM audit_log WHERE details->>'id' = $1 ORDER BY id", [rule.id]) as { action: string; actor: string | null; reason: string }[];
    assert.deepEqual(log.map(x => [x.action, x.reason]), [['access-rule.created', 'left the company'], ['access-rule.updated', 'came back'], ['access-rule.deleted', 'came back']]);
    assert.ok(log.every(x => x.actor));
  });

  it('refuse everybody when they were never read, instead of guessing', async () => {
    const broken = { query: () => Promise.reject(new Error('connection refused')) } as unknown as DataSource;
    await assert.rejects(new AccessRulesService(broken, t.app.get(AuditService)).fresh(), /cannot be checked/);
    useAccessRules([]);
  });
});
`);
}
