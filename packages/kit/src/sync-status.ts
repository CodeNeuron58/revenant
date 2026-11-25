// Sync status types (design.md, "SyncStatus hub").
// For now this file holds only `KitErrorEvent`, which the DocEngine emits
// through `onError`. Task 8.1 adds the rest of this file (ConnectionState,
// StorageFailure, SyncStatus and the hub).

/** A kit error that is reported, never thrown to the App (Req 2.5, 2.6, 5.10). */
export type KitErrorEvent =
  | { kind: 'invalid-remote-data'; path: string }
  | { kind: 'rejected-remote-update'; reason: string }
  | { kind: 'counter-overflow'; path: string };
