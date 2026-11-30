// Property tests for the SyncSession, run against the simulated stock server
// (`test/sim-server.ts`). Every `fc.assert` passes a fixed seed so a failure
// replays with the same inputs.
//
// `fakeClock` is copied from `sync-session.test.ts`. The edit generators are
// copied from `update-channel.props.test.ts` (importing a test file would
// register its tests here too).

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../../test/fixtures/all-policies.doc';
import { createSimServer, type SimConnection } from '../../test/sim-server';
import { DocEngine } from '../doc-engine';
import { createSyncStatusHub, type KitErrorEvent } from '../sync-status';
import { createUnsentTracker } from '../unsent-tracker';
import { createUpdateChannel } from '../update-channel';
import { createSyncSession, type SessionTimers } from './sync-session';
import { decodeMessage, encodeSyncMessage, SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE, type SyncSub } from './wire';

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

function newEngine(deviceId: string, clientId: number, now: () => number) {
  let ids = 0;
  return new DocEngine(allPolicies, { deviceId, clientId, now, uuid: () => `${deviceId}-uuid-${++ids}` });
}
type Engine = ReturnType<typeof newEngine>;

// ---------------------------------------------------------------------------
// Valid edits (copied from update-channel.props.test.ts)
// ---------------------------------------------------------------------------

const textArb = fc.string({ maxLength: 8 });
const smallIntArb = fc.integer({ min: -1000, max: 1000 });
const zoneArb = fc.constantFrom('north', 'south', 'east');

const rootEditArb = fc.oneof(
  fc.record({ k: fc.constant('title' as const), v: textArb }),
  fc.record({ k: fc.constant('headcount' as const), n: smallIntArb }),
  fc.record({ k: fc.constant('alertLevel' as const), n: fc.nat(10) }),
  fc.record({ k: fc.constant('zoneAdd' as const), m: zoneArb }),
  fc.record({ k: fc.constant('zoneRemove' as const), m: zoneArb }),
  fc.record({ k: fc.constant('notesInsert' as const), at: fc.nat(), s: textArb }),
  fc.record({ k: fc.constant('notesDelete' as const), at: fc.nat(), len: fc.nat() }),
  fc.record({ k: fc.constant('notesReplace' as const), s: textArb }),
  fc.record({ k: fc.constant('event' as const), kind: textArb }),
  fc.record({ k: fc.constant('claimLead' as const) }),
);

const recordEditArb = fc.oneof(
  fc.record({ k: fc.constant('label' as const), v: textArb }),
  fc.record({ k: fc.constant('quantity' as const), n: smallIntArb }),
  fc.record({ k: fc.constant('urgency' as const), n: fc.nat(3) }),
  fc.record({ k: fc.constant('done' as const), b: fc.boolean() }),
  fc.record({ k: fc.constant('tagAdd' as const), m: zoneArb }),
  fc.record({ k: fc.constant('tagRemove' as const), m: zoneArb }),
  fc.record({ k: fc.constant('notesInsert' as const), at: fc.nat(), s: textArb }),
  fc.record({ k: fc.constant('notesDelete' as const), at: fc.nat(), len: fc.nat() }),
  fc.record({ k: fc.constant('notesReplace' as const), s: textArb }),
  fc.record({ k: fc.constant('delivery' as const), qty: fc.nat(50), note: textArb }),
  fc.record({ k: fc.constant('courier' as const) }),
);

const editArb = fc.oneof(
  { arbitrary: rootEditArb, weight: 3 },
  {
    arbitrary: fc.record({
      k: fc.constant('create' as const),
      label: fc.option(textArb, { nil: undefined }),
      quantity: fc.option(smallIntArb, { nil: undefined }),
    }),
    weight: 1,
  },
  { arbitrary: fc.record({ k: fc.constant('rec' as const), r: fc.nat(), e: recordEditArb }), weight: 2 },
);
type Edit = typeof editArb extends fc.Arbitrary<infer T> ? T : never;
type RootEdit = typeof rootEditArb extends fc.Arbitrary<infer T> ? T : never;
type RecordEdit = typeof recordEditArb extends fc.Arbitrary<infer T> ? T : never;

function applyRootEdit(engine: Engine, e: RootEdit): void {
  const h = engine.fields;
  const notesLen = engine.values().notes.length;
  switch (e.k) {
    case 'title':
      return h.title.set(e.v);
    case 'headcount':
      return h.headcount.increment(e.n);
    case 'alertLevel':
      return h.alertLevel.raise(e.n);
    case 'zoneAdd':
      return h.zones.add(e.m);
    case 'zoneRemove':
      return h.zones.remove(e.m);
    case 'notesInsert':
      return h.notes.insert(e.at % (notesLen + 1), e.s);
    case 'notesDelete': {
      const at = e.at % (notesLen + 1);
      return h.notes.delete(at, e.len % (notesLen - at + 1));
    }
    case 'notesReplace':
      return h.notes.replace(e.s);
    case 'event':
      return h.events.append({ kind: e.kind });
    case 'claimLead':
      return void h.lead.claim();
  }
}

function applyRecordEdit(engine: Engine, id: string, e: RecordEdit): void {
  const record = engine.collection('items').get(id);
  if (record === undefined) throw new Error(`test setup: record ${id} is missing`);
  const h = record.fields;
  const notesLen = engine.values().items[id]!.notes.length;
  switch (e.k) {
    case 'label':
      return h.label.set(e.v);
    case 'quantity':
      return h.quantity.increment(e.n);
    case 'urgency':
      return h.urgency.raise(e.n);
    case 'done':
      return h.done.raise(e.b);
    case 'tagAdd':
      return h.tags.add(e.m);
    case 'tagRemove':
      return h.tags.remove(e.m);
    case 'notesInsert':
      return h.notes.insert(e.at % (notesLen + 1), e.s);
    case 'notesDelete': {
      const at = e.at % (notesLen + 1);
      return h.notes.delete(at, e.len % (notesLen - at + 1));
    }
    case 'notesReplace':
      return h.notes.replace(e.s);
    case 'delivery':
      return h.deliveries.append({ qty: e.qty, note: e.note });
    case 'courier':
      return void h.courier.claim();
  }
}

function applyEdit(engine: Engine, e: Edit): void {
  const items = engine.collection('items');
  if (e.k === 'create') {
    items.create({
      ...(e.label === undefined ? {} : { label: e.label }),
      ...(e.quantity === undefined ? {} : { quantity: e.quantity }),
    });
  } else if (e.k === 'rec') {
    const ids = items.ids();
    if (ids.length === 0) return; // nothing to edit yet
    applyRecordEdit(engine, ids[e.r % ids.length]!, e.e);
  } else {
    applyRootEdit(engine, e);
  }
}

/** Histories of random size, with an empty one often enough to matter. */
const historyArb = fc.oneof(
  { arbitrary: fc.constant([] as Edit[]), weight: 1 },
  { arbitrary: fc.array(editArb, { minLength: 1, maxLength: 15 }), weight: 4 },
);
/** Edits made while the session runs. */
const liveArb = fc.oneof(
  { arbitrary: fc.constant([] as Edit[]), weight: 1 },
  { arbitrary: fc.array(editArb, { minLength: 1, maxLength: 6 }), weight: 2 },
);

// ---------------------------------------------------------------------------
// Struct and delete ranges
// ---------------------------------------------------------------------------

interface Range {
  readonly client: number;
  readonly start: number;
  readonly end: number;
}
type Ranges = Map<number, Range[]>;

function structRanges(update: Uint8Array): Range[] {
  return Y.decodeUpdate(update)
    .structs.filter((s) => !(s instanceof Y.Skip))
    .map((s) => ({ client: s.id.client, start: s.id.clock, end: s.id.clock + s.length }));
}

function deleteRanges(update: Uint8Array): Range[] {
  const out: Range[] = [];
  for (const [client, items] of Y.decodeUpdate(update).ds.clients) {
    for (const d of items) out.push({ client, start: d.clock, end: d.clock + d.len });
  }
  return out;
}

function addRanges(into: Ranges, ranges: Range[]): void {
  for (const r of ranges) {
    const list = into.get(r.client) ?? [];
    list.push(r);
    into.set(r.client, list);
  }
}

function overlaps(within: Ranges, r: Range): boolean {
  return (within.get(r.client) ?? []).some((x) => x.start < r.end && r.start < x.end);
}

function svEntries(sv: Uint8Array): [number, number][] {
  return [...Y.decodeStateVector(sv)].sort((a, b) => a[0] - b[0]);
}

function subOf(bytes: Uint8Array): SyncSub | null {
  const msg = decodeMessage(bytes);
  return msg.type === 'sync' ? msg.sub : null;
}

/** True when every struct of the step 2 frame is already counted by the step 1 frame's state vector. */
function stepTwoWithinStepOne(stepTwo: Uint8Array, stepOne: Uint8Array): boolean {
  const two = decodeMessage(stepTwo);
  const one = decodeMessage(stepOne);
  if (two.type !== 'sync' || one.type !== 'sync') return false;
  const sv = Y.decodeStateVector(one.payload);
  for (const [client, clock] of Y.parseUpdateMeta(two.payload).to) if (clock > (sv.get(client) ?? 0)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Property 16
// ---------------------------------------------------------------------------

const CLIENT = 1;
const WRITER = 2;
const LIVE_WRITER = 3;
const FRESH = 99;

type Label =
  | 'bothDivergent'
  | 'emptyClient'
  | 'emptyServer'
  | 'stepTwoFirst'
  | 'liveDuringHandshake'
  | 'midHandshakeDrop';

describe('SyncSession properties', () => {
  // Feature: kit-local-first-sync, Property 16: The handshake converges and never echoes server updates
  // **Validates: Requirements 5.3, 5.4, 6.5**
  //
  // Histories: the client (id 1) and a writer (id 2) build a shared prefix that
  // is pushed to the server; the client got the writer's part on an "earlier
  // connection" (`applyRemote`). Then the client edits offline and the writer's
  // further edits reach the server. A live writer (id 3) edits the server while
  // the client connects. Messages are FIFO per direction and per connection;
  // a random schedule picks which side delivers next, live edits and drops
  // mid-handshake. Retries run by advancing the clock to the reconnect delay
  // only while no socket is open, so no handshake deadline fires.
  //
  // No-echo rule, checked when each frame is sent: every struct in a sent
  // step 2 or update belongs to client id 1 and overlaps no struct range the
  // client had received from the server so far (echoes of its own updates
  // included); a sent update's delete set overlaps no deletion received from
  // the server. Foreign content reaches the client only from the server and the
  // server never loses it, so the step 2 (`exportUpdates(serverSV)`) excludes it
  // whenever the server's step 1 is not older than what the client applied.
  // FIFO guarantees that; the step 2-first reorder is allowed only when it keeps
  // it. A step 2's delete set is not checked: Yjs always ships the full,
  // idempotent delete set.
  it('Property 16: the handshake converges and never echoes server updates', () => {
    const counts: Record<Label, number> = {
      bothDivergent: 0,
      emptyClient: 0,
      emptyServer: 0,
      stepTwoFirst: 0,
      liveDuringHandshake: 0,
      midHandshakeDrop: 0,
    };

    fc.assert(
      fc.property(
        fc.record({
          clientPrefix: historyArb,
          writerPrefix: historyArb,
          clientDiv: historyArb,
          writerDiv: historyArb,
          clientLive: liveArb,
          writerLive: liveArb,
          maxDrops: fc.nat(2),
          swapStepTwo: fc.boolean(),
          schedule: fc.array(fc.nat(999), { maxLength: 150 }),
        }),
        (input) => {
          const seen = new Set<Label>();
          const clock = fakeClock();
          const server = createSimServer();
          const client = newEngine('device-client', CLIENT, clock.now);
          const binding = createUpdateChannel(client);
          const tracker = createUnsentTracker(client, { now: clock.now });
          const hub = createSyncStatusHub();
          const writer = newEngine('device-writer', WRITER, clock.now);
          const writerCh = createUpdateChannel(writer).channel;
          const liveWriter = newEngine('device-live-writer', LIVE_WRITER, clock.now);
          const liveCh = createUpdateChannel(liveWriter).channel;
          const fresh = newEngine('device-fresh', FRESH, clock.now);

          const errors: KitErrorEvent[] = [];
          const violations: string[] = [];
          /** Struct and delete ranges of every update the client got from the server, so far. */
          const received = { structs: new Map() as Ranges, deletes: new Map() as Ranges };
          const remember = (payload: Uint8Array): void => {
            addRanges(received.structs, structRanges(payload));
            addRanges(received.deletes, deleteRanges(payload));
          };

          let conn: SimConnection | null = null;
          let inbox: Uint8Array[] = []; // server → client, FIFO per connection
          let toServer: Uint8Array[] = []; // client → server, FIFO per connection
          let liveConn: SimConnection | null = null;
          let session: ReturnType<typeof createSyncSession> | null = null;

          /** Checked at send time against what the client had received until then. */
          const checkSent = (bytes: Uint8Array): void => {
            const msg = decodeMessage(bytes);
            if (msg.type !== 'sync') {
              violations.push('the session sent a non-sync frame');
              return;
            }
            if (msg.sub === SYNC_STEP_1) return;
            for (const r of structRanges(msg.payload)) {
              if (r.client !== CLIENT) violations.push(`sub ${msg.sub} carries a struct of client ${r.client}`);
              if (overlaps(received.structs, r)) {
                violations.push(`sub ${msg.sub} resends struct ${r.client}:${r.start}-${r.end} received from the server`);
              }
            }
            if (msg.sub === SYNC_UPDATE) {
              for (const r of deleteRanges(msg.payload)) {
                if (overlaps(received.deletes, r)) {
                  violations.push(`update resends deletion ${r.client}:${r.start}-${r.end} received from the server`);
                }
              }
            }
          };

          const closeConn = (): void => {
            conn?.close();
            conn = null;
            inbox = [];
            toServer = [];
          };

          try {
            // --- Shared prefix: on the client and on the server.
            for (const e of input.clientPrefix) applyEdit(client, e);
            writerCh.applyUpdate(binding.channel.exportUpdates());
            for (const e of input.writerPrefix) applyEdit(writer, e);
            const push = (update: Uint8Array): void => {
              const c = server.connect();
              c.receive(encodeSyncMessage(SYNC_STEP_2, update));
              c.close();
            };
            push(binding.channel.exportUpdates());
            push(writerCh.exportUpdates());
            // The client learned the writer's prefix on an earlier connection.
            const earlier = writerCh.exportUpdates(binding.channel.stateSummary());
            remember(earlier);
            binding.applyRemote(earlier);

            // --- Divergent history: client offline edits, writer edits pushed to the server.
            let clientDiv = 0;
            const offClient = binding.channel.onLocalUpdate(() => clientDiv++);
            for (const e of input.clientDiv) applyEdit(client, e);
            offClient();
            let writerDiv = 0;
            const offWriter = writerCh.onLocalUpdate(() => writerDiv++);
            for (const e of input.writerDiv) applyEdit(writer, e);
            offWriter();
            push(writerCh.exportUpdates(server.stateVector()));
            if (clientDiv > 0 && writerDiv > 0) seen.add('bothDivergent');
            if (clientDiv === 0) seen.add('emptyClient');
            if (writerDiv === 0) seen.add('emptyServer');

            // --- A second writer that edits the server live while the client connects.
            liveCh.applyUpdate(server.encodeState());
            liveConn = server.connect();
            const lc = liveConn;
            liveCh.onLocalUpdate((u) => lc.receive(encodeSyncMessage(SYNC_UPDATE, u)));

            const s = createSyncSession({
              channel: binding.channel,
              applyRemote: (u) => {
                remember(u);
                binding.applyRemote(u);
              },
              tracker,
              hub,
              emitError: (e) => errors.push(e),
              timers: clock.timers,
              now: clock.now,
              io: {
                send(bytes) {
                  checkSent(bytes);
                  if (conn !== null) toServer.push(bytes);
                },
                connect() {
                  conn = server.connect();
                  inbox = [];
                  toServer = [];
                  s.open();
                },
                close: closeConn,
              },
            });
            session = s;
            s.start();

            let liveI = 0;
            let writerI = 0;
            let drops = 0;
            type Action = 'toServer' | 'toClient' | 'clientLive' | 'writerLive' | 'advance' | 'drop';
            for (let step = 0; ; step++) {
              if (step > 5_000) throw new Error('the scheduler did not settle');
              if (conn !== null) inbox.push(...(conn as SimConnection).take());
              liveConn.take(); // the live writer ignores the broadcasts
              const handshaking = conn !== null && hub.get().connection !== 'online';
              const random = step < input.schedule.length;
              const acts: Action[] = [];
              if (toServer.length > 0) acts.push('toServer');
              if (inbox.length > 0) acts.push('toClient');
              if (liveI < input.clientLive.length) acts.push('clientLive');
              if (writerI < input.writerLive.length) acts.push('writerLive');
              // Only a closed session waits on a timer here (the reconnect), so
              // no handshake or heartbeat deadline ever fires.
              if (conn === null && clock.pendingDelays().length > 0) acts.push('advance');
              if (random && handshaking && drops < input.maxDrops) acts.push('drop');
              if (acts.length === 0) break;
              const act = random ? acts[input.schedule[step]! % acts.length]! : acts[0]!;

              switch (act) {
                case 'toServer':
                  (conn as SimConnection | null)?.receive(toServer.shift()!);
                  break;
                case 'toClient': {
                  // Optionally the server's step 2 overtakes its step 1, so it
                  // applies before the client sends its step 2. Allowed only
                  // when the step 2 holds nothing newer than the step 1's state
                  // vector, as if the server had sent both at the same moment.
                  let i = 0;
                  if (
                    input.swapStepTwo &&
                    inbox.length >= 2 &&
                    subOf(inbox[0]!) === SYNC_STEP_1 &&
                    subOf(inbox[1]!) === SYNC_STEP_2 &&
                    stepTwoWithinStepOne(inbox[1]!, inbox[0]!)
                  ) {
                    i = 1;
                    seen.add('stepTwoFirst');
                  }
                  const [m] = inbox.splice(i, 1);
                  s.message(m!);
                  break;
                }
                case 'clientLive':
                  if (handshaking) seen.add('liveDuringHandshake');
                  applyEdit(client, input.clientLive[liveI++]!);
                  break;
                case 'writerLive':
                  applyEdit(liveWriter, input.writerLive[writerI++]!);
                  break;
                case 'advance':
                  clock.advance(Math.min(...clock.pendingDelays()));
                  break;
                case 'drop':
                  drops += 1;
                  seen.add('midHandshakeDrop');
                  closeConn();
                  s.close();
                  break;
              }
            }

            expect(violations).toEqual([]);
            expect(errors).toEqual([]);
            expect(server.errorCount()).toBe(0);
            expect(hub.get().connection).toBe('online');
            createUpdateChannel(fresh).applyRemote(server.encodeState());
            expect(client.values()).toEqual(fresh.values());
            expect(client.conflicts()).toEqual(fresh.conflicts());
            expect(svEntries(binding.channel.stateSummary())).toEqual(svEntries(server.stateVector()));
            expect(tracker.unsentCount()).toBe(0);
            for (const label of seen) counts[label]++;
          } finally {
            session?.dispose();
            liveConn?.close();
            tracker.destroy();
            client.destroy();
            writer.destroy();
            liveWriter.destroy();
            fresh.destroy();
            server.destroy();
          }
        },
      ),
      { seed: 0x2026_105d, numRuns: 150 },
    );

    // Floors are about half the runs measured for this seed (shown after
    // each floor), so a generator change that starves a case fails here.
    const floors: Readonly<Record<Label, number>> = {
      bothDivergent: 44, // 88
      emptyClient: 16, // 33
      emptyServer: 16, // 33
      stepTwoFirst: 22, // 44
      liveDuringHandshake: 26, // 52
      midHandshakeDrop: 32, // 64
    };
    for (const [label, floor] of Object.entries(floors)) expect(counts[label as Label], label).toBeGreaterThanOrEqual(floor);
  }, 240_000);
});
