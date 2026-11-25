# Requirements Document

## Introduction

`@revenant/kit` is the TypeScript package at `packages/kit` that every Revenant app builds on. This spec covers the kit's local-first core:

- document schemas declared with `defineDoc`, where every field names a merge policy;
- local persistence in IndexedDB, with every screen rendering from the local copy before any network activity;
- WebSocket sync with the stock, unmodified Revenant sync server when a network exists, through the Kit's own small WebSocket client and hand-written message codec (no `y-websocket` client and no `y-protocols`);
- offline operation that keeps the local document and reports how many changes are unsent;
- a sync status that feeds the Spirit Meter.

A field without a merge policy cannot be written or synced. Séance (QR) sync is out of scope. The kit exposes one extension point so a later séance spec can deliver and receive updates without changing the document API.

## Glossary

- **Kit**: The `@revenant/kit` package. Apps import from the Kit only and never from the underlying CRDT, storage or sync libraries.
- **App**: Any application under `apps/` that uses the Kit, such as Lantern or Exquisite Corpse.
- **defineDoc**: The Kit function that turns a Schema declaration into a typed document definition. Schemas live in files named `*.doc.ts`.
- **Schema**: The declaration of a document type: a name, a set of root-level Fields, and zero or more Record_Collections.
- **Field**: A named property in a Schema, with a value type and exactly one Merge_Policy. A Field is either root-level or belongs to the Records of one Record_Collection.
- **Record_Collection**: A named, keyed set of Records declared in a Schema. The Schema declares the Fields every Record in that collection holds.
- **Record**: One entry in a Record_Collection, identified by a record identifier generated on the device with `crypto.randomUUID()`.
- **Relayed_Data**: Data in a Replica, written by another Replica, under keys that are not Fields in this device's Schema (for example, keys from a newer Schema version).
- **Merge_Policy**: The rule that decides how concurrent edits to one Field combine. One of `lww`, `counter`, `max`, `set`, `text`, `log`, `claim`.
- **Revenant_Doc**: A live instance of a Schema, identified by a Room_Id, that the App reads and edits through the Kit.
- **Room_Id**: The string that identifies one shared Revenant_Doc across devices, for example `camp-7`.
- **Replica**: One copy of a Revenant_Doc on one device or on the Sync_Server.
- **Local_Store**: The Kit component that saves and loads a Revenant_Doc in the browser's IndexedDB.
- **Sync_Provider**: The Kit component that exchanges updates for a Revenant_Doc with the Sync_Server over a WebSocket. The Sync_Provider is the Kit's own WebSocket client with a hand-written codec for the Sync_Server's message format; the Kit uses neither the `y-websocket` client nor `y-protocols`.
- **Sync_Server**: The `@y/websocket-server` deployment that relays and persists updates for each Room_Id.
- **Local_Change**: One edit transaction made on this device through the Kit API. Updates received from the Sync_Server, the Update_Channel or any other Replica are not Local_Changes.
- **Unsent_Change**: A Local_Change that the Sync_Server has not yet confirmed it holds.
- **Confirmation**: Evidence received from the Sync_Server that the Sync_Server holds a Local_Change: either the Sync_Server's echo of the update, or a Sync_Server State_Summary that records the update. A Local_Change is confirmed only by a Confirmation, never by a Connection_State change alone.
- **Unsent_Count**: The number of Unsent_Changes for one Revenant_Doc on this device. Only Local_Changes are counted.
- **Connection_State**: The Sync_Provider's state for one Revenant_Doc: `offline`, `connecting`, or `online`. `online` means the sync handshake with the Sync_Server has finished; `online` does not mean the Sync_Server already holds every Local_Change.
- **Storage_Failure**: The part of the Sync_Status that reports a Local_Store problem: IndexedDB is unavailable, loading the saved Replica failed, or writing a Local_Change failed. Storage_Failure is empty while the Local_Store is working.
- **Sync_Status**: The value the Kit publishes for one Revenant_Doc, made of Connection_State, Unsent_Count, the time of the last confirmed sync, and Storage_Failure.
- **Spirit_Meter**: The Kit's React component that displays a Sync_Status.
- **Update_Channel**: The Kit extension point that exports encoded document updates and applies encoded updates from any transport. The Sync_Provider uses it; a later séance spec will too.
- **State_Summary**: An encoded byte array, produced by the Update_Channel, that records which updates a Replica holds.
- **Conflict_Record**: The visible record a `claim` Field keeps, listing every device that made a Concurrent_Claim on the Field.
- **Concurrent_Claim**: A claim on a `claim` Field made on a Replica that showed no winner for that Field at the moment of the claim.
- **Device_Id**: An identifier generated on the device with `crypto.randomUUID()` and kept in the Local_Store.
- **Chaos_Harness**: The test module at `packages/kit/test/chaos.ts` that simulates Replicas under partitions, reordered and duplicated delivery, and reconnects. Kit property tests, revenant-mcp and Night Watch reuse it.

## Requirements

### Requirement 1: Every field declares a merge policy

**User Story:** As a developer, I want every field to name its merge rule when I define a document, so that no field gets last-write-wins by accident.

#### Acceptance Criteria

1. WHEN defineDoc receives a Schema in which every Field declaration names exactly one Merge_Policy from the set `lww`, `counter`, `max`, `set`, `text`, `log`, `claim`, THE defineDoc SHALL return a Schema definition that records, for each Field, the Field name, its value type and its declared Merge_Policy.
2. IF a Field declaration in a `*.doc.ts` file omits a Merge_Policy, names a Merge_Policy outside the set `lww`, `counter`, `max`, `set`, `text`, `log`, `claim`, or names more than one Merge_Policy, THEN THE Kit type definitions SHALL cause `pnpm typecheck` to exit with a non-zero status and report an error located at that Field declaration.
3. IF defineDoc receives at runtime a Field declaration whose Merge_Policy is missing, is not one of the seven named Merge_Policy values, or contains more than one Merge_Policy, THEN THE defineDoc SHALL throw an error that names the Schema, names every offending Field, and lists the seven accepted Merge_Policy values. defineDoc SHALL return no Schema definition, partial or otherwise.
4. THE defineDoc SHALL apply no default Merge_Policy to any Field, so that a Field uses `lww` only when its declaration states `lww` explicitly.
5. THE Kit SHALL export a type for each Schema's Fields so that `pnpm typecheck` exits with a non-zero status when App code writes a value that does not match a Field's declared value type.
6. THE Kit SHALL expose, for each Field, only the write operations defined for that Field's Merge_Policy, so that `pnpm typecheck` exits with a non-zero status when App code calls an operation the policy lacks. For example, App code that assigns an absolute value to a `counter` Field fails, because `counter` Fields change only by increments.
7. IF defineDoc receives a Schema that contains zero Field declarations across its root-level Fields and all of its Record_Collections, THEN THE defineDoc SHALL throw an error that names the Schema and states that it declares no Fields.
8. WHEN defineDoc receives a Schema that declares one or more Record_Collections, THE defineDoc SHALL return a Schema definition that records, for each Record_Collection, the collection name and, for each Field of its Records, the Field name, its value type and its declared Merge_Policy.
9. THE defineDoc SHALL apply criteria 2, 3 and 4 to every Field of every Record_Collection in the same way as to root-level Fields, and an error raised under criterion 3 SHALL name each offending Record Field by its collection name and Field name.
10. IF defineDoc receives a Schema in which the name of a root-level Field, a Record_Collection or a Record Field is empty or contains `/` or `.`, THEN THE defineDoc SHALL throw one error that names the Schema and every offending name by its path, together with any other offences found in the same Schema, and SHALL return no Schema definition, partial or otherwise.

### Requirement 2: No field is written or synced without a merge policy

**User Story:** As a developer, I want the kit to refuse data that has no declared merge rule, so that no unpoliced value reaches another device.

#### Acceptance Criteria

1. IF the App attempts to write to a key that is not a Field in the Schema, THEN THE Revenant_Doc SHALL reject the write synchronously with an error that names the key, SHALL leave the Revenant_Doc's values unchanged, and SHALL hand no update to local storage or to the Sync_Provider.
2. THE Revenant_Doc SHALL accept writes to a Field only through the operations of that Field's Merge_Policy, where the Merge_Policy is exactly one of `lww`, `counter`, `max`, `set`, `text`, `log` or `claim`.
3. IF the App attempts to write to a Field through an operation that does not belong to that Field's Merge_Policy (for example, a direct value assignment on a `counter` Field), THEN THE Revenant_Doc SHALL reject the write synchronously with an error that names the Field and its Merge_Policy, and SHALL leave the Revenant_Doc's values unchanged.
4. THE Kit SHALL write only to Fields declared in the Schema when applying a Local_Change, so that every decoded update originating on this device contains zero keys that are not Fields in the Schema.
5. WHEN the Revenant_Doc receives a remote update containing one or more keys that are not Fields in the Schema, THE Revenant_Doc SHALL keep those keys in the Replica as Relayed_Data, SHALL exclude those keys from all values returned to the App, SHALL apply the update's changes to declared Fields, and SHALL not throw an error to the App.
6. IF the Revenant_Doc receives a remote update in which a declared Field holds data whose shape does not match that Field's Merge_Policy, THEN THE Revenant_Doc SHALL exclude that Field's mismatched data from all values returned to the App, SHALL keep the Field's last valid value visible to the App, and SHALL not throw an error to the App.
7. WHEN the Sync_Provider or the Update_Channel exports updates that include Relayed_Data, THE Kit SHALL pass the Relayed_Data on unchanged, as received from the Replica that wrote it, and SHALL keep the Relayed_Data out of all values returned to the App.

Schemas that declare a Field with a missing or unknown Merge_Policy are rejected by defineDoc as specified in Requirement 1, criteria 2 and 3, so no Revenant_Doc can be created from such a Schema.

### Requirement 3: Merge policy behavior

**User Story:** As a developer, I want each merge policy to behave the same on every device, so that replicas converge without losing anyone's edit.

#### Acceptance Criteria

1. FOR ALL Schemas and sets of updates, two Replicas that apply the same updates in any order, with any update applied more than once, SHALL end with identical Field values and identical Conflict_Records (convergence property: order-independent and idempotent).
2. WHERE a Field uses `counter`, THE Revenant_Doc SHALL change the value only by signed integer increments. The merged value SHALL equal the initial value plus the sum of every increment from every Replica, with each increment counted exactly once, and SHALL stay within the safe integer range of -(2^53 - 1) to 2^53 - 1.
3. WHERE a Field uses `max`, THE Revenant_Doc SHALL set the merged value to the highest value written by any Replica, using the ordering of the Field's value type. For a boolean value, `true` ranks above `false`.
4. WHERE a Field uses `max`, WHEN a Replica writes a value lower than or equal to the current value, whether the write is local, remote, older or concurrent, THE Revenant_Doc SHALL keep the current value unchanged.
5. WHERE a Field uses `set`, THE Revenant_Doc SHALL support add and remove of members. The merged value SHALL contain every member that was added and was not later removed by a remove operation that had already observed that add, and SHALL contain each member at most once.
6. WHERE a Field uses `set`, WHEN one Replica adds a member while another Replica concurrently removes the same member, THE Revenant_Doc SHALL keep the member in the merged value on every Replica (add wins).
7. WHERE a Field uses `text`, THE Revenant_Doc SHALL merge concurrent insertions and deletions at character level. The merged text SHALL contain every inserted character that no Replica deleted, and characters inserted by one Replica SHALL keep the relative order in which that Replica inserted them.
8. WHERE a Field uses `log`, THE Kit SHALL offer the App an append operation and no operation that edits or removes an existing entry. The merged log SHALL contain every appended entry exactly once, even when an update is applied more than once. Every Replica SHALL hold the entries in the same order, and entries appended by one Replica SHALL keep the order in which that Replica appended them.
9. WHERE a Field uses `claim`, WHEN two or more Replicas make Concurrent_Claims on the Field, THE Revenant_Doc SHALL choose one winner by a deterministic rule that depends only on the claims themselves and not on the order in which updates arrive, so that every Replica chooses the same winner. The design document defines the tiebreak rule.
10. WHERE a Field uses `claim`, WHEN two or more Replicas make Concurrent_Claims on the Field, THE Revenant_Doc SHALL create a Conflict_Record that names every Concurrent_Claim's claimant by Device_Id and identifies the winner. The Revenant_Doc SHALL keep that Conflict_Record without removing it automatically, and SHALL expose it to the App through the Kit API so that no claim is resolved silently.
11. WHERE a Field uses `lww`, WHEN two Replicas write the Field concurrently, THE Revenant_Doc SHALL choose the same single value on every Replica by a deterministic rule that does not depend on the order in which updates arrive. WHEN a Replica writes the Field after it has observed another write, THE Revenant_Doc SHALL use the later write as the merged value.
12. THE Kit SHALL implement every Merge_Policy in `packages/kit/src/policies.ts`.
13. WHERE a Field uses `counter`, IF the App submits an increment that is not a finite integer, or an increment that would move the value outside -(2^53 - 1) to 2^53 - 1, THEN THE Kit SHALL reject the increment with an error that names the Field, and SHALL leave the Field value and the Unsent_Count unchanged.
14. WHERE a Field uses `claim`, WHEN exactly one Replica claims an unclaimed Field and no concurrent claim exists, THE Revenant_Doc SHALL make that claimant the winner on every Replica and SHALL create no Conflict_Record.
15. WHERE a Field uses `claim`, IF the App claims the Field on a device whose Replica already shows a winner for that Field, THEN THE Revenant_Doc SHALL reject the claim with a result that identifies the current winner, and SHALL produce no update, leave the Unsent_Count unchanged, and add no entry to the Conflict_Record.

### Requirement 4: Local persistence and local-first render

**User Story:** As a field volunteer, I want the app to open my board from my phone straight away, so that I can work even when there is no signal.

#### Acceptance Criteria

1. WHEN the App opens a Revenant_Doc, THE Local_Store SHALL finish loading the saved Replica for that Room_Id from IndexedDB, or report that the load failed, before the Sync_Provider opens any network connection for that Room_Id.
2. WHEN the Local_Store finishes loading a saved Replica of up to 5 MB, THE Kit SHALL signal that the Revenant_Doc is ready for rendering exactly once, within 2 seconds of the App opening the Revenant_Doc, whatever the Connection_State, including while the device has no network.
3. WHEN the App opens a Revenant_Doc for a Room_Id that has no saved Replica in the Local_Store, THE Kit SHALL signal readiness exactly once, within 2 seconds of the open, with every Field set to its Schema default value and without waiting for any network response.
4. WHEN a Local_Change is applied, THE Local_Store SHALL write the change to IndexedDB within 1 second of the change being applied.
5. THE Kit SHALL guarantee that, for any sequence of 0 to 200 Local_Changes across every Field type in the Schema, closing the Revenant_Doc after all saves complete and reopening it from the Local_Store gives Field values that are deeply equal to the values just before closing (round-trip property).
6. WHEN a Local_Change is made through the Kit, THE Kit SHALL apply it to the in-memory Revenant_Doc and notify every App subscriber in the same synchronous call, before any network send of that change.
7. THE Kit SHALL expose every Revenant_Doc operation used for editing as a synchronous call that returns without awaiting any network response, in every Connection_State.
8. WHEN the App creates a Record in a Record_Collection of a Revenant_Doc, THE Kit SHALL generate the Record identifier on the device with `crypto.randomUUID()`, without contacting any server.
9. IF IndexedDB is unavailable or loading the saved Replica fails when the App opens a Revenant_Doc, THEN THE Kit SHALL signal readiness within 2 seconds of the open with every Field at its Schema default value, keep the Revenant_Doc editable in memory, and set the Storage_Failure in the Sync_Status to name the load failure.
10. IF writing a Local_Change to IndexedDB fails, THEN THE Kit SHALL keep the change in the in-memory Revenant_Doc, set the Storage_Failure in the Sync_Status to name the save failure, and retry the write every 5 seconds and on each later Local_Change, clearing the Storage_Failure once a retry succeeds.
11. WHEN the Kit runs on a device with no stored Device_Id, THE Kit SHALL generate the Device_Id with `crypto.randomUUID()` and store it in the Local_Store, and every later open of any Revenant_Doc on that device SHALL reuse that same Device_Id.
12. WHEN the App closes a Revenant_Doc or the App's page becomes hidden, THE Local_Store SHALL start writing every unsaved Local_Change to IndexedDB at once, without waiting out the 1-second window in criterion 4, and closing SHALL finish only after those writes complete or fail.

### Requirement 5: Sync over WebSocket when a network exists

**User Story:** As a coordinator, I want edits to reach every device whenever there is a connection, so that the whole team sees the same board.

#### Acceptance Criteria

1. WHEN the Local_Store has finished loading the Revenant_Doc and a Sync_Server URL is configured, THE Sync_Provider SHALL set Connection_State to `connecting` and open one WebSocket connection to the Sync_Server for that Room_Id only.
2. WHILE Connection_State is `online`, THE Sync_Provider SHALL send each Local_Change to the Sync_Server within 1 second of the change being applied to the Revenant_Doc.
3. WHILE Connection_State is `online`, WHEN the Sync_Provider receives a remote update for the Room_Id, THE Revenant_Doc SHALL apply the update and notify every App subscriber within 1 second of receipt. The Sync_Provider SHALL NOT send that update back to the Sync_Server.
4. WHEN the WebSocket connection opens, THE Sync_Provider SHALL run the sync handshake: send the Sync_Server every update the Sync_Server's State_Summary does not record, including every Local_Change made while Connection_State was `offline` or `connecting`, and apply every update the Sync_Server sends that the device Replica lacks. THE Sync_Provider SHALL set Connection_State to `online` once the handshake has finished, without waiting for Confirmation of the updates the device sent; the Unsent_Count drops later, as Confirmations arrive (Requirement 6, criterion 3).
5. IF the WebSocket connection closes or fails, or the browser reports that the network is unavailable, THEN THE Sync_Provider SHALL set Connection_State to `offline` within 1 second and retry the connection with no limit on attempts. The first retry SHALL come no later than 1 second after the failure, each later delay SHALL be at most double the one before, and no delay SHALL exceed 30 seconds. All Local_Changes and Field values on the device Replica SHALL be kept.
6. WHEN the browser reports that the network has returned, THE Sync_Provider SHALL cancel any pending backoff delay, set Connection_State to `connecting`, and attempt a connection within 5 seconds.
7. WHERE no Sync_Server URL is configured, THE Kit SHALL keep Connection_State at `offline`, SHALL NOT attempt any network connection, and SHALL allow every edit to every Field of the Revenant_Doc.
8. THE Sync_Provider SHALL send and receive updates only through the Update_Channel.
9. WHILE Connection_State is `offline` or `connecting`, THE Kit SHALL apply each Local_Change to the Revenant_Doc and persist it to the Local_Store without waiting on any network call, and SHALL NOT disable or delay any App edit action.
10. IF the Sync_Provider receives a remote update that cannot be decoded or applied, THEN THE Sync_Provider SHALL discard that update, leave all Field values of the Revenant_Doc unchanged, keep local editing available, and report the rejected update to App subscribers as an error event.
11. THE Sync_Provider SHALL exchange updates with a stock, unmodified `@y/websocket-server` deployment, using the Kit's own WebSocket client and hand-written message codec, and THE Kit package manifest SHALL list neither `y-websocket` nor `y-protocols` as a dependency or devDependency.

### Requirement 6: Offline operation and unsent change count

**User Story:** As a field volunteer, I want to see how many of my changes have not been sent yet, so that I know whether I need to find a signal before I leave.

#### Acceptance Criteria

1. WHILE Connection_State is `offline` or `connecting`, THE Kit SHALL accept every Local_Change without rejecting it, without returning an error, and without waiting on any network call, and SHALL save the change to the Local_Store within 1 second of the change being applied, for at least 10,000 Unsent_Changes held at the same time.
2. WHEN the App applies a Local_Change that the Sync_Server has not confirmed, THE Kit SHALL increase the Unsent_Count by exactly one for that Local_Change and SHALL notify the App of the new Unsent_Count within 1 second, in every Connection_State, including `online`.
3. WHEN the Kit receives a Confirmation for a set of Unsent_Changes, THE Kit SHALL decrease the Unsent_Count by the number of changes in that set that were still counted as unsent, and SHALL notify the App of the new Unsent_Count within 1 second of the confirmation.
4. WHEN the App reopens a Revenant_Doc after it was closed with one or more Unsent_Changes, THE Kit SHALL report the same Unsent_Count as at the moment the App closed, before any network activity starts, and SHALL keep every one of those Unsent_Changes queued for sending.
5. WHEN Connection_State becomes `online` while the Unsent_Count is above zero, THE Sync_Provider SHALL start sending every Unsent_Change to the Sync_Server within 5 seconds, including Unsent_Changes restored from the Local_Store after a reopen.
6. WHILE Connection_State is `online`, WHEN the Kit has received a Confirmation for every Local_Change, THE Kit SHALL report an Unsent_Count of zero within 1 second of the last Confirmation. A change of Connection_State to `online` SHALL NOT by itself decrease the Unsent_Count.
7. THE Kit SHALL keep the Unsent_Count at zero or above, and a duplicate confirmation of a Local_Change that is already confirmed SHALL NOT decrease the Unsent_Count.
8. WHEN the Kit receives changes made on another device, from the Sync_Server, the Update_Channel or any other Replica, THE Kit SHALL leave the Unsent_Count unchanged.
9. IF Connection_State leaves `online` before the Kit receives a Confirmation for every Unsent_Change that was sent, THEN THE Kit SHALL keep every unconfirmed change in the Unsent_Count and in the Local_Store, and THE Sync_Provider SHALL send those changes again the next time Connection_State becomes `online`, with each change applied to the Revenant_Doc only once.
10. IF saving a Local_Change to the Local_Store fails, THEN THE Kit SHALL keep the change in the Unsent_Count and notify the App through the Storage_Failure in the Sync_Status; the save is retried as specified in Requirement 4, criterion 10.

### Requirement 7: Sync status and Spirit Meter

**User Story:** As a field volunteer, I want one small indicator that shows whether I am connected and how much is waiting to send, so that sync never gets in the way of my work.

#### Acceptance Criteria

1. THE Kit SHALL publish a Sync_Status for each open Revenant_Doc containing the Connection_State (exactly one of offline, connecting or online), the Unsent_Count (a whole number from 0 upward giving the number of Local_Changes the Sync_Server has not yet confirmed), the time of the last confirmed sync (empty until the first confirmed sync), and the Storage_Failure (empty when IndexedDB storage is working).
2. WHEN any field of the Sync_Status changes, THE Kit SHALL notify every Sync_Status subscriber of that Revenant_Doc with the new Sync_Status within 1 second of the change.
3. WHEN the Spirit_Meter renders or receives a new Sync_Status, THE Spirit_Meter SHALL display, within 1 second, the Connection_State as a text label that is different for each of the three states, and the Unsent_Count of the Revenant_Doc passed to the Spirit_Meter as a number from 0 to 999, or as "999+" when the Unsent_Count is above 999.
4. THE Spirit_Meter SHALL expose the Connection_State, the Unsent_Count and the time of the last confirmed sync as text that screen readers can read, and the rendered Spirit_Meter SHALL produce zero axe violations in each of the three Connection_States.
5. THE Kit SHALL show sync progress only through the Sync_Status and the Spirit_Meter. In every Connection_State, every App edit control SHALL stay enabled and accept edits, which are saved to the local Revenant_Doc. No spinner, modal or overlay SHALL cover an App edit control, and the Spirit_Meter SHALL never take keyboard focus unless the user moves focus to it.
6. IF the Sync_Status reports a Storage_Failure, THEN THE Spirit_Meter SHALL show a storage-failure indicator, labelled in text separately from the Connection_State, that stays visible until the Storage_Failure clears, and the Spirit_Meter SHALL keep displaying the current Connection_State and Unsent_Count during that time.
7. WHEN the Connection_State changes, THE Spirit_Meter SHALL announce the new Connection_State to screen readers through a polite live region without moving keyboard focus, and SHALL make no announcement when only the Unsent_Count changes.
8. WHILE the user's system has reduced motion turned on, THE Spirit_Meter SHALL show every Connection_State without animation (for example, candle flicker or ghost movement) and SHALL convey the same Connection_State and Unsent_Count it shows when animation is on.

### Requirement 8: Kit boundary and update channel

**User Story:** As a developer, I want one import that hides the sync libraries, so that apps stay simple and a future séance transport can plug in.

#### Acceptance Criteria

1. THE Kit SHALL export defineDoc, the Schema Field types, the Revenant_Doc open and close functions, the Sync_Status subscription, the Spirit_Meter, and the Update_Channel from the `@revenant/kit` entry point.
2. THE Kit public type declarations reachable from the `@revenant/kit` entry point SHALL contain no import of, re-export of, or reference to any type from the CRDT, storage or WebSocket libraries.
3. THE package manifest of every App SHALL list `@revenant/kit` as a dependency and SHALL list none of the CRDT, storage or WebSocket libraries as a dependency or devDependency.
4. WHEN the App requests a State_Summary from the Update_Channel, THE Update_Channel SHALL return, as an encoded byte array, a State_Summary of the local Replica that records which updates the local Replica holds.
5. WHEN the Update_Channel is given a remote Replica's State_Summary, THE Update_Channel SHALL return, as an encoded byte array, exactly the updates the local Replica holds and that State_Summary does not record.
6. WHEN the Update_Channel is asked to export with no State_Summary, THE Update_Channel SHALL return, as an encoded byte array, the full state of the local Replica.
7. IF the Update_Channel is given a State_Summary that does not decode as a valid State_Summary, THEN THE Update_Channel SHALL throw an error indicating an invalid State_Summary and return no update bytes.
8. WHEN the Update_Channel receives an encoded update, THE Revenant_Doc SHALL apply the update with the same merge result as the same update received from the Sync_Provider, notify App subscribers synchronously, and save the result to the Local_Store within 1 second.
9. IF the Update_Channel receives a zero-length byte array or bytes that do not decode as a valid update, THEN THE Update_Channel SHALL throw an error indicating an invalid update and leave the Revenant_Doc Field values, the Local_Store contents and the Sync_Status unchanged.
10. FOR ALL Revenant_Docs, exporting the full state through the Update_Channel and applying the result to an empty Replica of the same Schema SHALL produce identical Field values (round-trip property).
11. FOR ALL pairs of Replicas A and B of the same Schema, exporting from A given B's State_Summary, applying the result to B, then exporting from B given A's State_Summary and applying the result to A SHALL leave A and B with identical Field values, and applying either export a second time SHALL leave the Field values unchanged (exchange property: complete and idempotent).

### Requirement 9: Verification with the chaos harness

**User Story:** As a developer, I want convergence proven by repeatable randomized tests, so that a sync bug is caught before a user loses an edit.

#### Acceptance Criteria

1. THE Kit SHALL provide a Chaos_Harness at `packages/kit/test/chaos.ts` that simulates between 2 and 8 Replicas and applies, in seed-determined order, each of these fault types: network partitions, reordered delivery of updates, duplicated delivery of the same update, and Replica reconnects after a partition.
2. THE Chaos_Harness SHALL accept a seed, a Replica count (2 to 8) and an operation count (1 to 500) as inputs, and SHALL return a pass or fail result that includes the seed used, so that the Kit property tests, revenant-mcp and Night Watch can call the same harness.
3. WHEN the Chaos_Harness runs twice with the same seed, Replica count and operation count, THE Chaos_Harness SHALL produce the same sequence of operations, the same delivery order, and the same pass or fail result on both runs.
4. THE Kit property tests SHALL run with a fixed seed written in the test file, and SHALL execute at least 100 generated cases per Merge_Policy on each run, so that every failure replays with the same inputs.
5. IF a property test fails, THEN THE Kit property tests SHALL report the failing seed and the shrunk counterexample in the test output, and SHALL exit with a non-zero code.
6. THE Kit test suite SHALL contain one regression test for each failing seed reported under criterion 5. Each regression test replays that seed through the Chaos_Harness, asserts convergence, and runs under `pnpm test --run`.
7. THE Kit property tests SHALL verify, for each Merge_Policy (`lww`, `counter`, `max`, `set`, `text`, `log`, `claim`), that after every partition heals and every pending update is delivered, all Replicas hold identical document state, whatever the delivery order and however many duplicate deliveries occurred.
8. THE Kit property tests SHALL verify the policy-specific rules under the Chaos_Harness: a `counter` field's final value equals the sum of all increments applied on every Replica; a `max` field never ends lower than the highest value written on any Replica; and a `claim` field ends with one winner, identical on every Replica, plus a Conflict_Record that names the claimant of every Concurrent_Claim.
9. THE Kit SHALL pass `pnpm typecheck && pnpm test --run` from the repository root with exit code 0 and zero failing tests.
10. THE Kit SHALL verify every IndexedDB behaviour in this spec (Requirement 4, criteria 1, 2, 3, 4, 5, 9, 10, 11 and 12, and Requirement 6, criteria 1, 4 and 10) with Playwright tests that run against the browser's real IndexedDB. Vitest unit and property tests SHALL use an in-memory Local_Store in place of IndexedDB, and the Kit SHALL add no IndexedDB emulation library such as `fake-indexeddb`.
