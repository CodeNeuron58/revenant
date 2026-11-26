// Sync status types and the SyncStatusHub (design.md, "SyncStatusHub").
// The hub holds one Revenant_Doc's current SyncStatus, compares each update
// structurally, and notifies subscribers synchronously on a change
// (Req 7.1, 7.2). Wiring to the tracker, store and session comes later.

/** A kit error that is reported, never thrown to the App (Req 2.5, 2.6, 5.10). */
export type KitErrorEvent =
  | { kind: 'invalid-remote-data'; path: string }
  | { kind: 'rejected-remote-update'; reason: string }
  | { kind: 'counter-overflow'; path: string };

export type ConnectionState = 'offline' | 'connecting' | 'online';

export interface StorageFailure {
  kind: 'unavailable' | 'load' | 'save';
  message: string;
}

export interface SyncStatus {
  connection: ConnectionState;
  /** Integer >= 0. */
  unsentCount: number;
  /** ms epoch of the last confirmation or completed handshake. */
  lastSyncAt: number | null;
  storageFailure: StorageFailure | null;
}

export type SyncStatusListener = (status: Readonly<SyncStatus>) => void;

export interface SyncStatusHub {
  /** Current status: a frozen snapshot, the same object until a change. */
  get(): Readonly<SyncStatus>;
  /**
   * Validates and applies `patch`. Throws `TypeError` (and changes nothing)
   * on an unknown key or an invalid value. Keys whose value is `undefined`
   * are skipped. Notifies subscribers before returning, only on a change.
   */
  update(patch: Partial<SyncStatus>): void;
  /** Adds a listener. Returns an unsubscribe function (idempotent). */
  subscribe(cb: SyncStatusListener): () => void;
}

const CONNECTION_STATES: readonly string[] = ['offline', 'connecting', 'online'];
const STORAGE_KINDS: readonly string[] = ['unavailable', 'load', 'save'];
const KEYS: readonly string[] = ['connection', 'unsentCount', 'lastSyncAt', 'storageFailure'];

const DEFAULT_STATUS: SyncStatus = {
  connection: 'offline',
  unsentCount: 0,
  lastSyncAt: null,
  storageFailure: null,
};

function validatePatch(patch: unknown): Partial<SyncStatus> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new TypeError('SyncStatus patch must be an object');
  }
  const out: Partial<SyncStatus> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!KEYS.includes(key)) {
      throw new TypeError(`Unknown SyncStatus key: ${key}`);
    }
    if (value === undefined) continue;
    switch (key) {
      case 'connection':
        if (typeof value !== 'string' || !CONNECTION_STATES.includes(value)) {
          throw new TypeError(`Invalid connection state: ${String(value)}`);
        }
        out.connection = value as ConnectionState;
        break;
      case 'unsentCount':
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
          throw new TypeError(`Invalid unsentCount: ${String(value)}`);
        }
        out.unsentCount = value;
        break;
      case 'lastSyncAt':
        if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
          throw new TypeError(`Invalid lastSyncAt: ${String(value)}`);
        }
        out.lastSyncAt = value as number | null;
        break;
      case 'storageFailure': {
        if (value === null) {
          out.storageFailure = null;
          break;
        }
        const v = value as { kind?: unknown; message?: unknown };
        if (
          typeof value !== 'object' ||
          typeof v.kind !== 'string' ||
          !STORAGE_KINDS.includes(v.kind) ||
          typeof v.message !== 'string'
        ) {
          throw new TypeError('Invalid storageFailure');
        }
        // Copy only the declared fields and freeze, so callers can't mutate it.
        out.storageFailure = Object.freeze({
          kind: v.kind as StorageFailure['kind'],
          message: v.message,
        });
        break;
      }
    }
  }
  return out;
}

function sameFailure(a: StorageFailure | null, b: StorageFailure | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.message === b.message;
}

function sameStatus(a: SyncStatus, b: SyncStatus): boolean {
  return (
    a.connection === b.connection &&
    a.unsentCount === b.unsentCount &&
    a.lastSyncAt === b.lastSyncAt &&
    sameFailure(a.storageFailure, b.storageFailure)
  );
}

/**
 * Creates a hub. `initial` is validated like an `update` patch and merged over
 * the defaults (offline, 0 unsent, never synced, no storage failure).
 *
 * Re-entrancy: an `update` made by a subscriber is applied at once (`get()`
 * shows it), but its notification is queued and delivered after the current
 * round reaches every subscriber. Rounds run in order, one per changed
 * `update`, so no notification is lost and the last round carries the final
 * status.
 */
export function createSyncStatusHub(initial: Partial<SyncStatus> = {}): SyncStatusHub {
  let current: Readonly<SyncStatus> = Object.freeze({ ...DEFAULT_STATUS, ...validatePatch(initial) });
  const listeners = new Set<SyncStatusListener>();
  const queue: Readonly<SyncStatus>[] = [];
  let notifying = false;

  function drain(): void {
    notifying = true;
    try {
      while (queue.length > 0) {
        const snapshot = queue.shift()!;
        for (const cb of [...listeners]) {
          // Skip listeners removed earlier in this round.
          if (!listeners.has(cb)) continue;
          try {
            cb(snapshot);
          } catch (err) {
            queueMicrotask(() => {
              throw err;
            });
          }
        }
      }
    } finally {
      notifying = false;
    }
  }

  return {
    get: () => current,

    update(patch) {
      const valid = validatePatch(patch);
      const next: SyncStatus = { ...current, ...valid };
      if (sameStatus(current, next)) return;
      // Keep the existing failure object when only other fields changed.
      if (sameFailure(current.storageFailure, next.storageFailure)) {
        next.storageFailure = current.storageFailure;
      }
      current = Object.freeze(next);
      queue.push(current);
      if (!notifying) drain();
    },

    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
