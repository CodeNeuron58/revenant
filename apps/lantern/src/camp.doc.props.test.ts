import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isDeliveryValue, isVolunteerValue } from './camp.doc';

// Fixed seed so any failure replays (testing steering).
const PARAMS = { seed: 0x1a47e2, numRuns: 200 } as const;

const WHITESPACE = [' ', '\t', '\n', '\r', '\u00a0', '\u2003', '\ufeff'] as const;
const whitespace = fc.string({ unit: fc.constantFrom(...WHITESPACE), maxLength: 6 });
const nonWhitespaceUnit = fc.constantFrom('a', 'Z', '7', 'é', '-', '.', 'ß', '_');
const core = (minLength: number, maxLength: number) => fc.string({ unit: nonWhitespaceUnit, minLength, maxLength });

const nonObject = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.boolean(),
  fc.double(),
  fc.integer(),
  fc.string(),
  fc.bigInt(),
  fc.array(fc.anything()),
);

const notAString = fc.oneof(fc.integer(), fc.boolean(), fc.constant(null), fc.constant(undefined), fc.array(fc.string()), fc.object());
const notANumber = fc.oneof(
  fc.integer({ min: 1, max: 100000 }).map(String),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.bigInt({ min: 1n, max: 100000n }),
  fc.array(fc.integer({ min: 1, max: 100000 })),
);

const validNeedId = fc.string({ minLength: 1 });
const validQuantity = fc.integer({ min: 1, max: 100000 });

const badQuantity = fc.oneof(
  fc.integer({ max: 0 }),
  fc.integer({ min: 100001 }),
  fc.constant(0),
  fc.constant(100001),
  fc.double({ min: 1, max: 100000, noNaN: true }).filter((x) => !Number.isInteger(x)),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
  fc.constantFrom(2 ** 53, Number.MAX_SAFE_INTEGER + 2, -(2 ** 53), Number.MAX_VALUE),
);

const validDelivery = fc.record({ needId: validNeedId, quantity: validQuantity });

const invalidDelivery = fc.oneof(
  nonObject,
  fc.record({ quantity: validQuantity }),
  fc.record({ needId: validNeedId }),
  fc.record({ needId: notAString, quantity: validQuantity }),
  fc.record({ needId: validNeedId, quantity: notANumber }),
  fc.record({ needId: fc.constant(''), quantity: validQuantity }),
  fc.record({ needId: validNeedId, quantity: badQuantity }),
);

const validName = fc.oneof(
  core(1, 40),
  fc.tuple(whitespace, core(1, 40), whitespace).map(([a, b, c]) => a + b + c),
  fc.string({ maxLength: 60 }).filter((s) => s.trim().length >= 1 && s.trim().length <= 40),
);

const invalidVolunteer = fc.oneof(
  nonObject,
  fc.constant({}),
  fc.record({ name: notAString }),
  fc.record({ name: fc.constant('') }),
  fc.record({ name: whitespace }),
  fc.record({
    name: fc.tuple(whitespace, core(41, 80), whitespace).map(([a, b, c]) => a + b + c),
  }),
);

describe('Feature: lantern, Property 1: Entry-value validators accept exactly the valid shapes', () => {
  /** **Validates: Requirements 1.4, 1.5, 5.1, 5.2, 7.2** */

  it('isDeliveryValue accepts every valid delivery', () => {
    fc.assert(
      fc.property(validDelivery, (v) => {
        expect(isDeliveryValue(v)).toBe(true);
      }),
      PARAMS,
    );
  });

  it('isDeliveryValue rejects every invalid value', () => {
    fc.assert(
      fc.property(invalidDelivery, (v) => {
        expect(isDeliveryValue(v)).toBe(false);
      }),
      PARAMS,
    );
  });

  it('isVolunteerValue accepts every name of 1..40 characters after trim, leaving it unchanged', () => {
    fc.assert(
      fc.property(validName, (name) => {
        const value = { name };
        expect(isVolunteerValue(value)).toBe(true);
        expect(value.name).toBe(name);
      }),
      PARAMS,
    );
  });

  it('isVolunteerValue rejects every invalid value', () => {
    fc.assert(
      fc.property(invalidVolunteer, (v) => {
        expect(isVolunteerValue(v)).toBe(false);
      }),
      PARAMS,
    );
  });
});
