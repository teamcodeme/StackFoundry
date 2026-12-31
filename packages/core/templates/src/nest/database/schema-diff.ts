/**
 * Migration planning from schema diffs (P3). `diffSchemas(before, after)` lists the steps that turn the database of
 * the previous generation into the one this generation needs, each with its SQL, its inverse and a safety class:
 *
 * - safe: cannot lose data and cannot fail on existing rows (new table, nullable column, widening, rename…).
 * - may-fail: cannot lose data but can fail on existing rows (NOT NULL, new unique/check/foreign key). The migration
 *   then rolls back as a whole; nothing is half-applied.
 * - destructive: can lose data (drop column/table, type narrowing, removed enum value). Blocked until approved.
 *
 * Renames are declared, not guessed: a table or column that disappears while a similar one appears is reported as a
 * hint so the plan can be rerun with `--rename`.
 */
import type { ProjectModel } from '../model.js';
import { baseSchemaOf, constraintKey, indexKey, type DbColumn, type DbConstraint, type DbEnum, type DbIndex, type DbRoutine, type DbSchema, type DbTable } from './schema.js';

export type StepSafety = 'safe' | 'may-fail' | 'destructive';

export interface MigrationStep {
  /** Stable id, e.g. `drop-column:Product.legacyCode`; approvals name it (or its kind, `drop-column`). */
  readonly id: string;
  readonly kind: string;
  readonly safety: StepSafety;
  readonly summary: string;
  readonly up: readonly string[];
  readonly down: readonly string[];
  /** Why `down` cannot bring the data back (restore the pre-migration backup instead). */
  readonly lossy?: string | undefined;
  /**
   * `tenant`: the SQL runs in every tenant schema (schema tenancy, search_path set to it) or every tenant database
   * (database tenancy, by the tenant migrator), not in `public` of the main database.
   */
  readonly scope?: 'tenant' | undefined;
}

/** Declared renames in schema keys: entity names, and per (new) entity the field or relation names. */
export interface SchemaRenames {
  readonly tables: Readonly<Record<string, string>>;
  readonly columns: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface SchemaDiff {
  readonly steps: readonly MigrationStep[];
  /** Changes this planner cannot express safely; the plan is blocked. */
  readonly errors: readonly string[];
  /** Possible renames the plan treats as drop + add. */
  readonly hints: readonly string[];
}

const q = (name: string) => `"${name}"`;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const fill = (template: string, cols: readonly string[]) => template.replace(/\{(\d+)\}/g, (_, i: string) => cols[Number(i)]!);
const display = (key: string) => key.replace(/^@/, '');

/**
 * Marks one statement of a shared step that runs in every tenant schema (schema tenancy), e.g. converting a tenant
 * table's column while an enum type in public is rebuilt. A SQL comment, so the statement stays valid as it is.
 */
export const TENANT_STATEMENT = '/* every tenant schema */ ';

/** Name lookups inside one schema. */
class View {
  readonly tables: Map<string, DbTable>;
  readonly enums: Map<string, DbEnum>;
  constructor(readonly schema: DbSchema) {
    this.tables = new Map(schema.tables.map(t => [t.key, t]));
    this.enums = new Map(schema.enums.map(e => [e.key, e]));
  }
  table(key: string): DbTable {
    const t = this.tables.get(key);
    if (!t) throw new Error(`schema has no table ${key}`);
    return t;
  }
  column(t: DbTable, key: string): DbColumn {
    const c = t.columns.find(x => x.key === key);
    if (!c) throw new Error(`table ${t.key} has no column ${key}`);
    return c;
  }
  type(c: DbColumn): string {
    if (!c.type.startsWith('enum:')) return c.type;
    const en = this.enums.get(c.type.slice(5));
    if (!en) throw new Error(`column ${c.key} uses unknown enum ${c.type.slice(5)}`);
    return q(en.name);
  }
  columnSql(c: DbColumn, opts: { nullable?: boolean } = {}): string {
    return [q(c.name), this.type(c), c.notNull && !opts.nullable ? 'NOT NULL' : '', c.default !== undefined ? `DEFAULT ${c.default}` : ''].filter(Boolean).join(' ');
  }
  constraintSql(t: DbTable, c: DbConstraint): string {
    const cols = c.columns.map(k => q(this.column(t, k).name));
    switch (c.kind) {
      case 'pk': return `CONSTRAINT ${q(c.name)} PRIMARY KEY (${cols.join(', ')})`;
      case 'unique': return `CONSTRAINT ${q(c.name)} UNIQUE (${cols.join(', ')})`;
      case 'check': return `CONSTRAINT ${q(c.name)} CHECK (${fill(c.check!, cols)})`;
      case 'fk': {
        const ref = this.table(c.ref!.table);
        const refCols = c.ref!.columns.map(k => q(this.column(ref, k).name));
        return `CONSTRAINT ${q(c.name)} FOREIGN KEY (${cols.join(', ')}) REFERENCES ${q(ref.name)} (${refCols.join(', ')}) ON DELETE ${fill(c.onDelete ?? 'NO ACTION', cols)}`;
      }
    }
  }
  createTable(t: DbTable): string {
    const parts = [...t.columns.map(c => this.columnSql(c)), ...t.constraints.filter(c => c.inline).map(c => this.constraintSql(t, c))];
    return `CREATE TABLE ${q(t.name)} (\n  ${parts.join(',\n  ')}\n)`;
  }
  createIndex(t: DbTable, i: DbIndex): string {
    return `CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${q(i.name)} ON ${q(t.name)} (${i.columns.map(k => q(this.column(t, k).name)).join(', ')})${i.where ? ` WHERE ${i.where}` : ''}`;
  }
  rlsUp(t: DbTable): string[] {
    return [
      `ALTER TABLE ${q(t.name)} ENABLE ROW LEVEL SECURITY`,
      `ALTER TABLE ${q(t.name)} FORCE ROW LEVEL SECURITY`,
      `CREATE POLICY ${q(t.rlsPolicy!)} ON ${q(t.name)} USING ("tenant_id" = "current_tenant_id"()) WITH CHECK ("tenant_id" = "current_tenant_id"())`,
    ];
  }
  federatedUp(t: DbTable): string {
    return `CREATE POLICY ${q(t.federatedPolicy!)} ON ${q(t.name)} FOR SELECT USING (current_setting('app.federated', true) = 'on' AND "tenant_id" = ANY (string_to_array(NULLIF(current_setting('app.federated_tenants', true), ''), ',')::uuid[]))`;
  }
  rlsDown(t: DbTable): string[] {
    return [`DROP POLICY IF EXISTS ${q(t.rlsPolicy!)} ON ${q(t.name)}`, `ALTER TABLE ${q(t.name)} NO FORCE ROW LEVEL SECURITY`, `ALTER TABLE ${q(t.name)} DISABLE ROW LEVEL SECURITY`];
  }
}

/** What a constraint means, independent of its SQL name. */
const meaning = (c: DbConstraint) => JSON.stringify([c.kind, c.columns, c.check ?? null, c.ref ?? null, c.onDelete ?? null]);

/** Apply declared renames to the previous schema, so that renamed objects line up with their new keys. */
export function applyRenames(before: DbSchema, renames: SchemaRenames): DbSchema {
  const tableKey = (k: string): string => {
    if (renames.tables[k]) return renames.tables[k]!;
    const dot = k.indexOf('.');
    if (dot > 0) { // join table Entity.relation
      const entity = tableKey(k.slice(0, dot));
      const rel = k.slice(dot + 1);
      return `${entity}.${renames.columns[entity]?.[rel] ?? rel}`;
    }
    return k;
  };
  const columnKey = (entity: string, k: string): string => {
    const map = renames.columns[entity];
    if (!map) return k;
    const [head, ...rest] = k.split('#');
    const to = map[head!];
    return to ? [to, ...rest].join('#') : k;
  };
  return {
    ...before,
    tables: before.tables.map(t => {
      const key = tableKey(t.key);
      // Columns of a join table are named after the owner's relation: Entity.relation -> relation#owner/#target.
      const owner = t.kind === 'join' ? key.slice(0, key.indexOf('.')) : key;
      const ck = (c: string) => columnKey(owner, c);
      return {
        ...t, key,
        columns: t.columns.map(c => ({ ...c, key: ck(c.key) })),
        constraints: t.constraints.map(c => ({ ...c, columns: c.columns.map(ck), ...(c.ref ? { ref: { table: tableKey(c.ref.table), columns: c.ref.columns.map(x => columnKey(tableKey(c.ref!.table), x)) } } : {}) })),
        indexes: t.indexes.map(i => ({ ...i, columns: i.columns.map(ck) })),
      };
    }),
  };
}

/** Widening type changes are safe; anything else may truncate or reinterpret data. */
function typeChangeSafety(from: string, to: string): StepSafety {
  const vc = (t: string) => /^varchar\((\d+)\)$/.exec(t)?.[1];
  const a = vc(from); const b = vc(to);
  if (a && b) return Number(b) >= Number(a) ? 'safe' : 'destructive';
  if (a && to === 'text') return 'safe';
  const widen: Record<string, readonly string[]> = { integer: ['bigint', 'numeric'], bigint: ['numeric'], real: ['double precision'], date: ['timestamptz'] };
  return widen[from]?.includes(to) ? 'safe' : 'destructive';
}

interface Draft extends MigrationStep { readonly phase: number }

export function diffSchemas(before: DbSchema, after: DbSchema, renames: SchemaRenames = { tables: {}, columns: {} }): SchemaDiff {
  const errors: string[] = [];
  const hints: string[] = [];
  if (before.tables.length && before.tenancy !== after.tenancy) {
    return { steps: [], hints, errors: [`tenancy changes from ${before.tenancy} to ${after.tenancy}: moving existing rows between placement modes needs a reviewed data migration (not generated; see docs/architecture/regeneration.md)`] };
  }
  for (const [from, to] of Object.entries(renames.tables)) {
    if (!before.tables.some(t => t.key === from)) errors.push(`--rename ${from}=${to}: ${from} is not in the previous schema snapshot`);
    if (!after.tables.some(t => t.key === to)) errors.push(`--rename ${from}=${to}: ${to} is not in the new model`);
  }
  const oldKeyOf = (entity: string) => Object.entries(renames.tables).find(([, n]) => n === entity)?.[0] ?? entity;
  const hasColumn = (schema: DbSchema, entity: string, key: string) =>
    schema.tables.some(t => (t.key === entity && t.columns.some(c => c.key === key || c.key.startsWith(key + '#'))) || t.key === `${entity}.${key}`);
  for (const [entity, map] of Object.entries(renames.columns)) {
    for (const [from, to] of Object.entries(map)) {
      if (!hasColumn(before, oldKeyOf(entity), from)) errors.push(`--rename ${entity}.${from}=${to}: ${entity}.${from} is not in the previous schema snapshot`);
      if (!hasColumn(after, entity, to)) errors.push(`--rename ${entity}.${from}=${to}: ${entity}.${to} is not in the new model`);
    }
  }
  const renamedBefore = applyRenames(before, renames);
  if (errors.length) return { steps: [], errors, hints };

  const B = new View(renamedBefore);
  const A = new View(after);
  const steps: Draft[] = [];
  const step = (phase: number, s: Omit<MigrationStep, 'kind'> & { kind?: string }) => steps.push({ phase, kind: s.kind ?? s.id.slice(0, s.id.indexOf(':')), ...s });
  const stepAny = step;
  /** A step on a table: in schema tenancy, tenant tables are changed in every tenant schema. */
  const tstep = (t: DbTable, phase: number, s: Omit<MigrationStep, 'kind'> & { kind?: string }) => step(phase, t.placement === 'tenant' ? { ...s, scope: 'tenant' } : s);
  // Database tenancy: an enum type exists in the database of the tables that use it (never both, see the model).
  const perDatabase = after.tenancy === 'database' || after.tenancy === 'hybrid';
  const tenantEnum = (view: View, key: string) => view.schema.tables.some(t => t.placement === 'tenant' && t.columns.some(c => c.type === `enum:${key}`));
  const estep = (key: string, phase: number, s: Omit<MigrationStep, 'kind'> & { kind?: string }) =>
    step(phase, perDatabase && (tenantEnum(A, key) || tenantEnum(B, key)) ? { ...s, scope: 'tenant' } : s);
  if (perDatabase) {
    for (const en of after.enums) {
      const usedBefore = B.enums.has(en.key) && B.schema.tables.some(t => t.columns.some(c => c.type === `enum:${en.key}`));
      if (usedBefore && tenantEnum(A, en.key) !== tenantEnum(B, en.key)) errors.push(`enum ${en.key} moves between the main database and the tenant databases: copying its type and values needs a reviewed migration (not generated)`);
    }
  }
  for (const now of after.tables) {
    const was = B.tables.get(now.key);
    if (was && was.placement !== now.placement) errors.push(`${display(now.key)} moves ${now.placement === 'tenant' ? 'from public into every tenant schema' : 'out of the tenant schemas into public'}: moving rows between placements needs a reviewed data migration (not generated)`);
  }

  // Routines
  const routineChanges = (r: DbRoutine, old: DbRoutine | undefined) => {
    const replace = /^CREATE OR REPLACE /.test(r.create);
    const step = (phase: number, s: Omit<MigrationStep, 'kind'> & { kind?: string }) => stepAny(phase, r.placement === 'tenant' ? { ...s, scope: 'tenant' } : s);
    if (!old) step(r.phase === 'pre' ? 0 : 14, { id: `create-routine:${r.key}`, safety: 'safe', summary: `create ${r.key}`, up: [r.create], down: [r.drop] });
    else if (old.create !== r.create) {
      step(r.phase === 'pre' ? 0 : 14, { id: `replace-routine:${r.key}`, safety: 'safe', summary: `update ${r.key}`, up: replace ? [r.create] : [old.drop, r.create], down: replace ? [old.create] : [r.drop, old.create] });
    }
  };
  const oldRoutines = new Map(B.schema.routines.map(r => [r.key, r]));
  for (const r of after.routines) routineChanges(r, oldRoutines.get(r.key));
  for (const r of B.schema.routines) {
    if (after.routines.some(x => x.key === r.key)) continue;
    step(r.phase === 'post' ? -1 : 15, { id: `drop-routine:${r.key}`, safety: 'safe', summary: `drop ${r.key}`, up: [r.drop], down: [r.create] });
  }

  // Enums: create, rename, add values (phase 1); remove or reorder values and drop (phase 13)
  const enumSwap = (en: DbEnum, values: readonly string[], view: View): string[] => {
    const tmp = q(`${en.name}__old`);
    const out = [`ALTER TYPE ${q(en.name)} RENAME TO ${tmp}`, `CREATE TYPE ${q(en.name)} AS ENUM (${values.map(lit).join(', ')})`];
    for (const t of view.schema.tables) {
      // Enum types live in public; columns of tenant tables are converted in every tenant schema.
      const at = (sql: string) => (t.placement === 'tenant' ? TENANT_STATEMENT + sql : sql);
      for (const c of t.columns.filter(x => x.type === `enum:${en.key}`)) {
        if (c.default !== undefined) out.push(at(`ALTER TABLE ${q(t.name)} ALTER COLUMN ${q(c.name)} DROP DEFAULT`));
        out.push(at(`ALTER TABLE ${q(t.name)} ALTER COLUMN ${q(c.name)} TYPE ${q(en.name)} USING ${q(c.name)}::text::${q(en.name)}`));
        if (c.default !== undefined) out.push(at(`ALTER TABLE ${q(t.name)} ALTER COLUMN ${q(c.name)} SET DEFAULT ${c.default}`));
      }
    }
    out.push(`DROP TYPE ${tmp}`);
    return out;
  };
  for (const en of after.enums) {
    const old = B.enums.get(en.key);
    if (!old) { estep(en.key, 1, { id: `create-enum:${en.key}`, safety: 'safe', summary: `create enum ${en.key}`, up: [`CREATE TYPE ${q(en.name)} AS ENUM (${en.values.map(lit).join(', ')})`], down: [`DROP TYPE ${q(en.name)}`] }); continue; }
    if (old.name !== en.name) estep(en.key, 1, { id: `rename-enum:${en.key}`, safety: 'safe', summary: `rename enum type ${old.name} to ${en.name}`, up: [`ALTER TYPE ${q(old.name)} RENAME TO ${q(en.name)}`], down: [`ALTER TYPE ${q(en.name)} RENAME TO ${q(old.name)}`] });
    const removed = old.values.filter(v => !en.values.includes(v));
    const appended = en.values.slice(0, old.values.length).every((v, i) => v === old.values[i]);
    if (!removed.length && appended) {
      for (const v of en.values.slice(old.values.length)) {
        estep(en.key, 1, { id: `add-enum-value:${en.key}.${v}`, safety: 'safe', summary: `add value ${v} to enum ${en.key}`, up: [`ALTER TYPE ${q(en.name)} ADD VALUE ${lit(v)}`], down: enumSwap({ ...en, values: old.values }, old.values, B) });
      }
    } else if (removed.length) {
      estep(en.key, 13, { id: `drop-enum-value:${en.key}.${removed.join(',')}`, kind: 'drop-enum-value', safety: 'destructive', summary: `remove value(s) ${removed.join(', ')} from enum ${en.key} (fails if rows still use them)`, up: enumSwap(en, en.values, A), down: enumSwap(en, old.values, A) });
    } else {
      estep(en.key, 13, { id: `reorder-enum:${en.key}`, safety: 'safe', summary: `reorder or insert values of enum ${en.key}`, up: enumSwap(en, en.values, A), down: enumSwap(en, old.values, A) });
    }
  }
  for (const old of B.schema.enums) {
    if (A.enums.has(old.key)) continue;
    estep(old.key, 13, { id: `drop-enum:${old.key}`, safety: 'safe', summary: `drop enum ${old.key} (no column uses it any more)`, up: [`DROP TYPE ${q(old.name)}`], down: [`CREATE TYPE ${q(old.name)} AS ENUM (${old.values.map(lit).join(', ')})`] });
  }

  // Tables
  const keptTables = after.tables.filter(t => B.tables.has(t.key));
  const newTables = after.tables.filter(t => !B.tables.has(t.key));
  const goneTables = B.schema.tables.filter(t => !A.tables.has(t.key));

  // Phase 2/3: drop constraints and indexes that are removed or changed (before tables and columns go away).
  for (const was of B.schema.tables) {
    const now = A.tables.get(was.key);
    const nowCons = new Map((now?.constraints ?? []).map(c => [constraintKey(c), c]));
    for (const c of was.constraints) {
      const keep = nowCons.get(constraintKey(c));
      if (keep && meaning(keep) === meaning(c)) continue;
      if (!now && c.kind !== 'fk') continue; // dropped with the table
      if (!now && c.inline) continue;
      tstep(was, c.kind === 'fk' ? 2 : 3, { id: `drop-constraint:${display(was.key)}.${c.name}`, safety: 'safe', summary: `drop constraint ${c.name} on ${display(was.key)}`, up: [`ALTER TABLE ${q(was.name)} DROP CONSTRAINT ${q(c.name)}`], down: [`ALTER TABLE ${q(was.name)} ADD ${B.constraintSql(was, c)}`] });
    }
    if (!now) continue;
    const nowIdx = new Set(now.indexes.map(indexKey));
    for (const i of was.indexes) {
      if (nowIdx.has(indexKey(i))) continue;
      tstep(was, 3, { id: `drop-index:${display(was.key)}.${i.name}`, safety: 'safe', summary: `drop index ${i.name}`, up: [`DROP INDEX ${q(i.name)}`], down: [B.createIndex(was, i)] });
    }
  }

  // Phase 4: renames (tables, then columns, then the constraints, indexes and policies named after them).
  for (const now of keptTables) {
    const was = B.table(now.key);
    if (was.name !== now.name) tstep(now, 4, { id: `rename-table:${display(now.key)}`, safety: 'safe', summary: `rename table ${was.name} to ${now.name}`, up: [`ALTER TABLE ${q(was.name)} RENAME TO ${q(now.name)}`], down: [`ALTER TABLE ${q(now.name)} RENAME TO ${q(was.name)}`] });
  }
  for (const now of keptTables) {
    const was = B.table(now.key);
    for (const c of now.columns) {
      const old = was.columns.find(x => x.key === c.key);
      if (old && old.name !== c.name) tstep(now, 4.1, { id: `rename-column:${display(now.key)}.${c.key}`, safety: 'safe', summary: `rename column ${now.name}.${old.name} to ${c.name}`, up: [`ALTER TABLE ${q(now.name)} RENAME COLUMN ${q(old.name)} TO ${q(c.name)}`], down: [`ALTER TABLE ${q(now.name)} RENAME COLUMN ${q(c.name)} TO ${q(old.name)}`] });
    }
    const oldCons = new Map(was.constraints.map(c => [constraintKey(c), c]));
    for (const c of now.constraints) {
      const old = oldCons.get(constraintKey(c));
      if (old && meaning(old) === meaning(c) && old.name !== c.name) tstep(now, 4.2, { id: `rename-constraint:${display(now.key)}.${c.name}`, safety: 'safe', summary: `rename constraint ${old.name} to ${c.name}`, up: [`ALTER TABLE ${q(now.name)} RENAME CONSTRAINT ${q(old.name)} TO ${q(c.name)}`], down: [`ALTER TABLE ${q(now.name)} RENAME CONSTRAINT ${q(c.name)} TO ${q(old.name)}`] });
    }
    const oldIdx = new Map(was.indexes.map(i => [indexKey(i), i]));
    for (const i of now.indexes) {
      const old = oldIdx.get(indexKey(i));
      if (old && old.name !== i.name) tstep(now, 4.2, { id: `rename-index:${display(now.key)}.${i.name}`, safety: 'safe', summary: `rename index ${old.name} to ${i.name}`, up: [`ALTER INDEX ${q(old.name)} RENAME TO ${q(i.name)}`], down: [`ALTER INDEX ${q(i.name)} RENAME TO ${q(old.name)}`] });
    }
    if (was.federatedPolicy && now.federatedPolicy && was.federatedPolicy !== now.federatedPolicy) step(4.2, { id: `rename-federated-policy:${display(now.key)}`, safety: 'safe', summary: `rename policy ${was.federatedPolicy} to ${now.federatedPolicy}`, up: [`ALTER POLICY ${q(was.federatedPolicy)} ON ${q(now.name)} RENAME TO ${q(now.federatedPolicy)}`], down: [`ALTER POLICY ${q(now.federatedPolicy)} ON ${q(now.name)} RENAME TO ${q(was.federatedPolicy)}`] });
    if (was.rlsPolicy && now.rlsPolicy && was.rlsPolicy !== now.rlsPolicy) tstep(now, 4.2, { id: `rename-policy:${display(now.key)}`, safety: 'safe', summary: `rename policy ${was.rlsPolicy} to ${now.rlsPolicy}`, up: [`ALTER POLICY ${q(was.rlsPolicy)} ON ${q(now.name)} RENAME TO ${q(now.rlsPolicy)}`], down: [`ALTER POLICY ${q(now.rlsPolicy)} ON ${q(now.name)} RENAME TO ${q(was.rlsPolicy)}`] });
  }

  // Phase 5: new tables with their inline constraints; their indexes, other constraints and RLS follow later.
  for (const t of newTables) {
    tstep(t, 5, { id: `create-table:${display(t.key)}`, safety: 'safe', summary: `create table ${t.name}`, up: [A.createTable(t)], down: [`DROP TABLE ${q(t.name)}`] });
  }

  // Phase 6/7: columns of kept tables.
  for (const now of keptTables) {
    const was = B.table(now.key);
    const where = `${display(now.key)}`;
    for (const c of now.columns) {
      const old = was.columns.find(x => x.key === c.key);
      if (!old) {
        const risky = c.notNull && c.default === undefined;
        tstep(now, 6, { id: `add-column:${where}.${c.key}`, safety: risky ? 'may-fail' : 'safe', summary: `add column ${now.name}.${c.name}${risky ? ' (NOT NULL without a default: fails when the table has rows; give it a default or make it optional first)' : ''}`, up: [`ALTER TABLE ${q(now.name)} ADD COLUMN ${A.columnSql(c)}`], down: [`ALTER TABLE ${q(now.name)} DROP COLUMN ${q(c.name)}`] });
        continue;
      }
      const fromType = B.type(old); const toType = A.type(c);
      const enumSame = old.type.startsWith('enum:') && old.type === c.type;
      if (fromType !== toType && (fromType === 'bytea' || toType === 'bytea')) {
        // PostgreSQL casts binary values to nothing else: a blob whose files move to object storage (ADR 0050), for example.
        const again = (sql: string) => [`ALTER TABLE ${q(now.name)} DROP COLUMN ${q(c.name)}`, `ALTER TABLE ${q(now.name)} ADD COLUMN ${sql}`];
        tstep(now, 7, { id: `alter-column-type:${where}.${c.key}`, kind: 'alter-column-type', safety: 'destructive', summary: `make ${now.name}.${c.name} again as ${toType} (was ${fromType}): its values are lost, so copy what you need first`,
          up: again(A.columnSql(c)), down: again(B.columnSql({ ...old, name: c.name })), lossy: `the values of ${now.name}.${c.name} are not restored` });
      } else if (!enumSame && fromType !== toType) {
        const safety = typeChangeSafety(old.type, c.type);
        tstep(now, 7, { id: `alter-column-type:${where}.${c.key}`, kind: 'alter-column-type', safety, summary: `change ${now.name}.${c.name} from ${fromType} to ${toType}${safety === 'destructive' ? ' (narrowing or reinterpreting: values may not fit)' : ''}`,
          up: [...(old.default !== undefined ? [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} DROP DEFAULT`] : []), `ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} TYPE ${toType} USING ${q(c.name)}::${toType}`, ...(c.default !== undefined ? [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} SET DEFAULT ${c.default}`] : [])],
          down: [...(c.default !== undefined ? [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} DROP DEFAULT`] : []), `ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} TYPE ${fromType} USING ${q(c.name)}::${fromType}`, ...(old.default !== undefined ? [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} SET DEFAULT ${old.default}`] : [])],
          ...(safety === 'destructive' ? { lossy: 'values converted to the narrower type are not restored exactly' } : {}) });
      } else if (old.default !== c.default) {
        tstep(now, 7, { id: `alter-column-default:${where}.${c.key}`, kind: 'alter-column-default', safety: 'safe', summary: `change the default of ${now.name}.${c.name}`,
          up: [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} ${c.default !== undefined ? `SET DEFAULT ${c.default}` : 'DROP DEFAULT'}`],
          down: [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} ${old.default !== undefined ? `SET DEFAULT ${old.default}` : 'DROP DEFAULT'}`] });
      }
      if (!old.notNull && c.notNull) tstep(now, 7.1, { id: `set-not-null:${where}.${c.key}`, safety: 'may-fail', summary: `make ${now.name}.${c.name} required (fails while rows hold NULL)`, up: [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} SET NOT NULL`], down: [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} DROP NOT NULL`] });
      if (old.notNull && !c.notNull) tstep(now, 7.1, { id: `drop-not-null:${where}.${c.key}`, safety: 'safe', summary: `make ${now.name}.${c.name} optional`, up: [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} DROP NOT NULL`], down: [`ALTER TABLE ${q(now.name)} ALTER COLUMN ${q(c.name)} SET NOT NULL`] });
    }
  }

  // Phase 8: constraints added or changed (non-inline ones of new tables too); foreign keys last.
  for (const now of after.tables) {
    const was = B.tables.get(now.key);
    const oldCons = new Map((was?.constraints ?? []).map(c => [constraintKey(c), c]));
    for (const c of now.constraints) {
      if (!was && c.inline) continue; // in CREATE TABLE
      const old = oldCons.get(constraintKey(c));
      if (old && meaning(old) === meaning(c)) continue;
      tstep(now, c.kind === 'fk' ? 8.1 : 8, { id: `add-constraint:${display(now.key)}.${c.name}`, safety: was ? 'may-fail' : 'safe', summary: `add ${c.kind === 'fk' ? 'foreign key' : c.kind} ${c.name} on ${now.name}${was ? ' (fails if existing rows violate it)' : ''}`, up: [`ALTER TABLE ${q(now.name)} ADD ${A.constraintSql(now, c)}`], down: [`ALTER TABLE ${q(now.name)} DROP CONSTRAINT ${q(c.name)}`] });
    }
    const oldIdx = new Set((was?.indexes ?? []).map(indexKey));
    for (const i of now.indexes) {
      if (oldIdx.has(indexKey(i))) continue;
      tstep(now, 9, { id: `create-index:${display(now.key)}.${i.name}`, safety: i.unique && was ? 'may-fail' : 'safe', summary: `create ${i.unique ? 'unique ' : ''}index ${i.name}${i.unique && was ? ' (fails if existing rows hold duplicates)' : ''}`, up: [A.createIndex(now, i)], down: [`DROP INDEX ${q(i.name)}`] });
    }
    if (now.rlsPolicy && !was?.rlsPolicy) tstep(now, 10, { id: `enable-rls:${display(now.key)}`, safety: 'safe', summary: `row-level security on ${now.name}`, up: A.rlsUp(now), down: A.rlsDown(now) });
    // @Federated (ADR 0053): the cross-tenant read policy comes and goes with the annotation.
    const fedWas = was?.federatedPolicy;
    if (now.federatedPolicy && !fedWas) {
      step(10.1, {
        id: `federated-read:${display(now.key)}`, safety: 'safe', summary: `cross-tenant reads of ${now.name} for the platform role (@Federated)`,
        up: [A.federatedUp(now)], down: [`DROP POLICY IF EXISTS ${q(now.federatedPolicy)} ON ${q(now.name)}`],
      });
    } else if (was && fedWas && !now.federatedPolicy) {
      step(10.1, {
        id: `drop-federated-read:${display(now.key)}`, safety: 'safe', summary: `no more cross-tenant reads of ${now.name} (@Federated removed)`,
        up: [`DROP POLICY IF EXISTS ${q(fedWas)} ON ${q(now.name)}`], down: [B.federatedUp(was)],
      });
    }
  }

  // Phase 11: dropped columns of kept tables.
  for (const now of keptTables) {
    const was = B.table(now.key);
    for (const old of was.columns) {
      if (now.columns.some(c => c.key === old.key)) continue;
      tstep(now, 11, { id: `drop-column:${display(now.key)}.${old.key}`, safety: 'destructive', summary: `drop column ${now.name}.${old.name} and its data`, up: [`ALTER TABLE ${q(now.name)} DROP COLUMN ${q(old.name)}`], down: [`ALTER TABLE ${q(now.name)} ADD COLUMN ${B.columnSql(old, { nullable: true })}`], lossy: 'the column comes back empty' });
      const added = now.columns.filter(c => !was.columns.some(x => x.key === c.key) && A.type(c) === B.type(old));
      if (added.length === 1 && !old.key.includes('#')) hints.push(`${display(now.key)}.${old.key} is dropped and ${display(now.key)}.${added[0]!.key} is added with the same type: if it is a rename, rerun with --rename ${display(now.key)}.${old.key}=${added[0]!.key}`);
    }
  }

  // Phase 12: dropped tables (join tables first).
  for (const t of [...goneTables].reverse()) {
    tstep(t, 12, {
      id: `drop-table:${display(t.key)}`, safety: 'destructive', summary: `drop table ${t.name} and all its rows`,
      up: [`DROP TABLE ${q(t.name)}`],
      down: [B.createTable(t), ...t.indexes.map(i => B.createIndex(t, i)), ...(t.rlsPolicy ? B.rlsUp(t) : []), ...(t.federatedPolicy ? [B.federatedUp(t)] : [])],
      lossy: 'the table comes back empty',
    });
  }
  const goneEntities = goneTables.filter(t => t.kind === 'entity');
  const newEntities = newTables.filter(t => t.kind === 'entity');
  if (goneEntities.length && newEntities.length) {
    hints.push(`table(s) ${goneEntities.map(t => display(t.key)).join(', ')} are dropped and ${newEntities.map(t => display(t.key)).join(', ')} added: if an entity was renamed, rerun with --rename ${display(goneEntities[0]!.key)}=${display(newEntities[0]!.key)}`);
  }

  const ordered = steps.map((s, i) => ({ s, i })).sort((a, b) => a.s.phase - b.s.phase || a.i - b.i).map(({ s: { phase: _p, ...s } }) => s);
  return { steps: ordered, errors, hints };
}

/** SQL of a whole migration: `up` in step order, `down` in reverse step order. */
export function migrationSql(steps: readonly MigrationStep[]): { up: string[]; down: string[] } {
  return { up: steps.flatMap(s => s.up), down: [...steps].reverse().flatMap(s => s.down) };
}

/** Advisory lock that serialises tenant schema DDL: provisioning a tenant and migrating every tenant schema. */
export const TENANT_DDL_LOCK = "pg_advisory_xact_lock(hashtext('stackfoundry:tenant-schemas'))";

/**
 * The schema the model needs. Schema tenancy adds `provision_tenant_schema(uuid)`: a SECURITY DEFINER function,
 * replaced by every migration that changes a tenant table, that creates a registered tenant's schema with the tenant
 * tables at the current version. The API's role can call it without owning or creating anything itself.
 */
export function schemaOf(m: ProjectModel): DbSchema {
  const base = baseSchemaOf(m);
  if (base.tenancy !== 'schema') return base; // database tenancy: tenant databases are built by the tenant migrator
  const control: DbSchema = { ...base, tables: base.tables.filter(t => t.placement !== 'tenant') };
  const diff = diffSchemas(control, base);
  if (diff.errors.length || diff.steps.some(x => x.scope !== 'tenant')) throw new Error(`tenant schema DDL: ${diff.errors.join('; ') || 'unexpected shared step'}`);
  const ddl = diff.steps.flatMap(x => x.up);
  const create = `CREATE OR REPLACE FUNCTION "provision_tenant_schema"(p_tenant uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $fn$
DECLARE
  target text;
BEGIN
  -- Serialised with tenant migrations, so a new schema is always at the version the migrations leave behind.
  PERFORM ${TENANT_DDL_LOCK};
  SELECT t.schema_name INTO target FROM public.tenant t WHERE t.id = p_tenant;
  IF target IS NULL THEN
    RAISE EXCEPTION 'unknown tenant' USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = target) THEN
    RETURN false;
  END IF;
  EXECUTE format('CREATE SCHEMA %I', target);
  PERFORM set_config('search_path', format('%I, public, pg_catalog', target), true);
${ddl.map(sql => `  EXECUTE ${lit(sql)};`).join('\n')}
  RETURN true;
END
$fn$`;
  return { ...base, routines: [...base.routines, { key: 'provision_tenant_schema', phase: 'post', create, drop: 'DROP FUNCTION IF EXISTS "provision_tenant_schema"(uuid)' }] };
}

