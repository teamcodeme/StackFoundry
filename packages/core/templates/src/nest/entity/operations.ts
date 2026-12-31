import type { CrudAction, DocumentEntityModel, EntityModel, ProjectModel } from '../model.js';
import { toolOperations } from '../records/operations.js';

/** A route of an entity and the action whose policy guards it. */
export interface EntityOperation {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** After the resource; `{id}` stands for a record. */
  readonly path: string;
  readonly action: CrudAction;
  /** Open to callers without a token (@Public). */
  readonly open: boolean;
}

/** The plain requests that records and documents have in common. */
export function crudOperations(e: Pick<EntityModel | DocumentEntityModel, 'actions' | 'publicActions'>): EntityOperation[] {
  const all: readonly (readonly [EntityOperation['method'], string, CrudAction, CrudAction])[] = [
    ['GET', '', 'read', 'read'], ['GET', '/aggregate', 'read', 'read'], ['GET', '/{id}', 'read', 'read'],
    ['POST', '', 'create', 'create'], ['PUT', '/{id}', 'update', 'create'], ['PATCH', '/{id}', 'update', 'update'],
    ['POST', '/bulk', 'create', 'create'], ['DELETE', '/{id}', 'delete', 'delete'], ['POST', '/bulk-delete', 'delete', 'delete'],
  ];
  return all.filter(([, , , needs]) => e.actions.includes(needs)).map(([method, path, action]) => ({ method, path, action, open: e.publicActions.includes(action) }));
}

/** Every route of an entity. Record tools (ADR 0069) need a signed-in caller, also where the plain action is public. */
export function entityOperations(e: EntityModel, m: ProjectModel): EntityOperation[] {
  return [...crudOperations(e), ...toolOperations(e, m).map(op => ({ method: op.method, path: `/${op.path.replace(':id', '{id}')}`, action: op.action, open: false }))];
}
