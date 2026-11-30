// Sync wiring unit tests for openDoc (task 12.13). A fake WebSocket is bridged
// synchronously to the in-memory SimServer, as in the smoke test
// (`open-doc-sync-smoke.test.ts`), and a manual clock drives every timer, so
// no handshake or open timeout fires unless a test advances to it.
//
// Coverage already in the smoke test, not repeated here:
// - "connects once after ready, ..." (line 71): one socket right after
//   `ready`, the room URL, a pre-ready edit sent in step 2, the count dropping
//   on the echo, and the first `online` snapshot still showing that edit.
// - "opens no socket without serverUrl, ..." (line 116): no socket without
//   `serverUrl` after one edit, none when closed before `ready`, TypeError on
//   a non-ws URL.
// This file adds: a load held open while edits and clock time pass, one open
// socket per doc through a reconnect, no socket without `serverUrl` across
// visibility and network events, offline edits carried by the reconnect's
// step 2, and the count holding while `online` until the echo arrives.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { goodSchema } from '../test/fixtures/good-schema.doc';
import { createSimServer, type SimConnection, type SimServer } from '../test/sim-server';
import type { LoadedRoom } from './local-store';
import { MemoryLocalStore } from './memory-local-store';
import { closeDoc, DEVICE_ID_KEY, docInternals, openDocInternal } from './open-doc';
import type { SyncStatus } from './sync-status';
import type { SessionTimers } from './sync/sync-session';
import { decodeMessage, SYNC_STEP_2, SYNC_UPDATE } from './sync/wire';
import type { NetworkEventTarget, WsConstructor, WsLike } from './sync/ws-transport';

const ROOM = 'camp-7';
const URL_BASE = 'wss://sync.example';

/** Manual clock: timers fire only when a test advances past their due time. */
function manualClock() {
  let now = 1000;
  let nextId = 1;
  const pending = new Map<number, { due: number; cb: () => void }>();
  const timers: SessionTimers = {
    setTimeout(cb, ms) {
      const id = nextId++;
      pending.set(id, { due: now + ms, cb });
      return id;
    },
    clearTimeout(handle) {
      pending.delete(handle as number);
    },
  };
  return {
    timers,
    now: () => now,
    /** Delay until the earliest pending timer, or null. */
    nextDelay(): number | null {
      let min: number | null = null;
      for (const t of pending.values()) if (min === null || t.due < min) min = t.due;
      return min === null ? null : min - now;
    },
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        let id: number | null = null;
        let best: { due: number; cb: () => void } | null = null;
        for (const [k, t] of pending) if (t.due <= end && (best === null || t.due < best.due)) [id, best] = [k, t];
        if (best === null || id === null) break;
        pending.delete(id);
        now = best.due;
        best.cb();
      }
      now = end;
    },
  };
}

function harness(server: SimServer) {
  const sockets: BridgeWs[] = [];
  /** Open (not closed) sockets seen at each constructor call, the new one included. */
  const openAtConstruct: number[] = [];

  class BridgeWs implements WsLike {
    binaryType = 'blob';
    readyState = 0;
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    conn: SimConnection | null = null;
    /** Every client → server frame sent on this socket. */
    readonly sent: Uint8Array[] = [];
    /** Client → server frames for which this returns true are lost on the way. */
    dropOutbound: (bytes: Uint8Array) => boolean = () => false;
    /** Server → client frames taken but not yet delivered. */
    held: Uint8Array[] = [];
    constructor(readonly url: string) {
      sockets.push(this);
      openAtConstruct.push(sockets.filter((s) => s.readyState !== 3).length);
    }
    accept(): void {
      this.conn = server.connect();
      this.readyState = 1;
      this.onopen?.({});
    }
    send(data: Uint8Array): void {
      this.sent.push(data.slice());
      if (!this.dropOutbound(data)) this.conn?.receive(data);
    }
    close(): void {
      this.readyState = 3;
      this.conn?.close();
    }
    /** The network drops the connection: server side gone, close event fired. */
    drop(): void {
      this.readyState = 3;
      this.conn?.close();
      this.onclose?.({ code: 1006 });
    }
    /**
     * Delivers queued server → client frames until none move. Frames for which
     * `hold` returns true are kept in `held` instead.
     */
    pump(hold: (bytes: Uint8Array) => boolean = () => false): void {
      for (let moved = true; moved; ) {
        moved = false;
        if (this.conn === null || !this.conn.isOpen) return;
        for (const bytes of this.conn.take()) {
          if (hold(bytes)) {
            this.held.push(bytes);
            continue;
          }
          moved = true;
          this.onmessage?.({ data: bytes.slice().buffer });
        }
      }
    }
    releaseHeld(): void {
      const frames = this.held;
      this.held = [];
      for (const bytes of frames) this.onmessage?.({ data: bytes.slice().buffer });
      this.pump();
    }
  }

  return { sockets, openAtConstruct, WebSocket: BridgeWs as unknown as WsConstructor };
}

function storage() {
  const data = new Map([[DEVICE_ID_KEY, 'device-a']]);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

class FakeNetwork implements NetworkEventTarget {
  private readonly listeners = { online: new Set<() => void>(), offline: new Set<() => void>() };
  addEventListener(type: 'online' | 'offline', l: () => void): void {
    this.listeners[type].add(l);
  }
  removeEventListener(type: 'online' | 'offline', l: () => void): void {
    this.listeners[type].delete(l);
  }
  fire(type: 'online' | 'offline'): void {
    for (const l of [...this.listeners[type]]) l();
  }
}

class FakeVisibility {
  visibilityState = 'visible';
  private readonly listeners = new Set<() => void>();
  addEventListener(_t: 'visibilitychange', l: () => void): void {
    this.listeners.add(l);
  }
  removeEventListener(_t: 'visibilitychange', l: () => void): void {
    this.listeners.delete(l);
  }
  hide(): void {
    this.visibilityState = 'hidden';
    for (const l of [...this.listeners]) l();
  }
}

/** A MemoryLocalStore whose `load` waits until `release()` is called. */
class GatedStore extends MemoryLocalStore {
  release!: () => void;
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve;
  });
  override async load(roomId: string): Promise<LoadedRoom> {
    await this.gate;
    return super.load(roomId);
  }
}

const isSub = (sub: number) => (bytes: Uint8Array) => {
  const m = decodeMessage(bytes);
  return m.type === 'sync' && m.sub === sub;
};

/** True when `b` holds every change `a` holds and the reverse. */
function sameState(a: Uint8Array, b: Uint8Array): boolean {
  const da = new Y.Doc();
  Y.applyUpdate(da, a);
  const before = Y.encodeStateVector(da);
  let changed = false;
  da.on('update', () => {
    changed = true;
  });
  Y.applyUpdate(da, b);
  const db = new Y.Doc();
  Y.applyUpdate(db, b);
  const after = Y.encodeStateVector(db);
  const equalSv = before.length === after.length && before.every((v, i) => v === after[i]);
  da.destroy();
  db.destroy();
  return !changed && equalSv;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('openDoc sync wiring', () => {
  it('constructs no WebSocket while the load is held open, one right after ready, and one open socket per doc through a reconnect (Req 4.1, 5.1)', async () => {
    const server = createSimServer();
    const h = harness(server);
    const clock = manualClock();
    const net = new FakeNetwork();
    const store = new GatedStore();
    const doc = openDocInternal(
      goodSchema,
      { roomId: ROOM, serverUrl: URL_BASE },
      { store, deviceIdStorage: storage(), visibility: null, timers: clock.timers, now: clock.now, WebSocket: h.WebSocket, networkEvents: net },
    );

    doc.fields.title.set('While loading');
    doc.fields.headcount.increment(2);
    doc.collection('items').create({ label: 'Water' });
    clock.advance(60_000); // past every backoff (30 s cap) and timeout (10 s)
    net.fire('online');
    await settle();
    expect(h.sockets).toHaveLength(0);
    expect(doc.syncStatus().connection).toBe('offline');

    store.release();
    await doc.ready;
    await Promise.resolve();
    expect(h.sockets).toHaveLength(1);

    const ws1 = h.sockets[0]!;
    ws1.accept();
    ws1.pump();
    expect(doc.syncStatus().connection).toBe('online');

    ws1.drop();
    expect(doc.syncStatus().connection).toBe('offline');
    const delay = clock.nextDelay();
    expect(delay).not.toBeNull();
    expect(delay!).toBeLessThanOrEqual(1000);
    clock.advance(delay!);
    expect(h.sockets).toHaveLength(2);
    h.sockets[1]!.accept();
    h.sockets[1]!.pump();
    expect(doc.syncStatus().connection).toBe('online');

    expect(h.openAtConstruct).toEqual([1, 1]);
    await closeDoc(doc);
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets.every((s) => s.readyState === 3)).toBe(true);
    server.destroy();
  });

  it('never constructs a WebSocket without serverUrl, through edits, a hidden page, network events and close (Req 5.7)', async () => {
    let constructed = 0;
    const Counting = class {
      constructor() {
        constructed += 1;
        throw new Error('no socket expected');
      }
    } as unknown as WsConstructor;
    const clock = manualClock();
    const net = new FakeNetwork();
    const vis = new FakeVisibility();
    const doc = openDocInternal(
      goodSchema,
      { roomId: ROOM },
      { store: new MemoryLocalStore(), deviceIdStorage: storage(), visibility: vis, timers: clock.timers, now: clock.now, WebSocket: Counting, networkEvents: net },
    );
    const connections: SyncStatus['connection'][] = [doc.syncStatus().connection];
    doc.onSyncStatus((s) => connections.push(s.connection));

    doc.fields.title.set('Local');
    doc.fields.headcount.increment(4);
    await doc.ready;
    const item = doc.collection('items').create({ label: 'Rice' });
    item.fields.urgency.raise(2);
    item.fields.quantity.increment(5);
    item.fields.notes.insert(0, 'bags');
    item.fields.tags.add('food');
    item.fields.deliveries.append({ by: 'a' });
    item.fields.courier.claim();
    vis.hide();
    net.fire('offline');
    net.fire('online');
    clock.advance(60_000);
    await settle();

    expect(docInternals(doc).session).toBeNull();
    expect(doc.syncStatus().connection).toBe('offline');
    await closeDoc(doc);
    expect(constructed).toBe(0);
    expect(connections.every((c) => c === 'offline')).toBe(true);
  });

  it('counts offline edits and sends them in the step 2 after the backoff reconnect (Req 6.5)', async () => {
    const server = createSimServer();
    const h = harness(server);
    const clock = manualClock();
    const doc = openDocInternal(
      goodSchema,
      { roomId: ROOM, serverUrl: URL_BASE },
      { store: new MemoryLocalStore(), deviceIdStorage: storage(), visibility: null, timers: clock.timers, now: clock.now, WebSocket: h.WebSocket, networkEvents: null },
    );
    await doc.ready;
    await Promise.resolve();
    const ws1 = h.sockets[0]!;
    ws1.accept();
    ws1.pump();
    expect(doc.syncStatus().connection).toBe('online');
    expect(doc.syncStatus().unsentCount).toBe(0);

    ws1.drop();
    const serverBefore = server.encodeState();
    const sentOnDead = ws1.sent.length;
    doc.fields.title.set('Offline 1');
    doc.fields.headcount.increment(1);
    doc.fields.headcount.increment(2);
    expect(doc.syncStatus().unsentCount).toBe(3);
    expect(ws1.sent).toHaveLength(sentOnDead);

    clock.advance(clock.nextDelay()!);
    const ws2 = h.sockets[1]!;
    ws2.accept();
    ws2.pump();

    const stepTwos = ws2.sent.filter(isSub(SYNC_STEP_2));
    expect(stepTwos).toHaveLength(1);
    const msg = decodeMessage(stepTwos[0]!);
    if (msg.type !== 'sync') throw new Error('step 2 did not decode');
    const copy = new Y.Doc();
    Y.applyUpdate(copy, serverBefore);
    Y.applyUpdate(copy, msg.payload);
    const client = doc.channel.exportUpdates();
    expect(sameState(Y.encodeStateAsUpdate(copy), client)).toBe(true);
    copy.destroy();

    expect(doc.syncStatus().connection).toBe('online');
    expect(doc.syncStatus().unsentCount).toBe(0);
    expect(sameState(server.encodeState(), doc.channel.exportUpdates())).toBe(true);
    await closeDoc(doc);
    server.destroy();
  });


  it('shows online with the count unchanged while the echo of the step 2 is withheld, and drops it to 0 on the echo (Req 6.6)', async () => {
    const server = createSimServer();
    const h = harness(server);
    const clock = manualClock();
    const doc = openDocInternal(
      goodSchema,
      { roomId: ROOM, serverUrl: URL_BASE },
      { store: new MemoryLocalStore(), deviceIdStorage: storage(), visibility: null, timers: clock.timers, now: clock.now, WebSocket: h.WebSocket, networkEvents: null },
    );
    await doc.ready;
    await Promise.resolve();
    const ws1 = h.sockets[0]!;
    ws1.accept();
    ws1.pump();
    ws1.drop();
    doc.fields.title.set('Offline');
    doc.fields.headcount.increment(1);
    const N = 2;
    expect(doc.syncStatus().unsentCount).toBe(N);

    const snapshots: Snapshot[] = [];
    doc.onSyncStatus((s) => snapshots.push({ connection: s.connection, unsent: s.unsentCount }));
    clock.advance(clock.nextDelay()!);
    const ws2 = h.sockets[1]!;
    ws2.accept();
    ws2.pump(isSub(SYNC_UPDATE)); // server step 1 and step 2 delivered, echo held
    expect(ws2.held).toHaveLength(1);
    expect(doc.syncStatus().connection).toBe('online');
    expect(doc.syncStatus().unsentCount).toBe(N);

    ws2.releaseHeld();
    expect(doc.syncStatus().unsentCount).toBe(0);
    expectNoEarlyDrop(snapshots, N);
    expect(snapshots.at(-1)).toEqual({ connection: 'online', unsent: 0 });
    await closeDoc(doc);
    server.destroy();
  });

  it('keeps the count through a disconnect while unconfirmed and through a second online without echo (Req 6.6)', async () => {
    const server = createSimServer();
    const h = harness(server);
    const clock = manualClock();
    const doc = openDocInternal(
      goodSchema,
      { roomId: ROOM, serverUrl: URL_BASE },
      { store: new MemoryLocalStore(), deviceIdStorage: storage(), visibility: null, timers: clock.timers, now: clock.now, WebSocket: h.WebSocket, networkEvents: null },
    );
    doc.fields.title.set('One');
    doc.fields.headcount.increment(1);
    doc.fields.headcount.increment(1);
    const N = 3;
    const snapshots: Snapshot[] = [];
    doc.onSyncStatus((s) => snapshots.push({ connection: s.connection, unsent: s.unsentCount }));
    await doc.ready;
    await Promise.resolve();

    // Connection 1: our step 2 is lost on the way; the server's step 1 and
    // step 2 arrive, so the session is online with nothing confirmed.
    const ws1 = h.sockets[0]!;
    ws1.dropOutbound = isSub(SYNC_STEP_2);
    ws1.accept();
    ws1.pump();
    expect(ws1.sent.some(isSub(SYNC_STEP_2))).toBe(true);
    expect(doc.syncStatus().connection).toBe('online');
    expect(doc.syncStatus().unsentCount).toBe(N);

    ws1.drop();
    expect(doc.syncStatus().connection).toBe('offline');
    expect(doc.syncStatus().unsentCount).toBe(N);

    // Connection 2: the step 2 reaches the server, the echo is held.
    clock.advance(clock.nextDelay()!);
    const ws2 = h.sockets[1]!;
    ws2.accept();
    ws2.pump(isSub(SYNC_UPDATE));
    expect(ws2.held.length).toBeGreaterThan(0);
    expect(doc.syncStatus().connection).toBe('online');
    expect(doc.syncStatus().unsentCount).toBe(N);

    ws2.releaseHeld();
    expect(doc.syncStatus().unsentCount).toBe(0);
    expect(snapshots.filter((s) => s.connection === 'online' && s.unsent === N).length).toBeGreaterThanOrEqual(2);
    expectNoEarlyDrop(snapshots, N);
    await closeDoc(doc);
    server.destroy();
  });
});

type Snapshot = { connection: SyncStatus['connection']; unsent: number };

/** Every snapshot before the first one at 0 shows the full count N. */
function expectNoEarlyDrop(snapshots: Snapshot[], n: number): void {
  const firstZero = snapshots.findIndex((s) => s.unsent === 0);
  expect(firstZero).toBeGreaterThan(0);
  const before = snapshots.slice(0, firstZero);
  expect(before.some((s) => s.connection === 'online')).toBe(true);
  expect(before.every((s) => s.unsent === n)).toBe(true);
}
