# Requirements Document

## Introduction

Lantern is app 1 of Revenant: an offline needs-and-supplies board for relief-camp volunteers and a coordinator. It lives in `apps/lantern` as a Vite + React installable PWA with one screen. The screen shows the `camp-7` needs board sorted by urgency, lets anyone change the quantity still needed, lets a volunteer say "I'll deliver this" (a claim, with a conflict card when two volunteers claim the same need offline), records deliveries in a delivery log, exports CSV, and shows the kit's Spirit Meter.

Lantern has no accounts. Every edit is made on the device, saved to IndexedDB by the kit, and shared later through the sync server or the kit's Update_Channel. Lantern imports only from `@revenant/kit` and declares its schema with `defineDoc` in `camp.doc.ts`.

### Kit constraints found while reading the public API

These shape the requirements. They are recorded here instead of planning kit changes (the kit is out of scope for this spec).

- **No caller-chosen record ids.** `collection(name).create()` always makes a random id. Two fresh devices that each create the 15 demo items would end with 30. Seed data must therefore arrive as one fixed, pre-built update applied through `doc.channel.applyUpdate`, which merges idempotently (Requirement 2).
- **No record deletion.** Needs cannot be removed. A need whose Needed_Quantity reaches 0 moves to a "Met" section instead.
- **No claim release.** Claims are permanent. A claim cannot be withdrawn, and a Conflict_Card stays visible for as long as the need is shown.
- **Urgency only rises.** `max` fields only accept `raise`. Urgency can be raised but never lowered; this is the intended local-first rule, not a defect.
- **Claimants are Device_Ids.** A `Claimant` carries `deviceId` and `at`, with no person name. Lantern stores volunteer names itself (Requirement 5) so the Conflict_Card can name people.
- **Counters have no floor.** Concurrent decrements can take a `counter` below 0. Lantern displays the surplus instead of hiding it (Requirement 4).
- **`ClaimValue` is not exported** from `@revenant/kit`. Lantern reads its shape through the inferred type of `useDocValues` and the exported `Claimant` and `ConflictRecord` types.
- **The chaos harness (`@revenant/kit/chaos`) runs a fixed kit fixture schema**, not an app schema. Lantern convergence tests therefore sync two or more Lantern documents through `doc.channel` (`exportUpdates` / `applyUpdate`) instead.
- **`openDoc` throws a `TypeError` on a `serverUrl` that is not `ws:` or `wss:`.** Lantern validates the configured URL before calling `openDoc`.

## Glossary

- **Lantern**: the app in `apps/lantern`, a Vite + React PWA built on `@revenant/kit`.
- **Kit**: the `@revenant/kit` package. Lantern uses only its public exports.
- **Camp_Doc**: the Revenant document for room `camp-7`, opened with `openDoc(campDoc, { roomId: 'camp-7', serverUrl? })`.
- **Camp_Schema**: the `defineDoc` definition exported from `apps/lantern/src/camp.doc.ts`.
- **Need**: one record in the `needs` collection of the Camp_Doc.
- **Needed_Quantity**: the `counter` field of a Need holding how many units are still needed. It changes only by `increment(n)`.
- **Urgency**: the `max` field of a Need, an integer level 0 (low), 1 (medium), 2 (high) or 3 (critical).
- **Courier_Claim**: the `claim` field of a Need, written by "I'll deliver this".
- **Claim_Winner**: the claimant the Kit reports as the winner of a Courier_Claim.
- **Conflict_Record**: the Kit's `ConflictRecord` for a Courier_Claim with two or more claimants.
- **Conflict_Card**: the visible panel Lantern renders on a Need whose Courier_Claim has a Conflict_Record.
- **Delivery_Log**: the root `log` field `deliveries` of the Camp_Doc. Each entry's value holds a Need id and a delivered quantity.
- **Volunteer_Log**: the root `log` field `volunteers` of the Camp_Doc. Each entry's value holds the display name a device chose.
- **Display_Name**: the name Lantern shows for a Device_Id (Requirement 5).
- **Device_Id**: the Kit's `doc.deviceId`, fixed per device.
- **Seed_Update**: the fixed, pre-built update bytes that carry the 15 demo Needs, shipped with Lantern.
- **Needs_Board**: the list of Needs on the screen.
- **Met_Section**: the part of the Needs_Board listing Needs whose Needed_Quantity is 0 or less.
- **Spirit_Meter**: the Kit's `SpiritMeter` component.
- **Sync_Url**: the optional build-time setting `VITE_SYNC_URL` naming the sync server.
- **CSV_Printer**: the Lantern module that turns rows of string cells into RFC 4180 CSV text.
- **CSV_Parser**: a test-only RFC 4180 parser used to check the CSV_Printer.
- **Board_Export**: the CSV file of the Needs_Board.
- **Log_Export**: the CSV file of the Delivery_Log.
- **App_Shell**: the HTML, scripts, styles and icons that vite-plugin-pwa precaches.

## Requirements

### Requirement 1: Camp schema with a merge policy on every field

**User Story:** As a developer, I want every Lantern field to declare its merge policy, so that no concurrent edit is lost to an accidental last-write-wins.

#### Acceptance Criteria

1. THE Camp_Schema SHALL be created with `defineDoc` in a file named `camp.doc.ts` under `apps/lantern/src`.
2. THE Camp_Schema SHALL declare a `needs` collection whose fields are `title` (`lww`, string), `unit` (`lww`, string), `needed` (`counter`), `urgency` (`max`, number, default 0) and `courier` (`claim`).
3. THE Camp_Schema SHALL declare the root fields `deliveries` (`log`) and `volunteers` (`log`), each with a type-guard validator for its entry value.
4. THE Camp_Schema SHALL accept as a `deliveries` entry value only an object with a non-empty string `needId` and a `quantity` that is a safe integer from 1 to 100000.
5. THE Camp_Schema SHALL accept as a `volunteers` entry value only an object with a `name` string of 1 to 40 characters after trimming.
6. THE Lantern source SHALL import Kit functionality only from `@revenant/kit`, `@revenant/kit/spirit-meter.css` and, in tests only, `@revenant/kit/chaos`.

### Requirement 2: Render from local first and seed the demo board

**User Story:** As a field volunteer, I want the board to appear from my phone's own copy, so that I can work with no network at all.

#### Acceptance Criteria

1. WHEN the Lantern page loads, THE Lantern SHALL open the Camp_Doc with room id `camp-7` and render the Needs_Board from `useDocValues` before any network activity.
2. WHILE the Camp_Doc is not ready, THE Lantern SHALL show the text "Opening this device's copy…" in the Needs_Board region and keep every edit control enabled.
3. WHEN the Camp_Doc becomes ready, THE Lantern SHALL apply the Seed_Update through `doc.channel.applyUpdate`.
4. THE Seed_Update SHALL contain 15 Needs with at least 2 Needs at each of the four Urgency levels.
5. FOR ALL numbers of devices from 1 to 5 and all numbers of Seed_Update applications per device from 1 to 4, after the devices exchange updates THE Camp_Doc on each device SHALL hold exactly 15 seeded Needs (idempotence property).
6. IF `doc.channel.applyUpdate` throws while applying the Seed_Update, THEN THE Lantern SHALL log the error to the console and keep the Needs_Board usable.
7. WHERE a Sync_Url is configured with a `ws:` or `wss:` scheme, THE Lantern SHALL pass the Sync_Url to `openDoc` as `serverUrl`.
8. IF the Sync_Url is missing or does not use a `ws:` or `wss:` scheme, THEN THE Lantern SHALL open the Camp_Doc without `serverUrl` and log one console warning when the Sync_Url is present but invalid.
9. THE Lantern SHALL create no WebSocket, `fetch` or other network request of its own for document data.

### Requirement 3: Needs board ordered by urgency

**User Story:** As a coordinator, I want the most urgent needs at the top, so that volunteers act on them first.

#### Acceptance Criteria

1. THE Needs_Board SHALL list every Need whose Needed_Quantity is greater than 0, ordered by Urgency from 3 to 0, then by title in Unicode code-unit order, then by Need id.
2. THE Needs_Board SHALL list every Need whose Needed_Quantity is 0 or less in the Met_Section, below the other Needs, in the same order.
3. FOR ALL sets of Needs, THE board ordering function SHALL return every input Need exactly once, and SHALL return the same order for any input order (permutation-invariance property).
4. THE Needs_Board SHALL show for each Need its title, Needed_Quantity, unit, Urgency label (low, medium, high or critical) and claim status.
5. THE Needs_Board SHALL show each Urgency level with a text label in addition to any colour.
6. WHEN a volunteer submits the add-need form with a title of 1 to 80 characters, a unit of 1 to 20 characters, a quantity that is a safe integer from 1 to 100000 and an Urgency level, THE Lantern SHALL create one Need with those values through `collection('needs').create`.
7. IF the add-need form is submitted with a value outside the limits in criterion 6, THEN THE Lantern SHALL create no Need and show a message next to the invalid input naming the limit.
8. WHEN a volunteer selects a higher Urgency level for a Need, THE Lantern SHALL call `urgency.raise` with that level.
9. THE Lantern SHALL offer for each Need only the Urgency levels above the Need's current Urgency.

### Requirement 4: Quantity edits by increments

**User Story:** As a volunteer, I want to adjust how many units are still needed, so that the board reflects the camp, even when two of us edit at once.

#### Acceptance Criteria

1. THE Lantern SHALL offer for each Need the quantity steps −5, −1, +1 and +5.
2. WHEN a volunteer activates a quantity step, THE Lantern SHALL call `needed.increment` with that step value.
3. THE Lantern SHALL change a Needed_Quantity only through `increment`, never by reading the value and writing a computed total.
4. WHILE the displayed Needed_Quantity of a Need is less than the size of a negative step, THE Lantern SHALL disable that negative step for that Need.
5. IF the Needed_Quantity of a Need is below 0, THEN THE Needs_Board SHALL show the Need's quantity as 0 with the text "over by N", where N is the absolute value of the Needed_Quantity.
6. FOR ALL sequences of quantity steps split across 2 to 5 Camp_Docs and exchanged in any order with duplicates, every Camp_Doc SHALL end with the same Needed_Quantity, equal to the seeded value plus the sum of every step (convergence property).

### Requirement 5: Volunteer display names

**User Story:** As a volunteer, I want claims and deliveries to show people's names, so that the team knows whom to talk to.

#### Acceptance Criteria

1. WHEN a volunteer saves a name of 1 to 40 characters after trimming, THE Lantern SHALL append `{ name }` with the trimmed name to the Volunteer_Log.
2. IF a volunteer saves a name that is empty or longer than 40 characters after trimming, THEN THE Lantern SHALL append nothing and show a message naming the 1 to 40 character limit.
3. THE Lantern SHALL resolve the Display_Name of a Device_Id as the name in the Volunteer_Log entry with that `by` value that has the greatest `at`, with ties broken by the greatest entry id.
4. IF the Volunteer_Log has no entry for a Device_Id, THEN THE Lantern SHALL use "Volunteer " followed by the first 4 characters of the Device_Id as the Display_Name.
5. FOR ALL Volunteer_Logs, THE Display_Name resolver SHALL return the same name for a Device_Id regardless of entry order (order-independence property).
6. THE Lantern SHALL show the current device's Display_Name in the screen header with a control to change the name.

### Requirement 6: "I'll deliver this" claims with a conflict card

**User Story:** As a volunteer, I want to claim a delivery and see clearly when someone else claimed it too, so that two people do not drive the same supplies across camp unaware of each other.

#### Acceptance Criteria

1. WHILE a Need's Courier_Claim has no Claim_Winner, THE Lantern SHALL show an "I'll deliver this" button on the Need.
2. WHEN a volunteer activates "I'll deliver this", THE Lantern SHALL call `courier.claim()` on the Need.
3. IF `courier.claim()` returns `already-claimed`, THEN THE Lantern SHALL show "Already claimed by" followed by the Claim_Winner's Display_Name on the Need.
4. WHILE a Need's Courier_Claim has a Claim_Winner, THE Lantern SHALL show "Claimed by" followed by the Claim_Winner's Display_Name and the claim time in the device's local clock.
5. WHILE a Need's Courier_Claim has a Conflict_Record, THE Lantern SHALL show a Conflict_Card on that Need.
6. THE Conflict_Card SHALL name every claimant in the Conflict_Record by Display_Name with the claim time, in the Conflict_Record's order, and mark the Claim_Winner.
7. THE Conflict_Card SHALL tell the other claimants to check with the Claim_Winner before delivering.
8. THE Lantern SHALL keep a Conflict_Card visible for as long as its Need is shown, in the Met_Section as well.
9. FOR ALL sets of concurrent claims made on 2 to 5 Camp_Docs and exchanged in any order with duplicates, every Camp_Doc SHALL show the same Claim_Winner and a Conflict_Card listing the same claimants (convergence property).
10. THE Conflict_Card SHALL be announced to assistive technology through a polite live region.

### Requirement 7: Delivery log

**User Story:** As a coordinator, I want a record of every delivery, so that I can see what arrived, who brought it and when.

#### Acceptance Criteria

1. WHEN a volunteer records a delivery of a quantity that is a safe integer from 1 to 100000 for a Need, THE Lantern SHALL, in one `doc.transact`, append `{ needId, quantity }` to the Delivery_Log and call `needed.increment` with the negated quantity.
2. IF a volunteer records a delivery with a quantity outside 1 to 100000, THEN THE Lantern SHALL change nothing and show a message naming the limit.
3. THE Lantern SHALL show the Delivery_Log newest first, ordered by `at` descending and then by entry id descending.
4. THE Lantern SHALL show for each Delivery_Log entry the local clock time, the Need title, the quantity with the Need's unit, and the Display_Name of the entry's `by` Device_Id.
5. IF a Delivery_Log entry names a Need id that the Camp_Doc does not hold, THEN THE Lantern SHALL show the entry with the text "Unknown need" in place of the title.
6. FOR ALL sets of deliveries recorded on 2 to 5 Camp_Docs and exchanged in any order with duplicates, every Camp_Doc SHALL hold every delivery exactly once (convergence property).

### Requirement 8: CSV export

**User Story:** As a coordinator, I want to export the board and the delivery log as CSV, so that I can hand a report to the camp office.

#### Acceptance Criteria

1. WHEN a volunteer activates "Export board CSV", THE Lantern SHALL download a Board_Export named `lantern-camp-7-board-<YYYYMMDD-HHmm>.csv` in the device's local clock time.
2. THE Board_Export SHALL have the header row `title,unit,urgency,needed,claimed_by,claim_conflict` and one row per Need in Needs_Board order, Met_Section rows last.
3. THE Board_Export SHALL put in `claim_conflict` the Display_Names of every claimant in the Conflict_Record separated by `; `, and an empty cell when the Need has no Conflict_Record.
4. WHEN a volunteer activates "Export delivery log CSV", THE Lantern SHALL download a Log_Export named `lantern-camp-7-deliveries-<YYYYMMDD-HHmm>.csv` with the header row `time,need,quantity,unit,delivered_by` and one row per Delivery_Log entry in Delivery_Log display order.
5. THE Lantern SHALL write each Delivery_Log `time` cell as an ISO 8601 UTC timestamp.
6. THE CSV_Printer SHALL quote a cell that contains a comma, a double quote, a carriage return or a line feed, double each inner double quote, and end every row with CRLF.
7. THE Lantern SHALL prefix with a single quote every cell value that starts with `=`, `+`, `-`, `@`, a tab or a carriage return before passing the cell to the CSV_Printer.
8. FOR ALL tables of string cells, parsing the CSV_Printer output with the CSV_Parser SHALL produce the original table (round-trip property).
9. THE Lantern SHALL build both exports from the local Camp_Doc with no network request.

### Requirement 9: Spirit Meter and unsent edits

**User Story:** As a volunteer, I want to see whether my edits have reached the others, so that I know when to find signal or flash a séance.

#### Acceptance Criteria

1. THE Lantern SHALL render the Spirit_Meter for the Camp_Doc in the screen header at all times and import `@revenant/kit/spirit-meter.css`.
2. THE Lantern SHALL take the unsent edit count only from the Kit's sync status and keep no count of its own.
3. WHILE the Camp_Doc's connection state is `offline` or `connecting`, THE Lantern SHALL keep every edit control enabled.
4. THE Lantern SHALL show no spinner, overlay or disabled state that depends on the connection state.

### Requirement 10: Installable offline PWA

**User Story:** As a field volunteer, I want to install Lantern and reopen it with no signal, so that the board is there when the network is not.

#### Acceptance Criteria

1. THE Lantern SHALL ship a web app manifest with the name "Lantern", a short name, a theme colour, `display: standalone` and icons of 192 and 512 pixels.
2. THE Lantern SHALL precache the App_Shell with vite-plugin-pwa.
3. WHEN the Lantern page is reloaded with no network after one online visit, THE Lantern SHALL load the App_Shell from the cache and render the Needs_Board from the Camp_Doc saved on the device.
4. WHEN a new App_Shell version is available, THE Lantern SHALL show a "Reload to update" notice and reload only after the volunteer activates the notice.

### Requirement 11: Accessible single screen

**User Story:** As a volunteer using a phone in poor light or with a screen reader, I want every control to be reachable and labelled, so that I can use Lantern under stress.

#### Acceptance Criteria

1. THE Lantern SHALL present the Needs_Board, add-need form, Delivery_Log, export buttons, name control and Spirit_Meter on one screen with no routing.
2. THE Lantern SHALL give every button and input an accessible name that includes the Need title when the control belongs to a Need.
3. THE Lantern SHALL render every interactive control with a touch target of at least 44 by 44 CSS pixels.
4. WHEN an automated axe check runs on the Lantern screen with seeded data, THE Lantern SHALL produce zero violations of serious or critical impact.
