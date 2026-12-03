import { describe, expect, it } from 'vitest';
import { FREEHAND_OPTIONS, outlineToPath, strokePath } from './stroke-path';

describe('outlineToPath', () => {
  it('returns an empty string for an empty outline', () => {
    expect(outlineToPath([])).toBe('');
  });

  it('builds one closed quadratic path with two-decimal numbers', () => {
    expect(outlineToPath([[0, 0], [10, 0], [10, 10]])).toBe(
      'M 0.00 0.00 Q 0.00 0.00 5.00 0.00 Q 10.00 0.00 10.00 5.00 Q 10.00 10.00 5.00 5.00 Z',
    );
  });

  it('skips points with a non-finite coordinate', () => {
    expect(outlineToPath([[Number.NaN, 1], [1, 2], [Infinity, 0], [3, 4]])).toBe(
      'M 1.00 2.00 Q 1.00 2.00 2.00 3.00 Q 3.00 4.00 2.00 3.00 Z',
    );
  });

  it('returns an empty string when every point is non-finite', () => {
    expect(outlineToPath([[Number.NaN, 0], [0, -Infinity]])).toBe('');
  });
});

describe('strokePath', () => {
  it('uses the agreed perfect-freehand options', () => {
    expect(FREEHAND_OPTIONS).toEqual({ thinning: 0.5, smoothing: 0.5, streamline: 0.5, simulatePressure: false, last: true });
  });

  it('turns a two-point stroke into a closed path', () => {
    const d = strokePath({ points: [[100, 100, 0.5], [200, 150, 0.5]], size: 8 });
    expect(d.startsWith('M ')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
    expect(d.split(' ').filter((t) => t !== 'M' && t !== 'Q' && t !== 'Z').every((t) => Number.isFinite(Number(t)))).toBe(true);
  });
});
