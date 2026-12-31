import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file } from '../shared/code.js';

/** apps/api/src/audit/audit-log.entity.generated.ts */
export function auditEntity(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Append-only audit trail. The migration adds a trigger that rejects UPDATE and DELETE on this table.
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'audit_log' })
export class AuditLogEntry {
  @PrimaryGeneratedColumn('identity', { type: 'bigint', generatedIdentity: 'ALWAYS' })
  id!: string;

  @Column({ name: 'occurred_at', type: 'timestamptz', default: () => 'now()' })
  occurredAt!: Date;

  @Column({ name: 'request_id', type: 'varchar', length: 128, nullable: true })
  requestId!: string | null;

${m.tenancy.mode !== 'single' ? `  @Column({ name: 'tenant_id', type: 'uuid', nullable: true })
  tenantId!: string | null;

` : ''}  @Column({ type: 'varchar', length: 255, nullable: true })
  actor!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip!: string | null;

  @Column({ type: 'varchar', length: 64 })
  action!: string;

  @Column({ type: 'varchar', length: 128, nullable: true })
  resource!: string | null;

  @Column({ name: 'resource_id', type: 'varchar', length: 128, nullable: true })
  resourceId!: string | null;

  @Column({ type: 'varchar', length: 16 })
  outcome!: 'success' | 'failure';

  @Column({ type: 'jsonb', nullable: true })
  details!: Record<string, unknown> | null;
}
`);
}

/** apps/api/src/audit/audit.service.generated.ts */
export function auditService(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Records data changes and security events with actor, request id and client address (security.auditLog: ${m.security.auditLog}).
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { loadConfig } from '../config/configuration.generated.js';
import { currentContext } from '../common/request-context/request-context.generated.js';
import type { AuditLogEntry } from './audit-log.entity.generated.js';${m.observability.metrics ? "\nimport { observeSecurityEvent } from '../observability/metrics.generated.js';" : ''}

export type DataChange = 'create' | 'update' | 'delete' | 'restore' | 'draft' | 'publish' | 'receivers' | 'anonymize' | 'transition';

@Injectable()
export class AuditService {
  private readonly enabled = loadConfig().audit.enabled;
  private readonly logger = new Logger('Audit');

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** A data change on an entity. \`details\`: what the change itself says (a status and its remarks), never other field values. */
  async change(action: DataChange, resource: string, resourceId: string, details: Record<string, unknown> | null = null): Promise<void> {
    await this.write({ action: \`data.\${action}\`, resource, resourceId, outcome: 'success', details });
  }

  /** One record's data changes, newest first (at most 100)${m.tenancy.mode !== 'single' ? ', in the current tenant only' : ''}: the @Audited history endpoints. */
  async history(resource: string, resourceId: string): Promise<{ occurredAt: string; actor: string | null; action: string }[]> {
    const rows = await this.dataSource.query(
      "SELECT occurred_at, actor, action FROM audit_log WHERE resource = $1 AND resource_id = $2 AND action LIKE 'data.%'${m.tenancy.mode !== 'single' ? ' AND tenant_id IS NOT DISTINCT FROM $3' : ''} ORDER BY occurred_at DESC, id DESC LIMIT 100",
      [resource, resourceId${m.tenancy.mode !== 'single' ? ', currentContext()?.tenant?.id ?? null' : ''}],
    ) as { occurred_at: Date; actor: string | null; action: string }[];
    return rows.map(r => ({ occurredAt: new Date(r.occurred_at).toISOString(), actor: r.actor, action: r.action }));
  }

  /** One page of a record's data changes, newest first, with times to the microsecond, so that \`before\` finds its place again. */
  async timeline(resource: string, resourceId: string, limit: number, before?: string): Promise<{ items: { at: string; actor: string | null; action: string }[]; more: boolean }> {
    const rows = await this.dataSource.query(
      \`SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, actor, action FROM audit_log
        WHERE resource = $1 AND resource_id = $2 AND action LIKE 'data.%' AND ($3::timestamptz IS NULL OR occurred_at < $3::timestamptz)${m.tenancy.mode !== 'single' ? ' AND tenant_id IS NOT DISTINCT FROM $5' : ''}
        ORDER BY occurred_at DESC, id DESC LIMIT $4\`,
      [resource, resourceId, before ?? null, limit + 1${m.tenancy.mode !== 'single' ? ', currentContext()?.tenant?.id ?? null' : ''}],
    ) as { at: string; actor: string | null; action: string }[];
    return { items: rows.slice(0, limit), more: rows.length > limit };
  }

  /** A security event such as a rejected token or a denied permission. Never includes the token itself. */
  async security(action: string, outcome: 'success' | 'failure', details: Record<string, unknown> | null = null): Promise<void> {${m.observability.metrics ? `
    observeSecurityEvent(action, outcome);` : ''}
    await this.write({ action, resource: null, resourceId: null, outcome, details });
  }

  private async write(entry: Pick<AuditLogEntry, 'action' | 'resource' | 'resourceId' | 'outcome' | 'details'>): Promise<void> {
    if (!this.enabled) return;
    const ctx = currentContext();
    try {
      await this.dataSource.query(
${m.tenancy.mode !== 'single' ? `        'INSERT INTO audit_log (request_id, actor, ip, action, resource, resource_id, outcome, details, tenant_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [ctx?.requestId ?? null, ctx?.principal?.subject ?? null,` : `        'INSERT INTO audit_log (request_id, actor, ip, action, resource, resource_id, outcome, details) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [ctx?.requestId ?? null, ctx?.principal?.subject ?? null,`} ctx?.ip ?? null, entry.action, entry.resource, entry.resourceId, entry.outcome, entry.details === null ? null : JSON.stringify(entry.details)${m.tenancy.mode !== 'single' ? ', ctx?.tenant?.id ?? null' : ''}],
      );
    } catch {
      // Losing an audit record must be visible: log it (without the payload) and let monitoring alert.
      this.logger.error({ msg: 'audit write failed', action: entry.action, requestId: ctx?.requestId });
    }
  }
}
`);
}

/** apps/api/src/audit/audit.module.generated.ts */
export function auditModule(): string {
  return file(`${GENERATED_TS}
import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service.generated.js';
import { AuditHistoryController } from './audit-history.controller.generated.js';

@Global()
@Module({ controllers: [AuditHistoryController], providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
`);
}
