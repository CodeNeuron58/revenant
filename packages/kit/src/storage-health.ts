// Storage health for one room (Req 4.10, 6.10): turns a rejected Local_Store
// write into a `save` Storage_Failure and retries until a write succeeds.
//
// Flow:
// - `reportFailure(err)`: callers pass any rejected write. It sets
//   `storageFailure: { kind: 'save', message }` and, unless a retry is
//   already pending or running, schedules one in 5 s. The change stays in the
//   in-memory doc and in the UnsentTracker; nothing is rolled back.
// - While failing, each Local_Change (a `ydoc` update with origin `LOCAL`)
//   starts a retry at once. While not failing, Local_Changes trigger nothing.
// - A retry writes the full state (`storeFullState`), then the tracker's
//   rows (`writePendingRows`). The full state covers every update whose own
//   write was lost.
// - Retries never overlap. A trigger (Local_Change or `reportFailure`) during
//   a retry marks "retry again after this one". When the retry settles:
//   success with no mark clears `storageFailure` (null) and stops; success
//   with a mark runs another retry at once without clearing, since the state
//   it wrote may miss the newer change; failure keeps the failure (new
//   message) and retries at once if marked, otherwise in 5 s.
// - `dispose()` clears the timer and the listener. A retry still in flight
//   settles without touching the hub or scheduling anything.
//
// The per-update save path (calling `saveUpdate` on each doc-changing update,
// in order) is left to `openDoc` (task 10), which owns the wiring; it routes
// each rejection into `reportFailure`.

import * as Y from 'yjs';
import type { DocEngine } from './doc-engine';
import type { LocalStore } from './local-store';
import { LOCAL } from './origins';
import type { SyncStatusHub } from './sync-status';
import type { UnsentTracker } from './unsent-tracker';

/** Retry interval while a save failure is set (Req 4.10). */
export const STORAGE_RETRY_MS = 5000;

export interface StorageHealthTimers {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface StorageHealthOptions {
  readonly roomId: string;
  readonly store: Pick<LocalStore, 'storeFullState' | 'writePendingRows'>;
  readonly hub: Pick<SyncStatusHub, 'update'>;
  readonly engine: Pick<DocEngine, 'ydoc'>;
  readonly tracker: Pick<UnsentTracker, 'toRows'>;
  /**
   * Whether a retry may write the tracker's rows. Default: always. `openDoc`
   * returns false until the stored rows have been read (`fromRows`), because a
   * row write replaces the room's stored rows and would drop rows not yet read.
   * A retry that skips the rows still writes the full state.
   */
  readonly rowsReady?: () => boolean;
  /** Default: the global timers, looked up at call time (so fake timers work). */
  readonly timers?: StorageHealthTimers;
}

export interface StorageHealth {
  /** Reports one rejected Local_Store write. Never throws. */
  reportFailure(err: unknown): void;
  /** Stops the timer and the Local_Change listener. Idempotent. */
  dispose(): void;
}

const defaultTimers: StorageHealthTimers = {
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function messageOf(err: unknown): string {
  if (err instanceof Error && err.message !== '') return err.message;
  if (typeof err === 'string' && err !== '') return err;
  return 'Saving to local storage failed';
}

export function createStorageHealth(options: StorageHealthOptions): StorageHealth {
  const { roomId, store, hub, engine, tracker } = options;
  const rowsReady = options.rowsReady ?? (() => true);
  const timers = options.timers ?? defaultTimers;
  const doc = engine.ydoc;

  let failing = false;
  let inFlight = false;
  let again = false;
  let timer: { handle: unknown } | null = null;
  let disposed = false;

  const setFailure = (err: unknown): void => {
    hub.update({ storageFailure: { kind: 'save', message: messageOf(err) } });
  };

  const cancelTimer = (): void => {
    if (timer !== null) {
      timers.clearTimeout(timer.handle);
      timer = null;
    }
  };

  const schedule = (): void => {
    cancelTimer();
    const entry = { handle: undefined as unknown };
    entry.handle = timers.setTimeout(() => {
      if (timer !== entry) return;
      timer = null;
      startRetry();
    }, STORAGE_RETRY_MS);
    timer = entry;
  };

  const writeAll = async (): Promise<void> => {
    await store.storeFullState(roomId, Y.encodeStateAsUpdate(doc));
    if (rowsReady()) await store.writePendingRows(roomId, tracker.toRows(roomId));
  };

  const settle = (err: unknown, ok: boolean): void => {
    inFlight = false;
    if (disposed) return;
    const rerun = again;
    again = false;
    if (ok && !rerun) {
      failing = false;
      hub.update({ storageFailure: null });
      return;
    }
    if (!ok) setFailure(err);
    if (rerun) startRetry();
    else schedule();
  };

  function startRetry(): void {
    if (disposed) return;
    if (inFlight) {
      again = true;
      return;
    }
    cancelTimer();
    inFlight = true;
    writeAll().then(
      () => settle(undefined, true),
      (err: unknown) => settle(err, false),
    );
  }

  const onUpdate = (_update: Uint8Array, origin: unknown): void => {
    if (origin !== LOCAL || !failing || disposed) return;
    startRetry();
  };
  doc.on('update', onUpdate);

  return {
    reportFailure(err) {
      if (disposed) return;
      failing = true;
      setFailure(err);
      if (inFlight) again = true;
      else if (timer === null) schedule();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelTimer();
      doc.off('update', onUpdate);
    },
  };
}
