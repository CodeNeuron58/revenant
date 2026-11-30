import { afterEach, describe, expect, it } from 'vitest';
import { allPolicies } from '../../test/fixtures/all-policies.doc';
import { createSimServer, type SimConnection } from '../../test/sim-server';
import { DocEngine } from '../doc-engine';
import { createSyncStatusHub } from '../sync-status';
import { createUnsentTracker } from '../unsent-tracker';
import { createUpdateChannel } from '../update-channel';
import { createSyncSession, type SessionTimers, type SyncSession } from './sync-session';
import { createWsTransport, OPEN_TIMEOUT_MS, type NetworkEventTarget, type WsLike } from './ws-transport';

class FakeWs implements WsLike {
  static made: FakeWs[] = [];
  binaryType = 'blob';
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: Uint8Array[] = [];
  closed = false;
  constructor(readonly url: string) {
    FakeWs.made.push(this);
  }
  send(data: Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

function manualTimers() {
  let now = 0;
  const pending = new Map<number, { at: number; cb: () => void }>();
  let next = 1;
  const timers: SessionTimers = {
    setTimeout(cb, ms) {
      pending.set(next, { at: now + ms, cb });
      return next++;
    },
    clearTimeout(h) {
      pending.delete(h as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...pending]) {
      if (t.at <= now) {
        pending.delete(id);
        t.cb();
      }
    }
  };
  return { timers, advance };
}

function recordingSession() {
  const calls: string[] = [];
  const messages: Uint8Array[] = [];
  const session: SyncSession = {
    start: () => calls.push('start'),
    open: () => calls.push('open'),
    message: (b) => {
      calls.push('message');
      messages.push(new Uint8Array(b));
    },
    close: () => calls.push('close'),
    online: () => calls.push('online'),
    offline: () => calls.push('offline'),
    dispose: () => calls.push('dispose'),
  };
  return { session, calls, messages };
}

function setup() {
  FakeWs.made = [];
  const { timers, advance } = manualTimers();
  const t = createWsTransport({
    serverUrl: 'wss://sync.example/',
    roomId: 'camp 7',
    WebSocket: FakeWs,
    timers,
    events: null,
  });
  const s = recordingSession();
  t.attach(s.session);
  return { t, advance, ...s };
}

describe('ws-transport', () => {
  it('connect() opens one socket at the room URL with binaryType arraybuffer', () => {
    const { t } = setup();
    t.io.connect();
    expect(FakeWs.made).toHaveLength(1);
    expect(FakeWs.made[0]!.url).toBe('wss://sync.example/camp%207');
    expect(FakeWs.made[0]!.binaryType).toBe('arraybuffer');
  });

  it('rejects a non-ws URL at creation', () => {
    expect(() => createWsTransport({ serverUrl: 'https://x', roomId: 'r', events: null })).toThrow(TypeError);
  });

  it('forwards open, binary messages and one close for error then close', () => {
    const { t, calls, messages } = setup();
    t.io.connect();
    const ws = FakeWs.made[0]!;
    ws.readyState = 1;
    ws.onopen?.({});
    ws.onmessage?.({ data: new Uint8Array([0, 1, 2]).buffer });
    ws.onmessage?.({ data: 'text frame' });
    ws.onerror?.({});
    ws.onclose?.({});
    expect(calls).toEqual(['open', 'message', 'close']);
    expect([...messages[0]!]).toEqual([0, 1, 2]);
  });

  it('closes and reports once when the socket has not opened within 10 s', () => {
    const { t, calls, advance } = setup();
    t.io.connect();
    advance(OPEN_TIMEOUT_MS - 1);
    expect(calls).toEqual([]);
    advance(1);
    expect(FakeWs.made[0]!.closed).toBe(true);
    FakeWs.made[0]!.onclose?.({});
    expect(calls).toEqual(['close']);
  });
});

// ---------------------------------------------------------------------------
// Transport + real SyncSession (task 12.11). One fake clock drives both the
// session's timers (backoff, handshake, heartbeat) and the transport's open
// timer. Fake sockets can be bridged to the in-memory sim server so the
// handshake reaches `online`.

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** Deterministic timers: tasks run in due-time order (ties by creation) on `advance`. */
function fakeClock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const tasks = new Map<number, { at: number; cb: () => void }>();
  const timers: SessionTimers = {
    setTimeout(cb, ms) {
      seq += 1;
      tasks.set(seq, { at: t + ms, cb });
      return seq;
    },
    clearTimeout(h) {
      tasks.delete(h as number);
    },
  };
  return {
    timers,
    now: () => t,
    pendingDelays: () => [...tasks.values()].map((x) => x.at - t).sort((a, b) => a - b),
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        let next: [number, { at: number; cb: () => void }] | undefined;
        for (const e of tasks) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at)) next = e;
        if (next === undefined) break;
        tasks.delete(next[0]);
        t = next[1].at;
        next[1].cb();
      }
      t = end;
    },
  };
}

/** A browser-like target for `online` / `offline`. */
function fakeNetworkEvents() {
  const listeners = { online: new Set<() => void>(), offline: new Set<() => void>() };
  const target: NetworkEventTarget = {
    addEventListener: (type, l) => listeners[type].add(l),
    removeEventListener: (type, l) => listeners[type].delete(l),
  };
  return { target, dispatch: (type: 'online' | 'offline') => [...listeners[type]].forEach((l) => l()) };
}

function rig() {
  const clock = fakeClock();
  const server = createSimServer();
  const net = fakeNetworkEvents();
  const sockets: NetSocket[] = [];
  /** Sockets that were still alive when a new one was created (Req 5.1 violations). */
  const overlaps: number[] = [];

  class NetSocket implements WsLike {
    binaryType = 'blob';
    readyState = 0;
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    readonly createdAt = clock.now();
    sent: Uint8Array[] = [];
    closeCalls = 0;
    private conn: SimConnection | null = null;
    constructor(readonly url: string) {
      const alive = sockets.filter((s) => s.alive).length;
      if (alive > 0) overlaps.push(alive);
      sockets.push(this);
    }
    get alive() {
      return this.readyState < 2;
    }
    send(data: Uint8Array) {
      this.sent.push(data);
      this.conn?.receive(data);
    }
    close() {
      this.closeCalls += 1;
      this.readyState = 3;
      this.conn?.close();
      this.conn = null;
    }
    /** The network accepts the socket: it opens and the handshake runs against the sim server. */
    accept() {
      this.readyState = 1;
      this.conn = server.connect();
      this.onopen?.({});
      this.pump();
    }
    /** Delivers every queued server message as an ArrayBuffer until none is left. */
    pump() {
      while (this.conn && this.conn.pendingCount() > 0) {
        for (const m of this.conn.take()) this.onmessage?.({ data: m.slice().buffer });
      }
    }
    /** The network kills the socket: fires `error`, `close` or both. */
    fail(...kinds: ('error' | 'close')[]) {
      this.readyState = 3;
      this.conn?.close();
      this.conn = null;
      for (const k of kinds) (k === 'error' ? this.onerror : this.onclose)?.({});
    }
  }

  const engine = new DocEngine(allPolicies, {
    deviceId: 'device-1',
    clientId: 1,
    now: clock.now,
    uuid: () => crypto.randomUUID(),
  });
  const binding = createUpdateChannel(engine);
  const tracker = createUnsentTracker(engine, { now: clock.now });
  const hub = createSyncStatusHub();
  const transport = createWsTransport({
    serverUrl: 'wss://sync.example/',
    roomId: 'camp-7',
    WebSocket: NetSocket,
    timers: clock.timers,
    events: net.target,
  });
  const session = createSyncSession({
    channel: binding.channel,
    applyRemote: binding.applyRemote,
    tracker,
    hub,
    emitError: () => {},
    io: transport.io,
    timers: clock.timers,
    now: clock.now,
  });
  transport.attach(session);
  const dispose = () => {
    session.dispose();
    transport.dispose();
  };
  cleanups.push(() => {
    dispose();
    server.destroy();
  });
  const latest = () => sockets[sockets.length - 1]!;
  const connection = () => hub.get().connection;
  return { clock, net, sockets, overlaps, session, dispose, latest, connection };
}

describe('ws-transport with the real session', () => {
  it('opens one socket per doc through handshakes, reconnects and browser events (Req 5.1)', () => {
    const r = rig();
    r.session.start();
    expect(r.sockets).toHaveLength(1);
    expect(r.latest().url).toBe('wss://sync.example/camp-7');
    expect(r.latest().binaryType).toBe('arraybuffer');
    expect(r.connection()).toBe('connecting');

    r.latest().accept();
    expect(r.connection()).toBe('online');
    r.net.dispatch('online'); // already open: no second socket
    expect(r.sockets).toHaveLength(1);

    r.latest().fail('close');
    r.clock.advance(500);
    expect(r.sockets).toHaveLength(2);
    r.latest().accept();
    expect(r.connection()).toBe('online');

    r.net.dispatch('offline');
    expect(r.sockets[1]!.closeCalls).toBe(1);
    r.net.dispatch('online');
    expect(r.sockets).toHaveLength(3);
    r.net.dispatch('online'); // attempt in progress: no second socket
    expect(r.sockets).toHaveLength(3);
    r.latest().accept();
    expect(r.connection()).toBe('online');

    r.dispose();
    expect(r.latest().closeCalls).toBe(1);
    r.net.dispatch('online');
    r.clock.advance(120_000);
    expect(r.sockets).toHaveLength(3);
    expect(r.sockets.every((s) => !s.alive)).toBe(true);
    expect(r.overlaps).toEqual([]);
  });

  it('reports offline at once when the socket closes while online (Req 5.5)', () => {
    const r = rig();
    r.session.start();
    r.latest().accept();
    expect(r.connection()).toBe('online');
    r.latest().fail('close');
    expect(r.connection()).toBe('offline'); // no clock advance
    expect(r.clock.pendingDelays()).toEqual([500]);
  });

  it('reports offline at once when the socket errors while online (Req 5.5)', () => {
    const r = rig();
    r.session.start();
    r.latest().accept();
    r.latest().fail('error');
    expect(r.connection()).toBe('offline');
    expect(r.clock.pendingDelays()).toEqual([500]);
  });

  it('reports error followed by close once: one reconnect timer, one new socket (Req 5.5)', () => {
    const r = rig();
    r.session.start();
    r.latest().accept();
    r.latest().fail('error', 'close');
    expect(r.connection()).toBe('offline');
    expect(r.clock.pendingDelays()).toEqual([500]);
    r.clock.advance(500);
    expect(r.sockets).toHaveLength(2);
    // Had the close been reported twice, the backoff would have advanced to 1000.
    r.latest().fail('close');
    expect(r.clock.pendingDelays()).toEqual([1000]);
  });

  it('reports offline at once when the socket fails while connecting (Req 5.5)', () => {
    const r = rig();
    r.session.start();
    expect(r.connection()).toBe('connecting');
    r.latest().fail('error', 'close');
    expect(r.connection()).toBe('offline');
    expect(r.clock.pendingDelays()).toEqual([500]);
  });

  it('spaces immediate-failure retries by the session backoff and restarts at 500 after online (Req 5.5)', () => {
    // Variant: every socket fails at once with `error` (no open timeout involved).
    const r = rig();
    r.session.start();
    const expected = [500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000];
    for (const gap of expected) {
      const before = r.sockets.length;
      r.latest().fail('error');
      r.clock.advance(gap - 1);
      expect(r.sockets).toHaveLength(before);
      expect(r.connection()).toBe('offline');
      r.clock.advance(1);
      expect(r.sockets).toHaveLength(before + 1);
    }
    const gaps = r.sockets.slice(1).map((s, i) => s.createdAt - r.sockets[i]!.createdAt);
    expect(gaps).toEqual(expected);

    r.latest().accept();
    expect(r.connection()).toBe('online');
    const before = r.sockets.length;
    r.latest().fail('close');
    r.clock.advance(499);
    expect(r.sockets).toHaveLength(before);
    r.clock.advance(1);
    expect(r.sockets).toHaveLength(before + 1);
    expect(r.overlaps).toEqual([]);
  });

  it('closes a socket that never opens at 10 s and retries through the backoff', () => {
    const r = rig();
    r.session.start();
    r.clock.advance(OPEN_TIMEOUT_MS - 1);
    expect(r.latest().alive).toBe(true);
    expect(r.connection()).toBe('connecting');
    r.clock.advance(1);
    expect(r.sockets[0]!.closeCalls).toBe(1);
    expect(r.connection()).toBe('offline');
    expect(r.clock.pendingDelays()).toEqual([500]);
    r.clock.advance(500);
    expect(r.sockets).toHaveLength(2);
    // The second never opens either: 10 s open timeout, then the next backoff step.
    r.clock.advance(OPEN_TIMEOUT_MS);
    expect(r.sockets[1]!.closeCalls).toBe(1);
    expect(r.clock.pendingDelays()).toEqual([1000]);
    r.clock.advance(1000);
    expect(r.sockets).toHaveLength(3);
    expect(r.overlaps).toEqual([]);
  });

  it('connects at once on a browser online event and cancels the pending retry (Req 5.6)', () => {
    const r = rig();
    r.session.start();
    for (let i = 0; i < 5; i += 1) {
      r.latest().fail('error');
      r.clock.advance(Math.min(...r.clock.pendingDelays()));
    }
    r.latest().fail('error');
    expect(r.clock.pendingDelays()).toEqual([16_000]);
    const before = r.sockets.length;

    r.net.dispatch('online');
    expect(r.sockets).toHaveLength(before + 1); // no clock advance
    expect(r.connection()).toBe('connecting');
    expect(r.clock.pendingDelays()).toEqual([OPEN_TIMEOUT_MS]); // only the open timer
    r.latest().accept();
    expect(r.connection()).toBe('online');
    r.clock.advance(20_000); // past the cancelled 16 s retry, before the first heartbeat
    expect(r.sockets).toHaveLength(before + 1);
    expect(r.overlaps).toEqual([]);
  });

  it('closes the socket at once and reports offline on a browser offline event (Req 5.5)', () => {
    const r = rig();
    r.session.start();
    r.latest().accept();
    r.net.dispatch('offline');
    expect(r.latest().closeCalls).toBe(1);
    expect(r.connection()).toBe('offline');
  });

  it('ignores browser online and offline events before start()', () => {
    const r = rig();
    r.net.dispatch('online');
    r.net.dispatch('offline');
    expect(r.sockets).toHaveLength(0);
    expect(r.connection()).toBe('offline');
    expect(r.clock.pendingDelays()).toEqual([]);
  });
});
