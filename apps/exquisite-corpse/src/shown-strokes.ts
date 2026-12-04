// Shown_Strokes and the hidden claimant count (design.md, "src/shown-strokes.ts"; Req 4.6, 5.5, 5.6).

import type { ConflictRecord, JsonValue, LogEntry } from '@revenant/kit';

/**
 * With no Part_Artist (`null`), every entry in read order. With an artist
 * Device_Id, only the entries whose `by` is that id, in read order.
 */
export function shownStrokes<T extends JsonValue>(
  entries: readonly LogEntry<T>[],
  artist: string | null,
): LogEntry<T>[] {
  if (artist === null) return entries.slice();
  return entries.filter((e) => e.by === artist);
}

/**
 * 0 when there is no conflict. Otherwise the number of entries whose `by` is a
 * claimant's Device_Id other than the winner's. Entries by devices that never
 * claimed are neither shown nor counted.
 */
export function hiddenClaimantStrokes<T extends JsonValue>(
  entries: readonly LogEntry<T>[],
  conflict: ConflictRecord | null,
): number {
  if (conflict === null) return 0;
  const winner = conflict.winner.deviceId;
  const losers = new Set<string>();
  for (const c of conflict.claimants) {
    if (c.deviceId !== winner) losers.add(c.deviceId);
  }
  let n = 0;
  for (const e of entries) {
    if (losers.has(e.by)) n++;
  }
  return n;
}
