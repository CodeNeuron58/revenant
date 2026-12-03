# Requirements Document

## Introduction

Exquisite Corpse is the second Revenant app, in `apps/exquisite-corpse`. It is a multiplayer surrealist drawing game built with Vite and React on `@revenant/kit`. Three players each draw one body part of a creature: the head, the torso or the legs. While drawing, a player sees only their own part plus the narrow neck-line strip at the bottom of the part above, so the parts line up at the seams. When all three parts are done, the app reveals the stitched creature.

The app has one screen and no accounts. It renders from the device's IndexedDB copy before any socket opens, keeps offline strokes on the device, and shows sync state in the Spirit Meter. A gallery of three finished creatures ships as committed seed bytes, so two fresh devices never create duplicate demo creatures.

Every field in the document declares a merge policy from `@revenant/kit`. Strokes are an append-only `log`, each part's done flag is a `max` boolean that never goes back down, each part slot is a `claim` with a visible conflict record, and the creature title is `lww` on purpose.

### Kit API facts this spec relies on

These facts come from the kit's public exports in `packages/kit/src/index.ts`. The kit is not changed by this feature.

- `defineDoc` accepts root `fields` and named `collections`. Collection records accept every policy, including `log`, `max` and `claim`, so per-part stroke logs inside a creature record need no kit change.
- `f.log(validate)` takes a type guard. A value that fails the guard is rejected by `append` before any transaction, and a stored entry that fails the guard is skipped on read.
- A read `log` value is an array of `LogEntry { id, at, by, value }`, where `by` is the appending device's Device_Id. Repeated entry ids are skipped on read.
- `f.max(false)` gives a boolean field with a `raise` operation only.
- A `claim` handle has `claim()`, `winner()` and `conflict()`. A claim made while this replica already shows a winner writes nothing and returns `already-claimed`. The winner is the claimant with the earliest `at`, then the smaller Device_Id, then the smaller claim id. There is no release operation.
- `collection.create(initial)` makes a device-made random id. `claim` fields take no initial value.
- `doc.channel.applyUpdate(bytes)` applies update bytes, and `doc.channel.exportUpdates()` returns the full state.
- `doc.syncStatus().unsentCount` is the count of local updates the sync server has not confirmed. `SpiritMeter`, `useSyncStatus` and `useDocValues` are exported.

### Constraints recorded for design

- In Node there is no IndexedDB, so the load fails at once and the in-memory document still works.
- Every `openDoc` in one Node process shares one Device_Id. Tests that need distinct stroke authors exercise the pure display functions on synthetic `LogEntry` arrays instead of real documents.
- Any property test that opens several real documents per case passes a 30 s timeout as the last numeric argument to `it()`. Vitest 4 rejects an options object in third position.
- `perfect-freehand` is on the tech-stack list but is not installed. A later task installs it with an exact version pin through corepack pnpm inside the repo.

## Glossary

- **Corpse_App**: the Exquisite Corpse web app in `apps/exquisite-corpse`.
- **Corpse_Schema**: the document definition exported from `corpse.doc.ts`, created with `defineDoc`.
- **Corpse_Doc**: the Revenant document opened from Corpse_Schema for the Corpse_Room.
- **Corpse_Room**: the fixed room id `corpse-gallery` that every Corpse_App device opens.
- **Creature**: one record in the `creatures` collection of the Corpse_Doc.
- **Part**: one of the three body parts of a Creature, named `head`, `torso` or `legs`, in that top-to-bottom order.
- **Part_Above**: for `torso`, the `head` Part; for `legs`, the `torso` Part. The `head` Part has no Part_Above.
- **Part_Canvas**: the coordinate space of one Part, 1000 units wide and 600 units tall, with y increasing downward.
- **Neck_Strip**: the bottom band of a Part_Canvas, from y = 540 to y = 600 inclusive (60 units tall).
- **Stroke_Value**: the value of one stroke log entry: an object with a `points` array and a `size` number, as bounded by Requirement 3.
- **Stroke_Guard**: the type guard `isStrokeValue` exported from `corpse.doc.ts` and passed to `f.log`.
- **Stroke_Log**: the `log` field of one Part in a Creature, holding that Part's strokes.
- **Done_Flag**: the `max` boolean field of one Part in a Creature.
- **Part_Claim**: the `claim` field of one Part in a Creature.
- **Part_Artist**: the winner of a Part_Claim, as returned by the kit.
- **Shown_Strokes**: the strokes the Corpse_App draws for a Part, as defined in Requirement 5.
- **Strip_Extractor**: the pure function that computes the Neck_Strip content of a Part from its Shown_Strokes.
- **Reveal**: the state of a Creature in which every Part's Done_Flag is `true`.
- **Gallery**: the list of Creatures in the Reveal state shown by the Corpse_App.
- **Display_Title**: the string the Corpse_App shows as a Creature's name: the `title` field when it is not the empty string, otherwise `Untitled creature ` followed by the first 6 characters of the Creature id.
- **Seed_Update**: the committed update bytes in `apps/exquisite-corpse/src/seed.ts` that hold the three Seed_Creatures.
- **Seed_Creature**: one of the three finished Creatures in the Seed_Update, listed by id in a fixed exported id list.
- **Conflict_Card**: the on-screen notice that names every claimant of a Part_Claim that has a kit conflict record.
- **Spirit_Meter**: the kit's `SpiritMeter` sync-status component.
- **Sync_Url**: the value of `VITE_SYNC_URL` at build time.
- **Local_Device**: the device running the Corpse_App, identified by the Corpse_Doc's `deviceId`.

## Requirements

### Requirement 1: Document schema and merge policies

**User Story:** As a developer, I want every Creature field to declare its merge policy, so that no edit is lost to accidental last-write-wins.

#### Acceptance Criteria

1. THE Corpse_Schema SHALL be defined with `defineDoc` in `apps/exquisite-corpse/src/corpse.doc.ts` with one collection named `creatures`.
2. THE Corpse_Schema SHALL declare, for each Part of a Creature, one Stroke_Log as `f.log(isStrokeValue)`, one Done_Flag as `f.max(false)` and one Part_Claim as `f.claim()`.
3. THE Corpse_Schema SHALL declare the Creature `title` field as `f.lww('')`, an intentional `lww` choice for a low-risk label.
4. THE Corpse_Schema SHALL declare each Creature field with exactly one of the policies `lww`, `counter`, `max`, `set`, `text`, `log` or `claim`.
5. THE Corpse_App SHALL import document, sync and UI APIs only from `@revenant/kit`, with no import of `yjs`, `y-indexeddb`, `y-websocket` or `y-protocols` in any file under `apps/exquisite-corpse`.

### Requirement 2: Local-first startup and sync

**User Story:** As a player with no network, I want the game to open from my device's copy, so that I can draw in airplane mode.

#### Acceptance Criteria

1. WHEN the Corpse_App starts, THE Corpse_App SHALL open the Corpse_Doc for the Corpse_Room once per page and render the screen from the local Corpse_Doc before any socket opens.
2. WHERE the Sync_Url is a valid `ws:` or `wss:` URL, THE Corpse_App SHALL pass the Sync_Url to `openDoc` as `serverUrl`.
3. IF the Sync_Url is set but is not a valid `ws:` or `wss:` URL, THEN THE Corpse_App SHALL log one console warning and open the Corpse_Doc with no `serverUrl`.
4. WHERE the Sync_Url is unset or empty, THE Corpse_App SHALL open the Corpse_Doc with no `serverUrl`.
5. THE Corpse_App SHALL render the Spirit_Meter for the Corpse_Doc on the screen at all times.
6. WHILE the Corpse_Doc has no network connection, THE Corpse_App SHALL accept claims, strokes, done marks and titles and keep each one in the Corpse_Doc on the Local_Device.
7. THE Corpse_App SHALL take the count of unsent edits shown to the player only from the Corpse_Doc's sync status `unsentCount`.
8. THE Corpse_App SHALL perform every edit without awaiting a network call, and SHALL show sync progress only through the Spirit_Meter.

### Requirement 3: Stroke validation

**User Story:** As a developer, I want every stroke checked by a type guard, so that a malformed or oversized stroke from any device never enters or breaks the drawing.

#### Acceptance Criteria

1. THE Stroke_Guard SHALL return `true` only for a plain object, meaning a non-array object whose prototype is `Object.prototype` or `null` (so arrays, class instances, `Date`, `Map` and similar objects are rejected), whose `points` is an array of 2 to 1000 points and whose `size` is an integer from 2 to 32 inclusive.
2. THE Stroke_Guard SHALL accept a point only when the point is an array of exactly three finite numbers `[x, y, pressure]` with x from 0 to 1000, y from 0 to 600 and pressure from 0 to 1, all inclusive.
3. IF a value does not meet criteria 3.1 and 3.2, THEN THE Stroke_Guard SHALL return `false` without throwing.
4. WHEN the player finishes a pen gesture, THE Corpse_App SHALL clamp each captured point to the Part_Canvas bounds, keep at most the first 1000 points, and append the resulting Stroke_Value to the Stroke_Log only when the Stroke_Guard accepts it.
5. IF a pen gesture yields fewer than 2 points, THEN THE Corpse_App SHALL discard the gesture without appending.
6. FOR ALL values, THE Stroke_Guard SHALL accept a value if and only if the value meets criteria 3.1 and 3.2 (property).

### Requirement 4: Creatures and Part claims

**User Story:** As a player, I want to pick a free body part of a creature, so that each of three players draws a different part.

#### Acceptance Criteria

1. WHEN the player chooses to start a new Creature, THE Corpse_App SHALL create one Creature record with a device-made id and an empty title.
2. WHEN the player edits a Creature title, THE Corpse_App SHALL set the `title` field to the entered text trimmed and cut to at most 60 characters.
3. WHILE a Part_Claim has no Part_Artist, the Part's Done_Flag is `false`, and the Local_Device is not the Part_Artist of another Part of the same Creature, THE Corpse_App SHALL offer a claim control for that Part, and SHALL offer no claim control for a Part whose Done_Flag is `true`.
4. WHEN the player activates a claim control, THE Corpse_App SHALL call the Part_Claim's `claim()` operation once.
5. IF `claim()` returns `already-claimed`, THEN THE Corpse_App SHALL show the existing Part_Artist for that Part and leave the Part unclaimed by the Local_Device.
6. WHEN a Part_Claim's `conflict()` returns a conflict record, THE Corpse_App SHALL show a Conflict_Card for that Part naming every claimant in the conflict record and marking which claimant won.
7. FOR ALL sets of concurrent claims on one Part delivered to several replicas in any order with duplicate deliveries, THE Corpse_Doc replicas SHALL report the same Part_Artist and the same conflict claimant list (property).

### Requirement 5: Drawing a Part

**User Story:** As the artist of a Part, I want to draw my part with pressure-shaped strokes, so that my drawing appears on every device without being lost.

#### Acceptance Criteria

1. WHILE the Local_Device is the Part_Artist of a Part and the Part's Done_Flag is `false`, THE Corpse_App SHALL accept pen gestures on that Part's Part_Canvas.
2. WHEN a pen gesture is accepted under criterion 5.1, THE Corpse_App SHALL call `append` on that Part's Stroke_Log exactly once with the gesture's Stroke_Value.
3. THE Corpse_App SHALL render each stroke as a filled outline computed by `perfect-freehand` from the Stroke_Value's points and size.
4. WHILE a Part has a Part_Artist, THE Corpse_App SHALL compute the Part's Shown_Strokes as the Stroke_Log entries whose `by` equals the Part_Artist's Device_Id, in Stroke_Log read order.
5. WHILE a Part has no Part_Artist, THE Corpse_App SHALL compute the Part's Shown_Strokes as every Stroke_Log entry, in Stroke_Log read order.
6. WHILE a Part has a conflict record, THE Conflict_Card SHALL state how many Stroke_Log entries by claimants other than the Part_Artist are kept on the device and not shown.
7. FOR ALL sets of stroke appends made on several replicas, WHEN the replicas exchange their update bytes in any order and receive some of the same bytes twice, THE Corpse_Doc replicas SHALL hold identical Stroke_Logs in which each appended stroke appears exactly once (property).
8. FOR ALL Stroke_Log entry arrays and Part_Artist values, THE Shown_Strokes function SHALL return a subsequence of the input that contains every entry by the Part_Artist and no entry by another device (property).

### Requirement 6: Neck_Strip view

**User Story:** As the artist of a torso or legs Part, I want to see only the bottom strip of the part above mine, so that my lines meet the neck without spoiling the surprise.

#### Acceptance Criteria

1. WHILE the player draws a `torso` or `legs` Part before the Reveal, THE Corpse_App SHALL show above the Part_Canvas the Strip_Extractor output for the Part_Above and no other content of any other Part.
2. WHILE the player draws the `head` Part before the Reveal, THE Corpse_App SHALL show no content of any other Part.
3. THE Strip_Extractor SHALL split each Shown_Strokes entry into maximal runs of consecutive points with y from 540 to 600 inclusive and translate every point in each run by y − 540, keeping x, pressure and the stroke's size.
4. WHEN the Part_Above's Stroke_Log changes on the Local_Device, THE Corpse_App SHALL update the shown Neck_Strip from the new Shown_Strokes of the Part_Above.
5. FOR ALL valid stroke arrays, THE Strip_Extractor output SHALL contain every input point with y from 540 to 600 exactly once, contain no point derived from an input point with y below 540, have every output y from 0 to 60, and keep the input order of points within each stroke (property).
6. FOR ALL valid stroke arrays whose points all have y below 540, THE Strip_Extractor SHALL return an empty result (property).

### Requirement 7: Done flags and the Reveal

**User Story:** As a player, I want the creature revealed only once all three parts are finished, so that nobody sees the whole creature early.

#### Acceptance Criteria

1. WHILE the Local_Device is the Part_Artist of a Part whose Done_Flag is `false` and whose Shown_Strokes hold at least one stroke, THE Corpse_App SHALL offer a "done" control for that Part.
2. WHEN the player activates the "done" control, THE Corpse_App SHALL call `raise(true)` on that Part's Done_Flag.
3. THE Corpse_App SHALL offer no operation that sets a Done_Flag back to `false`.
4. WHILE all three Done_Flags of a Creature are `true`, THE Corpse_App SHALL show the Creature in the Reveal state with the `head`, `torso` and `legs` Shown_Strokes stacked top to bottom on one 1000 × 1800 canvas, each Part offset by 600 units times its index.
5. WHILE at least one Done_Flag of a Creature is `false`, THE Corpse_App SHALL hide from every device the strokes of every Part other than the device's own Part and the Neck_Strip allowed by Requirement 6.
6. WHILE a Creature is not in the Reveal state, THE Corpse_App SHALL show for that Creature which Parts are done and which Parts are free, claimed or in progress.
7. FOR ALL sequences of `raise` calls and update deliveries in any order with duplicates, THE Done_Flag on every replica SHALL stay `true` once the replica has seen any `raise(true)` (property).
8. FOR ALL combinations of the three Done_Flags, THE reveal check SHALL return `true` if and only if all three Done_Flags are `true` (property).

### Requirement 8: Seeded Gallery

**User Story:** As a judge opening the app on a fresh device, I want a gallery of finished creatures to be there already, so that I see the reveal without drawing first.

#### Acceptance Criteria

1. THE Seed_Update SHALL hold exactly three Seed_Creatures, each with a non-empty title, at least one valid stroke in each Part's Stroke_Log, all three Done_Flags `true`, and no claim on any Part_Claim, so every Seed_Creature Part is done, has no Part_Artist, cannot be claimed under criterion 4.3, and shows every stroke under criterion 5.5.
2. THE Seed_Update SHALL be produced once by a build script that uses only public `@revenant/kit` APIs, and SHALL be committed together with the fixed list of the three Seed_Creature ids.
3. WHEN the Corpse_Doc becomes ready, THE Corpse_App SHALL apply the Seed_Update through `doc.channel.applyUpdate` from an `onReady` callback registered right after `openDoc`.
4. IF applying the Seed_Update throws, THEN THE Corpse_App SHALL log one console error and keep the screen usable.
5. THE Corpse_App SHALL list every Creature in the Reveal state in the Gallery, the three Seed_Creatures included.
6. FOR ALL counts of Seed_Update applications on one or more replicas that then exchange updates in any order, THE Corpse_Doc replicas SHALL hold exactly three Creatures with the Seed_Creature ids and identical Seed_Creature values (property).

### Requirement 9: Screen, app shell and accessibility

**User Story:** As a player on a phone, I want one clear screen that installs and works offline, so that I can play anywhere without a login.

#### Acceptance Criteria

1. THE Corpse_App SHALL present one screen with the Gallery, the list of Creatures not yet in the Reveal state, and the selected Creature's play area, with no login or account step.
2. THE Corpse_App SHALL be an installable PWA built with `vite-plugin-pwa` whose service worker precaches the app shell, so a reload with no network opens the screen.
3. THE Corpse_App SHALL keep every React hook call in `App` and render every other view as a hook-free component whose output depends only on its props.
4. THE Corpse_App SHALL give every interactive control an accessible name and a touch target of at least 44 × 44 CSS pixels.
5. WHEN the axe accessibility scan runs on the screen in Playwright, THE Corpse_App SHALL report zero violations of serious or critical impact.
6. WHEN two browser contexts edit the same Creature while offline and then reconnect to the same sync server, THE Corpse_App on both contexts SHALL show the same Stroke_Logs, Done_Flags and Part_Artists.
7. THE Corpse_App SHALL order the Gallery and the list of Creatures not yet in the Reveal state by Display_Title compared with the JavaScript `<` operator (UTF-16 code units, not `localeCompare`), and break ties by Creature id compared with `<`, so every replica shows the same order.
