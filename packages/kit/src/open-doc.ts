// openDoc and closeDoc without network sync (design: "Open sequence (render
// from local first)" and the RevenantDoc API).
//
// Open sequence, all of steps 1-2 synchronous inside `openDoc`:
// 1. `openDoc` returns a RevenantDoc at once. Values read as schema defaults
//    until the saved data is loaded; edits work immediately.
// 2. Device_Id first, before the engine: the `localStorage` key
//    `revenant.deviceId` holds the synchronous copy. Present: use it. Empty:
//    generate one, write it, use it. `localStorage` missing or throwing: one
//    in-memory id for this page session. Then, in the background,
//    `store.getOrCreateDeviceId(chosenId)` reconciles the meta DB, which never
//    generates a second id. If the meta DB holds a different id, that id wins
//    for later opens: it is copied into `localStorage`. This session keeps the
//    id it started with; the engine is never rebuilt.
// 3. `store.load(roomId)` starts at once. Loaded updates are applied in one
//    transaction with origin STORE.
// 4. The tracker reconciles the loaded pending rows (`fromRows`) against the
//    local state vector, then the Unsent_Count is published.
// 5. `ready` resolves and `onReady` fires exactly once, also when the load
//    failed (defaults, editable in memory, `storageFailure` set).
// 6. Network sync would start here; this task has none (`serverUrl` is kept
//    for task 13, Connection_State stays `offline`).
//
// Origins and saving:
// - Every doc-changing update is saved in order with `store.saveUpdate`,
//   except updates with origin STORE: those came from the store, so saving
//   them again would only duplicate stored data. The kit opens transactions
//   with LOCAL, CHANNEL, SERVER and STORE only; any other origin is saved too,
//   so nothing reaches the doc without reaching storage.
// - STORE is not LOCAL, so the UnsentTracker does not count loaded data and
//   storage health does not treat it as a Local_Change. Edits made before
//   `ready` are LOCAL: counted, saved, and merged with the loaded data.
// - Pending rows (`tracker.toRows`) are written on every tracker change, but
//   only after `fromRows` has run on the stored rows, from the load or from a
//   late load. A row write replaces the room's stored rows, so writing before
//   then would delete rows not yet read, and their changes would drop out of
//   the Unsent_Count. Until then, changes are counted in memory and mark the
//   rows dirty; they are written once right after the reconcile. If the load
//   fails and no late load comes, the rows are never written this session,
//   and storage-health retries skip them too (`rowsReady`).
// - Every rejected save, row write or flush goes to `storageHealth`.
//
// Client ids: the engine gets no `clientId`, so every open uses a new random
// Yjs client id (reload rule in local-store.ts). Nothing stores or restores one.

import * as Y from 'yjs';
import type { DocDefinition, SchemaInput } from './define-doc';
import {
  DocEngine,
  type CollectionHandle,
  type CollectionName,
  type EngineOptions,
  type FieldValues,
} from './doc-engine';
import { IndexeddbLocalStore, type LateLoadListener } from './indexeddb-local-store';
import type { LoadedRoom, LocalStore } from './local-store';
import { LocalStoreError } from './local-store';
import { STORE } from './origins';
import type { ClaimResult } from './policies';
import { createStorageHealth, type StorageHealthTimers } from './storage-health';
import {
  createSyncStatusHub,
  type KitErrorEvent,
  type StorageFailure,
  type SyncStatus,
  type SyncStatusHub,
  type SyncStatusListener,
} from './sync-status';
import { createUnsentTracker, type UnsentTracker } from './unsent-tracker';
import { createUpdateChannel, type UpdateChannel } from './update-channel';

/** The `localStorage` key holding the synchronous copy of the Device_Id. */
export const DEVICE_ID_KEY = 'revenant.deviceId';

export interface OpenOptions {
  readonly roomId: string;
  /** Sync server URL. Accepted and kept; network sync arrives in task 13. */
  readonly serverUrl?: string;
}

export interface RevenantDoc<S extends SchemaInput = SchemaInput> {
  readonly roomId: string;
  /** Fixed for the life of this doc. */
  readonly deviceId: string;
  /** Resolves once the saved data is loaded, or the load failed. Never rejects. */
  readonly ready: Promise<void>;
  /**
   * Calls `cb` once when the doc is ready. Registered after ready, `cb` runs
   * once on the next microtask. Returns an unsubscribe function.
   */
  onReady(cb: () => void): () => void;
  readonly fields: DocEngine<S>['fields'];
  collection<C extends CollectionName<S>>(name: C): CollectionHandle<S, C>;
  values(): FieldValues<S>;
  subscribe(cb: (values: FieldValues<S>) => void): () => void;
  transact(fn: () => void): void;
  write(path: string, op: string, ...args: unknown[]): ClaimResult | undefined;
  readonly channel: UpdateChannel;
  syncStatus(): Readonly<SyncStatus>;
  onSyncStatus(cb: SyncStatusListener): () => void;
  onError(cb: (e: KitErrorEvent) => void): () => void;
}

/** The two `Storage` methods the Device_Id copy needs. */
export interface DeviceIdStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The part of `document` used for flushing when the page is hidden. */
export interface VisibilitySource {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** A Local_Store that may report a load that arrived after its timeout (the IndexedDB store). */
export type OpenDocStore = LocalStore & { onLateLoad?(listener: LateLoadListener): () => void };

/** Internal test and harness options. Not part of the App API. */
export interface OpenDocInternals {
  /** Default: a new IndexedDB Local_Store. */
  readonly store?: OpenDocStore;
  /** Default: `document` when present. `null` means none. */
  readonly visibility?: VisibilitySource | null;
  /** Default: `localStorage` when present and accessible. `null` means none. */
  readonly deviceIdStorage?: DeviceIdStorage | null;
  /** Timers for storage health and the default store. Default: the global timers. */
  readonly timers?: StorageHealthTimers;
  /** Id source for the Device_Id and the engine. Default `crypto.randomUUID`. */
  readonly uuid?: () => string;
  /** Clock for the engine and the tracker. Default `Date.now`. */
  readonly now?: () => number;
}

/** Internal parts of an open doc, for the SyncSession (tasks 12-13) and tests. */
export interface DocInternals<S extends SchemaInput = SchemaInput> {
  readonly engine: DocEngine<S>;
  readonly store: OpenDocStore;
  readonly hub: SyncStatusHub;
  readonly tracker: UnsentTracker;
  readonly serverUrl: string | undefined;
  /** Applies a server update with origin SERVER (Update_Channel binding). */
  applyRemote(update: Uint8Array): void;
}

interface Entry {
  readonly internals: DocInternals<SchemaInput>;
  readonly close: () => Promise<void>;
}

const entries = new WeakMap<object, Entry>();

/** Device_Id for this page session when `localStorage` cannot hold one. */
let sessionDeviceId: string | null = null;

function defaultDeviceIdStorage(): DeviceIdStorage | null {
  try {
    return (globalThis as { localStorage?: DeviceIdStorage }).localStorage ?? null;
  } catch {
    // Accessing `localStorage` throws when storage is blocked.
    return null;
  }
}

function defaultVisibility(): VisibilitySource | null {
  return (globalThis as { document?: VisibilitySource }).document ?? null;
}

/** Design open sequence, step 2. Never throws. */
function chooseDeviceId(storage: DeviceIdStorage | null, uuid: () => string): string {
  if (storage !== null) {
    let stored: string | null;
    try {
      stored = storage.getItem(DEVICE_ID_KEY);
    } catch {
      stored = null;
      storage = null;
    }
    if (typeof stored === 'string' && stored !== '') return stored;
    if (storage !== null) {
      const id = uuid();
      try {
        storage.setItem(DEVICE_ID_KEY, id);
        return id;
      } catch {
        // Readable but not writable: fall back to the session id below, so
        // every open on this page shares one id.
        sessionDeviceId ??= id;
        return sessionDeviceId;
      }
    }
  }
  sessionDeviceId ??= uuid();
  return sessionDeviceId;
}

function messageOf(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message !== '') return err.message;
  if (typeof err === 'string' && err !== '') return err;
  return fallback;
}

/** The Sync_Status value for a failed load. */
function loadFailure(err: unknown): StorageFailure {
  if (err instanceof LocalStoreError && (err.kind === 'load' || err.kind === 'unavailable')) {
    return err.toStorageFailure();
  }
  return { kind: 'load', message: messageOf(err, 'Loading local data failed') };
}

/**
 * Opens a Revenant_Doc for `opts.roomId` and returns it synchronously.
 * Rendering can start at once from defaults; `ready` and `onReady` signal the
 * loaded local data. Throws `TypeError` for an empty `roomId` or a
 * non-string `serverUrl`.
 */
export function openDoc<S extends SchemaInput>(def: DocDefinition<S>, opts: OpenOptions): RevenantDoc<S> {
  return openDocInternal(def, opts, {});
}

/** `openDoc` with injectable internals for tests and the chaos harness. Not exported to Apps. */
export function openDocInternal<S extends SchemaInput>(
  def: DocDefinition<S>,
  opts: OpenOptions,
  internals: OpenDocInternals = {},
): RevenantDoc<S> {
  const roomId = opts?.roomId;
  if (typeof roomId !== 'string' || roomId === '') throw new TypeError('openDoc: roomId must be a non-empty string');
  const serverUrl = opts.serverUrl;
  if (serverUrl !== undefined && typeof serverUrl !== 'string') {
    throw new TypeError('openDoc: serverUrl must be a string');
  }

  const uuid = internals.uuid ?? (() => crypto.randomUUID());
  const storage = internals.deviceIdStorage === undefined ? defaultDeviceIdStorage() : internals.deviceIdStorage;
  const deviceId = chooseDeviceId(storage, uuid);

  // No clientId: a new Yjs client id on every open.
  const engineOptions: EngineOptions =
    internals.now === undefined ? { deviceId, uuid } : { deviceId, uuid, now: internals.now };
  const engine = new DocEngine(def, engineOptions);
  const ydoc = engine.ydoc;

  const store: OpenDocStore =
    internals.store ?? new IndexeddbLocalStore(internals.timers === undefined ? {} : { timers: internals.timers });
  const hub = createSyncStatusHub();
  const binding = createUpdateChannel(engine);
  const tracker = createUnsentTracker(engine, internals.now === undefined ? {} : { now: internals.now });
  const health = createStorageHealth(
    internals.timers === undefined
      ? { roomId, store, hub, engine, tracker, rowsReady: () => rowsReconciled }
      : { roomId, store, hub, engine, tracker, rowsReady: () => rowsReconciled, timers: internals.timers },
  );

  let closed = false;
  /** True once `fromRows` has run on stored rows (load or late load). Row writes wait for it. */
  let rowsReconciled = false;
  let rowsDirty = false;

  /** Starts a store call; a synchronous throw or a rejection goes to storage health. */
  const guard = (start: () => Promise<unknown>): void => {
    try {
      start().catch((err: unknown) => health.reportFailure(err));
    } catch (err) {
      health.reportFailure(err);
    }
  };

  const writeRows = (): void => guard(() => store.writePendingRows(roomId, tracker.toRows(roomId)));

  const publishCount = (): void => {
    hub.update({ unsentCount: tracker.unsentCount(), lastSyncAt: tracker.lastSyncAt() });
  };

  const offTracker = tracker.onChange(() => {
    publishCount();
    if (closed) return;
    if (rowsReconciled) writeRows();
    else rowsDirty = true;
  });

  /** Writes the rows held back before the reconcile, once. */
  const writeDirtyRows = (): void => {
    if (closed || !rowsReconciled || !rowsDirty) return;
    rowsDirty = false;
    writeRows();
  };

  // Per-update save path, in update order (task 9.1 decision).
  const onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === STORE || closed) return;
    guard(() => store.saveUpdate(roomId, update));
  };
  ydoc.on('update', onUpdate);

  /** Applies loaded data with origin STORE, then reconciles its rows. Returns the first apply error, or null. */
  const applyLoaded = (room: LoadedRoom): unknown => {
    let bad: unknown = null;
    if (room.updates.length > 0) {
      ydoc.transact(() => {
        for (const update of room.updates) {
          try {
            Y.applyUpdate(ydoc, update, STORE);
          } catch (err) {
            bad ??= err;
          }
        }
      }, STORE);
    }
    tracker.fromRows(room.pendingRows, Y.encodeStateVector(ydoc));
    rowsReconciled = true;
    return bad;
  };

  const reportBadData = (err: unknown): void => {
    hub.update({
      storageFailure: { kind: 'load', message: messageOf(err, `Saved data of room '${roomId}' could not be applied`) },
    });
  };

  // Late load: the IndexedDB store's saved data arrived after its load timed out.
  const offLateLoad =
    typeof store.onLateLoad === 'function'
      ? store.onLateLoad((lateRoomId, room) => {
          if (lateRoomId !== roomId || closed) return;
          const bad = applyLoaded(room);
          if (bad !== null) reportBadData(bad);
          else if (hub.get().storageFailure?.kind === 'load') hub.update({ storageFailure: null });
          writeDirtyRows();
        })
      : () => {};

  // Step 2, background half: reconcile the meta DB without a second id.
  const deviceIdSettled = (async (): Promise<void> => {
    let stored: unknown;
    try {
      stored = await store.getOrCreateDeviceId(deviceId);
    } catch {
      return;
    }
    if (typeof stored !== 'string' || stored === '' || stored === deviceId || storage === null) return;
    try {
      storage.setItem(DEVICE_ID_KEY, stored);
    } catch {
      // Nothing more to do: the meta DB still holds its id.
    }
  })();

  // Ready callbacks.
  const readyCallbacks = new Set<() => void>();
  let isReady = false;
  const runCallback = (cb: () => void): void => {
    try {
      cb();
    } catch (err) {
      queueMicrotask(() => {
        throw err;
      });
    }
  };
  const fireReady = (): void => {
    isReady = true;
    const callbacks = [...readyCallbacks];
    readyCallbacks.clear();
    if (closed) return;
    for (const cb of callbacks) runCallback(cb);
  };

  // Steps 3-5.
  let loading: Promise<LoadedRoom>;
  try {
    loading = store.load(roomId);
  } catch (err) {
    loading = Promise.reject(err);
  }
  const ready = (async (): Promise<void> => {
    try {
      const room = await loading;
      if (!closed) {
        const bad = applyLoaded(room);
        if (bad !== null) reportBadData(bad);
      }
    } catch (err) {
      if (!closed) hub.update({ storageFailure: loadFailure(err) });
    }
    writeDirtyRows();
    publishCount();
    fireReady();
  })();

  const visibility = internals.visibility === undefined ? defaultVisibility() : internals.visibility;
  const onVisibility = (): void => {
    if (closed || visibility === null || visibility.visibilityState !== 'hidden') return;
    guard(() => store.flush());
  };
  visibility?.addEventListener('visibilitychange', onVisibility);

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      visibility?.removeEventListener('visibilitychange', onVisibility);
      // Wait for the load, so deferred pending rows are written before the flush.
      await ready;
      await deviceIdSettled;
      let flushError: unknown = null;
      try {
        await store.flush();
      } catch (err) {
        flushError = err ?? new Error('Flushing local storage failed');
      }
      closed = true;
      if (flushError !== null) {
        hub.update({ storageFailure: { kind: 'save', message: messageOf(flushError, 'Flushing local storage failed') } });
      }
      health.dispose();
      offTracker();
      tracker.destroy();
      offLateLoad();
      ydoc.off('update', onUpdate);
      readyCallbacks.clear();
      engine.destroy();
      try {
        await store.close();
      } catch {
        // The flush above already reported any write failure.
      }
    })();
    return closing;
  };

  const doc: RevenantDoc<S> = Object.freeze({
    roomId,
    deviceId,
    ready,
    onReady(cb: () => void): () => void {
      if (typeof cb !== 'function') throw new TypeError('onReady: callback must be a function');
      if (isReady) {
        let active = true;
        queueMicrotask(() => {
          if (active && !closed) runCallback(cb);
        });
        return () => {
          active = false;
        };
      }
      // Wrapped so registering the same function twice fires it twice.
      const entry = (): void => cb();
      readyCallbacks.add(entry);
      return () => {
        readyCallbacks.delete(entry);
      };
    },
    fields: engine.fields,
    collection<C extends CollectionName<S>>(name: C): CollectionHandle<S, C> {
      return engine.collection(name);
    },
    values: () => engine.values(),
    subscribe: (cb: (values: FieldValues<S>) => void) => engine.subscribe(cb),
    transact: (fn: () => void) => engine.transact(fn),
    write: (path: string, op: string, ...args: unknown[]) => engine.write(path, op, ...args),
    channel: binding.channel,
    syncStatus: () => hub.get(),
    onSyncStatus: (cb: SyncStatusListener) => hub.subscribe(cb),
    onError: (cb: (e: KitErrorEvent) => void) => engine.onError(cb),
  });

  const docInternalsValue: DocInternals<S> = Object.freeze({
    engine,
    store,
    hub,
    tracker,
    serverUrl,
    applyRemote: (update: Uint8Array) => binding.applyRemote(update),
  });
  entries.set(doc, { internals: docInternalsValue as unknown as DocInternals<SchemaInput>, close });
  return doc;
}

/**
 * Flushes local storage, then releases the doc: listeners, tracker, storage
 * health, engine and store. Waits for the load first. Resolves after the
 * flush settles; it never rejects. A failed flush sets `storageFailure`
 * (kind `save`) in the final Sync_Status. Calling it again returns the same
 * promise.
 */
export function closeDoc<S extends SchemaInput>(doc: RevenantDoc<S>): Promise<void> {
  const entry = entries.get(doc);
  if (entry === undefined) return Promise.reject(new TypeError('closeDoc: not a doc returned by openDoc'));
  return entry.close();
}

/** Internal parts of an open doc. Throws for an object `openDoc` did not return. */
export function docInternals<S extends SchemaInput>(doc: RevenantDoc<S>): DocInternals<S> {
  const entry = entries.get(doc);
  if (entry === undefined) throw new TypeError('docInternals: not a doc returned by openDoc');
  return entry.internals as unknown as DocInternals<S>;
}
