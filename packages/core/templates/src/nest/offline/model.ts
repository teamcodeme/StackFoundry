/** Offline clients (ADR 0077): which entities a device may keep, who may ask for changes, and the settings. */
import { createHash } from 'node:crypto';
import type { EntityModel, ProjectModel } from '../model.js';
import { lines } from '../shared/code.js';

export const SYNC_PERMISSION = 'sync:pull';
export const SYNC_PATH = '/api/sync';
/** Records in one answer. */
export const MAX_SYNC_PAGE = 100;
/** The revision of a record that has not changed since offline clients were switched on. */
export const FIRST_REVISION = '00000000-0000-0000-0000-000000000000';

export const syncEntities = (m: ProjectModel): readonly EntityModel[] => m.entities.filter(e => m.offline?.entities.includes(e.name));
export const isSynced = (m: ProjectModel, e: EntityModel): boolean => m.offline?.entities.includes(e.name) === true;

/** Every role that may read a synced entity may ask; the answer holds only what the caller may read. */
export const syncRoles = (m: ProjectModel): readonly string[] => [...new Set(syncEntities(m).flatMap(e => e.policy.roles['read'] ?? []))].sort();

/** Changes when the records of an entity look different, so that devices fetch them again after such a release. */
export function recordShape(e: EntityModel): string {
  const shape = [
    e.fields.map(f => [f.name, f.kind, f.enumName ?? null]),
    (e.files ?? []).map(f => f.name),
    e.relations.map(r => [r.name, r.side, r.target, r.displayField ?? null]),
    e.features,
  ];
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 12);
}

export const syncEnvExample = (): string => lines(
  '# Offline clients (ADR 0077): how long deletions are remembered. A device that was away longer fetches everything again.',
  '# SYNC_RETENTION_DAYS=90',
  '',
);

/** The routes that write one record of a synced entity, as a regular expression literal. */
export const repeatableRoutes = (m: ProjectModel): string => `/^\\/api\\/(?:${syncEntities(m).map(e => e.resource).join('|')})(?:\\/[0-9a-fA-F-]{36})?\\/?$/`;
