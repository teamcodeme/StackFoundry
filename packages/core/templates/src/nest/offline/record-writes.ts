import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, q } from '../shared/code.js';
import { FIRST_REVISION, syncEntities } from './model.js';

/** apps/api/src/sync/record-writes.generated.ts */
export function recordWrites(m: ProjectModel): string {
  const multi = m.tenancy.mode !== 'single';
  const global = multi ? syncEntities(m).filter(e => e.scope === 'global').map(e => e.resource) : [];
  const tenant = `currentContext()?.tenant?.id ?? null`;
  return file(`${GENERATED_TS}
// Writes that can be repeated and that notice other people's changes (ADR 0077), for clients that were offline.
//   Idempotency-Key: <uuid>  a create gives the record this id; any write gives it this revision. Sent again, the write
//                            has no second effect and is answered with the record.
//   If-Match: "<uuid>"       the write happens only if the record still has this revision; otherwise the answer is 412.
import { BadRequestException, PreconditionFailedException } from '@nestjs/common';
import type { EntityManager, EntityTarget, ObjectLiteral } from 'typeorm';
import { currentContext } from '../common/request-context/request-context.generated.js';

/** The revision of a record that has not changed since the changes are recorded. */
export const FIRST_REVISION = '${FIRST_REVISION}';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REVISION = /^"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"$/;

/** The Idempotency-Key of this request. */
export function writeKey(): string | undefined {
  const key = currentContext()?.write?.key;
  if (key !== undefined && (!UUID.test(key) || key === FIRST_REVISION)) throw new BadRequestException('Idempotency-Key must be a random UUID in lower case.');
  return key;
}

function expectedRevision(): string | undefined {
  const header = currentContext()?.write?.ifMatch;
  if (header === undefined) return undefined;
  const revision = REVISION.exec(header)?.[1];
  if (revision === undefined) throw new BadRequestException('If-Match must be one revision of the record, in quotes.');
  return revision;
}

const useRevision = (manager: EntityManager, key: string): Promise<unknown> => manager.query("SELECT set_config('app.revision', $1, true)", [key]);

/** Whether an earlier request with this key made the record. If not, what this transaction writes gets the key as revision. */
export async function alreadyCreated(manager: EntityManager, target: EntityTarget<ObjectLiteral>, key: string): Promise<boolean> {
  // Two requests with one key at the same time: the second waits, and then finds the record of the first.
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
  if (await manager.getRepository(target).exists({ where: { id: key }, withDeleted: true })) return true;
  await useRevision(manager, key);
  return false;
}

/**
 * Whether an earlier request with this key already made the change. Throws 412 when the record is not at the expected
 * revision. \`lock\` finds the record for the caller (404) and locks it, so that nothing changes it after the check.
 */
export async function alreadyWritten(manager: EntityManager, resource: string, id: string, lock: () => Promise<void>): Promise<boolean> {
  const [key, expected] = [writeKey(), expectedRevision()];
  if (key === undefined && expected === undefined) return false;
  await lock();
  const [row]: { revision: string }[] = await manager.query('SELECT revision FROM sync_change WHERE resource = $1 AND resource_id = $2', [resource, id]);
  const revision = row?.revision ?? FIRST_REVISION;
  if (key !== undefined && revision === key) return true;
  if (expected !== undefined && revision !== expected) throw new PreconditionFailedException('The record was changed by someone else.');
  if (key === undefined) return false;
  await useRevision(manager, key);
  // Also when the change turns out to change nothing: the client goes on from this revision.
  await manager.query(
    \`INSERT INTO sync_change (resource, resource_id${multi ? ', tenant_id' : ''}, xid, revision) VALUES ($1, $2${multi ? ', $4' : ''}, pg_current_xact_id(), $3)
     ON CONFLICT (resource, resource_id) DO UPDATE SET xid = EXCLUDED.xid, revision = EXCLUDED.revision, changed_at = now()\`,
    [resource, id, key${multi ? `, ${global.length ? `[${global.map(q).join(', ')}].includes(resource) ? null : ${tenant}` : tenant}` : ''}],
  );
  return false;
}
`);
}
