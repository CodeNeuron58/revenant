import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { orderDeliveries, type DeliveryEntry } from './deliveries';

// Fixed seed so any failure replays (testing steering).
const P12 = { seed: 0x5ca1e0c, numRuns: 100 } as const;

// A small `at` range and short ids so equal timestamps (and id ties broken
// by id) come up often. Ids are unique, as log entry ids are.
const entries = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 3 }), { maxLength: 25 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          id: fc.constant(id),
          at: fc.integer({ min: 0, max: 3 }),
          by: fc.constantFrom('dev-a', 'dev-b'),
          value: fc.record({ needId: fc.constantFrom('n1', 'n2'), quantity: fc.integer({ min: 1, max: 100000 }) }),
        }),
      ),
    ),
  )
  .map((list): DeliveryEntry[] => [...list]);

/** Reference: newest first, then id descending by code units. */
function reference(a: DeliveryEntry, b: DeliveryEntry): number {
  if (a.at > b.at) return -1;
  if (a.at < b.at) return 1;
  if (a.id > b.id) return -1;
  if (a.id < b.id) return 1;
  return 0;
}

describe('Feature: lantern, Property 12: Delivery log ordering', () => {
  /** **Validates: Requirements 7.3** */
  it('returns each entry once, sorted by at then id descending, for any input order', () => {
    fc.assert(
      fc.property(
        entries.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length }))),
        ([list, shuffled]) => {
          const snapshot = [...list];
          const ordered = orderDeliveries(list);
          expect(list).toEqual(snapshot);
          // Permutation: same entries, each exactly once.
          expect(ordered.length).toBe(list.length);
          expect(new Set(ordered).size).toBe(list.length);
          for (const e of list) expect(ordered).toContain(e);
          // Matches the reference comparator.
          expect(ordered).toEqual([...list].sort(reference));
          for (let i = 1; i < ordered.length; i++) {
            const prev = ordered[i - 1];
            const cur = ordered[i];
            if (prev !== undefined && cur !== undefined) expect(reference(prev, cur)).toBeLessThan(0);
          }
          // Input order does not matter.
          expect(orderDeliveries(shuffled)).toEqual(ordered);
        },
      ),
      P12,
    );
  });
});
