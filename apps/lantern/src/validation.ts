// Form validation (Req 3.6, 3.7, 5.2, 7.2). Pure: each function returns a
// result and never opens a document or writes anything. A failure names the
// breached limit so the form can show it next to its field.
import { isDeliveryValue, isVolunteerValue, MAX_DELIVERY_QUANTITY, MAX_VOLUNTEER_NAME_LENGTH } from './camp.doc';

export const MAX_TITLE_LENGTH = 80;
export const MAX_UNIT_LENGTH = 20;
export const MAX_NEEDED = 100000;

export const TITLE_LIMIT_MESSAGE = `Title must be 1 to ${MAX_TITLE_LENGTH} characters.`;
export const UNIT_LIMIT_MESSAGE = `Unit must be 1 to ${MAX_UNIT_LENGTH} characters.`;
export const NEEDED_LIMIT_MESSAGE = `Quantity must be a whole number from 1 to ${MAX_NEEDED}.`;
export const URGENCY_LIMIT_MESSAGE = 'Urgency must be 0 to 3.';
export const NAME_LIMIT_MESSAGE = `Name must be 1 to ${MAX_VOLUNTEER_NAME_LENGTH} characters.`;
export const DELIVERY_LIMIT_MESSAGE = `Delivered quantity must be a whole number from 1 to ${MAX_DELIVERY_QUANTITY}.`;

export interface NeedInput {
  readonly title: string;
  readonly unit: string;
  readonly needed: number;
  readonly urgency: number;
}

export interface ValidNeed {
  readonly title: string;
  readonly unit: string;
  readonly needed: number;
  readonly urgency: 0 | 1 | 2 | 3;
}

export type NeedField = keyof NeedInput;

export type NeedValidation =
  | { readonly ok: true; readonly value: ValidNeed }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<NeedField, string>>> };

function isUrgency(n: number): n is 0 | 1 | 2 | 3 {
  return n === 0 || n === 1 || n === 2 || n === 3;
}

/**
 * Accepts a new need when the title is 1 to 80 characters and the unit 1 to
 * 20 characters (lengths as entered, no trim), the quantity is a safe integer
 * from 1 to 100000, and the urgency is 0 to 3. Otherwise reports every
 * breached field with its limit.
 */
export function validateNeed(input: NeedInput): NeedValidation {
  const { title, unit, needed, urgency } = input;
  const errors: Partial<Record<NeedField, string>> = {};
  if (typeof title !== 'string' || title.length < 1 || title.length > MAX_TITLE_LENGTH) {
    errors.title = TITLE_LIMIT_MESSAGE;
  }
  if (typeof unit !== 'string' || unit.length < 1 || unit.length > MAX_UNIT_LENGTH) {
    errors.unit = UNIT_LIMIT_MESSAGE;
  }
  if (!Number.isSafeInteger(needed) || needed < 1 || needed > MAX_NEEDED) {
    errors.needed = NEEDED_LIMIT_MESSAGE;
  }
  if (!isUrgency(urgency)) errors.urgency = URGENCY_LIMIT_MESSAGE;
  if (Object.keys(errors).length > 0 || !isUrgency(urgency)) return { ok: false, errors };
  return { ok: true, value: { title, unit, needed, urgency } };
}

export type NameValidation =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly error: string };

/**
 * Accepts exactly the names `isVolunteerValue` accepts (trimmed length 1 to
 * 40) and returns the trimmed name. The input string is never changed.
 */
export function validateName(raw: string): NameValidation {
  if (!isVolunteerValue({ name: raw })) return { ok: false, error: NAME_LIMIT_MESSAGE };
  return { ok: true, name: raw.trim() };
}

export type DeliveryQuantityValidation =
  | { readonly ok: true; readonly quantity: number }
  | { readonly ok: false; readonly error: string };

/** Accepts exactly the quantities `isDeliveryValue` accepts (safe integer 1 to 100000). */
export function validateDeliveryQuantity(quantity: number): DeliveryQuantityValidation {
  if (!isDeliveryValue({ needId: 'need', quantity })) return { ok: false, error: DELIVERY_LIMIT_MESSAGE };
  return { ok: true, quantity };
}
