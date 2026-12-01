# Implementation Plan: kit-local-first-sync

## Overview

The plan builds `@revenant/kit` bottom-up in TypeScript (strict). It starts with the pnpm workspace and the kit package, then runs a contract test against the stock, unmodified `@y/websocket-server` before any confirmation logic is written. After that come `defineDoc`, the seven merge policies in `src/policies.ts`, the DocEngine, the Update_Channel, the UnsentTracker, the SyncStatusHub, the Local_Store (in-memory for Vitest, IndexedDB for the browser), `openDoc`/`closeDoc`, the hand-written sync client, the Spirit Meter, the public entry point, the chaos harness, and the Playwright suite.

Every task leaves `pnpm typecheck && pnpm test --run` passing at the repo root so it can be committed on its own. Vitest never touches IndexedDB: it uses the in-memory Local_Store. Every IndexedDB behaviour is tested only in Playwright against the browser's real IndexedDB (Req 9.10).

## Tasks

- [x] 1. Scaffold the workspace and the kit package
  - [x] 1.1 Create the pnpm workspace root
    - Add root `package.json` (`private: true`, exact `packageManager` pnpm version, `engines.node` `>=22` so Node's global `WebSocket` is available), `pnpm-workspace.yaml` (`packages/*`, `apps/*`) and `tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `moduleResolution: bundler`, `jsx: react-jsx`)
    - Add root scripts: `test` (Vitest with `test.projects: ['packages/*']` in a root `vitest.config.ts`, `passWithNoTests` so it passes before any package exists; it runs every `*.test.ts`, including `*.props.test.ts` property tests), `test:props` (same, filtered to `*.props.test.ts`), `typecheck` (`pnpm -r --if-present typecheck`)
    - Install TypeScript and Vitest as exact-pinned root devDependencies inside the repo only; never a global install
    - Make sure `.gitignore` covers `node_modules/`, `dist/`, `test-results/` and `playwright-report/`, and does not list `.kiro/`
    - _Requirements: 9.9_

  - [x] 1.2 Create `packages/kit` as `@revenant/kit`
    - `package.json` with exact versions (no `^` or `~`): dependencies `yjs` 13.6.x and `y-indexeddb` 9.x; `react` as a peer dependency and exact-pinned devDependency; devDependencies `typescript`, `vite`, `vitest`, `fast-check`. Use Context7 to confirm the current Yjs 13.6 and fast-check APIs before pinning. Add `@types/react` and `@types/node` as exact-pinned devDependencies only, never as dependencies
    - Scripts: `test` (`vitest`, which picks up every `*.test.ts` including `*.props.test.ts`), `test:props` (`vitest props.test`), `typecheck` (`tsc --noEmit -p tsconfig.json`)
    - `tsconfig.json` extends the base and includes `src/` and `test/`, excluding `test/fixtures/bad-*.doc.ts` and `e2e/`
    - `vitest.config.ts` with `environment: 'node'`, excluding `e2e/**`
    - Placeholder `src/index.ts` and a smoke test `src/index.test.ts` so `pnpm test --run` runs at least one kit test
    - _Requirements: 8.1, 9.9_

  - [x] 1.3 Add the manifest guard test
    - `packages/kit/test/manifest.test.ts`: fail if `packages/kit/package.json` lists `y-websocket`, `y-protocols`, `fake-indexeddb` or `ws` in `dependencies` or `devDependencies`; fail if any version range in the kit or root manifest starts with `^` or `~`
    - For every `apps/*/package.json` that exists, fail unless it lists `@revenant/kit` as a dependency and lists none of `yjs`, `y-indexeddb`, `y-websocket`, `@y/*`
    - This guard enforces requirements that no other check covers, so it is not optional
    - _Requirements: 5.11, 8.3, 9.10_

- [x] 2. Verify the stock sync server contract (first sync-related task; gates tasks 7 and 12)
  - [x] 2.1 Write the server contract test against a pinned `@y/websocket-server`
    - Add `@y/websocket-server` as an exact-pinned devDependency of `packages/kit`. Pick the newest release that runs on `yjs` 13 (check its manifest; the `main` branch may move to `@y/y`)
    - `packages/kit/test/server-contract.test.ts`: spawn the package's own, unmodified server bin with `node` on a free `PORT` and no `YPERSISTENCE`; connect with Node's built-in global `WebSocket` (Node 22 or later; never add the `ws` package) (`binaryType = 'arraybuffer'`) to `/contract-room`. Use small inline `varUint` / `varUint8Array` helpers in the test; the real codec comes in task 12.1
    - Assert (a) the first message received is sync step 1 (outer type 0, sub-type 0) carrying the server state vector; (b) after sending a Yjs update as sync `update` (sub-type 2), the same socket receives an echo `update` whose payload `Y.decodeUpdate`s to the same structs; (c) re-sending an update the server already holds produces no echo within 1 s; (d) a second socket opened afterwards receives a step 1 whose state vector covers the update
    - Save the raw frames to `test/fixtures/server-frames.json` for the codec tests in task 12.2
    - Write `src/sync/server-contract.ts` exporting `SERVER_CONTRACT = { stepOneOnConnect, echoesToSender }` with the observed values and a comment naming the pinned server version
    - IF (a) or (b) fails: keep the test asserting the observed behaviour, record the design's fallback in `server-contract.ts` (reconnect-probe: after the last pending change is sent, open a short-lived second socket and confirm from its step 1, still with an unmodified server), and stop to ask the user before tasks 7.1 and 12.6 build on it
    - Kill the spawned server in `afterAll`
    - _Requirements: 5.4, 5.11, 6.3, 6.6_

- [x] 3. Schema declaration with `defineDoc`
  - [x] 3.1 Implement kit errors and `defineDoc`
    - `src/errors.ts`: `SchemaError`, `UnknownFieldError`, `PolicyOperationError`, `CounterRangeError`, `InvalidUpdateError`, `InvalidStateSummaryError`
    - `src/define-doc.ts`: `PolicyName`, `JsonValue`, `MaxValue`, `SetMember`, the `FieldSpec` discriminated union on a single literal `policy`, the `f` builders with phantom value types, `SchemaInput`, `ValidSchema<S>` (maps a widened policy union to `never`), and `defineDoc<const S>`
    - Runtime validation of root fields and every collection's fields before returning: collect every offending field path (`items.qty`) and throw one `SchemaError` naming the schema, every path and all seven policies; throw `SchemaError("Schema '<name>' declares no Fields")` for zero fields
    - Return a frozen `DocDefinition` with `name`, `fields` and `collections` maps of `{ name, policy, valueType }`; never fill in a default policy
    - _Requirements: 1.1, 1.3, 1.4, 1.7, 1.8, 1.9_

  - [x]* 3.2 Write property test for valid schema definitions
    - **Property 1: Valid schema definitions mirror their declarations**
    - **Validates: Requirements 1.1, 1.8**
    - `src/define-doc.props.test.ts`, fixed `seed`, `numRuns >= 100`, tag comment `// Feature: kit-local-first-sync, Property 1: ...`

  - [x]* 3.3 Write property test for invalid schema rejection
    - **Property 2: Invalid schemas are rejected completely**
    - **Validates: Requirements 1.3, 1.4, 1.9**
    - Same file as 3.2; generate missing, unknown and multi-policy declarations across root fields and collections

  - [x]* 3.4 Write compile-time and zero-field tests
    - `test/fixtures/bad-missing-policy.doc.ts`, `bad-unknown-policy.doc.ts`, `bad-two-policies.doc.ts` (excluded from the main `tsconfig`), compiled in `test/schema-types.test.ts` with the TypeScript compiler API; assert a diagnostic located at the offending field declaration
    - Unit test that `defineDoc` throws for a schema with zero fields
    - _Requirements: 1.2, 1.7_

- [x] 4. Merge policies in `packages/kit/src/policies.ts`
  - [x] 4.1 Implement the policy interface and the `lww`, `counter` and `max` policies
    - `Policy<Spec, Value, Ops>` with `create`, `read` (shape check returning `{ ok: true, value } | { ok: false }`) and `ops`; `WriteCtx` with `deviceId`, `clientId`, `writerKey`, `now`, `uuid`
    - `lww`: value stored under the field key; `set(v)`
    - `counter`: `Y.Map<writerKey, number>`; `increment(n)` rejects non-safe-integer `n` or a result outside ±(2^53 − 1) with `CounterRangeError(field)` before any transaction; read is `default + Σ entries`
    - `max`: `Y.Map<writerKey, number | boolean>`; `raise(v)` is a no-op with no transaction when `v <=` the merged value; `false < true`
    - Add `test/replicas.ts`: a helper that creates N raw `Y.Doc`s, records each doc's updates, and delivers them in a given permutation with duplicates. Later policy property tests and the chaos harness reuse it
    - _Requirements: 3.2, 3.3, 3.4, 3.11, 3.12, 3.13_

  - [x] 4.2 Implement the `set`, `text` and `log` policies
    - `set`: `Y.Map<tag, { m: member, on: boolean }>`; `add` writes a fresh tag `on: true`, `remove` sets every observed tag for the member to `on: false`, removing an absent member is a no-op (add wins). A nested per-member `Y.Map<memberKey, Y.Map<tag, boolean>>` was rejected because two Replicas that concurrently add the same absent member each create that member's inner `Y.Map`, Yjs keeps only one of them, and tags written into the other are lost, which breaks the container-creation rule
    - `text`: `Y.Map{ t: Y.Text, rev }` for record slots, root types `rv:text:<name>` and `rv:rev` for root fields; `insert`, `delete`, `replace`; every op that deletes characters also writes `rev = uuid()` so the local clock advances
    - `log`: `Y.Array<{ id, at, by, value }>` with `append(value)` only; `read` skips entries that fail `validate`
    - _Requirements: 3.5, 3.6, 3.7, 3.8, 3.12_

  - [x] 4.3 Implement the `claim` policy
    - `Claimant`, `compareClaims` (earliest `at`, then smaller Device_Id, then smaller `claimId`), `ConflictRecord`, `ClaimResult`
    - `Y.Map<claimId, { deviceId, at }>`; `claim()` returns `already-claimed` with the current winner and writes nothing when this Replica already shows a valid claim
    - `winner()` is the minimum valid claim; `conflict()` is non-null only with two or more valid claims and lists every claim sorted by `compareClaims`; invalid entries are ignored; claims are never deleted
    - _Requirements: 3.9, 3.10, 3.12, 3.14, 3.15_

  - [x]* 4.4 Write property test for counters
    - **Property 7: Counters sum every increment exactly once**
    - **Validates: Requirements 3.2**
    - `src/policies.props.test.ts`, fixed seed, `numRuns >= 100`, uses `test/replicas.ts`

  - [x]* 4.5 Write property test for max
    - **Property 8: Max never goes down**
    - **Validates: Requirements 3.3, 3.4**
    - Same file; include boolean `max` fields

  - [x]* 4.6 Write property test for lww
    - **Property 13: lww is deterministic for concurrent writes and respects observed order**
    - **Validates: Requirements 3.11**

  - [x]* 4.7 Write property test for sets
    - **Property 9: Set matches an add-wins observed-remove model**
    - **Validates: Requirements 3.5, 3.6**

  - [x]* 4.8 Write property test for text
    - **Property 10: Text keeps every surviving character in author order**
    - **Validates: Requirements 3.7**

  - [x]* 4.9 Write property test for logs
    - **Property 11: Logs are append-only, exactly once, in a shared order**
    - **Validates: Requirements 3.8**

  - [x]* 4.10 Write property test for claims
    - **Property 12: Claims have one order-independent winner and a complete Conflict_Record**
    - **Validates: Requirements 3.9, 3.10, 3.14, 3.15**
    - Generate timestamp ties and same-device claims from two writer keys

  - [x]* 4.11 Write property test for convergence across all policies
    - **Property 6: Replicas converge regardless of order and duplication**
    - **Validates: Requirements 3.1**
    - 2 to 8 raw replicas, all seven policies, any permutation with duplicates

  - [x]* 4.12 Write policy unit tests
    - `src/policies.test.ts`: concurrent add and remove of one set member keeps it (3.6); a single claim wins with no Conflict_Record (3.14); a claim after a visible winner returns `already-claimed` and emits no update (3.15); counter range rejection (3.13); a text delete advances the local state vector
    - _Requirements: 3.6, 3.13, 3.14, 3.15_

- [x] 5. DocEngine: typed handles, writes and reads
  - [x] 5.1 Implement the engine core for root fields
    - `src/origins.ts`: `LOCAL`, `CHANNEL`, `SERVER` transaction origins
    - `src/doc-engine.ts`: one `Y.Doc` per engine; the Yjs layout from the design (`rv:root`, `rv:f:<field>`, `rv:text:<field>`, `rv:rev`, `rv:log:<field>`); typed `FieldHandles` derived per policy so a missing operation is a type error; `write(path, op, ...args)` that throws `UnknownFieldError` or `PolicyOperationError` before any transaction; `transact(fn)`; `subscribe`; `values()`
    - Each handle call runs one synchronous `ydoc.transact(fn, LOCAL)` and notifies subscribers from `afterTransaction` before returning
    - Add `test/fixtures/all-policies.doc.ts` (root fields and one collection covering all seven policies), defined with `defineDoc`, for reuse in later tests
    - _Requirements: 1.5, 1.6, 2.1, 2.2, 2.3, 2.4, 4.6, 4.7_

  - [x] 5.2 Add record collections and `conflicts()`
    - `collection(name)` with `create(initial?)` (id from `crypto.randomUUID()`, every container slot created inside the creating transaction), `get(id)`, `ids()`; record handles typed per collection
    - `initial` values go through each policy's `create` in the same transaction (`counter` entry is `initial − default`)
    - `doc.conflicts()` lists every Conflict_Record across root fields and records
    - _Requirements: 1.8, 3.10, 4.8_

  - [x] 5.3 Add read validation and Relayed_Data handling
    - `values()` and subscriber snapshots read only declared fields and collection fields; undeclared root and record keys are skipped and left in the Replica
    - When `policy.read` returns `{ ok: false }`, show the last valid value cached for that path (or the default) and emit `KitErrorEvent { kind: 'invalid-remote-data', path }` through `onError` when the path becomes invalid, and again only after a valid read of that path; never throw to the App
    - Clamp a merged counter outside the safe range and emit `counter-overflow`
    - _Requirements: 2.5, 2.6, 2.7_

  - [x]* 5.4 Write property test for rejected writes
    - **Property 3: Rejected writes have no effect**
    - **Validates: Requirements 2.1, 2.2, 2.3, 3.13**
    - `src/doc-engine.props.test.ts`, fixed seed

  - [x]* 5.5 Write property test for locally originated updates
    - **Property 4: Locally originated updates carry only schema data**
    - **Validates: Requirements 2.4**

  - [x]* 5.6 Write property test for foreign and malformed remote data
    - **Property 5: Foreign and malformed remote data is hidden**
    - **Validates: Requirements 2.5, 2.6, 2.7**
    - Uses the Update_Channel from task 6.1 to export to a third Replica

  - [x]* 5.7 Write engine unit tests
    - `src/doc-engine.test.ts`: `crypto.randomUUID` spy proves record ids are made on the device (4.8); every edit call returns synchronously and subscribers were notified before it returned (4.6, 4.7)
    - _Requirements: 4.6, 4.7, 4.8_

- [x] 6. Update_Channel
  - [x] 6.1 Implement `src/update-channel.ts`
    - `stateSummary()` (`Y.encodeStateVector`), `exportUpdates(summary?)` (`Y.encodeStateAsUpdate`), `applyUpdate(bytes)` with origin `CHANNEL`, `onLocalUpdate(cb)` for origins `LOCAL` and `CHANNEL`
    - Validate a summary by decoding, checking every clock is a non-negative safe integer, and re-encoding to the same bytes; otherwise throw `InvalidStateSummaryError`
    - Reject zero-length input and any bytes that `Y.decodeUpdate` throws on with `InvalidUpdateError`, before the doc, store or status is touched
    - Internal `applyRemote(bytes)` with the same validation and origin `SERVER`, for the SyncSession
    - Exports pass Relayed_Data through unchanged
    - _Requirements: 2.7, 5.8, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9_

  - [x]* 6.2 Write property test for the state-summary exchange
    - **Property 23: State summaries drive an exact, idempotent exchange**
    - **Validates: Requirements 8.4, 8.5, 8.11**
    - `src/update-channel.props.test.ts`, fixed seed

  - [x]* 6.3 Write property test for channel and server delivery
    - **Property 24: Channel and server delivery give the same result**
    - **Validates: Requirements 8.8**
    - Compare `applyUpdate` with `applyRemote` on identical Replicas

- [x] 7. UnsentTracker (depends on the server contract from task 2.1)
  - [x] 7.1 Implement `src/unsent-tracker.ts`
    - `pending: Map<clientId, number[]>` of end clocks; on `afterTransaction` with origin `LOCAL` push `after[clientId]` when it advanced; ignore every other origin
    - `onServerStepOne(sv)` replaces `serverSV`; `onServerUpdate(update)` raises `serverSV` from `Y.parseUpdateMeta(update).to`; `confirm()` removes covered entries permanently, keeps the count at zero or above, and sets `lastSyncAt` when anything was removed
    - `onDisconnect()` clears `serverSV` and keeps `pending`
    - `toRows(roomId)` / `fromRows(rows, localStateVector)` drop clocks beyond the local state vector
    - Follow the confirmation strategy recorded in `SERVER_CONTRACT` (echo, or the user-approved fallback)
    - _Requirements: 6.2, 6.3, 6.4, 6.6, 6.7, 6.8, 6.9_

  - [x]* 7.2 Write property test for the confirmation model
    - **Property 19: Unsent_Count matches a confirmation model**
    - **Validates: Requirements 6.2, 6.3, 6.6, 6.7, 6.8, 6.9**
    - `src/unsent-tracker.props.test.ts`, fixed seed; include stale step 1 vectors and duplicate echoes

  - [x]* 7.3 Write property test for tracker reload
    - **Property 20: Unsent_Count survives reload**
    - **Validates: Requirements 6.4**

- [x] 8. SyncStatusHub
  - [x] 8.1 Implement `src/sync-status.ts`
    - `ConnectionState`, `StorageFailure`, `SyncStatus`, `KitErrorEvent` types; a hub that holds the current status, compares new values structurally, and notifies subscribers synchronously only on a change
    - _Requirements: 7.1, 7.2_

  - [x]* 8.2 Write property test for status publication
    - **Property 21: Every status change is published**
    - **Validates: Requirements 7.2**
    - `src/sync-status.props.test.ts`, fixed seed

- [x] 9. Local_Store
  - [x] 9.1 Define the Local_Store interface, the in-memory store and save-failure handling
    - `src/local-store.ts`: interface for load (Yjs state and pending rows), per-update save, pending-row writes, Device_Id get/create, `storeFullState`, `flush`, `close`
    - `src/memory-local-store.ts`: in-memory implementation with failure injection (fail load, fail next N saves, unavailable), used by Vitest and the chaos harness instead of IndexedDB
    - `src/storage-health.ts`: sets `StorageFailure { kind: 'save' }` on a rejected write, retries every 5 s and on each Local_Change by writing the full state and the tracker rows, and clears the failure on the first success
    - _Requirements: 4.10, 6.10, 9.10_

  - [x] 9.2 Implement the kit meta database
    - `src/kit-meta-db.ts`: raw IndexedDB database `revenant-kit` with stores `device` (key `'deviceId'`) and `pending` (key `[roomId, clientId]`, index on `roomId`); `getOrCreateDeviceId()` with `crypto.randomUUID()`; read and write pending rows
    - No Vitest test touches this module; Playwright covers it in task 17
    - _Requirements: 4.11, 6.4_

  - [x] 9.3 Implement the IndexedDB Local_Store
    - `src/indexeddb-local-store.ts`: `IndexeddbPersistence(roomId, ydoc)` plus the meta DB; load races `whenSynced` against open errors and a 1.5 s timeout and reports `unavailable` or `load` failures; tracker-row writes double as the save-health probe for `storage-health.ts`; `flush()` cancels debounce timers, writes rows and calls `storeState(persistence, true)`
    - Verify `whenSynced` and `storeState` with Context7 for the pinned y-indexeddb version
    - _Requirements: 4.1, 4.4, 4.9, 4.10, 4.12_

  - [x]* 9.4 Write save-failure retry unit tests
    - `src/storage-health.test.ts` with the in-memory store and Vitest fake timers: failure sets `storageFailure`, retries at 5 s and on the next change, clears on success, and the change stays in memory
    - _Requirements: 4.10, 6.10_

  - [x]* 9.5 Write property test for full-state round trips
    - **Property 14: Full-state export round-trips**
    - **Validates: Requirements 4.5, 8.6, 8.10**
    - `src/update-channel.props.test.ts`; cover both `exportUpdates()` into an empty Replica and save-then-reload through the in-memory Local_Store, 0 to 200 operations across every policy

- [x] 10. `openDoc` and `closeDoc` without network sync
  - [x] 10.1 Implement `src/open-doc.ts`
    - `openDoc(def, { roomId, serverUrl? })` returns a `RevenantDoc` synchronously; values read as schema defaults until ready
    - Device_Id first, synchronously, before the engine (design open sequence step 2): read `localStorage` key `revenant.deviceId`; if empty, generate with `crypto.randomUUID()` and write it; if `localStorage` is missing, keep one in-memory id for the session and never throw. Then call `getOrCreateDeviceId(chosenId)`, which stores the chosen id when the meta DB is empty, does nothing when it matches, and when it differs keeps and returns the meta DB id without overwriting it; `openDoc` then copies that id into `localStorage` for the next open and leaves this session's id unchanged. Extend `getOrCreateDeviceId` in `local-store.ts`, `memory-local-store.ts`, `indexeddb-local-store.ts` and `kit-meta-db.ts` to take that id
    - Open sequence: Device_Id, Local_Store load, tracker `fromRows` reconcile, publish Unsent_Count, then resolve `ready` and fire `onReady` exactly once; on load failure signal ready with defaults, keep editing in memory, set `storageFailure`
    - Wire engine `LOCAL` transactions into the tracker and the store; expose `channel`, `syncStatus()`, `onSyncStatus`, `onError`
    - `closeDoc` and a `visibilitychange` to `hidden` call `flush()`; `closeDoc` resolves after the flush settles
    - Connection_State stays `offline` in this task; an internal option injects the Local_Store and a visibility source for tests
    - _Requirements: 4.1, 4.2, 4.3, 4.6, 4.9, 4.11, 4.12, 5.7, 5.9, 6.4, 6.10_

  - [x]* 10.2 Write `openDoc` unit tests
    - `src/open-doc.test.ts` with the in-memory store: ready exactly once with defaults on an empty store and on a failing store; Device_Id reused across opens and rooms; restored Unsent_Count is reported before ready; flush on close and on hidden; edits work and stay synchronous with no `serverUrl`
    - _Requirements: 4.3, 4.9, 4.11, 4.12, 5.7, 6.4_

- [x] 11. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Hand-written sync client
  - [x] 12.1 Implement the wire codec
    - `src/sync/wire.ts`: lib0-compatible `varUint` and `varUint8Array`; `encodeSyncMessage(sub, payload)` and `decodeMessage(bytes)` returning `sync`, `other` (awareness) or `invalid`
    - _Requirements: 5.11_

  - [x]* 12.2 Write codec property test
    - `src/sync/wire.props.test.ts`, fixed seed: `decode(encode(m))` equals `m`; decoding the frames in `test/fixtures/server-frames.json` gives the expected types; truncated bytes decode as `invalid`
    - _Requirements: 5.10, 5.11_

  - [x] 12.3 Implement reconnect backoff
    - `src/sync/backoff.ts`: `next()` returns 500 ms × 2^n capped at 30 000 ms with no attempt limit; `reset()`
    - _Requirements: 5.5_

  - [x]* 12.4 Write property test for backoff
    - **Property 17: Backoff stays within bounds forever**
    - **Validates: Requirements 5.5**
    - `src/sync/backoff.props.test.ts`, fixed seed

  - [x] 12.5 Implement the simulated stock server
    - `test/sim-server.ts`: reproduces the behaviour observed in task 2.1: step 1 on connect, step 2 reply to step 1, apply each update and broadcast it to every connection including the sender, no echo for content it already holds
    - _Requirements: 5.4, 9.1_

  - [x] 12.6 Implement the sync session state machine
    - `src/sync/sync-session.ts`: transport-independent; inputs `open`, `message`, `close`, browser `online`/`offline`, timer ticks; outputs `send` and state changes
    - On open: `connecting`, send step 1. On server step 1: `tracker.onServerStepOne`, send step 2 from `exportUpdates(sv)`. On server step 2: `applyRemote`, `tracker.onServerUpdate`, then `online`, `lastSyncAt`, backoff reset. On server update: `applyRemote`, `tracker.onServerUpdate`
    - Send `LOCAL` and `CHANNEL` updates as sync `update` while open; never send `SERVER`-origin content; do not queue updates before open
    - Discard undecodable or unappliable messages and emit `rejected-remote-update`; heartbeat step 1 every 25 s with a 10 s reply timeout; `tracker.onDisconnect()` on close
    - Use the confirmation strategy in `SERVER_CONTRACT`
    - _Requirements: 5.2, 5.3, 5.4, 5.8, 5.10, 6.5, 6.9_

  - [x]* 12.7 Write property test for the handshake
    - **Property 16: The handshake converges and never echoes server updates**
    - **Validates: Requirements 5.3, 5.4, 6.5**
    - `src/sync/sync-session.props.test.ts`, fixed seed, against `test/sim-server.ts`

  - [x]* 12.8 Write property test for invalid inbound bytes
    - **Property 18: Invalid inbound bytes change nothing**
    - **Validates: Requirements 5.10, 8.7, 8.9**
    - `src/sync/invalid-inbound.props.test.ts`; cover `applyUpdate`, `exportUpdates` and session-received sync messages

  - [x]* 12.9 Write property test for synchronous apply before send
    - **Property 15: Local changes apply and notify synchronously before any send**
    - **Validates: Requirements 4.6, 5.2**
    - `src/doc-engine.props.test.ts`, with a session wired to a recording fake transport, in every Connection_State

  - [x] 12.10 Implement the WebSocket transport
    - `src/sync/ws-transport.ts`: one `WebSocket` per open doc at `${serverUrl}/${encodeURIComponent(roomId)}` with `binaryType = 'arraybuffer'`; an open that has not completed after 10 s times out; forwards socket open, message, close and error, and browser `online`/`offline`, to the session. The session owns the backoff and the connection state
    - Accept an injected `WebSocket` constructor, timers and event target for tests
    - _Requirements: 5.1, 5.5, 5.6_

  - [x]* 12.11 Write transport unit tests
    - `src/sync/ws-transport.test.ts` with a fake `WebSocket`, fake timers and the real session: one socket per doc; `offline` within 1 s of close or error; retry delays come from the session's backoff; a browser `online` event connects within 5 s
    - _Requirements: 5.1, 5.5, 5.6_

  - [x] 12.12 Wire the sync client into `openDoc`
    - In `src/open-doc.ts`: create the session and transport only when `serverUrl` is set, and start the first connection only after `ready`; route session state, `lastSyncAt` and tracker counts to the SyncStatusHub; `closeDoc` closes the socket after the flush
    - _Requirements: 4.1, 5.1, 5.7, 5.8, 5.9, 6.5_

  - [x]* 12.13 Write sync wiring unit tests
    - `src/open-doc-sync.test.ts` with a fake transport and the in-memory store: no `WebSocket` is constructed before ready; none at all without `serverUrl`; offline edits are counted and sent in step 2 after reconnect; Unsent_Count drops only on Confirmation, not on reaching `online`
    - _Requirements: 4.1, 5.1, 5.7, 6.5, 6.6_

- [x] 13. Spirit Meter
  - [x] 13.1 Implement `describeStatus`
    - `src/spirit-meter/describe-status.ts`: pure `describeStatus(status, now)` returning `stateLabel` (`Online`, `Connecting`, `Offline`), `countText` (`999+ unsent` above 999), `lastSyncText`, `storageText | null`, `tone`
    - _Requirements: 7.3, 7.6_

  - [x]* 13.2 Write property test for meter text
    - **Property 22: The Spirit Meter text is complete and bounded**
    - **Validates: Requirements 7.3, 7.6**
    - `src/spirit-meter/describe-status.props.test.ts`, fixed seed

  - [x] 13.3 Implement the React hooks and the `SpiritMeter` component
    - `src/react-hooks.ts`: `useSyncStatus(doc)` and `useDocValues(doc)` with `useSyncExternalStore`
    - `src/spirit-meter/SpiritMeter.tsx` and `src/spirit-meter/spirit-meter.css`: inline `<div>` with no `tabindex` or interactive role; `aria-hidden` candle and ghost SVG; visible text for state, count and last sync; a visually hidden `aria-live="polite"` span holding only the state label; a storage-failure badge with its own text beside the state and count; `flicker` and `drift` animations only inside `@media (prefers-reduced-motion: no-preference)`; no spinner, modal or overlay
    - _Requirements: 7.3, 7.4, 7.5, 7.6, 7.7, 7.8_

- [x] 14. Public entry point
  - [x] 14.1 Write `src/index.ts` and the package exports
    - Export exactly the public API listed in the design (`defineDoc`, `f`, schema and handle types, `openDoc`, `closeDoc`, sync status types, `UpdateChannel`, error classes, `SpiritMeter`, `useSyncStatus`, `useDocValues`)
    - `package.json` `exports["."]` points at the entry point; remove the placeholder smoke test from task 1.2 if it is now redundant
    - _Requirements: 8.1_

  - [x] 14.2 Write the public types guard test
    - `test/public-types.test.ts`: emit declarations for the entry point with the TypeScript compiler API and fail if any reachable declaration mentions `yjs`, `y-indexeddb`, `y-websocket` or `Y.`; check the export list; `@ts-expect-error` lines for a wrong value type and for `set` on a `counter` field
    - This guard is the only enforcement of Req 8.2, so it is not optional
    - _Requirements: 1.5, 1.6, 8.1, 8.2_

- [x] 15. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 16. Chaos harness
  - [x] 16.1 Implement the seeded PRNG
    - `test/prng.ts`: seeded `sfc32` with helpers for integers, picks and shuffles
    - _Requirements: 9.3_

  - [ ] 16.2 Implement `runChaos`
    - `packages/kit/test/chaos.ts`: `ChaosOptions` (seed, 2–8 replicas, 1–500 operations, optional policies) and `ChaosResult` (seed, passed, failures, fault counts, trace)
    - Each Replica is a real DocEngine with the in-memory Local_Store and a `SyncSession`, linked to `test/sim-server.ts` or a lossy peer hub; a simulated clock from the PRNG drives timestamps
    - Seed-driven partitions, reordering, duplicate delivery and reconnects; final phase heals, drains every queue and checks identical `values()` and `conflicts()`, counter oracle sum, max oracle maximum, claim winner and Conflict_Record against the oracle, and Unsent_Count 0 on SimServer-connected Replicas
    - Add `exports["./chaos"]` to `packages/kit/package.json` so revenant-mcp and Night Watch import the same harness
    - _Requirements: 9.1, 9.2, 9.3_

  - [ ] 16.3 Write the per-policy chaos property tests
    - `test/chaos.props.test.ts`, fixed seed, `numRuns >= 100` per policy: run `runChaos` for each of the seven policies and assert `passed`, covering Properties 6, 7, 8, 12 and 19 under faults; failures print the seed and the shrunk counterexample
    - Required by Req 9.4, 9.7 and 9.8, so not optional
    - _Requirements: 9.4, 9.5, 9.7, 9.8_

  - [ ]* 16.4 Write property test for harness determinism
    - **Property 25: The chaos harness is deterministic**
    - **Validates: Requirements 9.2, 9.3**
    - Same file as 16.3

  - [ ] 16.5 Create the regression test file
    - `test/regressions.test.ts`: a table of `{ seed, replicas, operations, policies }` replayed through `runChaos`, each asserting `passed`; start with one baseline seed and add one row for every failing seed reported later
    - Runs under `pnpm test --run`
    - _Requirements: 9.6_

- [ ] 17. Playwright tests against real IndexedDB and the stock server
  - [ ] 17.1 Set up Playwright for the kit
    - Exact-pinned devDependencies `@playwright/test` and `@axe-core/playwright` in `packages/kit`; install browsers with `PLAYWRIGHT_BROWSERS_PATH=0` so they live inside the repo's `node_modules`, never in a global cache
    - `packages/kit/playwright.config.ts` with two `webServer` entries: Vite serving `e2e/fixtures/` pages, and the pinned stock `@y/websocket-server` bin on a fixed test port
    - `e2e/fixtures/fixture-board.doc.ts` (defined with `defineDoc`) and a fixture page that exposes the opened doc on `window` for tests
    - Scripts `test:e2e` in the kit and at the root; Vitest keeps excluding `e2e/**`, so `pnpm test --run` never runs Playwright
    - Each 17.x task runs `pnpm test:e2e` to verify the tests it adds. This is not the commit check; the commit check stays `pnpm typecheck && pnpm test --run`
    - _Requirements: 9.10_

  - [ ] 17.2 Write the local-store Playwright tests
    - `e2e/local-store.spec.ts` with the network blocked where relevant: saved Replica loads before any `WebSocket` is constructed (4.1); ready within 2 s for a stored 5 MB Replica and for an empty room (4.2, 4.3); a change is in IndexedDB within 1 s (4.4); close and reopen gives equal values for seeded sequences (4.5); IndexedDB blocked on open gives ready with defaults within 2 s and a `load` storage failure (4.9); Device_Id reused across reloads and rooms (4.11); close and page hide flush pending writes (4.12)
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.9, 4.11, 4.12, 9.10_

  - [ ] 17.3 Write the storage-failure Playwright test
    - `e2e/storage-failure.spec.ts`: an init script makes IndexedDB writes reject for a while; assert `storageFailure` is set, the change stays in memory and in the Unsent_Count, and the failure clears after a successful retry
    - _Requirements: 4.10, 6.10, 9.10_

  - [ ] 17.4 Write the offline queue Playwright test
    - `e2e/offline-queue.spec.ts`: 10,000 offline changes are accepted and persisted within 1 s of each batch; the Spirit Meter shows `999+`; a reload restores the Unsent_Count before any network activity
    - _Requirements: 6.1, 6.4, 7.3, 9.10_

  - [ ] 17.5 Write the stock-server Playwright test
    - `e2e/stock-server.spec.ts` against the unmodified `@y/websocket-server`: two browser contexts; changes made offline sync on reconnect; Unsent_Count reaches 0 only after server Confirmations; a reload restores the count before the network starts; the server never receives back its own updates
    - _Requirements: 5.2, 5.3, 5.4, 5.11, 6.3, 6.5, 6.6, 6.9_

  - [ ]* 17.6 Write the Spirit Meter Playwright and accessibility test
    - `e2e/spirit-meter.spec.ts` on a fixture page: zero axe violations in each Connection_State; the live region announces state changes and not count changes; the meter never takes focus; the storage badge shows beside state and count; `emulateMedia({ reducedMotion: 'reduce' })` removes animation; edit controls stay enabled in every state
    - _Requirements: 7.4, 7.5, 7.6, 7.7, 7.8_

- [ ] 18. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Skipping them leaves the matching correctness properties unverified.
- Some test tasks are deliberately not optional because a requirement demands the test itself or nothing else enforces it: 1.3 (manifest guard), 2.1 (server contract), 14.2 (public types guard), 16.3 and 16.5 (Req 9.4, 9.6–9.8), and 17.2–17.5 (Req 9.10).
- Task 2.1 gates tasks 7.1 and 12.6. If the stock server does not send step 1 on connect or does not echo to the sender, stop and ask the user before building confirmation on the fallback.
- Node 22 or later is required. Node code that needs a WebSocket uses Node's built-in global `WebSocket`; the `ws` package is never added.
- `pnpm test --run` runs every `*.test.ts`, including `*.props.test.ts` property tests.
- The commit check for every task, including 17.x, is `pnpm typecheck && pnpm test --run` at the repo root, and nothing else. Playwright runs through `pnpm test:e2e`, which is not part of the commit check. Tasks 17.x still run `pnpm test:e2e` to verify the tests they add.
- After each task passes, commit only the files it changed with a one-sentence message. Never commit `private/`, `.env` or anything that looks like a key, and do not push.
- Every property test uses a fixed fast-check `seed` written in the file and `numRuns >= 100`, with the tag comment `// Feature: kit-local-first-sync, Property N: <title>`.
- Vitest never touches IndexedDB and the kit adds no `fake-indexeddb`. `y-websocket`, `y-protocols` and `ws` are never added.
- Use Context7 for current Yjs, y-indexeddb, fast-check and Playwright APIs instead of guessing.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "2.1", "3.1"] },
    { "id": 3, "tasks": ["3.2", "3.4", "4.1", "8.1", "12.1", "12.3", "16.1"] },
    { "id": 4, "tasks": ["3.3", "4.2", "8.2", "9.1", "12.2", "12.4", "13.1"] },
    { "id": 5, "tasks": ["4.3", "9.2", "13.2"] },
    { "id": 6, "tasks": ["4.4", "4.12", "5.1", "9.3", "9.4"] },
    { "id": 7, "tasks": ["4.5", "5.2", "7.1"] },
    { "id": 8, "tasks": ["4.6", "5.3", "7.2"] },
    { "id": 9, "tasks": ["4.7", "5.4", "5.7", "6.1", "7.3"] },
    { "id": 10, "tasks": ["4.8", "5.5", "6.2", "10.1", "12.5"] },
    { "id": 11, "tasks": ["4.9", "5.6", "6.3", "10.2", "12.6"] },
    { "id": 12, "tasks": ["4.10", "9.5", "12.7", "12.10", "13.3"] },
    { "id": 13, "tasks": ["4.11", "12.8", "12.9", "12.11", "12.12"] },
    { "id": 14, "tasks": ["12.13", "14.1"] },
    { "id": 15, "tasks": ["14.2", "16.2"] },
    { "id": 16, "tasks": ["16.3", "16.5", "17.1"] },
    { "id": 17, "tasks": ["16.4", "17.2", "17.3", "17.4", "17.5", "17.6"] }
  ]
}
```
