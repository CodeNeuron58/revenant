import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isStrokeValue, MAX_POINTS, MAX_SIZE, MIN_SIZE, type Point, type StrokeValue } from './corpse.doc';

// Fixed seed so any failure replays (testing steering).
const PARAMS = { seed: 0xc0e95e, numRuns: 200 } as const;

const coord = (max: number) => fc.oneof(fc.constantFrom(0, max), fc.double({ min: 0, max, noNaN: true }));
const validPoint: fc.Arbitrary<Point> = fc.tuple(coord(1000), coord(600), coord(1));
const validSize = fc.integer({ min: MIN_SIZE, max: MAX_SIZE });
const validPoints = fc.oneof(
  { weight: 8, arbitrary: fc.array(validPoint, { minLength: 2, maxLength: 40 }) },
  { weight: 1, arbitrary: fc.array(validPoint, { minLength: MAX_POINTS, maxLength: MAX_POINTS }) },
);
const validStroke: fc.Arbitrary<StrokeValue> = fc.record({ points: validPoints, size: validSize });

function nullProto(s: StrokeValue): object {
  const o = Object.create(null) as Record<string, unknown>;
  o['points'] = s.points;
  o['size'] = s.size;
  return o;
}

const nonFinite = fc.constantFrom(Number.NaN, Infinity, -Infinity);
const outOfRange = (max: number) =>
  fc.oneof(fc.double({ max: -1e-6, noNaN: true, noDefaultInfinity: true }), fc.double({ min: max + 1e-6, noNaN: true, noDefaultInfinity: true }));

// A point with exactly one defect.
const badPoint: fc.Arbitrary<unknown> = fc.oneof(
  fc.tuple(validPoint, fc.integer({ min: 0, max: 2 }), nonFinite).map(([p, i, v]) => {
    const q: unknown[] = [...p];
    q[i] = v;
    return q;
  }),
  fc.tuple(validPoint, outOfRange(1000)).map(([p, v]) => [v, p[1], p[2]]),
  fc.tuple(validPoint, outOfRange(600)).map(([p, v]) => [p[0], v, p[2]]),
  fc.tuple(validPoint, outOfRange(1)).map(([p, v]) => [p[0], p[1], v]),
  validPoint.map((p) => [p[0], p[1]]),
  fc.tuple(validPoint, fc.double()).map(([p, v]) => [...p, v]),
  fc.tuple(validPoint, fc.oneof(fc.string(), fc.constant(null), fc.boolean())).map(([p, v]) => [v, p[1], p[2]]),
);

const badSize = fc.oneof(
  fc.integer({ max: MIN_SIZE - 1 }),
  fc.integer({ min: MAX_SIZE + 1 }),
  fc.double({ min: MIN_SIZE, max: MAX_SIZE, noNaN: true }).filter((x) => !Number.isInteger(x)),
  nonFinite,
  fc.constant(undefined),
  validSize.map(String),
);

// A valid stroke with exactly one defect.
const defectiveStroke: fc.Arbitrary<unknown> = fc.oneof(
  fc.tuple(validStroke, fc.nat(), badPoint).map(([s, i, p]) => {
    const points: unknown[] = [...s.points];
    points[i % points.length] = p;
    return { points, size: s.size };
  }),
  fc.tuple(validPoint, validSize).map(([p, size]) => ({ points: [p], size })),
  fc.tuple(validPoint, validSize).map(([p, size]) => ({ points: Array.from({ length: MAX_POINTS + 1 }, () => p), size })),
  validSize.map((size) => ({ points: [], size })),
  fc.tuple(validStroke, badSize).map(([s, size]) => ({ points: s.points, size })),
  validStroke.map((s) => ({ size: s.size })),
);

class StrokeCarrier {
  constructor(
    public points: Point[],
    public size: number,
  ) {}
}

// Valid stroke fields carried by a non-plain object.
const nonPlainCarrier: fc.Arbitrary<unknown> = fc.oneof(
  validStroke.map((s) => Object.assign([] as unknown[], s)),
  validStroke.map((s) => new StrokeCarrier(s.points, s.size)),
  validStroke.map((s) => Object.assign(new Date(0), s)),
  // Map.prototype.size is a getter, so define own data properties instead of assigning.
  validStroke.map((s) => Object.defineProperties(new Map(), { points: { value: s.points }, size: { value: s.size } })),
  validStroke.map((s) => Object.assign(Object.create({ size: s.size }) as object, s)),
);

describe('Feature: exquisite-corpse, Property 1: Stroke guard accepts exactly the bounded strokes', () => {
  /** **Validates: Requirements 3.1, 3.2, 3.3, 3.6** */

  it('accepts exactly the bounded plain-object strokes and never throws', () => {
    const tagged = fc.oneof(
      validStroke.map((v) => ({ v: v as unknown, expected: true as boolean | null })),
      validStroke.map((v) => ({ v: nullProto(v) as unknown, expected: true as boolean | null })),
      { weight: 2, arbitrary: defectiveStroke.map((v) => ({ v, expected: false as boolean | null })) },
      nonPlainCarrier.map((v) => ({ v, expected: false as boolean | null })),
      fc.constant({ v: null as unknown, expected: false as boolean | null }),
      fc.anything().map((v) => ({ v, expected: null as boolean | null })),
    );
    fc.assert(
      fc.property(tagged, ({ v, expected }) => {
        let result: unknown;
        expect(() => {
          result = isStrokeValue(v);
        }).not.toThrow();
        expect(typeof result).toBe('boolean');
        if (expected !== null) expect(result).toBe(expected);
      }),
      PARAMS,
    );
  });
});
