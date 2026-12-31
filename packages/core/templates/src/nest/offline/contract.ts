/** GET /api/sync and the headers of repeatable writes in the API contract (ADR 0077). */
import type { EntityModel, ProjectModel } from '../model.js';
import { type ContractPart, denied, json, object, problem, query, uuid } from '../contracts/openapi-parts.js';
import { MAX_SYNC_PAGE, SYNC_PATH, isSynced, syncEntities } from './model.js';

export function offlineContract(m: ProjectModel): ContractPart {
  if (!m.offline) return { paths: {}, schemas: {} };
  const resources = syncEntities(m).map(e => e.resource);
  return {
    schemas: {
      SyncChange: object({
        resource: { type: 'string', enum: resources }, id: uuid,
        revision: { ...uuid, description: 'State of the record, for If-Match' },
        record: { type: 'object', nullable: true, description: 'The record as GET /api/<resource>/<id> shows it to the caller; null: deleted, or no longer visible to the caller' },
      }),
      SyncPage: object({
        cursor: { type: 'string', description: 'Pass it in the next request' },
        more: { type: 'boolean', description: 'false: the caller has everything up to now' },
        changes: { type: 'array', items: { $ref: '#/components/schemas/SyncChange' } },
      }),
    },
    paths: { [SYNC_PATH]: { get: {
      tags: ['Sync'], operationId: 'pullChanges',
      description: 'Without a cursor: every record the caller may read, page by page. With the cursor of the last answer: what changed since. A record can come more than once; the last one counts.',
      parameters: [
        query('cursor', { type: 'string', maxLength: 1000 }),
        query('resources', { type: 'string', maxLength: 4000 }, `Comma-separated, the same in every request (default: all the caller may read): ${resources.join(', ')}`),
        query('size', { type: 'integer', minimum: 1, maximum: Math.min(MAX_SYNC_PAGE, m.security.maxPageSize) }),
      ],
      responses: {
        '200': { description: 'Changes, oldest first', content: json('SyncPage') }, '400': problem('Invalid input'), ...denied,
        '410': problem('Start again without a cursor: the device was away too long, or what the caller may see has changed'),
      },
    } } },
  };
}

interface Operation { parameters?: unknown[]; responses: Record<string, unknown> }

const key = (description: string) => ({ name: 'Idempotency-Key', in: 'header', schema: uuid, description });
const KEY = key('Sent again with the same key, the write has no second effect. The key becomes the revision of the record.');
const IF_MATCH = { name: 'If-Match', in: 'header', schema: { type: 'string' }, description: 'Revision from GET /api/sync, in quotes: write only if nobody changed the record since' };

/** Adds the headers to the single writes of a synced entity. */
export function addWriteHeaders(m: ProjectModel, e: EntityModel, collection: Record<string, unknown>, item: Record<string, unknown>): void {
  if (!isSynced(m, e)) return;
  const create = collection['post'] as Operation | undefined;
  if (create) create.parameters = [...(create.parameters ?? []), key('Sent again with the same key, the request makes no second record. The key becomes the id of the record.')];
  for (const method of ['put', 'patch', 'delete']) {
    const operation = item[method] as Operation | undefined;
    if (!operation) continue;
    operation.parameters = [...(operation.parameters ?? []), KEY, IF_MATCH];
    operation.responses['412'] = problem('The record was changed by someone else');
  }
}
