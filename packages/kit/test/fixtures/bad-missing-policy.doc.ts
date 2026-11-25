// Compile-time fixture for Req 1.2: a root Field declaration with no policy.
// Excluded from the kit tsconfig; test/schema-types.test.ts compiles it alone
// and expects a type error on the line marked @expect-error-here.
import { defineDoc, f } from '../../src/define-doc';

export const missingPolicy = defineDoc({
  name: 'bad-missing-policy',
  fields: {
    title: f.lww('Board'),
    quantity: { default: 0 }, // @expect-error-here
  },
});
