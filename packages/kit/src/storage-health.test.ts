import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import type { LocalStore } from './local-store';
import { MemoryLocalStore } from './memory-local-store';
import { CHANNEL, LOCAL, SERVER } from './origins';
import { STORAGE_RETRY_MS, createStorageHealth } from './storage-health';
import { createSyncStatusHub } from './sync-status';
import { createUnsentTracker } from './unsent-tracker';
import type { UnsentRow } from './unsent-tracker';

const ROOM = 'camp-7';

describe('createStorageHealth', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sets a save failure on a rejected write, then clears it after a 5 s retry that writes the full state and rows', async () => {
    const engine = { ydoc: new Y.Doc() };
    const tracker = createUnsentTracker(engine);
    const store = new MemoryLocalStore();
    const hub = createSyncStatusHub();
    const health = createStorageHealth({ roomId: ROOM, store, hub, engine, tracker });

    let update: Uint8Array | null = null;
    engine.ydoc.once('update', (u: Uint8Array) => {
      update = u;
    });
    engine.ydoc.transact(() => engine.ydoc.getMap('m').set('a', 1), LOCAL);

    store.failNextSaves(1);
    await store.saveUpdate(ROOM, update!).catch((err: unknown) => health.reportFailure(err));
    expect(hub.get().storageFailure).toMatchObject({ kind: 'save' });
    expect(store.stored(ROOM).updates).toEqual([]);

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS - 1);
    expect(hub.get().storageFailure).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(hub.get().storageFailure).toBeNull();
    const stored = store.stored(ROOM);
    expect(stored.updates).toEqual([Y.encodeStateAsUpdate(engine.ydoc)]);
    expect(stored.pendingRows).toEqual(tracker.toRows(ROOM));
    expect(stored.pendingRows.length).toBe(1);

    health.dispose();
    tracker.destroy();
  });
});

type SaveStore = Pick<LocalStore, 'storeFullState' | 'writePendingRows'>;

/**
 * Wraps a MemoryLocalStore. While `holding` is true, each `storeFullState`
 * waits until the test calls `release(i)` before writing to the inner store.
 */
class HeldStore implements SaveStore {
  holding = true;
  fullCalls = 0;
  private readonly gates: (() => void)[] = [];

  constructor(readonly inner: MemoryLocalStore) {}

  async storeFullState(roomId: string, state: Uint8Array): Promise<void> {
    this.fullCalls++;
    if (this.holding) await new Promise<void>((resolve) => this.gates.push(resolve));
    return this.inner.storeFullState(roomId, state);
  }

  writePendingRows(roomId: string, rows: readonly UnsentRow[]): Promise<void> {
    return this.inner.writePendingRows(roomId, rows);
  }

  release(i: number): void {
    this.gates[i]!();
  }
}

const cleanups: (() => void)[] = [];

function setup(store: SaveStore = new MemoryLocalStore()) {
  const engine = new DocEngine(allPolicies, { deviceId: 'device-a', clientId: 1 });
  const tracker = createUnsentTracker(engine);
  const hub = createSyncStatusHub();
  const health = createStorageHealth({ roomId: ROOM, store, hub, engine, tracker });
  const full = vi.spyOn(store, 'storeFullState');
  const rows = vi.spyOn(store, 'writePendingRows');
  cleanups.push(() => {
    health.dispose();
    tracker.destroy();
    engine.destroy();
  });
  /** One Local_Change: a LOCAL counter increment. */
  const edit = (): void => engine.fields.headcount.increment(1);
  return { engine, tracker, hub, health, full, rows, edit };
}

/** Field values of a fresh engine loaded from what `store` holds for the room. */
function loadedValues(store: MemoryLocalStore) {
  const fresh = new DocEngine(allPolicies, { deviceId: 'device-b', clientId: 2 });
  for (const u of store.stored(ROOM).updates) Y.applyUpdate(fresh.ydoc, u);
  const values = fresh.values();
  fresh.destroy();
  return values;
}

/** An update made on another device (client 9), to apply with a non-LOCAL origin. */
function remoteUpdate(): Uint8Array {
  const other = new DocEngine(allPolicies, { deviceId: 'device-c', clientId: 9 });
  other.fields.title.set('From elsewhere');
  const u = Y.encodeStateAsUpdate(other.ydoc);
  other.destroy();
  return u;
}

describe('save-failure retry (Req 4.10, 6.10)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    for (const c of cleanups.splice(0)) c();
    vi.useRealTimers();
  });

  it('a failure sets storageFailure with the error message and rolls nothing back', async () => {
    const store = new MemoryLocalStore();
    const { engine, tracker, hub, health, edit } = setup(store);
    let update: Uint8Array | null = null;
    engine.ydoc.once('update', (u: Uint8Array) => {
      update = u;
    });
    edit();
    const before = engine.values();

    store.failNextSaves(1);
    await store.saveUpdate(ROOM, update!).catch((err: unknown) => health.reportFailure(err));

    expect(hub.get().storageFailure).toEqual({ kind: 'save', message: `Saving to room '${ROOM}' failed (injected)` });
    expect(engine.values()).toEqual(before);
    expect(engine.values().headcount).toBe(1);
    expect(tracker.unsentCount()).toBe(1);
    expect(store.stored(ROOM).updates).toEqual([]);
  });

  it('retries at 5 s with the full state and rows, then clears the failure', async () => {
    const store = new MemoryLocalStore();
    const { engine, tracker, hub, health, full, rows, edit } = setup(store);
    edit();
    edit();
    health.reportFailure(new Error('disk full'));

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS - 1);
    expect(full).not.toHaveBeenCalled();
    expect(rows).not.toHaveBeenCalled();
    expect(hub.get().storageFailure).toEqual({ kind: 'save', message: 'disk full' });

    await vi.advanceTimersByTimeAsync(1);
    expect(full).toHaveBeenCalledTimes(1);
    expect(full).toHaveBeenCalledWith(ROOM, Y.encodeStateAsUpdate(engine.ydoc));
    expect(rows).toHaveBeenCalledTimes(1);
    expect(hub.get().storageFailure).toBeNull();
    expect(loadedValues(store)).toEqual(engine.values());
    expect(store.stored(ROOM).pendingRows).toEqual(tracker.toRows(ROOM));
    expect(tracker.unsentCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS * 4);
    expect(full).toHaveBeenCalledTimes(1);
  });

  it('a failed retry keeps the failure with the new message and retries 5 s later', async () => {
    const store = new MemoryLocalStore();
    const { engine, hub, health, full, edit } = setup(store);
    edit();
    health.reportFailure(new Error('disk full'));
    store.failNextSaves(1);

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS);
    expect(full).toHaveBeenCalledTimes(1);
    expect(hub.get().storageFailure).toEqual({ kind: 'save', message: `Saving to room '${ROOM}' failed (injected)` });

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS - 1);
    expect(full).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(full).toHaveBeenCalledTimes(2);
    expect(hub.get().storageFailure).toBeNull();
    expect(loadedValues(store)).toEqual(engine.values());
  });

  it('a Local_Change while failing retries at once and cancels the pending 5 s retry', async () => {
    const store = new MemoryLocalStore();
    const { engine, hub, health, full, edit } = setup(store);
    edit();
    health.reportFailure(new Error('disk full'));

    await vi.advanceTimersByTimeAsync(1000);
    edit();
    expect(full).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.get().storageFailure).toBeNull();
    expect(loadedValues(store)).toEqual(engine.values());
    expect(engine.values().headcount).toBe(2);

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS * 4);
    expect(full).toHaveBeenCalledTimes(1);
  });

  it('non-LOCAL changes trigger no retry', async () => {
    const { engine, hub, health, full } = setup();
    health.reportFailure(new Error('disk full'));
    const remote = remoteUpdate();

    Y.applyUpdate(engine.ydoc, remote, CHANNEL);
    Y.applyUpdate(engine.ydoc, remote, SERVER);
    expect(engine.values().title).toBe('From elsewhere');
    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS - 1);
    expect(full).not.toHaveBeenCalled();
    expect(hub.get().storageFailure).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(full).toHaveBeenCalledTimes(1);
  });

  it('while not failing, Local_Changes write nothing', async () => {
    const { hub, full, rows, edit } = setup();
    edit();
    edit();
    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS * 4);
    expect(full).not.toHaveBeenCalled();
    expect(rows).not.toHaveBeenCalled();
    expect(hub.get().storageFailure).toBeNull();
  });

  it('runs one retry at a time, then exactly one more for triggers that arrived during it', async () => {
    const store = new HeldStore(new MemoryLocalStore());
    const { engine, hub, health, edit } = setup(store);
    edit();
    health.reportFailure(new Error('disk full'));

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS);
    expect(store.fullCalls).toBe(1);

    edit();
    edit();
    edit();
    health.reportFailure(new Error('still full'));
    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS * 4);
    expect(store.fullCalls).toBe(1);
    expect(hub.get().storageFailure).toEqual({ kind: 'save', message: 'still full' });

    store.release(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.fullCalls).toBe(2);
    expect(hub.get().storageFailure).not.toBeNull();

    store.holding = false;
    store.release(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.get().storageFailure).toBeNull();
    expect(loadedValues(store.inner)).toEqual(engine.values());
    expect(engine.values().headcount).toBe(4);

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS * 4);
    expect(store.fullCalls).toBe(2);
  });

  it('a writePendingRows failure after storeFullState succeeds keeps the failure', async () => {
    const { hub, health, full, rows, edit } = setup();
    edit();
    rows.mockRejectedValueOnce(new Error('rows write failed'));
    health.reportFailure(new Error('disk full'));

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS);
    expect(full).toHaveBeenCalledTimes(1);
    expect(rows).toHaveBeenCalledTimes(1);
    expect(hub.get().storageFailure).toEqual({ kind: 'save', message: 'rows write failed' });

    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS);
    expect(rows).toHaveBeenCalledTimes(2);
    expect(hub.get().storageFailure).toBeNull();
  });

  it('dispose stops the timer and the listener, and is idempotent', async () => {
    const { hub, health, full, rows, edit } = setup();
    health.reportFailure(new Error('disk full'));
    health.dispose();
    health.dispose();

    edit();
    health.reportFailure(new Error('after dispose'));
    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS * 4);
    expect(full).not.toHaveBeenCalled();
    expect(rows).not.toHaveBeenCalled();
    expect(hub.get().storageFailure).toEqual({ kind: 'save', message: 'disk full' });
  });

  it('a retry in flight at dispose settles without touching the hub', async () => {
    const store = new HeldStore(new MemoryLocalStore());
    const { hub, health, edit } = setup(store);
    edit();
    health.reportFailure(new Error('disk full'));
    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS);
    expect(store.fullCalls).toBe(1);

    edit();
    const hubUpdate = vi.spyOn(hub, 'update');
    health.dispose();
    store.holding = false;
    store.release(0);
    await vi.advanceTimersByTimeAsync(STORAGE_RETRY_MS * 4);

    expect(hubUpdate).not.toHaveBeenCalled();
    expect(hub.get().storageFailure).toEqual({ kind: 'save', message: 'disk full' });
    expect(store.fullCalls).toBe(1);
  });
});
