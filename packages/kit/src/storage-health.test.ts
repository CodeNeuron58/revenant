import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { MemoryLocalStore } from './memory-local-store';
import { LOCAL } from './origins';
import { STORAGE_RETRY_MS, createStorageHealth } from './storage-health';
import { createSyncStatusHub } from './sync-status';
import { createUnsentTracker } from './unsent-tracker';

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
