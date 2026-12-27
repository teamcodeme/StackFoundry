import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/blocks.generated.mjs: the block list and the audit log. */
export const blocksModule = (): string => GENERATED_JS + String.raw`// The block list (ADR 0059): a client, a user or an address that may call no composed, copied or open API.
import { Refused, body } from './http.generated.mjs';
import { addressParts } from './live.generated.mjs';

const MAX_BLOCKS = 1000;
const KINDS = ['client', 'user', 'address'];
const COLUMNS = 'id, kind, value, reason, expires_at AS "expiresAt", created_at AS "createdAt", created_by AS "createdBy"';

export function blockRoutes({ store }) {
  const list = async () => ({ items: await store.query('SELECT ' + COLUMNS + ' FROM gateway_block ORDER BY id DESC') });

  /** { kind: 'client' | 'user' | 'address', value, reason, expiresAt? }: a client id, a token subject, or an address or range. */
  async function create(req, who, reply) {
    const { kind, value, reason, expiresAt } = body(req, ['kind', 'value', 'reason', 'expiresAt']);
    if (!KINDS.includes(kind)) throw new Refused(400, 'kind: expected ' + KINDS.join(', ') + '.');
    if (typeof value !== 'string' || !value.length || value.length > 255) throw new Refused(400, 'value: expected 1 to 255 characters.');
    if (kind === 'address' && !addressParts(value)) throw new Refused(400, 'value: expected an address or a range such as 203.0.113.0/24.');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw new Refused(400, 'reason: say why, in at most 500 characters.');
    const until = expiresAt === undefined ? null : new Date(typeof expiresAt === 'string' ? expiresAt : NaN);
    if (until && !(until.getTime() > Date.now())) throw new Refused(400, 'expiresAt: expected a time in the future, such as 2027-01-31T10:00:00Z.');
    const made = await store.change(who, async tx => {
      if ((await tx.query('SELECT count(*)::int AS n FROM gateway_block'))[0].n >= MAX_BLOCKS) throw new Refused(409, 'At most ' + MAX_BLOCKS + ' blocks: remove expired ones, or block a range.');
      const [row] = await tx.query('INSERT INTO gateway_block (kind, value, reason, expires_at, created_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (kind, value) DO UPDATE SET reason = excluded.reason, expires_at = excluded.expires_at, created_at = now(), created_by = excluded.created_by RETURNING ' + COLUMNS, [kind, value, reason, until, who.actor]);
      return { result: row, action: 'block.create', target: kind + ' ' + value, detail: { reason, expiresAt: until } };
    });
    reply.code(201);
    return made;
  }

  async function remove(req, who, reply) {
    if (!/^\d{1,18}$/.test(req.params.id)) throw new Refused(404, 'No such block.');
    await store.change(who, async tx => {
      const [row] = await tx.query('DELETE FROM gateway_block WHERE id = $1 RETURNING kind, value', [req.params.id]);
      if (!row) throw new Refused(404, 'No such block.');
      return { action: 'block.delete', target: row.kind + ' ' + row.value };
    });
    reply.code(204);
  }

  /** ?before=<id>&limit=: newest first. */
  async function audit(req) {
    const { before, limit = '50' } = req.query;
    if ((before !== undefined && !/^\d{1,18}$/.test(before)) || !/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) throw new Refused(400, 'Expected before (an entry id) and limit (1 to 200).');
    const items = await store.query('SELECT id, at, actor, action, target, detail, request_id AS "requestId" FROM audit_log WHERE $1::bigint IS NULL OR id < $1 ORDER BY id DESC LIMIT $2', [before === undefined ? null : before, Number(limit)]);
    return { items, next: items.length === Number(limit) ? items[items.length - 1].id : null };
  }

  return [
    ['GET', '/blocks', list],
    ['POST', '/blocks', create],
    ['DELETE', '/blocks/:id', remove],
    ['GET', '/audit', audit],
  ];
}
`;
