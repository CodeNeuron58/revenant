import { closeDoc, openDoc } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { campDoc } from './camp.doc';
import { SEED_NEED_IDS, SEED_UPDATE } from './seed';

// Fixed seed so any failure replays (testing steering).
const PARAMS = { seed: 0x5eed02, numRuns: 100 } as const;

const scenario = fc
  .array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 5 })
  .chain((applications) =>
    fc.record({
      applications: fc.constant(applications),
      // Exchanges in generated order, duplicates allowed.
      exchanges: fc.array(
        fc.tuple(fc.nat({ max: applications.length - 1 }), fc.nat({ max: applications.length - 1 })),
        { maxLength: 12 },
      ),
    }),
  );

describe('Feature: lantern, Property 2: Seed_Update is idempotent across replicas', () => {
  /** **Validates: Requirements 2.5** */
  it('every Camp_Doc ends with exactly the 15 seeded needs', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ applications, exchanges }) => {
        const docs = applications.map(() => openDoc(campDoc, { roomId: 'camp-7' }));
        try {
          await Promise.all(docs.map((d) => d.ready));
          docs.forEach((doc, i) => {
            for (let k = 0; k < (applications[i] ?? 0); k++) doc.channel.applyUpdate(SEED_UPDATE);
          });
          const exchange = (from: number, to: number): void => {
            const a = docs[from];
            const b = docs[to];
            if (a === undefined || b === undefined || a === b) return;
            b.channel.applyUpdate(a.channel.exportUpdates(b.channel.stateSummary()));
          };
          for (const [from, to] of exchanges) exchange(from, to);
          // Then every pair, so all replicas hold the same updates.
          for (let from = 0; from < docs.length; from++) for (let to = 0; to < docs.length; to++) exchange(from, to);

          const expected = [...SEED_NEED_IDS].sort();
          for (const doc of docs) {
            const ids = doc.collection('needs').ids();
            expect(ids).toHaveLength(15);
            expect([...ids].sort()).toEqual(expected);
          }
          const first = docs[0]?.values();
          for (const doc of docs) expect(doc.values()).toEqual(first);
        } finally {
          await Promise.all(docs.map((d) => closeDoc(d)));
        }
      }),
      PARAMS,
    );
  }, 30_000);
});
