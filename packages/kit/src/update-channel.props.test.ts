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
