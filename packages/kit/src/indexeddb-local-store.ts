// The IndexedDB Local_Store (design: LocalStore). Room data goes through
// y-indexeddb 9.0.12; pending rows and the Device_Id go through the kit meta
// DB (`kit-meta-db.ts`). Vitest never runs this against IndexedDB (Req 9.10):
// its unit tests inject fakes, and Playwright (task 17) covers the real thing.
//
// MIRROR DOC. The LocalStore contract is document-free, but y-indexeddb binds
// `IndexeddbPersistence(roomId, ydoc)` to a live Y.Doc. So the store owns one
// mirror Y.Doc per room bound to its persistence:
// - `load` waits for the persistence to sync and returns the mirror's full
//   state as one update (or none for an empty room).
// - `saveUpdate` applies the update to the mirror. The update origin is this
//   store, not the persistence, so y-indexeddb's update handler writes it.
// - `storeFullState` applies the state to the mirror, then calls
//   `storeState(persistence, true)`, which writes the mirror's merged state and
//   deletes the older rows. The stored result is the union of what was stored
//   and `state`, which equals `state` for an engine that loaded this room.
// - y-indexeddb's update handler (`_storeUpdate`) runs inside the Yjs
//   transaction cleanup and can throw synchronously (for example
//   QuotaExceededError from `add`). An exception there escapes Yjs before it
//   resets `doc._transactionCleanups`, and the doc never emits `update`
//   again, so later per-update writes would silently stop. The store
//   therefore swaps that handler for a wrapper that catches the throw; the
//   apply that caused it then rejects with `save`, so storage health retries
//   it (Req 4.10). The update itself is already in the mirror.
// The mirror never makes a local edit, so its own Yjs client id never appears
// in stored data. That keeps the reload rule in local-store.ts: whoever loads
// the state applies it to a doc with a new client id. Cost: each open room's
// state is held decoded twice in memory (the engine's doc and the mirror).
//
// What y-indexeddb 9.0.12 does and does not report (read from its source):
// - `whenSynced` resolves on the 'synced' event and never rejects. An open
//   failure only rejects the persistence's `_db` promise; a failed read during
//   the initial sync is not observable at all, so it shows up as a timeout.
// - Per-update writes are fire-and-forget, and `storeState` resolves before
//   its own write lands. So `saveUpdate` cannot know when (or whether) its
//   write landed; it only sees a write that throws synchronously. `flush` waits for an empty readonly transaction on the
//   room's `updates` store: IndexedDB starts it only after every earlier
//   readwrite transaction on that store has finished, so the writes have then
//   completed or failed (Req 4.12), though which of the two is not reported.
//   Write health comes from the pending-row writes instead (design: they
//   double as the save-health probe), whose rejections callers pass to
//   `storage-health.reportFailure`.
// - The real persistence opens through the global `indexedDB`; the `indexedDB`
//   option here drives the availability check and the meta DB only.

import * as Y from 'yjs';
import { IndexeddbPersistence, storeState as idbStoreState } from 'y-indexeddb';
import type { KitMetaDb } from './kit-meta-db';
import { openKitMetaDb } from './kit-meta-db';
import type { LoadedRoom, LocalStore } from './local-store';
import { LocalStoreError } from './local-store';
import type { UnsentRow } from './unsent-tracker';

/** How long `load` waits for the saved Replica before reporting `load` (design). */
export const LOAD_TIMEOUT_MS = 1500;
/** Longest delay before a `writePendingRows` call is written (design). */
export const ROW_DEBOUNCE_MS = 250;

/** The part of `IndexeddbPersistence` this store uses. */
export interface PersistenceLike {
  /** Resolves once the stored updates are applied to the bound doc. */
  readonly whenSynced: Promise<unknown>;
  /** The room database; rejects when it fails to open. */
  readonly _db: Promise<IDBDatabase>;
  /** The handler the persistence registered for the doc's `update` event; it writes one update. */
  readonly _storeUpdate: (update: Uint8Array, origin: unknown) => void;
  destroy(): Promise<void>;
}

export type PersistenceConstructor = new (name: string, doc: Y.Doc) => PersistenceLike;

export interface IndexeddbLocalStoreTimers {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface IndexeddbLocalStoreOptions {
  /** Default `globalThis.indexedDB`; `null` means IndexedDB is unavailable. */
  readonly indexedDB?: IDBFactory | null;
  /** Default `IndexeddbPersistence`. Inject together with `storeState` and `writesSettled`. */
  readonly Persistence?: PersistenceConstructor;
  /** Default y-indexeddb's `storeState`. */
  readonly storeState?: (persistence: PersistenceLike, forceStore: boolean) => Promise<void>;
  /** Resolves once every write issued so far on the room DB has settled. Default: an empty readonly transaction. */
  readonly writesSettled?: (persistence: PersistenceLike) => Promise<void>;
  /** Default `openKitMetaDb`. */
  readonly openMetaDb?: (factory: IDBFactory) => Promise<KitMetaDb>;
  readonly loadTimeoutMs?: number;
  readonly rowDebounceMs?: number;
  /** Default: the global timers, looked up on each call. */
  readonly timers?: IndexeddbLocalStoreTimers;
}

/** Called when a room's saved state arrives after its `load` already timed out. */
export type LateLoadListener = (roomId: string, loaded: LoadedRoom) => void;

interface Room {
  readonly mirror: Y.Doc;
  readonly persistence: PersistenceLike;
  /** Set when the room database fails to open; the next write reopens it. */
  openError: LocalStoreError | null;
  /** What the last per-update write threw, caught by the write wrapper; read by `applyToMirror`. */
  writeError: { readonly cause: unknown } | null;
}

interface Waiter {
  resolve(): void;
  reject(err: unknown): void;
}

interface PendingRowWrite {
  rows: UnsentRow[];
  readonly timer: unknown;
  readonly waiters: Waiter[];
}

const UPDATES_STORE = 'updates';

const defaultTimers: IndexeddbLocalStoreTimers = {
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

function defaultWritesSettled(persistence: PersistenceLike): Promise<void> {
  return persistence._db.then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        let tx: IDBTransaction;
        try {
          tx = db.transaction(UPDATES_STORE, 'readonly');
        } catch (cause) {
          reject(cause);
          return;
        }
        // Either way, every earlier readwrite transaction has finished.
        tx.oncomplete = () => resolve();
        tx.onabort = () => resolve();
      }),
  );
}

function copyRow(row: UnsentRow): UnsentRow {
  return { roomId: row.roomId, clientId: row.clientId, clocks: [...row.clocks] };
}

function asSaveError(err: unknown, message: string): LocalStoreError {
  return err instanceof LocalStoreError ? err : new LocalStoreError('save', message, { cause: err });
}

export class IndexeddbLocalStore implements LocalStore {
  private readonly factory: IDBFactory | null;
  private readonly Persistence: PersistenceConstructor;
  private readonly storeStateFn: (persistence: PersistenceLike, forceStore: boolean) => Promise<void>;
  private readonly writesSettled: (persistence: PersistenceLike) => Promise<void>;
  private readonly openMetaDb: (factory: IDBFactory) => Promise<KitMetaDb>;
  private readonly loadTimeoutMs: number;
  private readonly rowDebounceMs: number;
  private readonly timers: IndexeddbLocalStoreTimers;

  private readonly rooms = new Map<string, Room>();
  private readonly pendingRows = new Map<string, PendingRowWrite>();
  /** Row writes in flight; each resolves with its error, or null. */
  private readonly inflight = new Set<Promise<unknown>>();
  private readonly lateLoadListeners = new Set<LateLoadListener>();
  private metaDb: Promise<KitMetaDb> | null = null;
  private deviceId: string | null = null;
  private closed = false;

  constructor(options: IndexeddbLocalStoreOptions = {}) {
    this.factory = options.indexedDB === undefined ? (globalThis.indexedDB ?? null) : options.indexedDB;
    this.Persistence = options.Persistence ?? IndexeddbPersistence;
    this.storeStateFn =
      options.storeState ?? ((persistence, forceStore) => idbStoreState(persistence as IndexeddbPersistence, forceStore));
    this.writesSettled = options.writesSettled ?? defaultWritesSettled;
    this.openMetaDb = options.openMetaDb ?? ((factory) => openKitMetaDb(factory));
    this.loadTimeoutMs = options.loadTimeoutMs ?? LOAD_TIMEOUT_MS;
    this.rowDebounceMs = options.rowDebounceMs ?? ROW_DEBOUNCE_MS;
    this.timers = options.timers ?? defaultTimers;
  }

  /**
   * Subscribes to late loads: a room whose `load` rejected with kind `load`
   * on the timeout, and whose saved state arrived afterwards. Not part of the
   * LocalStore interface (the in-memory store never loads late); `openDoc`
   * (task 10) decides how to merge it in. Returns the unsubscribe function.
   */
  onLateLoad(listener: LateLoadListener): () => void {
    this.lateLoadListeners.add(listener);
    return () => this.lateLoadListeners.delete(listener);
  }

  async load(roomId: string): Promise<LoadedRoom> {
    this.checkAvailable();
    const room = this.roomFor(roomId, true);
    const synced = new Promise<void>((resolve, reject) => {
      room.persistence.whenSynced.then(() => resolve(), reject);
      room.persistence._db.catch((cause: unknown) =>
        reject(new LocalStoreError('unavailable', `Opening the database of room '${roomId}' failed`, { cause })),
      );
    });
    const rows = this.meta().then((db) => db.readPendingRows(roomId));
    const both = Promise.all([synced, rows]);
    let timedOut = false;
    try {
      const [, pendingRows] = await this.withDeadline(both, () => {
        timedOut = true;
        return new LocalStoreError('load', `Loading room '${roomId}' timed out after ${this.loadTimeoutMs} ms`);
      });
      return { updates: this.snapshot(room), pendingRows };
    } catch (err) {
      if (timedOut) {
        both.then(
          ([, pendingRows]) => this.emitLateLoad(roomId, room, pendingRows),
          () => {},
        );
      } else if (room.openError !== null) {
        this.dropRoom(roomId, room);
      }
      throw err instanceof LocalStoreError
        ? err
        : new LocalStoreError('load', `Loading room '${roomId}' failed`, { cause: err });
    }
  }

  async saveUpdate(roomId: string, update: Uint8Array): Promise<void> {
    this.checkAvailable();
    const room = this.roomFor(roomId, false);
    this.applyToMirror(roomId, room, update);
  }

  writePendingRows(roomId: string, rows: readonly UnsentRow[]): Promise<void> {
    try {
      this.checkAvailable();
    } catch (err) {
      return Promise.reject(err);
    }
    const copy = rows.map(copyRow);
    return new Promise<void>((resolve, reject) => {
      let pending = this.pendingRows.get(roomId);
      if (pending === undefined) {
        // The timer starts at the first call and is never pushed back, so no
        // call waits longer than the debounce.
        const timer = this.timers.setTimeout(() => void this.writeRowsNow(roomId), this.rowDebounceMs);
        pending = { rows: copy, timer, waiters: [] };
        this.pendingRows.set(roomId, pending);
      } else {
        pending.rows = copy;
      }
      pending.waiters.push({ resolve, reject });
    });
  }

  async storeFullState(roomId: string, state: Uint8Array): Promise<void> {
    this.checkAvailable();
    const room = this.roomFor(roomId, false);
    this.applyToMirror(roomId, room, state);
    await this.persistRoom(roomId, room);
  }

  async getOrCreateDeviceId(chosenId: string): Promise<string> {
    if (this.deviceId !== null) return this.deviceId;
    if (!this.closed && this.factory !== null) {
      try {
        const db = await this.meta();
        this.deviceId = await db.getOrCreateDeviceId(chosenId);
        return this.deviceId;
      } catch {
        // Fall through: storage unavailable, keep the chosen id (design error table).
      }
    }
    return chosenId;
  }

  async flush(): Promise<void> {
    this.checkAvailable();
    await this.flushAll();
  }

  async close(): Promise<void> {
    this.checkAvailable();
    this.closed = true;
    let failure: unknown = null;
    try {
      await this.flushAll();
    } catch (err) {
      failure = err;
    }
    for (const [roomId, room] of [...this.rooms]) this.dropRoom(roomId, room);
    const meta = this.metaDb;
    this.metaDb = null;
    if (meta !== null) await meta.then((db) => db.close(), () => {});
    this.lateLoadListeners.clear();
    if (failure !== null) throw failure;
  }

  /** Writes every debounced row set now and stores every room's full state; rejects with `save` if anything failed. */
  private async flushAll(): Promise<void> {
    for (const roomId of [...this.pendingRows.keys()]) void this.writeRowsNow(roomId);
    const rowResults = [...this.inflight];
    const roomResults = [...this.rooms].map(([roomId, room]) =>
      this.persistRoom(roomId, room).then(
        () => null,
        (err: unknown) => err,
      ),
    );
    const results = await Promise.all([...rowResults, ...roomResults]);
    const first = results.find((r) => r !== null);
    if (first !== undefined) {
      const detail = first instanceof Error ? `: ${first.message}` : '';
      throw new LocalStoreError('save', `Flushing local storage failed${detail}`, { cause: first });
    }
  }

  /** Writes the room's debounced rows now. Every coalesced caller gets the same outcome. */
  private writeRowsNow(roomId: string): Promise<unknown> {
    const pending = this.pendingRows.get(roomId);
    if (pending === undefined) return Promise.resolve(null);
    this.pendingRows.delete(roomId);
    this.timers.clearTimeout(pending.timer);
    const settled = this.meta()
      .then((db) => db.writePendingRows(roomId, pending.rows))
      .then(
        () => {
          for (const w of pending.waiters) w.resolve();
          return null;
        },
        (err: unknown) => {
          const error = asSaveError(err, `Writing pending rows of room '${roomId}' failed`);
          for (const w of pending.waiters) w.reject(error);
          return error;
        },
      );
    this.inflight.add(settled);
    void settled.then(() => this.inflight.delete(settled));
    return settled;
  }

  /** Stores the mirror's full state and waits until the room DB's writes settle. */
  private async persistRoom(roomId: string, room: Room): Promise<void> {
    await this.withDeadline(room.persistence._db, () =>
      new LocalStoreError('save', `The database of room '${roomId}' did not open in time`),
    ).catch((err: unknown) => {
      throw err instanceof LocalStoreError
        ? err
        : new LocalStoreError('unavailable', `Opening the database of room '${roomId}' failed`, { cause: err });
    });
    try {
      await this.storeStateFn(room.persistence, true);
      await this.writesSettled(room.persistence);
    } catch (cause) {
      throw new LocalStoreError('save', `Storing the state of room '${roomId}' failed`, { cause });
    }
  }

  /**
   * The room's mirror, created on first use. A room whose database failed to
   * open is dropped: `load` reopens it, a write rejects with the open error so
   * the next write (a storage-health retry) reopens it.
   */
  private roomFor(roomId: string, reopen: boolean): Room {
    const existing = this.rooms.get(roomId);
    if (existing !== undefined && existing.openError !== null) {
      this.dropRoom(roomId, existing);
      if (!reopen) throw existing.openError;
    } else if (existing !== undefined) {
      return existing;
    }
    const mirror = new Y.Doc();
    let persistence: PersistenceLike;
    try {
      persistence = new this.Persistence(roomId, mirror);
    } catch (cause) {
      mirror.destroy();
      throw new LocalStoreError('unavailable', `Opening the database of room '${roomId}' failed`, { cause });
    }
    const room: Room = { mirror, persistence, openError: null, writeError: null };
    // Keep a throwing write out of the Yjs transaction cleanup (see the top of this file).
    const storeUpdate = persistence._storeUpdate;
    mirror.off('update', storeUpdate);
    mirror.on('update', (update: Uint8Array, origin: unknown) => {
      try {
        storeUpdate(update, origin);
      } catch (cause) {
        room.writeError ??= { cause };
      }
    });
    persistence._db.catch((cause: unknown) => {
      room.openError = new LocalStoreError('unavailable', `Opening the database of room '${roomId}' failed`, { cause });
    });
    this.rooms.set(roomId, room);
    return room;
  }

  private dropRoom(roomId: string, room: Room): void {
    if (this.rooms.get(roomId) === room) this.rooms.delete(roomId);
    // Destroy the persistence first: it unhooks itself from the doc's
    // 'destroy' event, so it is not destroyed a second time.
    room.persistence.destroy().catch(() => {});
    room.mirror.destroy();
  }

  private applyToMirror(roomId: string, room: Room, update: Uint8Array): void {
    room.writeError = null;
    try {
      Y.applyUpdate(room.mirror, update, this);
    } catch (cause) {
      throw new LocalStoreError('save', `Applying an update to room '${roomId}' failed`, { cause });
    }
    // Set by the write wrapper during the apply; TypeScript cannot see that.
    const failed = room.writeError as Room['writeError'];
    room.writeError = null;
    if (failed !== null) {
      throw new LocalStoreError('save', `Writing an update of room '${roomId}' failed`, { cause: failed.cause });
    }
  }

  private snapshot(room: Room): Uint8Array[] {
    return room.mirror.store.clients.size === 0 ? [] : [Y.encodeStateAsUpdate(room.mirror)];
  }

  private emitLateLoad(roomId: string, room: Room, pendingRows: UnsentRow[]): void {
    if (this.closed || this.rooms.get(roomId) !== room) return;
    const loaded: LoadedRoom = { updates: this.snapshot(room), pendingRows };
    for (const listener of [...this.lateLoadListeners]) listener(roomId, loaded);
  }

  /** The meta DB connection, opened once; a failed open is retried on the next call. */
  private meta(): Promise<KitMetaDb> {
    if (this.metaDb === null) {
      const opening =
        this.factory === null
          ? Promise.reject(new LocalStoreError('unavailable', 'IndexedDB is not available'))
          : this.openMetaDb(this.factory);
      this.metaDb = opening;
      opening.catch(() => {
        if (this.metaDb === opening) this.metaDb = null;
      });
    }
    return this.metaDb;
  }

  private withDeadline<T>(promise: Promise<T>, onTimeout: () => LocalStoreError): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = this.timers.setTimeout(() => reject(onTimeout()), this.loadTimeoutMs);
      promise.then(
        (value) => {
          this.timers.clearTimeout(timer);
          resolve(value);
        },
        (err: unknown) => {
          this.timers.clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  private checkAvailable(): void {
    if (this.closed) throw this.closedError();
    if (this.factory === null) throw new LocalStoreError('unavailable', 'IndexedDB is not available');
  }

  private closedError(): LocalStoreError {
    return new LocalStoreError('unavailable', 'The local store is closed');
  }
}
