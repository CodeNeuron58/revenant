/**
 * Reconnect backoff for the WebSocket transport (Req 5.5).
 *
 * Delays are 500 ms × 2^n, capped at 30 000 ms, with no attempt limit:
 * 500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, ...
 *
 * Pure: no timers here. The transport asks for the next delay and schedules it.
 */

export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MAX_MS = 30_000;

export interface Backoff {
  /** Returns the delay in ms before the next attempt and advances the sequence. */
  next(): number;
  /** Makes the next `next()` return `BACKOFF_BASE_MS` again. */
  reset(): void;
}

export function createBackoff(): Backoff {
  // Hold the upcoming delay itself rather than an attempt count, so the
  // value never grows past the cap however many times next() is called.
  let upcoming = BACKOFF_BASE_MS;
  return {
    next(): number {
      const delay = upcoming;
      upcoming = Math.min(upcoming * 2, BACKOFF_MAX_MS);
      return delay;
    },
    reset(): void {
      upcoming = BACKOFF_BASE_MS;
    },
  };
}
