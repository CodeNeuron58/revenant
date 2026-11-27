// Unit tests for openDoc and closeDoc with the in-memory Local_Store and an
// injected localStorage stand-in: the task 10.1 smoke tests, the pending-row
// gate tests, then the task 10.2 cases at the end of the file.

import { describe, expect, it, vi } from 'vitest';
import { goodSchema } from '../test/fixtures/good-schema.doc';
import { DocEngine } from './doc-engine';
import { MemoryLocalStore } from './memory-local-store';
import type { LateLoadListener } from './indexeddb-local-store';
import {
  closeDoc,
  DEVICE_ID_KEY,
  docInternals,
  openDocInternal,
  type DeviceIdStorage,
  type VisibilitySource,
} from './open-doc';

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

// Task 10.2: the cases the smoke tests above leave open.

function openIn(
  roomId: string,
  store: MemoryLocalStore,
  deviceIdStorage: DeviceIdStorage | null,
  extra: { uuid?: () => string; visibility?: VisibilitySource | null } = {},
) {
  return openDocInternal(goodSchema, { roomId }, { store, deviceIdStorage, visibility: null, ...extra });
}

function defaultValues() {
  const blank = new DocEngine(goodSchema, { deviceId: 'blank' });
  const values = blank.values();
  blank.destroy();
  return values;
}

describe('openDoc ready with defaults (Req 4.3, 4.9)', () => {
  const cases: [string, (s: MemoryLocalStore) => void, string | null][] = [
    ['an empty store', () => {}, null],
    ['a store whose load fails', (s) => (s.failLoad = true), 'load'],
    ['an unavailable store', (s) => (s.unavailable = true), 'unavailable'],
  ];

  for (const [name, setup, failureKind] of cases) {
    it(`resolves ready and fires onReady exactly once with the defaults on ${name}, without any timer`, async () => {
      // Req 4.9's 2 s bound: with fake timers and none advanced, ready still
      // resolves, so it does not wait on any timer with the in-memory store.
      vi.useFakeTimers();
      try {
        const store = new MemoryLocalStore();
        setup(store);
        const doc = openIn(ROOM, store, fakeStorage({ [DEVICE_ID_KEY]: 'device-a' }));
        const onReady = vi.fn();
        doc.onReady(onReady);
        await doc.ready;
        await doc.ready;
        await Promise.resolve();

        expect(onReady).toHaveBeenCalledTimes(1);
        expect(doc.values()).toEqual(defaultValues());
        const failure = doc.syncStatus().storageFailure;
        if (failureKind === null) expect(failure).toBeNull();
        else expect(failure?.kind).toBe(failureKind);

        doc.fields.title.set('After ready');
        doc.fields.headcount.increment(3);
        expect(doc.values()).toMatchObject({ title: 'After ready', headcount: 3 });
        expect(onReady).toHaveBeenCalledTimes(1);
        await closeDoc(doc);
      } finally {
        vi.useRealTimers();
      }
    });
  }
});

describe('openDoc Device_Id (Req 4.11)', () => {
  it('reuses one Device_Id across two opens of a room and an open of another room', async () => {
    const store = new MemoryLocalStore();
    const storage = fakeStorage();
    const uuid = vi.fn(() => 'device-one');

    const first = openIn(ROOM, store, storage, { uuid });
    await closeDoc(first);
    const second = openIn(ROOM, store, storage, { uuid });
    await closeDoc(second);
    const other = openIn('camp-8', store, storage, { uuid });
    await closeDoc(other);

    expect([first.deviceId, second.deviceId, other.deviceId]).toEqual(['device-one', 'device-one', 'device-one']);
    expect(uuid).toHaveBeenCalledTimes(1);
    expect(store.storedDeviceId()).toBe('device-one');
    expect(storage.data.get(DEVICE_ID_KEY)).toBe('device-one');
  });

  it("with the key missing and the store holding an id, uses a new id now and the store's id on the next open", async () => {
    const store = new MemoryLocalStore();
    await store.getOrCreateDeviceId('meta-id');
    const storage = fakeStorage();

    const first = openIn(ROOM, store, storage, { uuid: () => 'fresh-id' });
    expect(first.deviceId).toBe('fresh-id');
    await closeDoc(first);
    expect(first.deviceId).toBe('fresh-id');
    expect(storage.data.get(DEVICE_ID_KEY)).toBe('meta-id');
    expect(store.storedDeviceId()).toBe('meta-id');

    const uuid = vi.fn(() => 'unused-id');
    const next = openIn(ROOM, store, storage, { uuid });
    expect(next.deviceId).toBe('meta-id');
    expect(uuid).not.toHaveBeenCalled();
    await closeDoc(next);
  });
});

describe('openDoc restored Unsent_Count (Req 6.4)', () => {
  it('reports the restored count to onSyncStatus before onReady fires and before ready resolves', async () => {
    const store = new MemoryLocalStore();
    const restored = await earlierSession(store);
    expect(restored).toBe(2);

    const events: string[] = [];
    const doc = openIn(ROOM, store, fakeStorage({ [DEVICE_ID_KEY]: 'device-a' }));
    doc.onSyncStatus((s) => events.push(`status:${s.unsentCount}`));
    let countInOnReady: number | undefined;
    doc.onReady(() => {
      countInOnReady = doc.syncStatus().unsentCount;
      events.push('onReady');
    });
    await doc.ready;
    events.push('ready');

    const seen = events.indexOf(`status:${restored}`);
    expect(seen).toBeGreaterThanOrEqual(0);
    expect(seen).toBeLessThan(events.indexOf('onReady'));
    expect(events.indexOf('onReady')).toBeLessThan(events.indexOf('ready'));
    expect(countInOnReady).toBe(restored);
    await closeDoc(doc);
  });
});

class FakeVisibility implements VisibilitySource {
  visibilityState = 'visible';
  private readonly listeners = new Set<() => void>();
  addEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.add(listener);
  }
  removeEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.delete(listener);
  }
  dispatch(state: string): void {
    this.visibilityState = state;
    for (const listener of [...this.listeners]) listener();
  }
}

/** A store whose `flush` stays pending until the test releases it, or rejects once when asked. */
class HeldFlushStore extends MemoryLocalStore {
  private releaseFlush: (() => void) | null = null;
  holdNextFlush = false;
  rejectNextFlush = false;

  override flush(): Promise<void> {
    if (this.rejectNextFlush) {
      this.rejectNextFlush = false;
      return Promise.reject(new Error('flush failed (injected)'));
    }
    if (!this.holdNextFlush) return super.flush();
    this.holdNextFlush = false;
    return new Promise((resolve) => {
      this.releaseFlush = resolve;
    });
  }

  release(): void {
    this.releaseFlush?.();
    this.releaseFlush = null;
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('openDoc flush on close and on hidden (Req 4.12)', () => {
  it('closeDoc calls flush once and stays pending until the flush settles', async () => {
    const store = new HeldFlushStore();
    const flush = vi.spyOn(store, 'flush');
    const doc = openIn(ROOM, store, fakeStorage());
    await doc.ready;
    doc.fields.title.set('Before close');

    store.holdNextFlush = true;
    let closed = false;
    const closing = closeDoc(doc).then(() => {
      closed = true;
    });
    await settle();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(closed).toBe(false);

    store.release();
    await closing;
    expect(closed).toBe(true);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('flushes when the page turns hidden, not when it turns visible, and not after close', async () => {
    const store = new MemoryLocalStore();
    const flush = vi.spyOn(store, 'flush');
    const visibility = new FakeVisibility();
    const doc = openIn(ROOM, store, fakeStorage(), { visibility });
    await doc.ready;

    visibility.dispatch('visible');
    expect(flush).not.toHaveBeenCalled();
    visibility.dispatch('hidden');
    expect(flush).toHaveBeenCalledTimes(1);

    await closeDoc(doc);
    expect(flush).toHaveBeenCalledTimes(2);
    visibility.dispatch('hidden');
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it('a rejected flush on close still resolves closeDoc and leaves storageFailure kind save', async () => {
    const store = new HeldFlushStore();
    const doc = openIn(ROOM, store, fakeStorage());
    await doc.ready;
    store.rejectNextFlush = true;
    await expect(closeDoc(doc)).resolves.toBeUndefined();
    expect(doc.syncStatus().storageFailure?.kind).toBe('save');
  });
});

describe('openDoc edits with no serverUrl (Req 5.7)', () => {
  it('applies edits of several policies synchronously before and after ready, offline, with no network calls', async () => {
    const sockets = vi.fn();
    const fetches = vi.fn();
    vi.stubGlobal('WebSocket', sockets);
    vi.stubGlobal('fetch', fetches);
    try {
      const doc = openIn(ROOM, new MemoryLocalStore(), fakeStorage({ [DEVICE_ID_KEY]: 'device-a' }));
      const connections: string[] = [];
      doc.onSyncStatus((s) => connections.push(s.connection));
      const seen: ReturnType<typeof doc.values>[] = [];
      doc.subscribe((v) => seen.push(v));
      const latest = () => seen[seen.length - 1];
      const notThenable = (r: unknown) =>
        expect(r !== null && typeof r === 'object' && typeof (r as { then?: unknown }).then === 'function').toBe(false);

      const editAll = (label: string): void => {
        notThenable(doc.fields.title.set(label));
        expect(latest()?.title).toBe(label);

        const before = doc.values().headcount;
        notThenable(doc.fields.headcount.increment(2));
        expect(latest()?.headcount).toBe(before + 2);

        const item = doc.collection('items').create({ label });
        expect(latest()?.items[item.id]?.label).toBe(label);
        notThenable(item.fields.urgency.raise(3));
        expect(latest()?.items[item.id]?.urgency).toBe(3);
        notThenable(item.fields.tags.add('water'));
        expect(latest()?.items[item.id]?.tags.has('water')).toBe(true);
        notThenable(item.fields.notes.insert(0, 'hi'));
        expect(latest()?.items[item.id]?.notes).toBe('hi');
        notThenable(item.fields.deliveries.append('delivered'));
        expect(latest()?.items[item.id]?.deliveries.length).toBe(1);
        const claim = item.fields.courier.claim();
        notThenable(claim);
        expect(latest()?.items[item.id]?.courier).not.toBeNull();
      };

      editAll('Before ready');
      expect(doc.syncStatus().connection).toBe('offline');
      await doc.ready;
      editAll('After ready');
      expect(doc.syncStatus().connection).toBe('offline');
      await closeDoc(doc);

      expect(connections.every((c) => c === 'offline')).toBe(true);
      expect(docInternals(doc).serverUrl).toBeUndefined();
      expect(sockets).not.toHaveBeenCalled();
      expect(fetches).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
