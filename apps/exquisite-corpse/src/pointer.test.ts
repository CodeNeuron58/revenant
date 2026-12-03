import { describe, expect, it } from 'vitest';
import type { Point } from './corpse.doc';
import {
  clampPoint,
  DEFAULT_PRESSURE,
  finishGesture,
  sampleOf,
  STROKE_SIZE,
  toCanvasPoint,
  type PointerSample,
  type RectLike,
} from './pointer';

const RECT: RectLike = { left: 10, top: 20, width: 500, height: 300 };
const sample = (clientX: number, clientY: number, pressure = 0.5, rect: RectLike = RECT): PointerSample => ({
  clientX,
  clientY,
  pressure,
  rect,
});

describe('toCanvasPoint', () => {
  it('scales to 1000 x 600 from the rect origin', () => {
    expect(toCanvasPoint(sample(10, 20, 0.3))).toEqual([0, 0, 0.3]);
    expect(toCanvasPoint(sample(510, 320, 1))).toEqual([1000, 600, 1]);
    expect(toCanvasPoint(sample(260, 170, 0))).toEqual([500, 300, 0]);
  });

  it('rounds each coordinate to one decimal', () => {
    // (10.0123 - 10) / 500 * 1000 = 0.0246 -> 0; (20.123 - 20) / 300 * 600 = 0.246 -> 0.2
    expect(toCanvasPoint(sample(10.0123, 20.123))).toEqual([0, 0.2, 0.5]);
    // 1/3 of the width -> 333.333... -> 333.3
    expect(toCanvasPoint(sample(10 + 500 / 3, 20))?.[0]).toBe(333.3);
  });

  it('returns null for a zero, negative or non-finite rect size', () => {
    for (const bad of [0, -1, Number.NaN, Infinity, -Infinity]) {
      expect(toCanvasPoint(sample(50, 50, 0.5, { ...RECT, width: bad }))).toBeNull();
      expect(toCanvasPoint(sample(50, 50, 0.5, { ...RECT, height: bad }))).toBeNull();
    }
  });

  it('returns null for a non-finite client coordinate', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      expect(toCanvasPoint(sample(bad, 50))).toBeNull();
      expect(toCanvasPoint(sample(50, bad))).toBeNull();
    }
  });

  it('falls back to 0.5 pressure when the reported pressure is unusable', () => {
    for (const bad of [Number.NaN, Infinity, -0.1, 1.1]) {
      expect(toCanvasPoint(sample(50, 50, bad))?.[2]).toBe(DEFAULT_PRESSURE);
    }
    expect(toCanvasPoint(sample(50, 50, 0.73))?.[2]).toBe(0.73);
  });

  it('does not clamp a sample outside the rect', () => {
    expect(toCanvasPoint(sample(-490, 620))).toEqual([-1000, 1200, 0.5]);
  });
});

describe('sampleOf', () => {
  it('copies the client position, pressure and bounding rect', () => {
    const s = sampleOf({ clientX: 1, clientY: 2, pressure: 0.4, currentTarget: { getBoundingClientRect: () => RECT } });
    expect(s).toEqual({ clientX: 1, clientY: 2, pressure: 0.4, rect: RECT });
  });
});

describe('clampPoint', () => {
  it('clamps each coordinate to its range', () => {
    expect(clampPoint([-5, 700, 2])).toEqual([0, 600, 1]);
    expect(clampPoint([1200, -1, -0.5])).toEqual([1000, 0, 0]);
    expect(clampPoint([5, 6, 0.5])).toEqual([5, 6, 0.5]);
  });
});

describe('finishGesture', () => {
  it('uses the fixed stroke size 8 by default', () => {
    expect(STROKE_SIZE).toBe(8);
    expect(finishGesture([[1, 2, 0.5], [3, 4, 0.5]])).toEqual({ points: [[1, 2, 0.5], [3, 4, 0.5]], size: 8 });
  });

  it('returns null for fewer than 2 points', () => {
    expect(finishGesture([])).toBeNull();
    expect(finishGesture([[1, 2, 0.5]])).toBeNull();
  });

  it('keeps only the first 1000 points', () => {
    const pts: Point[] = Array.from({ length: 1200 }, (_, i) => [i % 1000, 1, 0.5]);
    const s = finishGesture(pts);
    expect(s?.points).toHaveLength(1000);
    expect(s?.points[999]).toEqual([999, 1, 0.5]);
  });

  it('clamps out-of-range points', () => {
    expect(finishGesture([[-3, 900, 4], [1001, -2, -1]])?.points).toEqual([[0, 600, 1], [1000, 0, 0]]);
  });

  it('returns null when a point is not finite', () => {
    expect(finishGesture([[Number.NaN, 2, 0.5], [3, 4, 0.5]])).toBeNull();
  });
});
