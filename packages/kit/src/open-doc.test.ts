// Smoke tests for openDoc and closeDoc with the in-memory Local_Store and an
// injected localStorage stand-in. Task 10.2 adds the full suite.

import { describe, expect, it, vi } from 'vitest';
import { goodSchema } from '../test/fixtures/good-schema.doc';
import { MemoryLocalStore } from './memory-local-store';
import type { LateLoadListener } from './indexeddb-local-store';
import { closeDoc, DEVICE_ID_KEY, docInternals, openDocInternal, type DeviceIdStorage } from './open-doc';

const ROOM = 'camp-7';

function fakeStorage(initial: Record<string, string> = {}): DeviceIdStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

function open(store: MemoryLocalStore, deviceIdStorage: DeviceIdStorage | null, uuid?: () => string) {
  return openDocInternal(
    goodSchema,
    { roomId: ROOM },
    uuid === undefined ? { store, deviceIdStorage, visibility: null } : { store, deviceIdStorage, visibility: null, uuid },
  );
}

describe('openDoc', () => {
  it('returns synchronously with the stored Device_Id, accepts and counts a pre-ready edit, and is ready once', async () => {
    const store = new MemoryLocalStore();
    const doc = open(store, fakeStorage({ [DEVICE_ID_KEY]: 'device-a' }));
    expect(doc.deviceId).toBe('device-a');
    expect(doc.values().title).toBe('Board');

    doc.fields.title.set('Camp 7');
    expect(doc.values().title).toBe('Camp 7');
    expect(doc.syncStatus().unsentCount).toBe(1);

    const before = vi.fn();
    doc.onReady(before);
    await doc.ready;
    await doc.ready;
    expect(before).toHaveBeenCalledTimes(1);
    const after = vi.fn();
    doc.onReady(after);
    await Promise.resolve();
    expect(after).toHaveBeenCalledTimes(1);
    expect(before).toHaveBeenCalledTimes(1);

    expect(doc.syncStatus()).toMatchObject({ connection: 'offline', unsentCount: 1, storageFailure: null });
    await closeDoc(doc);
    expect(store.stored(ROOM).updates.length).toBeGreaterThan(0);
  });

  it('generates and writes a Device_Id when the key is empty', async () => {
    const storage = fakeStorage();
    const store = new MemoryLocalStore();
    const doc = open(store, storage, () => 'generated-id');
    expect(doc.deviceId).toBe('generated-id');
    expect(storage.data.get(DEVICE_ID_KEY)).toBe('generated-id');
    await closeDoc(doc);
    expect(store.storedDeviceId()).toBe('generated-id');
  });

  it('keeps its session id when the meta DB holds a different one, and copies that one into the key', async () => {
    const store = new MemoryLocalStore();
    await store.getOrCreateDeviceId('meta-id');
    const storage = fakeStorage({ [DEVICE_ID_KEY]: 'ls-id' });
    const doc = open(store, storage);
    expect(doc.deviceId).toBe('ls-id');
    await closeDoc(doc);
    expect(doc.deviceId).toBe('ls-id');
    expect(storage.data.get(DEVICE_ID_KEY)).toBe('meta-id');
    expect(store.storedDeviceId()).toBe('meta-id');
  });

  it('does not throw when localStorage is missing or throws', async () => {
    const throwing: DeviceIdStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    for (const storage of [null, throwing]) {
      const doc = open(new MemoryLocalStore(), storage);
      expect(typeof doc.deviceId).toBe('string');
      expect(doc.deviceId).not.toBe('');
      await doc.ready;
      await closeDoc(doc);
    }
  });

  it('a reopen loads the saved edit into a new client id and restores the Unsent_Count', async () => {
    const store = new MemoryLocalStore();
    const storage = fakeStorage({ [DEVICE_ID_KEY]: 'device-a' });
    const first = open(store, storage);
    first.fields.title.set('Camp 7');
    const firstClient = docInternals(first).engine.ydoc.clientID;
    await closeDoc(first);

    const second = open(store, storage);
    expect(second.values().title).toBe('Board');
    await second.ready;
    expect(second.values().title).toBe('Camp 7');
    expect(docInternals(second).engine.ydoc.clientID).not.toBe(firstClient);
    expect(second.syncStatus().unsentCount).toBe(1);
    await closeDoc(second);
  });

  it('closeDoc flushes the store and resolves once the flush settles', async () => {
    const store = new MemoryLocalStore();
    const flush = vi.spyOn(store, 'flush');
    const doc = open(store, fakeStorage());
    await doc.ready;
    expect(flush).not.toHaveBeenCalled();
    const closing = closeDoc(doc);
    expect(closeDoc(doc)).toBe(closing);
    await closing;
    expect(flush).toHaveBeenCalledTimes(1);
  });
});

// Row writes replace the room's stored rows, so they wait until `fromRows`
// has run on the stored rows (load or late load). Otherwise a failed load
// followed by a row write would drop the earlier session's unsent changes.
class LateLoadStore extends MemoryLocalStore {
  listener: LateLoadListener | undefined;
  onLateLoad(listener: LateLoadListener): () => void {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
}

async function earlierSession(store: MemoryLocalStore): Promise<number> {
  const first = open(store, fakeStorage({ [DEVICE_ID_KEY]: 'device-a' }));
  await first.ready;
  first.fields.title.set('Session 1');
  first.fields.title.set('Session 1b');
  const count = first.syncStatus().unsentCount;
  await closeDoc(first);
  return count;
}

const clocksIn = (rows: readonly { readonly clocks: readonly number[] }[]): number =>
  rows.reduce((n, r) => n + r.clocks.length, 0);

describe('openDoc pending rows before the stored rows are read', () => {
  it('keeps the stored rows when the load fails, through later edits and a save retry', async () => {
    const store = new MemoryLocalStore();
    expect(await earlierSession(store)).toBe(2);
    const earlierRows = store.stored(ROOM).pendingRows;
    expect(clocksIn(earlierRows)).toBe(2);

    vi.useFakeTimers();
    try {
      store.failLoad = true;
      const rowWrites = vi.spyOn(store, 'writePendingRows');
      const fullWrites = vi.spyOn(store, 'storeFullState');
      const second = open(store, fakeStorage({ [DEVICE_ID_KEY]: 'device-a' }));
      store.failNextSaves(1);
      second.fields.title.set('Session 2');
      await second.ready;

      // The new edit is counted in memory; nothing replaced the stored rows.
      expect(second.syncStatus().unsentCount).toBe(1);
      expect(rowWrites).not.toHaveBeenCalled();
      expect(store.stored(ROOM).pendingRows).toEqual(earlierRows);

      // The save retry at 5 s writes the full state but skips the rows.
      await vi.advanceTimersByTimeAsync(5000);
      expect(fullWrites).toHaveBeenCalledTimes(1);
      expect(rowWrites).not.toHaveBeenCalled();
      expect(second.syncStatus().storageFailure?.kind).not.toBe('save');

      second.fields.title.set('Session 2b');
      await vi.advanceTimersByTimeAsync(5000);
      expect(second.syncStatus().unsentCount).toBe(2);
      expect(rowWrites).not.toHaveBeenCalled();
      expect(store.stored(ROOM).pendingRows).toEqual(earlierRows);

      await closeDoc(second);
      expect(rowWrites).not.toHaveBeenCalled();
      expect(store.stored(ROOM).pendingRows).toEqual(earlierRows);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the rows once a late load has run fromRows, keeping the earlier and the new changes', async () => {
    const store = new LateLoadStore();
    await earlierSession(store);
    const saved = store.stored(ROOM);

    store.failLoad = true;
    const rowWrites = vi.spyOn(store, 'writePendingRows');
    const second = open(store, fakeStorage({ [DEVICE_ID_KEY]: 'device-a' }));
    second.fields.title.set('Session 2');
    await second.ready;
    expect(rowWrites).not.toHaveBeenCalled();
    expect(second.syncStatus().unsentCount).toBe(1);

    // The saved data arrives late: it is reconciled, then the rows are written once.
    store.listener?.(ROOM, saved);
    expect(second.syncStatus().unsentCount).toBe(3);
    expect(rowWrites).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(clocksIn(store.stored(ROOM).pendingRows)).toBe(3);
    expect(store.stored(ROOM).pendingRows).toEqual(expect.arrayContaining([...saved.pendingRows]));

    // From now on every tracker change writes the rows.
    second.fields.title.set('Session 2b');
    expect(rowWrites).toHaveBeenCalledTimes(2);
    await closeDoc(second);
    expect(clocksIn(store.stored(ROOM).pendingRows)).toBe(4);
  });
});