// The Local_Store contract: what the kit persists on the device and how a
// reopened doc gets it back. Two implementations: the IndexedDB store (task
// 9.3, y-indexeddb plus the `revenant-kit` meta DB) and MemoryLocalStore,
// which Vitest and the chaos harness use instead of IndexedDB (Req 9.10).
//
// RELOAD RULE (binds every implementation): every reload loads the saved state
// into a doc with a NEW Yjs client id. The store never stores or restores a
// client id. Reasons:
// - Yjs 13.6.33 warns and switches ids when a doc with a fixed id loads
//   updates that carry that same id.
// - After lost writes, a reused id could reuse clocks the server already
//   holds for different content.
// Pending rows (UnsentRow) keep the OLD client ids they were recorded under;
// those ids name past writers, they are never given to a new doc.

import type { StorageFailure } from './sync-status';
import type { UnsentRow } from './unsent-tracker';

export type LocalStoreErrorKind = StorageFailure['kind'];

/**
 * Every rejection from a LocalStore is a LocalStoreError. `kind` maps one to
 * one onto `StorageFailure.kind`, so callers can set the Sync_Status from it.
 */
export class LocalStoreError extends Error {
  override readonly name = 'LocalStoreError';
  readonly kind: LocalStoreErrorKind;

  constructor(kind: LocalStoreErrorKind, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.kind = kind;
  }

  /** The Sync_Status value for this rejection. */
  toStorageFailure(): StorageFailure {
    return { kind: this.kind, message: this.message };
  }
}

/** What `load` returns for one room. */
export interface LoadedRoom {
  /**
   * Every saved update for the room, in save order, as separate updates (not
   * merged). Apply each one to a fresh doc; Yjs merges them in any order.
   * Empty for a room with nothing saved.
   */
  readonly updates: readonly Uint8Array[];
  /** The room's pending rows as last written by `writePendingRows`. */
  readonly pendingRows: readonly UnsentRow[];
}

/**
 * While IndexedDB is unavailable, every method except `getOrCreateDeviceId`
 * rejects with kind `unavailable`.
 */
export interface LocalStore {
  /** Loads one room. Rejects with kind `load` or `unavailable`. */
  load(roomId: string): Promise<LoadedRoom>;
  /** Appends one Yjs update to the room. Rejects with kind `save` or `unavailable`; a rejected save stores nothing. */
  saveUpdate(roomId: string, update: Uint8Array): Promise<void>;
  /**
   * Replaces the room's pending rows with `rows` (the tracker's full
   * `toRows(roomId)`), so a client with no rows left loses its row. Pending
   * rows are stored and loaded per room. Rejects like `saveUpdate`.
   */
  writePendingRows(roomId: string, rows: readonly UnsentRow[]): Promise<void>;
  /**
   * Replaces every saved update of the room with `state`, one full encoded
   * state (`Y.encodeStateAsUpdate`). Used by save retries and flush, since it
   * covers any update whose own write was lost. Rejects like `saveUpdate`.
   */
  storeFullState(roomId: string, state: Uint8Array): Promise<void>;
  /**
   * Reconciles the stored Device_Id with `chosenId`, the id `openDoc` already
   * chose synchronously (design open sequence, step 2; Req 4.11). Never
   * generates an id and never rejects:
   * - nothing stored: stores `chosenId` and resolves with it;
   * - `chosenId` stored: changes nothing and resolves with it;
   * - a different id stored: keeps it (no overwrite) and resolves with it;
   * - storage unavailable: stores nothing and resolves with `chosenId`.
   */
  getOrCreateDeviceId(chosenId: string): Promise<string>;
  /** Resolves once every write started so far has settled (Req 4.12). */
  flush(): Promise<void>;
  /** Flushes, then releases the store's resources. */
  close(): Promise<void>;
}
