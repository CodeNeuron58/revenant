import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../../test/fixtures/all-policies.doc';
import { createSimServer, type SimConnection, type SimServer } from '../../test/sim-server';
import { DocEngine } from '../doc-engine';
import { createSyncStatusHub, type KitErrorEvent } from '../sync-status';
import { createUnsentTracker } from '../unsent-tracker';
import { createUpdateChannel } from '../update-channel';
import {
  createSyncSession,
  HANDSHAKE_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  raiseLastSyncAt,
  type SessionTimers,
} from './sync-session';
import { decodeMessage, encodeSyncMessage, SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE, type SyncSub } from './wire';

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
    pendingDelays: () => [...tasks.values()].map((x) => x.at - t),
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

interface Sent {
  readonly sub: SyncSub;
  readonly payload: Uint8Array;
}

/** A Replica (engine, channel, tracker, hub) with a session wired to `server`. */
function replica(server: SimServer, clock: ReturnType<typeof fakeClock>, clientId: number) {
  const engine = new DocEngine(allPolicies, {
    deviceId: `device-${clientId}`,
    clientId,
    now: clock.now,
    uuid: () => crypto.randomUUID(),
  });
  const binding = createUpdateChannel(engine);
  const tracker = createUnsentTracker(engine, { now: clock.now });
  const hub = createSyncStatusHub();
  const errors: KitErrorEvent[] = [];
  const sent: Sent[] = [];
  const net = { up: true, connects: 0, closes: 0, conn: null as SimConnection | null };

  const session = createSyncSession({
    channel: binding.channel,
    applyRemote: binding.applyRemote,
    tracker,
    hub,
    emitError: (e) => errors.push(e),
    timers: clock.timers,
    now: clock.now,
    io: {
      send(bytes) {
        const msg = decodeMessage(bytes);
        if (msg.type !== 'sync') throw new Error('session sent a non-sync frame');
        sent.push({ sub: msg.sub, payload: msg.payload });
        net.conn?.receive(bytes);
      },
      connect() {
        net.connects += 1;
        if (!net.up) {
          session.close(); // fails fast while the network is down
          return;
        }
        net.conn = server.connect();
        session.open();
      },
      close() {
        net.closes += 1;
        net.conn?.close();
        net.conn = null;
      },
    },
  });
  cleanups.push(() => {
    session.dispose();
    tracker.destroy();
    engine.destroy();
  });

  /** Delivers every queued server message until the outbox stays empty. */
  const pump = (): void => {
    while (net.conn !== null && net.conn.pendingCount() > 0) {
      for (const m of net.conn.take()) session.message(m);
    }
  };
  /** The transport saw the socket drop. */
  const drop = (): void => {
    net.conn?.close();
    net.conn = null;
    session.close();
  };
  return { engine, binding, tracker, hub, errors, sent, net, session, pump, drop };
}

function setup() {
  const clock = fakeClock();
  const server = createSimServer();
  cleanups.push(() => server.destroy());
  return { clock, server, a: replica(server, clock, 1), b: () => replica(server, clock, 2) };
}

const serverClock = (server: SimServer, clientId: number): number =>
  Y.decodeStateVector(server.stateVector()).get(clientId) ?? 0;

describe('SyncSession handshake', () => {
  it('open sets connecting and sends step 1 with the local State_Summary', () => {
    const { a } = setup();
    a.engine.fields.title.set('Camp 7');
    a.session.start();
    expect(a.hub.get().connection).toBe('connecting');
    expect(a.net.connects).toBe(1);
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]!.sub).toBe(SYNC_STEP_1);
    expect(a.sent[0]!.payload).toEqual(a.binding.channel.stateSummary());
  });

  for (const order of ['step 1 first', 'step 2 first'] as const) {
    it(`reaches online with ${order}; offline edits go in step 2 and are confirmed by the echo`, () => {
      const { a, server, clock } = setup();
      a.engine.fields.headcount.increment(3);
      a.engine.fields.zones.add('north');
      expect(a.tracker.unsentCount()).toBe(2);

      a.session.start();
      const [s1, s2, ...rest] = a.net.conn!.take();
      expect(rest).toHaveLength(0);
      const first = order === 'step 1 first' ? s1! : s2!;
      const second = order === 'step 1 first' ? s2! : s1!;

      a.session.message(first);
      expect(a.hub.get().connection).toBe('connecting');
      a.session.message(second);
      expect(a.hub.get().connection).toBe('online');
      expect(a.hub.get().lastSyncAt).toBe(clock.now());
      // Reaching online confirms nothing by itself (Req 6.6).
      expect(a.tracker.unsentCount()).toBe(2);

      const step2 = a.sent.filter((m) => m.sub === SYNC_STEP_2);
      expect(step2).toHaveLength(1);
      expect(serverClock(server, 1)).toBe(Y.decodeStateVector(a.binding.channel.stateSummary()).get(1));

      a.pump(); // the echo of our step 2
      expect(a.tracker.unsentCount()).toBe(0);
      expect(a.errors).toEqual([]);
    });
  }

  it('a sent change whose echo was lost stays pending and is confirmed by the next step 1', () => {
    const { a } = setup();
    a.session.start();
    a.pump();
    a.engine.fields.title.set('x');
    a.net.conn!.take(); // the echo is lost
    a.drop();
    expect(a.tracker.unsentCount()).toBe(1);
    a.session.online(); // reconnect now
    const [s1] = a.net.conn!.take();
    a.session.message(s1!);
    expect(a.tracker.unsentCount()).toBe(0);
  });
});

describe('SyncSession live traffic', () => {
  it('sends live edits as updates, confirms them by echo, and never sends server content back', () => {
    const { a, b: makeB, clock } = setup();
    const b = makeB();
    a.session.start();
    a.pump();
    b.session.start();
    b.pump();
    expect(a.hub.get().connection).toBe('online');
    expect(b.hub.get().connection).toBe('online');

    const sentBefore = a.sent.length;
    a.engine.fields.headcount.increment(2);
    expect(a.sent.length).toBe(sentBefore + 1);
    expect(a.sent.at(-1)!.sub).toBe(SYNC_UPDATE);
    expect(a.tracker.unsentCount()).toBe(1);
    a.pump();
    expect(a.tracker.unsentCount()).toBe(0);

    // B receives A's update from the server and does not send it back.
    const bSent = b.sent.length;
    b.pump();
    expect(b.engine.values().headcount).toBe(2);
    expect(b.sent.length).toBe(bSent);
    expect(b.tracker.unsentCount()).toBe(0);

    // Channel (CHANNEL origin) updates are sent too.
    const other = new DocEngine(allPolicies, { deviceId: 'device-99', clientId: 99, now: clock.now, uuid: () => 'u-99' });
    other.fields.title.set('via channel');
    const aSent = a.sent.length;
    a.binding.channel.applyUpdate(Y.encodeStateAsUpdate(other.ydoc));
    other.destroy();
    expect(a.engine.values().title).toBe('via channel');
    expect(a.sent.length).toBe(aSent + 1);
    expect(a.sent.at(-1)!.sub).toBe(SYNC_UPDATE);
    expect(a.errors).toEqual([]);
  });

  it('does not send edits made while closed; the next handshake step 2 carries them', () => {
    const { a, server, clock } = setup();
    a.session.start();
    a.pump();
    a.drop();
    expect(a.hub.get().connection).toBe('offline');

    const before = a.sent.length;
    a.engine.fields.headcount.increment(5);
    a.engine.fields.title.set('offline title');
    expect(a.sent.length).toBe(before);
    expect(a.tracker.unsentCount()).toBe(2);

    clock.advance(500); // first retry
    expect(a.net.connects).toBe(2);
    a.pump();
    expect(a.hub.get().connection).toBe('online');
    const step2 = a.sent.slice(before).filter((m) => m.sub === SYNC_STEP_2);
    expect(step2).toHaveLength(1);
    const probe = new Y.Doc();
    Y.applyUpdate(probe, step2[0]!.payload);
    expect(probe.getMap('rv:root').get('title')).toBe('offline title');
    probe.destroy();
    expect(serverClock(server, 1)).toBe(Y.decodeStateVector(a.binding.channel.stateSummary()).get(1));
    expect(a.tracker.unsentCount()).toBe(0);
  });
});

describe('SyncSession inbound errors', () => {
  const cases: [string, Uint8Array][] = [
    ['undecodable frame', new Uint8Array([0, 9])],
    ['unappliable update', encodeSyncMessage(SYNC_UPDATE, new Uint8Array([0xff, 0xff, 0xff]))],
    ['unappliable step 2', encodeSyncMessage(SYNC_STEP_2, new Uint8Array([1, 200, 7, 3, 0xff, 0xff]))],
    ['invalid step 1 summary', encodeSyncMessage(SYNC_STEP_1, new Uint8Array([2, 1, 5, 1, 6]))],
  ];
  for (const [name, frame] of cases) {
    it(`${name}: discarded, rejected-remote-update, values unchanged`, () => {
      const { a } = setup();
      a.engine.fields.title.set('Camp 7');
      a.session.start();
      a.pump();
      const values = a.engine.values();
      const sv = a.binding.channel.stateSummary();
      const sentBefore = a.sent.length;

      a.session.message(frame);
      expect(a.errors).toHaveLength(1);
      expect(a.errors[0]!.kind).toBe('rejected-remote-update');
      expect(a.engine.values()).toEqual(values);
      expect(a.binding.channel.stateSummary()).toEqual(sv);
      expect(a.sent.length).toBe(sentBefore);
      expect(a.hub.get().connection).toBe('online');
    });
  }

  it('a handshake step 2 that fails to apply does not reach online', () => {
    const { a } = setup();
    a.session.start();
    const [s1] = a.net.conn!.take();
    a.session.message(s1!);
    a.session.message(encodeSyncMessage(SYNC_STEP_2, new Uint8Array([0xff, 0xff, 0xff])));
    expect(a.hub.get().connection).toBe('connecting');
    expect(a.errors.map((e) => e.kind)).toEqual(['rejected-remote-update']);
  });

  it('ignores awareness and other message types silently', () => {
    const { a } = setup();
    a.session.start();
    a.pump();
    const values = a.engine.values();
    a.session.message(new Uint8Array([1, 3, 1, 2, 3]));
    a.session.message(new Uint8Array([3]));
    expect(a.errors).toEqual([]);
    expect(a.engine.values()).toEqual(values);
    expect(a.hub.get().connection).toBe('online');
  });
});

describe('SyncSession heartbeat and reconnect', () => {
  it('sends step 1 every 25 s; a reply clears the timeout', () => {
    const { a, clock } = setup();
    a.session.start();
    a.pump();
    const before = a.sent.length;
    clock.advance(HEARTBEAT_INTERVAL_MS - 1);
    expect(a.sent.length).toBe(before);
    clock.advance(1);
    expect(a.sent.length).toBe(before + 1);
    expect(a.sent.at(-1)!.sub).toBe(SYNC_STEP_1);
    a.pump(); // the server's step 2 reply
    clock.advance(HEARTBEAT_TIMEOUT_MS);
    expect(a.hub.get().connection).toBe('online');
    clock.advance(HEARTBEAT_INTERVAL_MS - HEARTBEAT_TIMEOUT_MS);
    expect(a.sent.filter((m) => m.sub === SYNC_STEP_1)).toHaveLength(3);
  });

  it('no reply within 10 s: close requested, offline, pending kept, retries at 500 ms then doubling', () => {
    const { a, clock, server } = setup();
    a.session.start();
    a.pump();
    clock.advance(HEARTBEAT_INTERVAL_MS);
    a.net.conn!.take(); // the reply is lost
    a.net.up = false;
    a.engine.fields.headcount.increment(1); // sent, but its echo is lost too
    a.net.conn!.take();
    expect(a.tracker.unsentCount()).toBe(1);

    clock.advance(HEARTBEAT_TIMEOUT_MS - 1);
    expect(a.hub.get().connection).toBe('online');
    clock.advance(1);
    expect(a.net.closes).toBe(1);
    expect(a.hub.get().connection).toBe('offline');
    expect(server.connectionCount()).toBe(0);
    expect(a.tracker.unsentCount()).toBe(1); // onDisconnect keeps pending (Req 6.9)
    expect(clock.pendingDelays()).toEqual([500]);

    clock.advance(500);
    expect(a.net.connects).toBe(2);
    expect(clock.pendingDelays()).toEqual([1000]);
    clock.advance(1000);
    expect(a.net.connects).toBe(3);
    expect(clock.pendingDelays()).toEqual([2000]);
    expect(a.hub.get().connection).toBe('offline');

    a.net.up = true;
    clock.advance(2000);
    a.pump();
    expect(a.hub.get().connection).toBe('online');
    expect(a.tracker.unsentCount()).toBe(0);
    // Backoff reset on online: the next drop retries after 500 ms again.
    a.drop();
    expect(clock.pendingDelays()).toEqual([500]);
  });

  it('browser offline closes at once; browser online cancels the backoff and connects now', () => {
    const { a, clock } = setup();
    a.session.start();
    a.pump();
    a.net.up = false;
    a.session.offline();
    expect(a.net.closes).toBe(1);
    expect(a.hub.get().connection).toBe('offline');
    clock.advance(500); // retries keep running and fail fast
    expect(a.net.connects).toBe(2);
    expect(clock.pendingDelays()).toEqual([1000]);

    a.net.up = true;
    a.session.online();
    expect(a.net.connects).toBe(3);
    expect(a.hub.get().connection).toBe('connecting');
    a.pump();
    expect(a.hub.get().connection).toBe('online');
    // The cancelled retry never fires; only the heartbeat is scheduled.
    expect(clock.pendingDelays()).toEqual([HEARTBEAT_INTERVAL_MS]);
  });

  it('dispose stops every timer and listener and closes the connection', () => {
    const { a, clock, server } = setup();
    a.session.start();
    a.pump();
    a.session.dispose();
    expect(server.connectionCount()).toBe(0);
    expect(a.hub.get().connection).toBe('offline');
    expect(clock.pendingDelays()).toEqual([]);
    const sent = a.sent.length;
    a.engine.fields.headcount.increment(1);
    a.session.open();
    a.session.online();
    clock.advance(60_000);
    expect(a.sent.length).toBe(sent);
    expect(a.net.connects).toBe(1);
  });
});

describe('raiseLastSyncAt', () => {
  it('only moves lastSyncAt forward', () => {
    const hub = createSyncStatusHub();
    raiseLastSyncAt(hub, null);
    expect(hub.get().lastSyncAt).toBeNull();
    raiseLastSyncAt(hub, 20);
    raiseLastSyncAt(hub, 10);
    expect(hub.get().lastSyncAt).toBe(20);
    raiseLastSyncAt(hub, 30);
    expect(hub.get().lastSyncAt).toBe(30);
  });
});

describe('SyncSession handshake timeout', () => {
  /** Delivers only the server's step 1 frames; its step 2 and echoes are withheld. */
  const deliverStepOneOnly = (a: ReturnType<typeof setup>['a']): void => {
    for (const m of a.net.conn!.take()) {
      const msg = decodeMessage(m);
      if (msg.type === 'sync' && msg.sub === SYNC_STEP_1) a.session.message(m);
    }
  };

  it('a socket that has not reached online by 10 s is closed and retried at 500 ms, keeping pending changes', () => {
    const { a, clock } = setup();
    a.engine.fields.headcount.increment(2);
    expect(a.tracker.unsentCount()).toBe(1);
    a.session.start();
    deliverStepOneOnly(a);
    expect(a.sent.map((m) => m.sub)).toEqual([SYNC_STEP_1, SYNC_STEP_2]);

    // Server messages that arrive meanwhile do not extend the deadline.
    clock.advance(HANDSHAKE_TIMEOUT_MS - 1);
    a.session.message(new Uint8Array([1, 0])); // an awareness frame
    expect(a.hub.get().connection).toBe('connecting');
    expect(a.net.closes).toBe(0);

    clock.advance(1);
    expect(a.net.closes).toBe(1);
    expect(a.hub.get().connection).toBe('offline');
    expect(a.tracker.unsentCount()).toBe(1);
    // Only the backoff retry is pending, at its first delay (the backoff was not reset).
    expect(clock.pendingDelays()).toEqual([500]);

    // The retry opens a new socket with its own 10 s deadline.
    clock.advance(500);
    expect(a.net.connects).toBe(2);
    a.pump();
    expect(a.hub.get().connection).toBe('online');
    expect(a.tracker.unsentCount()).toBe(0);
    expect(clock.pendingDelays()).toEqual([HEARTBEAT_INTERVAL_MS]);
  });

  it('reaching online at 9 s clears the deadline: nothing closes and no retry is scheduled', () => {
    const { a, clock } = setup();
    a.session.start();
    clock.advance(9_000);
    a.pump();
    expect(a.hub.get().connection).toBe('online');

    clock.advance(2_000);
    expect(a.hub.get().connection).toBe('online');
    expect(a.net.closes).toBe(0);
    expect(a.net.connects).toBe(1);
    expect(clock.pendingDelays()).toEqual([HEARTBEAT_INTERVAL_MS - 2_000]);
  });

  it('online() and offline() before start() do not connect, close or leave a timer', () => {
    const { a, clock } = setup();
    a.session.online();
    a.session.offline();
    a.session.online();
    expect(a.net.connects).toBe(0);
    expect(a.net.closes).toBe(0);
    expect(clock.pendingDelays()).toEqual([]);
    expect(a.hub.get().connection).toBe('offline');
    clock.advance(60_000);
    expect(a.net.connects).toBe(0);

    // start() still works, and afterwards both inputs behave as before.
    a.session.start();
    expect(a.net.connects).toBe(1);
    a.pump();
    expect(a.hub.get().connection).toBe('online');
    a.session.offline();
    expect(a.hub.get().connection).toBe('offline');
    expect(a.net.closes).toBe(1);
    a.session.online();
    expect(a.net.connects).toBe(2);
  });
});