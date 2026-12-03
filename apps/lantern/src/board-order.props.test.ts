import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type BoardNeed, offeredUrgencies, orderBoard, URGENCY_LEVELS, type UrgencyLevel, urgencyLabel } from './board-order';

// Fixed seeds so any failure replays (testing steering).
const P4 = { seed: 0x0b0a4d04, numRuns: 200 } as const;
const P5 = { seed: 0x0b0a4d05, numRuns: 100 } as const;

// Small pools force ties: shared urgency, shared titles, equal titles with
// different ids. Titles mix case and non-ASCII so code-unit order differs
// from locale order.
const titlePool = fc.constantFrom('Tarps', 'tarps', 'Água', 'Zinc', 'water', 'Water', 'ä', 'a', '', '\u{1F4A7}', '\uFFFD');
const needArb = fc.record({
  title: titlePool,
  needed: fc.integer({ min: -10, max: 10 }),
  urgency: fc.constantFrom<UrgencyLevel>(0, 1, 2, 3),
});
const needsArb = fc
  .uniqueArray(fc.stringMatching(/^[A-Za-z0-9-]{1,4}$/), { maxLength: 25 })
  .chain((ids) =>
    fc.tuple(...ids.map((id) => needArb.map((n): BoardNeed => ({ id, ...n })))),
  )
  .map((needs) => [...needs]);

const lt = (a: string, b: string): boolean => a < b;

function inOrder(a: BoardNeed, b: BoardNeed): boolean {
  if (a.urgency !== b.urgency) return a.urgency > b.urgency;
  if (a.title !== b.title) return lt(a.title, b.title);
  return lt(a.id, b.id);
}

describe('Feature: lantern, Property 4: Board ordering is a permutation ordered by urgency, title, id', () => {
  /** **Validates: Requirements 3.1, 3.2, 3.3** */
  it('splits by needed, sorts each section, keeps every need once, and ignores input order', () => {
    fc.assert(
      fc.property(needsArb, fc.func(fc.integer()), (needs, key) => {
        const snapshot = JSON.stringify(needs);
        const { active, met } = orderBoard(needs);
        expect(JSON.stringify(needs)).toBe(snapshot);

        // Permutation: every input need exactly once, by reference.
        const all = [...active, ...met];
        expect(all).toHaveLength(needs.length);
        expect(new Set(all)).toEqual(new Set(needs));

        for (const n of active) expect(n.needed > 0).toBe(true);
        for (const n of met) expect(n.needed <= 0).toBe(true);
        for (const section of [active, met]) {
          for (let i = 1; i < section.length; i++) {
            expect(inOrder(section[i - 1] as BoardNeed, section[i] as BoardNeed)).toBe(true);
          }
        }

        // Any input order gives the same lists.
        const shuffled = needs
          .map((n, i) => ({ n, k: key(n.id, i) }))
          .sort((a, b) => a.k - b.k)
          .map(({ n }) => n);
        const again = orderBoard(shuffled);
        expect(again.active).toEqual(active);
        expect(again.met).toEqual(met);
      }),
      P4,
    );
  });
});

describe('Feature: lantern, Property 5: Urgency labels and offered levels', () => {
  /** **Validates: Requirements 3.5, 3.9** */
  it('gives four distinct labels and offers only the levels above current', () => {
    const labels = URGENCY_LEVELS.map(urgencyLabel);
    expect(new Set(labels).size).toBe(4);
    expect(new Set(labels)).toEqual(new Set(['low', 'medium', 'high', 'critical']));
    fc.assert(
      fc.property(fc.constantFrom<UrgencyLevel>(0, 1, 2, 3), (current) => {
        expect(['low', 'medium', 'high', 'critical']).toContain(urgencyLabel(current));
        const offered = offeredUrgencies(current);
        expect(offered).toEqual(URGENCY_LEVELS.filter((l) => l > current));
        for (let i = 1; i < offered.length; i++) expect((offered[i] as number) > (offered[i - 1] as number)).toBe(true);
        for (const l of offered) expect(l > current).toBe(true);
      }),
      P5,
    );
  });
});
