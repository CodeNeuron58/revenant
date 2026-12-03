// Board ordering and urgency labels (Req 3.1–3.3, 3.5, 3.9). Pure functions:
// they read plain need values and never touch a document.

/** The fields of a need that the board orders by. */
export interface BoardNeed {
  readonly id: string;
  readonly title: string;
  readonly needed: number;
  readonly urgency: number;
}

export interface OrderedBoard<N extends BoardNeed> {
  /** Needs still wanted (`needed > 0`). */
  readonly active: N[];
  /** Met needs (`needed <= 0`). */
  readonly met: N[];
}

/** UTF-16 code-unit order, the order of `<` (never localeCompare). */
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Urgency 3 down to 0, then title, then id, both in code-unit order. */
export function compareNeeds(a: BoardNeed, b: BoardNeed): number {
  if (a.urgency !== b.urgency) return b.urgency - a.urgency;
  return compareCodeUnits(a.title, b.title) || compareCodeUnits(a.id, b.id);
}

/**
 * Splits needs into the active and Met sections, each sorted by
 * `compareNeeds`. Every input need appears exactly once; the input array is
 * not mutated, and any input order gives the same result.
 */
export function orderBoard<N extends BoardNeed>(needs: readonly N[]): OrderedBoard<N> {
  const active: N[] = [];
  const met: N[] = [];
  for (const need of needs) (need.needed > 0 ? active : met).push(need);
  active.sort(compareNeeds);
  met.sort(compareNeeds);
  return { active, met };
}

export type UrgencyLevel = 0 | 1 | 2 | 3;
export type UrgencyLabel = 'low' | 'medium' | 'high' | 'critical';

export const URGENCY_LEVELS: readonly UrgencyLevel[] = [0, 1, 2, 3];

const LABELS: Readonly<Record<UrgencyLevel, UrgencyLabel>> = {
  0: 'low',
  1: 'medium',
  2: 'high',
  3: 'critical',
};

/** The visible label of an urgency level. */
export function urgencyLabel(level: UrgencyLevel): UrgencyLabel {
  return LABELS[level];
}

/**
 * The levels a user may raise urgency to: only those strictly above
 * `current`, ascending. Urgency is a `max` field, so lower levels are never
 * offered. `offeredUrgencies(3)` is empty.
 */
export function offeredUrgencies(current: UrgencyLevel): UrgencyLevel[] {
  return URGENCY_LEVELS.filter((level) => level > current);
}
