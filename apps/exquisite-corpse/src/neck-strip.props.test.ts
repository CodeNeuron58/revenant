import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_SIZE, MIN_SIZE, type Point } from './corpse.doc';
import { extractNeckStrip, NECK_TOP, type StripStroke } from './neck-strip';

// Fixed seed so any failure replays (testing steering).
const PARAMS = { seed: 0x2ec7a7, numRuns: 200 } as const;

const pressure = fc.double({ min: 0, max: 1, noNaN: true });
const x = fc.double({ min: 0, max: 1000, noNaN: true });
// Biased toward the band and its edges.
const biasedY = fc.oneof(
  fc.constantFrom(539.9, 539.99, 540, 600, 0),
  fc.double({ min: 540, max: 600, noNaN: true }),
  fc.double({ min: 0, max: 600, noNaN: true }),
);
const aboveY = fc.oneof(fc.constant(539.99), fc.double({ min: 0, max: 539.99, noNaN: true }));
const size = fc.integer({ min: MIN_SIZE, max: MAX_SIZE });

const strokeWith = (y: fc.Arbitrary<number>): fc.Arbitrary<StripStroke> =>
  fc.record({ points: fc.array(fc.tuple(x, y, pressure), { minLength: 2, maxLength: 40 }), size });

const strokes = fc.oneof(
  { weight: 4, arbitrary: fc.array(strokeWith(biasedY), { maxLength: 6 }) },
  { weight: 1, arbitrary: fc.array(strokeWith(aboveY), { maxLength: 4 }) },
);

const inBand = (p: Point) => p[1] >= 540 && p[1] <= 600;

function countSegments(points: readonly Point[]): number {
  let n = 0;
  let prev = false;
  for (const p of points) {
    const cur = inBand(p);
    if (cur && !prev) n++;
    prev = cur;
  }
  return n;
}

describe('Feature: exquisite-corpse, Property 7: Neck_Strip holds exactly the translated band points', () => {
  // **Validates: Requirements 6.3, 6.5, 6.6**
  it('keeps each band point once, in order, shifted by -540, and nothing else', () => {
    fc.assert(
      fc.property(strokes, (input) => {
        const all = extractNeckStrip(input);
        const perStroke = input.map((s) => extractNeckStrip([s]));
        expect(all).toEqual(perStroke.flat());

        input.forEach((s, i) => {
          const runs = perStroke[i] ?? [];
          const expected = s.points.filter(inBand).map(([px, py, pp]): Point => [px, py - NECK_TOP, pp]);
          expect(runs.flatMap((r) => r.points)).toEqual(expected);
          expect(runs).toHaveLength(countSegments(s.points));
          for (const r of runs) {
            expect(r.size).toBe(s.size);
            expect(r.points.length).toBeGreaterThan(0);
            for (const p of r.points) {
              expect(p[1]).toBeGreaterThanOrEqual(0);
              expect(p[1]).toBeLessThanOrEqual(60);
            }
          }
        });

        if (!input.some((s) => s.points.some(inBand))) expect(all).toEqual([]);
      }),
      PARAMS,
    );
  });
});
