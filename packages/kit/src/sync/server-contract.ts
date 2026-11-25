/**
 * Behaviour of the stock sync server that the kit's confirmation logic builds on.
 *
 * Observed by `test/server-contract.test.ts` against the pinned, unmodified
 * `@y/websocket-server@0.1.1` (peer dependency `yjs ^13.5.6`, resolved to the
 * kit's `yjs` 13.6.33). Later releases (0.1.2 and up) move to Yjs 14 and
 * `@y/protocols`, so they are not used.
 *
 * - `stepOneOnConnect`: the server's first message on every new connection is
 *   sync step 1 carrying the server document's state vector.
 * - `echoesToSender`: every update the server integrates is broadcast to every
 *   connection in the room, including the one that sent it. An update the
 *   server already holds produces no echo.
 *
 * Both hold, so the UnsentTracker confirms a Local_Change from the server's
 * step 1 state vector and from the echoes it receives (design: Confirmation).
 * The reconnect-probe fallback is not needed.
 */
export interface ServerContract {
  readonly stepOneOnConnect: boolean;
  readonly echoesToSender: boolean;
}

export const SERVER_CONTRACT: ServerContract = Object.freeze({
  stepOneOnConnect: true,
  echoesToSender: true,
});
