/** Broadcasts (P5, ADR 0073): one record of a @Federated entity saved in many tenants. What the other templates need to know. */
import type { EntityModel, FieldModel, ProjectModel } from '../model.js';
import { ownerMany, ownerSingle } from '../entity/types.js';

export interface BroadcastTarget {
  readonly entity: EntityModel;
  /** Unique fields: one of them says which record of a tenant is meant, because ids differ between tenants. */
  readonly matches: readonly FieldModel[];
  /** References to records of one tenant: they mean nothing in another one. */
  readonly refused: readonly string[];
}

const MATCH_KINDS: ReadonlySet<FieldModel['kind']> = new Set(['string', 'integer', 'long', 'uuid', 'enum', 'decimal']);

/** Undefined when the entity cannot be broadcast; `why` says it for the documentation and for errors. */
export function broadcastOf(e: EntityModel, m: ProjectModel): BroadcastTarget | undefined {
  return broadcastBlocker(e, m) === undefined ? { entity: e, matches: matchFields(e), refused: tenantReferences(e, m).flatMap(r => r.dtoProperty ?? []) } : undefined;
}

export function broadcastBlocker(e: EntityModel, m: ProjectModel): string | undefined {
  if (e.scope !== 'tenant' || m.tenancy.mode === 'single' || !e.features.federated) return 'it is not a @Federated entity of a tenant';
  if (m.serverless === 'aws-lambda') return 'AWS Lambda does no work between requests';
  if (!e.actions.includes('create') || !e.actions.includes('update')) return 'it is read-only';
  if (e.features.draftable) return 'it has drafts';
  if (matchFields(e).length === 0) return 'it has no unique field that says which record is meant in each tenant';
  if (tenantReferences(e, m).some(r => r.required)) return 'it needs a reference to a record of the tenant';
  return undefined;
}

export const broadcastTargets = (m: ProjectModel): BroadcastTarget[] => m.entities.flatMap(e => broadcastOf(e, m) ?? []);

export const hasBroadcast = (m: ProjectModel): boolean => broadcastTargets(m).length > 0;

export const BROADCASTS_PATH = '/api/platform/broadcasts';
export const BROADCAST_PERMISSION = 'platform:broadcast';
export const DELIVERY_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'skipped', 'superseded'] as const;

function matchFields(e: EntityModel): FieldModel[] {
  return e.fields.filter(f => f.unique && !f.version && MATCH_KINDS.has(f.kind));
}

function tenantReferences(e: EntityModel, m: ProjectModel) {
  return e.relations.filter(r => (ownerSingle(r) || ownerMany(r)) && m.entities.find(x => x.name === r.target)?.scope !== 'global');
}

/** The broadcast part of the OpenAPI contract. */
export function broadcastSchemas(m: ProjectModel): Record<string, unknown> {
  const text = { type: 'string' };
  const time = { type: 'string', format: 'date-time' };
  const uuid = { type: 'string', format: 'uuid' };
  const whole = { type: 'integer' };
  const nullable = (schema: Record<string, unknown>) => ({ ...schema, nullable: true });
  const object = (properties: Record<string, unknown>) => ({ type: 'object', required: Object.keys(properties), properties });
  return {
    ...Object.fromEntries(broadcastTargets(m).map(({ entity: e, matches }) => [`Broadcast${e.name}`, {
      type: 'object', additionalProperties: false, required: ['match', 'record'],
      properties: { match: { type: 'string', enum: matches.map(f => f.name) }, record: { $ref: `#/components/schemas/Create${e.name}` }, tenants: { type: 'array', items: uuid, minItems: 1, maxItems: 1000, uniqueItems: true } },
    }])),
    Broadcast: object({ id: uuid, resource: text, match: text, value: text, createdAt: time, createdBy: nullable(text), tenants: object(Object.fromEntries(DELIVERY_STATUSES.map(s => [s, whole]))) }),
    BroadcastDelivery: object({ tenantId: uuid, status: { type: 'string', enum: DELIVERY_STATUSES }, attempts: whole, finishedAt: nullable(time), error: nullable(text) }),
  };
}
