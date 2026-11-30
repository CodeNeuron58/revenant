// describeStatus: the pure text model behind the Spirit Meter
// (design.md, "Spirit Meter"; Req 7.3, 7.6, Property 22).

import type { ConnectionState, SyncStatus } from '../sync-status';

export type SpiritTone = 'ok' | 'waiting' | 'warn';

export interface StatusDescription {
  stateLabel: 'Online' | 'Connecting' | 'Offline';
  countText: string;
  lastSyncText: string;
  storageText: string | null;
  tone: SpiritTone;
}

export interface DescribeStatusOptions {
  /**
   * Minutes to add to UTC when showing the last sync clock time. The caller
   * supplies it (e.g. `-new Date(now).getTimezoneOffset()`), so this function
   * stays pure and gives the same text in every environment. Default 0 (UTC).
   */
  utcOffsetMinutes?: number;
}

const STATE_LABELS: Record<ConnectionState, StatusDescription['stateLabel']> = {
  online: 'Online',
  connecting: 'Connecting',
  offline: 'Offline',
};

const TONES: Record<ConnectionState, SpiritTone> = {
  online: 'ok',
  connecting: 'waiting',
  offline: 'warn',
};

const STORAGE_TEXT = 'Not saving on this device';
const MAX_SHOWN = 999;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;

function countText(unsent: number): string {
  // Defensive clamp only: the SyncStatusHub already rejects non-integers and negatives.
  const n = Number.isFinite(unsent) && unsent > 0 ? Math.floor(unsent) : 0;
  return n > MAX_SHOWN ? `${MAX_SHOWN}+ unsent` : `${n} unsent`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function lastSyncText(lastSyncAt: number | null, now: number, offsetMinutes: number): string {
  if (lastSyncAt === null) return 'Never synced';
  // A sync stamped in the future (clock skew) shows the current time instead.
  const at = Math.min(lastSyncAt, now);
  const totalMinutes = Math.floor(at / MINUTE_MS) + Math.round(offsetMinutes);
  const minuteOfDay = ((totalMinutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `Last synced ${pad2(Math.floor(minuteOfDay / 60))}:${pad2(minuteOfDay % 60)}`;
}

/** Pure: reads only its arguments and returns a frozen description. */
export function describeStatus(
  status: Readonly<SyncStatus>,
  now: number,
  options: DescribeStatusOptions = {},
): Readonly<StatusDescription> {
  const offset = options.utcOffsetMinutes ?? 0;
  return Object.freeze({
    stateLabel: STATE_LABELS[status.connection],
    countText: countText(status.unsentCount),
    lastSyncText: lastSyncText(status.lastSyncAt, now, Number.isFinite(offset) ? offset : 0),
    storageText: status.storageFailure === null ? null : STORAGE_TEXT,
    // Losing local saves is the riskiest condition, so it always warns.
    tone: status.storageFailure === null ? TONES[status.connection] : 'warn',
  });
}
