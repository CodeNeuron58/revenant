// Smoke test for the sync wiring in openDoc (task 12.12). The full suite is
// `open-doc-sync.test.ts` (task 12.13). A fake WebSocket is bridged
// synchronously to the in-memory SimServer; timers never fire by themselves.

import { describe, expect, it, vi } from 'vitest';
import { goodSchema } from '../test/fixtures/good-schema.doc';
import { createSimServer, type SimConnection, type SimServer } from '../test/sim-server';
import { MemoryLocalStore } from './memory-local-store';
import { closeDoc, DEVICE_ID_KEY, docInternals, openDocInternal } from './open-doc';
import type { SessionTimers } from './sync/sync-session';
import type { WsConstructor, WsLike } from './sync/ws-transport';

const ROOM = 'camp-7';
const URL_BASE = 'wss://sync.example';

function harness(server: SimServer) {
  const sockets: BridgeWs[] = [];
  const log: string[] = [];

  class BridgeWs implements WsLike {
    binaryType = 'blob';
    readyState = 0;
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    conn: SimConnection | null = null;
    constructor(readonly url: string) {
      sockets.push(this);
    }
    /** Test side: the socket opens and connects to the server. */
    accept(): void {
      this.conn = server.connect();
      this.readyState = 1;
      this.onopen?.({});
    }
    send(data: Uint8Array): void {
      this.conn?.receive(data);
    }
    close(): void {
      log.push('socket-close');
      this.readyState = 3;
      this.conn?.close();
    }
  }

  /** Delivers queued server → client frames until nothing is left. */
  const pump = (): void => {
    for (let moved = true; moved; ) {
      moved = false;
      for (const ws of sockets) {
        if (ws.conn === null || !ws.conn.isOpen) continue;
        for (const bytes of ws.conn.take()) {
          moved = true;
          ws.onmessage?.({ data: bytes.slice().buffer });
        }
      }
    }
  };

  const timers: SessionTimers = { setTimeout: () => ({}), clearTimeout: () => {} };
  return { sockets, log, pump, timers, WebSocket: BridgeWs as unknown as WsConstructor };
}

function storage() {
  const data = new Map([[DEVICE_ID_KEY, 'device-a']]);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe('openDoc sync wiring (smoke)', () => {
  it('connects once after ready, sends a pre-ready edit in step 2, and drops the count only on the echo', async () => {
    const server = createSimServer();
    const h = harness(server);
    const store = new MemoryLocalStore();
    const doc = openDocInternal(
      goodSchema,
      { roomId: ROOM, serverUrl: URL_BASE },
      { store, deviceIdStorage: storage(), visibility: null, timers: h.timers, now: () => 5000, WebSocket: h.WebSocket, networkEvents: null },
    );
    doc.fields.title.set('Offline edit');
    expect(doc.syncStatus().unsentCount).toBe(1);
    expect(h.sockets).toHaveLength(0);

    await doc.ready;
    await Promise.resolve();
    expect(h.sockets).toHaveLength(1);
    expect(h.sockets[0]!.url).toBe(`${URL_BASE}/${ROOM}`);
    expect(doc.syncStatus().connection).toBe('connecting');

    const counts: number[] = [];
    doc.onSyncStatus((s) => {
      if (s.connection === 'online') counts.push(s.unsentCount);
    });
    h.sockets[0]!.accept();
    h.pump();
    expect(doc.syncStatus().connection).toBe('online');
    expect(doc.syncStatus().unsentCount).toBe(0);
    expect(doc.syncStatus().lastSyncAt).toBe(5000);
    // The first `online` status still showed the unconfirmed edit (Req 6.6).
    expect(counts[0]).toBe(1);
    expect(docInternals(doc).session).not.toBeNull();

    const flush = vi.spyOn(store, 'flush').mockImplementation(async () => {
      h.log.push('flush');
    });
    await closeDoc(doc);
    expect(flush).toHaveBeenCalled();
    expect(h.log).toEqual(['flush', 'socket-close']);
    expect(h.sockets).toHaveLength(1);
    server.destroy();
  });

  it('opens no socket without serverUrl, or when closed before ready; rejects a non-ws serverUrl', async () => {
    const server = createSimServer();
    const h = harness(server);
    const base = { deviceIdStorage: storage(), visibility: null, timers: h.timers, WebSocket: h.WebSocket, networkEvents: null };

    const plain = openDocInternal(goodSchema, { roomId: ROOM }, { ...base, store: new MemoryLocalStore() });
    plain.fields.title.set('Local only');
    await plain.ready;
    await Promise.resolve();
    expect(docInternals(plain).session).toBeNull();
    expect(plain.syncStatus().connection).toBe('offline');

    const early = openDocInternal(goodSchema, { roomId: ROOM, serverUrl: URL_BASE }, { ...base, store: new MemoryLocalStore() });
    await closeDoc(early);
    await Promise.resolve();
    expect(h.sockets).toHaveLength(0);
    await closeDoc(plain);
    expect(h.sockets).toHaveLength(0);

    expect(() =>
      openDocInternal(goodSchema, { roomId: ROOM, serverUrl: 'https://sync.example' }, { ...base, store: new MemoryLocalStore() }),
    ).toThrow(TypeError);
    server.destroy();
  });
});
