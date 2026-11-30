import { describe, expect, it } from 'vitest';
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, createBackoff } from './backoff';

const take = (b: { next(): number }, n: number): number[] =>
  Array.from({ length: n }, () => b.next());

describe('createBackoff', () => {
  it('exports the base and cap', () => {
    expect(BACKOFF_BASE_MS).toBe(500);
    expect(BACKOFF_MAX_MS).toBe(30_000);
  });

  it('returns the exact first nine delays', () => {
    expect(take(createBackoff(), 9)).toEqual([
      500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });

  it('stays at 30 000 after 10 000 calls with no NaN or Infinity', () => {
    const b = createBackoff();
    // One expect at the end: an expect per call makes 10 000 calls slow under load.
    let firstBad: { readonly call: number; readonly delay: number } | undefined;
    for (let i = 0; i < 10_000; i++) {
      const d = b.next();
      if (firstBad === undefined && (!Number.isFinite(d) || d > BACKOFF_MAX_MS)) firstBad = { call: i, delay: d };
    }
    expect(firstBad).toBeUndefined();
    expect(b.next()).toBe(30_000);
  });

  it('reset restarts at 500 mid-sequence', () => {
    const b = createBackoff();
    take(b, 3);
    b.reset();
    expect(take(b, 3)).toEqual([500, 1000, 2000]);
  });

  it('reset restarts at 500 after the cap', () => {
    const b = createBackoff();
    take(b, 50);
    b.reset();
    expect(take(b, 2)).toEqual([500, 1000]);
  });

  it('reset before any next() still starts at 500', () => {
    const b = createBackoff();
    b.reset();
    expect(b.next()).toBe(500);
  });

  it('independent instances do not share state', () => {
    const a = createBackoff();
    const b = createBackoff();
    take(a, 5);
    expect(b.next()).toBe(500);
    a.reset();
    expect(b.next()).toBe(1000);
  });
});
