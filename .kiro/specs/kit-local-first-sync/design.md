# Design Document: kit-local-first-sync

## Overview

This design covers the local-first core of `@revenant/kit` (`packages/kit`): typed schemas with a merge policy on every field, IndexedDB persistence, WebSocket sync with the stock `@y/websocket-server`, an unsent-change count that drops only when the server is known to hold a change, the Update_Channel extension point, the Spirit Meter, and the chaos harness.

The kit wraps one Yjs `Y.Doc` per Room_Id. Apps never see Yjs. They get typed field handles whose methods are exactly the operations of each field's merge policy. Every write is a synchronous in-memory transaction. Persistence and sync happen afterwards and never block the caller.

### Research findings

Two source files were read. Both findings shape the sync design.

1. **Stock server behaviour** ([`y-websocket-server/src/utils.js`](https://github.com/yjs/y-websocket-server/blob/main/src/utils.js)):
   - On every new connection, the server immediately sends a sync message of type step 1 that carries the server document's state vector (`writeSyncStep1(encoder, doc)` in `setupWSConnection`).
   - When it receives a client's step 1, it replies with step 2 (the updates the client lacks) through `syncProtocol.readSyncMessage`. It does not send another step 1, so the server's state vector is only learned at connect time.
   - Its `updateHandler` runs on every `doc.on('update')` event and sends the update to **every** connection in `doc.conns`, including the connection that sent it. A client therefore receives an echo of each of its own updates after the server has integrated it. Yjs emits `update` only when a transaction changes the document, so an update the server already holds produces no echo.
   - Message framing: outer `varUint` message type (`0` = sync, `1` = awareness), then for sync an inner `varUint` sub-type (`0` = step 1, `1` = step 2, `2` = update) followed by a `varUint8Array` payload.
2. **y-websocket client provider** ([`y-websocket/src/y-websocket.js`](https://github.com/yjs/y-websocket/blob/master/src/y-websocket.js)):
   - The provider has no public event or getter that gives the server's state vector. Incoming sync messages are handled inside `messageHandlers[messageSync]`, which an instance can replace (`provider.messageHandlers`), but that reaches into undocumented internals and depends on lib0 decoder internals.
   - The provider applies remote updates straight to the `Y.Doc`. That bypasses the kit's Update_Channel, which Requirement 5.8 forbids.
   - BroadcastChannel cross-tab sync is on by default and runs messages through the same handlers, so a tab's step 1 would be mistaken for the server's.
   - Its reconnect delay is `min(2^n × 100 ms, maxBackoffTime)` and it does not react to browser `online`/`offline` events.
   - The `master` branch now imports `@y/y` (Yjs v14 pre-release). Released 2.x/3.x versions import `yjs` 13.

### Key design decisions

| Decision | Choice | Rationale |
|---|---|---|
| WebSocket client | A thin kit-owned sync client (`SyncSession` + `WsTransport`) over the browser `WebSocket`, speaking the stock server's sync wire format through a small hand-written codec (`sync/wire.ts`) | Gives direct access to the server's step 1 state vector and its echoes, routes every byte through the Update_Channel (Req 5.8), and implements the exact backoff of Req 5.5/5.6. Works with the stock, unmodified `@y/websocket-server` and adds no dependency (Req 5.11). |
| y-protocols | Not used. The codec is about 60 lines of `varUint` / `varUint8Array` encoding. | Resolved by the user: the kit uses the hand-written codec, and the kit manifest lists no `y-protocols` (Req 5.11). |
| y-websocket client | Not used. | Resolved by the user: the kit uses its own client, and the kit manifest lists no `y-websocket` (Req 5.11). See research finding 2. |
| Confirmation | The kit tracks the server's state vector `S` (replaced by each server step 1, raised by each update or step 2 received from the server). A Local_Change is confirmed when `S[clientId] >= endClock`. | User decision 3. Uses only stock server behaviour (finding 1). |
| Delete-only changes | Every Local_Change must advance the local Yjs clock. The only policy operation that can be delete-only is `text` delete, so the `text` encoding carries a `rev` key that each delete writes. | State vectors record inserts, not deletions. Without this, a text deletion could never be confirmed. |
| Yjs version | `yjs` 13.6.x and `y-indexeddb` 9.x, pinned. | Released, stable APIs (`parseUpdateMeta`, `encodeStateVector`, `storeState`). |
| Claim tiebreak | Earliest `at`, then smaller Device_Id, then smaller `claimId` | User decision 2. `claimId` breaks the tie when two tabs on one device claim in the same millisecond. |
| Set semantics | Observed-remove set with add wins | User decision 1, Req 3.6. |

### Requirement interpretations (resolved)

The user accepted all four readings, and requirements.md now states them.

- **Relayed data (Req 2.4, 2.5, 2.7).** The kit never writes a key outside the schema. A Replica can still hold keys that a remote Replica wrote (for example a newer schema version). Yjs cannot drop received structs without breaking convergence, so step 2 replies and Update_Channel exports pass that Relayed_Data on unchanged. No update originating on this device carries an undeclared key, and relayed keys stay hidden from the App.
- **Record collections (Req 1.8, 1.9, 4.8).** `defineDoc` declares record collections (a collection is a named set of records, each with its own policy-declared fields). Root-level fields remain available.
- **Claims after a visible winner (Req 3.15).** A claim made when this Replica already shows a winner returns `already-claimed` with the current winner and writes nothing. Therefore every stored claim beyond the first was concurrent, which keeps Conflict_Records exact. Releasing a claim is out of scope.
- **Online means handshake done (Req 5.4, 6.3, 6.6).** Connection_State becomes `online` when the server's step 1 has been answered with step 2 and the server's step 2 has been applied. The Unsent_Count drops only on Confirmation, which for the client's step 2 arrives as an echo shortly after.

## Architecture

```mermaid
flowchart TB
  subgraph App["App (Lantern, Exquisite Corpse)"]
    UI[React screens]
    Schema["*.doc.ts (defineDoc)"]
  end
  subgraph Kit["@revenant/kit (public API hides Yjs)"]
    Open[openDoc / closeDoc]
    Engine[DocEngine: field handles, validation, reads]
    Policies[policies.ts: 7 merge policies]
    Channel[UpdateChannel]
    Tracker[UnsentTracker]
    Store[LocalStore: y-indexeddb + kit meta DB]
    Session[SyncSession: sync state machine]
    Transport[WsTransport + Backoff]
    Status[SyncStatusHub]
    Meter[SpiritMeter React component]
  end
  Server[("@y/websocket-server (stock)")]
  Seance["future séance transport"]

  Schema --> Open
  UI --> Engine
  UI --> Meter
  Open --> Engine
  Engine --> Policies
  Engine --> Channel
  Channel --> Store
  Channel --> Session
  Seance -. exportUpdates / applyUpdate .-> Channel
  Session --> Transport
  Transport <--> Server
  Session --> Tracker
  Engine --> Tracker
  Tracker --> Status
  Store --> Status
  Session --> Status
  Status --> Meter
```

### Open sequence (render from local first)

1. `openDoc(definition, { roomId, serverUrl? })` returns a `RevenantDoc` synchronously. Field values read as schema defaults until ready.
2. Before it creates the engine, `openDoc` takes the Device_Id synchronously from `localStorage` key `revenant.deviceId` (user decision 3). IndexedDB stays the stored record; `localStorage` is only the synchronous copy, so the first edit already carries the real Device_Id (Req 4.11).
   - The key holds an id: the engine uses it at once and edits work immediately.
   - The key is empty: generate one id with `crypto.randomUUID()`, write it to the key, and use it. A first visit has no earlier claims, so nothing is mislabeled.
   - `localStorage` is missing or throws (for example in unit tests): keep one id in memory for the session. Never throw.
   - The kit meta DB is still read, without generating a second id: `getOrCreateDeviceId(chosenId)` receives the id `openDoc` already chose. If the meta DB has none, it stores that id. If it has the same id, nothing changes. If it has a different id, the meta DB wins for later opens: that id is copied into `localStorage` and the meta DB is not overwritten. This session keeps the id it started with; the Device_Id never changes during a session.
3. The LocalStore opens `IndexeddbPersistence(roomId, ydoc)` and loads the pending-change rows for the room. It waits for `whenSynced`, a load error, or a 1.5 s timeout, whichever comes first.
4. The UnsentTracker reconciles the loaded rows against the local state vector, then the kit publishes the Unsent_Count (Req 6.4).
5. The kit resolves `doc.ready` and fires `onReady` exactly once (Req 4.2, 4.3, 4.9).
6. Only then, if `serverUrl` is set, the SyncSession starts its first connection (Req 4.1, 5.1).

### Sync and confirmation sequence

```mermaid
sequenceDiagram
  participant K as Kit (SyncSession)
  participant S as Stock server
  K->>S: open WebSocket /roomId (state: connecting)
  S->>K: sync step1(SV_server)
  K->>K: S := SV_server, confirm covered changes
  K->>S: sync step2(encodeStateAsUpdate(doc, SV_server))
  K->>S: sync step1(SV_local)
  S->>K: sync step2(updates K lacks)
  K->>K: apply via UpdateChannel(origin=server), state: online, lastSyncAt
  S->>K: update(echo of K's step2 contents)
  K->>K: S := max(S, parseUpdateMeta(echo).to), confirm
  Note over K: Local_Change while online
  K->>S: update(u)
  S->>K: update(echo of u)
  K->>K: S raised, Unsent_Count - 1
  Note over K,S: heartbeat: step1 every 25 s, expects a step2 reply within 10 s
```

### Connection state machine

```mermaid
stateDiagram-v2
  [*] --> offline: no serverUrl (stays here)
  [*] --> connecting: ready and serverUrl set
  connecting --> online: server step2 applied after own step2 sent
  connecting --> offline: socket error/close, browser offline, open timeout 10 s
  online --> offline: socket close, heartbeat timeout, browser offline
  offline --> connecting: backoff timer fires, or browser online event (timer cancelled)
```

Backoff: the first retry waits 500 ms. Each later delay doubles, capped at 30 s (500 ms, 1 s, 2 s, ... 16 s, 30 s, 30 s ...). There is no attempt limit. The delay resets to 500 ms after a connection reaches `online`. A browser `offline` event closes the socket and sets `offline` immediately. Retries keep running and fail fast. A browser `online` event cancels the pending timer and connects at once (Req 5.5, 5.6).

## Components and Interfaces

All files are under `packages/kit/`. Public exports come from `src/index.ts` only.

### Public API (`src/index.ts`)

```ts
// Schema declaration
export { defineDoc, f } from './define-doc'
export type {
  DocDefinition, FieldSpec, PolicyName, JsonValue, MaxValue, SetMember, SchemaInput,
} from './define-doc'
export type { FieldValues, RecordValues, FieldHandles, RecordHandle, CollectionHandle } from './doc-engine'

// Opening documents
export { openDoc, closeDoc } from './open-doc'
export type { RevenantDoc, OpenOptions } from './open-doc'

// Policy-specific handle types
export type {
  LwwHandle, CounterHandle, MaxHandle, SetHandle, TextHandle, LogHandle, ClaimHandle,
} from './doc-engine'
export type { LogEntry, ClaimResult, Claimant, ConflictRecord } from './policies'

// Sync status
export type { SyncStatus, ConnectionState, StorageFailure, KitErrorEvent } from './sync-status'

// Extension point
export type { UpdateChannel } from './update-channel'
export { InvalidUpdateError, InvalidStateSummaryError } from './errors'

// Errors Apps catch with `instanceof`
export { SchemaError, UnknownFieldError, PolicyOperationError, CounterRangeError } from './errors'

// UI
export { SpiritMeter } from './spirit-meter/SpiritMeter'
export { useSyncStatus, useDocValues } from './react-hooks'
```

`pnpm typecheck` runs a declaration check (`test/public-types.test.ts`) that emits `.d.ts` for the entry point and fails if any emitted declaration mentions `yjs`, `y-indexeddb`, `y-websocket` or `Y.` (Req 8.2).

### defineDoc and field builders (`src/define-doc.ts`)

```ts
type PolicyName = 'lww' | 'counter' | 'max' | 'set' | 'text' | 'log' | 'claim'
type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue }
type MaxValue = number | boolean
type SetMember = string | number

type FieldSpec =
  | { readonly policy: 'lww'; readonly default: JsonValue; readonly validate?: (v: unknown) => boolean }
  | { readonly policy: 'counter'; readonly default: number }
  | { readonly policy: 'max'; readonly default: MaxValue }
  | { readonly policy: 'set'; readonly memberType: 'string' | 'number' }
  | { readonly policy: 'text' }
  | { readonly policy: 'log'; readonly validate?: (v: unknown) => boolean }
  | { readonly policy: 'claim' }

// Builders. Each returns a FieldSpec whose policy is a single literal and whose
// value type is carried in a phantom type parameter.
export const f: {
  lww<T extends JsonValue>(defaultValue: T, validate?: (v: unknown) => v is T): LwwSpec<T>
  counter(defaultValue?: number): CounterSpec          // default 0
  max<T extends MaxValue>(defaultValue: T): MaxSpec<T>
  set<T extends SetMember>(memberType: T extends string ? 'string' : 'number'): SetSpec<T>
  text(): TextSpec                                      // default ''
  log<T extends JsonValue>(validate?: (v: unknown) => v is T): LogSpec<T>
  claim(): ClaimSpec
}

interface SchemaInput {
  name: string
  fields?: Record<string, FieldSpec>
  collections?: Record<string, { fields: Record<string, FieldSpec> }>
}

export function defineDoc<const S extends SchemaInput>(schema: S & ValidSchema<S>): DocDefinition<S>
```

- **Compile-time checks (Req 1.2, 1.5, 1.6).** `fields` is typed `Record<string, FieldSpec>`, and `FieldSpec` is a discriminated union on a single string literal `policy`. A declaration without `policy`, with an unknown policy, or with `policy: 'lww' | 'counter'` (more than one) fails assignability, and TypeScript reports the error on that property. `ValidSchema<S>` maps each field to `never` when `S['fields'][K]['policy']` is a union, so a widened union is rejected as well. Field handle types are derived per policy, so `doc.fields.qty.set(5)` on a `counter` field is a type error because `CounterHandle` has no `set`.
- **Runtime checks (Req 1.3, 1.7).** `defineDoc` validates every field of the root and of each collection before returning anything. It collects all offending fields and throws one `SchemaError` whose message names the schema, every offending field path (`items.qty`), and the seven accepted policies. A schema with zero fields across root and collections throws `SchemaError("Schema '<name>' declares no Fields")`.
- **Names (Req 1.10).** Field names and collection names must be non-empty and contain neither `/` nor `.`. No `/`, because write paths look like `items/<id>/qty`. No `.`, because error paths are `<collection>.<field>` and each must name exactly one declaration. An invalid name is reported in the same single `SchemaError` as every other offence. A collection may not share its name with a root Field, because `values()` holds both at the top level; the clash is reported in the same single `SchemaError`.
- **No defaults (Req 1.4).** The builders are the only source of `policy`. `defineDoc` never fills one in.
- **Result (Req 1.1).** `DocDefinition` exposes `name`, and `fields` / `collections` as frozen maps of `{ name, policy, valueType }`.

Example `apps/lantern/src/camp-board.doc.ts`:

```ts
export const campBoard = defineDoc({
  name: 'camp-board',
  fields: { title: f.lww('Camp board') },
  collections: {
    items: {
      fields: {
        label: f.lww(''),
        urgency: f.max(0),                 // 0 low .. 3 critical
        quantity: f.counter(0),
        notes: f.text(),
        tags: f.set<string>('string'),
        deliveries: f.log<{ qty: number; note: string }>(isDelivery),
        courier: f.claim(),
      },
    },
  },
})
```

### RevenantDoc (`src/open-doc.ts`, `src/doc-engine.ts`)

```ts
interface OpenOptions { roomId: string; serverUrl?: string }

interface RevenantDoc<S> {
  readonly roomId: string
  readonly deviceId: string
  readonly ready: Promise<void>
  onReady(cb: () => void): () => void
  readonly fields: FieldHandles<S['fields']>
  collection<C extends keyof S['collections']>(name: C): {
    create(initial?: Partial<RecordValues<S, C>>): RecordHandle<S, C>   // id = crypto.randomUUID()
    get(id: string): RecordHandle<S, C> | undefined
    ids(): string[]
  }
  values(): FieldValues<S>                      // validated snapshot (Req 2.5, 2.6)
  subscribe(cb: (values: FieldValues<S>) => void): () => void
  transact(fn: () => void): void                // group several ops into one Local_Change
  write(path: string, op: string, ...args: unknown[]): void   // untyped entry for JS and MCP callers
  readonly channel: UpdateChannel
  syncStatus(): SyncStatus
  onSyncStatus(cb: (s: SyncStatus) => void): () => void
  onError(cb: (e: KitErrorEvent) => void): () => void
}

function openDoc<S>(def: DocDefinition<S>, opts: OpenOptions): RevenantDoc<S>
function closeDoc(doc: RevenantDoc<unknown>): Promise<void>
```

- Every handle method and `write` runs one `ydoc.transact(fn, LOCAL)` synchronously and returns `void` (or a `ClaimResult`). Subscribers are notified inside the same call from the `afterTransaction` handler, before any send (Req 4.6, 4.7).
- `write` resolves `path` (`title` or `items/<id>/qty`) against the schema. An unknown key throws `UnknownFieldError(key)`. An op not defined for the field's policy throws `PolicyOperationError(field, policy, op)`. Both throw before any transaction starts, so nothing reaches storage or sync (Req 2.1, 2.3). Typed handles call `write` internally.
- `closeDoc` and `document.visibilitychange` to `hidden` call `LocalStore.flush()`. `closeDoc` resolves after the flush settles, then closes the socket and the databases (Req 4.12).

### Merge policies (`src/policies.ts`)

Each policy is an object implementing:

```ts
interface Policy<Spec, Value, Ops, Initial = Value> {   // Initial: members to add for set, values to append for log
  name: PolicyName
  create(parent: Y.Map<unknown>, key: string, spec: Spec, ctx: WriteCtx, initial?: Initial): void
  read(slot: unknown, spec: Spec, field?: string): { ok: true; value: Value } | { ok: false }   // shape check; field is the path, used only by claim
  ops: { [K in keyof Ops]: (target: FieldTarget<Spec>, ctx: WriteCtx, ...args: any[]) => void }   // claim.claim returns ClaimResult
}
// field is the Field path named in errors; slot is { parent, key } for lww and the Field's container for the other policies
interface FieldTarget<Spec, Slot = unknown> { field: string; spec: Spec; slot: Slot }
interface WriteCtx { deviceId: string; clientId: number; writerKey: string; now(): number; uuid(): string; origin?: unknown }   // origin: transaction origin, the engine passes LOCAL
```

Each operation validates its arguments and then opens its own `doc.transact(fn, ctx.origin)`, opening none when the call is rejected or changes nothing.

`writerKey = ${deviceId}:${clientId}`. Each session of each tab has its own key, so a writer slot only ever has one writer.

| Policy | Yjs encoding of the field slot | Operations | Read (merged value) |
|---|---|---|---|
| `lww` | JSON value stored directly under the field key of the parent `Y.Map` | `set(v)` | The stored value. Yjs map-key resolution picks one deterministic winner among concurrent sets, and a set made after observing another overwrites it (Req 3.11). |
| `counter` | `Y.Map<writerKey, number>` (each entry is that writer's running sum) | `increment(n)` | `default + Σ entries`. Rejects `n` that is not a safe integer, or would put the local total outside ±(2^53 − 1), with `CounterRangeError(field)` before any transaction (Req 3.2, 3.13). The entry update is a read-modify-write of a single-writer slot, never of the shared total. |
| `max` | `Y.Map<writerKey, number \| boolean>` (each entry is that writer's highest write) | `raise(v)` | Maximum over `default` and all entries, with `false < true` (Req 3.3). `raise(v)` with `v <= current merged value` is a no-op with no transaction (Req 3.4). |
| `set` | One flat `Y.Map<tag, { m: member, on: boolean }>` per field (root fields use the root type `rv:f:<name>`; a record's map is created inside `create()`). `tag = uuid()`, fresh per `add`. `m` is the member stored as its typed value (string or finite number per `memberType`, so `'1'` and `1` never collide; `-0` is stored as `0`). | `add(m)`, `remove(m)` | A member is present iff at least one of its tags has `on: true`. `add` always writes a fresh tag with `on: true`, even if the member is already present. `remove` sets `on: false` on every tag for `m` this Replica has observed. A concurrent add has a tag the remover never saw, so it survives (add wins, Req 3.5, 3.6). `remove` of an absent member is a no-op with no transaction. A nested per-member `Y.Map<memberKey, Y.Map<tag, boolean>>` was rejected because two Replicas that concurrently add the same absent member each create that member's inner `Y.Map`, Yjs keeps only one of them, and tags written into the other are lost, which breaks the container-creation rule below. |
| `text` | `Y.Map{ t: Y.Text, rev: string }` (root fields use root types `rv:text:<name>` and `rv:rev`) | `insert(index, s)`, `delete(index, length)`, `replace(s)` | `t.toString()`. Each op that deletes characters also sets `rev = uuid()`, so the local clock always advances. Character-level merge comes from `Y.Text` (Req 3.7). |
| `log` | `Y.Array<{ id: string; at: number; by: string; value: JsonValue }>` | `append(value)` only | Entries in array order. `Y.Array` gives every Replica the same order and keeps each Replica's own insertion order. Entries are never edited or removed (Req 3.8). |
| `claim` | `Y.Map<claimId, { deviceId: string; at: number }>` | `claim()` returning `ClaimResult` | See the claim rules below. |

**Container creation.** A nested container created concurrently under the same key by two Replicas would let one container replace the other and lose writes. The design never creates the same nested container from two Replicas:
- Root fields with container encodings use Yjs root types named by the field (`rv:f:<name>`). Root types merge by name.
- A record's containers are all created inside the creator's `create()` transaction. The record key is a fresh UUID, and other Replicas only write into containers they have received.

**Claim rules (user decision 2).**

```ts
interface Claimant { claimId: string; deviceId: string; at: number }   // at = Date.now() on the claiming device, integer ms

function compareClaims(a: Claimant, b: Claimant): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1                       // earlier timestamp first
  if (a.deviceId !== b.deviceId) return a.deviceId < b.deviceId ? -1 : 1 // then smaller Device_Id (UTF-16 code-unit order)
  if (a.claimId !== b.claimId) return a.claimId < b.claimId ? -1 : 1   // then smaller claimId (same device, same ms)
  return 0                                                              // same claim
}

interface ConflictRecord { field: string; winner: Claimant; claimants: Claimant[] }  // claimants sorted by compareClaims, winner === claimants[0]
type ClaimResult =
  | { ok: true; claimant: Claimant }
  | { ok: false; reason: 'already-claimed'; winner: Claimant }
  | { ok: false; reason: 'invalid-data' }                              // the claim Field's stored data is malformed; nothing written
```

- `ConflictRecord.field` is the field's path: the bare name for a root field (`courier`) and the write path for a record field (`items/<id>/courier`, the same path format `write` uses). The engine passes the same path as the third argument of `policy.read(slot, spec, field)`. Only `claim` uses it, to fill `ConflictRecord.field`; the other policies ignore it.
- `compareClaims` is a strict total order because `claimId` is a UUID unique to each claim. Equal timestamps fall through to Device_Id, and equal Device_Ids fall through to `claimId`. The winner is the minimum of all valid stored claims. It depends only on the set of claims, never on arrival order (Req 3.9).
- `claim()` on a field where this Replica already sees a valid claim writes nothing and returns `already-claimed` with the current winner. So any second stored entry comes from a Replica that had not seen the first: it was concurrent.
- `ClaimHandle` exposes `winner(): Claimant | null` and `conflict(): ConflictRecord | null`. `conflict()` is non-null iff two or more valid claims are stored, and it lists every claim, so a device that claimed twice from two tabs appears twice with distinct `claimId`s (Req 3.10). With exactly one claim, `conflict()` is null (Req 3.14). Claims are never deleted, so Conflict_Records are never removed automatically. `doc.conflicts()` lists every current Conflict_Record across root fields and records.
- Clock skew can change who wins but not whether all Replicas agree.

### Validation of reads (Req 2.5, 2.6)

`values()` and subscriber snapshots are built only from schema fields. Root keys not in the schema and record keys not in the collection schema are skipped. Each field slot goes through `policy.read()`. If it returns `{ ok: false }` (wrong Yjs type, non-finite number, malformed claim or log entry), the engine returns the last valid value cached for that path, or the default, and emits a `KitErrorEvent { kind: 'invalid-remote-data', path }` when the path becomes invalid, and again only after a valid read of that path. Invalid log entries are skipped individually. Invalid claim entries are ignored when computing the winner. Nothing throws to the App.

### UpdateChannel (`src/update-channel.ts`)

```ts
interface UpdateChannel {
  stateSummary(): Uint8Array                          // Y.encodeStateVector(doc)       (Req 8.4)
  exportUpdates(summary?: Uint8Array): Uint8Array     // Y.encodeStateAsUpdate(doc, sv) (Req 8.5, 8.6)
  applyUpdate(update: Uint8Array): void               // origin = CHANNEL               (Req 8.8)
  onLocalUpdate(cb: (update: Uint8Array) => void): () => void   // updates with origin LOCAL or CHANNEL
}
```

- `exportUpdates(summary)` validates `summary` first: it must decode with `Y.decodeStateVector`, every clock must be a non-negative safe integer, and re-encoding the decoded map must reproduce the input bytes. Otherwise it throws `InvalidStateSummaryError` and returns nothing (Req 8.7).
- `applyUpdate(bytes)` rejects zero-length input. It then runs `Y.decodeUpdate(bytes)` inside `try`. Any throw becomes `InvalidUpdateError`, raised before the document, the store or the status is touched (Req 8.9). Valid bytes go to `Y.applyUpdate(doc, bytes, CHANNEL)`. Subscribers are notified synchronously by `afterTransaction`, and the LocalStore persists through y-indexeddb's update listener.
- The SyncSession uses an internal variant `applyRemote(bytes, SERVER)` with the same validation and a different origin. That is how the session avoids echoing server updates back (Req 5.3) and how the tracker ignores remote changes (Req 6.8).

### UnsentTracker (`src/unsent-tracker.ts`)

State:
- `pending: Map<clientId, number[]>`: the ascending end clocks of unconfirmed Local_Changes, one entry per Local_Change.
- `serverSV: Map<clientId, number> | null`: the server state vector learned in the current connection (`null` before the first step 1).

Rules:
- `afterTransaction` with origin `LOCAL`: if `after[clientId] > before[clientId]`, push `after[clientId]` (Req 6.2). Every policy operation that changes the doc advances the clock (see the `text` encoding), so every Local_Change is counted exactly once. No-op calls create no transaction and no entry. Transactions with other origins are ignored (Req 6.8).
- `onServerStepOne(sv)`: `serverSV := sv` (replaced, not merged). Then confirm.
- `onServerUpdate(update)` (step 2 or update from the server): `serverSV[c] := max(serverSV[c], to[c])` for each `c` in `Y.parseUpdateMeta(update).to`. The server only sends content it has integrated, and Yjs keeps each client's structs contiguous, so it holds every clock below `to[c]`. Then confirm.
- `confirm()`: remove every entry `e` of client `c` with `e <= serverSV[c]`. `unsentCount = Σ remaining entries`. Removal is permanent, so a duplicate confirmation or a later, smaller step 1 cannot decrease the count again or make it negative (Req 6.3, 6.7). If anything was removed, set `lastSyncAt = Date.now()`.
- Connection loss keeps `pending` untouched and clears `serverSV` (Req 6.9).
- Persistence: the tracker writes rows `{ roomId, clientId, clocks }` to the kit meta DB at most 250 ms after each change to `pending`, and on flush. On open it loads every row for the room and drops clocks greater than the local state vector's clock for that client: such changes never reached IndexedDB, so they cannot be sent (Req 6.4).

### LocalStore (`src/local-store.ts`, `src/kit-meta-db.ts`)

- **Room data:** y-indexeddb `IndexeddbPersistence(roomId, ydoc)` persists every Yjs update as it happens, well within 1 s (Req 4.4). The store wraps y-indexeddb's `update` handler so a write that throws synchronously (for example QuotaExceededError) is caught instead of escaping the Yjs transaction cleanup, which would stop the doc emitting later updates. That save rejects with `save` and goes to the retry below.
- **Kit meta DB:** a raw IndexedDB database `revenant-kit` with stores `device` (key `deviceId`) and `pending` (key `[roomId, clientId]`, index on `roomId`). It holds the Device_Id (Req 4.11) and the UnsentTracker rows. The Device_Id also has a synchronous copy in `localStorage` key `revenant.deviceId`; see the open sequence, step 2.
- **Load (Req 4.1–4.3, 4.9):** race `whenSynced` against IndexedDB open errors and a 1.5 s timeout. A timeout or an error sets `StorageFailure { kind: 'load', message }`, keeps the doc editable in memory, and signals ready. If y-indexeddb completes later, its state merges in and subscribers are notified.
- **Write health and retry (Req 4.10, 6.10):** y-indexeddb does not report per-update write errors, so every tracker row write doubles as a health probe. When a write rejects, the store sets `StorageFailure { kind: 'save' }` and starts a 5 s retry timer. A retry is also triggered by each new Local_Change. A retry calls y-indexeddb's `storeState(persistence, true)`, which writes the full merged state and so covers any update whose own write was lost, and then rewrites the tracker rows. The first successful retry clears the failure.
- **Flush (Req 4.12):** cancels debounce timers, writes the tracker rows, calls `storeState(persistence, true)`, and resolves when both settle.

### Sync client (`src/sync/`)

- `wire.ts`: `encodeSyncMessage(sub: 0 | 1 | 2, payload: Uint8Array): Uint8Array` and `decodeMessage(bytes): { type: 'sync'; sub: 0 | 1 | 2; payload: Uint8Array } | { type: 'other' } | { type: 'invalid' }`. It is lib0-compatible: `varUint` uses 7-bit groups with a continuation bit, and `varUint8Array` is a length followed by bytes. Awareness messages (type 1) are decoded as `other` and ignored.
- `sync-session.ts`: a transport-independent state machine. It is fed `open()`, `message(bytes)`, `close()`, browser `online` / `offline`, and timer ticks. It emits `send(bytes)` and state changes. The chaos harness drives this same class.
  - On `open`: state `connecting`. Send step 1 with the local state vector.
  - On server step 1: `tracker.onServerStepOne(sv)`. Send step 2 with `exportUpdates(sv)`. This delivers every change made while offline (Req 5.4, 6.5, 6.9).
  - On server step 2: `applyRemote`, `tracker.onServerUpdate`. Once step 2 has been sent too, set state `online`, set `lastSyncAt`, reset the backoff.
  - On server update: `applyRemote` (a duplicate echo is a no-op in Yjs), then `tracker.onServerUpdate`.
  - Local and channel updates (`onLocalUpdate`) are sent as sync `update` messages while the socket is open. The session never sends updates whose origin is `SERVER` (Req 5.3). Updates made before `open` are not queued: step 2 covers them.
  - Undecodable or unappliable server messages are discarded, Field values stay unchanged, and `KitErrorEvent { kind: 'rejected-remote-update' }` is emitted (Req 5.10).
  - Heartbeat: while `online`, send step 1 every 25 s. If no message arrives within 10 s of a heartbeat, close and reconnect.
  - Handshake timeout: a socket that has not reached `online` within 10 s of opening (`HANDSHAKE_TIMEOUT_MS`) is closed and retried through the backoff, the same path as the heartbeat timeout. The deadline is armed once per open socket; other messages do not extend it, and the backoff is not reset.
  - The session owns the `Backoff` and the reconnect timer. The transport only forwards socket events (`open`, `message`, `close`) and browser `online` / `offline` events to the session, and opens or closes sockets when the session asks. Browser `online` / `offline` events do nothing before the session's `start()`.
  - A retry fired by the backoff timer leaves the status `offline` until its socket opens, so failing retries do not flicker the Spirit Meter. A browser `online` event cancels the pending wait and connects at once, but does not reset the delay; only a finished handshake resets it.
- `ws-transport.ts`: wraps `new WebSocket(`${serverUrl}/${encodeURIComponent(roomId)}`)` with `binaryType = 'arraybuffer'`. It opens exactly one socket per open RevenantDoc (Req 5.1). It forwards socket events and `window` `online` / `offline` events to the session; the session owns the `Backoff` (`backoff.ts`: `next()`, `reset()`, delays 500 ms × 2^n capped at 30 000 ms).
- With no `serverUrl`, no session is created, the state stays `offline`, and all edits work (Req 5.7).

### SyncStatusHub (`src/sync-status.ts`)

```ts
type ConnectionState = 'offline' | 'connecting' | 'online'
interface StorageFailure { kind: 'unavailable' | 'load' | 'save'; message: string }
interface SyncStatus {
  connection: ConnectionState
  unsentCount: number            // integer >= 0
  lastSyncAt: number | null      // ms epoch of the last confirmation or completed handshake
  storageFailure: StorageFailure | null
}
type KitErrorEvent =
  | { kind: 'invalid-remote-data'; path: string }
  | { kind: 'rejected-remote-update'; reason: string }
  | { kind: 'counter-overflow'; path: string }
```

The hub holds the current `SyncStatus`. It compares each new value structurally and notifies subscribers synchronously on any change, well within the 1 s bound (Req 7.1, 7.2).

### Spirit Meter (`src/spirit-meter/`)

- `describe-status.ts`: a pure `describeStatus(status, now)` returning `{ stateLabel, countText, lastSyncText, storageText | null, tone }`.
  - `stateLabel`: `"Online"`, `"Connecting"` or `"Offline"`.
  - `countText`: `"0 unsent"` to `"999 unsent"`, or `"999+ unsent"` above 999 (Req 7.3).
  - `lastSyncText`: `"Never synced"` or `"Last synced 14:02"`.
  - `storageText`: `"Not saving on this device"` or `null`.
- `SpiritMeter.tsx`: `<SpiritMeter doc={doc} />` uses `useSyncStatus(doc)`. The metaphor carries meaning: a lit candle means online, a flickering flame means connecting, and an unlit wick with a small ghost means offline. The ghost holds the unsent count, so the number is the "spirits not yet delivered". Markup:
  - A `<div>` with no `tabindex` and no interactive role, so it never takes focus (Req 7.5). It contains a decorative `aria-hidden` SVG and visible text for the state label, count and last sync (Req 7.4).
  - A separate visually hidden `<span aria-live="polite">` whose only content is `stateLabel`, so screen readers hear connection changes and not count changes (Req 7.7).
  - A storage-failure badge with its own text, shown while `storageFailure` is set, next to the still-visible state and count (Req 7.6).
  - CSS animations (`flicker`, `drift`) sit inside `@media (prefers-reduced-motion: no-preference)`. With reduced motion, the static icon plus the same text conveys the same state (Req 7.8).
  - No overlay, modal or spinner. The meter is inline and sized by its container (Req 7.5).

### Chaos harness (`test/chaos.ts`, `test/prng.ts`, `test/sim-server.ts`)

```ts
interface ChaosOptions {
  seed: number
  replicas: number          // 2..8
  operations: number        // 1..500
  policies?: PolicyName[]   // default: all seven
}
interface ChaosResult {
  seed: number; replicas: number; operations: number
  passed: boolean
  failures: string[]        // e.g. "counter items/3/qty: replica 2 = 7, expected 9"
  faults: { partitions: number; reorders: number; duplicates: number; reconnects: number }
  trace: ChaosStep[]        // deterministic sequence, for replay and revenant-mcp
}
export function runChaos(opts: ChaosOptions): ChaosResult
```

- `prng.ts`: a seeded `sfc32` generator. All choices (operation, replica, field, delivery order, faults) come from it, so equal inputs give an equal trace and result (Req 9.3). Device timestamps come from a simulated clock driven by the PRNG, so claim timestamps are deterministic too.
- Each simulated Replica is a real `DocEngine` with an in-memory store, plus a `SyncSession` connected either peer to peer through a lossy hub or to `SimServer`.
- `SimServer` reproduces the stock server's sync behaviour from the research: step 1 on connect, step 2 reply to step 1, apply each update and broadcast it to every connection including the sender.
- Fault schedule: partitions split Replicas into groups and block delivery between groups. Delivery queues are shuffled (reorder). Messages are delivered twice with seeded probability (duplicate). Disconnected sessions reconnect when partitions heal.
- Final phase: heal all partitions, deliver every queued message, and run full exchanges until no queue has messages. Then check the invariants: identical `values()` and `conflicts()` on every Replica, counter totals equal the oracle sum, max values at least the oracle maximum, one claim winner equal to the oracle minimum under `compareClaims` with a Conflict_Record naming all claimants, and Unsent_Count 0 on every Replica connected to the SimServer.
- `package.json` exports the harness as `@revenant/kit/chaos`, so revenant-mcp and Night Watch import the same code (Req 9.2).

## Data Models

### Yjs document layout (internal)

| Location | Yjs type | Contents |
|---|---|---|
| `doc.getMap('rv:root')` | `Y.Map` | `lww` root fields, keyed by field name |
| `doc.getMap('rv:f:<field>')` | `Y.Map` | `counter`, `max`, `set`, `claim` root fields |
| `doc.getText('rv:text:<field>')` | `Y.Text` | `text` root field content |
| `doc.getMap('rv:rev')` | `Y.Map` | `rev` keys of root `text` fields (`<field>` → uuid) |
| `doc.getArray('rv:log:<field>')` | `Y.Array` | `log` root field entries |
| `doc.getMap('rv:c:<collection>')` | `Y.Map<id, Y.Map>` | Records keyed by `crypto.randomUUID()`. Each record map holds one slot per field, encoded as in the policy table, all created in the record's creation transaction. |

### Persisted data

| Store | Key | Value |
|---|---|---|
| y-indexeddb DB `<roomId>` | managed by y-indexeddb | Yjs updates and compacted state |
| `revenant-kit` / `device` | `'deviceId'` | `string` from `crypto.randomUUID()` |
| `revenant-kit` / `pending` | `[roomId, clientId]` | `{ roomId: string; clientId: number; clocks: number[] }` |

### Value types seen by Apps

| Policy | Read type | Default |
|---|---|---|
| `lww<T>` | `T` | declared |
| `counter` | `number` (safe integer) | declared, else 0 |
| `max<T>` | `T` (`number` or `boolean`) | declared |
| `set<T>` | `ReadonlySet<T>` | empty |
| `text` | `string` | `''` |
| `log<T>` | `ReadonlyArray<LogEntry<T>>`, `LogEntry<T> = { id; at; by: deviceId; value: T }` | empty |
| `claim` | `{ winner: Claimant \| null; conflict: ConflictRecord \| null }` | `{ winner: null, conflict: null }` |

Record creation with `initial` writes each provided value through its policy's `create` in the same transaction: `lww` stores the value, `counter` writes the creator's entry as `initial − default`, `max` writes the creator's entry, and `text` inserts the initial string.


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Overlapping criteria were merged during reflection. 3.4 is implied by the max property, 3.14 is a generator case of the claim property, 8.6 is the full-export case of the round trip, 2.2 is folded into the invalid-write property, and the chaos checks in 9.7/9.8 share properties with 3.1–3.11.

### Property 1: Valid schema definitions mirror their declarations

For any schema built only from the `f.*` builders, with random field names spread across root fields and collections, `defineDoc` returns a definition whose field maps list exactly those fields, each with its declared name, value type and policy.

**Validates: Requirements 1.1**

### Property 2: Invalid schemas are rejected completely

For any schema in which a random non-empty subset of fields has a missing policy, an unknown policy string or an array of several policies, `defineDoc` throws a `SchemaError` whose message contains the schema name, every offending field path, and all seven policy names, and returns no definition. No field without an explicit `policy` ends up as `lww`. Generated names always satisfy Req 1.10, so every offence comes from a policy.

**Validates: Requirements 1.3, 1.4**

### Property 3: Rejected writes have no effect

For any document state and any write that targets a key not in the schema, uses an operation not belonging to the field's policy, or passes a counter increment that is not a safe integer or would leave ±(2^53 − 1), the write throws synchronously with an error naming the key or field (and the policy, for a wrong operation). Afterwards `values()`, the Unsent_Count, and the set of updates emitted to the LocalStore and the Update_Channel are all unchanged.

**Validates: Requirements 2.1, 2.2, 2.3, 3.13**

### Property 4: Locally originated updates carry only schema data

For any schema and any sequence of valid local operations, every update emitted with origin `LOCAL`, decoded with `Y.decodeUpdate`, references only root types and map keys that belong to declared fields or collections of the schema (`rv:*` names derived from them, record ids, field keys and the internal `t`/`rev` keys of `text` slots).

**Validates: Requirements 2.4**

### Property 5: Foreign and malformed remote data is hidden

For any document and any remote update that adds undeclared keys or replaces a declared field's slot with data of the wrong shape, applying the update does not throw. `values()` contains no undeclared key, reflects every valid change to declared fields, and shows the last valid value for each field whose slot is malformed. Applying `exportUpdates()` from that Replica to an empty third Replica reproduces the undeclared keys with the same contents (Relayed_Data passes on unchanged).

**Validates: Requirements 2.5, 2.6, 2.7**

### Property 6: Replicas converge regardless of order and duplication

For any schema covering all seven policies, any set of operations performed on 2 to 8 Replicas, and any delivery of the resulting updates in any permutation with any update delivered one or more times, all Replicas end with deeply equal `values()` and equal `conflicts()`.

**Validates: Requirements 3.1, 9.7**

### Property 7: Counters sum every increment exactly once

For any `counter` field with default `d` and any multiset of safe-integer increments spread across Replicas, with partitions, reordering and duplicate delivery, the merged value on every Replica equals `d` plus the sum of all increments.

**Validates: Requirements 3.2, 9.8**

### Property 8: Max never goes down

For any `max` field and any sequence of `raise` calls across Replicas, delivered in any order with duplicates, the merged value on every Replica equals the greatest of the default and all raised values (with `false < true`), and at no point after receiving a value does a Replica report a lower one.

**Validates: Requirements 3.3, 3.4, 9.8**

### Property 9: Set matches an add-wins observed-remove model

For any interleaving of `add` and `remove` operations on a `set` field across Replicas, the merged set equals the model in which a member is present iff some add of it was not observed by any remove of it. Each member appears at most once. In particular, an add concurrent with a remove of the same member leaves the member present on every Replica.

**Validates: Requirements 3.5, 3.6**

### Property 10: Text keeps every surviving character in author order

For any concurrent `insert` and `delete` operations on a `text` field across Replicas, the merged string on every Replica contains exactly the inserted characters that no Replica deleted, and the characters inserted by any single Replica appear in the order that Replica inserted them.

**Validates: Requirements 3.7**

### Property 11: Logs are append-only, exactly once, in a shared order

For any appends on a `log` field across Replicas, delivered in any order with duplicates, every Replica holds every appended entry exactly once (by `id`), all Replicas hold the same sequence, and entries from one Replica keep their append order. The `LogHandle` type and the runtime `write` accept no operation other than `append`.

**Validates: Requirements 3.8**

### Property 12: Claims have one order-independent winner and a complete Conflict_Record

For any set of one or more concurrent claims on a `claim` field (random Device_Ids, timestamps including ties, and claim ids), delivered in any order, every Replica reports the same winner, equal to the minimum of the claims under `compareClaims`. When two or more claims exist, every Replica exposes a Conflict_Record whose `claimants` equals all claims sorted by `compareClaims`, with `winner === claimants[0]`, and the record persists through any further updates. When exactly one claim exists, that claimant wins and `conflict()` is null. For any claim made on a Replica that already shows a winner, `claim()` returns `already-claimed` with that winner, emits no update, and leaves the Unsent_Count and the Conflict_Record unchanged.

**Validates: Requirements 3.9, 3.10, 3.14, 3.15, 9.8**

### Property 13: lww is deterministic for concurrent writes and respects observed order

For any two concurrent `set` calls on an `lww` field, every Replica ends with the same one of the two values regardless of delivery order. For any `set` made by a Replica after it received another write, the later `set` is the merged value on every Replica.

**Validates: Requirements 3.11**

### Property 14: Full-state export round-trips

For any document reached by 0 to 200 valid operations across every policy, `exportUpdates()` with no summary applied to an empty Replica of the same schema gives deeply equal `values()` and `conflicts()`. The same holds for the LocalStore path, where an in-memory store saves and a fresh engine reloads.

**Validates: Requirements 4.5, 8.6, 8.10**

### Property 15: Local changes apply and notify synchronously before any send

For any valid local operation in any Connection_State, every subscriber has been called with the new values before the operation returns, and the transport's `send` is called (if at all) only after that.

**Validates: Requirements 4.6, 5.2**

### Property 16: The handshake converges and never echoes server updates

For any client state and any server state (with shared and divergent history, including changes made while offline), running the session handshake against `SimServer` and delivering all messages leaves the client and the server with deeply equal values and moves the session to `online`. Across any sequence of server messages, the session never sends an update whose content came from the server.

**Validates: Requirements 5.3, 5.4, 6.5**

### Property 17: Backoff stays within bounds forever

For any number `n` of consecutive failed attempts (0 to 10,000), the delay before attempt 1 is at most 1,000 ms, each delay is at most twice the previous one, every delay is at most 30,000 ms, and `next()` always returns a delay (no attempt limit). `reset()` returns the next delay to the first value.

**Validates: Requirements 5.5**

### Property 18: Invalid inbound bytes change nothing

For any byte array that is empty or does not decode as a Yjs update, `channel.applyUpdate` throws `InvalidUpdateError`. For any byte array that does not decode and re-encode as a state vector, `exportUpdates` throws `InvalidStateSummaryError`. For any bytes received by the session as a server sync message that fail to decode or apply, the session discards them and emits `rejected-remote-update`. In every case `values()`, the stored updates and the `SyncStatus` are unchanged.

**Validates: Requirements 5.10, 8.7, 8.9**

### Property 19: Unsent_Count matches a confirmation model

For any interleaving of local changes, remote changes, server step 1 messages (including stale or smaller state vectors), server echoes (including duplicates), and disconnects, the UnsentTracker's count equals the number of local changes whose end clock was never covered by any server state vector observed so far. Therefore: each local change adds exactly one, remote changes add nothing, a confirmation removes exactly the newly covered changes, duplicates remove nothing, the count never goes below zero, a disconnect keeps all unconfirmed changes, and after all partitions heal and all messages are delivered against `SimServer` the count is zero.

**Validates: Requirements 6.2, 6.3, 6.6, 6.7, 6.8, 6.9**

### Property 20: Unsent_Count survives reload

For any tracker state, saving its rows and loading them into a fresh tracker over the same local state vector gives the same Unsent_Count and the same pending clocks. Rows with clocks beyond the local state vector are dropped.

**Validates: Requirements 6.4**

### Property 21: Every status change is published

For any sequence of tracker, session and store events, each change in the `SyncStatus` value produces exactly one notification to every subscriber carrying the new value, and an event that leaves the status unchanged produces none.

**Validates: Requirements 7.2**

### Property 22: The Spirit Meter text is complete and bounded

For any `SyncStatus`, `describeStatus` returns a state label that is distinct for each of the three Connection_States, count text equal to the count for 0 to 999 and `"999+"` above 999, and, when `storageFailure` is set, a non-empty storage text together with the same state label and count text as without the failure.

**Validates: Requirements 7.3, 7.6**

### Property 23: State summaries drive an exact, idempotent exchange

For any two Replicas A and B of one schema, `A.exportUpdates(B.stateSummary())` applied to B gives B every update A holds. Applying it to a third Replica that already equals B adds nothing B lacked from A. After the exchange in both directions, A and B have deeply equal values, and applying either export again leaves values unchanged.

**Validates: Requirements 8.4, 8.5, 8.11**

### Property 24: Channel and server delivery give the same result

For any valid update, applying it through `channel.applyUpdate` to one Replica and through the session's server path to an identical Replica yields deeply equal values, and both notify subscribers synchronously.

**Validates: Requirements 8.8**

### Property 25: The chaos harness is deterministic

For any seed, Replica count from 2 to 8 and operation count from 1 to 500, two runs of `runChaos` with those inputs produce equal traces, equal fault counts and equal results, and the result includes the seed.

**Validates: Requirements 9.2, 9.3**

## Error Handling

| Situation | Error / signal | Effect |
|---|---|---|
| Schema with bad or missing policy, or zero fields | `SchemaError` thrown by `defineDoc` | No definition returned (Req 1.3, 1.7) |
| Write to an undeclared key | `UnknownFieldError` (synchronous) | No transaction, no update (Req 2.1) |
| Operation not in the field's policy | `PolicyOperationError` (synchronous) | No transaction (Req 2.3) |
| Bad counter increment | `CounterRangeError` (synchronous) | Value and Unsent_Count unchanged (Req 3.13) |
| Merged counter total outside the safe range from concurrent increments | `KitErrorEvent counter-overflow`. The read clamps to the bound. | No throw. Generators keep totals in range, so this is an edge case only. |
| Malformed stored data in a declared Field (or a record entry that is not a `Y.Map`) | `KitErrorEvent invalid-remote-data`, once when the path becomes invalid and again only after a valid read of it | Last valid value shown, or the default (Req 2.6) |
| Undeclared remote key (Relayed_Data) | No event | Hidden from the App, kept in the Replica and relayed unchanged (Req 2.5, 2.7) |
| Edit on a Field whose stored data is malformed | `KitErrorEvent invalid-remote-data` on every skipped edit; `claim()` returns `{ ok: false, reason: 'invalid-data' }` | Nothing written, no throw; the container is never repaired, so a newer schema's data survives. A bad argument still throws. |
| Undecodable or unappliable server message | `KitErrorEvent rejected-remote-update` | Message dropped, values unchanged (Req 5.10) |
| Invalid bytes to the Update_Channel | `InvalidUpdateError` / `InvalidStateSummaryError` thrown | Nothing changes (Req 8.7, 8.9). Exception: bytes that decode but fail while Yjs applies them also raise `InvalidUpdateError`, and the document may then hold part of that update, because Yjs has no rollback. |
| IndexedDB unavailable, or load fails or times out | `storageFailure: { kind: 'unavailable' \| 'load' }` | Ready with defaults, editing in memory (Req 4.9) |
| IndexedDB write fails | `storageFailure: { kind: 'save' }` | Retry every 5 s and on each change, cleared on success (Req 4.10, 6.10) |
| Device_Id store unavailable | `localStorage` copy used if present, otherwise an in-memory Device_Id for the session; `storageFailure` set | A new Device_Id on the next open only if both stores are empty. Claims stay deterministic. |
| Socket error, close, heartbeat timeout, browser offline | `connection: 'offline'` | Backoff retry, nothing discarded (Req 5.5) |
| Claim when a winner is already visible | `ClaimResult { ok: false, reason: 'already-claimed' }` | No write |

Kit errors never cover or disable App controls. They surface through `onError`, `SyncStatus` and the Spirit Meter only (Req 5.9, 7.5).

## Testing Strategy

PBT applies: the policies, the tracker, the codec, backoff, the Update_Channel and `describeStatus` are pure logic over large input spaces. IndexedDB timing, the real server, React rendering and accessibility use example and integration tests.

### Tools

- **Vitest** for unit tests (`*.test.ts`) and property tests (`*.props.test.ts`), run by `pnpm test --run` and `pnpm test:props --run`.
- **fast-check** for property tests. Every `fc.assert` passes a fixed `seed` written in the file and `numRuns: 100` or more (Req 9.4). fast-check reports the seed, path and shrunk counterexample on failure, and Vitest exits non-zero (Req 9.5).
- **Playwright** with `@axe-core/playwright` for real IndexedDB, real `@y/websocket-server` (from `packages/sync-server`), timing bounds, two-browser offline and accessibility tests. `@axe-core/playwright` is a devDependency pinned to an exact version (no `^` or `~`), chosen at install.
- **No IndexedDB emulation.** Every IndexedDB behaviour is tested only in Playwright against the browser's real IndexedDB. Vitest unit and property tests use an in-memory Local_Store behind the LocalStore interface, and the kit adds no `fake-indexeddb` (Req 9.10).
- **TypeScript compiler API** for compile-error fixtures (Req 1.2).

Each property test carries a tag comment in this form:

```ts
// Feature: kit-local-first-sync, Property 7: Counters sum every increment exactly once
```

Each correctness property is implemented by a single property-based test.

### Property test files

| File | Properties |
|---|---|
| `src/define-doc.props.test.ts` | 1, 2 |
| `src/doc-engine.props.test.ts` | 3, 4, 5, 15 |
| `src/policies.props.test.ts` | 6 (direct delivery permutations), 7, 8, 9, 10, 11, 12, 13 |
| `src/update-channel.props.test.ts` | 14, 23, 24 |
| `src/sync/sync-session.props.test.ts` | 16 |
| `src/sync/invalid-inbound.props.test.ts` | 18 |
| `src/sync/backoff.props.test.ts` | 17 |
| `src/sync/wire.props.test.ts` | Codec round trip `decode(encode(m)) == m` and agreement with lib0 framing fixtures captured from the stock server (supports 16, 18) |
| `src/unsent-tracker.props.test.ts` | 19, 20 |
| `src/sync-status.props.test.ts` | 21 |
| `src/spirit-meter/describe-status.props.test.ts` | 22 |
| `test/chaos.props.test.ts` | 25, plus `runChaos` over seeds for 6, 7, 8, 12 and 19 per policy (Req 9.7, 9.8) |

### Example and unit tests

- `test/fixtures/bad-*.doc.ts` (excluded from the main `tsconfig`), compiled in `test/schema-types.test.ts`, assert a diagnostic at the offending field (Req 1.2). `test/public-types.test.ts` holds `@ts-expect-error` lines for wrong value types and wrong operations (Req 1.5, 1.6) and checks emitted declarations for Yjs references (Req 8.2).
- `defineDoc` with zero fields (Req 1.7). Concurrent set add and remove example (Req 3.6). Single-claim example (Req 3.14).
- Open ordering with a fake transport and the in-memory Local_Store: no `WebSocket` is constructed before ready (Req 4.1, 5.1). Ready with defaults on an empty store and on a failing store (Req 4.3, 4.9). Device_Id reuse (Req 4.11). Flush on close and on `visibilitychange` (Req 4.12). Save-failure retry with fake timers (Req 4.10, 6.10). `crypto.randomUUID` spy for record ids (Req 4.8). These check kit logic only; the IndexedDB side of each is covered in Playwright (Req 9.10).
- No `serverUrl`: state stays `offline` and edits work (Req 5.7). `online` event cancels backoff (Req 5.6). Edits stay synchronous in every state (Req 4.7, 5.9).
- Manifest check: a test reads each `apps/*/package.json` and fails on `yjs`, `y-indexeddb`, `y-websocket` or `@y/*` (Req 8.3). The same test reads `packages/kit/package.json` and fails if `dependencies` or `devDependencies` list `y-websocket` or `y-protocols` (Req 5.11), or `fake-indexeddb` (Req 9.10). An export-list check covers Req 8.1.
- Regression tests: `test/regressions.test.ts` holds one `runChaos({ seed, ... })` case per failing seed ever found, each asserting `passed` (Req 9.6). It runs under `pnpm test --run`.

### Integration tests (Playwright, `packages/kit/e2e/`)

These run against the browser's real IndexedDB and are the only tests of IndexedDB behaviour (Req 9.10).

- The saved Replica finishes loading before any `WebSocket` is constructed (Req 4.1).
- Ready within 2 s for a stored 5 MB Replica and for an empty room, with the network blocked (Req 4.2, 4.3).
- A change is in IndexedDB within 1 s (Req 4.4). Close and reopen gives equal values for a few seeded sequences (Req 4.5).
- IndexedDB blocked or failing on open: ready with defaults within 2 s, editing works, `storageFailure` names the load failure (Req 4.9).
- A failing write sets `storageFailure`, keeps the change in memory and in the Unsent_Count, and clears after a successful retry (Req 4.10, 6.10).
- The Device_Id is reused across reloads and rooms (Req 4.11). Closing the doc and hiding the page flush pending writes to IndexedDB (Req 4.12).
- 10,000 offline changes are accepted and persisted, and the count is shown as `999+` (Req 6.1, 7.3). Reload restores the Unsent_Count before any network activity (Req 6.4).
- Against the real stock server: changes made offline sync on reconnect, the Unsent_Count reaches 0 only after server echoes, reload restores the count before the network starts, and the server receives no echo of its own updates (Req 5.2–5.4, 5.11, 6.3–6.6, 6.9). The server is the stock, unmodified `@y/websocket-server`. This test also verifies the research assumptions (step 1 on connect, echo to sender).
- Spirit Meter fixture page: zero axe violations in each Connection_State, the live region announces only state changes, no focus is taken, the storage badge shows alongside state and count, and `emulateMedia({ reducedMotion: 'reduce' })` removes animation (Req 7.4–7.8).

### Done criterion

`pnpm typecheck && pnpm test --run` exits 0 from the repo root (Req 9.9).

## Risks and Items to Verify Early

1. **Server echo and step 1 (research finding 1).** Confirmation depends on the stock server echoing each update to the connection that sent it. These behaviours come from the current `main` source of `@y/websocket-server`. The first sync-related task must pin a version and confirm both behaviours with the Playwright test against the real server before the tracker is built on them. If the pinned version does not echo to the sender, the fallback is to reconnect-probe: after the last pending change is sent, briefly open a second socket to receive a fresh step 1, still without server changes.
2. **Yjs APIs.** `Y.parseUpdateMeta`, `Y.decodeStateVector`, `Y.decodeUpdate` and y-indexeddb's `storeState` and `whenSynced` are assumed from Yjs 13.6 / y-indexeddb 9. Verify them with Context7 when the package is scaffolded.
3. **Sync client (resolved).** The user chose the kit's own WebSocket client and hand-written codec against the stock, unmodified `@y/websocket-server`. The kit uses neither `y-websocket` nor `y-protocols` (Req 5.11).
4. **Test dependencies (resolved).** `@axe-core/playwright` is a devDependency pinned to an exact version chosen at install. There is no `fake-indexeddb`: IndexedDB behaviour is tested only in Playwright, and Vitest uses an in-memory Local_Store (Req 9.10).
5. **Pending-row crash window.** y-indexeddb writes an update before the kit writes its tracker row. A crash between the two writes undercounts the Unsent_Count by that one change, although the change itself is saved and still syncs. This is accepted and documented.
6. **Requirement interpretations (resolved).** The user accepted all four readings listed in the Overview: relaying (Req 2.4, 2.5, 2.7), record collections (Req 1.8, 1.9, 4.8), claims after a visible winner (Req 3.15), and `online` as handshake finished (Req 5.4, 6.3, 6.6).
