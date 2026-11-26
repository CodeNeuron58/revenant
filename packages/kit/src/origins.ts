// Transaction origins. Every Yjs transaction the kit opens carries one of
// these, so listeners can tell where a change came from:
// - LOCAL: an edit made through this engine (handles, `write`, `transact`).
//   The UnsentTracker counts only these (Req 6.2, 6.8).
// - CHANNEL: an update applied through the public Update_Channel (Req 8.8).
// - SERVER: an update the SyncSession received from the sync server. The
//   session never sends these back (Req 5.3).
// - STORE: saved data `openDoc` loaded from the Local_Store (on open and on a
//   late load). It is not a Local_Change, so the tracker and storage health
//   ignore it, and `openDoc` does not save it again: it is already stored.

export const LOCAL: unique symbol = Symbol('revenant:local');
export const CHANNEL: unique symbol = Symbol('revenant:channel');
export const SERVER: unique symbol = Symbol('revenant:server');
export const STORE: unique symbol = Symbol('revenant:store');

export type Origin = typeof LOCAL | typeof CHANNEL | typeof SERVER | typeof STORE;
