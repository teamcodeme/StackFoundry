/** The tables and triggers behind offline clients (ADR 0077). */
import type { ProjectModel } from '../model.js';
import type { DbRoutine } from '../database/schema.js';
import { syncEntities } from './model.js';

/** Data that a backup leaves out: it describes this database, so a restored one must start without it. */
export const SYNC_TABLES = ['sync_change', 'sync_state'] as const;

/**
 * One row per changed record, written in the transaction of the change. `xid` puts changes in an order that readers can
 * follow without missing a transaction that commits late; `revision` names the state of the record, and is the
 * Idempotency-Key of the write when there is one.
 */
export function syncRoutines(m: ProjectModel, pgName: (name: string) => string): DbRoutine[] {
  const multi = m.tenancy.mode !== 'single';
  const tenant = { column: multi ? ', "tenant_id"' : '', value: multi ? ", (rec->>'tenant_id')::uuid" : '' };
  const routines: DbRoutine[] = [{ key: 'sync_record', phase: 'pre', drop: 'DROP FUNCTION IF EXISTS "sync_record"()', create: `CREATE OR REPLACE FUNCTION "sync_record"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  rec jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  -- The table itself (id), or a join table, whose rows are part of the record in this column.
  is_link boolean := TG_ARGV[1] <> 'id';
BEGIN
  INSERT INTO "sync_change" AS c ("resource", "resource_id"${tenant.column}, "xid", "revision", "deleted")
  VALUES (TG_ARGV[0], (rec->>TG_ARGV[1])::uuid${tenant.value}, pg_current_xact_id(), COALESCE(NULLIF(current_setting('app.revision', true), '')::uuid, gen_random_uuid()), NOT is_link AND TG_OP = 'DELETE')
  ON CONFLICT ("resource", "resource_id") DO UPDATE
    SET "xid" = EXCLUDED."xid", "revision" = EXCLUDED."revision", "changed_at" = now(), "deleted" = CASE WHEN is_link THEN c."deleted" ELSE EXCLUDED."deleted" END;
  RETURN NULL;
END
$fn$` }];
  const trigger = (key: string, table: string, resource: string, column: string): DbRoutine => {
    const name = pgName(`sync_${table}`);
    return { key: `sync:${key}`, phase: 'post', drop: `DROP TRIGGER IF EXISTS "${name}" ON "${pgName(table)}"`, create: `CREATE TRIGGER "${name}" AFTER INSERT OR UPDATE OR DELETE ON "${pgName(table)}" FOR EACH ROW EXECUTE FUNCTION "sync_record"('${resource}', '${column}')` };
  };
  for (const e of syncEntities(m)) {
    routines.push(trigger(e.name, e.table, e.resource, 'id'));
    for (const r of e.relations) if (r.joinTable) routines.push(trigger(`${e.name}.${r.name}`, r.joinTable.name, e.resource, r.joinTable.ownerColumn));
  }
  return routines;
}
