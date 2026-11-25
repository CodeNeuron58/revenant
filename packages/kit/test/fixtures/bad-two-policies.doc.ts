// Compile-time fixture for Req 1.2: a root Field declaration whose policy is
// widened to two names ('lww' | 'counter'). Each member alone is a valid
// FieldSpec, so only ValidSchema<S> rejects it. Excluded from the kit tsconfig;
// test/schema-types.test.ts compiles it alone and expects a type error on the
// line marked @expect-error-here.
import { defineDoc, f } from '../../src/define-doc';

const policy = 'lww' as 'lww' | 'counter';

export const twoPolicies = defineDoc({
  name: 'bad-two-policies',
  fields: {
    title: f.lww('Board'),
    quantity: { policy, default: 0 }, // @expect-error-here
  },
});
