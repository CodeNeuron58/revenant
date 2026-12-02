import { describe, expect, it } from 'vitest';
import { createPrng, type Prng } from './prng';

function sample(p: Prng): unknown[] {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  return [
    p.next(),
    p.float(),
    p.int(-50, 50),
    p.pick(items),
    p.shuffle(items),
    p.chance(0.5),
    p.int(0, 2 ** 32 - 1),
  ];
}

describe('createPrng', () => {
  it('replays the same sequence for the same seed', () => {
    for (const seed of [0, 1, -7, 0x2026, 2 ** 40 + 3]) {
      const a = createPrng(seed);
      const b = createPrng(seed);
      for (let i = 0; i < 50; i++) expect(sample(a)).toEqual(sample(b));
    }
  });

  it('gives different first outputs for different seeds', () => {
    expect(createPrng(0).next()).not.toBe(createPrng(1).next());
    // Seeds that differ only above bit 32.
    expect(createPrng(5).next()).not.toBe(createPrng(2 ** 32 + 5).next());
    expect(createPrng(0).next()).not.toBe(createPrng(2 ** 33).next());
    expect(createPrng(-1).next()).not.toBe(createPrng(2 ** 32 - 1).next());
  });

  it('matches recorded known-answer outputs', () => {
    // Recorded from this implementation. A change here means the algorithm,
    // seeding or burn-in changed, which breaks replay of recorded seeds.
    const first4 = (seed: number) => {
      const p = createPrng(seed);
      return [p.next(), p.next(), p.next(), p.next()];
    };
    expect(first4(0)).toEqual([3848780551, 1790918327, 1365182719, 481196945]);
    expect(first4(1)).toEqual([3321176272, 687473392, 3776305687, 695656861]);
    expect(first4(0x2026)).toEqual([2707486538, 166678976, 3462220865, 1315020292]);
  });

  it('keeps next and float in range', () => {
    const p = createPrng(42);
    for (let i = 0; i < 10_000; i++) {
      const n = p.next();
      expect(Number.isInteger(n) && n >= 0 && n < 2 ** 32).toBe(true);
      const f = p.float();
      expect(f >= 0 && f < 1).toBe(true);
    }
  });

  it('keeps int inside inclusive bounds', () => {
    const p = createPrng(7);
    expect(p.int(5, 5)).toBe(5);
    const seen = new Set<number>();
    for (let i = 0; i < 2_000; i++) {
      const v = p.int(-3, 3);
      expect(v >= -3 && v <= 3).toBe(true);
      seen.add(v);
      const big = p.int(-(2 ** 31), 2 ** 32 - 2 ** 31 - 1);
      expect(Number.isInteger(big) && big >= -(2 ** 31) && big <= 2 ** 32 - 2 ** 31 - 1).toBe(true);
      const offset = p.int(2 ** 50, 2 ** 50 + 1000);
      expect(offset >= 2 ** 50 && offset <= 2 ** 50 + 1000).toBe(true);
    }
    expect(seen.size).toBe(7);
  });

  it('draws int(0, 9) roughly uniformly', { timeout: 60_000 }, () => {
    const p = createPrng(0x2026);
    const draws = 100_000;
    const counts = new Array<number>(10).fill(0);
    for (let i = 0; i < draws; i++) counts[p.int(0, 9)]! += 1;
    const expected = draws / 10;
    const chiSquare = counts.reduce((sum, c) => sum + (c - expected) ** 2 / expected, 0);
    // 9 degrees of freedom: p = 0.001 critical value is about 27.9.
    expect(chiSquare).toBeLessThan(40);
  });

  it('shuffle returns a permutation and leaves the input unchanged', () => {
    const p = createPrng(3);
    const input = Array.from({ length: 20 }, (_, i) => i);
    const copy = input.slice();
    const out = p.shuffle(input);
    expect(out).not.toBe(input);
    expect(input).toEqual(copy);
    expect([...out].sort((x, y) => x - y)).toEqual(copy);
    expect(p.shuffle([])).toEqual([]);
  });

  it('pick returns an element and throws on empty', () => {
    const p = createPrng(9);
    expect(['x', 'y']).toContain(p.pick(['x', 'y']));
    expect(() => p.pick([])).toThrow(RangeError);
  });

  it('chance(0) is never true and chance(1) always is', () => {
    const p = createPrng(11);
    for (let i = 0; i < 5_000; i++) {
      expect(p.chance(0)).toBe(false);
      expect(p.chance(-1)).toBe(false);
      expect(p.chance(1)).toBe(true);
      expect(p.chance(2)).toBe(true);
    }
  });

  it('rejects bad inputs', () => {
    for (const bad of [1.5, NaN, Infinity, -Infinity, 2 ** 53]) {
      expect(() => createPrng(bad)).toThrow(TypeError);
    }
    const p = createPrng(0);
    expect(() => p.int(3, 2)).toThrow(RangeError);
    expect(() => p.int(0.5, 2)).toThrow(TypeError);
    expect(() => p.int(0, NaN)).toThrow(TypeError);
    expect(() => p.int(0, 2 ** 32)).toThrow(RangeError);
    expect(() => p.chance(NaN)).toThrow(TypeError);
  });
});
