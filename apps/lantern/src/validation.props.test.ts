import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isDeliveryValue, isVolunteerValue } from './camp.doc';
import { type NeedInput, validateDeliveryQuantity, validateName, validateNeed } from './validation';

// Fixed seed so any failure replays (testing steering).
const P6 = { seed: 0x7a11d006, numRuns: 300 } as const;

// Strings around both limits, including whitespace-only (measured as entered).
const sized = (max: number) =>
  fc.oneof(
    fc.string({ minLength: 0, maxLength: max + 5 }),
    fc.integer({ min: 0, max: max + 2 }).map((n) => ' '.repeat(n)),
    fc.constantFrom('', 'a'.repeat(max), 'a'.repeat(max + 1)),
  );
const numberArb = fc.oneof(
  fc.integer({ min: -5, max: 100005 }),
  fc.constantFrom(0, 1, 100000, 100001, 1.5, Number.NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1),
  fc.double(),
);
const inputArb: fc.Arbitrary<NeedInput> = fc.record({
  title: sized(80),
  unit: sized(20),
  needed: numberArb,
  urgency: fc.oneof(fc.integer({ min: -2, max: 5 }), fc.constantFrom(0.5, Number.NaN)),
});

describe('Feature: lantern, Property 6: Add-need validation', () => {
  /** **Validates: Requirements 3.6, 3.7** */
  it('accepts only inputs inside every limit and names each breached limit', () => {
    fc.assert(
      fc.property(inputArb, (raw) => {
        const input = Object.freeze({ ...raw });
        const before = { ...input };
        const titleOk = input.title.length >= 1 && input.title.length <= 80;
        const unitOk = input.unit.length >= 1 && input.unit.length <= 20;
        const neededOk = Number.isSafeInteger(input.needed) && input.needed >= 1 && input.needed <= 100000;
        const urgencyOk = [0, 1, 2, 3].includes(input.urgency);

        const result = validateNeed(input);
        // Never writes: the frozen input is unchanged (and would throw if written).
        expect(input).toEqual(before);

        if (titleOk && unitOk && neededOk && urgencyOk) {
          expect(result).toEqual({ ok: true, value: before });
          return;
        }
        expect(result.ok).toBe(false);
        if (result.ok) return;
        const { errors } = result;
        expect(Object.keys(errors).sort()).toEqual(
          [!titleOk && 'title', !unitOk && 'unit', !neededOk && 'needed', !urgencyOk && 'urgency']
            .filter((k): k is string => k !== false)
            .sort(),
        );
        if (!titleOk) expect(errors.title).toContain('1 to 80');
        if (!unitOk) expect(errors.unit).toContain('1 to 20');
        if (!neededOk) expect(errors.needed).toContain('1 to 100000');
        if (!urgencyOk) expect(errors.urgency).toContain('0 to 3');
      }),
      P6,
    );
  });

  it('validateName and validateDeliveryQuantity agree with the Camp_Schema guards', () => {
    fc.assert(
      fc.property(sized(40), numberArb, (name, quantity) => {
        const n = validateName(name);
        expect(n.ok).toBe(isVolunteerValue({ name }));
        if (n.ok) expect(n.name).toBe(name.trim());
        else expect(n.error).toContain('1 to 40');

        const q = validateDeliveryQuantity(quantity);
        expect(q.ok).toBe(isDeliveryValue({ needId: 'need', quantity }));
        if (q.ok) expect(q.quantity).toBe(quantity);
        else expect(q.error).toContain('1 to 100000');
      }),
      P6,
    );
  });
});
