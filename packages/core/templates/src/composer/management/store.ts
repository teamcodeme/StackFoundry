import { GENERATED_JS } from './header.js';

/** apps/composer/src/management/store.generated.mjs */
export const storeModule = (): string => GENERATED_JS + String.raw`// The gateway store (ADR 0059): APIs, clients, blocks and the audit log. Every change runs in one transaction that holds
// the state row, writes the audit entry and raises the revision, which every replica polls.
import pg from 'pg';

export class StoreUnavailable extends Error {}

export function createStore(config, log) {
  const pool = new pg.Pool({ connectionString: config.url, ssl: config.ssl, max: 5, connectionTimeoutMillis: 3000, idleTimeoutMillis: 30000, statement_timeout: 5000, query_timeout: 6000 });
  // An idle connection that breaks (database restart) must not end the process.
  pool.on('error', err => log.warn({ err: err.message }, 'gateway store connection lost'));

  // The pool listens only to idle connections. One that breaks in use, even in the moment between two statements, must not
  // end the process either: the statement that runs or comes next reports it.
  pool.on('connect', client => client.on('error', () => {}));

  /** Connection trouble at any point (SQLSTATE classes 08, 53, 57, or no SQLSTATE at all) means "unavailable"; the rest is a real error. */
  const wrap = err => {
    if (err instanceof StoreUnavailable || err.expected) return err;
    const code = typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) ? err.code : undefined;
    return code && !/^(08|53|57)/.test(code) ? err : unavailable(err);
  };
  const unavailable = cause => Object.assign(new StoreUnavailable('the gateway store is unavailable'), { cause });

  /** Whatever stops a connection (refused, wrong password, database closed for a restore), the store is unavailable. */
  const connect = () => pool.connect().catch(err => { throw unavailable(err); });

  async function query(text, values) {
    const client = await connect();
    let broken;
    try {
      return (await client.query(text, values)).rows;
    } catch (err) {
      const wrapped = wrap(err);
      if (wrapped instanceof StoreUnavailable) broken = err;
      throw wrapped;
    } finally {
      client.release(broken);
    }
  }

  /** work(tx) → { result, action, target, detail }. tx.query sees and changes the store; other changes wait. */
  async function change(who, work) {
    const client = await connect();
    let broken;
    try {
      await client.query('BEGIN');
      await client.query('SELECT revision FROM gateway_state WHERE id = 1 FOR UPDATE');
      const { result, action, target, detail } = await work({ query: async (text, values) => (await client.query(text, values)).rows });
      await client.query('INSERT INTO audit_log (actor, action, target, detail, request_id) VALUES ($1, $2, $3, $4, $5)', [who.actor, action, target, JSON.stringify(detail || {}), who.requestId]);
      await client.query('UPDATE gateway_state SET revision = revision + 1 WHERE id = 1');
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(e => { broken = e; });
      throw wrap(err);
    } finally {
      client.release(broken);
    }
  }

  return {
    query,
    change,
    revision: async () => (await query('SELECT revision FROM gateway_state WHERE id = 1'))[0].revision,
    close: () => pool.end(),
  };
}
`;
