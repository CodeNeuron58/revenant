// Needed_Quantity display and step buttons (Req 4.4, 4.5). The counter may
// go below 0 when two devices deliver at once; the screen then shows 0 and
// the text "over by N".

export interface QuantityDisplay {
  /** The number shown: the counter, or 0 when the counter is negative. */
  readonly shown: number;
  /** How far the counter is below 0, or null when it is not negative. */
  readonly overBy: number | null;
}

export function quantityDisplay(n: number): QuantityDisplay {
  return n < 0 ? { shown: 0, overBy: -n } : { shown: n, overBy: null };
}

/** The screen text for an overage, "over by N". */
export function overByText(overBy: number): string {
  return `over by ${overBy}`;
}

export type QuantityStep = -5 | -1 | 1 | 5;

export const QUANTITY_STEPS: readonly QuantityStep[] = [-5, -1, 1, 5];

/**
 * False only for a negative step larger than the displayed quantity. +1 and
 * +5 are always enabled; a negative counter shows 0, so both negative steps
 * are disabled.
 */
export function stepEnabled(quantity: number, step: QuantityStep): boolean {
  if (step > 0) return true;
  return quantityDisplay(quantity).shown >= -step;
}
