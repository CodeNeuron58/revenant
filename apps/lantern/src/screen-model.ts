// Turns Camp_Doc values into the plain rows the views take. Pure.
import type { UrgencyLevel } from './board-order';
import type { StoredClaim } from './claims';
import type { BoardCsvNeed } from './csv';

/** One Need as the board, the cards and the Board_Export read it. */
export type BoardNeedRow = BoardCsvNeed;

/** The stored Need fields this module reads. `values().needs` fits this shape. */
export interface StoredNeed {
  readonly title: string;
  readonly unit: string;
  readonly needed: number;
  readonly urgency: number;
  readonly courier: StoredClaim;
}

/**
 * Maps a stored urgency to a level 0 to 3. A `max` field accepts any number,
 * so another device could store a value outside the range; it is shown as
 * the nearest level and never lowered in the document.
 */
export function toUrgencyLevel(n: number): UrgencyLevel {
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 3) return 3;
  return Math.floor(n) as UrgencyLevel;
}

/** Every stored Need as a board row, in no particular order. */
export function boardRows(needs: Readonly<Record<string, StoredNeed>>): BoardNeedRow[] {
  return Object.entries(needs).map(([id, n]) => ({
    id,
    title: n.title,
    unit: n.unit,
    needed: n.needed,
    urgency: toUrgencyLevel(n.urgency),
    claim: n.courier,
  }));
}

/** "N unsent edit(s)", read from the kit's sync status only (Req 9.2). */
export function unsentText(count: number): string {
  return `${count} unsent edit${count === 1 ? '' : 's'}`;
}
