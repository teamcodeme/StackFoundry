/** disaster-recovery/runbooks/broadcasts.md */
import type { ProjectModel } from '../model.js';
import { file } from '../shared/code.js';
import { BROADCASTS_PATH, broadcastTargets } from './model.js';

export function broadcastRunbook(m: ProjectModel): string {
  return file(`# Broadcasts (${m.title})

A broadcast saves one record in many tenants (ADR 0073). The tables \`broadcast\` and \`broadcast_delivery\` hold the record and the
result for each tenant; they are part of the backup of the control database. Resources: ${broadcastTargets(m).map(t => t.entity.resource).join(', ')}.

## Some tenants failed

1. \`GET ${BROADCASTS_PATH}/<id>/deliveries?status=failed\` names the tenants and the reason.
2. Correct the reason: a quota that is reached, another record with the same unique value, a tenant that is being moved.
3. \`POST ${BROADCASTS_PATH}/<id>/retry\` tries the failed and skipped tenants again. A tenant that got a newer version of the
   record keeps the newer one.

## The wrong record went out

Broadcast the right one with the same \`match\` value. It replaces the record in every tenant, and deliveries of the wrong one
that still wait are dropped. What a tenant had before is in the backups only.

## Stop everything

Set BROADCAST_WORKER=false on every replica and restart. To drop what waits:
\`UPDATE broadcast_delivery SET status = 'skipped', finished_at = now() WHERE status = 'queued';\`

## After a restore

- Deliveries that waited at the restore point go out again. To check first, start with BROADCAST_WORKER=false.
- When one tenant was restored to an older time, broadcast the records it must have again, with \`"tenants": ["<id>"]\`.
- Start a copy for a drill with BROADCAST_WORKER=false, so it does not write to tenant databases that others use.
`);
}
