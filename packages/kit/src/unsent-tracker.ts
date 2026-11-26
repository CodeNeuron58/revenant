// UnsentTracker: counts this device's Local_Changes the sync server has not
// confirmed yet (Req 6.2–6.4, 6.6–6.9). Design: "UnsentTracker".
//
// Model
// - `pending` maps a Yjs client id to the ascending end clocks of unconfirmed
//   Local_Changes, one entry per Local_Change. An end clock is the client's
//   state-vector value right after the change (exclusive end, like `to` in
//   `Y.parseUpdateMeta`).
// - `serverSV` is the server's state vector as learned in the current
//   connection, or `null` before the first step 1.
// - A Local_Change with end clock `e` of client `c` is confirmed when
//   `serverSV[c] >= e`. Confirmed entries are removed for good, so the count
//   never goes below zero and never drops twice for one change (Req 6.3, 6.7).
//
// Confirmation strategy: `SERVER_CONTRACT` records that the pinned stock
// `@y/websocket-server@0.1.1` sends step 1 on every connect and echoes every
// integrated update to its sender (`stepOneOnConnect: true`,
// `echoesToSender: true`). So the tracker confirms from the server's step 1
// state vector and from echoed updates. The reconnect-probe fallback is not
// implemented because it is not needed.
//
// Which origins count: only `LOCAL`. Req 6.2 counts "a Local_Change", and
// Req 6.8 says "WHEN the Kit receives changes made on another device, from the
// Sync_Server, the Update_Channel or any other Replica, THE Kit SHALL leave the
// Unsent_Count unchanged." `SERVER` and `CHANNEL` transactions (séance or any
// other Replica's data) are therefore ignored, as is any foreign origin.
//
// Client ids: the entry is keyed by `doc.clientID` read in `afterTransaction`.
// Yjs reassigns `clientID` only after a non-local transaction (remote apply)
// that touched the current id, and it does so after `afterTransaction` has
// run. A LOCAL transaction is a local Yjs transaction, so the id read there is
// the one that wrote the change. After a reassignment, old entries stay under
// the old id and are confirmed by `serverSV[oldId]`; new changes use the new id.

import * as Y from 'yjs';
import type { DocEngine } from './doc-engine';
import { LOCAL } from './origins';

/** One persisted row of pending end clocks (kit meta DB, written by the LocalStore). */
export interface UnsentRow {
  readonly roomId: string;
  readonly clientId: number;
  readonly clocks: readonly number[];
}

export interface UnsentTrackerOptions {
  /** Clock for `lastSyncAt`, integer ms. Default `Date.now`. */
  readonly now?: () => number;
}

export interface UnsentTracker {
  /** Number of Local_Changes not yet confirmed. Always >= 0. */
  unsentCount(): number;
  /** `now()` at the last confirmation that removed something; `null` before any. */
  lastSyncAt(): number | null;
  /**
   * Server step 1 payload: an encoded state vector (`Y.encodeStateVector`
   * format). Replaces `serverSV`, then confirms. The SyncSession validates
   * the bytes before calling; undecodable bytes throw from Yjs.
   */
  onServerStepOne(stateVector: Uint8Array): void;
  /**
   * A step 2 or update received from the server. Raises `serverSV[c]` to
   * `Y.parseUpdateMeta(update).to[c]`, then confirms. Before the first step 1
   * of a connection, `serverSV` starts from an empty map. A well-formed empty
   * update changes nothing.
   */
  onServerUpdate(update: Uint8Array): void;
  /** Removes every pending entry covered by `serverSV`. No-op while `serverSV` is null. */
  confirm(): void;
  /** Connection lost: forgets `serverSV`, keeps every pending entry (Req 6.9). */
  onDisconnect(): void;
  /** One row per client that has pending clocks, clocks ascending. */
  toRows(roomId: string): UnsentRow[];
  /**
   * Merges persisted rows into `pending` (Req 6.4). The caller passes the rows
   * stored for this tracker's room; `roomId` is not filtered here. Malformed
   * rows and clocks are skipped. Clocks greater than `localStateVector[c]`
   * (encoded state vector of the reopened doc) are dropped: those changes never
   * reached IndexedDB. Duplicates of existing entries are not added twice.
   */
  fromRows(rows: readonly unknown[], localStateVector: Uint8Array): void;
  /** Called synchronously whenever `unsentCount` or `lastSyncAt` changes. Returns an unsubscribe function. */
  onChange(cb: () => void): () => void;
  /** Removes the Yjs listener and every `onChange` subscriber. */
  destroy(): void;
}

function isEndClock(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function isClientId(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

export function createUnsentTracker(
  engine: Pick<DocEngine, 'ydoc'>,
  options: UnsentTrackerOptions = {},
): UnsentTracker {
  const doc = engine.ydoc;
  const now = options.now ?? Date.now;
  const pending = new Map<number, number[]>();
  const listeners = new Set<() => void>();
  let serverSV: Map<number, number> | null = null;
  let count = 0;
  let lastSync: number | null = null;

  const notify = (): void => {
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch (err) {
        // Runs inside Yjs transaction cleanup: rethrow later so `update`
        // still reaches storage and sync.
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  };

  /** Inserts `clock` into the ascending list of `clientId` unless present. Returns whether it was added. */
  const addEntry = (clientId: number, clock: number): boolean => {
    const list = pending.get(clientId);
    if (list === undefined) {
      pending.set(clientId, [clock]);
      return true;
    }
    let i = list.length;
    while (i > 0 && list[i - 1]! > clock) i--;
    if (i > 0 && list[i - 1] === clock) return false;
    list.splice(i, 0, clock);
    return true;
  };

  const removeCovered = (): number => {
    if (serverSV === null) return 0;
    let removed = 0;
    for (const [clientId, list] of pending) {
      const known = serverSV.get(clientId) ?? 0;
      let n = 0;
      while (n < list.length && list[n]! <= known) n++;
      if (n === 0) continue;
      removed += n;
      if (n === list.length) pending.delete(clientId);
      else list.splice(0, n);
    }
    return removed;
  };

  const confirm = (): void => {
    const removed = removeCovered();
    if (removed === 0) return;
    count -= removed;
    lastSync = now();
    notify();
  };

  const onAfterTransaction = (tr: Y.Transaction): void => {
    if (tr.origin !== LOCAL) return;
    const clientId = doc.clientID;
    const before = tr.beforeState.get(clientId) ?? 0;
    const after = tr.afterState.get(clientId) ?? 0;
    if (after <= before) return;
    if (!addEntry(clientId, after)) return;
    count++;
    notify();
  };
  doc.on('afterTransaction', onAfterTransaction);

  return {
    unsentCount: () => count,
    lastSyncAt: () => lastSync,
    onServerStepOne(stateVector) {
      serverSV = Y.decodeStateVector(stateVector);
      confirm();
    },
    onServerUpdate(update) {
      const { to } = Y.parseUpdateMeta(update);
      const sv = serverSV ?? new Map<number, number>();
      serverSV = sv;
      for (const [clientId, clock] of to) {
        if (clock > (sv.get(clientId) ?? 0)) sv.set(clientId, clock);
      }
      confirm();
    },
    confirm,
    onDisconnect() {
      serverSV = null;
    },
    toRows(roomId) {
      return [...pending]
        .filter(([, list]) => list.length > 0)
        .map(([clientId, list]) => ({ roomId, clientId, clocks: [...list] }));
    },
    fromRows(rows, localStateVector) {
      const local = Y.decodeStateVector(localStateVector);
      let added = 0;
      for (const row of rows) {
        if (typeof row !== 'object' || row === null) continue;
        const { clientId, clocks } = row as Record<string, unknown>;
        if (!isClientId(clientId) || !Array.isArray(clocks)) continue;
        const limit = local.get(clientId) ?? 0;
        for (const clock of clocks as unknown[]) {
          if (!isEndClock(clock) || clock > limit) continue;
          if (addEntry(clientId, clock)) added++;
        }
      }
      if (added === 0) return;
      count += added;
      notify();
      confirm();
    },
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    destroy() {
      doc.off('afterTransaction', onAfterTransaction);
      listeners.clear();
    },
  };
}
