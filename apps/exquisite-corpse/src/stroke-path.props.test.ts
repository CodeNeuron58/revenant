import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isStrokeValue, MAX_POINTS, MAX_SIZE, MIN_SIZE, type Point, type StrokeValue } from './corpse.doc';
import { extractNeckStrip } from './neck-strip';
import { strokePath } from './stroke-path';

// Fixed seed so any failure replays (testing steering).
const PARAMS = { seed: 0x5a7e06, numRuns: 150 } as const;

const coord = (min: number, max: number) =>
  fc.oneof(fc.constantFrom(min, max), fc.double({ min, max, noNaN: true }));
const pressure = coord(0, 1);
const point: fc.Arbitrary<Point> = fc.tuple(coord(0, 1000), coord(0, 600), pressure);
const bandPoint: fc.Arbitrary<Point> = fc.tuple(coord(0, 1000), coord(540, 600), pressure);
const size = fc.integer({ min: MIN_SIZE, max: MAX_SIZE });

// Includes repeated identical points, which perfect-freehand must still outline.
const pointsOf = (p: fc.Arbitrary<Point>) =>
  fc.oneof(
    { weight: 6, arbitrary: fc.array(p, { minLength: 2, maxLength: 40 }) },
    { weight: 2, arbitrary: fc.tuple(p, fc.integer({ min: 2, max: 20 })).map(([q, n]) => Array.from({ length: n }, () => q)) },
    { weight: 1, arbitrary: fc.array(p, { minLength: MAX_POINTS, maxLength: MAX_POINTS }) },
  );

const guardStroke: fc.Arbitrary<StrokeValue> = fc
  .record({ points: pointsOf(point), size })
  .filter((s) => isStrokeValue(s));
// A Part_Above stroke with at least one band point, so it yields at least one run.
const bandStroke: fc.Arbitrary<StrokeValue> = fc
  .tuple(pointsOf(fc.oneof(bandPoint, point)), bandPoint, size)
  .map(([pts, b, s]) => ({ points: [...pts.slice(0, MAX_POINTS - 1), b], size: s }));

// Plain boolean checks: a 1000-point stroke outlines to ~18 000 points, and one
// expect() per number is far too slow.
const NUMBER = /^-?\d+\.\d{2}$/;
function wellFormed(d: string): boolean {
  if (d.length === 0 || !d.startsWith('M') || !d.endsWith('Z')) return false;
  const numbers = d.split(/\s+/).filter((t) => t !== 'M' && t !== 'Q' && t !== 'Z');
  return numbers.length > 0 && numbers.every((t) => NUMBER.test(t) && Number.isFinite(Number(t)));
}
function expectWellFormed(d: string): void {
  expect(wellFormed(d), d.slice(0, 200)).toBe(true);
}

describe('Feature: exquisite-corpse, Property 6: Stroke paths are well formed', () => {
  // **Validates: Requirements 5.3**
  it('gives a non-empty M…Z path with only finite numbers for guard-accepted strokes and Neck_Strip runs', () => {
    fc.assert(
      fc.property(guardStroke, bandStroke, (stroke, above) => {
        expectWellFormed(strokePath(stroke));
        const runs = extractNeckStrip([above]);
        expect(runs.length).toBeGreaterThan(0);
        for (const run of runs) expectWellFormed(strokePath(run));
      }),
      PARAMS,
    );
  }, 30_000);
});
