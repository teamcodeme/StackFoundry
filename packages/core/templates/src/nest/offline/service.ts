import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { MAX_SYNC_PAGE, SYNC_PERMISSION, recordShape, syncEntities } from './model.js';

/** apps/api/src/sync/sync.resources.generated.ts */
export function syncResources(m: ProjectModel): string {
  const entities = syncEntities(m);
  return file(lines(
    GENERATED_TS,
    '// The resources offline clients may keep (ADR 0077), with the services that read them.',
    "import type { ModuleRef } from '@nestjs/core';",
    "import type { ListQuery } from '../common/query/list-query.generated.js';",
    ...entities.map(e => `import { ${e.name}Service } from '../modules/${m.domain}/entities/${e.kebab}/services/${e.kebab}.service.js';`),
    '',
    'export interface SyncResource {',
    '  readonly resource: string;',
    '  readonly policyEntity: string;',
    '  readonly permission: string;',
    '  /** Reading it needs no permission. */',
    '  readonly open: boolean;',
    '  /** Changes when a release changes how the records look. */',
    '  readonly shape: string;',
    '  /** The records the caller may read, without the fields the caller may not see. */',
    '  readonly service: { findRows(query: ListQuery): Promise<readonly { readonly id: string }[]> };',
    '}',
    '',
    'export function syncResources(modules: ModuleRef): readonly SyncResource[] {',
    '  return [',
    ...entities.map(e => `    { resource: ${q(e.resource)}, policyEntity: ${q(e.kebab)}, permission: ${q(`${e.kebab}:read`)}, open: ${e.publicActions.includes('read')}, shape: ${q(recordShape(e))}, service: modules.get(${e.name}Service, { strict: false }) },`),
    '  ];',
    '}',
  ));
}

/** apps/api/src/sync/sync.service.generated.ts */
export function syncService(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const page = Math.min(MAX_SYNC_PAGE, m.security.maxPageSize);
  return file(`${GENERATED_TS}
// What changed since a device last asked (ADR 0077). Every record is read through the service of its entity as the caller,
// so a device holds exactly what the API would show its user.
//
// A cursor first walks through the records in the order of their ids, then through the changes since that walk began. The
// order of changes is the id of their transaction: only transactions older than every running one are given out, so none
// can appear behind the cursor later.
import { createHash } from 'node:crypto';
import { BadRequestException, ForbiddenException, GoneException, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
${multi ? "import { currentContext } from '../common/request-context/request-context.generated.js';\n" : ''}import { loadConfig } from '../config/configuration.generated.js';
import { currentRoles, currentRowOwner, hiddenFields, isAllowed } from '../security/policies/policies.generated.js';
import { FIRST_REVISION } from './record-writes.generated.js';
import { syncResources, type SyncResource } from './sync.resources.generated.js';

export const MAX_SYNC_PAGE = ${page};
const DAY = 86_400_000;
const HOUR = 3_600_000;
const START_AGAIN = 'Start again without a cursor.';

export interface SyncChange {
  readonly resource: string;
  readonly id: string;
  readonly revision: string;
  /** null: deleted, or no longer visible to the caller. */
  readonly record: object | null;
}

export interface SyncPage {
  readonly cursor: string;
  /** false: the caller has everything up to now. */
  readonly more: boolean;
  readonly changes: readonly SyncChange[];
}

/** Where a device is. Not a secret and not trusted: it only says what the caller is told next. */
interface Position {
  /** The database it belongs to, and what the caller could see. */
  readonly epoch: string;
  readonly view: string;
  /** Changes from this transaction on are still to come; within it, those after \`after\`. */
  readonly xid: string;
  readonly after: readonly [resource: string, id: string] | null;
  /** When the device was last known to be up to date. */
  readonly at: number;
  /** While the records are walked through: which resource, and the last id. */
  readonly walk: readonly [resource: number, id: string | null] | null;
}

interface ChangeRow { resource: string; id: string; xid: string; revision: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value);

function isPosition(value: unknown): value is Position {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  const pair = (x: unknown): x is [unknown, unknown] => Array.isArray(x) && x.length === 2;
  return text(p['epoch'], /^[0-9a-f:-]{1,64}$/) && text(p['view'], /^[0-9a-f]{32}$/) && text(p['xid'], /^\\d{1,19}$/) && Number.isSafeInteger(p['at'])
    && (p['after'] === null || (pair(p['after']) && text(p['after'][0], /^[a-z0-9-]{1,128}$/) && text(p['after'][1], UUID)))
    && (p['walk'] === null || (pair(p['walk']) && Number.isSafeInteger(p['walk'][0]) && (p['walk'][0] as number) >= 0 && (p['walk'][1] === null || text(p['walk'][1], UUID))));
}

const encode = (position: Position): string => Buffer.from(JSON.stringify(position)).toString('base64url');

function decode(cursor: string): Position {
  let value: unknown;
  try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { /* refused below */ }
  if (!isPosition(value)) throw new BadRequestException('cursor must be the cursor of an earlier answer.');
  return value;
}

@Injectable()
export class SyncService implements OnModuleInit {
  private readonly logger = new Logger(SyncService.name);
  private readonly retentionDays = loadConfig().sync.retentionDays;
  private resources: readonly SyncResource[] = [];
  private forgotAt = 0;
  private timelineKnown = true;

  constructor(private readonly modules: ModuleRef, @InjectDataSource() private readonly dataSource: DataSource) {}

  onModuleInit(): void { this.resources = syncResources(this.modules); }

  async pull(cursor: string | undefined, names: readonly string[] | undefined, size = MAX_SYNC_PAGE): Promise<SyncPage> {
    const resources = this.chosen(names);
    const [epoch, view] = [await this.epoch(), this.view(resources)];
    let position: Position;
    if (cursor === undefined) {
      const [now]: { xid: string }[] = await this.dataSource.query('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xid');
      position = { epoch, view, xid: now!.xid, after: null, at: Date.now(), walk: [0, null] };
    } else {
      position = decode(cursor);
      if (position.epoch !== epoch) throw new GoneException(\`The database was restored. \${START_AGAIN}\`);
      if (position.view !== view) throw new GoneException(\`What you may see has changed. \${START_AGAIN}\`);
      if (Date.now() - position.at > this.retentionDays * DAY) throw new GoneException(\`This device was away for more than \${this.retentionDays} days. \${START_AGAIN}\`);
    }
    await this.forget();
    return position.walk ? this.walk(position, position.walk, resources, size) : this.changes(position, resources, size);
  }

  private chosen(names: readonly string[] | undefined): readonly SyncResource[] {
    const readable = (r: SyncResource) => r.open || isAllowed(currentRoles(r.permission), r.permission);
    if (names === undefined) return this.resources.filter(readable);
    const unknown = names.find(name => !this.resources.some(r => r.resource === name));
    if (unknown !== undefined) throw new BadRequestException(\`'\${unknown.slice(0, 64)}' cannot be kept offline.\`);
    const chosen = this.resources.filter(r => names.includes(r.resource));
    const closed = chosen.find(r => !readable(r));
    if (closed) throw new ForbiddenException(\`You do not have permission to read '\${closed.resource}'.\`);
    return chosen;
  }

  /** What decides which records and fields the caller gets. A change of it does not change any record, so a device could not notice. */
  private view(resources: readonly SyncResource[]): string {
    const parts = resources.map(r => [r.resource, r.shape, hiddenFields(r.policyEntity, currentRoles(r.permission)), currentRowOwner(r.policyEntity, 'read') ?? null]);
    return createHash('sha256').update(JSON.stringify([${multi ? 'currentContext()?.tenant?.id, ' : ''}parts])).digest('hex').slice(0, 32);
  }

  /** Names this database. A restored one gets another name: its past is not the past that devices know. */
  private async epoch(): Promise<string> {
    const read = (): Promise<{ epoch: string }[]> => this.dataSource.query('SELECT epoch FROM sync_state');
    let [state] = await read();
    if (!state) {
      await this.dataSource.query('INSERT INTO sync_state (id) VALUES (true) ON CONFLICT DO NOTHING');
      [state] = await read();
    }
    return \`\${state!.epoch}:\${await this.timeline()}\`;
  }

  /** PostgreSQL starts a new timeline at a point-in-time recovery, and when a standby takes over, which may lack the last changes. */
  private async timeline(): Promise<number> {
    if (!this.timelineKnown) return 0;
    try {
      const [row]: { timeline: number }[] = await this.dataSource.query('SELECT timeline_id AS timeline FROM pg_control_checkpoint()');
      return row!.timeline;
    } catch (err) {
      // 42501: a managed database may not allow it. The runbook says what to do after a recovery there.
      if ((err as { driverError?: { code?: string } }).driverError?.code !== '42501') throw err;
      this.timelineKnown = false;
      this.logger.warn('pg_control_checkpoint() is not allowed: after a point-in-time recovery, empty sync_state (see the offline clients runbook).');
      return 0;
    }
  }

  /** The records, by resource and id. One that changed since the walk began is left out: it comes with the changes. */
  private async walk(position: Position, start: readonly [number, string | null], resources: readonly SyncResource[], size: number): Promise<SyncPage> {
    let [index, last] = start;
    const changes: SyncChange[] = [];
    let room = size;
    while (room > 0 && index < resources.length) {
      const { resource, service } = resources[index]!;
      const rows = await service.findRows({ page: 0, size: room, sort: [{ column: 'id', direction: 'ASC' }], where: last === null ? [] : [{ column: 'id', op: 'gt', value: last }] });
      const known: { id: string; revision: string; settled: boolean }[] = rows.length ? await this.dataSource.query(
        'SELECT resource_id AS id, revision, xid < $3::xid8 AS settled FROM sync_change WHERE resource = $1 AND resource_id = ANY($2)', [resource, rows.map(r => r.id), position.xid],
      ) : [];
      const states = new Map(known.map(k => [k.id, k]));
      for (const record of rows) {
        const state = states.get(record.id);
        if (state?.settled !== false) changes.push({ resource, id: record.id, revision: state?.revision ?? FIRST_REVISION, record });
      }
      if (rows.length < room) { index++; last = null; } else last = rows.at(-1)!.id;
      room -= rows.length;
    }
    const walk = index < resources.length ? [index, last] as const : null;
    return { cursor: encode({ ...position, walk }), more: true, changes };
  }

  private async changes(position: Position, resources: readonly SyncResource[], size: number): Promise<SyncPage> {
    const now = Date.now();
    const [resource, id] = position.after ?? ['', FIRST_REVISION];
    const rows: ChangeRow[] = await this.dataSource.query(
      \`SELECT resource, resource_id AS id, xid::text AS xid, revision FROM sync_change
       WHERE (xid, resource, resource_id) > ($1::xid8, $2, $3::uuid) AND xid < pg_snapshot_xmin(pg_current_snapshot())
         AND resource = ANY($4)${multi ? ' AND (tenant_id = $6 OR tenant_id IS NULL)' : ''}
       ORDER BY xid, resource, resource_id LIMIT $5\`,
      [position.xid, resource, id, resources.map(r => r.resource), size + 1${multi ? ', currentContext()?.tenant?.id ?? null' : ''}],
    );
    const more = rows.length > size;
    const page = rows.slice(0, size);
    // Read after the revisions: a record can be newer than its revision, never older.
    const records = new Map<string, object>();
    for (const r of resources) {
      const ids = page.filter(row => row.resource === r.resource).map(row => row.id);
      if (ids.length === 0) continue;
      const found = await r.service.findRows({ page: 0, size: ids.length, sort: [], where: [{ column: 'id', op: 'in', value: ids }] });
      for (const record of found) records.set(\`\${r.resource}/\${record.id}\`, record);
    }
    const last = page.at(-1);
    return {
      cursor: encode({ ...position, ...(last ? { xid: last.xid, after: [last.resource, last.id] as const } : {}), ...(more ? {} : { at: now }) }),
      more,
      changes: page.map(row => ({ resource: row.resource, id: row.id, revision: row.revision, record: records.get(\`\${row.resource}/\${row.id}\`) ?? null })),
    };
  }

  /** Forgets old deletions, at most once an hour. A day later than cursors expire, for transactions that took long. */
  private async forget(): Promise<void> {
    if (Date.now() - this.forgotAt < HOUR) return;
    this.forgotAt = Date.now();
    await this.dataSource.query('DELETE FROM sync_change WHERE deleted AND changed_at < now() - make_interval(days => $1)', [this.retentionDays + 1]);
  }
}
`);
}

/** apps/api/src/sync/sync.controller.generated.ts */
export function syncController(): string {
  return file(lines(
    GENERATED_TS,
    '// GET /api/sync (ADR 0077). Reads only; devices send their changes to the normal routes.',
    "import { Controller, Get, Query } from '@nestjs/common';",
    "import * as api from '@nestjs/swagger';",
    "import { Type } from 'class-transformer';",
    "import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';",
    "import { RequirePermission } from '../security/decorators.generated.js';",
    "import { MAX_SYNC_PAGE, SyncService, type SyncPage } from './sync.service.generated.js';",
    '',
    'export class SyncQuery {',
    "  @api.ApiPropertyOptional({ maxLength: 1000, description: 'cursor of the last answer; without it, everything' })",
    '  @IsOptional() @IsString() @MaxLength(1000)',
    '  cursor?: string;',
    '',
    "  @api.ApiPropertyOptional({ maxLength: 4000, description: 'Comma-separated, the same in every request (default: all the caller may read)' })",
    '  @IsOptional() @MaxLength(4000) @Matches(/^[a-z0-9-]+(,[a-z0-9-]+)*$/)',
    '  resources?: string;',
    '',
    '  @api.ApiPropertyOptional({ minimum: 1, maximum: MAX_SYNC_PAGE })',
    '  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_SYNC_PAGE)',
    '  size?: number;',
    '}',
    '',
    "@api.ApiTags('sync')",
    '@api.ApiBearerAuth()',
    "@Controller('sync')",
    'export class SyncController {',
    '  constructor(private readonly service: SyncService) {}',
    '',
    '  @Get()',
    `  @RequirePermission(${q(SYNC_PERMISSION)})`,
    "  @api.ApiOperation({ summary: 'What changed since the cursor, for clients that keep records offline' })",
    "  @api.ApiGoneResponse({ description: 'Start again without a cursor' })",
    '  pull(@Query() query: SyncQuery): Promise<SyncPage> {',
    "    return this.service.pull(query.cursor, query.resources?.split(','), query.size);",
    '  }',
    '}',
  ));
}

/** apps/api/src/sync/sync.module.generated.ts */
export function syncModule(): string {
  return file(lines(
    GENERATED_TS,
    "import { Module } from '@nestjs/common';",
    "import { SyncController } from './sync.controller.generated.js';",
    "import { SyncService } from './sync.service.generated.js';",
    '',
    '@Module({ controllers: [SyncController], providers: [SyncService] })',
    'export class SyncModule {}',
  ));
}

/** disaster-recovery/runbooks/offline-clients.md */
export function offlineRunbook(m: ProjectModel): string {
  return `# Offline clients (ADR 0077)

Devices keep a copy of ${syncEntities(m).map(e => e.name).join(', ')} and ask \`GET /api/sync\` what changed. The tables \`sync_change\` and
\`sync_state\` describe this database only. Backups leave out their rows, so a restored database starts without them.

## After a restore

| What was done | What devices do |
|---|---|
| \`restore-database\` from a logical backup | Get 410 and fetch everything again. Nothing to do |
| Point-in-time recovery, or a standby took over | The same, because PostgreSQL starts a new timeline |
${m.tenancy.mode === 'single' ? '' : '| `restore-tenant` | Get the restored records as changes. Nothing to do |\n'}| Rows loaded with triggers switched off, or a log line says \`pg_control_checkpoint() is not allowed\` | Run the command below |

\`\`\`sql
DELETE FROM sync_state;
\`\`\`

Changes that people made offline stay on their device. They are sent after the restore. A change to a record that is now
different, or gone, is not applied: the app shows it as a conflict.

## Devices do not get changes

- Ask \`GET /api/sync\` with the token of the person. 403 means that no role of theirs may read a resource it asks for.
- A long write transaction holds back every change after it, in every database of the server. Find it with
  \`SELECT pid, now() - xact_start AS age, query FROM pg_stat_activity WHERE backend_xid IS NOT NULL ORDER BY age DESC\`.
- \`SELECT resource, count(*), max(changed_at) FROM sync_change GROUP BY resource\` shows whether changes are recorded.

## A lost device

Its copy is readable by whoever can unlock the device. Remove the session of the person at the identity provider: without a token
the device gets nothing new and sends nothing.
`;
}
