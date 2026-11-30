// Property 18: invalid bytes that reach a Replica change nothing. Three parts,
// each with its own fixed seed so a failure replays with the same inputs:
// the Update_Channel's `applyUpdate` / `applyRemote`, `exportUpdates` with a
// State_Summary, and the SyncSession receiving server frames from the
// simulated stock server (`test/sim-server.ts`).
//
// `fakeClock` is copied from `sync-session.test.ts`. The edit generators are
// copied from `sync-session.props.test.ts` (importing a test file would
// register its tests here too).
//
// "Stored updates" are checked against a recorder on the Y.Doc's `update`
// event, the event the Local_Store saves from (`open-doc.ts`), and against the
// full encoded state (`Y.encodeStateAsUpdate`, which includes pending structs).

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../../test/fixtures/all-policies.doc';
import { createSimServer, type SimConnection } from '../../test/sim-server';
import { DocEngine } from '../doc-engine';
import { InvalidStateSummaryError, InvalidUpdateError } from '../errors';
import { createSyncStatusHub, type KitErrorEvent } from '../sync-status';
import { createUnsentTracker } from '../unsent-tracker';
import { createUpdateChannel, type UpdateChannel } from '../update-channel';
import { createSyncSession, raiseLastSyncAt, type SessionTimers } from './sync-session';
import { decodeMessage, encodeSyncMessage, SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE } from './wire';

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
// Valid edits (copied from sync-session.props.test.ts)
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
/** Edits made while the session is online. */
const liveArb = fc.oneof(
  { arbitrary: fc.constant([] as Edit[]), weight: 1 },
  { arbitrary: fc.array(editArb, { minLength: 1, maxLength: 6 }), weight: 2 },
);

// ---------------------------------------------------------------------------
// Oracles
// ---------------------------------------------------------------------------

/** True when `Y.decodeUpdate` accepts the bytes. */
function decodesAsUpdate(bytes: Uint8Array): boolean {
  try {
    Y.decodeUpdate(bytes);
    return true;
  } catch {
    return false;
  }
}

function decodesAsStateVector(bytes: Uint8Array): boolean {
  try {
    Y.decodeStateVector(bytes);
    return true;
  } catch {
    return false;
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const isNonNegativeSafeInteger = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

/** Valid iff it decodes, every client and clock is a non-negative safe integer, and it re-encodes to the same bytes. */
function summaryIsValid(bytes: Uint8Array): boolean {
  let sv: Map<number, number>;
  try {
    sv = Y.decodeStateVector(bytes);
  } catch {
    return false;
  }
  for (const [client, clock] of sv) {
    if (!isNonNegativeSafeInteger(client) || !isNonNegativeSafeInteger(clock)) return false;
  }
  try {
    return bytesEqual(Y.encodeStateVector(sv), bytes);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Byte builders
// ---------------------------------------------------------------------------

/** lib0 varUint of `v`; `pad` extra groups make a non-minimal (padded) encoding of the same value. */
function varBytes(v: bigint, pad = 0): number[] {
  const out: number[] = [];
  let n = v;
  do {
    const low = Number(n & 0x7fn);
    n >>= 7n;
    out.push(low | (n > 0n ? 0x80 : 0));
  } while (n > 0n);
  if (pad > 0) {
    out[out.length - 1]! |= 0x80;
    for (let i = 1; i < pad; i++) out.push(0x80);
    out.push(0);
  }
  return out;
}

function encodeNums(nums: readonly (number | bigint)[], padAt = -1, pad = 0): Uint8Array {
  return Uint8Array.from(nums.flatMap((n, i) => varBytes(BigInt(n), i === padAt ? pad : 0)));
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

type Entry = [number, number];
const desc = (es: readonly Entry[]): Entry[] => [...es].sort((a, b) => b[0] - a[0]);
const asc = (es: readonly Entry[]): Entry[] => [...es].sort((a, b) => a[0] - b[0]);
/** Count, then client and clock per entry: the State_Summary layout as a list of varUints. */
const flat = (es: readonly Entry[]): number[] => [es.length, ...es.flatMap(([c, k]) => [c, k])];

const CLIENT = 1;
const WRITER = 2;
const SOURCE = 7;
const FRESH = 99;

// ---------------------------------------------------------------------------
// Invalid updates
// ---------------------------------------------------------------------------

const updateRecipeArb = fc.oneof(
  fc.record({ kind: fc.constant('empty' as const) }),
  fc.record({
    kind: fc.constant('random' as const),
    bytes: fc.uint8Array({ minLength: 1, maxLength: 32 }).filter((b) => !decodesAsUpdate(b)),
  }),
  fc.record({
    kind: fc.constant('truncated' as const),
    edits: fc.array(editArb, { minLength: 1, maxLength: 6 }),
    cut: fc.nat(),
  }),
  fc.record({
    kind: fc.constant('corrupted' as const),
    edits: fc.array(editArb, { minLength: 1, maxLength: 6 }),
    patches: fc.array(fc.tuple(fc.nat(), fc.integer({ min: 1, max: 255 })), { minLength: 1, maxLength: 3 }),
  }),
);
type UpdateRecipe = typeof updateRecipeArb extends fc.Arbitrary<infer T> ? T : never;
type UpdateKind = UpdateRecipe['kind'];

/** The candidate bytes. Truncated and corrupted ones start from a valid update of another device. */
function buildUpdate(r: UpdateRecipe): Uint8Array {
  if (r.kind === 'empty') return new Uint8Array(0);
  if (r.kind === 'random') return r.bytes;
  const src = newEngine('device-source', SOURCE, () => 0);
  for (const e of r.edits) applyEdit(src, e);
  const full = Y.encodeStateAsUpdate(src.ydoc);
  if (r.kind === 'truncated') return full.slice(0, 1 + (r.cut % (full.length - 1)));
  const out = full.slice();
  for (const [pos, delta] of r.patches) {
    const i = pos % out.length;
    out[i] = (out[i]! + delta) % 256; // delta in 1..255: the byte always changes
  }
  return out;
}

/** True when the bytes are what Property 18 covers: empty or rejected by `Y.decodeUpdate`. */
const undecodableUpdate = (bytes: Uint8Array): boolean => bytes.length === 0 || !decodesAsUpdate(bytes);

// ---------------------------------------------------------------------------
// State_Summaries
// ---------------------------------------------------------------------------

const clientArb = fc.oneof(
  fc.constantFrom(CLIENT, WRITER, SOURCE),
  fc.nat(1000),
  fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
);
const clockArb = fc.oneof(fc.nat(60), fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }));
const entriesArb = (minLength: number) =>
  fc.uniqueArray(fc.tuple(clientArb, clockArb), { selector: (e) => e[0], minLength, maxLength: 4 });

const summaryRecipeArb = fc.oneof(
  fc.constant({ kind: 'empty' as const, bytes: new Uint8Array(0) }),
  fc
    .uint8Array({ minLength: 1, maxLength: 24 })
    .filter((b) => !decodesAsStateVector(b))
    .map((bytes) => ({ kind: 'random' as const, bytes })),
  fc.tuple(entriesArb(0), fc.nat(), fc.integer({ min: 1, max: 3 })).map(([es, at, pad]) => {
    const nums = flat(desc(es));
    return { kind: 'padded' as const, bytes: encodeNums(nums, at % nums.length, pad) };
  }),
  fc.tuple(entriesArb(1), fc.nat(), clockArb).map(([es, at, clock2]) => {
    const sorted = desc(es);
    const i = at % sorted.length;
    sorted.splice(i + 1, 0, [sorted[i]![0], clock2]); // the same client twice
    return { kind: 'repeated' as const, bytes: encodeNums(flat(sorted)) };
  }),
  entriesArb(2).map((es) => ({ kind: 'ascending' as const, bytes: encodeNums(flat(asc(es))) })),
  fc.tuple(entriesArb(0), fc.uint8Array({ minLength: 1, maxLength: 4 })).map(([es, extra]) => ({
    kind: 'trailing' as const,
    bytes: concat(Y.encodeStateVector(new Map(es)), extra),
  })),
  fc
    .tuple(entriesArb(1), fc.nat(), fc.bigInt({ min: 2n ** 53n, max: 2n ** 56n - 1n }))
    .map(([es, at, big]) => {
      // 8 groups: the first 7 stay below 2^49, so lib0 accepts the final byte.
      const nums: (number | bigint)[] = flat(desc(es));
      nums[1 + (at % (nums.length - 1))] = big;
      return { kind: 'overSafe' as const, bytes: encodeNums(nums) };
    }),
  entriesArb(0).map((es) => ({ kind: 'valid' as const, bytes: Y.encodeStateVector(new Map(es)) })),
);
type SummaryKind = (typeof summaryRecipeArb extends fc.Arbitrary<infer T> ? T : never)['kind'];
const invalidSummaryArb = summaryRecipeArb.filter((r) => r.kind !== 'valid');

// ---------------------------------------------------------------------------
// Observation
// ---------------------------------------------------------------------------

/** Everything about a Replica's document that an apply could change. */
function snapshot(engine: Engine) {
  return {
    values: engine.values(),
    conflicts: engine.conflicts(),
    stateVector: [...Y.encodeStateVector(engine.ydoc)],
    state: [...Y.encodeStateAsUpdate(engine.ydoc)],
  };
}

/** Counts every listener an apply would reach. `stored` mirrors the Local_Store's `update` listener. */
function observe(engine: Engine, channel: UpdateChannel) {
  const c = { subscriber: 0, onError: 0, stored: 0, transactions: 0, onLocalUpdate: 0 };
  engine.subscribe(() => c.subscriber++);
  engine.onError(() => c.onError++);
  engine.ydoc.on('update', () => c.stored++);
  engine.ydoc.on('beforeTransaction', () => c.transactions++);
  channel.onLocalUpdate(() => c.onLocalUpdate++);
  return { counts: () => ({ ...c }) };
}
const NO_CALLS = { subscriber: 0, onError: 0, stored: 0, transactions: 0, onLocalUpdate: 0 };

// ---------------------------------------------------------------------------
// Session frames
// ---------------------------------------------------------------------------

const syncSubArb = fc.constantFrom(SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE);

/** Frames `decodeMessage` classifies as `invalid`. */
const undecodableFrameArb = fc
  .oneof(
    fc.constant(new Uint8Array(0)),
    // Outer type never terminates (or runs past 8 bytes).
    fc.uint8Array({ minLength: 1, maxLength: 9 }).map((b) => b.map((x) => x | 0x80)),
    // Unknown sync sub-type.
    fc
      .tuple(fc.integer({ min: 3, max: 200 }), fc.uint8Array({ maxLength: 8 }))
      .map(([sub, rest]) => Uint8Array.from([0, ...varBytes(BigInt(sub)), ...rest])),
    // Trailing bytes after a well-formed sync message.
    fc
      .tuple(syncSubArb, fc.uint8Array({ maxLength: 6 }), fc.uint8Array({ minLength: 1, maxLength: 4 }))
      .map(([sub, p, extra]) => concat(encodeSyncMessage(sub, p), extra)),
    // Payload cut short of its length prefix.
    fc.tuple(syncSubArb, fc.uint8Array({ minLength: 1, maxLength: 6 }), fc.nat()).map(([sub, p, k]) => {
      const f = encodeSyncMessage(sub, p);
      return f.slice(0, 2 + (k % (f.length - 2)));
    }),
    // Random bytes after a sync outer type.
    fc.uint8Array({ maxLength: 10 }).map((b) => Uint8Array.from([0, ...b])),
  )
  .filter((b) => decodeMessage(b).type === 'invalid');

/** Awareness (1) and other outer types: `decodeMessage` gives `other`. */
const otherFrameArb = fc
  .tuple(fc.oneof(fc.constant(1), fc.integer({ min: 2, max: 100_000 })), fc.uint8Array({ maxLength: 12 }))
  .map(([type, rest]) => Uint8Array.from([...varBytes(BigInt(type)), ...rest]));

const frameRecipeArb = fc.oneof(
  fc.record({ kind: fc.constant('undecodable' as const), bytes: undecodableFrameArb }),
  fc.record({ kind: fc.constant('badStepOne' as const), summary: invalidSummaryArb }),
  fc.record({ kind: fc.constant('badStepTwo' as const), update: updateRecipeArb }),
  fc.record({ kind: fc.constant('badUpdate' as const), update: updateRecipeArb }),
  fc.record({ kind: fc.constant('other' as const), bytes: otherFrameArb }),
);
type FrameRecipe = typeof frameRecipeArb extends fc.Arbitrary<infer T> ? T : never;
type FrameKind = FrameRecipe['kind'];

/** The frame, or null when a step 2 / update payload decodes (outside Property 18). */
function buildFrame(f: FrameRecipe): Uint8Array | null {
  switch (f.kind) {
    case 'undecodable':
    case 'other':
      return f.bytes;
    case 'badStepOne':
      return encodeSyncMessage(SYNC_STEP_1, f.summary.bytes);
    case 'badStepTwo':
    case 'badUpdate': {
      const payload = buildUpdate(f.update);
      if (!undecodableUpdate(payload)) return null;
      return encodeSyncMessage(f.kind === 'badStepTwo' ? SYNC_STEP_2 : SYNC_UPDATE, payload);
    }
  }
}

// ---------------------------------------------------------------------------
// Property 18
// ---------------------------------------------------------------------------

describe('Invalid inbound bytes', () => {
  // Feature: kit-local-first-sync, Property 18: Invalid inbound bytes change nothing
  // **Validates: Requirements 5.10, 8.7, 8.9**
  //
  // Part 1. Candidates that `Y.decodeUpdate` accepts are outside the property.
  // They are applied to a scratch Y.Doc only, to count those that decode but
  // fail mid-apply (documented partial apply) and those that apply cleanly.
  it('Property 18 (channel): applyUpdate and applyRemote reject undecodable bytes and change nothing', () => {
    const counts: Record<UpdateKind | 'midApply' | 'decodedApplied', number> = {
      empty: 0,
      random: 0,
      truncated: 0,
      corrupted: 0,
      midApply: 0,
      decodedApplied: 0,
    };

    fc.assert(
      fc.property(historyArb, fc.array(updateRecipeArb, { minLength: 1, maxLength: 5 }), (history, recipes) => {
        const engine = newEngine('device-client', CLIENT, () => 1_000);
        for (const e of history) applyEdit(engine, e);
        const base = Y.encodeStateAsUpdate(engine.ydoc);
        const binding = createUpdateChannel(engine);
        const before = snapshot(engine);
        const obs = observe(engine, binding.channel);

        for (const r of recipes) {
          const bytes = buildUpdate(r);
          if (!undecodableUpdate(bytes)) {
            const scratch = new Y.Doc();
            Y.applyUpdate(scratch, base);
            try {
              Y.applyUpdate(scratch, bytes);
              counts.decodedApplied++;
            } catch {
              counts.midApply++;
            }
            scratch.destroy();
            continue;
          }
          counts[r.kind]++;
          expect(() => binding.channel.applyUpdate(bytes)).toThrow(InvalidUpdateError);
          expect(() => binding.applyRemote(bytes)).toThrow(InvalidUpdateError);
          expect(snapshot(engine)).toEqual(before);
          expect(obs.counts()).toEqual(NO_CALLS);
        }
      }),
      { seed: 0x2026_105e, numRuns: 300 },
    );

    // Floors are about half of the measured counts (226, 210, 214, 187; midApply 1, decodedApplied 43).
    console.info('Property 18 channel coverage', counts);
    expect(counts.empty).toBeGreaterThanOrEqual(110);
    expect(counts.random).toBeGreaterThanOrEqual(100);
    expect(counts.truncated).toBeGreaterThanOrEqual(100);
    expect(counts.corrupted).toBeGreaterThanOrEqual(90);
  }, 120_000);

  it('Property 18 (summary): exportUpdates rejects non-canonical State_Summaries and changes nothing', () => {
    const counts: Record<SummaryKind, number> = {
      empty: 0,
      random: 0,
      padded: 0,
      repeated: 0,
      ascending: 0,
      trailing: 0,
      overSafe: 0,
      valid: 0,
    };

    fc.assert(
      fc.property(historyArb, fc.array(summaryRecipeArb, { minLength: 1, maxLength: 6 }), (history, recipes) => {
        const engine = newEngine('device-client', CLIENT, () => 1_000);
        for (const e of history) applyEdit(engine, e);
        const binding = createUpdateChannel(engine);
        const before = snapshot(engine);
        const obs = observe(engine, binding.channel);

        for (const { kind, bytes } of recipes) {
          const valid = summaryIsValid(bytes);
          // The generator and the oracle agree on every kind.
          expect(valid).toBe(kind === 'valid');
          counts[kind]++;
          if (valid) {
            expect(binding.channel.exportUpdates(bytes)).toEqual(Y.encodeStateAsUpdate(engine.ydoc, bytes));
          } else {
            expect(() => binding.channel.exportUpdates(bytes)).toThrow(InvalidStateSummaryError);
          }
          expect(snapshot(engine)).toEqual(before);
          expect(obs.counts()).toEqual(NO_CALLS);
        }
      }),
      { seed: 0x2026_105f, numRuns: 300 },
    );

    // Floor is about half of the smallest measured count (121, kinds 121-133).
    console.info('Property 18 summary coverage', counts);
    for (const kind of Object.keys(counts) as SummaryKind[]) expect(counts[kind]).toBeGreaterThanOrEqual(60);
  }, 120_000);

  // Part 3. The session reaches `online` against the simulated server with the
  // fake clock; no timer fires. Live edits are sent and the server's echoes are
  // held back, so unsent changes are pending while the bad frames arrive. The
  // tracker feeds `unsentCount` and `lastSyncAt` into the hub as `openDoc`
  // will, and the clock moves 1 ms first, so a wrong confirmation would show.
  it('Property 18 (session): bad server frames are discarded with one rejected-remote-update each', () => {
    const counts: Record<FrameKind | 'decodedSkipped', number> = {
      undecodable: 0,
      badStepOne: 0,
      badStepTwo: 0,
      badUpdate: 0,
      other: 0,
      decodedSkipped: 0,
    };

    fc.assert(
      fc.property(
        fc.record({
          clientHistory: historyArb,
          writerHistory: historyArb,
          live: liveArb,
          storageFailed: fc.boolean(),
          frames: fc.array(frameRecipeArb, { minLength: 1, maxLength: 6 }),
        }),
        (input) => {
          const clock = fakeClock();
          const server = createSimServer();
          const client = newEngine('device-client', CLIENT, clock.now);
          const binding = createUpdateChannel(client);
          const tracker = createUnsentTracker(client, { now: clock.now });
          const hub = createSyncStatusHub(
            input.storageFailed ? { storageFailure: { kind: 'save', message: 'quota exceeded' } } : {},
          );
          let trackerChanges = 0;
          tracker.onChange(() => {
            trackerChanges++;
            hub.update({ unsentCount: tracker.unsentCount() });
            const t = tracker.lastSyncAt();
            if (t !== null) raiseLastSyncAt(hub, t);
          });
          let hubChanges = 0;
          hub.subscribe(() => hubChanges++);
          const errors: KitErrorEvent[] = [];
          let sends = 0;
          let conn: SimConnection | null = null;

          const push = (update: Uint8Array): void => {
            const c = server.connect();
            c.receive(encodeSyncMessage(SYNC_UPDATE, update));
            c.close();
          };

          for (const e of input.clientHistory) applyEdit(client, e);
          const writer = newEngine('device-writer', WRITER, clock.now);
          const writerCh = createUpdateChannel(writer).channel;
          for (const e of input.writerHistory) applyEdit(writer, e);
          push(writerCh.exportUpdates());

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
                sends++;
                conn?.receive(bytes);
              },
              connect() {
                conn = server.connect();
                session.open();
              },
              close() {
                conn?.close();
                conn = null;
              },
            },
          });
          const pump = (): void => {
            for (let i = 0; ; i++) {
              if (i > 1_000) throw new Error('the exchange did not settle');
              const batch = (conn as SimConnection | null)?.take() ?? [];
              if (batch.length === 0) return;
              for (const m of batch) session.message(m);
            }
          };

          try {
            session.start();
            pump();
            expect(hub.get().connection).toBe('online');
            expect(clock.pendingDelays().every((d) => d > 1)).toBe(true);
            clock.advance(1);
            for (const e of input.live) applyEdit(client, e); // echoes stay in the server outbox

            const before = snapshot(client);
            const status = hub.get();
            const unsent = tracker.unsentCount();
            const obs = observe(client, binding.channel);
            sends = 0;
            trackerChanges = 0;
            hubChanges = 0;
            const errorsBefore = errors.length;

            for (const f of input.frames) {
              const bytes = buildFrame(f);
              if (bytes === null) {
                counts.decodedSkipped++;
                continue;
              }
              counts[f.kind]++;
              const n = errors.length;
              session.message(bytes);
              if (f.kind === 'other') {
                expect(errors.length).toBe(n);
              } else {
                expect(errors.slice(n)).toEqual([{ kind: 'rejected-remote-update', reason: expect.any(String) }]);
              }
              expect(snapshot(client)).toEqual(before);
              expect(hub.get()).toBe(status);
              expect(tracker.unsentCount()).toBe(unsent);
              expect({ sends, trackerChanges, hubChanges, ...obs.counts() }).toEqual({
                sends: 0,
                trackerChanges: 0,
                hubChanges: 0,
                ...NO_CALLS,
              });
            }
            const rejected = errors.length;
            expect(rejected - errorsBefore).toBe(
              input.frames.filter((f) => f.kind !== 'other' && buildFrame(f) !== null).length,
            );

            // A valid server update still applies: the held echoes, then a new writer edit.
            pump();
            writer.fields.headcount.increment(1);
            push(writerCh.exportUpdates(server.stateVector()));
            pump();
            const fresh = newEngine('device-fresh', FRESH, clock.now);
            createUpdateChannel(fresh).applyRemote(server.encodeState());
            expect(client.values()).toEqual(fresh.values());
            expect(client.conflicts()).toEqual(fresh.conflicts());
            expect(tracker.unsentCount()).toBe(0);
            expect(hub.get().connection).toBe('online');
            expect(hub.get().unsentCount).toBe(0);
            expect(errors.length).toBe(rejected);
            expect(server.errorCount()).toBe(0);
          } finally {
            session.dispose();
            server.destroy();
          }
        },
      ),
      { seed: 0x2026_1060, numRuns: 200 },
    );

    // Floors are about half of the measured counts (148, 139, 131, 133, 135; decodedSkipped 14).
    console.info('Property 18 session coverage', counts);
    expect(counts.undecodable).toBeGreaterThanOrEqual(70);
    expect(counts.badStepOne).toBeGreaterThanOrEqual(65);
    expect(counts.badStepTwo).toBeGreaterThanOrEqual(65);
    expect(counts.badUpdate).toBeGreaterThanOrEqual(65);
    expect(counts.other).toBeGreaterThanOrEqual(65);
  }, 120_000);
});
