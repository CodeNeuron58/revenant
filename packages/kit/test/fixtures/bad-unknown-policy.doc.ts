// Compile-time fixture for Req 1.2 and 1.9: a Record Field in a collection
// whose policy is not one of the seven. Excluded from the kit tsconfig;
// test/schema-types.test.ts compiles it alone and expects a type error on the
// line marked @expect-error-here.
import { defineDoc, f } from '../../src/define-doc';

export const unknownPolicy = defineDoc({
  name: 'bad-unknown-policy',
  fields: { title: f.lww('Board') },
  collections: {
    items: {
      fields: {
        label: f.lww(''),
        urgency: { policy: 'highest', default: 0 }, // @expect-error-here
      },
    },
  },
});
