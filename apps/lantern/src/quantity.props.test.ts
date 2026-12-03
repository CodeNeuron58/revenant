import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { overByText, QUANTITY_STEPS, type QuantityStep, quantityDisplay, stepEnabled } from './quantity';

// Fixed seed so any failure replays (testing steering).
const P7 = { seed: 0x9a17e07, numRuns: 300 } as const;

const quantityArb = fc.oneof(
  fc.integer({ min: -10, max: 10 }),
  fc.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }),
);

describe('Feature: lantern, Property 7: Quantity display and step enabling', () => {
  /** **Validates: Requirements 4.4, 4.5** */
  it('shows n or 0 with overBy, and disables only negative steps larger than the shown quantity', () => {
    fc.assert(
      fc.property(quantityArb, fc.constantFrom<QuantityStep>(...QUANTITY_STEPS), (n, step) => {
        const d = quantityDisplay(n);
        if (n >= 0) expect(d).toEqual({ shown: n, overBy: null });
        else {
          expect(d).toEqual({ shown: 0, overBy: -n });
          expect(overByText(-n)).toBe(`over by ${-n}`);
        }
        const expected = !(step < 0 && d.shown < Math.abs(step));
        expect(stepEnabled(n, step)).toBe(expected);
        if (n < 0 && step < 0) expect(stepEnabled(n, step)).toBe(false);
        if (step > 0) expect(stepEnabled(n, step)).toBe(true);
      }),
      P7,
    );
  });
});
