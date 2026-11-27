// Feature: kit-local-first-sync, Property 17: Backoff stays within bounds forever
// **Validates: Requirements 5.5**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createBackoff } from './backoff';

const SEED = 0x2026_105c;
const NUM_RUNS = 200;
const TIMEOUT = 60_000;

const FIRST_MAX_MS = 1_000;
const CAP_MS = 30_000;
const MAX_CALLS = 10_000;

/**
 * Call counts biased so short runs, runs around the cap and long runs all
 * occur. The cap is reached after about 7 calls, so 5–8 straddles it.
 */
const callCount = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 10 }) },
  { weight: 3, arbitrary: fc.integer({ min: 5, max: 8 }) },
  { weight: 3, arbitrary: fc.integer({ min: 1_000, max: MAX_CALLS }) },
  { weight: 1, arbitrary: fc.constantFrom(0, MAX_CALLS) },
);

/** Edge counts always checked, on top of the generated ones. */
const EXAMPLES: [number][] = [[0], [1], [7], [MAX_CALLS]];

describe('Property 17: Backoff stays within bounds forever', () => {
  it(
    'every delay is finite, positive, at most the cap, the first at most 1 000 ms and each at most double the one before',
    () => {
      fc.assert(
        fc.property(callCount, (n) => {
          // Plain comparisons in the loop (up to 10 000 calls per run); one
          // expect at the end reports the first violation, if any.
          const backoff = createBackoff();
          let previous: number | undefined;
          let violation: string | undefined;
          for (let i = 0; i < n && violation === undefined; i++) {
            const delay = backoff.next();
            if (!Number.isFinite(delay) || !(delay > 0)) {
              violation = `call ${i}: delay ${delay} is not a finite positive number`;
            } else if (delay > CAP_MS) {
              violation = `call ${i}: delay ${delay} exceeds ${CAP_MS}`;
            } else if (previous === undefined && delay > FIRST_MAX_MS) {
              violation = `call ${i}: first delay ${delay} exceeds ${FIRST_MAX_MS}`;
            } else if (previous !== undefined && delay > previous * 2) {
              violation = `call ${i}: delay ${delay} is more than twice ${previous}`;
            }
            previous = delay;
          }
          expect(violation).toBeUndefined();
        }),
        { seed: SEED, numRuns: NUM_RUNS, examples: EXAMPLES },
      );
    },
    TIMEOUT,
  );

  it(
    'after reset() the next delay equals the first delay of a fresh instance',
    () => {
      fc.assert(
        fc.property(callCount, (n) => {
          const firstDelay = createBackoff().next();
          const backoff = createBackoff();
          for (let i = 0; i < n; i++) backoff.next();
          backoff.reset();
          expect(backoff.next()).toBe(firstDelay);
        }),
        { seed: SEED, numRuns: NUM_RUNS, examples: EXAMPLES },
      );
    },
    TIMEOUT,
  );
});
