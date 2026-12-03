// Camp_Schema: the Lantern document. Every field names its merge policy
// explicitly (Req 1.1–1.3). Title and unit are lww on purpose: they are
// low-risk labels. Their length limits are enforced by the forms, not here.
import { defineDoc, f } from '@revenant/kit';

/** A Delivery_Log entry value. */
export type DeliveryValue = { needId: string; quantity: number };

/** A Volunteer_Log entry value. */
export type VolunteerValue = { name: string };

export const MAX_DELIVERY_QUANTITY = 100000;
export const MAX_VOLUNTEER_NAME_LENGTH = 40;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * True iff `v` is an object with a non-empty string `needId` and a `quantity`
 * that is a safe integer from 1 to 100000 inclusive (Req 1.4).
 */
export function isDeliveryValue(v: unknown): v is DeliveryValue {
  if (!isPlainObject(v)) return false;
  const { needId, quantity } = v;
  return (
    typeof needId === 'string' &&
    needId.length > 0 &&
    typeof quantity === 'number' &&
    Number.isSafeInteger(quantity) &&
    quantity >= 1 &&
    quantity <= MAX_DELIVERY_QUANTITY
  );
}

/**
 * True iff `v` is an object with a `name` string whose trimmed length is 1 to
 * 40 inclusive (Req 1.5). Only the trimmed length is measured; the stored
 * string is never modified.
 */
export function isVolunteerValue(v: unknown): v is VolunteerValue {
  if (!isPlainObject(v)) return false;
  const { name } = v;
  if (typeof name !== 'string') return false;
  const length = name.trim().length;
  return length >= 1 && length <= MAX_VOLUNTEER_NAME_LENGTH;
}

export const campDoc = defineDoc({
  name: 'camp',
  fields: {
    deliveries: f.log(isDeliveryValue),
    volunteers: f.log(isVolunteerValue),
  },
  collections: {
    needs: {
      fields: {
        title: f.lww(''),
        unit: f.lww(''),
        needed: f.counter(),
        urgency: f.max(0),
        courier: f.claim(),
      },
    },
  },
});

export type CampDoc = typeof campDoc;
