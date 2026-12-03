import { closeDoc, openDoc } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { campDoc } from './camp.doc';
import { QUANTITY_STEPS, type QuantityStep } from './quantity';

// Fixed seed so any failure replays (testing steering).
const P8 = { seed: 0x5ca1e08, numRuns: 100 } as const;

const scenario = fc.integer({ min: 2, max: 5 }).chain((replicas) =>
  fc.record({
    replicas: fc.constant(replicas),
    start: fc.integer({ min: 0, max: 20 }),
    // Each step: its value and the doc it is incremented on.
    steps: fc.array(
      fc.tuple(fc.constantFrom<QuantityStep>(...QUANTITY_STEPS), fc.nat({ max: replicas - 1 })),
      { maxLength: 20 },
    ),
    // Byte deliveries in generated order; the same pair may repeat, so the
    // same bytes reach a replica more than once.
    deliveries: fc.array(
      fc.tuple(fc.nat({ max: replicas - 1 }), fc.nat({ max: replicas - 1 }), fc.boolean()),
      { maxLength: 20 },
    ),
  }),
);

describe('Feature: lantern, Property 8: Quantity converges to seed plus the sum of steps', () => {
  /** **Validates: Requirements 4.6** */
  it('every Camp_Doc ends with start + sum(steps), with duplicate and reordered deliveries', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ replicas, start, steps, deliveries }) => {
        const docs = Array.from({ length: replicas }, () => openDoc(campDoc, { roomId: 'camp-test' }));
        try {
          await Promise.all(docs.map((d) => d.ready));
          const origin = docs[0];
          if (origin === undefined) throw new Error('no doc');
          const need = origin.collection('needs').create({ title: 'Tarps', unit: 'pieces', needed: start, urgency: 1 });
          const seedBytes = origin.channel.exportUpdates();
          for (const d of docs.slice(1)) d.channel.applyUpdate(seedBytes);

          // Each step is incremented exactly once, on its origin doc.
          for (const [step, at] of steps) docs[at]?.collection('needs').get(need.id)?.fields.needed.increment(step);

          // Capture full-state bytes, then deliver them in generated order;
          // optionally deliver the same bytes twice.
          const full = docs.map((d) => d.channel.exportUpdates());
          for (const [from, to, twice] of deliveries) {
            const bytes = full[from];
            const target = docs[to];
            if (bytes === undefined || target === undefined || from === to) continue;
            target.channel.applyUpdate(bytes);
            if (twice) target.channel.applyUpdate(bytes);
          }
          // Then every pair (in reverse order, then forward), so all hold the same updates.
          for (let from = docs.length - 1; from >= 0; from--) {
            for (let to = 0; to < docs.length; to++) {
              const a = docs[from];
              const b = docs[to];
              if (a === undefined || b === undefined || a === b) continue;
              b.channel.applyUpdate(a.channel.exportUpdates(b.channel.stateSummary()));
            }
          }
          for (const d of docs) for (const bytes of full) d.channel.applyUpdate(bytes);

          const expected = start + steps.reduce((sum, [step]) => sum + step, 0);
          for (const d of docs) expect(d.values().needs[need.id]?.needed).toBe(expected);
        } finally {
          await Promise.all(docs.map((d) => closeDoc(d)));
        }
      }),
      P8,
    );
  }, 30_000);
});
