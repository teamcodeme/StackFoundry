import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/plans.generated.mjs: client plans and the usage report. */
export const plansModule = (): string => GENERATED_JS + String.raw`// Client plans (ADR 0061): how many calls a client may make per minute, day and month, over all its APIs and all
// replicas; and the report of who called what.
import { Refused, body } from './http.generated.mjs';

const MAX_PLANS = 100;
const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const LIMITS = ['perMinute', 'perDay', 'perMonth'];
const COLUMNS = 'name, description, per_minute AS "perMinute", per_day AS "perDay", per_month AS "perMonth", updated_at AS "updatedAt", updated_by AS "updatedBy"';
const GROUPS = { api: 'api', client: 'client', outcome: 'outcome', hour: 'hour', day: "date_trunc('day', hour, 'UTC')" };
const DAY = 86400000;

export function planRoutes({ store, keepDays, sync }) {
  const nameOf = req => {
    if (!NAME.test(req.params.name)) throw new Refused(404, 'No such plan.');
    return req.params.name;
  };

  /** { description?, perMinute?, perDay?, perMonth? }: at least one limit. */
  function limits(b) {
    const { description = '' } = b;
    if (typeof description !== 'string' || description.length > 500) throw new Refused(400, 'description: expected at most 500 characters.');
    for (const k of LIMITS) if (b[k] !== undefined && b[k] !== null && (!Number.isInteger(b[k]) || b[k] < 1 || b[k] > 1e9)) throw new Refused(400, k + ': expected an integer from 1 to 1000000000.');
    if (LIMITS.every(k => b[k] === undefined || b[k] === null)) throw new Refused(400, 'A plan needs at least one of ' + LIMITS.join(', ') + '.');
    return [description].concat(LIMITS.map(k => (b[k] === undefined ? null : b[k])));
  }

  const list = async () => ({ items: await store.query('SELECT ' + COLUMNS + ', (SELECT count(*)::int FROM gateway_client c WHERE c.plan = p.name) AS clients FROM gateway_plan p ORDER BY name') });

  async function create(req, who, reply) {
    const b = body(req, ['name', 'description'].concat(LIMITS));
    if (typeof b.name !== 'string' || !NAME.test(b.name)) throw new Refused(400, 'name: expected a lower-case name such as gold.');
    const values = limits(b);
    const made = await store.change(who, async tx => {
      if ((await tx.query('SELECT count(*)::int AS n FROM gateway_plan'))[0].n >= MAX_PLANS) throw new Refused(409, 'At most ' + MAX_PLANS + ' plans can be made here.');
      const [row] = await tx.query('INSERT INTO gateway_plan (name, description, per_minute, per_day, per_month, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (name) DO NOTHING RETURNING ' + COLUMNS, [b.name].concat(values, who.actor));
      if (!row) throw new Refused(409, 'A plan is already named ' + b.name + '.');
      return { result: row, action: 'plan.create', target: b.name, detail: { perMinute: row.perMinute, perDay: row.perDay, perMonth: row.perMonth } };
    });
    reply.code(201);
    return made;
  }

  /** The whole plan: a limit that is left out is removed. */
  async function update(req, who) {
    const name = nameOf(req);
    const values = limits(body(req, ['description'].concat(LIMITS)));
    return store.change(who, async tx => {
      const [row] = await tx.query('UPDATE gateway_plan SET description = $2, per_minute = $3, per_day = $4, per_month = $5, updated_at = now(), updated_by = $6 WHERE name = $1 RETURNING ' + COLUMNS, [name].concat(values, who.actor));
      if (!row) throw new Refused(404, 'No plan is named ' + name + '.');
      return { result: row, action: 'plan.update', target: name, detail: { perMinute: row.perMinute, perDay: row.perDay, perMonth: row.perMonth } };
    });
  }

  async function remove(req, who, reply) {
    const name = nameOf(req);
    await store.change(who, async tx => {
      const [{ n }] = await tx.query('SELECT count(*)::int AS n FROM gateway_client WHERE plan = $1', [name]);
      if (n) throw new Refused(409, name + ' is the plan of ' + n + (n === 1 ? ' client' : ' clients') + ': give them another one first.');
      if (!(await tx.query('DELETE FROM gateway_plan WHERE name = $1 RETURNING name', [name])).length) throw new Refused(404, 'No plan is named ' + name + '.');
      return { action: 'plan.delete', target: name };
    });
    reply.code(204);
  }

  const time = (value, fallback, key) => {
    if (value === undefined) return fallback;
    const t = /^\d{4}-\d{2}-\d{2}(T[0-9:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(value) ? new Date(value).getTime() : NaN;
    if (Number.isNaN(t)) throw new Refused(400, key + ': expected a time such as 2027-01-31T10:00:00Z.');
    return t;
  };

  /** ?by=api|client|outcome|hour|day&from=&to=&api=&client=: the last day unless from says otherwise. */
  async function usage(req) {
    const q = req.query;
    for (const [k, v] of Object.entries(q)) if (!['by', 'from', 'to', 'api', 'client'].includes(k) || typeof v !== 'string' || v.length > 255 || v.includes('\0')) throw new Refused(400, 'Expected by, from, to, api and client, each once.');
    const by = q.by === undefined ? 'api' : q.by;
    if (!Object.prototype.hasOwnProperty.call(GROUPS, by)) throw new Refused(400, 'by: expected ' + Object.keys(GROUPS).join(', ') + '.');
    const to = time(q.to, Date.now(), 'to');
    const from = time(q.from, to - DAY, 'from');
    if (from >= to || to - from > (keepDays + 1) * DAY) throw new Refused(400, 'from: expected a time before to, at most ' + keepDays + ' days.');
    await sync();
    const items = await store.query(
      'SELECT ' + GROUPS[by] + " AS key, sum(calls)::float8 AS calls, coalesce(sum(calls) FILTER (WHERE outcome = 'served'), 0)::float8 AS served, coalesce(sum(calls) FILTER (WHERE outcome = 'refused'), 0)::float8 AS refused, " +
      "coalesce(sum(calls) FILTER (WHERE outcome = 'limited'), 0)::float8 AS limited, coalesce(sum(calls) FILTER (WHERE outcome = 'failed'), 0)::float8 AS failed, " +
      'round(sum(ms_total) / sum(calls), 1)::float8 AS "averageMs", max(ms_max) AS "maxMs" FROM gateway_usage WHERE hour >= date_trunc(\'hour\', $1::timestamptz) AND hour < $2 AND ($3::text IS NULL OR api = $3) AND ($4::text IS NULL OR client = $4) ' +
      'GROUP BY 1 ORDER BY ' + (by === 'hour' || by === 'day' ? '1' : '2 DESC, 1') + ' LIMIT 1000',
      [new Date(from).toISOString(), new Date(to).toISOString(), q.api === undefined ? null : q.api, q.client === undefined ? null : q.client]);
    return { by, from: new Date(from).toISOString(), to: new Date(to).toISOString(), items };
  }

  return [
    ['GET', '/plans', list],
    ['POST', '/plans', create],
    ['PUT', '/plans/:name', update],
    ['DELETE', '/plans/:name', remove],
    ['GET', '/usage', usage],
  ];
}
`;
