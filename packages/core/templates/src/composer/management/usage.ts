import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/usage.generated.mjs: counts calls, for client plans and for the usage report. */
export const usageModule = (): string => GENERATED_JS + String.raw`// Counting calls (ADR 0061). Every replica counts in memory and adds its counts to the store every syncMs, in one
// statement, and reads back what all replicas counted. A call therefore never waits for the store, and a limit can be
// overrun only by what the other replicas served since the last sync. While the store is down, each replica goes on with
// what it knows and keeps its counts for later.
const PERIODS = ['minute', 'day', 'month'];
const MAX_PENDING = 20000;
const HOUR = 3600000;

/** Start and end of the period that holds a moment, in UTC. */
export function periodOf(period, now) {
  const d = new Date(now);
  if (period === 'minute') { const start = now - (now % 60000); return { start, end: start + 60000 }; }
  if (period === 'day') { const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); return { start, end: start + 86400000 }; }
  return { start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth()), end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1) };
}

const outcomeOf = status => (status === 429 ? 'limited' : status >= 500 ? 'failed' : status >= 400 ? 'refused' : 'served');

export function createUsage({ store, syncMs, keepDays, log }) {
  // Keys are JSON arrays: a client id or an API name can hold any separator.
  let calls = new Map(); // [hour, api, client, outcome] → { calls, ms, max }
  let taken = new Map(); // [client, period, start] → calls not yet in the store
  let sending = new Map(); // taken, on its way to the store
  let shared = new Map(); // [client, period, start] → calls of all replicas at the last sync
  let syncing;
  let failing = false;
  let prunedAt = 0;

  const usedBy = key => (shared.get(key) || 0) + (sending.get(key) || 0) + (taken.get(key) || 0);

  /** Counts one call against a plan. Returns undefined, or { period, retryAfter } when a limit is reached (not counted). */
  function take(client, plan, now = Date.now()) {
    const windows = PERIODS.map(period => {
      const { start, end } = periodOf(period, now);
      return { period, end, limit: plan.limits[period], key: JSON.stringify([client, period, start]) };
    });
    const over = windows.filter(w => w.limit !== null && usedBy(w.key) >= w.limit).pop();
    if (over) return { period: over.period, retryAfter: Math.ceil((over.end - now) / 1000) };
    // Every period is counted, limited or not: a limit added later starts from what was really used.
    for (const w of windows) taken.set(w.key, (taken.get(w.key) || 0) + 1);
    return undefined;
  }

  function record(api, client, status, ms, now = Date.now()) {
    const key = JSON.stringify([now - (now % HOUR), api, client, outcomeOf(status)]);
    const c = calls.get(key);
    if (c) { c.calls += 1; c.ms += ms; c.max = Math.max(c.max, ms); }
    else if (calls.size < MAX_PENDING) calls.set(key, { calls: 1, ms, max: ms });
  }

  /** What a client used in the current minute, day and month. */
  const used = (client, now = Date.now()) => Object.fromEntries(PERIODS.map(p => [p, usedBy(JSON.stringify([client, p, periodOf(p, now).start]))]));

  async function exchange() {
    const counted = calls;
    calls = new Map();
    sending = taken;
    taken = new Map();
    try {
      // Sorted, so two replicas take the row locks in the same order.
      const c = Array.from(counted, ([k, v]) => JSON.parse(k).concat(v.calls, v.ms, v.max)).sort();
      const q = Array.from(sending, ([k, v]) => JSON.parse(k).concat(v)).sort();
      const column = (rows, i) => rows.map(r => r[i]);
      const time = v => new Date(v).toISOString();
      if (c.length || q.length) {
        await store.query(
          'WITH c AS (INSERT INTO gateway_usage AS u (hour, api, client, outcome, calls, ms_total, ms_max) SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::text[], $5::bigint[], $6::bigint[], $7::int[]) ' +
          'ON CONFLICT (hour, api, client, outcome) DO UPDATE SET calls = u.calls + excluded.calls, ms_total = u.ms_total + excluded.ms_total, ms_max = greatest(u.ms_max, excluded.ms_max)) ' +
          'INSERT INTO gateway_quota AS t (client, period, start, calls) SELECT * FROM unnest($8::text[], $9::text[], $10::timestamptz[], $11::bigint[]) ' +
          'ON CONFLICT (client, period, start) DO UPDATE SET calls = t.calls + excluded.calls',
          [column(c, 0).map(time), column(c, 1), column(c, 2), column(c, 3), column(c, 4), column(c, 5), column(c, 6), column(q, 0), column(q, 1), column(q, 2).map(time), column(q, 3)]);
      }
    } catch (err) {
      // Not saved: count it again with the next sync.
      for (const [k, v] of counted) { const now = calls.get(k); calls.set(k, now ? { calls: now.calls + v.calls, ms: now.ms + v.ms, max: Math.max(now.max, v.max) } : v); }
      for (const [k, v] of sending) taken.set(k, (taken.get(k) || 0) + v);
      sending = new Map();
      throw err;
    }
    const now = Date.now();
    // What was just saved stays counted until the new totals are here.
    const saved = sending;
    try {
      const rows = await store.query('SELECT client, period, start, calls FROM gateway_quota WHERE (period, start) IN ((\'minute\', $1), (\'day\', $2), (\'month\', $3))', PERIODS.map(p => time0(p, now)));
      shared = new Map(rows.map(r => [JSON.stringify([r.client, r.period, r.start.getTime()]), Number(r.calls)]));
    } catch (err) {
      for (const [k, v] of saved) shared.set(k, (shared.get(k) || 0) + v);
      throw err;
    } finally { sending = new Map(); }
    if (now - prunedAt > HOUR) {
      prunedAt = now;
      await store.query("DELETE FROM gateway_quota WHERE (period = 'minute' AND start < now() - interval '1 hour') OR (period = 'day' AND start < now() - interval '40 days') OR start < now() - interval '400 days'");
      await store.query('DELETE FROM gateway_usage WHERE hour < now() - make_interval(days => $1)', [keepDays]);
    }
  }
  const time0 = (period, now) => new Date(periodOf(period, now).start).toISOString();

  async function sync() {
    if (!syncing) syncing = exchange().finally(() => { syncing = undefined; });
    try {
      await syncing;
      failing = false;
    } catch (err) {
      if (!failing) log.error({ err: String(err.cause?.message || err.message) }, 'usage is not saved: counting goes on in this replica');
      failing = true;
    }
  }

  const timer = setInterval(sync, syncMs);
  timer.unref();
  return {
    take, record, used, sync,
    /** Saves what is still here. */
    async close() { clearInterval(timer); await sync(); await sync(); },
  };
}
`;
