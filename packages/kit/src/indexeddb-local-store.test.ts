// Unit tests for the IndexedDB Local_Store with injected fakes only: a fake
// persistence class with a controllable `whenSynced`, a fake `storeState` and
// a fake meta DB. No IndexedDB and no emulation library (Req 9.10); the real
// browser behaviour is covered by Playwright in task 17.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { KitMetaDb } from './kit-meta-db';
import { IndexeddbLocalStore, LOAD_TIMEOUT_MS, ROW_DEBOUNCE_MS } from './indexeddb-local-store';
import type { PersistenceLike } from './indexeddb-local-store';
import { LocalStoreError } from './local-store';
import type { UnsentRow } from './unsent-tracker';

interface FakeOptions {
  /** Updates the fake applies to the mirror when it syncs. */
  readonly stored?: Uint8Array[];
  /** Sync on the next microtask (default true). When false, call `sync()`. */
  readonly autoSync?: boolean;
  readonly openFails?: boolean;
}

function setup(options: FakeOptions = {}) {
  const instances: FakePersistence[] = [];
  const storeStateCalls: Array<{ persistence: PersistenceLike; forceStore: boolean }> = [];

  class FakePersistence implements PersistenceLike {
    readonly whenSynced: Promise<unknown>;
    readonly _db: Promise<IDBDatabase>;
    /** Updates the mirror emitted with an origin other than this persistence (what y-indexeddb writes). */
    readonly written: Uint8Array[] = [];
    /** How many coming writes throw synchronously, as IndexedDB `add` does on QuotaExceededError. */
    throwingWrites = 0;
    destroyed = false;
    private resolveSynced!: () => void;
    /** Registered on the doc's `update` event, like y-indexeddb's handler of the same name. */
    readonly _storeUpdate = (update: Uint8Array, origin: unknown): void => {
      if (origin === this) return;
      if (this.throwingWrites > 0) {
        this.throwingWrites--;
        throw new DOMException('Injected write failure', 'QuotaExceededError');
      }
      this.written.push(update);
    };

    constructor(
      readonly name: string,
      readonly doc: Y.Doc,
    ) {
      this._db = options.openFails ? Promise.reject(new Error('open failed')) : Promise.resolve({} as IDBDatabase);
      this.whenSynced = new Promise((resolve) => (this.resolveSynced = () => resolve(this)));
      doc.on('update', this._storeUpdate);
      instances.push(this);
      if (options.autoSync !== false && !options.openFails) queueMicrotask(() => this.sync());
    }

    sync(): void {
      Y.transact(this.doc, () => (options.stored ?? []).forEach((u) => Y.applyUpdate(this.doc, u)), this);
      this.resolveSynced();
    }

    async destroy(): Promise<void> {
      this.destroyed = true;
    }
  }

  const rows: UnsentRow[] = [{ roomId: 'camp-7', clientId: 11, clocks: [3] }];
  const meta = {
    getOrCreateDeviceId: vi.fn(async (_chosenId: string) => 'stored-device'),
    readPendingRows: vi.fn(async () => rows),
    writePendingRows: vi.fn(async (_roomId: string, _rows: readonly UnsentRow[]) => {}),
    close: vi.fn(),
  } satisfies KitMetaDb;

  const store = new IndexeddbLocalStore({
    indexedDB: {} as IDBFactory,
    Persistence: FakePersistence,
    storeState: async (persistence, forceStore) => {
      storeStateCalls.push({ persistence, forceStore });
    },
    writesSettled: async () => {},
    openMetaDb: async () => meta,
  });
  return { store, instances, storeStateCalls, meta, rows };
}

function savedUpdate(): Uint8Array {
  const source = new Y.Doc();
  source.getMap('m').set('title', 'Water');
  return Y.encodeStateAsUpdate(source);
}

async function rejection(promise: Promise<unknown>): Promise<LocalStoreError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LocalStoreError);
  return err as LocalStoreError;
}

const row = (clocks: number[]): UnsentRow => ({ roomId: 'camp-7', clientId: 5, clocks });

afterEach(() => {
  vi.useRealTimers();
});

describe('IndexeddbLocalStore load', () => {
  it('resolves with the mirror state and the pending rows', async () => {
    const { store, rows } = setup({ stored: [savedUpdate()] });
    const loaded = await store.load('camp-7');
    expect(loaded.pendingRows).toEqual(rows);
    expect(loaded.updates).toHaveLength(1);
    const fresh = new Y.Doc();
    for (const u of loaded.updates) Y.applyUpdate(fresh, u);
    expect(fresh.getMap('m').get('title')).toBe('Water');
  });

  it('returns no updates for an empty room', async () => {
    const { store } = setup();
    expect((await store.load('empty')).updates).toEqual([]);
  });

  it('rejects with unavailable when the room database fails to open', async () => {
    const { store } = setup({ openFails: true });
    expect((await rejection(store.load('camp-7'))).kind).toBe('unavailable');
  });

  it('rejects with unavailable when there is no IndexedDB', async () => {
    const store = new IndexeddbLocalStore({ indexedDB: null });
    expect((await rejection(store.load('camp-7'))).kind).toBe('unavailable');
  });

  it('rejects with load after the timeout and reports the state when it arrives late', async () => {
    vi.useFakeTimers();
    const { store, instances } = setup({ stored: [savedUpdate()], autoSync: false });
    const late = vi.fn();
    store.onLateLoad(late);
    const result = rejection(store.load('camp-7'));
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS - 1);
    expect(late).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await result).kind).toBe('load');

    instances[0]!.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveBeenCalledTimes(1);
    const [roomId, loaded] = late.mock.calls[0]!;
    expect(roomId).toBe('camp-7');
    expect(loaded.updates).toHaveLength(1);
  });
});

describe('IndexeddbLocalStore writes', () => {
  it('saveUpdate hands the update to the persistence through the mirror', async () => {
    const { store, instances } = setup();
    await store.load('camp-7');
    await store.saveUpdate('camp-7', savedUpdate());
    expect(instances[0]!.written).toHaveLength(1);
  });

  it('rejects with save when a write throws, and later updates are still written one by one', async () => {
    // Regression: a synchronous throw from y-indexeddb's write used to escape
    // the Yjs transaction cleanup and stop the mirror emitting `update`.
    const { store, instances, storeStateCalls } = setup();
    await store.load('camp-7');
    const persistence = instances[0]!;
    const source = new Y.Doc();
    const changes: Uint8Array[] = [];
    source.on('update', (u: Uint8Array) => changes.push(u));

    persistence.throwingWrites = 1;
    source.getMap('m').set('title', 'Water');
    const err = await rejection(store.saveUpdate('camp-7', changes[0]!));
    expect(err.kind).toBe('save');
    expect(persistence.written).toHaveLength(0);

    source.getMap('m').set('count', 2);
    const started = Date.now();
    await store.saveUpdate('camp-7', changes[1]!);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(persistence.written).toEqual([changes[1]]);
    expect(storeStateCalls).toEqual([]);

    // Nothing was lost: the mirror still holds the change whose write failed.
    const fresh = new Y.Doc();
    for (const u of (await store.load('camp-7')).updates) Y.applyUpdate(fresh, u);
    expect(fresh.getMap('m').toJSON()).toEqual({ title: 'Water', count: 2 });
  });

  it('coalesces debounced row writes and resolves every caller', async () => {
    vi.useFakeTimers();
    const { store, meta } = setup();
    const calls = [store.writePendingRows('camp-7', [row([1])]), store.writePendingRows('camp-7', [row([1, 2])])];
    await vi.advanceTimersByTimeAsync(ROW_DEBOUNCE_MS - 1);
    expect(meta.writePendingRows).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(calls);
    expect(meta.writePendingRows).toHaveBeenCalledTimes(1);
    expect(meta.writePendingRows).toHaveBeenCalledWith('camp-7', [row([1, 2])]);
  });

  it('rejects every coalesced caller with save when the row write fails', async () => {
    vi.useFakeTimers();
    const { store, meta } = setup();
    meta.writePendingRows.mockRejectedValueOnce(new LocalStoreError('save', 'disk full'));
    const results = [store.writePendingRows('camp-7', [row([1])]), store.writePendingRows('camp-7', [])].map(rejection);
    await vi.advanceTimersByTimeAsync(ROW_DEBOUNCE_MS);
    for (const err of await Promise.all(results)) expect(err.kind).toBe('save');
  });
});

describe('IndexeddbLocalStore flush and close', () => {
  it('flush writes rows at once, cancels the debounce and forces storeState', async () => {
    vi.useFakeTimers();
    const { store, meta, instances, storeStateCalls } = setup();
    const loading = store.load('camp-7');
    await vi.advanceTimersByTimeAsync(0);
    await loading;
    const write = store.writePendingRows('camp-7', [row([4])]);
    await store.flush();
    await write;
    expect(meta.writePendingRows).toHaveBeenCalledTimes(1);
    expect(storeStateCalls).toEqual([{ persistence: instances[0], forceStore: true }]);
    await vi.advanceTimersByTimeAsync(ROW_DEBOUNCE_MS * 2);
    expect(meta.writePendingRows).toHaveBeenCalledTimes(1);
  });

  it('close releases everything and later calls reject with unavailable', async () => {
    const { store, meta, instances } = setup();
    await store.load('camp-7');
    await store.close();
    expect(instances[0]!.destroyed).toBe(true);
    expect(meta.close).toHaveBeenCalledTimes(1);
    const errors = await Promise.all(
      [
        store.load('camp-7'),
        store.saveUpdate('camp-7', savedUpdate()),
        store.writePendingRows('camp-7', []),
        store.storeFullState('camp-7', savedUpdate()),
        store.flush(),
        store.close(),
      ].map(rejection),
    );
    for (const err of errors) expect(err.kind).toBe('unavailable');
  });
});

describe('IndexeddbLocalStore Device_Id', () => {
  it('passes the chosen id to the meta DB and returns the stored Device_Id', async () => {
    const { store, meta } = setup();
    expect(await store.getOrCreateDeviceId('chosen-device')).toBe('stored-device');
    expect(meta.getOrCreateDeviceId).toHaveBeenCalledWith('chosen-device');
  });

  it('returns the chosen id, without generating one, when IndexedDB is unavailable', async () => {
    const store = new IndexeddbLocalStore({ indexedDB: null });
    expect(await store.getOrCreateDeviceId('chosen-1')).toBe('chosen-1');
    expect(await store.getOrCreateDeviceId('chosen-1')).toBe('chosen-1');
  });
});
