// Control fixture for test/schema-types.test.ts: a valid schema with root
// fields and a collection covering all seven policies. It must compile with
// zero diagnostics, so the bad-*.doc.ts checks cannot pass by everything
// failing. It is not excluded from the kit tsconfig.
import { defineDoc, f } from '../../src/define-doc';

export const goodSchema = defineDoc({
  name: 'good-schema',
  fields: {
    title: f.lww('Board'),
    headcount: f.counter(0),
  },
  collections: {
    items: {
      fields: {
        label: f.lww(''),
        urgency: f.max(0),
        quantity: f.counter(0),
        notes: f.text(),
        tags: f.set('string'),
        deliveries: f.log(),
        courier: f.claim(),
      },
    },
  },
});
