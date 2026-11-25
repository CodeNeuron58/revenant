// Shared fixture: root fields and one collection, each covering all seven
// merge policies. Engine, channel, store and chaos tests reuse it.
import { defineDoc, f } from '../../src/define-doc';

// Type aliases, not interfaces: an alias of plain JSON properties is
// assignable to JsonValue, an interface is not (no index signature).
export type CampEvent = { readonly kind: string };
export type Delivery = { readonly qty: number; readonly note: string };

export function isCampEvent(v: unknown): v is CampEvent {
  return typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>)['kind'] === 'string';
}

export function isDelivery(v: unknown): v is Delivery {
  if (typeof v !== 'object' || v === null) return false;
  const { qty, note } = v as Record<string, unknown>;
  return Number.isSafeInteger(qty) && typeof note === 'string';
}

export const allPolicies = defineDoc({
  name: 'all-policies',
  fields: {
    title: f.lww('Camp board'),
    headcount: f.counter(0),
    alertLevel: f.max(0),
    zones: f.set('string'),
    notes: f.text(),
    events: f.log(isCampEvent),
    lead: f.claim(),
  },
  collections: {
    items: {
      fields: {
        label: f.lww(''),
        quantity: f.counter(0),
        urgency: f.max(0),
        done: f.max(false),
        tags: f.set('string'),
        notes: f.text(),
        deliveries: f.log(isDelivery),
        courier: f.claim(),
      },
    },
  },
});
