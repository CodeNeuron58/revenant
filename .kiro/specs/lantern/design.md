# Design Document

## Overview

Lantern is app 1 of Revenant: an offline needs-and-supplies board for a relief camp, living in `apps/lantern` as a Vite + React installable PWA with one screen and no routing. It opens the `camp-7` Revenant document through `@revenant/kit`, renders the needs board from the device's own IndexedDB copy before any socket opens, and shares edits later through the kit's sync server or Update_Channel.

The design keeps all CRDT behaviour inside the kit. Lantern contributes four things of its own:

1. A **schema** (`camp.doc.ts`) that declares a merge policy on every field.
2. A set of **pure view-model functions** (board ordering, display-name resolution, claim/conflict projection, quantity display, input validation, CSV printing) that hold the testable logic.
3. A thin **React layer** that wires those functions to kit handles and renders one screen.
4. A **PWA shell** (manifest + precache + update notice).

The split matters because the kit's public API constrains what Lantern can do, and those constraints were recorded in the requirements. The most consequential ones, and how this design answers them:

- **No caller-chosen record ids** (`create()` makes a random id). Fifteen demo needs cannot be created imperatively on each device or two fresh devices would hold thirty. The demo board ships as one fixed **Seed_Update** applied through `doc.channel.applyUpdate`, which merges idempotently (Req 2.3–2.5).
- **No record deletion and no claim release.** A met need (quantity ≤ 0) moves to a Met_Section rather than disappearing; a Conflict_Card stays visible for as long as its need is shown (Req 3.2, 6.8).
- **`max` only rises** and **counters have no floor.** Urgency is only ever raised; a counter driven below 0 is shown as "over by N" rather than hidden (Req 3.8–3.9, 4.5).
- **Claimants are Device_Ids with no name.** Lantern keeps its own Volunteer_Log so a Conflict_Card can name people (Req 5, 6.6).
- **`ClaimValue` is not exported.** Lantern reads claim shape through the inferred type of `useDocValues` and the exported `Claimant` / `ConflictRecord` types.
- **`openDoc` throws `TypeError` on a non-`ws:`/`wss:` `serverUrl`.** Lantern validates `VITE_SYNC_URL` before calling `openDoc` (Req 2.7–2.8).

The kit is out of scope for this spec and is read-only here.

## Architecture

```mermaid
flowchart TD
  subgraph device["One device (offline-first)"]
    UI["React screen (App)"]
    VM["Pure view-model modules"]
    Kit["@revenant/kit (openDoc, hooks, SpiritMeter)"]
    IDB[("IndexedDB")]
  end
  Seed["Seed_Update bytes (shipped)"]
  Sync["Sync server (wss) — optional"]

  UI -->|useDocValues / useSyncStatus| Kit
  UI -->|calls handle ops| Kit
  UI --> VM
  Kit <-->|load / persist first| IDB
  Seed -->|channel.applyUpdate on ready| Kit
  Kit <-.->|later, if Sync_Url valid| Sync
```

**Render-from-local-first sequence** (Req 2.1–2.3, 2.9):

```mermaid
sequenceDiagram
  participant App
  participant Kit as openDoc
  participant IDB as IndexedDB
  App->>Kit: openDoc(campDoc, {roomId:'camp-7', serverUrl?})
  Kit-->>App: RevenantDoc (synchronous)
  App->>App: render board from useDocValues (defaults, "Opening this device's copy…")
  Kit->>IDB: load saved state
  IDB-->>Kit: state (or empty)
  Note over Kit: ready resolves
  Kit-->>App: onReady fires
  App->>Kit: channel.applyUpdate(Seed_Update)
  Note over Kit: kit starts the sync session (if Sync_Url valid)
  Note over Kit: socket opens later, and the seed syncs like any other local update
```

**Timing note.** An `onReady` callback registered before `ready` resolves runs before the kit starts the sync session, and the socket opens later still. Lantern registers its callback when it opens the doc and applies the Seed_Update in `onReady`; it does not change the kit. The seed update is then shared through the session like any other local update. Nothing depends on the seed reaching the server first, because applying it is idempotent on every replica.

Lantern never creates a `WebSocket` or `fetch` of its own for document data; the only network actor is the kit, driven entirely by whether a valid `serverUrl` was passed (Req 2.9, 8.9, 9.x).

### Module layout

Flat, kebab-case files under `apps/lantern/src`, matching the structure steering and sized to map onto a short task list:

| File | Kind | Responsibility |
|---|---|---|
| `camp.doc.ts` | schema | `defineDoc` Camp_Schema + entry-value validators (Req 1) |
| `seed.ts` | data | the committed `Seed_Update` bytes and the committed list of the 15 seed record ids; no builder (Req 2.3–2.5) |
| `sync-url.ts` | pure | resolve `VITE_SYNC_URL` to a valid `serverUrl` or none, deciding the single warning (Req 2.7–2.8) |
| `board-order.ts` | pure | order needs into active + Met sections; urgency labels; offered-urgency levels (Req 3) |
| `quantity.ts` | pure | quantity-display ("over by N"), step-enabled predicate (Req 4.4–4.5) |
| `validation.ts` | pure | add-need, name, delivery-quantity validators (Req 1.4–1.5, 3.6–3.7, 5.1–5.2, 7.2) |
| `volunteers.ts` | pure | Display_Name resolver over the Volunteer_Log (Req 5.3–5.5) |
| `claims.ts` | pure | claim-status + Conflict_Card view-model from a `ClaimValue` (Req 6) |
| `deliveries.ts` | pure | Delivery_Log ordering + row projection, including "Unknown need" (Req 7.3–7.5) |
| `csv.ts` | pure | `CSV_Printer`: escape, formula-guard, CRLF; board/log row builders (Req 8) |
| `App.tsx` + small components | React | one screen wiring the above to kit handles; hook-free view components take props only (Req 2, 9, 11) |
| `main.tsx`, `vite.config.ts` | bootstrap | mount, `VitePWA` config (Req 10) |

Tests sit beside code: `*.test.ts` for examples, `*.props.test.ts` for property tests with fixed seeds. Convergence tests live in `*.props.test.ts` and sync two-to-five Camp_Docs through `doc.channel` (`exportUpdates` / `applyUpdate`), because the chaos harness runs the kit fixture schema, not the Camp_Schema.

## Components and Interfaces

### Camp_Schema (`camp.doc.ts`)

Declared with `defineDoc`/`f` and exported as the Camp_Doc definition. Every field carries an explicit policy (Req 1.2–1.3):

```ts
// needs collection
title:   f.lww('')                 // string; lww on purpose (label)
unit:    f.lww('')                 // string; lww on purpose (label)
needed:  f.counter()               // changes only via increment
urgency: f.max(0)                  // 0..3, only rises
courier: f.claim()                 // "I'll deliver this"

// root fields
deliveries: f.log(isDeliveryValue)   // { needId: string(1+), quantity: 1..100000 }
volunteers: f.log(isVolunteerValue)  // { name: string, 1..40 after trim }
```

The length limits on `title` (1–80 characters) and `unit` (1–20 characters) belong to the add-need form, enforced by `validateNeed` in `validation.ts`, not to the schema.

`isDeliveryValue` and `isVolunteerValue` are the type-guards the schema requires (Req 1.4–1.5); they are the same predicates `validation.ts` reuses so the UI and the schema agree.

### Pure view-model interfaces

```ts
// board-order.ts
type NeedRow = { id: string; title: string; unit: string; needed: number;
                 urgency: 0|1|2|3; claim: ClaimValueShape };
function orderBoard(needs: NeedRow[]): { active: NeedRow[]; met: NeedRow[] };
function urgencyLabel(u: 0|1|2|3): 'low'|'medium'|'high'|'critical';
function offeredUrgencies(current: 0|1|2|3): (1|2|3)[];   // == levels above current

// quantity.ts
function quantityDisplay(n: number): { shown: number; overBy: number | null };
function stepEnabled(quantity: number, step: -5|-1|1|5): boolean;

// validation.ts  (each returns a discriminated result with a limit message)
function validateNeed(input): Result; function validateName(raw): Result;
function validateDeliveryQuantity(q): Result;

// volunteers.ts
function resolveDisplayName(log: LogEntry<{name:string}>[], deviceId: string): string;

// claims.ts
function claimView(claim: ClaimValueShape, resolve: (id:string)=>string, now: number): ClaimView;
function conflictCard(conflict: ConflictRecord | null, resolve): ConflictCardVM | null;

// deliveries.ts
function orderDeliveries(entries: LogEntry<Delivery>[]): LogEntry<Delivery>[];
function deliveryRow(entry, needs, resolve): DeliveryRowVM;   // "Unknown need" when absent

// csv.ts
function printCsv(table: string[][]): string;   // RFC 4180 + CRLF + formula guard
function boardCsvRows(board): string[][]; function logCsvRows(rows): string[][];
```

`ClaimValueShape` is the inferred shape of a `courier` field read from `useDocValues`; `Claimant` and `ConflictRecord` are imported from `@revenant/kit`.

### React layer

`App.tsx` calls `openDoc` once (memoised), subscribes with `useDocValues` and `useSyncStatus`, and renders: header (Display_Name + change control + `<SpiritMeter doc={doc} />`), add-need form, active needs list, Met_Section, delivery log, export buttons. Every edit control stays enabled regardless of connection state; no spinner, overlay, or disabled-by-connection state exists (Req 9.3–9.4). `App` is the only component that calls hooks. It passes plain props (view-models, status, and callbacks) to hook-free view components, so unit tests can call those views directly, the same way the kit tests `SpiritMeterView`. Handle calls live in plain functions that take the `RevenantDoc`, so they can be tested without React:

- quantity step → `collection('needs').get(id).fields.needed.increment(step)` (Req 4.2)
- raise urgency → `...urgency.raise(level)` (Req 3.8)
- claim → `...courier.claim()`, branch on `ClaimResult` (Req 6.2–6.3)
- add need → `collection('needs').create({...})` (Req 3.6)
- record delivery → `doc.transact(() => { deliveries.append({needId, quantity}); needed.increment(-quantity); })` (Req 7.1)
- save name → `doc.fields.volunteers.append({ name })` (Req 5.1)

### Kit interface used

From `@revenant/kit`: `defineDoc`, `f`, `openDoc`, `closeDoc`, `useDocValues`, `useSyncStatus`, `SpiritMeter`, and types `Claimant`, `ConflictRecord`, `ClaimResult`, `LogEntry`. CSS from `@revenant/kit/spirit-meter.css`. Tests only: `@revenant/kit/chaos`. No other import surface (Req 1.6).

## Data Models

**Need** (one record in `needs`): `title` (lww string), `unit` (lww string), `needed` (counter), `urgency` (max 0–3), `courier` (claim). Read back through `useDocValues` as `{ title, unit, needed, urgency, courier: ClaimValueShape }` keyed by record id.

**ClaimValueShape** (inferred): `{ winner: Claimant | null; conflict: ConflictRecord | null }`. `Claimant` is `{ claimId, deviceId, at }`. `ConflictRecord` is `{ field, winner, claimants }` with `claimants` sorted deterministically and `winner === claimants[0]`.

**Delivery_Log entry**: `LogEntry<{ needId: string; quantity: number }>` = `{ id, at, by, value }`. `by` is the appending Device_Id; `at` is that device's clock.

**Volunteer_Log entry**: `LogEntry<{ name: string }>`. Display_Name for a Device_Id is the `name` of the entry with that `by` having the greatest `at`, ties broken by the greatest `id`; absent → `"Volunteer " + deviceId.slice(0,4)`.

**Seed_Update**: fixed `Uint8Array` carrying 15 needs with ≥ 2 at each urgency level, committed as bytes together with the list of its 15 record ids, so it is identical on every device (idempotent under `applyUpdate`). The bytes cannot be rebuilt reproducibly: `create()` always picks a random record id and the public `openDoc` options cannot pin it, so a second run would produce different ids and different bytes. They were produced once by a one-off script that uses only public kit APIs (open a fresh Camp_Doc, `create()` the 15 needs, export with `doc.channel.exportUpdates`) and its output was committed. No test runs that script or compares rebuilt bytes. The app imports neither kit internals nor `yjs` to read or write the seed.

**CSV table**: `string[][]`, header row plus one row per need (board order, Met last) or per delivery (display order). Cells are escaped per RFC 4180 and formula-guarded.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Each property is tested with fast-check using fixed seeds, runs a minimum of 100 iterations, and the tests live in `*.props.test.ts` beside the code under test, and are tagged with `Feature: lantern` followed by the property number and text. Convergence properties drive two-to-five Camp_Docs through `doc.channel`.

In the convergence properties, "duplicates" means delivering the same update bytes to a replica more than once; Yjs applies each update once, so a repeated delivery has no further effect. The tests never call `increment`, `claim` or `append` a second time expecting the repeat to be ignored. Each operation is performed exactly once on its origin device, and only the exchanged update bytes are duplicated and reordered.

### Property 1: Entry-value validators accept exactly the valid shapes

For any value, `isDeliveryValue` returns true iff it is an object with a non-empty string `needId` and a `quantity` that is a safe integer in 1…100000, and `isVolunteerValue` returns true iff it is an object with a `name` string of 1…40 characters after trimming; every other value is rejected.

**Validates: Requirements 1.4, 1.5, 5.1, 5.2, 7.2**

### Property 2: Seed_Update is idempotent across replicas

For all device counts 1…5 and all per-device application counts 1…4, after each device applies the Seed_Update that many times and the devices exchange updates in any order, every Camp_Doc holds exactly 15 needs.

**Validates: Requirements 2.5**

### Property 3: Sync_Url resolution

For any string, `resolveSyncUrl` yields a `serverUrl` iff the string parses as a URL with a `ws:` or `wss:` scheme; a present but invalid string yields no `serverUrl` and signals exactly one warning, and an absent value yields no `serverUrl` and no warning.

**Validates: Requirements 2.7, 2.8**

### Property 4: Board ordering is a permutation ordered by urgency, title, id

For any set of needs, `orderBoard` returns each input need exactly once; the active section is the needs with `needed > 0` and the Met section is the rest, each sorted by urgency from 3 to 0, then title in Unicode code-unit order, then id; and the result is identical for any input order.

**Validates: Requirements 3.1, 3.2, 3.3**

### Property 5: Urgency labels and offered levels

For any urgency level 0…3, `urgencyLabel` returns a distinct label among low, medium, high, critical, and `offeredUrgencies(current)` returns exactly the levels strictly greater than `current`.

**Validates: Requirements 3.5, 3.9**

### Property 6: Add-need validation

For any form input, `validateNeed` accepts it iff the title is 1…80 characters, the unit is 1…20 characters, the quantity is a safe integer in 1…100000, and the urgency is 0…3; otherwise it creates nothing and reports the breached limit.

**Validates: Requirements 3.6, 3.7**

### Property 7: Quantity display and step enabling

For any integer `n`, `quantityDisplay(n)` shows `n` when `n ≥ 0` and shows 0 with `overBy = -n` when `n < 0`; and for any quantity and step, `stepEnabled` is false iff the step is negative and the displayed quantity is less than the step's absolute size.

**Validates: Requirements 4.4, 4.5**

### Property 8: Quantity converges to seed plus the sum of steps

For any sequence of quantity steps split across 2…5 Camp_Docs, each step incremented exactly once on its origin device, and the resulting update bytes delivered in any order with some bytes delivered more than once, every Camp_Doc ends with the same Needed_Quantity, equal to the seeded value plus the sum of every step.

**Validates: Requirements 4.6**

### Property 9: Display-name resolution is order-independent

For any Volunteer_Log and Device_Id, `resolveDisplayName` returns the name of the entry for that Device_Id with the greatest `at` (ties broken by the greatest id), or `"Volunteer " + deviceId.slice(0,4)` when absent, and returns the same name regardless of entry order.

**Validates: Requirements 5.3, 5.4, 5.5**

### Property 10: Conflict_Card lists every claimant in record order with the winner marked

For any ConflictRecord, `conflictCard` names every claimant in the record's order by resolved Display_Name with the claim time and marks `claimants[0]` as the winner.

**Validates: Requirements 6.6**

### Property 11: Claims converge to one winner and one claimant set

For any set of concurrent claims made on 2…5 Camp_Docs, each claim made exactly once on its origin device, and the resulting update bytes delivered in any order with some bytes delivered more than once, every Camp_Doc reports the same Claim_Winner and a conflict listing the same claimants.

**Validates: Requirements 6.9**

### Property 12: Delivery log ordering

For any set of Delivery_Log entries, `orderDeliveries` returns each entry exactly once, sorted by `at` descending then id descending, identical for any input order.

**Validates: Requirements 7.3**

### Property 13: Deliveries converge with each delivery exactly once

For any set of deliveries recorded on 2…5 Camp_Docs, each appended exactly once on its origin device, and the resulting update bytes delivered in any order with some bytes delivered more than once, every Camp_Doc's Delivery_Log holds every delivery exactly once.

**Validates: Requirements 7.6**

### Property 14: CSV formula-injection guard

For any cell string, the formula guard prefixes a single quote iff the first character is `=`, `+`, `-`, `@`, a tab, or a carriage return, and leaves the cell unchanged otherwise.

**Validates: Requirements 8.7**

### Property 15: CSV print/parse round-trip

For any table of string cells, parsing `printCsv(table)` with the RFC 4180 `CSV_Parser` produces the original table; and any cell containing a comma, double quote, carriage return, or line feed is quoted with inner double quotes doubled and every row ends with CRLF.

**Validates: Requirements 8.6, 8.8**

## Error Handling

- **Seed application fails** (Req 2.6): `channel.applyUpdate` is wrapped in try/catch; on throw Lantern calls `console.error` and leaves the board rendering from whatever local state loaded. No retry loop blocks the UI.
- **Invalid Sync_Url** (Req 2.8): `resolveSyncUrl` is called before `openDoc`; an invalid-but-present value logs one `console.warn` and Lantern opens with no `serverUrl`, so `openDoc` never receives a value that would throw `TypeError`.
- **Local storage load failure**: surfaced by the kit through the Spirit_Meter's storage text; Lantern adds nothing and keeps every control enabled (Req 9.3).
- **Input validation** (Req 3.7, 5.2, 7.2): validators return a result carrying the breached limit; the UI shows the message next to the offending input and performs no write. Values are clamped nowhere — rejection is total.
- **Unknown need in a delivery row** (Req 7.5): `deliveryRow` renders `"Unknown need"` when the referenced need id is absent rather than throwing.
- **`already-claimed` result** (Req 6.3): the `ClaimResult` branch renders "Already claimed by <name>" and writes nothing further.
- **CSV injection** (Req 8.7): every cell passes through the formula guard before the printer, so a value beginning with a dangerous character cannot be interpreted as a formula by a spreadsheet.

## Testing Strategy

PBT applies to Lantern because its core logic is a set of pure functions over large input spaces (ordering, validation, CSV serialization, name resolution) and its CRDT behaviour has universal convergence/idempotence properties. Rendering, PWA, and accessibility concerns are not property-tested; they use example, snapshot, and integration tests instead.

**PBT tests** (Vitest + fast-check, fixed seeds, ≥ 100 iterations, `*.props.test.ts`, tagged with `Feature: lantern` plus the property number and text): Properties 1–15 above. A failing seed becomes a regression case (per testing steering). Convergence properties (2, 8, 11, 13) construct 2…5 Camp_Docs in memory, perform each operation exactly once on its origin device, then exchange the update bytes from `doc.channel.exportUpdates` through `applyUpdate` in generated orders, delivering some of the same bytes to a replica more than once. No test repeats an `increment`, `claim` or `append` call. The CSV round-trip (15) pairs `printCsv` with a test-only RFC 4180 `CSV_Parser`.

**Unit / example tests** (`*.test.ts`, Vitest in Node, no jsdom or other DOM): React views are checked by walking the element tree they return, following `packages/kit/src/spirit-meter/spirit-meter.test.ts`. That test calls the hook-free `SpiritMeterView` with props, expands nested function components by calling them, collects every host element in tree order with its props, and asserts on element types, attributes such as `aria-live`, `aria-hidden` and `disabled`, and the concatenated text of children. Lantern's views are tested the same way; `App` itself, which calls hooks, is not rendered in unit tests.

- Schema field policies load correctly (1.2–1.3).
- Sync_Url handling passes `serverUrl` to `openDoc` only when valid (2.7–2.8, alongside Property 3).
- The board view given a "not ready" prop shows "Opening this device's copy…", and given needs shows the board (2.1–2.2, view half only).
- Seed check: applying the committed Seed_Update bytes to a fresh Camp_Doc yields exactly 15 needs whose record ids equal the committed id list, with at least 2 needs at each urgency 0, 1, 2 and 3 (2.3–2.4). The seed is never rebuilt or byte-compared.
- Seed-failure path: the seed-applying function, given a doc whose `channel.applyUpdate` throws, calls `console.error` and does not rethrow (2.6).
- Handle functions for add-need, claim, raise, quantity step, delivery and save-name call the right kit operation on a Camp_Doc and change its values as expected (3.6, 3.8, 4.2, 5.1, 6.2, 7.1).
- Claim-state views and the `already-claimed` branch (6.1–6.4).
- Board and delivery row content, including "Unknown need" (3.4, 7.4–7.5).
- Export filenames, ISO-UTC time cell, and board/log row sets, checked on the pure builders that produce the CSV text and filename (8.1–8.5).
- The view tree contains the Spirit_Meter, and every edit control has no `disabled` attribute for each connection state passed as props; the unsent count shown comes from the status prop that `App` fills from `useSyncStatus` (9.1–9.4).

**Integration / accessibility tests** (Playwright, under `apps/lantern/e2e` or the kit's harness pattern). All real-browser behaviour is checked only here: the first render comes from the local copy and no socket opens before `ready` (2.1–2.3, 2.9); export buttons trigger downloads and issue no network request (8.1, 8.9); installable-PWA offline reload renders the board from the saved Camp_Doc after one online visit (10.2–10.3); the reload-to-update notice appears and reloads only on activation (10.4); an axe check on the seeded screen reports zero serious/critical violations and control names include the need title (11.2, 11.4). The PWA manifest fields and precache (10.1–10.2) are checked as a build/config smoke test.

**Import-surface check**: a smoke test scans `apps/lantern/src` imports and asserts only `@revenant/kit`, `@revenant/kit/spirit-meter.css`, and (in tests) `@revenant/kit/chaos` are used (Req 1.6).

A task is complete only when `pnpm typecheck && pnpm test --run` passes.
