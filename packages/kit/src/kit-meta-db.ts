// The kit meta database (design: LocalStore): a raw IndexedDB database
// `revenant-kit`, separate from y-indexeddb's per-room databases. It holds the
// Device_Id (Req 4.11) and the UnsentTracker rows (Req 6.4). The IndexedDB
// Local_Store (task 9.3) wraps it; no Vitest test touches it (Playwright,
// task 17, covers it in a real browser).
//
// Schema, version 1:
// - `device`: out-of-line keys. The Device_Id is stored directly as a string
//   under the key 'deviceId'.
// - `pending`: keyPath ['roomId', 'clientId'], so each UnsentRow is stored as
//   is; index `roomId` on 'roomId'.
//
// Reload rule (local-store.ts): this module never stores a Yjs client id for
// the current session. Pending rows keep the client ids they were recorded
// under; those name past writers.
//
// Errors: every rejection is a LocalStoreError with the original error as
// `cause`. Open failure, a blocked upgrade, a missing factory or a closed
// connection -> 'unavailable'; failures while reading -> 'load'; failures
// while writing -> 'save'.

import { LocalStoreError } from './local-store';
import type { UnsentRow } from './unsent-tracker';

export const KIT_META_DB_NAME = 'revenant-kit';
export const KIT_META_DB_VERSION = 1;

const DEVICE_STORE = 'device';
const DEVICE_KEY = 'deviceId';
const PENDING_STORE = 'pending';
const ROOM_INDEX = 'roomId';

export interface KitMetaDb {
  /**
   * The stored Device_Id, or `chosenId` stored in the same readwrite
   * transaction that found none. A stored id is never overwritten, even when
   * it differs from `chosenId`. IndexedDB runs overlapping readwrite
   * transactions on one store one after another, so two tabs racing on a fresh
   * device both end with the id the first transaction stored.
   */
  getOrCreateDeviceId(chosenId: string): Promise<string>;
  /** The room's pending rows, clientId ascending. Rejects with 'load' or 'unavailable'. */
  readPendingRows(roomId: string): Promise<UnsentRow[]>;
  /**
   * Replaces the room's pending rows with `rows` in one readwrite transaction:
   * deletes every row of the room, then puts each row. Resolves on transaction
   * `complete`. A row whose roomId differs from `roomId` rejects with 'save'
   * before anything is written. Rejects with 'save' or 'unavailable'.
   */
  writePendingRows(roomId: string, rows: readonly UnsentRow[]): Promise<void>;
  /** Closes the connection. Later calls reject with 'unavailable'. Idempotent. */
  close(): void;
}

/**
 * Opens (creating or upgrading) the kit meta database. `factory` defaults to
 * `globalThis.indexedDB`; when there is none, or the open fails or is blocked,
 * it rejects with a LocalStoreError of kind 'unavailable'.
 */
export function openKitMetaDb(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<KitMetaDb> {
  return new Promise<KitMetaDb>((resolve, reject) => {
    if (factory === undefined || factory === null) {
      reject(new LocalStoreError('unavailable', 'IndexedDB is not available'));
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(KIT_META_DB_NAME, KIT_META_DB_VERSION);
    } catch (cause) {
      reject(new LocalStoreError('unavailable', `Opening '${KIT_META_DB_NAME}' failed`, { cause }));
      return;
    }
    let settled = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DEVICE_STORE)) db.createObjectStore(DEVICE_STORE);
      if (!db.objectStoreNames.contains(PENDING_STORE)) {
        const pending = db.createObjectStore(PENDING_STORE, { keyPath: ['roomId', 'clientId'] });
        pending.createIndex(ROOM_INDEX, 'roomId', { unique: false });
      }
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new LocalStoreError('unavailable', `Opening '${KIT_META_DB_NAME}' is blocked by another tab`));
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(new LocalStoreError('unavailable', `Opening '${KIT_META_DB_NAME}' failed`, { cause: request.error }));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        // We already rejected (blocked); do not leak the late connection.
        db.close();
        return;
      }
      settled = true;
      resolve(new IdbKitMetaDb(db));
    };
  });
}

type Phase = 'load' | 'save';

class IdbKitMetaDb implements KitMetaDb {
  private closed = false;

  constructor(private readonly db: IDBDatabase) {
    // Let another tab upgrade the schema instead of blocking it.
    db.onversionchange = () => this.close();
  }

  getOrCreateDeviceId(chosenId: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (typeof chosenId !== 'string' || chosenId.length === 0) {
        reject(new LocalStoreError('save', 'getOrCreateDeviceId: chosenId must be a non-empty string'));
        return;
      }
      const tx = this.begin(DEVICE_STORE, 'readwrite', reject);
      if (tx === null) return;
      let phase: Phase = 'load';
      let deviceId: string | null = null;
      watch(tx, () => phase, 'Device_Id', reject, () => {
        if (deviceId === null) reject(new LocalStoreError('load', 'Device_Id transaction completed without an id'));
        else resolve(deviceId);
      });
      const store = tx.objectStore(DEVICE_STORE);
      const get = store.get(DEVICE_KEY);
      get.onsuccess = () => {
        const stored: unknown = get.result;
        if (typeof stored === 'string' && stored.length > 0) {
          deviceId = stored;
          return;
        }
        phase = 'save';
        deviceId = chosenId;
        store.put(deviceId, DEVICE_KEY);
      };
    });
  }

  readPendingRows(roomId: string): Promise<UnsentRow[]> {
    return new Promise<UnsentRow[]>((resolve, reject) => {
      const tx = this.begin(PENDING_STORE, 'readonly', reject);
      if (tx === null) return;
      let rows: UnsentRow[] = [];
      watch(tx, () => 'load', `pending rows of room '${roomId}'`, reject, () => resolve(rows));
      const get = tx.objectStore(PENDING_STORE).index(ROOM_INDEX).getAll(IDBKeyRange.only(roomId));
      get.onsuccess = () => {
        // Index order is roomId, then primary key, so clientId ascending.
        rows = (get.result as unknown[]).filter(isUnsentRow).map(copyRow);
      };
    });
  }

  writePendingRows(roomId: string, rows: readonly UnsentRow[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const foreign = rows.find((row) => row.roomId !== roomId);
      if (foreign !== undefined) {
        reject(new LocalStoreError('save', `writePendingRows('${roomId}') got a row for room '${foreign.roomId}'`));
        return;
      }
      const tx = this.begin(PENDING_STORE, 'readwrite', reject);
      if (tx === null) return;
      watch(tx, () => 'save', `pending rows of room '${roomId}'`, reject, () => resolve());
      const store = tx.objectStore(PENDING_STORE);
      const keys = store.index(ROOM_INDEX).getAllKeys(IDBKeyRange.only(roomId));
      keys.onsuccess = () => {
        for (const key of keys.result) store.delete(key);
        for (const row of rows) store.put(copyRow(row));
      };
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  /** Starts a transaction, or rejects with 'unavailable' and returns null. */
  private begin(store: string, mode: IDBTransactionMode, reject: (e: LocalStoreError) => void): IDBTransaction | null {
    if (this.closed) {
      reject(new LocalStoreError('unavailable', `'${KIT_META_DB_NAME}' is closed`));
      return null;
    }
    try {
      return this.db.transaction(store, mode);
    } catch (cause) {
      reject(new LocalStoreError('unavailable', `'${KIT_META_DB_NAME}' cannot start a transaction`, { cause }));
      return null;
    }
  }
}

/**
 * Settles on the transaction, not on single requests: `complete` resolves; a
 * request error aborts the transaction, and `abort` rejects with the kind of
 * the phase the transaction was in.
 */
function watch(
  tx: IDBTransaction,
  phase: () => Phase,
  what: string,
  reject: (e: LocalStoreError) => void,
  onComplete: () => void,
): void {
  tx.oncomplete = onComplete;
  tx.onabort = () => {
    const kind = phase();
    const verb = kind === 'load' ? 'Reading' : 'Writing';
    reject(new LocalStoreError(kind, `${verb} ${what} failed`, { cause: tx.error }));
  };
}

function isUnsentRow(value: unknown): value is UnsentRow {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row['roomId'] === 'string' &&
    typeof row['clientId'] === 'number' &&
    Array.isArray(row['clocks']) &&
    row['clocks'].every((c) => typeof c === 'number')
  );
}

function copyRow(row: UnsentRow): UnsentRow {
  return { roomId: row.roomId, clientId: row.clientId, clocks: [...row.clocks] };
}
