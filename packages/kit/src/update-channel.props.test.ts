// Property tests for the Update_Channel. Every `fc.assert` passes a fixed seed
// so a failure replays with the same inputs.
//
// The edit generators are copied from Property 3 in `doc-engine.props.test.ts`
// (importing that file would register its tests here too), trimmed to the
// field handles and with a record-text delete added.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import { MemoryLocalStore } from './memory-local-store';
import { CHANNEL, SERVER } from './origins';
import { createUnsentTracker } from './unsent-tracker';
import { createUpdateChannel } from './update-channel';

function newReplica(deviceId: string, clientId: number) {
  let clock = 1000;
  let ids = 0;
  const engine = new DocEngine(allPolicies, {
    deviceId,
    clientId,
    now: () => ++clock,
    uuid: () => `${deviceId}-uuid-${++ids}`,
  });
  return { engine, channel: createUpdateChannel(engine).channel };
}
type Replica = ReturnType<typeof newReplica>;
type Engine = Replica['engine'];

// ---------------------------------------------------------------------------
// Valid edits (copied from Property 3)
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Snapshot = { readonly values: unknown; readonly conflicts: unknown; readonly summary: Uint8Array };

function snapshot(r: Replica): Snapshot {
  return { values: r.engine.values(), conflicts: r.engine.conflicts(), summary: r.channel.stateSummary() };
}

/** Counts everything an apply that adds nothing must not trigger. */
function watch(r: Replica) {
  const seen = { updates: 0, subscribers: 0, local: 0 };
  const onUpdate = () => seen.updates++;
  r.engine.ydoc.on('update', onUpdate);
  const offSub = r.engine.subscribe(() => seen.subscribers++);
  const offLocal = r.channel.onLocalUpdate(() => seen.local++);
  const stop = () => {
    r.engine.ydoc.off('update', onUpdate);
    offSub();
    offLocal();
  };
  return { seen, stop };
}

/** True when a transaction deleted characters of a Y.Text. */
function trackTextDeletes(engine: Engine): { readonly hit: () => boolean; readonly stop: () => void } {
  let hit = false;
  const onTr = (tr: Y.Transaction) => {
    Y.iterateDeletedStructs(tr, tr.deleteSet, (s) => {
      if (s instanceof Y.Item && s.parent instanceof Y.Text) hit = true;
    });
  };
  engine.ydoc.on('afterTransaction', onTr);
  return { hit: () => hit, stop: () => engine.ydoc.off('afterTransaction', onTr) };
}

/**
 * Checks that `diff` carries exactly the struct clock ranges `[before, after)`
 * per client: nothing the receiver already had, nothing missing.
 */
function expectExactStructs(diff: Uint8Array, before: Map<number, number>, after: Map<number, number>): void {
  const byClient = new Map<number, { clock: number; length: number }[]>();
  for (const s of Y.decodeUpdate(diff).structs) {
    const list = byClient.get(s.id.client) ?? [];
    list.push({ clock: s.id.clock, length: s.length });
    byClient.set(s.id.client, list);
  }
  const expectedClients = [...after].filter(([c, clock]) => clock > (before.get(c) ?? 0)).map(([c]) => c);
  expect([...byClient.keys()].sort()).toEqual(expectedClients.sort());
  for (const [client, list] of byClient) {
    list.sort((x, y) => x.clock - y.clock);
    let next = before.get(client) ?? 0;
    for (const s of list) {
      expect(s.clock).toBe(next);
      next = s.clock + s.length;
    }
    expect(next).toBe(after.get(client));
  }
}

// ---------------------------------------------------------------------------
// Property 23
// ---------------------------------------------------------------------------

// Feature: kit-local-first-sync, Property 23: State summaries drive an exact, idempotent exchange
describe('Property 23: State summaries drive an exact, idempotent exchange', () => {
  it('a diff against a State_Summary is exact, the two-way exchange converges, and re-applying adds nothing', () => {
    // **Validates: Requirements 8.4, 8.5, 8.11**
    const counts: Record<string, number> = {
      divergentBoth: 0,
      emptySide: 0,
      recordsBoth: 0,
      textDeleteInDiff: 0,
    };

    fc.assert(
      fc.property(
        fc.boolean(),
        historyArb,
        historyArb,
        historyArb,
        (sharedOnA, shared, divergentA, divergentB) => {
          const a = newReplica('device-a', 1);
          const b = newReplica('device-b', 2);
          const c = newReplica('device-c', 3);
          try {
            // Shared history: edits on one side, then a full exchange.
            for (const e of shared) applyEdit((sharedOnA ? a : b).engine, e);
            b.channel.applyUpdate(a.channel.exportUpdates());
            a.channel.applyUpdate(b.channel.exportUpdates());

            // Divergent edits on each side, including on shared records.
            const sharedSummary = a.channel.stateSummary();
            const delA = trackTextDeletes(a.engine);
            for (const e of divergentA) applyEdit(a.engine, e);
            delA.stop();
            const delB = trackTextDeletes(b.engine);
            for (const e of divergentB) applyEdit(b.engine, e);
            delB.stop();

            const movedA = !bytesEqual(a.channel.stateSummary(), sharedSummary) || delA.hit();
            const movedB = !bytesEqual(b.channel.stateSummary(), sharedSummary) || delB.hit();
            if (movedA && movedB) counts['divergentBoth']!++;
            if (!movedA || !movedB) counts['emptySide']!++;
            if (a.engine.collection('items').ids().length > 0 && b.engine.collection('items').ids().length > 0) {
              counts['recordsBoth']!++;
            }
            if (delA.hit() || delB.hit()) counts['textDeleteInDiff']!++;

            // C equals B before the exchange.
            const fullB0 = b.channel.exportUpdates();
            c.channel.applyUpdate(fullB0);
            expect(snapshot(c)).toEqual(snapshot(b));

            // A -> B.
            const preB = b.channel.stateSummary();
            const preBMap = Y.decodeStateVector(preB);
            const sumAMap = Y.decodeStateVector(a.channel.stateSummary());
            const diffAB = a.channel.exportUpdates(preB);
            const fullA = a.channel.exportUpdates();
            expectExactStructs(diffAB, preBMap, sumAMap);
            if (delA.hit()) expect(Y.decodeUpdate(diffAB).ds.clients.size).toBeGreaterThan(0);

            b.channel.applyUpdate(diffAB);
            const bMap = Y.decodeStateVector(b.channel.stateSummary());
            for (const [client, clock] of sumAMap) expect(bMap.get(client) ?? 0).toBeGreaterThanOrEqual(clock);

            // Exactness against C: the same diff makes C equal to B.
            c.channel.applyUpdate(diffAB);
            expect(snapshot(c)).toEqual(snapshot(b));

            // Nothing left to send from A: no structs, and applying it to C
            // (a copy of B) changes nothing and emits nothing.
            const residual = a.channel.exportUpdates(b.channel.stateSummary());
            expect(Y.decodeUpdate(residual).structs).toEqual([]);
            const beforeResidual = snapshot(c);
            const wc = watch(c);
            c.channel.applyUpdate(residual);
            wc.stop();
            expect(wc.seen).toEqual({ updates: 0, subscribers: 0, local: 0 });
            expect(snapshot(c)).toEqual(beforeResidual);

            // B -> A.
            const preA = a.channel.stateSummary();
            const diffBA = b.channel.exportUpdates(preA);
            expectExactStructs(diffBA, Y.decodeStateVector(preA), bMap);
            a.channel.applyUpdate(diffBA);

            const sa = snapshot(a);
            const sb = snapshot(b);
            expect(sa.values).toEqual(sb.values);
            expect(sa.conflicts).toEqual(sb.conflicts);
            expect(sa.summary).toEqual(sb.summary);

            // Idempotence: every export again, on both sides, is a no-op.
            const fullB = b.channel.exportUpdates();
            for (const [r, before] of [
              [a, sa],
              [b, sb],
            ] as const) {
              const w = watch(r);
              for (const u of [diffAB, fullA, diffBA, fullB, fullB0]) r.channel.applyUpdate(u);
              w.stop();
              expect(w.seen).toEqual({ updates: 0, subscribers: 0, local: 0 });
              expect(snapshot(r)).toEqual(before);
            }
          } finally {
            a.engine.destroy();
            b.engine.destroy();
            c.engine.destroy();
          }
        },
      ),
      { seed: 0x2026_1056, numRuns: 200 },
    );

    // Floors are about half the counts measured for this seed (shown after
    // each floor), so a generator change that starves a case fails here.
    const floors: Readonly<Record<string, number>> = {
      divergentBoth: 60, // 121
      emptySide: 40, // 79
      recordsBoth: 60, // 121
      textDeleteInDiff: 32, // 64
    };
    for (const [label, floor] of Object.entries(floors)) expect(counts[label]!, label).toBeGreaterThanOrEqual(floor);
  }, 240_000);
});

function bytesEqual(x: Uint8Array, y: Uint8Array): boolean {
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// ---------------------------------------------------------------------------
// Property 24
// ---------------------------------------------------------------------------

/** A Replica that also exposes the internal server path (`applyRemote`). */
function newBoundReplica(deviceId: string, clientId: number) {
  let clock = 1000;
  let ids = 0;
  const engine = new DocEngine(allPolicies, {
    deviceId,
    clientId,
    now: () => ++clock,
    uuid: () => `${deviceId}-uuid-${++ids}`,
  });
  const binding = createUpdateChannel(engine);
  return { engine, channel: binding.channel, applyRemote: binding.applyRemote };
}
type BoundReplica = ReturnType<typeof newBoundReplica>;

/** Records what one apply triggers on a Replica, including `update` origins and `onError` events. */
function observe(r: BoundReplica) {
  const seen = {
    origins: [] as unknown[],
    subscriberCalls: 0,
    lastSnapshot: undefined as unknown,
    local: 0,
    errors: [] as { kind: string; path?: string }[],
  };
  const onUpdate = (_u: Uint8Array, origin: unknown) => seen.origins.push(origin);
  r.engine.ydoc.on('update', onUpdate);
  const offSub = r.engine.subscribe((v) => {
    seen.subscriberCalls++;
    seen.lastSnapshot = v;
  });
  const offLocal = r.channel.onLocalUpdate(() => seen.local++);
  const offErr = r.engine.onError((e) => seen.errors.push({ kind: e.kind, ...('path' in e ? { path: e.path } : {}) }));
  const stop = () => {
    r.engine.ydoc.off('update', onUpdate);
    offSub();
    offLocal();
    offErr();
  };
  return { seen, stop };
}

const updateKindArb = fc.constantFrom('full', 'diff', 'single', 'merge');
/** How far past the first update X lacks the chosen captured update starts; mostly 0 so it applies. */
const skipArb = fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: fc.nat(), weight: 1 });

// Feature: kit-local-first-sync, Property 24: Channel and server delivery give the same result
describe('Property 24: Channel and server delivery give the same result', () => {
  // The server path tested here is `applyRemote` from `createUpdateChannel`,
  // the entry the SyncSession will use. The SyncSession does not exist yet; the
  // session-level check (an update arriving from the sync server) is deferred
  // to task 12.
  it('applyUpdate (CHANNEL) and applyRemote (SERVER) on identical Replicas give the same state, notifications and errors', () => {
    // **Validates: Requirements 8.8**
    const counts: Record<string, number> = {
      full: 0,
      diff: 0,
      single: 0,
      merge: 0,
      changed: 0,
      unchanged: 0,
      records: 0,
      textDelete: 0,
      pending: 0,
    };

    fc.assert(
      fc.property(
        historyArb,
        fc.boolean(),
        historyArb,
        fc.boolean(),
        fc.nat(),
        updateKindArb,
        skipArb,
        fc.integer({ min: 1, max: 6 }),
        fc.boolean(),
        (baseHistory, sFromBase, sHistory, textTail, prefixN, kind, skip, mergeLen, reverse) => {
          const base = newReplica('device-base', 10);
          const s = newReplica('device-s', 3);
          const x = newBoundReplica('device-x', 4);
          const y = newBoundReplica('device-y', 5);
          try {
            // Base state, and the source S, optionally on top of it.
            for (const e of baseHistory) applyEdit(base.engine, e);
            if (sFromBase) s.channel.applyUpdate(base.channel.exportUpdates());

            // S's own edits, capturing each LOCAL update in order.
            const captured: Uint8Array[] = [];
            const offCapture = s.channel.onLocalUpdate((u) => captured.push(u));
            for (const e of sHistory) applyEdit(s.engine, e);
            // Random text edits rarely delete anything, so half the runs end
            // with an insert and a partial delete of the root notes.
            if (textTail) {
              applyEdit(s.engine, { k: 'notesInsert', at: 0, s: 'ghost' });
              applyEdit(s.engine, { k: 'notesDelete', at: 1, len: 2 });
            }
            offCapture();

            // The base also holds a prefix of S's updates; all of them means
            // X and Y already hold every update S can produce.
            const p = prefixN % (captured.length + 1);
            for (const u of captured.slice(0, p)) base.channel.applyUpdate(u);
            const heldAlready = p === captured.length;

            // X and Y are identical by state: both built from the same full export.
            const baseExport = base.channel.exportUpdates();
            x.channel.applyUpdate(baseExport);
            y.channel.applyUpdate(baseExport);
            expect(snapshot(x)).toEqual(snapshot(y));

            // The update under test. Single and merged updates need captured
            // updates; with none, the full export is used instead.
            let used = kind;
            if ((kind === 'single' || kind === 'merge') && captured.length === 0) used = 'full';
            let update: Uint8Array;
            const start = Math.min(p + skip, captured.length - 1);
            switch (used) {
              case 'full':
                update = s.channel.exportUpdates();
                break;
              case 'diff':
                update = s.channel.exportUpdates(x.channel.stateSummary());
                break;
              case 'single':
                update = captured[start]!;
                break;
              default: {
                // Y.mergeUpdates over a contiguous run of captured updates, in
                // capture order or reversed.
                const slice = captured.slice(start, start + mergeLen);
                update = Y.mergeUpdates(reverse ? slice.reverse() : slice);
              }
            }
            counts[used]!++;

            // Apply: X through the channel, Y through the server path.
            const ox = observe(x);
            const oy = observe(y);
            const del = trackTextDeletes(x.engine);
            x.channel.applyUpdate(update);
            const xAfterApply = { calls: ox.seen.subscriberCalls, snap: ox.seen.lastSnapshot, values: x.engine.values() };
            y.applyRemote(update);
            const yAfterApply = { calls: oy.seen.subscriberCalls, snap: oy.seen.lastSnapshot, values: y.engine.values() };
            del.stop();
            ox.stop();
            oy.stop();

            // Same state on both.
            const sx = snapshot(x);
            const sy = snapshot(y);
            expect(sx.values).toEqual(sy.values);
            expect(sx.conflicts).toEqual(sy.conflicts);
            expect(sx.summary).toEqual(sy.summary);

            // Only the origin differs: CHANNEL on X, SERVER on Y.
            const changed = ox.seen.origins.length > 0;
            expect(oy.seen.origins.length).toBe(ox.seen.origins.length);
            for (const o of ox.seen.origins) expect(o).toBe(CHANNEL);
            for (const o of oy.seen.origins) expect(o).toBe(SERVER);
            expect(ox.seen.local).toBe(ox.seen.origins.length);
            expect(oy.seen.local).toBe(0);
            if (heldAlready) expect(changed).toBe(false);

            // Subscribers were notified before each apply returned, exactly
            // when the doc changed, with the Replica's values right after.
            expect(xAfterApply.calls).toBe(yAfterApply.calls);
            expect(xAfterApply.calls > 0).toBe(changed);
            if (changed) {
              expect(xAfterApply.snap).toEqual(xAfterApply.values);
              expect(yAfterApply.snap).toEqual(yAfterApply.values);
            }

            // Same onError events; none for valid kit updates.
            expect(ox.seen.errors).toEqual(oy.seen.errors);
            expect(ox.seen.errors).toEqual([]);

            // Re-applying through the other path changes nothing.
            const wx = watch(x);
            const wy = watch(y);
            x.applyRemote(update);
            y.channel.applyUpdate(update);
            wx.stop();
            wy.stop();
            expect(wx.seen).toEqual({ updates: 0, subscribers: 0, local: 0 });
            expect(wy.seen).toEqual({ updates: 0, subscribers: 0, local: 0 });
            expect(snapshot(x)).toEqual(sx);
            expect(snapshot(y)).toEqual(sy);

            counts[changed ? 'changed' : 'unchanged']!++;
            if (Object.keys(x.engine.values().items).length > 0) counts['records']!++;
            if (del.hit()) counts['textDelete']!++;
            if (x.engine.ydoc.store.pendingStructs !== null) counts['pending']!++;
          } finally {
            base.engine.destroy();
            s.engine.destroy();
            x.engine.destroy();
            y.engine.destroy();
          }
        },
      ),
      { seed: 0x2026_1057, numRuns: 200 },
    );

    // Floors are about half the counts measured for this seed (shown after
    // each floor). `pending` (an update applied ahead of the updates it
    // depends on, 10 runs) is counted for information and has no floor.
    const floors: Readonly<Record<string, number>> = {
      full: 32, // 65
      diff: 24, // 49
      single: 21, // 43
      merge: 21, // 43
      changed: 65, // 130
      unchanged: 35, // 70
      records: 73, // 146
      textDelete: 33, // 67
    };
    for (const [label, floor] of Object.entries(floors)) expect(counts[label]!, label).toBeGreaterThanOrEqual(floor);
  }, 240_000);
});

// ---------------------------------------------------------------------------
// Property 14
// ---------------------------------------------------------------------------

/** Origin for loaded updates on reload, standing in for the storage provider's origin. */
const LOADED = Symbol('test:loaded');

/**
 * 0 to 200 edits. `size: 'max'` lets lengths reach 200 (the default size caps
 * generated arrays far below that), and the empty history has its own branch.
 */
const longHistoryArb = fc.oneof(
  { arbitrary: fc.constant([] as Edit[]), weight: 1 },
  { arbitrary: fc.array(editArb, { minLength: 1, maxLength: 200, size: 'max' }), weight: 6 },
);

// Feature: kit-local-first-sync, Property 14: Full-state export round-trips
describe('Property 14: Full-state export round-trips', () => {
  it('a full export into an empty Replica, and a save/reload through a MemoryLocalStore, give the same values and conflicts', async () => {
    // **Validates: Requirements 4.5, 8.6, 8.10**
    const roomId = 'room-p14';
    const counts: Record<string, number> = {
      ops150: 0,
      empty: 0,
      conflicts: 0,
      fullState: 0,
      records: 0,
      textDelete: 0,
    };

    await fc.assert(
      fc.asyncProperty(
        longHistoryArb,
        // An early split often comes before S's first claim, so the two
        // sides' claims stay concurrent.
        fc.oneof(fc.nat(8), fc.nat()),
        fc.nat(15),
        fc.boolean(),
        fc.option(fc.nat(), { nil: undefined }),
        async (edits, splitN, peerLenN, peerClaims, fullAtN) => {
          // Edits [0, split) on S, then S's state goes to the peer P;
          // [split, split + peerLen) on P, the rest on S; then P merges into
          // S through the channel. Claims made on both sides after the split
          // are concurrent, which is how `conflicts()` becomes non-empty.
          const split = splitN % (edits.length + 1);
          const peerLen = Math.min(peerLenN, edits.length - split);
          const peerEdits = edits.slice(split, split + peerLen);
          if (peerClaims && peerEdits.length > 0) peerEdits[0] = { k: 'claimLead' };
          const sEdits = [...edits.slice(0, split), ...edits.slice(split + peerLen)];
          // With `peerClaims`, both sides claim the lead right after the split.
          if (peerClaims && peerEdits.length > 0 && split < sEdits.length) sEdits[split] = { k: 'claimLead' };
          // `fullAt` is a position in S's edits (0..sEdits.length, the last
          // one being after the merge) where the store also gets a full state.
          const fullAt = fullAtN === undefined ? undefined : fullAtN % (sEdits.length + 1);

          const s = newReplica('device-s', 3);
          const p = newReplica('device-p', 2);
          const r = newReplica('device-r', 7);
          const tracker = createUnsentTracker(s.engine);
          const store = new MemoryLocalStore();
          const writes: Promise<void>[] = [];
          const onUpdate = (u: Uint8Array) => writes.push(store.saveUpdate(roomId, u));
          s.engine.ydoc.on('update', onUpdate);
          const del = trackTextDeletes(s.engine);
          let reloaded: Engine | undefined;
          let reloadedTracker: ReturnType<typeof createUnsentTracker> | undefined;
          try {
            const sEdit = (i: number) => {
              if (i === fullAt) writes.push(store.storeFullState(roomId, Y.encodeStateAsUpdate(s.engine.ydoc)));
              applyEdit(s.engine, sEdits[i]!);
            };
            for (let i = 0; i < split; i++) sEdit(i);
            p.channel.applyUpdate(s.channel.exportUpdates());
            for (const e of peerEdits) applyEdit(p.engine, e);
            for (let i = split; i < sEdits.length; i++) sEdit(i);
            s.channel.applyUpdate(p.channel.exportUpdates());
            if (fullAt === sEdits.length) {
              writes.push(store.storeFullState(roomId, Y.encodeStateAsUpdate(s.engine.ydoc)));
            }
            writes.push(store.writePendingRows(roomId, tracker.toRows(roomId)));
            await Promise.all(writes);
            del.stop();

            const sValues = s.engine.values();
            const sConflicts = s.engine.conflicts();
            const sSummary = s.channel.stateSummary();
            if (edits.length >= 150) counts['ops150']!++;
            if (edits.length === 0) counts['empty']!++;
            if (sConflicts.length > 0) counts['conflicts']!++;
            if (fullAt !== undefined) counts['fullState']!++;
            if (Object.keys(sValues.items).length > 0) counts['records']!++;
            if (del.hit()) counts['textDelete']!++;

            // Channel path: full export into an empty Replica.
            r.channel.applyUpdate(s.channel.exportUpdates());
            expect(r.engine.values()).toEqual(sValues);
            expect(r.engine.conflicts()).toEqual(sConflicts);
            expect(r.channel.stateSummary()).toEqual(sSummary);

            // LocalStore path: reload into a fresh engine with a new client id.
            const loaded = await store.load(roomId);
            const fresh = new DocEngine(allPolicies, { deviceId: 'device-s' });
            reloaded = fresh;
            reloadedTracker = createUnsentTracker(fresh);
            for (const u of loaded.updates) Y.applyUpdate(fresh.ydoc, u, LOADED);
            reloadedTracker.fromRows(loaded.pendingRows, Y.encodeStateVector(fresh.ydoc));
            expect(fresh.ydoc.clientID).not.toBe(s.engine.ydoc.clientID);
            expect(fresh.values()).toEqual(sValues);
            expect(fresh.conflicts()).toEqual(sConflicts);
            expect(Y.encodeStateVector(fresh.ydoc)).toEqual(sSummary);
            expect(reloadedTracker.unsentCount()).toBe(tracker.unsentCount());
            expect(reloadedTracker.toRows(roomId)).toEqual(tracker.toRows(roomId));

            // No operations: both paths give the schema defaults.
            if (edits.length === 0) {
              const blank = new DocEngine(allPolicies, { deviceId: 'device-blank' });
              try {
                expect(r.engine.values()).toEqual(blank.values());
                expect(fresh.values()).toEqual(blank.values());
                expect(fresh.conflicts()).toEqual([]);
              } finally {
                blank.destroy();
              }
            }
          } finally {
            s.engine.ydoc.off('update', onUpdate);
            del.stop();
            tracker.destroy();
            reloadedTracker?.destroy();
            reloaded?.destroy();
            s.engine.destroy();
            p.engine.destroy();
            r.engine.destroy();
          }
        },
      ),
      { seed: 0x2026_105b, numRuns: 200 },
    );

    // Floors are about half the counts measured for this seed (shown after
    // each floor), so a generator change that starves a case fails here.
    const floors: Readonly<Record<string, number>> = {
      ops150: 20, // 41
      empty: 15, // 30
      conflicts: 29, // 59
      fullState: 85, // 171
      records: 81, // 162
      textDelete: 67, // 135
    };
    for (const [label, floor] of Object.entries(floors)) expect(counts[label]!, label).toBeGreaterThanOrEqual(floor);
  }, 240_000);
});
