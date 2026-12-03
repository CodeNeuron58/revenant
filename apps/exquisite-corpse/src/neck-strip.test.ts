import { describe, expect, it } from 'vitest';
import { extractNeckStrip, NECK_HEIGHT, NECK_TOP } from './neck-strip';

describe('extractNeckStrip', () => {
  it('defines the band as 540..600', () => {
    expect(NECK_TOP).toBe(540);
    expect(NECK_HEIGHT).toBe(60);
  });

  it('keeps y = 540 and y = 600 and drops y = 539.9', () => {
    const runs = extractNeckStrip([{ points: [[1, 540, 0.1], [2, 600, 0.2], [3, 539.9, 0.3]], size: 8 }]);
    expect(runs).toEqual([{ points: [[1, 0, 0.1], [2, 60, 0.2]], size: 8 }]);
  });

  it('gives a one-point run for a single in-band point', () => {
    const runs = extractNeckStrip([{ points: [[5, 100, 0.5], [6, 570, 0.4], [7, 100, 0.5]], size: 12 }]);
    expect(runs).toEqual([{ points: [[6, 30, 0.4]], size: 12 }]);
  });

  it('splits a stroke that crosses the band twice into two runs, with no interpolation', () => {
    const runs = extractNeckStrip([
      { points: [[0, 550, 0.5], [1, 560, 0.5], [2, 300, 0.5], [3, 590, 0.6], [4, 595, 0.7]], size: 8 },
    ]);
    expect(runs).toEqual([
      { points: [[0, 10, 0.5], [1, 20, 0.5]], size: 8 },
      { points: [[3, 50, 0.6], [4, 55, 0.7]], size: 8 },
    ]);
  });

  it('keeps each stroke separate and keeps its size', () => {
    const runs = extractNeckStrip([
      { points: [[0, 560, 0.5], [1, 560, 0.5]], size: 4 },
      { points: [[2, 560, 0.5], [3, 560, 0.5]], size: 20 },
    ]);
    expect(runs.map((r) => r.size)).toEqual([4, 20]);
  });

  it('returns nothing when no point is in the band', () => {
    expect(extractNeckStrip([{ points: [[0, 0, 0.5], [1, 539, 0.5]], size: 8 }])).toEqual([]);
    expect(extractNeckStrip([])).toEqual([]);
  });
});
