import { createHash } from 'node:crypto';
import type { EntityModel, FieldModel, ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines } from '../shared/code.js';

/** PostgreSQL identifiers are limited to 63 bytes: long names keep a readable prefix plus a stable hash. */
export function pgName(name: string): string {
  if (name.length <= 63) return name;
  return name.slice(0, 54) + '_' + createHash('sha256').update(name).digest('hex').slice(0, 8);
}

const id = (name: string) => `"${pgName(name)}"`;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

function columnSql(f: FieldModel, m: ProjectModel): string[] {
  const type = f.kind === 'enum' ? id(m.enums.find(e => e.name === f.enumName)!.dbName) : f.version ? 'integer' : f.dbType;
  const parts = [id(f.column), type];
  if (f.required || f.version) parts.push('NOT NULL');
  if (f.sqlDefault !== undefined) parts.push(`DEFAULT ${f.sqlDefault}`);
  const out = [parts.join(' ')];
  if (f.kind === 'imageBlob') out.push(`${id(f.column + '_content_type')} varchar(100)`);
  return out;
}

function checks(e: EntityModel): string[] {
  const out: string[] = [];
  for (const f of e.fields) {
    const c = id(f.column);
    const num = ['integer', 'long', 'float', 'double', 'decimal'].includes(f.kind);
    if (num && f.min !== undefined) out.push(`CONSTRAINT ${id(`ck_${e.table}_${f.column}_min`)} CHECK (${c} >= ${f.min})`);
    if (num && f.max !== undefined) out.push(`CONSTRAINT ${id(`ck_${e.table}_${f.column}_max`)} CHECK (${c} <= ${f.max})`);
    if ((f.kind === 'string' || f.kind === 'text') && f.minLength !== undefined && f.minLength > 0) out.push(`CONSTRAINT ${id(`ck_${e.table}_${f.column}_min_length`)} CHECK (char_length(${c}) >= ${f.minLength})`);
    if (f.kind === 'text' && f.maxLength !== undefined) out.push(`CONSTRAINT ${id(`ck_${e.table}_${f.column}_max_length`)} CHECK (char_length(${c}) <= ${f.maxLength})`);
    if ((f.kind === 'blob' || f.kind === 'imageBlob') && f.maxBytes !== undefined) out.push(`CONSTRAINT ${id(`ck_${e.table}_${f.column}_max_bytes`)} CHECK (octet_length(${c}) <= ${f.maxBytes})`);
  }
  return out;
}

/** SQL statements of the initial schema, in dependency-safe order. */
export function initialSchemaSql(m: ProjectModel): { up: string[]; down: string[] } {
  const up: string[] = [];
  const down: string[] = [];
  for (const en of m.enums) {
    up.push(`CREATE TYPE ${id(en.dbName)} AS ENUM (${en.values.map(v => lit(v.name)).join(', ')})`);
  }
  for (const e of m.entities) {
    const cols = [`${id('id')} uuid NOT NULL DEFAULT gen_random_uuid()`, ...e.fields.flatMap(f => columnSql(f, m))];
    for (const r of e.relations) {
      if (r.joinColumn) cols.push(`${id(r.joinColumn)} uuid${r.required ? ' NOT NULL' : ''}`);
    }
    const constraints = [`CONSTRAINT ${id(`pk_${e.table}`)} PRIMARY KEY (${id('id')})`];
    for (const f of e.fields.filter(x => x.unique)) constraints.push(`CONSTRAINT ${id(`uq_${e.table}_${f.column}`)} UNIQUE (${id(f.column)})`);
    for (const r of e.relations.filter(x => x.side === 'one-to-one-owner')) constraints.push(`CONSTRAINT ${id(`uq_${e.table}_${r.joinColumn}`)} UNIQUE (${id(r.joinColumn!)})`);
    constraints.push(...checks(e));
    up.push(`CREATE TABLE ${id(e.table)} (\n  ${[...cols, ...constraints].join(',\n  ')}\n)`);
  }
  for (const e of m.entities) {
    for (const r of e.relations) {
      const target = m.entities.find(x => x.name === r.target)!;
      if (r.joinColumn) {
        up.push(`ALTER TABLE ${id(e.table)} ADD CONSTRAINT ${id(`fk_${e.table}_${r.joinColumn}`)} FOREIGN KEY (${id(r.joinColumn)}) REFERENCES ${id(target.table)} (${id('id')}) ON DELETE ${r.required ? 'RESTRICT' : 'SET NULL'}`);
        if (r.side === 'many-to-one') up.push(`CREATE INDEX ${id(`ix_${e.table}_${r.joinColumn}`)} ON ${id(e.table)} (${id(r.joinColumn)})`);
      }
      if (r.joinTable) {
        const jt = r.joinTable;
        up.push(`CREATE TABLE ${id(jt.name)} (\n  ${[
          `${id(jt.ownerColumn)} uuid NOT NULL`,
          `${id(jt.targetColumn)} uuid NOT NULL`,
          `CONSTRAINT ${id(`pk_${jt.name}`)} PRIMARY KEY (${id(jt.ownerColumn)}, ${id(jt.targetColumn)})`,
          `CONSTRAINT ${id(`fk_${jt.name}_${jt.ownerColumn}`)} FOREIGN KEY (${id(jt.ownerColumn)}) REFERENCES ${id(e.table)} (${id('id')}) ON DELETE CASCADE`,
          `CONSTRAINT ${id(`fk_${jt.name}_${jt.targetColumn}`)} FOREIGN KEY (${id(jt.targetColumn)}) REFERENCES ${id(target.table)} (${id('id')}) ON DELETE CASCADE`,
        ].join(',\n  ')}\n)`);
        up.push(`CREATE INDEX ${id(`ix_${jt.name}_${jt.targetColumn}`)} ON ${id(jt.name)} (${id(jt.targetColumn)})`);
        down.unshift(`DROP TABLE IF EXISTS ${id(jt.name)}`);
      }
    }
  }
  // Append-only audit log (security.auditLog): rows can be inserted and read, never changed or removed.
  up.push(`CREATE TABLE "audit_log" (
  "id" bigint GENERATED ALWAYS AS IDENTITY,
  "occurred_at" timestamptz NOT NULL DEFAULT now(),
  "request_id" varchar(128),
  "actor" varchar(255),
  "ip" varchar(64),
  "action" varchar(64) NOT NULL,
  "resource" varchar(128),
  "resource_id" varchar(128),
  "outcome" varchar(16) NOT NULL,
  "details" jsonb,
  CONSTRAINT "pk_audit_log" PRIMARY KEY ("id")
)`);
  up.push('CREATE INDEX "ix_audit_log_occurred_at" ON "audit_log" ("occurred_at")');
  up.push(`CREATE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END
$fn$`);
  up.push('CREATE TRIGGER "audit_log_no_change" BEFORE UPDATE OR DELETE ON "audit_log" FOR EACH ROW EXECUTE FUNCTION "audit_log_append_only"()');
  up.push('CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "audit_log_append_only"()');
  down.unshift('DROP TABLE IF EXISTS "audit_log"', 'DROP FUNCTION IF EXISTS "audit_log_append_only"()');
  down.push(...[...m.entities].reverse().map(e => `DROP TABLE IF EXISTS ${id(e.table)} CASCADE`));
  down.push(...[...m.enums].reverse().map(en => `DROP TYPE IF EXISTS ${id(en.dbName)}`));
  return { up, down };
}

const tsString = (sql: string) => '`' + sql.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';

/** database/migrations/0001-initial-schema.generated.ts */
export function initialMigration(m: ProjectModel): string {
  const { up, down } = initialSchemaSql(m);
  return file(lines(
    GENERATED_TS,
    '// Initial schema derived from the JDL/GDL model. Later schema changes are planned as reviewed migrations (P3);',
    '// once this migration has run anywhere that matters, treat it as immutable.',
    "import type { MigrationInterface, QueryRunner } from 'typeorm';",
    '',
    'export class InitialSchema1000000000001 implements MigrationInterface {',
    "  name = 'InitialSchema1000000000001';",
    '',
    '  async up(queryRunner: QueryRunner): Promise<void> {',
    ...up.map(s => `    await queryRunner.query(${tsString(s)});`),
    '  }',
    '',
    '  async down(queryRunner: QueryRunner): Promise<void> {',
    ...down.map(s => `    await queryRunner.query(${tsString(s)});`),
    '  }',
    '}',
  ));
}

export function migrationsIndex(): string {
  return file(`${GENERATED_TS}
// Ordered list of migrations. Explicit imports keep the build deterministic (no filesystem globbing at runtime).
import { InitialSchema1000000000001 } from './0001-initial-schema.generated.js';

export const MIGRATIONS = [InitialSchema1000000000001];
`);
}
