import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';
import { SYNC_PATH, syncEntities } from './model.js';

/** packages/contracts/src/sdk/offline.generated.ts */
export function offlineClient(m: ProjectModel): string {
  const entities = syncEntities(m);
  const types = entities.flatMap(e => [e.name, ...(e.actions.includes('create') ? [`Create${e.name}`] : []), ...(e.actions.includes('update') ? [`Update${e.name}`] : [])]);
  return file(`${GENERATED_TS}
// Records on the device (ADR 0077): read and change them without a connection, and sync() when there is one.
import type { ${types.join(', ')} } from '../index.generated.js';
import { ApiError, type ApiClient, type Problem } from './client.generated.js';
import type { OfflineStore, StoreChange } from './offline-store.generated.js';

export * from './offline-store.generated.js';

/** What can be kept on the device, by resource. */
export interface OfflineResources {
${entities.map(e => `  readonly ${q(e.resource)}: { readonly record: ${e.name}; readonly create: ${e.actions.includes('create') ? `Create${e.name}` : 'never'}; readonly update: ${e.actions.includes('update') ? `Update${e.name}` : 'never'} };`).join('\n')}
}
export type OfflineResource = keyof OfflineResources;

/** Entities with a version of their own: its field is filled in from the record when a change is sent. */
const VERSIONS: Readonly<Record<string, string>> = { ${entities.filter(e => e.versionField).map(e => `${q(e.resource)}: ${q(e.versionField!)}`).join(', ')} };

/** What was changed on the device and is not on the server yet. */
export type OfflineChanges<R extends OfflineResource> = Partial<OfflineResources[R]['create'] & OfflineResources[R]['update']>;

export interface OfflineRecord<R extends OfflineResource> {
  readonly id: string;
  /** As the server last sent it; null while only this device has it. */
  readonly record: OfflineResources[R]['record'] | null;
  /** To be shown on top of \`record\`; null: nothing waits. */
  readonly changes: OfflineChanges<R> | null;
  readonly state: 'synced' | 'created' | 'changed' | 'deleted';
  /**
   * Why the server did not take the change. \`conflict\`: someone else changed or deleted the record, see resolve().
   * \`refused\`: the change is not allowed or not valid; change the record again, or discard().
   */
  readonly blocked: { readonly reason: 'conflict' | 'refused'; readonly status: number; readonly problem: Problem | null } | null;
}

export interface Conflict {
  readonly resource: OfflineResource;
  readonly id: string;
  /** The record on the server now; null: deleted, or no longer visible. */
  readonly record: unknown;
  /** What this device wants to change; null: delete the record. */
  readonly changes: Readonly<Record<string, unknown>> | null;
}

/** keep: decide later with resolve(). server: drop the change of this device. device: make the change anyway. */
export type Resolution = 'keep' | 'server' | 'device';

export interface OfflineOptions {
  /** What this device keeps (default: everything its user may read). */
  readonly resources?: readonly OfflineResource[] | undefined;
  /** Decides about conflicts during sync(). Default 'keep', so that no change is lost without anyone noticing. */
  readonly onConflict?: ((conflict: Conflict) => Resolution | Promise<Resolution>) | undefined;
  /** Same for every client of one store (default 'offline'): tabs with the same name take turns. */
  readonly name?: string | undefined;
}

export interface SyncResult {
  /** Changes the server took, and records it sent. */
  readonly sent: number;
  readonly received: number;
  /** Changes that wait for a decision or a correction: see pending(). */
  readonly blocked: number;
}

interface Kept { readonly resource: string; readonly id: string; readonly revision: string; readonly record: Record<string, unknown>; readonly round: number }
interface State { readonly cursor?: string | undefined; /** Rises each time everything is fetched again. */ readonly round: number; readonly complete: number }
interface Mutation {
  readonly order: number;
  readonly resource: string;
  readonly id: string;
  readonly kind: 'create' | 'update' | 'delete';
  readonly body: Readonly<Record<string, unknown>>;
  /** Idempotency-Key, and the revision of the record once the server has taken the change. */
  readonly key: string;
  /** The revision the change was made on. */
  readonly base: string | null;
  /** The server may have it already: it must not be altered, only sent again. */
  readonly sent: boolean;
  readonly blocked: OfflineRecord<OfflineResource>['blocked'];
}
interface Page { readonly cursor: string; readonly more: boolean; readonly changes: readonly { readonly resource: string; readonly id: string; readonly revision: string; readonly record: Record<string, unknown> | null }[] }

const STATE = 'state';
const recordKey = (resource: string, id: string) => \`record/\${resource}/\${id}\`;
const mutationKey = (order: number) => \`mutation/\${String(order).padStart(15, '0')}\`;
const same = (m: { resource: string; id: string }, resource: string, id: string) => m.resource === resource && m.id === id;
/** Never sent, or refused as a whole: the server does not have it. */
const open = (m: Mutation) => !m.sent || m.blocked?.reason === 'refused';
/** The server or the network is the problem, not the change. */
const passing = (status: number) => status === 401 || status === 408 || status === 429 || status >= 500;

/** One after another: in all tabs where the browser has locks, otherwise within this page. */
class Turns {
  private last: Promise<unknown> = Promise.resolve();
  private readonly name: string;
  constructor(name: string) { this.name = name; }

  take<T>(work: () => Promise<T>): Promise<T> {
    const locks = (globalThis as { navigator?: { locks?: { request(name: string, work: () => Promise<unknown>): Promise<unknown> } } }).navigator?.locks;
    if (locks) return locks.request(this.name, work) as Promise<T>;
    const turn = this.last.then(work, work);
    this.last = turn.catch(() => undefined);
    return turn;
  }
}

export class OfflineClient {
  private readonly api: ApiClient;
  private readonly store: OfflineStore;
  private readonly options: OfflineOptions;
  /** Short turns for changes of the store, and long ones for the exchange with the server. */
  private readonly writes: Turns;
  private readonly syncs: Turns;

  constructor(api: ApiClient, store: OfflineStore, options: OfflineOptions = {}) {
    this.api = api;
    this.store = store;
    this.options = options;
    this.writes = new Turns(\`\${options.name ?? 'offline'}:write\`);
    this.syncs = new Turns(\`\${options.name ?? 'offline'}:sync\`);
  }

  /** The records on the device, with those created or deleted on it that the server does not know about yet. */
  async list<R extends OfflineResource>(resource: R): Promise<OfflineRecord<R>[]> {
    const [records, mutations] = await Promise.all([this.store.list(\`record/\${resource}/\`) as Promise<Kept[]>, this.mutations()]);
    const mine = mutations.filter(m => m.resource === resource);
    const known = new Set(records.map(r => r.id));
    return [
      ...records.map(r => this.view<R>(r.id, r, mine)),
      ...[...new Set(mine.map(m => m.id))].filter(id => !known.has(id)).map(id => this.view<R>(id, undefined, mine)),
    ];
  }

  async get<R extends OfflineResource>(resource: R, id: string): Promise<OfflineRecord<R> | undefined> {
    const [record, mutations] = await Promise.all([this.store.get(recordKey(resource, id)) as Promise<Kept | undefined>, this.mutations()]);
    const mine = mutations.filter(m => same(m, resource, id));
    return record || mine.length ? this.view<R>(id, record, mine) : undefined;
  }

  /** Records whose changes are not on the server yet, oldest change first. */
  async pending(): Promise<(OfflineRecord<OfflineResource> & { readonly resource: OfflineResource })[]> {
    const mutations = await this.mutations();
    const seen = new Map(mutations.map(m => [recordKey(m.resource, m.id), m]));
    return Promise.all([...seen.entries()].map(async ([key, m]) => ({
      ...this.view(m.id, await this.store.get(key) as Kept | undefined, mutations.filter(x => same(x, m.resource, m.id))), resource: m.resource as OfflineResource,
    })));
  }

  /** Makes a record on the device. Its id is final: other records can refer to it at once. */
  create<R extends OfflineResource>(resource: R, body: OfflineResources[R]['create']): Promise<string> {
    return this.writes.take(async () => {
      const id = globalThis.crypto.randomUUID();
      await this.save({ order: await this.next(), resource, id, kind: 'create', body: { ...(body as object) }, key: id, base: null, sent: false, blocked: null });
      return id;
    });
  }

  /** Changes a record on the device. Changes before the next sync() are sent as one. */
  update<R extends OfflineResource>(resource: R, id: string, changes: Partial<OfflineResources[R]['update']>): Promise<void> {
    return this.writes.take(async () => {
      const { record, mine } = await this.found(resource, id);
      const last = mine.at(-1);
      if (last?.kind === 'delete') throw new Error('The record was deleted on this device.');
      const body = { ...(changes as object) };
      if (last && (open(last) || last.blocked)) {
        // A conflict stays one until it is resolved. A refused change is tried again with the correction, under a new key.
        const again = last.blocked?.reason === 'refused' ? { blocked: null, sent: false, key: last.kind === 'create' ? last.id : globalThis.crypto.randomUUID() } : {};
        await this.save({ ...last, ...again, body: { ...last.body, ...body } });
        return;
      }
      await this.save({ order: await this.next(), resource, id, kind: 'update', body, key: globalThis.crypto.randomUUID(), base: last?.key ?? record!.revision, sent: false, blocked: null });
    });
  }

  remove(resource: OfflineResource, id: string): Promise<void> {
    return this.writes.take(async () => {
      const { record, mine } = await this.found(resource, id);
      const last = mine.at(-1);
      if (last?.kind === 'delete') {
        // The server refused it, for example because other records needed this one: try again.
        if (last.blocked?.reason === 'refused') await this.save({ ...last, key: globalThis.crypto.randomUUID(), sent: false, blocked: null });
        return;
      }
      const replaced = mine.filter(m => open(m) || m.blocked);
      const changes: StoreChange[] = replaced.map(m => ({ key: mutationKey(m.order), value: undefined }));
      // A record the server never had is simply gone.
      if (!replaced.some(m => m.kind === 'create')) {
        const mutation: Mutation = { order: await this.next(), resource, id, kind: 'delete', body: {}, key: globalThis.crypto.randomUUID(), base: replaced[0]?.base ?? last?.key ?? record!.revision, sent: false, blocked: null };
        changes.push({ key: mutationKey(mutation.order), value: mutation });
      }
      await this.store.write(changes);
    });
  }

  /** Drops the changes of a record that the server has not taken. */
  discard(resource: OfflineResource, id: string): Promise<void> {
    return this.writes.take(async () => this.drop((await this.mutations()).filter(m => same(m, resource, id))));
  }

  /** Decides about a conflict. 'device' is sent with the next sync(). */
  resolve(resource: OfflineResource, id: string, resolution: Resolution): Promise<void> {
    return this.writes.take(async () => { await this.settle(resource, id, resolution); });
  }

  /**
   * Sends the changes of this device in the order they were made, then fetches what changed on the server. Throws when the
   * server cannot be reached or the person has to sign in; nothing is lost, and the next call goes on from there.
   */
  sync(): Promise<SyncResult> {
    return this.syncs.take(async () => {
      let sent = await this.push();
      const received = await this.pull();
      if (await this.decide()) sent += await this.push();
      return { sent, received, blocked: (await this.mutations()).filter(m => m.blocked).length };
    });
  }

  /** Removes everything from the device, also changes that were not sent. Call it when the person signs out. */
  clear(): Promise<void> {
    return this.syncs.take(() => this.writes.take(async () => {
      const [records, mutations] = [await this.store.list('record/') as Kept[], await this.mutations()];
      await this.store.write([
        ...records.map(r => ({ key: recordKey(r.resource, r.id), value: undefined })), ...mutations.map(m => ({ key: mutationKey(m.order), value: undefined })), { key: STATE, value: undefined },
      ]);
    }));
  }

  private async push(): Promise<number> {
    let count = 0;
    /** A record whose earlier change is blocked: later ones would build on something the server does not have. */
    const held = new Set<string>();
    for (let from = -1; ;) {
      const mutation = await this.writes.take(async () => {
        const next = (await this.mutations()).find(m => m.order > from && !m.blocked && !held.has(recordKey(m.resource, m.id)));
        const earlier = next && (await this.mutations()).some(m => m.blocked && m.order < next.order && same(m, next.resource, next.id));
        if (next && !earlier && !next.sent) await this.save({ ...next, sent: true });
        if (next && earlier) held.add(recordKey(next.resource, next.id));
        return next && { ...next, held: earlier === true };
      });
      if (!mutation) return count;
      from = mutation.order;
      if (mutation.held) continue;
      try {
        const record = await this.send(mutation);
        await this.writes.take(async () => {
          const state = await this.state();
          const kept: Kept | undefined = record && { resource: mutation.resource, id: mutation.id, revision: mutation.key, record, round: state.round };
          await this.store.write([{ key: recordKey(mutation.resource, mutation.id), value: kept }, { key: mutationKey(mutation.order), value: undefined }]);
        });
        count++;
      } catch (err) {
        if (!(err instanceof ApiError) || passing(err.status)) throw err;
        const reason = err.status === 412 || err.status === 404 ? 'conflict' : 'refused';
        await this.writes.take(() => this.save({ ...mutation, sent: true, blocked: { reason, status: err.status, problem: err.problem } }));
      }
    }
  }

  /** The record as the server has it now; undefined: deleted. */
  private async send(m: Mutation): Promise<Record<string, unknown> | undefined> {
    const path = \`/api/\${m.resource}\`;
    if (m.kind === 'create') return this.api.request('POST', path, { body: m.body, headers: { 'idempotency-key': m.key } });
    const headers = { 'idempotency-key': m.key, ...(m.base === null ? {} : { 'if-match': \`"\${m.base}"\` }) };
    if (m.kind === 'delete') {
      try { await this.api.request('DELETE', \`\${path}/\${m.id}\`, { headers }); } catch (err) {
        // Somebody else, or this request before the connection broke, has deleted it.
        if (!(err instanceof ApiError) || err.status !== 404) throw err;
      }
      return undefined;
    }
    const field = VERSIONS[m.resource];
    const version = field === undefined ? {} : { [field]: ((await this.store.get(recordKey(m.resource, m.id))) as Kept | undefined)?.record[field] };
    return this.api.request('PATCH', \`\${path}/\${m.id}\`, { body: { ...m.body, ...version }, headers });
  }

  private async pull(): Promise<number> {
    let count = 0;
    for (let restarts = 0; ;) {
      const { cursor } = await this.state();
      const query = new URLSearchParams();
      if (cursor !== undefined) query.set('cursor', cursor);
      if (this.options.resources) query.set('resources', [...this.options.resources].sort().join(','));
      let page: Page;
      try {
        page = await this.api.request<Page>('GET', ${q(SYNC_PATH)}, { query });
      } catch (err) {
        // 410: this device was away too long, or its user may see other things now. Everything comes again.
        if (!(err instanceof ApiError) || err.status !== 410 || cursor === undefined || ++restarts > 3) throw err;
        await this.writes.take(async () => this.store.write([{ key: STATE, value: { ...await this.state(), cursor: undefined } }]));
        continue;
      }
      await this.writes.take(async () => {
        const before = await this.state();
        const round = cursor === undefined ? before.round + 1 : before.round;
        const changes: StoreChange[] = page.changes.map(({ record, ...c }) => ({ key: recordKey(c.resource, c.id), value: record === null ? undefined : { ...c, record, round } satisfies Kept }));
        await this.store.write([...changes, { key: STATE, value: { cursor: page.cursor, round, complete: before.complete } satisfies State }]);
        if (page.more || before.complete === round) return;
        // Everything came again: what did not come is gone, or not for this person any more.
        const old = (await this.store.list('record/') as Kept[]).filter(r => r.round < round);
        await this.store.write([...old.map(r => ({ key: recordKey(r.resource, r.id), value: undefined })), { key: STATE, value: { cursor: page.cursor, round, complete: round } satisfies State }]);
      });
      count += page.changes.filter(c => c.record !== null).length;
      if (!page.more) return count;
    }
  }

  /** Asks onConflict about each conflict. true: something is to be sent again. */
  private async decide(): Promise<boolean> {
    let again = false;
    const { onConflict } = this.options;
    if (!onConflict) return false;
    for (const m of (await this.mutations()).filter(x => x.blocked?.reason === 'conflict')) {
      const record = (await this.store.get(recordKey(m.resource, m.id)) as Kept | undefined)?.record ?? null;
      const mine = (await this.mutations()).filter(x => same(x, m.resource, m.id));
      const resolution = await onConflict({ resource: m.resource as OfflineResource, id: m.id, record, changes: this.merged(mine) });
      again = await this.writes.take(() => this.settle(m.resource, m.id, resolution)) || again;
    }
    return again;
  }

  /** true: the change is ready to be sent again. */
  private async settle(resource: string, id: string, resolution: Resolution): Promise<boolean> {
    const mine = (await this.mutations()).filter(m => same(m, resource, id));
    const first = mine[0];
    if (resolution === 'keep' || !mine.some(m => m.blocked?.reason === 'conflict')) return false;
    if (resolution === 'server') { await this.drop(mine); return false; }
    const kept = await this.store.get(recordKey(resource, id)) as Kept | undefined;
    // Deleted on the server: there is nothing left to change.
    if (!kept) return false;
    const body = this.merged(mine);
    await this.store.write([
      ...mine.slice(1).map(m => ({ key: mutationKey(m.order), value: undefined })),
      { key: mutationKey(first!.order), value: { ...first!, kind: body === null ? 'delete' : 'update', body: body ?? {}, key: globalThis.crypto.randomUUID(), base: kept.revision, sent: false, blocked: null } satisfies Mutation },
    ]);
    return true;
  }

  private merged(mine: readonly Mutation[]): Record<string, unknown> | null {
    return mine.at(-1)?.kind === 'delete' ? null : Object.assign({}, ...mine.map(m => m.body)) as Record<string, unknown>;
  }

  private view<R extends OfflineResource>(id: string, kept: Kept | undefined, mutations: readonly Mutation[]): OfflineRecord<R> {
    const mine = mutations.filter(m => m.id === id);
    const changes = mine.length ? this.merged(mine) : null;
    return {
      id, record: (kept?.record ?? null) as OfflineResources[R]['record'] | null, changes: changes as OfflineChanges<R> | null,
      state: mine.length === 0 ? 'synced' : changes === null ? 'deleted' : mine[0]!.kind === 'create' ? 'created' : 'changed',
      blocked: mine.find(m => m.blocked)?.blocked ?? null,
    };
  }

  private async found(resource: string, id: string): Promise<{ record: Kept | undefined; mine: Mutation[] }> {
    const record = await this.store.get(recordKey(resource, id)) as Kept | undefined;
    const mine = (await this.mutations()).filter(m => same(m, resource, id));
    if (!record && mine.length === 0) throw new Error('The record is not on this device.');
    return { record, mine };
  }

  private mutations(): Promise<Mutation[]> { return this.store.list('mutation/') as Promise<Mutation[]>; }
  private async state(): Promise<State> { return (await this.store.get(STATE) as State | undefined) ?? { round: 0, complete: 0 }; }
  private async next(): Promise<number> { return ((await this.mutations()).at(-1)?.order ?? 0) + 1; }
  private save(m: Mutation): Promise<void> { return this.store.write([{ key: mutationKey(m.order), value: m }]); }
  private drop(mine: readonly Mutation[]): Promise<void> { return this.store.write(mine.map(m => ({ key: mutationKey(m.order), value: undefined }))); }
}
`);
}
