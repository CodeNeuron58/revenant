import { closeDoc, openDoc } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { corpseDoc } from './corpse.doc';
import type { CorpseRevenantDoc } from './corpse-session';
import { SEED_CREATURE_IDS, SEED_UPDATE } from './seed';

// Fixed seed so failures replay (testing steering).
const P13 = { seed: 0x5eed13, numRuns: 100 } as const;

type Delivery = [from: number, to: number, twice: boolean];

/** Creature values keyed by sorted id, so key insertion order cannot matter. */
function canonical(doc: CorpseRevenantDoc): string {
  const creatures = doc.values().creatures;
  return JSON.stringify(
    Object.keys(creatures)
      .sort()
      .map((id) => [id, creatures[id]]),
  );
}

describe('Feature: exquisite-corpse, Property 13: The seed is idempotent', () => {
  /** **Validates: Requirements 8.6** */
  it('any number of seed applications and repeated byte exchanges leave exactly the three seed creatures everywhere', async () => {
    const scenario = fc.integer({ min: 1, max: 4 }).chain((n) =>
      fc.record({
        counts: fc.array(fc.integer({ min: 1, max: 3 }), { minLength: n, maxLength: n }),
        plan: fc.array(fc.tuple(fc.nat({ max: n - 1 }), fc.nat({ max: n - 1 }), fc.boolean()), { maxLength: 12 }),
      }),
    );
    await fc.assert(
      fc.asyncProperty(scenario, async ({ counts, plan }) => {
        const docs: CorpseRevenantDoc[] = [];
        try {
          for (let i = 0; i < counts.length; i++) docs.push(openDoc(corpseDoc, { roomId: 'corpse-p13' }));
          await Promise.all(docs.map((d) => d.ready));
          docs.forEach((d, i) => {
            for (let k = 0; k < (counts[i] ?? 1); k++) d.channel.applyUpdate(SEED_UPDATE);
          });

          // Generated deliveries of the sender's current state; `twice` repeats the same bytes.
          for (const [from, to, twice] of plan as readonly Delivery[]) {
            const a = docs[from];
            const b = docs[to];
            if (a === undefined || b === undefined || a === b) continue;
            const bytes = a.channel.exportUpdates();
            b.channel.applyUpdate(bytes);
            if (twice) b.channel.applyUpdate(bytes);
          }
          // Full pairwise exchange.
          for (const b of docs) for (const a of docs) if (a !== b) b.channel.applyUpdate(a.channel.exportUpdates(b.channel.stateSummary()));

          const first = canonical(docs[0] as CorpseRevenantDoc);
          for (const d of docs) {
            const ids = Object.keys(d.values().creatures);
            expect(ids).toHaveLength(3);
            expect(new Set(ids)).toEqual(new Set(SEED_CREATURE_IDS));
            expect(canonical(d)).toBe(first);
          }
        } finally {
          await Promise.all(docs.map((d) => closeDoc(d)));
        }
      }),
      P13,
    );
  }, 30_000);
});
