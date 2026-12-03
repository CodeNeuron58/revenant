// The screen's writes: plain functions over the Camp_Doc's public handles, so
// they can be tested without React. Each returns a result the UI shows next to
// the control; a rejected input writes nothing.
import type { UrgencyLevel } from './board-order';
import type { CampRevenantDoc } from './camp-session';
import { alreadyClaimedView, type ClaimAttemptView, type ResolveName } from './claims';
import { recordDelivery, type RecordDeliveryResult } from './deliveries';
import type { QuantityStep } from './quantity';
import { validateName, validateNeed, type NameValidation, type NeedField, type NeedInput } from './validation';

type Doc = Pick<CampRevenantDoc, 'fields' | 'collection' | 'transact'>;

/** A form's text as a number: '' (or only spaces) is NaN, so validation rejects it. */
export function parseQuantity(raw: string): number {
  return raw.trim() === '' ? Number.NaN : Number(raw);
}

/** `needed.increment(step)` (Req 4.2). False when this device holds no such Need. */
export function stepQuantity(doc: Doc, needId: string, step: QuantityStep): boolean {
  const need = doc.collection('needs').get(needId);
  if (need === undefined) return false;
  need.fields.needed.increment(step);
  return true;
}

/** `urgency.raise(level)` (Req 3.8). False when this device holds no such Need. */
export function raiseUrgency(doc: Doc, needId: string, level: UrgencyLevel): boolean {
  const need = doc.collection('needs').get(needId);
  if (need === undefined) return false;
  need.fields.urgency.raise(level);
  return true;
}

/**
 * `courier.claim()` (Req 6.2, 6.3), with the result passed through
 * `alreadyClaimedView`. Null when this device holds no such Need.
 */
export function claimNeed(doc: Doc, needId: string, resolve: ResolveName): ClaimAttemptView | null {
  const need = doc.collection('needs').get(needId);
  if (need === undefined) return null;
  return alreadyClaimedView(need.fields.courier.claim(), resolve);
}

export type AddNeedResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<NeedField, string>>> };

/** Creates one Need only when `validateNeed` accepts the input (Req 3.6, 3.7). */
export function addNeed(doc: Doc, input: NeedInput): AddNeedResult {
  const valid = validateNeed(input);
  if (!valid.ok) return { ok: false, errors: valid.errors };
  const { title, unit, needed, urgency } = valid.value;
  const record = doc.collection('needs').create({ title, unit, needed, urgency });
  return { ok: true, id: record.id };
}

/** Appends `{ name }` with the trimmed name only when `validateName` accepts it (Req 5.1, 5.2). */
export function saveName(doc: Doc, raw: string): NameValidation {
  const valid = validateName(raw);
  if (valid.ok) doc.fields.volunteers.append({ name: valid.name });
  return valid;
}

/** Records a delivery through `recordDelivery` (Req 7.1, 7.2). */
export function deliver(doc: Doc, needId: string, quantity: number): RecordDeliveryResult {
  return recordDelivery(doc, needId, quantity);
}
