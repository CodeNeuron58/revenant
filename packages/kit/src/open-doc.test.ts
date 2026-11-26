// Smoke tests for openDoc and closeDoc with the in-memory Local_Store and an
// injected localStorage stand-in. Task 10.2 adds the full suite.

import { describe, expect, it, vi } from 'vitest';
import { goodSchema } from '../test/fixtures/good-schema.doc';
import { MemoryLocalStore } from './memory-local-store';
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
