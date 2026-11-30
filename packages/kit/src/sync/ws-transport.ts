// WebSocket transport for a SyncSession (design: Sync client).
//
// The transport is thin. It implements the session's SessionIO (open one
// socket, send, close) and forwards socket events (`open`, `message`,
// `close`) and browser `online` / `offline` events to the session. The
// session owns the Backoff, the reconnect timer and the handshake timeout;
// the transport has no retry logic of its own (Req 5.5, 5.6 are met there).
//
// One socket at a time (Req 5.1): `connect()` drops any previous socket
// first. Every socket reports `session.close()` at most once, on the first of
// `error`, `close` or the open timeout. Events from a socket that has been
// replaced, closed through `io.close()` or disposed are ignored.
//
// Open timeout: a socket that has not opened OPEN_TIMEOUT_MS after
// `connect()` is closed and reported once with `session.close()`. The
// session's handshake timeout starts later, at `open()`.
//
// Linking: create the transport, pass `transport.io` to `createSyncSession`,
// then call `transport.attach(session)`. Events that arrive before `attach`
// are dropped; none can, because the session only calls `io.connect()`
// from `start()`.

import type { SessionIO, SessionTimers, SyncSession } from './sync-session';

export const OPEN_TIMEOUT_MS = 10_000;

/** The parts of a WebSocket the transport uses. */
export interface WsLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: Uint8Array): void;
  close(): void;
}

export type WsConstructor = new (url: string) => WsLike;

/** Where browser `online` / `offline` events come from. */
export interface NetworkEventTarget {
  addEventListener(type: 'online' | 'offline', listener: () => void): void;
  removeEventListener(type: 'online' | 'offline', listener: () => void): void;
}

export interface WsTransportOptions {
  /** `ws:` or `wss:` URL of the Sync_Server. A trailing slash is removed. */
  readonly serverUrl: string;
  readonly roomId: string;
  /** Default `globalThis.WebSocket`. */
  readonly WebSocket?: WsConstructor;
  /** Default `globalThis.setTimeout` / `clearTimeout`. */
  readonly timers?: SessionTimers;
  /** Default `globalThis.window` when present; none otherwise. Pass `null` for none. */
  readonly events?: NetworkEventTarget | null;
}

export interface WsTransport {
  /** Pass this to `createSyncSession` as `io`. */
  readonly io: SessionIO;
  /** The URL every socket opens. */
  readonly url: string;
  /** Links the session that receives forwarded events. Call once, before `session.start()`. */
  attach(session: SyncSession): void;
  /** Closes any socket without reporting it, removes browser listeners, clears the open timer. */
  dispose(): void;
}

const WS_OPEN = 1;

/** `${serverUrl}/${encodeURIComponent(roomId)}`, with trailing slashes on serverUrl removed. */
export function roomUrl(serverUrl: string, roomId: string): string {
  let parsed: URL;
  try {
    parsed = new URL(serverUrl);
  } catch {
    throw new TypeError(`serverUrl is not a valid URL: ${serverUrl}`);
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new TypeError(`serverUrl must use ws: or wss:, got ${parsed.protocol}`);
  }
  return `${serverUrl.replace(/\/+$/, '')}/${encodeURIComponent(roomId)}`;
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null; // text frames are not part of the sync protocol
}

export function createWsTransport(opts: WsTransportOptions): WsTransport {
  const url = roomUrl(opts.serverUrl, opts.roomId);
  const Ctor = opts.WebSocket ?? (globalThis as { WebSocket?: WsConstructor }).WebSocket;
  const timers: SessionTimers = opts.timers ?? {
    setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const events: NetworkEventTarget | null =
    opts.events !== undefined
      ? opts.events
      : ((globalThis as { window?: NetworkEventTarget }).window ?? null);

  let session: SyncSession | null = null;
  let socket: WsLike | null = null;
  let openTimer: unknown = null;
  let disposed = false;

  const clearOpenTimer = () => {
    if (openTimer !== null) timers.clearTimeout(openTimer);
    openTimer = null;
  };

  /** Detaches and closes the current socket. Nothing is reported for it. */
  const drop = () => {
    clearOpenTimer();
    const ws = socket;
    socket = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close();
    } catch {
      // closing a socket that never connected may throw in some runtimes
    }
  };

  /** The current socket failed or closed: drop it and report once. */
  const fail = (ws: WsLike) => {
    if (socket !== ws) return;
    drop();
    session?.close();
  };

  const io: SessionIO = {
    connect() {
      if (disposed) return;
      drop();
      if (!Ctor) throw new TypeError('No WebSocket constructor is available');
      const ws = new Ctor(url);
      ws.binaryType = 'arraybuffer';
      socket = ws;
      ws.onopen = () => {
        if (socket !== ws) return;
        clearOpenTimer();
        session?.open();
      };
      ws.onmessage = (ev) => {
        if (socket !== ws) return;
        const bytes = toBytes(ev.data);
        if (bytes) session?.message(bytes);
      };
      ws.onclose = () => fail(ws);
      ws.onerror = () => fail(ws);
      openTimer = timers.setTimeout(() => {
        openTimer = null;
        fail(ws);
      }, OPEN_TIMEOUT_MS);
    },
    send(bytes) {
      // Dropped when no socket is open; the next handshake's step 2 resends it.
      if (socket && socket.readyState === WS_OPEN) socket.send(bytes);
    },
    close() {
      drop();
    },
  };

  const onOnline = () => session?.online();
  const onOffline = () => session?.offline();
  events?.addEventListener('online', onOnline);
  events?.addEventListener('offline', onOffline);

  return {
    io,
    url,
    attach(s) {
      if (!disposed) session = s;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      drop();
      events?.removeEventListener('online', onOnline);
      events?.removeEventListener('offline', onOffline);
      session = null;
    },
  };
}
