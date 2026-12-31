import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, q } from '../shared/code.js';

/**
 * Multi-tenancy (tenancy.mode shared or schema): tenant registry, membership, the tenant guard and the platform API.
 * Isolation itself is enforced by PostgreSQL: row-level security (shared) or one schema per tenant (schema), see the
 * migrations and the unit of work. This code decides which tenant a request may act for.
 */

/** apps/api/src/tenancy/tenant.entity.generated.ts */
export function tenantEntities(m?: ProjectModel): string {
  const perDatabase = m?.tenancy.mode === 'database';
  return file(`${GENERATED_TS}
// Tenant registry and membership. Platform tables: no row-level security, written only through the platform API.
import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

export type TenantStatus = ${perDatabase ? "'provisioning' | 'active' | 'suspended' | 'failed'" : "'active' | 'suspended'"};

@Entity({ name: 'tenant' })
export class Tenant {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 63 })
  slug!: string;

  @Column({ type: 'varchar', length: 200 })
  name!: string;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status!: TenantStatus;

  /** Most records per tenant-owned resource (e.g. { "products": 1000 }); missing = no limit. */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  quotas!: Record<string, number>;
${m?.tenancy.mode === 'hybrid' ? `
  /** Hybrid tenancy (ADR 0058): shared = rows in the pool database, dedicated = its own database, moving = not served. */
  @Column({ type: 'varchar', length: 16, default: 'shared' })
  placement!: 'shared' | 'dedicated' | 'moving';
` : ''}
  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}

/** A user (token subject) who belongs to a tenant, with the roles they hold there. */
@Entity({ name: 'tenant_member' })
export class TenantMember {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @PrimaryColumn({ type: 'varchar', length: 255 })
  subject!: string;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  roles!: string[];

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}
`);
}

/** apps/api/src/tenancy/tenant.guard.generated.ts */
export function tenantGuard(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Global guard after authentication, before authorization. Resolves the tenant named by the ${m.tenancy.header} header
// against the registry and the caller's membership; the id is a selector, never proof of access. Unknown tenants,
// suspended tenants and non-members get the same 403, so tenant ids cannot be probed.
import { BadRequestException, type CanActivate, type ExecutionContext, ForbiddenException, Injectable${m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid' ? ', ServiceUnavailableException' : ''} } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { IS_PUBLIC, TENANT_SCOPE } from '../security/decorators.generated.js';
import { currentContext } from '../common/request-context/request-context.generated.js';
import { AuditService } from '../audit/audit.service.generated.js';${m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid' ? "\nimport { TENANT_SCHEMA_VERSION } from '../database/tenant-databases.generated.js';" : ''}

export const TENANT_HEADER = ${q(m.tenancy.header.toLowerCase())};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const scope = this.reflector.getAllAndOverride<'tenant' | 'global' | 'none' | undefined>(TENANT_SCOPE, targets) ?? 'tenant';
    if (scope === 'none') return true;
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const raw = request.headers[TENANT_HEADER];
    if (raw === undefined && scope === 'global') return true;
    if (typeof raw !== 'string' || !UUID.test(raw)) {
      throw new BadRequestException(${q(`Send the ${m.tenancy.header} header with the id of your tenant.`)});
    }
    const tenantId = raw.toLowerCase();
    const ctx = currentContext();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) === true;
    const subject = ctx?.principal?.subject ?? null;
    const rows: { status: string; quotas: Record<string, number>; roles: string[] | null${m.tenancy.mode === 'database' ? '; schema_version: number' : m.tenancy.mode === 'hybrid' ? "; schema_version: number; placement: 'shared' | 'dedicated' | 'moving'" : ''} }[] = await this.dataSource.query(
      'SELECT t.status, t.quotas, ${m.tenancy.mode === 'database' ? 't.schema_version, ' : m.tenancy.mode === 'hybrid' ? 't.schema_version, t.placement, ' : ''}m.roles FROM tenant t LEFT JOIN tenant_member m ON m.tenant_id = t.id AND m.subject = $2 WHERE t.id = $1',
      [tenantId, subject],
    );
    const row = rows[0];
    // Public (GDL open) actions need an active tenant but no membership; everything else needs membership.
    const allowed = ctx !== undefined && row !== undefined && row.status === 'active' && (isPublic || row.roles !== null);
    if (!allowed) {
      await this.audit.security('tenant.denied', 'failure', { tenant: tenantId });
      throw new ForbiddenException('You are not a member of an active tenant with this id.');
    }${m.tenancy.mode === 'database' ? `
    // Database tenancy: a tenant database that is behind (or ahead of) this build's migrations is not used.
    if (row.schema_version !== TENANT_SCHEMA_VERSION) throw new ServiceUnavailableException('This tenant is being upgraded. Try again shortly.');` : ''}${m.tenancy.mode === 'hybrid' ? `
    // Hybrid tenancy (ADR 0058): a tenant being moved is not served; a dedicated database must be at this build's version.
    if (row.placement === 'moving' || (row.placement === 'dedicated' && row.schema_version !== TENANT_SCHEMA_VERSION)) throw new ServiceUnavailableException('This tenant is being moved or upgraded. Try again shortly.');
    if (row.placement !== 'shared' && row.placement !== 'dedicated') throw new ServiceUnavailableException('This tenant is not available.');` : ''}
    ctx.tenant = { id: tenantId, roles: isPublic && !subject ? [] : [...(row.roles ?? [])], quotas: { ...row.quotas }${m.tenancy.mode === 'hybrid' ? ', placement: row.placement' : ''} };
    return true;
  }
}
`);
}

/** apps/api/src/tenancy/tenancy.module.generated.ts */
export function tenancyModule(m: ProjectModel): string {
  const byRow = m.tenancy.mode === 'shared' || m.tenancy.mode === 'hybrid';
  return file(`${GENERATED_TS}
// The tenant guard is registered globally by SecurityModule; this module adds the platform API.${byRow ? `
// It also stops the start of a service that row-level security would not bind (ADR 0079).
import { Module, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';` : `
import { Module } from '@nestjs/common';`}
import { PlatformController } from '../platform/platform.controller.generated.js';
import { PlatformService } from '../platform/platform.service.generated.js';

@Module({
  controllers: [PlatformController],
  providers: [PlatformService],
})
export class TenancyModule${byRow ? ` implements OnModuleInit {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * PostgreSQL skips row-level security for superusers and roles with BYPASSRLS, without any sign of it. This runs
   * before the service listens and before its background work begins.
   */
  async onModuleInit(): Promise<void> {
    const [role]: { free: boolean }[] = await this.dataSource.query('SELECT rolsuper OR rolbypassrls AS free FROM pg_roles WHERE rolname = current_user');
    if (role?.free !== false) {
      throw new Error("The role in DATABASE_URL gets around row-level security, so tenants would see each other's records: use a role without SUPERUSER and BYPASSRLS.");
    }
  }
}` : ' {}'}
`);
}

/** apps/api/src/platform/dto/platform.dto.generated.ts */
export function platformDtos(m?: ProjectModel): string {
  const statuses = m?.tenancy.mode === 'database' ? "'provisioning' | 'active' | 'suspended' | 'failed'" : "'active' | 'suspended'";
  return file(`${GENERATED_TS}
import * as api from '@nestjs/swagger';
import * as v from 'class-validator';

export const ROLE_PATTERN = /^ROLE_[A-Z0-9_]{1,60}$/;

/** Tenant-owned resources a quota can limit (records per tenant). */
export const QUOTA_RESOURCES: readonly string[] = ${JSON.stringify((m?.entities ?? []).filter(e => e.scope === 'tenant' && e.actions.includes('create')).map(e => e.resource).sort()).replace(/"/g, "'").replace(/,/g, ', ')};
export const MAX_QUOTA = 1_000_000_000;

export class PutQuotasDto {
  @api.ApiProperty({ type: 'object', additionalProperties: { type: 'integer', minimum: 0, maximum: 1_000_000_000 }, example: { [QUOTA_RESOURCES[0] ?? 'records']: 1000 }, description: 'Most records per resource; a resource left out has no limit. Replaces the current quotas.' })
  @v.IsObject()
  quotas!: Record<string, number>;
}

export class QuotasResponseDto {
  @api.ApiProperty({ type: 'object', additionalProperties: { type: 'integer' } })
  quotas!: Record<string, number>;
}
export const SUBJECT_PATTERN = /^[A-Za-z0-9._@:|+-]{1,255}$/;

export class CreateTenantDto {
  @api.ApiProperty({ pattern: '^[a-z0-9][a-z0-9-]{1,62}$', example: 'acme' })
  @v.IsString()
  @v.Matches(/^[a-z0-9][a-z0-9-]{1,62}$/)
  slug!: string;

  @api.ApiProperty({ minLength: 1, maxLength: 200, example: 'Acme Ltd' })
  @v.IsString()
  @v.Length(1, 200)
  name!: string;
}

export class UpdateTenantDto {
  @api.ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @v.IsOptional()
  @v.IsString()
  @v.Length(1, 200)
  name?: string;

  @api.ApiPropertyOptional({ enum: ['active', 'suspended'], description: 'Suspended tenants cannot be used until reactivated.' })
  @v.IsOptional()
  @v.IsIn(['active', 'suspended'])
  status?: 'active' | 'suspended';
}

export class PutMemberDto {
  @api.ApiProperty({ type: [String], example: ['ROLE_USER'], description: 'Roles in this tenant (ROLE_*), at most 20.' })
  @v.IsArray()
  @v.ArrayMaxSize(20)
  @v.ArrayUnique()
  @v.Matches(ROLE_PATTERN, { each: true })
  roles!: string[];
}

export class TenantResponseDto {
  @api.ApiProperty({ format: 'uuid' }) id!: string;
  @api.ApiProperty() slug!: string;
  @api.ApiProperty() name!: string;
  @api.ApiProperty({ enum: [${statuses.replace(/ \| /g, ', ')}] }) status!: ${statuses};
  @api.ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class MemberResponseDto {
  @api.ApiProperty({ format: 'uuid' }) tenantId!: string;
  @api.ApiProperty() subject!: string;
  @api.ApiProperty({ type: [String] }) roles!: string[];
}
`);
}

/** apps/api/src/platform/platform.service.generated.ts */
export function platformService(m?: ProjectModel): string {
  const schema = m?.tenancy.mode === 'schema';
  const perDatabase = m?.tenancy.mode === 'database';
  return file(`${GENERATED_TS}
// Tenant lifecycle and membership. Tenants are never deleted here: offboarding (export, per-tenant restore, purge)
// is a reviewed procedure. Every change is audited.${schema ? ' Schema tenancy: creating a tenant also creates its schema.' : ''}${perDatabase ? `
// Database tenancy: a new tenant starts as provisioning; the tenant provisioner (owner credentials, not this API)
// creates its database and activates it. With DATABASE_MIGRATIONS_RUN (development) the API does it right away.` : ''}
import { BadRequestException, ${perDatabase ? 'ConflictException, ' : ''}Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service.generated.js';${perDatabase ? "\nimport { loadDatabaseConfig } from '../config/configuration.generated.js';" : ''}
import { Tenant, TenantMember } from '../tenancy/tenant.entity.generated.js';
import { MAX_QUOTA, QUOTA_RESOURCES, type CreateTenantDto, type MemberResponseDto, type PutMemberDto, type PutQuotasDto, type QuotasResponseDto, type TenantResponseDto, type UpdateTenantDto } from './dto/platform.dto.generated.js';

const toTenant = (t: Tenant): TenantResponseDto => ({ id: t.id, slug: t.slug, name: t.name, status: t.status, createdAt: t.createdAt.toISOString() });
const toMember = (m: TenantMember): MemberResponseDto => ({ tenantId: m.tenantId, subject: m.subject, roles: [...m.roles] });

@Injectable()
export class PlatformService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly audit: AuditService) {}

  async listTenants(): Promise<TenantResponseDto[]> {
    const rows = await this.dataSource.getRepository(Tenant).find({ order: { createdAt: 'ASC', id: 'ASC' }, take: 1000 });
    return rows.map(toTenant);
  }

  async getTenant(id: string): Promise<TenantResponseDto> {
    return toTenant(await this.load(id));
  }

  async createTenant(dto: CreateTenantDto): Promise<TenantResponseDto> {
${schema ? `    // Registry row and schema in one transaction: a failure leaves neither, so retrying is safe. The database
    // function creates the schema with the current tenant tables; this role needs no DDL rights of its own.
    const saved = await this.dataSource.transaction(async manager => {
      const tenant = await manager.getRepository(Tenant).save(manager.getRepository(Tenant).create({ slug: dto.slug, name: dto.name, status: 'active' }));
      await manager.query('SELECT provision_tenant_schema($1)', [tenant.id]);
      return tenant;
    });` : `    const saved = await this.dataSource.getRepository(Tenant).save(this.dataSource.getRepository(Tenant).create({ slug: dto.slug, name: dto.name, status: ${perDatabase ? "'provisioning'" : "'active'"} }));`}
    await this.audit.change('create', 'tenant', saved.id);${perDatabase ? `
    if (loadDatabaseConfig().migrationsRun) {
      const { TenantMigrator } = await import('../database/tenant-migrator.generated.js');
      const migrator = await TenantMigrator.open();
      try { await migrator.provision(saved.id); } finally { await migrator.close(); }
    }` : ''}
    return this.getTenant(saved.id);
  }

  async updateTenant(id: string, dto: UpdateTenantDto): Promise<TenantResponseDto> {
    const tenant = await this.load(id);${perDatabase ? `
    // Only the tenant migrator activates a tenant: its database must exist and be at this build's version.
    if (dto.status !== undefined && (tenant.status === 'provisioning' || tenant.status === 'failed')) throw new ConflictException('The tenant database is not provisioned yet.');` : ''}
    if (dto.name !== undefined) tenant.name = dto.name;
    if (dto.status !== undefined) tenant.status = dto.status;
    await this.dataSource.getRepository(Tenant).save(tenant);
    await this.audit.change('update', 'tenant', id);
    return toTenant(tenant);
  }

  async getQuotas(id: string): Promise<QuotasResponseDto> {
    return { quotas: { ...(await this.load(id)).quotas } };
  }

  /** Replaces the tenant's quotas. Lowering a limit below current usage blocks new records; nothing is deleted. */
  async putQuotas(id: string, dto: PutQuotasDto): Promise<QuotasResponseDto> {
    const tenant = await this.load(id);
    const quotas: Record<string, number> = {};
    for (const [resource, limit] of Object.entries(dto.quotas)) {
      if (!QUOTA_RESOURCES.includes(resource)) throw new BadRequestException(\`Unknown resource \${resource.slice(0, 64)}; quotas apply to: \${QUOTA_RESOURCES.join(', ')}.\`);
      if (!Number.isInteger(limit) || limit < 0 || limit > MAX_QUOTA) throw new BadRequestException(\`The quota for \${resource} must be an integer from 0 to \${MAX_QUOTA}.\`);
      quotas[resource] = limit;
    }
    tenant.quotas = quotas;
    await this.dataSource.getRepository(Tenant).save(tenant);
    await this.audit.change('update', 'tenant_quota', id);
    return { quotas };
  }

  async listMembers(tenantId: string): Promise<MemberResponseDto[]> {
    await this.load(tenantId);
    const rows = await this.dataSource.getRepository(TenantMember).find({ where: { tenantId }, order: { subject: 'ASC' }, take: 10000 });
    return rows.map(toMember);
  }

  async putMember(tenantId: string, subject: string, dto: PutMemberDto): Promise<MemberResponseDto> {
    await this.load(tenantId);
    await this.dataSource.query(
      'INSERT INTO tenant_member (tenant_id, subject, roles) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, subject) DO UPDATE SET roles = EXCLUDED.roles',
      [tenantId, subject, dto.roles],
    );
    await this.audit.change('update', 'tenant_member', \`\${tenantId}/\${subject}\`.slice(0, 128));
    return { tenantId, subject, roles: [...dto.roles] };
  }

  async removeMember(tenantId: string, subject: string): Promise<void> {
    const result = await this.dataSource.getRepository(TenantMember).delete({ tenantId, subject });
    if (!result.affected) throw new NotFoundException('Member not found.');
    await this.audit.change('delete', 'tenant_member', \`\${tenantId}/\${subject}\`.slice(0, 128));
  }

  private async load(id: string): Promise<Tenant> {
    const tenant = await this.dataSource.getRepository(Tenant).findOneBy({ id });
    if (!tenant) throw new NotFoundException('Tenant not found.');
    return tenant;
  }
}
`);
}

/** apps/api/src/platform/platform.controller.generated.ts */
export function platformController(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Platform API: manage tenants and their members. Needs the platform role (${m.tenancy.platformRole}) in the access
// token; tenant roles never grant it. No tenant header is used here.
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import * as api from '@nestjs/swagger';
import { RequirePermission, TenantScope } from '../security/decorators.generated.js';
import { PlatformService } from './platform.service.generated.js';
import { CreateTenantDto, MemberResponseDto, PutMemberDto, PutQuotasDto, QuotasResponseDto, SUBJECT_PATTERN, TenantResponseDto, UpdateTenantDto } from './dto/platform.dto.generated.js';

const PERMISSION = 'platform:tenants';
const subjectOf = (raw: string): string => {
  if (!SUBJECT_PATTERN.test(raw)) throw new BadRequestException('Invalid subject.');
  return raw;
};

@api.ApiTags('Platform')
@api.ApiBearerAuth()
@api.ApiUnauthorizedResponse({ description: 'Missing or invalid token' })
@api.ApiForbiddenResponse({ description: 'Needs the platform role' })
@TenantScope('none')
@Controller('platform/tenants')
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  @RequirePermission(PERMISSION)
  @api.ApiOkResponse({ type: [TenantResponseDto] })
  list(): Promise<TenantResponseDto[]> {
    return this.platform.listTenants();
  }

  @Post()
  @RequirePermission(PERMISSION)
  @api.ApiCreatedResponse({ type: TenantResponseDto })
  @api.ApiConflictResponse({ description: 'Slug already used' })
  create(@Body() dto: CreateTenantDto): Promise<TenantResponseDto> {
    return this.platform.createTenant(dto);
  }

  @Get(':id')
  @RequirePermission(PERMISSION)
  @api.ApiOkResponse({ type: TenantResponseDto })
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<TenantResponseDto> {
    return this.platform.getTenant(id);
  }

  @Patch(':id')
  @RequirePermission(PERMISSION)
  @api.ApiOkResponse({ type: TenantResponseDto })
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateTenantDto): Promise<TenantResponseDto> {
    return this.platform.updateTenant(id, dto);
  }

  @Get(':id/quotas')
  @RequirePermission(PERMISSION)
  @api.ApiOkResponse({ type: QuotasResponseDto })
  quotas(@Param('id', new ParseUUIDPipe()) id: string): Promise<QuotasResponseDto> {
    return this.platform.getQuotas(id);
  }

  @Put(':id/quotas')
  @RequirePermission(PERMISSION)
  @api.ApiOkResponse({ type: QuotasResponseDto })
  @api.ApiBadRequestResponse({ description: 'Unknown resource or invalid limit' })
  putQuotas(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: PutQuotasDto): Promise<QuotasResponseDto> {
    return this.platform.putQuotas(id, dto);
  }

  @Get(':id/members')
  @RequirePermission(PERMISSION)
  @api.ApiOkResponse({ type: [MemberResponseDto] })
  members(@Param('id', new ParseUUIDPipe()) id: string): Promise<MemberResponseDto[]> {
    return this.platform.listMembers(id);
  }

  @Put(':id/members/:subject')
  @RequirePermission(PERMISSION)
  @api.ApiOkResponse({ type: MemberResponseDto })
  putMember(@Param('id', new ParseUUIDPipe()) id: string, @Param('subject') subject: string, @Body() dto: PutMemberDto): Promise<MemberResponseDto> {
    return this.platform.putMember(id, subjectOf(subject), dto);
  }

  @Delete(':id/members/:subject')
  @HttpCode(204)
  @RequirePermission(PERMISSION)
  @api.ApiNoContentResponse({ description: 'Removed' })
  removeMember(@Param('id', new ParseUUIDPipe()) id: string, @Param('subject') subject: string): Promise<void> {
    return this.platform.removeMember(id, subjectOf(subject));
  }
}
`);
}

/** apps/api/src/tenancy/quotas.generated.ts — per-tenant record quotas, enforced on create. */
export function quotasFile(): string {
  return file(`${GENERATED_TS}
// Tenant quotas (P4): the platform API sets the most records a tenant may hold per resource; creating one more is
// refused with 409. The check runs in the create's transaction, after a per-tenant, per-resource lock, so
// concurrent creates cannot overshoot. The count is the tenant's own rows (row-level security, schema or database).
import { ConflictException } from '@nestjs/common';
import type { EntityManager, EntityTarget, ObjectLiteral } from 'typeorm';
import { currentContext } from '../common/request-context/request-context.generated.js';

export async function enforceQuota<T extends ObjectLiteral>(manager: EntityManager, resource: string, entity: EntityTarget<T>): Promise<void> {
  const tenant = currentContext()?.tenant;
  const limit = tenant?.quotas?.[resource];
  if (!tenant || limit === undefined) return;
  await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [\`quota:\${tenant.id}:\${resource}\`]);
  const used = await manager.count(entity);
  if (used >= limit) throw new ConflictException(\`This tenant has reached its quota for \${resource} (\${limit} records).\`);
}
`);
}
