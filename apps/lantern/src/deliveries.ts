// Delivery_Log view-model and the record-delivery write (Req 7.1–7.5).
// Pure apart from `recordDelivery`, which writes through the Camp_Doc's public
// handles. No Date calls here; the caller injects local time formatting, and
// display names through `resolve`, as in claims.ts.
import type { LogEntry } from '@revenant/kit';
import type { DeliveryValue } from './camp.doc';
import type { CampRevenantDoc } from './camp-session';
import type { FormatTime, ResolveName } from './claims';
import { validateDeliveryQuantity } from './validation';

/** One stored Delivery_Log entry, as read from the Camp_Doc values. */
export type DeliveryEntry = LogEntry<DeliveryValue>;

export const UNKNOWN_NEED_TITLE = 'Unknown need';

/** Newest first: `at` descending, then entry id descending (UTF-16 code-unit `<`). */
function compareDeliveries(a: DeliveryEntry, b: DeliveryEntry): number {
  if (a.at !== b.at) return b.at - a.at;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * Every entry exactly once, newest first (Req 7.3). The input is not mutated,
 * and the same entries in any input order give the same list.
 */
export function orderDeliveries(entries: readonly DeliveryEntry[]): DeliveryEntry[] {
  return [...entries].sort(compareDeliveries);
}

/** The Need fields a delivery row reads. `values().needs` fits this shape. */
export interface NeedLabel {
  readonly title: string;
  readonly unit: string;
}

export interface DeliveryRowView {
  readonly id: string;
  /** `formatTime(entry.at)`, in the device's local clock. */
  readonly time: string;
  /** The Need's title, or "Unknown need" when the Camp_Doc holds no such Need. */
  readonly title: string;
  readonly known: boolean;
  readonly quantity: number;
  /** The Need's unit, or '' for an unknown Need: no unit is better than a guessed one. */
  readonly unit: string;
  /** The Display_Name of the entry's `by` Device_Id. */
  readonly name: string;
}

/** One Delivery_Log row (Req 7.4, 7.5). */
export function deliveryRow(
  entry: DeliveryEntry,
  needs: Readonly<Record<string, NeedLabel>>,
  resolve: ResolveName,
  formatTime: FormatTime,
): DeliveryRowView {
  const need = Object.prototype.hasOwnProperty.call(needs, entry.value.needId) ? needs[entry.value.needId] : undefined;
  return {
    id: entry.id,
    time: formatTime(entry.at),
    title: need === undefined ? UNKNOWN_NEED_TITLE : need.title,
    known: need !== undefined,
    quantity: entry.value.quantity,
    unit: need === undefined ? '' : need.unit,
    name: resolve(entry.by),
  };
}

export type RecordDeliveryResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid-quantity'; readonly error: string }
  | { readonly ok: false; readonly reason: 'unknown-need' };

/**
 * Records a delivery (Req 7.1, 7.2). Both the quantity and the Need id are
 * checked before any write; a failure writes nothing and throws nothing. On
 * success one `doc.transact` appends `{ needId, quantity }` to the
 * Delivery_Log and lowers the Need's `needed` counter by `quantity`.
 */
export function recordDelivery(
  doc: Pick<CampRevenantDoc, 'fields' | 'collection' | 'transact'>,
  needId: string,
  quantity: number,
): RecordDeliveryResult {
  const valid = validateDeliveryQuantity(quantity);
  if (!valid.ok) return { ok: false, reason: 'invalid-quantity', error: valid.error };
  const need = doc.collection('needs').get(needId);
  if (need === undefined) return { ok: false, reason: 'unknown-need' };
  doc.transact(() => {
    doc.fields.deliveries.append({ needId, quantity: valid.quantity });
    need.fields.needed.increment(-valid.quantity);
  });
  return { ok: true };
}
