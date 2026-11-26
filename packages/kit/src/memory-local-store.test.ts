import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import { LocalStoreError } from './local-store';
import { MemoryLocalStore } from './memory-local-store';
import { SERVER } from './origins';
import { createUnsentTracker } from './unsent-tracker';
import type { UnsentRow } from './unsent-tracker';

const ROOM = 'camp-7';
const LOADED = Symbol('test:loaded');

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function engine(deviceId: string, clientId?: number) {
  let clock = 1000;
  let ids = 0;
  const e = new DocEngine(allPolicies, {
    deviceId,
    ...(clientId === undefined ? {} : { clientId }),
    now: () => ++clock,
    uuid: () => `${deviceId}-uuid-${++ids}`,
  });
  cleanups.push(() => e.destroy());
  return e;
}

/** Saves every update of `e` to `store`, whatever its origin. Returns the pending save promises. */
function persist(e: ReturnType<typeof engine>, store: MemoryLocalStore): Promise<void>[] {
  const saves: Promise<void>[] = [];
  e.ydoc.on('update', (u: Uint8Array) => saves.push(store.saveUpdate(ROOM, u)));
  return saves;
}

/** A fresh engine with no pinned client id, holding what `store` has for ROOM. */
async function reload(store: MemoryLocalStore) {
  const loaded = await store.load(ROOM);
  const e = engine('device-a');
  for (const u of loaded.updates) Y.applyUpdate(e.ydoc, u, LOADED);
  return { engine: e, pendingRows: loaded.pendingRows };
}

function row(roomId: string, clientId: number, clocks: number[]): UnsentRow {
  return { roomId, clientId, clocks };
}

async function rejection(p: Promise<unknown>): Promise<LocalStoreError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LocalStoreError);
  return err as LocalStoreError;
}

describe('MemoryLocalStore', () => {
  it('round-trips saved updates into a fresh engine with equal values and conflicts', async () => {
    const store = new MemoryLocalStore();
    const a = engine('device-a', 1);
    const saves = persist(a, store);

    a.fields.title.set('Board A');
    a.fields.headcount.increment(2);
    a.fields.alertLevel.raise(3);
    a.fields.zones.add('north');
    a.fields.notes.insert(0, 'hello');
    a.fields.events.append({ kind: 'opened' });
    a.fields.lead.claim();
    const item = a.collection('items').create({ label: 'water' });
    item.fields.quantity.increment(5);
    item.fields.courier.claim();

    // A concurrent claim from another device, so there is a Conflict_Record to restore.
    const b = engine('device-b', 2);
    b.fields.lead.claim();
    Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc), SERVER);
    await Promise.all(saves);
    expect(a.conflicts()).toHaveLength(1);

    const { engine: fresh } = await reload(store);
    expect(fresh.values()).toEqual(a.values());
    expect(fresh.conflicts()).toEqual(a.conflicts());
  });

  it('storeFullState replaces the room updates with the one state', async () => {
    const store = new MemoryLocalStore();
    const a = engine('device-a', 1);
    const saves = persist(a, store);
    a.fields.headcount.increment(4);
    a.fields.title.set('Full');
    await Promise.all(saves);
    expect(store.stored(ROOM).updates).toHaveLength(2);

    await store.storeFullState(ROOM, Y.encodeStateAsUpdate(a.ydoc));
    expect(store.stored(ROOM).updates).toHaveLength(1);
    const { engine: fresh } = await reload(store);
    expect(fresh.values()).toEqual(a.values());
  });

  it('keeps pending rows per room and replaces them on each write', async () => {
    const store = new MemoryLocalStore();
    await store.writePendingRows('room-1', [row('room-1', 1, [2, 5]), row('room-1', 7, [1])]);
    await store.writePendingRows('room-2', [row('room-2', 3, [4])]);
    expect((await store.load('room-1')).pendingRows).toEqual([row('room-1', 1, [2, 5]), row('room-1', 7, [1])]);
    expect((await store.load('room-2')).pendingRows).toEqual([row('room-2', 3, [4])]);

    await store.writePendingRows('room-1', [row('room-1', 1, [5])]);
    expect((await store.load('room-1')).pendingRows).toEqual([row('room-1', 1, [5])]);
    expect((await store.load('room-2')).pendingRows).toEqual([row('room-2', 3, [4])]);
    expect(await store.load('empty')).toEqual({ updates: [], pendingRows: [] });
  });

  it('stores the first chosen Device_Id and keeps it over a different one', async () => {
    const store = new MemoryLocalStore();
    expect(store.storedDeviceId()).toBeNull();
    expect(await store.getOrCreateDeviceId('id-1')).toBe('id-1');
    expect(await store.getOrCreateDeviceId('id-1')).toBe('id-1');
    expect(await store.getOrCreateDeviceId('id-2')).toBe('id-1');
    expect(store.storedDeviceId()).toBe('id-1');
  });

  it('failLoad rejects load with kind load', async () => {
    const store = new MemoryLocalStore();
    await store.saveUpdate(ROOM, Uint8Array.of(0, 0));
    store.failLoad = true;
    const err = await rejection(store.load(ROOM));
    expect(err.kind).toBe('load');
    expect(err.toStorageFailure()).toEqual({ kind: 'load', message: err.message });
    store.failLoad = false;
    expect((await store.load(ROOM)).updates).toHaveLength(1);
  });

  it('failNextSaves shares one counter across the three saves and stores nothing on rejection', async () => {
    const store = new MemoryLocalStore();
    store.failNextSaves(3);
    expect((await rejection(store.saveUpdate(ROOM, Uint8Array.of(1)))).kind).toBe('save');
    expect((await rejection(store.writePendingRows(ROOM, [row(ROOM, 1, [1])]))).kind).toBe('save');
    expect((await rejection(store.storeFullState(ROOM, Uint8Array.of(2)))).kind).toBe('save');
    expect(store.stored(ROOM)).toEqual({ updates: [], pendingRows: [] });

    await store.saveUpdate(ROOM, Uint8Array.of(3));
    expect(store.stored(ROOM).updates).toEqual([Uint8Array.of(3)]);
  });

  it('unavailable rejects every method but getOrCreateDeviceId, which returns the chosen id unstored', async () => {
    const store = new MemoryLocalStore();
    store.failNextSaves(1);
    store.unavailable = true;
    const calls = [
      () => store.load(ROOM),
      () => store.saveUpdate(ROOM, Uint8Array.of(1)),
      () => store.writePendingRows(ROOM, []),
      () => store.storeFullState(ROOM, Uint8Array.of(1)),
      () => store.flush(),
      () => store.close(),
    ];
    for (const c of calls) expect((await rejection(c())).kind).toBe('unavailable');

    expect(await store.getOrCreateDeviceId('id-1')).toBe('id-1');
    expect(await store.getOrCreateDeviceId('id-1')).toBe('id-1');
    expect(store.storedDeviceId()).toBeNull();

    // Back online: the chosen id is stored, and the unconsumed failNextSaves count still applies.
    store.unavailable = false;
    expect(await store.getOrCreateDeviceId('id-2')).toBe('id-2');
    expect(store.storedDeviceId()).toBe('id-2');
    expect((await rejection(store.saveUpdate(ROOM, Uint8Array.of(1)))).kind).toBe('save');
  });

  it('reloads into a new client id while restored rows keep the old one', async () => {
    const store = new MemoryLocalStore();
    const a = engine('device-a', 1);
    const tracker = createUnsentTracker(a);
    cleanups.push(() => tracker.destroy());
    const saves = persist(a, store);
    a.fields.headcount.increment(1);
    a.fields.title.set('Before reload');
    await Promise.all(saves);
    await store.writePendingRows(ROOM, tracker.toRows(ROOM));

    const { engine: fresh, pendingRows } = await reload(store);
    expect(fresh.ydoc.clientID).not.toBe(1);
    expect(fresh.values()).toEqual(a.values());
    expect(pendingRows.length).toBeGreaterThan(0);
    expect(pendingRows.every((r) => r.clientId === 1 && r.roomId === ROOM)).toBe(true);

    const restored = createUnsentTracker(fresh);
    cleanups.push(() => restored.destroy());
    restored.fromRows(pendingRows, Y.encodeStateVector(fresh.ydoc));
    expect(restored.unsentCount()).toBe(tracker.unsentCount());
  });
});
