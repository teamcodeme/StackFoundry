import { GENERATED_TS, file } from '../shared/code.js';

/** packages/contracts/src/sdk/offline-store.generated.ts */
export function offlineStore(): string {
  return file(`${GENERATED_TS}
// Where a device keeps its records (ADR 0077). A store is a list of values by key, so another one, such as SQLite in a
// desktop application, needs one table with two columns.

/** \`value\` undefined: remove the key. */
export interface StoreChange { readonly key: string; readonly value: unknown }

export interface OfflineStore {
  get(key: string): Promise<unknown>;
  /** The values whose keys start with \`prefix\`, in the order of the keys. */
  list(prefix: string): Promise<unknown[]>;
  /** All of the changes, or none. */
  write(changes: readonly StoreChange[]): Promise<void>;
}

/** Keeps nothing after a restart: for tests, and for a device where nothing may stay. */
export class MemoryStore implements OfflineStore {
  private readonly values = new Map<string, unknown>();

  async get(key: string): Promise<unknown> { return structuredClone(this.values.get(key)); }

  async list(prefix: string): Promise<unknown[]> {
    return [...this.values.keys()].filter(key => key.startsWith(prefix)).sort().map(key => structuredClone(this.values.get(key)));
  }

  async write(changes: readonly StoreChange[]): Promise<void> {
    for (const { key, value } of structuredClone(changes)) if (value === undefined) this.values.delete(key); else this.values.set(key, value);
  }
}

// The part of IndexedDB used here. Its types come with the DOM, which servers and scripts do not have.
interface Request<T> { result: T; error: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null }
interface OpenRequest extends Request<Database> { onupgradeneeded: (() => void) | null; onblocked: (() => void) | null }
interface Objects { get(key: string): Request<unknown>; getAll(range: unknown): Request<unknown[]>; put(value: unknown, key: string): unknown; delete(key: string): unknown }
interface Transaction { objectStore(name: string): Objects; abort(): void; error: unknown; oncomplete: (() => void) | null; onabort: (() => void) | null }
interface Database { createObjectStore(name: string): unknown; transaction(name: string, mode: 'readonly' | 'readwrite'): Transaction; close(): void; onversionchange: (() => void) | null; onclose: (() => void) | null }
interface Factory { open(name: string, version: number): OpenRequest; deleteDatabase(name: string): Request<unknown> }
interface Browser { readonly indexedDB?: Factory; readonly IDBKeyRange?: { bound(from: string, to: string, fromOpen: boolean, toOpen: boolean): unknown } }

const browser = globalThis as unknown as Browser;
const OBJECTS = 'records';

const done = <T>(request: Request<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => { resolve(request.result); };
  request.onerror = () => { reject(request.error); };
});

/**
 * Keeps the records in the browser (also in Ionic and installed web apps). Give each person, and each tenant, a name of
 * their own. A browser may clear it when space runs out, unless the page may keep it: navigator.storage.persist().
 */
export class IndexedDbStore implements OfflineStore {
  private readonly name: string;
  private database: Promise<Database> | undefined;

  constructor(name: string) { this.name = name; }

  async get(key: string): Promise<unknown> {
    return done((await this.open()).transaction(OBJECTS, 'readonly').objectStore(OBJECTS).get(key));
  }

  async list(prefix: string): Promise<unknown[]> {
    const range = browser.IDBKeyRange!.bound(prefix, prefix + '\\uffff', false, true);
    return done((await this.open()).transaction(OBJECTS, 'readonly').objectStore(OBJECTS).getAll(range));
  }

  async write(changes: readonly StoreChange[]): Promise<void> {
    const transaction = (await this.open()).transaction(OBJECTS, 'readwrite');
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => { resolve(); };
      transaction.onabort = () => { reject(transaction.error); };
    });
    const objects = transaction.objectStore(OBJECTS);
    try {
      for (const { key, value } of changes) if (value === undefined) objects.delete(key); else objects.put(value, key);
    } catch (err) {
      // A value that cannot be stored: without this, the changes before it would stay.
      finished.catch(() => undefined);
      transaction.abort();
      throw err;
    }
    return finished;
  }

  /** Removes the whole database from the device. */
  async destroy(): Promise<void> {
    if (this.database) (await this.database).close();
    this.database = undefined;
    await done(browser.indexedDB!.deleteDatabase(this.name));
  }

  private open(): Promise<Database> {
    this.database ??= this.connect().catch((err: unknown) => { this.database = undefined; throw err; });
    return this.database;
  }

  private async connect(): Promise<Database> {
    if (!browser.indexedDB) throw new Error('This device has no IndexedDB.');
    const request = browser.indexedDB.open(this.name, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(OBJECTS); };
    const database = await done(request);
    // Another tab removes the database, or the browser closes it: the next call opens it again.
    database.onversionchange = () => { database.close(); this.database = undefined; };
    database.onclose = () => { this.database = undefined; };
    return database;
  }
}
`);
}
