import { GENERATED_TS, file } from '../shared/code.js';

/** apps/api/src/common/records/record-tools.generated.ts */
export function recordTools(): string {
  return file(`${GENERATED_TS}
// Record tools (ADR 0069): export, clone, uniqueness check, suggestions, impact of a delete, timeline and anonymize; and
// the reports (ADR 0070): trends and pivot tables.
// Each entity describes itself in a RecordToolsSpec; the rules (rows, hidden fields, drafts, tenants) are the ones its
// list and its CRUD endpoints follow.
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { EntityManager, EntityTarget, FindOptionsWhere, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import type { AuditService } from '../../audit/audit.service.generated.js';
import type { DataScope, UnitOfWork } from '../../database/unit-of-work.generated.js';
import { currentRoles, currentRowOwner, hiddenFields, isAllowed, readOnlyFields } from '../../security/policies/policies.generated.js';
import { applyFilters, applyListQuery, parseListQuery, type ListQuery, type ListSpec } from '../query/list-query.generated.js';
import { currentContext, runWithContext } from '../request-context/request-context.generated.js';
import { applyPivot, applyTrend, parsePivotQuery, parseTrendQuery, pivotOf, trendOf, type Pivot, type PivotCell, type Trend } from './reports.generated.js';
import { TABLE_MEDIA_TYPES, writeTable, type CellKind, type TableFormat, type TableRow } from './table-writers.generated.js';

/** The most rows one export may have; a larger one is refused, so that nobody takes a part for the whole. */
export const MAX_EXPORT_ROWS = 100_000;
const EXPORT_BATCH = 500;
/** Exports that may run at the same time in one process; each holds a database connection now and then. */
const MAX_RUNNING_EXPORTS = 4;
const FORMATS: readonly TableFormat[] = ['csv', 'ndjson', 'xlsx'];
/** The 'at' of a change, to the microsecond: it is the place of the change in the timeline. */
const MOMENT = /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ExportColumn {
  readonly name: string;
  readonly kind: CellKind;
  /** Property of the response the value comes from; hidden together with it. */
  readonly property: string;
  /** The value is this key of the reference (or of every reference) in \`property\`. */
  readonly key?: string;
}

/** Records of another resource that point at a record, and what deleting the record does to them. */
export interface DependentSpec {
  readonly resource: string;
  readonly relation: string;
  readonly effect: DependentEffect;
  /** null: public by schema. */
  readonly permission: string | null;
  readonly policyEntity: string;
  readonly table: string;
  /** Column that holds the id of the record: in \`table\`, or in the join table. */
  readonly column: string;
  readonly join?: { readonly table: string; readonly other: string };
  /** SQL conditions on \`t\` that hide rows from every list (deleted rows, drafts). */
  readonly visible: readonly string[];
  readonly owned: boolean;
  /** The rows belong to tenants, and a global record cannot see them. */
  readonly elsewhere: boolean;
}

/** blocks: the delete is refused. clears: the reference becomes empty. unlinks: only the link goes. deletes: they go too. keeps: nothing changes. */
export type DependentEffect = 'blocks' | 'clears' | 'unlinks' | 'deletes' | 'keeps';

export interface PersonalField {
  readonly property: string;
  /** empty: becomes null. text: becomes a random text. file: becomes null and the stored file is deleted. */
  readonly rule: 'empty' | 'text' | 'file';
  /** text: what follows the random part, so that the value still has the right form. */
  readonly suffix?: string;
  readonly maxLength?: number;
}

export interface RecordToolsSpec<E extends ObjectLiteral> {
  readonly entity: EntityTarget<E>;
  readonly name: string;
  readonly resource: string;
  readonly policyEntity: string;
  readonly scope: DataScope;
  readonly list: ListSpec;
  readonly owned: boolean;
  readonly drafts: boolean;
  readonly columns: readonly ExportColumn[];
  readonly suggest: readonly string[];
  readonly unique: readonly string[];
  /** Unique fields a clone must be given a value for. */
  readonly mustChange: readonly string[];
  readonly dependents: readonly DependentSpec[];
  readonly personal: readonly PersonalField[];
}

export interface Impact {
  /** Whether a delete would succeed; null when tenants may hold references that cannot be counted from here. */
  readonly deletable: boolean | null;
  /** count: the records the caller may see; null when they may not read them, or when tenants hold them. */
  readonly dependents: readonly { readonly resource: string; readonly relation: string; readonly effect: DependentEffect; readonly count: number | null }[];
}

export interface TimelineEntry { readonly at: string; readonly type: 'change' | 'seen'; readonly action: string; readonly actor: string | null; readonly text: string }
export interface Timeline { readonly items: readonly TimelineEntry[]; /** Pass as \`before\` for the next page; null: that was all. */ readonly next: string | null }

const TEXT: Readonly<Record<string, string>> = {
  create: 'Created', update: 'Changed', delete: 'Deleted', restore: 'Restored', draft: 'Draft made', publish: 'Draft published',
  receivers: 'Readers assigned', anonymize: 'Personal data removed', transition: 'Status changed',
};

let runningExports = 0;

function one(query: Readonly<Record<string, unknown>>, name: string, max = 200): string | undefined {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max) throw new BadRequestException(\`Parameter '\${name}' must be one text of at most \${max} characters.\`);
  return value;
}

function without(query: Readonly<Record<string, unknown>>, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(query).filter(([name]) => !names.includes(name)));
}

function only(query: Readonly<Record<string, unknown>>, allowed: readonly string[]): void {
  const unknown = Object.keys(query).find(name => !allowed.includes(name));
  if (unknown !== undefined) throw new BadRequestException(\`Unknown query parameter '\${unknown.slice(0, 64)}'.\`);
}

export abstract class RecordTools<E extends ObjectLiteral & { id: string }, R extends { id: string }> {
  protected constructor(
    protected readonly spec: RecordToolsSpec<E>,
    protected readonly uow: UnitOfWork,
    protected readonly audit: AuditService,
  ) {}

  /** The record as the caller may see it; 404 otherwise. */
  protected abstract find(id: string): Promise<R>;
  /** The rows of a list as the caller may see them, without the cache. */
  protected abstract rows(query: ListQuery): Promise<R[]>;

  /** The create body that makes a copy: without unique values, files and what the service sets itself. */
  protected copy(_source: R): Record<string, unknown> { throw new NotFoundException(); }
  /** Checks a body like POST does and creates the record. */
  protected createFrom(_body: Record<string, unknown>): Promise<R> { throw new NotFoundException(); }
  /** When each receiver has seen the record; undefined when it is not tracked, or not for this caller. */
  protected seen(_id: string): Promise<readonly { receiver: string; seenAt: string | null }[]> | undefined { return undefined; }
  /** Tells the cache that records of this resource changed. */
  protected async changed(): Promise<void> { /* no cache */ }
  protected async removeFile(_key: string): Promise<void> { /* no files */ }

  /** Everything a list with these filters and this order returns, as a file. */
  async export(raw: Readonly<Record<string, unknown>>): Promise<{ stream: Readable; type: string; filename: string }> {
    if ('page' in raw || 'size' in raw) throw new BadRequestException('An export has no pages.');
    const format = (one(raw, 'format') ?? 'csv') as TableFormat;
    if (!FORMATS.includes(format)) throw new BadRequestException(\`Parameter 'format' must be one of \${FORMATS.join(', ')}.\`);
    const hidden = this.hidden();
    const columns = this.columns(one(raw, 'fields', 2000), hidden);
    const query = parseListQuery(without(raw, ['format', 'fields']), this.spec.list, hidden);
    if (runningExports >= MAX_RUNNING_EXPORTS) throw new ServiceUnavailableException('Too many exports are running. Try again in a moment.');
    runningExports++;
    let released = false;
    const release = () => { if (!released) { released = true; runningExports--; } };
    try {
      const ids = await this.uow.run(manager => this.ids(manager, query), this.spec.scope);
      if (ids.length > MAX_EXPORT_ROWS) throw new BadRequestException(\`More than \${MAX_EXPORT_ROWS} records match. Add filters.\`);
      await this.audit.security('records.export', 'success', { resource: this.spec.resource, format, rows: ids.length, fields: columns.map(c => c.name) });
      const stream = Readable.from(writeTable(format, columns, this.table(ids, query, columns)), { objectMode: false });
      stream.once('close', release);
      return { stream, type: TABLE_MEDIA_TYPES[format], filename: \`\${this.spec.resource}.\${format}\` };
    } catch (err) {
      release();
      throw err;
    }
  }

  private columns(raw: string | undefined, hidden: readonly string[]): readonly ExportColumn[] {
    const allowed = this.spec.columns.filter(c => !hidden.includes(c.property));
    if (raw === undefined) return allowed;
    const names = raw.split(',').map(name => name.trim());
    if (new Set(names).size !== names.length) throw new BadRequestException("Parameter 'fields' names a field twice.");
    return names.map(name => {
      const column = allowed.find(c => c.name === name);
      if (!column) throw new BadRequestException(\`Cannot export '\${name.slice(0, 64)}'. Allowed: \${allowed.map(c => c.name).join(', ')}.\`);
      return column;
    });
  }

  /** The ids first and the rows in short transactions: a slow download never holds a database connection. */
  private async *table(ids: readonly string[], query: ListQuery, columns: readonly ExportColumn[]): AsyncIterable<TableRow> {
    const context = currentContext();
    for (let start = 0; start < ids.length; start += EXPORT_BATCH) {
      const batch = ids.slice(start, start + EXPORT_BATCH);
      const page: ListQuery = { page: 0, size: batch.length, sort: [], where: [...query.where, { column: 'id', op: 'in', value: batch }] };
      const read = () => this.rows(page);
      const found = new Map((await (context ? runWithContext(context, read) : read())).map(row => [row.id, row as Record<string, unknown>]));
      for (const id of batch) {
        const row = found.get(id);
        // A record that was deleted, or no longer matches, since the export began is left out.
        if (row) yield columns.map(c => cell(row[c.property], c.key));
      }
    }
  }

  private async ids(manager: EntityManager, query: ListQuery): Promise<string[]> {
    const qb = applyListQuery(this.visible(manager, query), this.spec.list.alias, { ...query, page: 0, size: 1 })
      .skip(undefined).take(undefined).select(\`\${this.spec.list.alias}.id\`, 'id').limit(MAX_EXPORT_ROWS + 1);
    return (await qb.getRawMany<{ id: string }>()).map(row => row.id);
  }

  /** The rows the caller may list: their own when rows have owners, and drafts only when the filters ask for them. */
  private visible(manager: EntityManager, query: Pick<ListQuery, 'where'>): SelectQueryBuilder<E> {
    const alias = this.spec.list.alias;
    const qb = manager.getRepository(this.spec.entity).createQueryBuilder(alias);
    const owner = this.spec.owned ? currentRowOwner(this.spec.policyEntity, 'read') : undefined;
    if (owner !== undefined) qb.andWhere(\`\${alias}.ownerSubject = :rowOwner\`, { rowOwner: owner });
    if (this.spec.drafts && !query.where.some(w => w.column === 'isDraft' || w.column === 'draftOfId')) qb.andWhere(\`\${alias}.isDraft = false\`);
    return qb;
  }

  private hidden(): string[] {
    return hiddenFields(this.spec.policyEntity, currentRoles(\`\${this.spec.policyEntity}:read\`));
  }

  /** A value per period, over the rows a list with the same filters returns. */
  async trends(raw: Readonly<Record<string, unknown>>): Promise<Trend> {
    const query = parseTrendQuery(raw, this.spec.list, this.hidden());
    return trendOf(query, await this.uow.run(manager =>
      applyTrend(this.visible(manager, query), this.spec.list.alias, query).getRawMany<{ start: string; value: unknown }>(), this.spec.scope));
  }

  /** A table of two fields, over the rows a list with the same filters returns. */
  async pivot(raw: Readonly<Record<string, unknown>>): Promise<Pivot> {
    const query = parsePivotQuery(raw, this.spec.list, this.hidden());
    return pivotOf(query, await this.uow.run(manager =>
      applyPivot(this.visible(manager, query), this.spec.list.alias, query).getRawMany<PivotCell>(), this.spec.scope));
  }

  /** A new record with the values of this one, except those in \`overrides\`. Everything is checked like a create. */
  async clone(id: string, overrides: unknown): Promise<R> {
    if (overrides !== undefined && overrides !== null && (typeof overrides !== 'object' || Array.isArray(overrides))) throw new BadRequestException('The body must be an object with the values to change.');
    const given = (overrides ?? {}) as Record<string, unknown>;
    const source = await this.find(id);
    const missing = this.spec.mustChange.filter(name => given[name] === undefined || given[name] === null);
    if (missing.length) throw new BadRequestException(\`These values must be unique, so give new ones: \${missing.join(', ')}.\`);
    const kept = Object.entries(this.copy(source)).filter(([name, value]) => value !== undefined && value !== null && !this.readOnly().includes(name));
    return this.createFrom({ ...Object.fromEntries(kept), ...given });
  }

  private readOnly(): string[] {
    return readOnlyFields(this.spec.policyEntity, currentRoles(\`\${this.spec.policyEntity}:create\`));
  }

  /** Whether \`value\` is free, by the same rule as the unique constraint. \`except\`: the record that is being edited. */
  async checkUnique(raw: Readonly<Record<string, unknown>>): Promise<{ field: string; available: boolean }> {
    only(raw, ['field', 'value', 'except']);
    const field = one(raw, 'field');
    const value = one(raw, 'value', 1000);
    const except = one(raw, 'except');
    if (field === undefined || !this.spec.unique.includes(field)) throw new BadRequestException(\`Parameter 'field' must be one of \${this.spec.unique.join(', ')}.\`);
    if (value === undefined || value === '') throw new BadRequestException("Parameter 'value' is missing.");
    if (except !== undefined && !UUID.test(except)) throw new BadRequestException("Parameter 'except' must be the id of a record.");
    const { where } = parseListQuery({ [\`\${field}.equals\`]: value }, this.spec.list);
    const alias = this.spec.list.alias;
    const taken = await this.uow.run(async manager => {
      // Every row of the tenant counts, not only the caller's own: the constraint does not know about owners.
      const qb = manager.getRepository(this.spec.entity).createQueryBuilder(alias);
      applyFilters(qb, alias, where);
      if (this.spec.drafts) qb.andWhere(\`\${alias}.isDraft = false\`);
      if (except !== undefined) qb.andWhere(\`\${alias}.id <> :except\`, { except });
      return qb.getExists();
    }, this.spec.scope);
    return { field, available: !taken };
  }

  /** Values of a text field that contain \`q\`, those that start with it first. List filters narrow them (for cascades). */
  async autocomplete(raw: Readonly<Record<string, unknown>>): Promise<{ field: string; values: string[] }> {
    if ('page' in raw || 'size' in raw || 'sort' in raw) throw new BadRequestException('Suggestions have no pages and no order of their own.');
    const hidden = this.hidden();
    const allowed = this.spec.suggest.filter(name => !hidden.includes(name));
    const field = one(raw, 'field');
    const text = one(raw, 'q') ?? '';
    const limit = one(raw, 'limit') ?? '10';
    if (field === undefined || !allowed.includes(field)) throw new BadRequestException(\`Parameter 'field' must be one of \${allowed.join(', ')}.\`);
    if (!/^\\d{1,2}$/.test(limit) || Number(limit) < 1 || Number(limit) > 50) throw new BadRequestException("Parameter 'limit' must be between 1 and 50.");
    const { where } = parseListQuery({ ...without(raw, ['field', 'q', 'limit']), ...(text ? {} : { [\`\${field}.specified\`]: 'true' }) }, this.spec.list, hidden);
    const alias = this.spec.list.alias;
    const column = \`\${alias}.\${field}\`;
    const rows = await this.uow.run(manager => {
      const qb = this.visible(manager, { where });
      applyFilters(qb, alias, text ? [...where, { column: field, op: 'contains', value: text }] : where);
      const start = text.replace(/[\\\\%_]/g, m => '\\\\' + m) + '%';
      return qb.select(column, 'value').addSelect(\`CASE WHEN \${column} ILIKE :start ESCAPE '\\\\' THEN 0 ELSE 1 END\`, 'rank').setParameter('start', start)
        .groupBy(column).orderBy('rank', 'ASC').addOrderBy(column, 'ASC').limit(Number(limit)).getRawMany<{ value: string }>();
    }, this.spec.scope);
    return { field, values: rows.map(row => row.value) };
  }

  /** What deleting the record would do to the records that point at it. */
  async impact(id: string): Promise<Impact> {
    await this.find(id);
    return this.uow.run(async manager => {
      const dependents: Impact['dependents'][number][] = [];
      let blocked = false;
      let unknown = false;
      for (const d of this.spec.dependents) {
        const head = { resource: d.resource, relation: d.relation, effect: d.effect };
        if (d.elsewhere) {
          unknown ||= d.effect === 'blocks';
          dependents.push({ ...head, count: null });
          continue;
        }
        const from = d.join ? \`"\${d.join.table}" j JOIN "\${d.table}" t ON t.id = j."\${d.join.other}" WHERE j."\${d.column}" = $1\` : \`"\${d.table}" t WHERE t."\${d.column}" = $1\`;
        if (d.effect === 'blocks' && !blocked) {
          // Counted by the database's rule: a row the caller cannot see blocks the delete as well.
          const [row] = await manager.query(\`SELECT EXISTS (SELECT 1 FROM \${from}) AS "found"\`, [id]) as { found: boolean }[];
          blocked = row!.found;
        }
        if (d.permission !== null && !isAllowed(currentRoles(d.permission), d.permission)) {
          dependents.push({ ...head, count: null });
          continue;
        }
        const owner = d.owned ? currentRowOwner(d.policyEntity, 'read') : undefined;
        const conditions = [...d.visible, ...(owner !== undefined ? ['t."owner_subject" = $2'] : [])].map(c => \` AND \${c}\`).join('');
        const [row] = await manager.query(\`SELECT count(*)::int AS "count" FROM \${from}\${conditions}\`, [id, ...(owner !== undefined ? [owner] : [])]) as { count: number }[];
        dependents.push({ ...head, count: row!.count });
      }
      return { deletable: blocked ? false : unknown ? null : true, dependents };
    }, this.spec.scope);
  }

  /** What happened to the record, newest first: changes from the audit log and, for tracked records, who has seen it. */
  async timeline(id: string, raw: Readonly<Record<string, unknown>>): Promise<Timeline> {
    only(raw, ['before', 'limit']);
    const before = one(raw, 'before');
    const limit = one(raw, 'limit') ?? '50';
    if (before !== undefined && !(MOMENT.test(before) && !Number.isNaN(Date.parse(before)))) throw new BadRequestException("Parameter 'before' must be the 'next' value of the page before.");
    if (!/^\\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) throw new BadRequestException("Parameter 'limit' must be between 1 and 100.");
    await this.find(id);
    const page = await this.audit.timeline(this.spec.resource, id, Number(limit), before);
    const changes = page.items.map((c): TimelineEntry => ({ at: c.at, type: 'change', action: c.action, actor: c.actor, text: TEXT[c.action.replace(/^data\\./, '')] ?? 'Changed' }));
    // Views belong to the page whose changes they lie between, so paging shows each of them once.
    const oldest = page.more ? changes.at(-1)!.at : '';
    const views = ((await this.seen(id)) ?? []).filter(s => s.seenAt !== null && s.seenAt >= oldest && (before === undefined || s.seenAt < before))
      .map((s): TimelineEntry => ({ at: s.seenAt!, type: 'seen', action: 'seen', actor: s.receiver, text: 'Seen' }));
    const items = [...changes, ...views].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return { items, next: page.more ? changes.at(-1)!.at : null };
  }

  /**
   * Removes the personal data of a record for good: from the record, its drafts and its files, also when it was deleted
   * softly. The audit log holds no values, so nothing is left there. Backups still have the data until they expire.
   */
  async anonymize(id: string): Promise<{ id: string; fields: string[]; records: number }> {
    const owner = this.spec.owned ? currentRowOwner(this.spec.policyEntity, 'delete') : undefined;
    const files: string[] = [];
    const records = await this.uow.run(async manager => {
      const repository = manager.getRepository(this.spec.entity);
      const record = await repository.findOne({ where: { id, ...(owner !== undefined ? { ownerSubject: owner } : {}) } as unknown as FindOptionsWhere<E>, withDeleted: true });
      if (!record) throw new NotFoundException(\`\${this.spec.name} not found.\`);
      const drafts = this.spec.drafts ? await repository.find({ where: { draftOfId: id } as unknown as FindOptionsWhere<E>, withDeleted: true }) : [];
      const actor = currentContext()?.principal?.subject ?? null;
      for (const row of [record, ...drafts]) {
        const values = row as Record<string, unknown>;
        for (const field of this.spec.personal) {
          if (field.rule === 'file') files.push(...(values[field.property] ? [(values[field.property] as { key: string }).key] : []));
          values[field.property] = field.rule === 'text' ? pseudonym(field) : null;
        }
        if ('lastModifiedBy' in values) Object.assign(values, { lastModifiedBy: actor, lastModifiedDate: new Date() });
        await repository.save(row);
      }
      return 1 + drafts.length;
    }, this.spec.scope);
    for (const key of files) await this.removeFile(key);
    await this.changed();
    await this.audit.change('anonymize', this.spec.resource, id);
    return { id, fields: this.spec.personal.map(f => f.property), records };
  }
}

function cell(value: unknown, key: string | undefined): unknown {
  if (key === undefined || value === null || value === undefined) return value;
  return Array.isArray(value) ? value.map(v => (v as Record<string, unknown>)[key]) : (value as Record<string, unknown>)[key];
}

/** A random text that says what it is, unique and within the field's length. */
function pseudonym(field: PersonalField): string {
  const suffix = field.suffix ?? '';
  return \`anonymized-\${randomBytes(16).toString('hex')}\`.slice(0, (field.maxLength ?? 255) - suffix.length) + suffix;
}
`);
}
