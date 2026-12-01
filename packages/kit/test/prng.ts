// Seeded, dependency-free PRNG for the chaos harness (Req 9.3).
//
// Algorithm: sfc32 (Chris Doty-Humphrey's Small Fast Counting generator,
// 32-bit variant), using only `| 0`, `>>> 0`, shifts and adds, so every
// JavaScript engine produces the same sequence.
//
// Seeding from one integer:
// - The seed must be a safe integer (0, negatives and values above 2^32 are
//   fine). Anything else throws a TypeError.
// - The seed is split into its 64-bit two's-complement halves:
//   `lo = seed mod 2^32` and `hi = floor(seed / 2^32) mod 2^32`. Both are
//   exact for safe integers. Seeds that differ only above bit 32 differ in `hi`.
// - Words a, b come from a splitmix32 stream started at `lo`; words c, d come
//   from a splitmix32 stream started at `hi ^ HI_SALT`. The first splitmix32
//   output is a bijection of its start value, so distinct seeds always give
//   distinct initial states.
// - The first BURN_IN (15) sfc32 outputs are discarded.
//
// Draw counts (useful when reasoning about traces): `next`, `int` per attempt
// and `chance` use one 32-bit draw; `float` uses two.

const TWO_POW_32 = 4294967296;
const TWO_POW_53 = 9007199254740992;
const HI_SALT = 0x6a09e667;

/** Number of sfc32 outputs discarded after seeding. */
export const BURN_IN = 15;

export interface Prng {
  /** The seed this generator was created from. */
  readonly seed: number;
  /** Next uniform unsigned 32-bit integer in [0, 2^32). */
  next(): number;
  /** Uniform float in [0, 1) with 53 bits of precision (two draws). */
  float(): number;
  /**
   * Uniform integer in [min, max], inclusive at both ends. Unbiased via
   * rejection sampling on 32-bit draws. The range size `max - min + 1` must be
   * at most 2^32.
   */
  int(min: number, max: number): number;
  /** Uniform element of a non-empty array. Throws RangeError on empty. */
  pick<T>(items: readonly T[]): T;
  /** New array with the items in Fisher–Yates order. The input is not mutated. */
  shuffle<T>(items: readonly T[]): T[];
  /** True with probability p. p <= 0 is never true, p >= 1 always. Always one draw. */
  chance(p: number): boolean;
}

function splitmix32(start: number): () => number {
  let s = start | 0;
  return () => {
    s = (s + 0x9e3779b9) | 0;
    let t = s ^ (s >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    t ^= t >>> 15;
    return t >>> 0;
  };
}

export function createPrng(seed: number): Prng {
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed)) {
    throw new TypeError(`createPrng: seed must be a safe integer, got ${String(seed)}`);
  }

  const lo = seed >>> 0; // ToUint32 is exact modulo 2^32.
  const hi = Math.floor(seed / TWO_POW_32) >>> 0; // Division by 2^32 is exact.
  const loMix = splitmix32(lo);
  const hiMix = splitmix32(hi ^ HI_SALT);
  let a = loMix() | 0;
  let b = loMix() | 0;
  let c = hiMix() | 0;
  let d = hiMix() | 0;

  const next = (): number => {
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return t >>> 0;
  };

  for (let i = 0; i < BURN_IN; i++) next();

  const int = (min: number, max: number): number => {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) {
      throw new TypeError(`int: bounds must be safe integers, got ${String(min)}, ${String(max)}`);
    }
    if (min > max) throw new RangeError(`int: min ${min} is greater than max ${max}`);
    const size = max - min + 1;
    if (size > TWO_POW_32) throw new RangeError(`int: range size ${size} exceeds 2^32`);
    // Accept draws below the largest multiple of `size` that fits in 2^32.
    const limit = TWO_POW_32 - (TWO_POW_32 % size);
    let x = next();
    while (x >= limit) x = next();
    return min + (x % size);
  };

  return {
    seed,
    next,
    float: () => ((next() >>> 5) * 67108864 + (next() >>> 6)) / TWO_POW_53,
    int,
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new RangeError('pick: array is empty');
      return items[int(0, items.length - 1)] as T;
    },
    shuffle<T>(items: readonly T[]): T[] {
      const out = items.slice();
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(0, i);
        const tmp = out[i] as T;
        out[i] = out[j] as T;
        out[j] = tmp;
      }
      return out;
    },
    chance(p: number): boolean {
      if (typeof p !== 'number' || Number.isNaN(p)) {
        throw new TypeError(`chance: p must be a number, got ${String(p)}`);
      }
      return next() / TWO_POW_32 < p;
    },
  };
}
