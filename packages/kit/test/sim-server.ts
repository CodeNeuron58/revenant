// Test helper: a synchronous, in-memory stand-in for the stock
// `@y/websocket-server@0.1.1` sync behaviour (task 2.1, `SERVER_CONTRACT`).
// The chaos harness and the session tests drive it deterministically.
//
// Reproduced, per `src/utils.js` of the pinned server:
// - On connect the server queues sync step 1 with its state vector.
// - A client step 1 gets a step 2 holding `Y.encodeStateAsUpdate(doc, clientSV)`.
// - A client step 2 or update is applied to the server doc. The server's
//   `update` handler broadcasts every doc change as a sync update (sub 2) to
//   every open connection, the sender included, whatever the origin. So content
//   learned from a client step 2 is broadcast too. Content the server already
//   holds changes nothing and produces no broadcast.
// - Bad input never throws and never closes the connection: the stock server
//   catches the error in `messageListener`, logs it and keeps the socket open.
//   Here the message is dropped and counted in `errorCount()`.
//
// Not modelled: awareness (the stock server applies and relays it; here every
// non-sync message is dropped), persistence, ping/pong timeouts, and rooms
// (one SimServer is one room; create one per room). Frames are parsed with the
// kit's `wire.ts`, which rejects trailing bytes after a sync message; lib0
// would ignore them. The kit never sends such frames.
import * as Y from 'yjs';
import { decodeMessage, encodeSyncMessage, SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE } from '../src/sync/wire';

/** One client connection. Server → client messages queue in an outbox the test drains. */
export interface SimConnection {
  /** 1, 2, 3, ... in connect order. */
  readonly id: number;
  /** False after `close()`. */
  readonly isOpen: boolean;
  /** Delivers one client → server message. Ignored once closed. Never throws. */
  receive(bytes: Uint8Array): void;
  /** Removes and returns every queued server → client message, oldest first. */
  take(): Uint8Array[];
  /** Number of queued messages not yet taken. */
  pendingCount(): number;
  /** Removes the connection from the room and discards its queued messages. */
  close(): void;
}

export interface SimServer {
  /** Opens a connection; its outbox starts with sync step 1. */
  connect(): SimConnection;
  /** Open connections. */
  connectionCount(): number;
  /** The server document's state vector. */
  stateVector(): Uint8Array;
  /** The server document's full state as one update. */
  encodeState(): Uint8Array;
  /** Messages dropped because the frame or its Yjs payload was invalid. */
  errorCount(): number;
  destroy(): void;
}

interface ConnState {
  readonly id: number;
  open: boolean;
  outbox: Uint8Array[];
}

export function createSimServer(): SimServer {
  const doc = new Y.Doc();
  const conns = new Set<ConnState>();
  let nextId = 1;
  let errors = 0;

  const send = (conn: ConnState, bytes: Uint8Array): void => {
    if (conn.open) conn.outbox.push(bytes);
  };

  doc.on('update', (update: Uint8Array) => {
    // Broadcast to every open connection, the sender included (`echoesToSender`).
    for (const conn of conns) send(conn, encodeSyncMessage(SYNC_UPDATE, update));
  });

  const handle = (conn: ConnState, bytes: Uint8Array): void => {
    const msg = decodeMessage(bytes);
    if (msg.type === 'invalid') {
      errors += 1;
      return;
    }
    if (msg.type === 'other') return; // awareness and other types: not modelled
    try {
      if (msg.sub === SYNC_STEP_1) {
        send(conn, encodeSyncMessage(SYNC_STEP_2, Y.encodeStateAsUpdate(doc, msg.payload)));
      } else {
        Y.applyUpdate(doc, msg.payload, conn);
      }
    } catch {
      errors += 1;
    }
  };

  return {
    connect(): SimConnection {
      const state: ConnState = { id: nextId, open: true, outbox: [] };
      nextId += 1;
      conns.add(state);
      send(state, encodeSyncMessage(SYNC_STEP_1, Y.encodeStateVector(doc)));
      return {
        id: state.id,
        get isOpen() {
          return state.open;
        },
        receive(bytes: Uint8Array): void {
          if (state.open) handle(state, bytes);
        },
        take(): Uint8Array[] {
          const out = state.outbox;
          state.outbox = [];
          return out;
        },
        pendingCount: () => state.outbox.length,
        close(): void {
          state.open = false;
          state.outbox = [];
          conns.delete(state);
        },
      };
    },
    connectionCount: () => conns.size,
    stateVector: () => Y.encodeStateVector(doc),
    encodeState: () => Y.encodeStateAsUpdate(doc),
    errorCount: () => errors,
    destroy(): void {
      for (const conn of conns) {
        conn.open = false;
        conn.outbox = [];
      }
      conns.clear();
      doc.destroy();
    },
  };
}
