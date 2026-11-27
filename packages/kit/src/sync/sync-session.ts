// SyncSession: the transport-independent sync client state machine
// (design.md, "Sync client"; Req 5.2–5.6, 5.8, 5.10, 6.5, 6.9).
//
// Inputs (called by the transport or the browser glue): `start`, `open`,
// `message`, `close`, `online`, `offline`, `dispose`. Outputs go through the
// injected `io` (`send`, `connect`, `close`), the SyncStatusHub
// (`connection`, `lastSyncAt`) and `emitError` (`rejected-remote-update`).
//
// Timers: injected `timers.setTimeout` / `clearTimeout` (default: the global
// ones) and `now` for `lastSyncAt`. The chaos harness and the tests pass a
// simulated clock, so every heartbeat, timeout and reconnect is deterministic.
// The session owns the reconnect Backoff and schedules retries itself; the
// transport only opens and closes sockets when asked and reports `open`,
// `message` and `close`.
//
// Handshake ("Online means handshake done"): per connection two flags,
// `sentStepTwo` (we answered the server's step 1) and `gotStepTwo` (the
// server's step 2 applied). Either may come first; whichever completes the
// pair sets `online`, raises `lastSyncAt`, resets the backoff and starts the
// heartbeat. Reaching `online` never touches the Unsent_Count (Req 6.6).
// Handshake timeout: `open()` arms one deadline of HANDSHAKE_TIMEOUT_MS per
// open socket. Other messages do not extend it. If the session is still not
// `online` when it fires, the socket is closed and retried through the
// backoff, the same path as the heartbeat reply timeout; the backoff is not
// reset. Reaching `online`, a close and `dispose` clear it.
//
// Before `start()`, the browser `online` / `offline` inputs do nothing: they
// neither connect, close nor schedule a retry. After `start()` they keep
// working across later disconnects.
//
// Confirmation follows `SERVER_CONTRACT` (step 1 on connect, echo to sender):
// the server's step 1 goes to `tracker.onServerStepOne`, every applied step 2
// and update to `tracker.onServerUpdate`. Our step 2 and live updates are
// confirmed by their echoes. There is no reconnect-probe fallback.
//
// Outbound: every `onLocalUpdate` update (origins LOCAL and CHANNEL; the
// channel never reports SERVER, so server content is never sent back, Req 5.3)
// is sent as a sync update while a connection is open, from `open` to
// `close`. Updates made while closed are not queued: the next handshake's
// step 2 (`exportUpdates(serverStateVector)`) carries them (Req 5.4, 6.5, 6.9).
//
// Inbound errors (Req 5.10): an undecodable frame, a step 1 whose State_Summary
// is invalid, or a step 2 / update that `applyRemote` rejects is discarded,
// the tracker is not told, and `rejected-remote-update` is emitted. Non-sync
// frames (awareness) are ignored silently.

import type { SyncStatusHub, KitErrorEvent } from '../sync-status';
import type { UnsentTracker } from '../unsent-tracker';
import type { UpdateChannel } from '../update-channel';
import { createBackoff, type Backoff } from './backoff';
import { SERVER_CONTRACT } from './server-contract';
import { decodeMessage, encodeSyncMessage, SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE } from './wire';

export const HEARTBEAT_INTERVAL_MS = 25_000;
export const HEARTBEAT_TIMEOUT_MS = 10_000;
/** A socket that has not reached `online` this long after it opened is closed and retried. */
export const HANDSHAKE_TIMEOUT_MS = 10_000;

export interface SessionTimers {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** What the session asks of its transport. */
export interface SessionIO {
  /** Sends one frame on the open connection. */
  send(bytes: Uint8Array): void;
  /** Starts one connection attempt. Report success with `open()`, failure with `close()`. */
  connect(): void;
  /**
   * Closes the current connection or abandons the attempt in progress. The
   * session already treats it as closed, so the transport must not report a
   * `close()` for that socket afterwards.
   */
  close(): void;
}

export interface SyncSessionDeps {
  /** The public Update_Channel: `stateSummary`, `exportUpdates`, `onLocalUpdate`. */
  readonly channel: Pick<UpdateChannel, 'stateSummary' | 'exportUpdates' | 'onLocalUpdate'>;
  /** The internal `applyRemote` (origin SERVER) of the same channel binding. */
  readonly applyRemote: (update: Uint8Array) => void;
  readonly tracker: Pick<UnsentTracker, 'onServerStepOne' | 'onServerUpdate' | 'onDisconnect'>;
  readonly hub: SyncStatusHub;
  readonly emitError: (event: KitErrorEvent) => void;
  readonly io: SessionIO;
  readonly timers?: SessionTimers;
  /** Clock for `lastSyncAt`, ms epoch. Default `Date.now`. */
  readonly now?: () => number;
  /** Default `createBackoff()`. */
  readonly backoff?: Backoff;
}

export interface SyncSession {
  /** First connection (Req 5.1): `connecting`, then `io.connect()`. */
  start(): void;
  /** The transport's socket opened. */
  open(): void;
  /** One frame from the server. Ignored while closed. Never throws. */
  message(bytes: Uint8Array | ArrayBuffer): void;
  /** The socket closed or the attempt failed. */
  close(): void;
  /** Browser `online` event (Req 5.6). Does nothing before `start()`. */
  online(): void;
  /** Browser `offline` event (Req 5.5). Does nothing before `start()`. */
  offline(): void;
  /** Stops every timer and listener and closes any connection. Later inputs are ignored. */
  dispose(): void;
}

const defaultTimers: SessionTimers = {
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as Parameters<typeof globalThis.clearTimeout>[0]),
};

/**
 * Raises the hub's `lastSyncAt` to `t`, never lowers it. The session and the
 * openDoc wiring of the tracker's `lastSyncAt` both use this, so the later of
 * the two times wins whatever order they are written in.
 */
export function raiseLastSyncAt(hub: SyncStatusHub, t: number | null): void {
  if (t === null) return;
  const current = hub.get().lastSyncAt;
  if (current === null || t > current) hub.update({ lastSyncAt: t });
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createSyncSession(deps: SyncSessionDeps): SyncSession {
  if (!SERVER_CONTRACT.stepOneOnConnect || !SERVER_CONTRACT.echoesToSender) {
    // The confirmation strategy below depends on both; the fallback is not built.
    throw new Error('SyncSession: the sync server contract needs the reconnect-probe fallback, which is not implemented');
  }
  const { channel, applyRemote, tracker, hub, emitError, io } = deps;
  const timers = deps.timers ?? defaultTimers;
  const now = deps.now ?? Date.now;
  const backoff = deps.backoff ?? createBackoff();

  let disposed = false;
  /** Set by `start()`. Until then the browser online/offline inputs are ignored. */
  let started = false;
  let isOpen = false;
  let attempting = false;
  let sentStepTwo = false;
  let gotStepTwo = false;
  let reconnectTimer: unknown = null;
  let heartbeatTimer: unknown = null;
  let replyTimer: unknown = null;
  let handshakeTimer: unknown = null;

  const setConnection = (connection: 'offline' | 'connecting' | 'online'): void => hub.update({ connection });

  const reject = (reason: string): void => {
    try {
      emitError(Object.freeze({ kind: 'rejected-remote-update', reason }));
    } catch (err) {
      queueMicrotask(() => {
        throw err;
      });
    }
  };

  const clear = (handle: unknown): null => {
    if (handle !== null) timers.clearTimeout(handle);
    return null;
  };

  const stopHeartbeat = (): void => {
    heartbeatTimer = clear(heartbeatTimer);
    replyTimer = clear(replyTimer);
  };

  const scheduleHeartbeat = (): void => {
    heartbeatTimer = timers.setTimeout(() => {
      heartbeatTimer = null;
      if (!isOpen) return;
      io.send(encodeSyncMessage(SYNC_STEP_1, channel.stateSummary()));
      if (replyTimer === null) {
        replyTimer = timers.setTimeout(() => {
          replyTimer = null;
          // No message of any kind within the timeout: drop the connection.
          io.close();
          closed();
        }, HEARTBEAT_TIMEOUT_MS);
      }
      scheduleHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  };

  const stopHandshakeTimer = (): void => {
    handshakeTimer = clear(handshakeTimer);
  };

  /** One deadline per open socket; other messages do not extend it. */
  const armHandshakeTimer = (): void => {
    stopHandshakeTimer();
    handshakeTimer = timers.setTimeout(() => {
      handshakeTimer = null;
      if (disposed || !isOpen || hub.get().connection === 'online') return;
      // Same path as the heartbeat reply timeout: close, keep pending, retry.
      io.close();
      closed();
    }, HANDSHAKE_TIMEOUT_MS);
  };

  const connectNow = (): void => {
    reconnectTimer = clear(reconnectTimer);
    attempting = true;
    io.connect();
  };

  const scheduleReconnect = (): void => {
    if (reconnectTimer !== null) return;
    reconnectTimer = timers.setTimeout(() => {
      reconnectTimer = null;
      if (disposed || isOpen || attempting) return;
      // State stays `offline` until the socket opens, so failing retries do
      // not flicker the Spirit Meter.
      connectNow();
    }, backoff.next());
  };

  /** Shared close path: forget the server, keep every pending change, retry. */
  const closed = (): void => {
    if (isOpen) tracker.onDisconnect();
    isOpen = false;
    attempting = false;
    sentStepTwo = false;
    gotStepTwo = false;
    stopHeartbeat();
    stopHandshakeTimer();
    setConnection('offline');
    scheduleReconnect();
  };

  const maybeOnline = (): void => {
    if (!sentStepTwo || !gotStepTwo || hub.get().connection === 'online') return;
    stopHandshakeTimer();
    setConnection('online');
    raiseLastSyncAt(hub, now());
    backoff.reset();
    scheduleHeartbeat();
  };

  /** Applies a server step 2 or update; tells the tracker only when it applied. */
  const applyServerUpdate = (payload: Uint8Array): boolean => {
    try {
      applyRemote(payload);
    } catch (err) {
      reject(reasonOf(err));
      return false;
    }
    tracker.onServerUpdate(payload);
    return true;
  };

  const onStepOne = (stateVector: Uint8Array): void => {
    let reply: Uint8Array;
    try {
      // Validates the State_Summary before the tracker sees it.
      reply = channel.exportUpdates(stateVector);
    } catch (err) {
      reject(reasonOf(err));
      return;
    }
    tracker.onServerStepOne(stateVector);
    io.send(encodeSyncMessage(SYNC_STEP_2, reply));
    sentStepTwo = true;
    maybeOnline();
  };

  const offLocal = channel.onLocalUpdate((update) => {
    if (!isOpen || disposed) return;
    io.send(encodeSyncMessage(SYNC_UPDATE, update));
  });

  return {
    start() {
      if (disposed || isOpen || attempting) return;
      started = true;
      setConnection('connecting');
      connectNow();
    },

    open() {
      if (disposed || isOpen) return;
      reconnectTimer = clear(reconnectTimer);
      isOpen = true;
      attempting = false;
      sentStepTwo = false;
      gotStepTwo = false;
      setConnection('connecting');
      armHandshakeTimer();
      io.send(encodeSyncMessage(SYNC_STEP_1, channel.stateSummary()));
    },

    message(bytes) {
      if (disposed || !isOpen) return;
      replyTimer = clear(replyTimer);
      const msg = decodeMessage(bytes);
      if (msg.type === 'other') return;
      if (msg.type === 'invalid') {
        reject('the message does not decode as a sync message');
        return;
      }
      if (msg.sub === SYNC_STEP_1) {
        onStepOne(msg.payload);
      } else if (msg.sub === SYNC_STEP_2) {
        if (applyServerUpdate(msg.payload)) {
          gotStepTwo = true;
          maybeOnline();
        }
      } else {
        applyServerUpdate(msg.payload);
      }
    },

    close() {
      if (disposed || (!isOpen && !attempting)) return;
      closed();
    },

    online() {
      if (disposed || !started) return;
      reconnectTimer = clear(reconnectTimer);
      if (isOpen || attempting) return;
      setConnection('connecting');
      connectNow();
    },

    offline() {
      if (disposed || !started) return;
      if (isOpen || attempting) io.close();
      // Retries keep running; they fail fast until the network returns.
      closed();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      offLocal();
      reconnectTimer = clear(reconnectTimer);
      stopHeartbeat();
      stopHandshakeTimer();
      if (isOpen || attempting) io.close();
      if (isOpen) tracker.onDisconnect();
      isOpen = false;
      attempting = false;
      setConnection('offline');
    },
  };
}
