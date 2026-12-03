import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isStrokeValue, MAX_POINTS, type Point } from './corpse.doc';
import { clampPoint, finishGesture, STROKE_SIZE, toCanvasPoint, type PointerSample, type RectLike } from './pointer';

// Fixed seed so any failure replays (testing steering).
const PARAMS = { seed: 0x9e57a2, numRuns: 150 } as const;

const finite = (min: number, max: number) => fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

const rect: fc.Arbitrary<RectLike> = fc.record({
  left: finite(-2000, 2000),
  top: finite(-2000, 2000),
  width: fc.oneof(fc.constant(Number.MIN_VALUE * 1e10), finite(1e-3, 4000)).filter((w) => w > 0),
  height: fc.oneof(fc.constant(Number.MIN_VALUE * 1e10), finite(1e-3, 4000)).filter((h) => h > 0),
});

// Client offset as a fraction of the rect: inside is 0..1, outside goes to -1..2.
const fraction = fc.oneof(fc.constantFrom(0, 1, -0.0001, 1.0001), finite(-1, 2));
// Pressure may be out of range or non-finite; toCanvasPoint falls back to 0.5.
const pressure = fc.oneof(finite(0, 1), finite(-2, 3), fc.constantFrom(Number.NaN, Infinity, -Infinity));
const rawSample = fc.tuple(fraction, fraction, pressure);

const gesture = fc.oneof(
  { weight: 3, arbitrary: fc.array(rawSample, { minLength: 0, maxLength: 3 }) },
  { weight: 4, arbitrary: fc.array(rawSample, { minLength: 2, maxLength: 60 }) },
  { weight: 2, arbitrary: fc.array(rawSample, { minLength: 990, maxLength: 1200 }) },
);

describe('Feature: exquisite-corpse, Property 2: Finished gestures are clamped, capped and guarded', () => {
  // **Validates: Requirements 3.4, 3.5**
  it('is null exactly below 2 captured points; otherwise guarded, capped at 1000 and clamped', () => {
    fc.assert(
      fc.property(rect, gesture, (r, raw) => {
        const captured: Point[] = [];
        for (const [fx, fy, p] of raw) {
          const s: PointerSample = { clientX: r.left + fx * r.width, clientY: r.top + fy * r.height, pressure: p, rect: r };
          const pt = toCanvasPoint(s);
          if (pt !== null) captured.push(pt);
        }
        // A positive rect and finite client coordinates always map to a point.
        expect(captured.length).toBe(raw.length);
        const result = finishGesture(captured);
        if (captured.length < 2) {
          expect(result).toBeNull();
          return;
        }
        expect(result).not.toBeNull();
        if (result === null) return;
        expect(isStrokeValue(result)).toBe(true);
        expect(result.size).toBe(STROKE_SIZE);
        expect(result.points).toHaveLength(Math.min(captured.length, MAX_POINTS));
        // One expect for the whole array: one per point is too slow at 1000 points.
        expect(result.points).toEqual(captured.slice(0, MAX_POINTS).map(clampPoint));
      }),
      PARAMS,
    );
  });
});
