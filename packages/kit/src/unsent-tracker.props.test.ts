// Property tests for the UnsentTracker. Every `fc.assert` passes a fixed seed
// so a failure replays with the same inputs.
//
// The edit generators are copied from `update-channel.props.test.ts`
// (importing that file would register its tests here too).
//
// SimServer (task 16) does not exist yet, so `newServer` below is a minimal
// in-test stand-in for the stock server as recorded in `SERVER_CONTRACT`:
// it applies every update it receives to a plain `Y.Doc`, broadcasts each
// integrated update (the doc's `update` event) to every connection including
// the sender, and sends step 1 (its state vector) on every (re)connect.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import { LOCAL } from './origins';
import { createUnsentTracker } from './unsent-tracker';
import { createUpdateChannel } from './update-channel';

function newEngine(deviceId: string, clientId: number) {
  let clock = 1000;
  let ids = 0;
  return new DocEngine(allPolicies, {
    deviceId,
    clientId,
    now: () => ++clock,
    uuid: () => `${deviceId}-uuid-${++ids}`,
  });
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

const isTextDelete = (e: Edit): boolean => e.k === 'notesDelete' || (e.k === 'rec' && e.e.k === 'notesDelete');

// ---------------------------------------------------------------------------
// Server stand-in
// ---------------------------------------------------------------------------

type Source = 'client' | 'device-d';
interface Message {
  readonly from: Source;
  readonly bytes: Uint8Array;
}

function newServer() {
  const doc = new Y.Doc();
  let connected = false;
  let from: Source = 'client';
  /** Messages queued for the client's current connection, not yet delivered. */
  let inbox: Message[] = [];
  /** Every state vector the server has had, oldest first; stale step 1 payloads come from here. */
  const history: Uint8Array[] = [Y.encodeStateVector(doc)];
  doc.on('update', (u: Uint8Array) => {
    // Broadcast to every connection, the sender's included (`echoesToSender`).
    if (connected) inbox.push({ from, bytes: u });
    history.push(Y.encodeStateVector(doc));
  });
  return {
    doc,
    history,
    isConnected: () => connected,
    inbox: () => inbox,
    receive(update: Uint8Array, source: Source): void {
      from = source;
      Y.applyUpdate(doc, update, source);
    },
    /** Opens a connection (a fresh, empty queue) unless one is open. */
    connect(): void {
      if (!connected) inbox = [];
      connected = true;
    },
    disconnect(): void {
      connected = false;
      inbox = [];
    },
    stateVector: (): Uint8Array => Y.encodeStateVector(doc),
  };
}

// ---------------------------------------------------------------------------
// Confirmation model
// ---------------------------------------------------------------------------

interface Entry {
  readonly client: number;
  readonly clock: number;
  /** Covered under the design's rules: step 1 replaces `serverSV`. */
  confirmed: boolean;
  /** Covered under the per-client max of every vector seen since the last disconnect. */
  confirmedMax: boolean;
}

/**
 * The design's rules for `serverSV`, written independently of the tracker:
 * step 1 replaces it, an update raises it to the update's `to`, a disconnect
 * clears it, and a change once covered stays confirmed across disconnects.
 * A second model keeps the per-client max of every vector since the last
 * disconnect; the two must agree because the server never holds more of this
 * device's clock than the device itself.
 */
function newModel() {
  const entries: Entry[] = [];
  let sv: Map<number, number> | null = null;
  let maxSv: Map<number, number> | null = null;
  const cover = (): number => {
    let removed = 0;
    for (const e of entries) {
      if (!e.confirmed && sv !== null && e.clock <= (sv.get(e.client) ?? 0)) {
        e.confirmed = true;
        removed++;
      }
      if (!e.confirmedMax && maxSv !== null && e.clock <= (maxSv.get(e.client) ?? 0)) e.confirmedMax = true;
    }
    return removed;
  };
  const raise = (target: Map<number, number>, from: Map<number, number>): void => {
    for (const [c, clock] of from) if (clock > (target.get(c) ?? 0)) target.set(c, clock);
  };
  return {
    localChange(client: number, clock: number): void {
      entries.push({ client, clock, confirmed: false, confirmedMax: false });
    },
    stepOne(bytes: Uint8Array): number {
      const v = Y.decodeStateVector(bytes);
      sv = new Map(v);
      maxSv ??= new Map();
      raise(maxSv, v);
      return cover();
    },
    update(bytes: Uint8Array): number {
      const { to } = Y.parseUpdateMeta(bytes);
      sv ??= new Map();
      maxSv ??= new Map();
      raise(sv, to);
      raise(maxSv, to);
      return cover();
    },
    disconnect(): void {
      sv = null;
      maxSv = null;
    },
    count: (): number => entries.filter((e) => !e.confirmed).length,
    countMax: (): number => entries.filter((e) => !e.confirmedMax).length,
  };
}

// ---------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------

/** Root text edits, mixed in so text delete-only changes occur often. */
const textEditArb = fc.oneof(
  fc.record({ k: fc.constant('notesInsert' as const), at: fc.nat(), s: fc.string({ minLength: 1, maxLength: 8 }) }),
  fc.record({ k: fc.constant('notesDelete' as const), at: fc.nat(), len: fc.nat() }),
);
const localEditArb: fc.Arbitrary<Edit> = fc.oneof({ arbitrary: editArb, weight: 3 }, { arbitrary: textEditArb, weight: 2 });

const stepArb = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      k: fc.constant('localEdit' as const),
      group: fc.boolean(),
      edits: fc.array(localEditArb, { minLength: 1, maxLength: 4 }),
    }),
  },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('remoteEdit' as const), edit: editArb }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('clientSends' as const), n: fc.integer({ min: 1, max: 4 }) }) },
  {
    weight: 4,
    arbitrary: fc.record({ k: fc.constant('deliverEcho' as const), i: fc.nat(), dup: fc.boolean() }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ k: fc.constant('deliverServerUpdate' as const), i: fc.nat(), dup: fc.boolean() }),
  },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('stepOne' as const), stale: fc.boolean(), i: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('disconnect' as const) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('channelApply' as const), edit: editArb }) },
);
type Step = typeof stepArb extends fc.Arbitrary<infer T> ? T : never;

// ---------------------------------------------------------------------------
// Property 19
// ---------------------------------------------------------------------------

// Feature: kit-local-first-sync, Property 19: Unsent_Count matches a confirmation model
describe('Property 19: Unsent_Count matches a confirmation model', () => {
  it('the count equals the local changes never covered by a server state vector, and heals to zero', () => {
    // **Validates: Requirements 6.2, 6.3, 6.6, 6.7, 6.8, 6.9**
    // Number of runs in which each case occurred at least once.
    const counts: Record<string, number> = {
      staleStepOne: 0,
      duplicateEcho: 0,
      disconnectWithPending: 0,
      removedTwoOrMore: 0,
      remoteApply: 0,
      channelApply: 0,
      textDeleteOnly: 0,
    };

    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 10, maxLength: 50 }), (steps: Step[]) => {
        const client = newEngine('device-a', 1);
        const d = newEngine('device-d', 2);
        const e = newEngine('device-e', 3);
        const binding = createUpdateChannel(client);
        const eChannel = createUpdateChannel(e).channel;
        let wall = 5000;
        const tracker = createUnsentTracker(client, { now: () => ++wall });
        let notified = 0;
        tracker.onChange(() => notified++);
        const server = newServer();
        const model = newModel();
        const seen = new Set<string>();

        // LOCAL updates on the client: the model's Local_Changes and the outbox.
        const outbox: Uint8Array[] = [];
        let localEvents = 0;
        client.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
          if (origin !== LOCAL) return;
          localEvents++;
          outbox.push(u);
          const id = client.ydoc.clientID;
          model.localChange(id, Y.getState(client.ydoc.store, id));
        });
        // D is always connected: each of its changes reaches the server.
        d.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
          if (origin === LOCAL) server.receive(u, 'device-d');
        });
        const delivered: Record<Source, Message[]> = { client: [], 'device-d': [] };

        /** Server path into the client: `applyRemote`, then the tracker. Returns what the model removed. */
        const deliverUpdate = (bytes: Uint8Array): number => {
          const before = tracker.unsentCount();
          const n = notified;
          binding.applyRemote(bytes);
          // Req 6.8: the remote apply itself changes nothing.
          expect(tracker.unsentCount()).toBe(before);
          expect(notified).toBe(n);
          tracker.onServerUpdate(bytes);
          return model.update(bytes);
        };
        const deliverStepOne = (sv: Uint8Array): number => {
          tracker.onServerStepOne(sv);
          return model.stepOne(sv);
        };
        const takeFrom = (from: Source, i: number): Message | undefined => {
          const inbox = server.inbox();
          const idx = inbox.map((m, j) => (m.from === from ? j : -1)).filter((j) => j >= 0);
          if (idx.length === 0) return undefined;
          const [m] = inbox.splice(idx[i % idx.length]!, 1);
          return m;
        };

        /** Runs one step and checks the count against the model and the expected change. */
        const checked = (run: () => { added: number; removed: number; nothingNew: boolean }): void => {
          const c0 = tracker.unsentCount();
          const l0 = tracker.lastSyncAt();
          const w0 = wall;
          const n0 = notified;
          const { added, removed, nothingNew } = run();
          const c1 = tracker.unsentCount();
          const l1 = tracker.lastSyncAt();
          expect(c1).toBe(model.count());
          expect(model.countMax()).toBe(c1);
          expect(c1).toBeGreaterThanOrEqual(0);
          expect(c1).toBe(c0 + added - removed);
          if (nothingNew) expect(c1).toBe(c0);
          if (removed > 0) {
            expect(wall).toBe(w0 + 1);
            expect(l1).toBe(wall);
          } else {
            expect(wall).toBe(w0);
            expect(l1).toBe(l0);
          }
          expect(notified - n0).toBe(c1 !== c0 || l1 !== l0 ? 1 : 0);
        };

        const none = { added: 0, removed: 0, nothingNew: true };

        try {
          for (const step of steps) {
            checked(() => {
              switch (step.k) {
                case 'localEdit': {
                  const before = localEvents;
                  if (step.group) client.transact(() => step.edits.forEach((ed) => applyEdit(client, ed)));
                  else applyEdit(client, step.edits[0]!);
                  const added = localEvents - before;
                  // One Local_Change per edit or transact group, none for a no-op.
                  expect(added).toBeLessThanOrEqual(1);
                  if (added === 1 && !step.group && isTextDelete(step.edits[0]!)) seen.add('textDeleteOnly');
                  return { added, removed: 0, nothingNew: false };
                }
                case 'remoteEdit':
                  applyEdit(d, step.edit);
                  return none;
                case 'clientSends': {
                  if (!server.isConnected()) return none;
                  for (const u of outbox.splice(0, step.n)) server.receive(u, 'client');
                  return none;
                }
                case 'deliverEcho':
                case 'deliverServerUpdate': {
                  if (!server.isConnected()) return none;
                  const from: Source = step.k === 'deliverEcho' ? 'client' : 'device-d';
                  if (step.dup) {
                    const list = delivered[from];
                    if (list.length === 0) return none;
                    const removed = deliverUpdate(list[step.i % list.length]!.bytes);
                    // A duplicate covers nothing new.
                    expect(removed).toBe(0);
                    if (from === 'client') seen.add('duplicateEcho');
                    return { added: 0, removed, nothingNew: true };
                  }
                  const m = takeFrom(from, step.i);
                  if (m === undefined) return none;
                  delivered[from].push(m);
                  if (from === 'device-d') seen.add('remoteApply');
                  const removed = deliverUpdate(m.bytes);
                  if (removed >= 2) seen.add('removedTwoOrMore');
                  return { added: 0, removed, nothingNew: false };
                }
                case 'stepOne': {
                  // A step 1 while disconnected is a reconnect.
                  server.connect();
                  const current = server.stateVector();
                  let sv = current;
                  if (step.stale) {
                    const older = server.history.filter((h) => !bytesEqual(h, current));
                    if (older.length > 0) {
                      sv = older[step.i % older.length]!;
                      seen.add('staleStepOne');
                    }
                  }
                  const removed = deliverStepOne(sv);
                  if (removed >= 2) seen.add('removedTwoOrMore');
                  return { added: 0, removed, nothingNew: false };
                }
                case 'disconnect': {
                  if (server.isConnected() && tracker.unsentCount() > 0) seen.add('disconnectWithPending');
                  server.disconnect();
                  tracker.onDisconnect();
                  model.disconnect();
                  return none;
                }
                case 'channelApply': {
                  applyEdit(e, step.edit);
                  const u = eChannel.exportUpdates(binding.channel.stateSummary());
                  const decoded = Y.decodeUpdate(u);
                  if (decoded.structs.length > 0 || decoded.ds.clients.size > 0) seen.add('channelApply');
                  binding.channel.applyUpdate(u);
                  return none;
                }
              }
            });
          }

          // Heal: connect, server step 1, server step 2, client step 2, every queued message.
          server.connect();
          const sv1 = server.stateVector();
          checked(() => {
            const removed = deliverStepOne(sv1);
            return { added: 0, removed, nothingNew: false };
          });
          checked(() => {
            const step2 = Y.encodeStateAsUpdate(server.doc, Y.encodeStateVector(client.ydoc));
            return { added: 0, removed: deliverUpdate(step2), nothingNew: false };
          });
          checked(() => {
            outbox.length = 0;
            server.receive(Y.encodeStateAsUpdate(client.ydoc, sv1), 'client');
            return none;
          });
          while (server.inbox().length > 0) {
            const m = server.inbox().shift()!;
            checked(() => ({ added: 0, removed: deliverUpdate(m.bytes), nothingNew: false }));
          }
          expect(tracker.unsentCount()).toBe(0);
          expect(model.count()).toBe(0);
          expect(Y.encodeStateVector(server.doc)).toEqual(Y.encodeStateVector(client.ydoc));
          for (const label of seen) counts[label]!++;
        } finally {
          tracker.destroy();
          client.destroy();
          d.destroy();
          e.destroy();
          server.doc.destroy();
        }
      }),
      { seed: 0x2026_1058, numRuns: 200 },
    );

    // Floors are about half the runs measured for this seed (shown after
    // each floor), so a generator change that starves a case fails here.
    const floors: Readonly<Record<string, number>> = {
      staleStepOne: 41, // 83
      duplicateEcho: 13, // 27
      disconnectWithPending: 33, // 66
      removedTwoOrMore: 17, // 34
      remoteApply: 11, // 23
      channelApply: 42, // 85
      textDeleteOnly: 20, // 40
    };
    for (const [label, floor] of Object.entries(floors)) expect(counts[label]!, label).toBeGreaterThanOrEqual(floor);
  }, 240_000);
});

function bytesEqual(x: Uint8Array, y: Uint8Array): boolean {
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// ---------------------------------------------------------------------------
// Property 20
// ---------------------------------------------------------------------------

const ROOM = 'camp-7';
/** Origin of the persisted doc applied on reopen, as y-indexeddb would. Not LOCAL, so the tracker ignores it. */
const RESTORE = Symbol('test:indexeddb-restore');
/** A client id that never writes in these runs, so it is never in a local state vector. */
const ABSENT_CLIENT = 999_999;

/**
 * The same device reopened with a new Yjs client id. `deviceId` stays
 * `device-a` (Req 4.11); record ids get a per-generation prefix so a new
 * engine never reuses an id the old one created.
 */
function reopenEngine(clientId: number): Engine {
  let clock = 100_000 * clientId;
  let ids = 0;
  return new DocEngine(allPolicies, {
    deviceId: 'device-a',
    clientId,
    now: () => ++clock,
    uuid: () => `device-a-g${clientId}-uuid-${++ids}`,
  });
}

// Malformed persisted rows. Client id 0 is valid, so it is not a bad client id.
const badClockArb = fc.oneof(
  fc.constant(0),
  fc.integer({ min: -1000, max: -1 }),
  fc.integer({ min: 1, max: 1000 }).map((n) => n + 0.5),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53),
  fc.string({ maxLength: 3 }),
  fc.constantFrom(null, undefined, true, [1], {}),
);
const badClientIdArb = fc.oneof(
  fc.integer({ min: -1000, max: -1 }),
  fc.integer({ min: 0, max: 1000 }).map((n) => n + 0.5),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53),
  fc.string({ maxLength: 3 }),
  fc.constantFrom(null, true, [1], {}),
);
const malformedArb = fc.oneof(
  fc.record({
    k: fc.constant('notObject' as const),
    v: fc.oneof(fc.constantFrom(null, undefined, true, [1, [2, 3]]), fc.integer(), fc.string({ maxLength: 4 })),
  }),
  fc.record({
    k: fc.constant('badClientId' as const),
    clientId: badClientIdArb,
    clocks: fc.array(fc.integer({ min: 1, max: 50 }), { maxLength: 3 }),
  }),
  fc.record({
    k: fc.constant('missingClientId' as const),
    clocks: fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    k: fc.constant('clocksNotArray' as const),
    slot: fc.nat(),
    clocks: fc.oneof(fc.constantFrom(null, undefined, { 0: 1, length: 1 }), fc.integer({ min: 1, max: 50 }), fc.string({ maxLength: 3 })),
  }),
  fc.record({
    k: fc.constant('badClocks' as const),
    slot: fc.nat(),
    clocks: fc.array(badClockArb, { minLength: 1, maxLength: 4 }),
  }),
);
type Malformed = typeof malformedArb extends fc.Arbitrary<infer T> ? T : never;

/** Builds a malformed row. `ids` are real client ids, so a bad-clocks row targets a client the vector knows. */
function buildMalformed(m: Malformed, ids: readonly number[]): unknown {
  switch (m.k) {
    case 'notObject':
      return m.v;
    case 'badClientId':
      return { roomId: ROOM, clientId: m.clientId, clocks: m.clocks };
    case 'missingClientId':
      return { roomId: ROOM, clocks: m.clocks };
    case 'clocksNotArray':
    case 'badClocks':
      return { roomId: ROOM, clientId: ids[m.slot % ids.length]!, clocks: m.clocks };
  }
}

/** How one reload goes wrong: lost IndexedDB writes, and extra rows mixed into the saved ones. */
const reloadPlanArb = fc.record({
  /** When set, the last `lostRaw % (log length + 1)` doc writes never reached IndexedDB. */
  loseWrites: fc.boolean(),
  lostRaw: fc.nat(),
  malformed: fc.array(malformedArb, { maxLength: 4 }),
  /** Each pick copies a saved row with its clocks doubled and reversed. */
  dups: fc.array(fc.nat(), { maxLength: 3 }),
  positions: fc.array(fc.nat(), { minLength: 1, maxLength: 8 }),
});
type ReloadPlan = typeof reloadPlanArb extends fc.Arbitrary<infer T> ? T : never;

interface Row {
  readonly roomId: string;
  readonly clientId: number;
  readonly clocks: readonly number[];
}
const byClient = (rows: readonly Row[]): Row[] => [...rows].sort((a, b) => a.clientId - b.clientId);
const sumClocks = (rows: readonly Row[]): number => rows.reduce((n, r) => n + r.clocks.length, 0);

// Feature: kit-local-first-sync, Property 20: Unsent_Count survives reload
describe('Property 20: Unsent_Count survives reload', () => {
  it('saved rows loaded over the reopened doc restore the count and clocks, dropping clocks the doc lacks', () => {
    // **Validates: Requirements 6.4**
    // Number of runs in which each case occurred at least once.
    const counts: Record<string, number> = {
      multiClientPending: 0,
      clocksDropped: 0,
      clientMissingFromVector: 0,
      malformedRows: 0,
      duplicateRows: 0,
      zeroPending: 0,
    };

    fc.assert(
      fc.property(
        fc.record({
          steps1: fc.array(stepArb, { maxLength: 40 }),
          plan1: reloadPlanArb,
          steps2: fc.array(stepArb, { maxLength: 25 }),
          plan2: reloadPlanArb,
        }),
        ({ steps1, plan1, steps2, plan2 }) => {
          const d = newEngine('device-d', 2);
          const e = newEngine('device-e', 3);
          const eChannel = createUpdateChannel(e).channel;
          const server = newServer();
          d.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
            if (origin === LOCAL) server.receive(u, 'device-d');
          });
          let wall = 5000;
          const seen = new Set<string>();
          const engines: Engine[] = [d, e];

          /** One app session of device A: engine, channel, tracker and what it would persist. */
          const open = (clientId: number, persisted: Uint8Array | null) => {
            const engine = clientId === 1 ? newEngine('device-a', 1) : reopenEngine(clientId);
            engines.push(engine);
            // Every update the doc emits, in order: what y-indexeddb writes.
            const log: Uint8Array[] = [];
            engine.ydoc.on('update', (u: Uint8Array) => log.push(u));
            if (persisted !== null) Y.applyUpdate(engine.ydoc, persisted, RESTORE);
            const outbox: Uint8Array[] = [];
            engine.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
              if (origin === LOCAL) outbox.push(u);
            });
            const binding = createUpdateChannel(engine);
            const tracker = createUnsentTracker(engine, { now: () => ++wall });
            let notified = 0;
            tracker.onChange(() => notified++);
            return { engine, log, outbox, binding, tracker, notified: () => notified };
          };
          type Session = ReturnType<typeof open>;

          /** Property 19's schedule without its model checks. */
          const run = (s: Session, steps: readonly Step[]): void => {
            const delivered: Record<Source, Uint8Array[]> = { client: [], 'device-d': [] };
            const deliver = (bytes: Uint8Array): void => {
              s.binding.applyRemote(bytes);
              s.tracker.onServerUpdate(bytes);
            };
            for (const step of steps) {
              switch (step.k) {
                case 'localEdit':
                  if (step.group) s.engine.transact(() => step.edits.forEach((ed) => applyEdit(s.engine, ed)));
                  else applyEdit(s.engine, step.edits[0]!);
                  break;
                case 'remoteEdit':
                  applyEdit(d, step.edit);
                  break;
                case 'clientSends':
                  if (server.isConnected()) for (const u of s.outbox.splice(0, step.n)) server.receive(u, 'client');
                  break;
                case 'deliverEcho':
                case 'deliverServerUpdate': {
                  if (!server.isConnected()) break;
                  const from: Source = step.k === 'deliverEcho' ? 'client' : 'device-d';
                  if (step.dup) {
                    const list = delivered[from];
                    if (list.length > 0) deliver(list[step.i % list.length]!);
                    break;
                  }
                  const inbox = server.inbox();
                  const idx = inbox.map((m, j) => (m.from === from ? j : -1)).filter((j) => j >= 0);
                  if (idx.length === 0) break;
                  const [m] = inbox.splice(idx[step.i % idx.length]!, 1);
                  delivered[from].push(m!.bytes);
                  deliver(m!.bytes);
                  break;
                }
                case 'stepOne': {
                  server.connect();
                  const current = server.stateVector();
                  const older = server.history.filter((h) => !bytesEqual(h, current));
                  s.tracker.onServerStepOne(step.stale && older.length > 0 ? older[step.i % older.length]! : current);
                  break;
                }
                case 'disconnect':
                  server.disconnect();
                  s.tracker.onDisconnect();
                  break;
                case 'channelApply':
                  applyEdit(e, step.edit);
                  s.binding.channel.applyUpdate(eChannel.exportUpdates(s.binding.channel.stateSummary()));
                  break;
              }
            }
          };

          /** Closes `old`, reopens device A as `clientId` from what IndexedDB holds, and checks the restore. */
          const reload = (old: Session, clientId: number, plan: ReloadPlan) => {
            server.disconnect();
            old.tracker.onDisconnect();
            const saved = old.tracker.toRows(ROOM);
            const oldCount = old.tracker.unsentCount();
            expect(sumClocks(saved)).toBe(oldCount);
            const oldSV = Y.decodeStateVector(Y.encodeStateVector(old.engine.ydoc));
            const lost = plan.loseWrites ? plan.lostRaw % (old.log.length + 1) : 0;
            const persisted =
              lost === 0
                ? Y.encodeStateAsUpdate(old.engine.ydoc)
                : Y.mergeUpdates(old.log.slice(0, old.log.length - lost));
            old.tracker.destroy();

            const s = open(clientId, persisted);
            const localSV = Y.encodeStateVector(s.engine.ydoc);
            const local = Y.decodeStateVector(localSV);
            if (lost === 0) expect(local).toEqual(oldSV);

            // Expected: every saved clock the reopened doc holds, nothing else.
            const expected = saved
              .map((r) => ({ ...r, clocks: r.clocks.filter((c) => c <= (local.get(r.clientId) ?? 0)) }))
              .filter((r) => r.clocks.length > 0);
            const expectedCount = sumClocks(expected);
            if (lost === 0) {
              expect(byClient(expected)).toEqual(byClient(saved));
              expect(expectedCount).toBe(oldCount);
            }

            // Rows as read back from IndexedDB (structured clone), with extras mixed in.
            const ids = [...new Set([...local.keys(), ...saved.map((r) => r.clientId)])];
            const extras: unknown[] = [
              ...plan.malformed.map((m) => buildMalformed(m, ids.length > 0 ? ids : [1])),
              ...(saved.length === 0
                ? []
                : plan.dups.map((p) => {
                    const r = saved[p % saved.length]!;
                    return { roomId: ROOM, clientId: r.clientId, clocks: [...r.clocks, ...r.clocks].reverse() };
                  })),
              { roomId: ROOM, clientId: ABSENT_CLIENT, clocks: [1, 2, 3] },
            ];
            const rows: unknown[] = structuredClone(saved);
            extras.forEach((x, i) => rows.splice(plan.positions[i % plan.positions.length]! % (rows.length + 1), 0, x));

            const n0 = s.notified();
            expect(() => s.tracker.fromRows(rows, localSV)).not.toThrow();
            // No pending accessor exists: `toRows` is the pending map, one row per client, clocks ascending.
            const restored = s.tracker.toRows(ROOM);
            expect(byClient(restored)).toEqual(byClient(expected));
            expect(s.tracker.unsentCount()).toBe(expectedCount);
            for (const r of restored) for (const c of r.clocks) expect(c).toBeLessThanOrEqual(local.get(r.clientId) ?? 0);
            expect(restored.some((r) => r.clientId === ABSENT_CLIENT)).toBe(false);
            expect(s.notified() - n0).toBe(expectedCount > 0 ? 1 : 0);
            // No step 1 yet: loading rows is not a sync.
            expect(s.tracker.lastSyncAt()).toBeNull();

            // Loading the same rows again adds nothing.
            expect(() => s.tracker.fromRows(rows, localSV)).not.toThrow();
            expect(byClient(s.tracker.toRows(ROOM))).toEqual(byClient(expected));
            expect(s.tracker.unsentCount()).toBe(expectedCount);
            expect(s.notified() - n0).toBe(expectedCount > 0 ? 1 : 0);
            expect(s.tracker.lastSyncAt()).toBeNull();

            if (new Set(saved.map((r) => r.clientId)).size >= 2) seen.add('multiClientPending');
            if (expectedCount < oldCount) seen.add('clocksDropped');
            if (saved.some((r) => !local.has(r.clientId))) seen.add('clientMissingFromVector');
            if (plan.malformed.length > 0) seen.add('malformedRows');
            if (saved.length > 0 && plan.dups.length > 0) seen.add('duplicateRows');
            if (oldCount === 0) seen.add('zeroPending');
            return { s, persisted, expectedCount };
          };

          try {
            const first = open(1, null);
            run(first, steps1);
            const { s: second } = reload(first, 11, plan1);
            run(second, steps2);
            const { s: third, persisted, expectedCount } = reload(second, 12, plan2);

            // The reopened tracker keeps working: a new Local_Change adds one.
            third.engine.fields.headcount.increment(1);
            const newClock = Y.getState(third.engine.ydoc.store, 12);
            expect(third.tracker.unsentCount()).toBe(expectedCount + 1);
            expect(third.tracker.toRows(ROOM).find((r) => r.clientId === 12)?.clocks).toEqual([newClock]);

            // The server gets the restored doc, then its step 1 confirms every restored clock and not the new one.
            server.connect();
            server.receive(persisted, 'client');
            third.tracker.onServerStepOne(server.stateVector());
            expect(third.tracker.unsentCount()).toBe(1);
            expect(third.tracker.toRows(ROOM)).toEqual([{ roomId: ROOM, clientId: 12, clocks: [newClock] }]);
            expect(third.tracker.lastSyncAt()).toBe(expectedCount > 0 ? wall : null);
            third.tracker.destroy();
            for (const label of seen) counts[label]!++;
          } finally {
            for (const en of engines) en.destroy();
            server.doc.destroy();
          }
        },
      ),
      { seed: 0x2026_1059, numRuns: 200 },
    );

    // Floors are about half the runs measured for this seed (shown after
    // each floor), so a generator change that starves a case fails here.
    const floors: Readonly<Record<string, number>> = {
      multiClientPending: 18, // 36
      clocksDropped: 37, // 74
      clientMissingFromVector: 29, // 59
      malformedRows: 95, // 190
      duplicateRows: 59, // 118
      zeroPending: 58, // 116
    };
    for (const [label, floor] of Object.entries(floors)) expect(counts[label]!, label).toBeGreaterThanOrEqual(floor);
  }, 240_000);
});
