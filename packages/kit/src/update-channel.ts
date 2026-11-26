// The Update_Channel: plain byte arrays in and out of one DocEngine's Y.Doc,
// so a transport the kit does not know about (séance QR frames, a file, a
// test) can sync a Replica (Req 8.4–8.9). The SyncSession uses the internal
// `applyRemote` for updates from the sync server.
//
// Every input is validated before the document is touched: a rejected call
// opens no transaction, so no subscriber, `onError` listener, `update`
// listener (Local_Store, UnsentTracker) or Sync_Status sees it.
//
// `applyUpdate` and `applyRemote` refuse to run inside an open transaction
// (for example inside `engine.transact`). Yjs would merge the update into the
// outer transaction and give it that transaction's origin, usually `LOCAL`,
// so remote content would count as a Local_Change.

import * as Y from 'yjs';
import type { DocEngine } from './doc-engine';
import { InvalidStateSummaryError, InvalidUpdateError } from './errors';
import { CHANNEL, LOCAL, SERVER } from './origins';

/** Public Update_Channel. Its types mention only `Uint8Array`, never a Yjs type (Req 8.2). */
export interface UpdateChannel {
  /** A State_Summary of this Replica: which updates it holds (Req 8.4). */
  stateSummary(): Uint8Array;
  /**
   * With a remote State_Summary, exactly the updates this Replica holds that
   * the summary does not record (Req 8.5). With none, the full state (Req 8.6).
   * Relayed_Data from other Replicas is included unchanged (Req 2.7).
   * Throws `InvalidStateSummaryError` for a summary that does not decode, has a
   * clock that is not a non-negative safe integer, or is not in canonical
   * encoding; nothing is exported then (Req 8.7).
   */
  exportUpdates(summary?: Uint8Array): Uint8Array;
  /**
   * Applies an update with origin `CHANNEL`. Subscribers are notified before
   * this returns and the Local_Store persists it (Req 8.8). Throws
   * `InvalidUpdateError` for zero-length or undecodable bytes, before anything
   * changes (Req 8.9). Throws before anything changes when called inside an
   * open transaction, such as inside `engine.transact`.
   */
  applyUpdate(update: Uint8Array): void;
  /**
   * Calls `cb` with each update made on this device (origin `LOCAL`) or applied
   * through this channel (origin `CHANNEL`). Updates from the sync server are
   * not included. Returns an unsubscribe function.
   */
  onLocalUpdate(cb: (update: Uint8Array) => void): () => void;
}

/** Internal: the public channel plus the SyncSession's entry for server updates. Never exposed to Apps. */
export interface UpdateChannelBinding {
  /** The object Apps receive. It carries only the four public methods. */
  readonly channel: UpdateChannel;
  /** Same validation and open-transaction guard as `applyUpdate`, origin `SERVER`. Used by the SyncSession (Req 5.8). */
  applyRemote(update: Uint8Array): void;
}

/** Binds an Update_Channel to `engine.ydoc`. */
export function createUpdateChannel(engine: Pick<DocEngine, 'ydoc'>): UpdateChannelBinding {
  const doc = engine.ydoc;
  const listeners = new Set<(update: Uint8Array) => void>();

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== LOCAL && origin !== CHANNEL) return;
    for (const cb of [...listeners]) {
      try {
        // A copy per listener: the same array also goes to the Local_Store.
        cb(update.slice());
      } catch (err) {
        // A throwing listener must not break the Yjs transaction cleanup.
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  });

  const apply = (update: unknown, origin: typeof CHANNEL | typeof SERVER): void => {
    if (doc._transaction !== null) {
      throw new Error(
        'UpdateChannel: cannot apply an update inside an open transaction (such as engine.transact); ' +
          'it would take the origin of that transaction',
      );
    }
    const bytes = checkUpdate(update);
    try {
      Y.applyUpdate(doc, bytes, origin);
    } catch (cause) {
      // Yjs integrates inside a transaction whose cleanup still runs when it
      // throws, so part of the update may already be in the document.
      throw new InvalidUpdateError('it decoded but failed to apply; the document may hold part of it', { cause });
    }
  };

  const channel: UpdateChannel = Object.freeze({
    stateSummary: (): Uint8Array => Y.encodeStateVector(doc),
    exportUpdates: (summary?: Uint8Array): Uint8Array =>
      summary === undefined ? Y.encodeStateAsUpdate(doc) : Y.encodeStateAsUpdate(doc, checkSummary(summary)),
    applyUpdate: (update: Uint8Array): void => apply(update, CHANNEL),
    onLocalUpdate: (cb: (update: Uint8Array) => void): (() => void) => {
      if (typeof cb !== 'function') throw new TypeError('onLocalUpdate: callback must be a function');
      // Wrapped so subscribing the same function twice gives two independent subscriptions.
      const entry = (u: Uint8Array): void => cb(u);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  });

  return Object.freeze({
    channel,
    applyRemote: (update: Uint8Array): void => apply(update, SERVER),
  });
}

function checkUpdate(update: unknown): Uint8Array {
  if (!(update instanceof Uint8Array)) throw new InvalidUpdateError('expected a Uint8Array');
  if (update.length === 0) throw new InvalidUpdateError('zero-length byte array');
  try {
    Y.decodeUpdate(update);
  } catch (cause) {
    throw new InvalidUpdateError('the bytes do not decode as an update', { cause });
  }
  return update;
}

function checkSummary(summary: unknown): Uint8Array {
  if (!(summary instanceof Uint8Array)) throw new InvalidStateSummaryError('expected a Uint8Array');
  let sv: Map<number, number>;
  try {
    sv = Y.decodeStateVector(summary);
  } catch (cause) {
    throw new InvalidStateSummaryError('the bytes do not decode as a State_Summary', { cause });
  }
  // The varint decoder cannot yield a negative number, but its final byte can
  // push a value past 2^53 - 1 without an error.
  for (const [client, clock] of sv) {
    if (!isNonNegativeSafeInteger(client) || !isNonNegativeSafeInteger(clock)) {
      throw new InvalidStateSummaryError('a client id or clock is not a non-negative safe integer');
    }
  }
  // Catches padded varints, repeated or unordered clients and trailing bytes.
  if (!bytesEqual(Y.encodeStateVector(sv), summary)) {
    throw new InvalidStateSummaryError('the bytes are not a canonical State_Summary encoding');
  }
  return summary;
}

function isNonNegativeSafeInteger(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 0;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
