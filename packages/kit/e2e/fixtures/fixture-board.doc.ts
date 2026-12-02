// Small board schema for the Playwright suite: an lww title, a counter and a
// max at the root, and a collection of items with lww, counter and claim fields.
import { defineDoc, f } from '../../src/index';

export const fixtureBoard = defineDoc({
  name: 'fixture-board',
  fields: {
    title: f.lww('Fixture board'),
    headcount: f.counter(0),
    alertLevel: f.max(0),
  },
  collections: {
    items: {
      fields: {
        label: f.lww(''),
        quantity: f.counter(0),
        courier: f.claim(),
      },
    },
  },
});

export type FixtureBoard = typeof fixtureBoard;
