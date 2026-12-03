import { closeDoc, openDoc } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { campDoc } from './camp.doc';
import { recordDelivery } from './deliveries';
import { SEED_NEED_IDS, SEED_UPDATE } from './seed';

// Fixed seed so any failure replays (testing steering).
const P13 = { seed: 0x5ca1e0d, numRuns: 100 } as const;

const scenario = fc.integer({ min: 2, max: 5 }).chain((replicas) =>
  fc.record({
    replicas: fc.constant(replicas),
    // Each delivery: its origin doc, a seeded need and a valid quantity.
    recorded: fc.array(
      fc.record({
        origin: fc.nat({ max: replicas - 1 }),
        needId: fc.constantFrom(...SEED_NEED_IDS),
        quantity: fc.integer({ min: 1, max: 100000 }),
      }),
      { maxLength: 15 },
    ),
    // Byte deliveries in generated order; a pair may repeat, and `twice`
    // delivers the same bytes again, so replicas see duplicates.
    deliveries: fc.array(
      fc.tuple(fc.nat({ max: replicas - 1 }), fc.nat({ max: replicas - 1 }), fc.boolean()),
      { maxLength: 20 },
    ),
  }),
);

describe('Feature: lantern, Property 13: Deliveries converge with each delivery exactly once', () => {
  /** **Validates: Requirements 7.6** */
  it('every Camp_Doc holds every recorded delivery exactly once after any exchange order', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ replicas, recorded, deliveries }) => {
        const docs = Array.from({ length: replicas }, () => openDoc(campDoc, { roomId: 'camp-test' }));
        try {
          await Promise.all(docs.map((d) => d.ready));
          for (const d of docs) d.channel.applyUpdate(SEED_UPDATE);
          const seeded = new Set((docs[0]?.values().deliveries ?? []).map((e) => e.id));

          // Each delivery is appended exactly once, on its origin doc.
          for (const r of recorded) {
            const doc = docs[r.origin];
            if (doc === undefined) throw new Error('no doc');
            expect(recordDelivery(doc, r.needId, r.quantity)).toEqual({ ok: true });
          }
          // The entries each origin wrote, by id.
          const made = new Map<string, { needId: string; quantity: number }>();
          for (const d of docs) for (const e of d.values().deliveries) if (!seeded.has(e.id)) made.set(e.id, e.value);
          expect(made.size).toBe(recorded.length);

          // Full-state bytes, delivered in generated order, some twice.
          const full = docs.map((d) => d.channel.exportUpdates());
          for (const [from, to, twice] of deliveries) {
            const bytes = full[from];
            const target = docs[to];
            if (bytes === undefined || target === undefined || from === to) continue;
            target.channel.applyUpdate(bytes);
            if (twice) target.channel.applyUpdate(bytes);
          }
          // Then every pair, then every full state again.
          for (const b of docs) for (const a of docs) if (a !== b) b.channel.applyUpdate(a.channel.exportUpdates(b.channel.stateSummary()));
          for (const d of docs) for (const bytes of full) d.channel.applyUpdate(bytes);

          for (const d of docs) {
            const log = d.values().deliveries.filter((e) => !seeded.has(e.id));
            expect(log.length).toBe(recorded.length);
            expect(new Set(log.map((e) => e.id))).toEqual(new Set(made.keys()));
            for (const e of log) expect(e.value).toEqual(made.get(e.id));
          }
        } finally {
          await Promise.all(docs.map((d) => closeDoc(d)));
        }
      }),
      P13,
    );
  }, 30_000);
});
