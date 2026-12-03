# Implementation Plan: Lantern

## Overview

Build Lantern in `apps/lantern` as a Vite + React PWA on `@revenant/kit`. The pure view-model modules come first, each with its property tests folded into the same task. The React screen then wires them to kit handles. The PWA shell and the Playwright browser, offline and axe checks come last. Each task is done only when `pnpm typecheck && pnpm test --run` passes from the repo root. Property tests use fast-check with fixed seeds and at least 100 runs. They live in `*.props.test.ts` beside the code and are tagged `Feature: lantern, Property N: <text>`. Convergence properties sync 2 to 5 Camp_Docs through `doc.channel.exportUpdates` / `applyUpdate`. The kit is read-only for this spec. The only files outside `apps/lantern` that any task edits are the root `vitest.config.ts` and `.kiro/steering/tech.md`, both in task 1.

## Tasks

- [x] 1. Scaffold `apps/lantern`, record the new dependency, and add the import-surface check
  - Create `apps/lantern/package.json` (`@revenant/lantern`, private, `type: module`) with `@revenant/kit` as `workspace:*`. Pin these exact versions, copied from `packages/kit/package.json`: `react` 19.3.1, `react-dom` 19.3.1, `vite` 8.3.8, `vitest` 4.1.12, `fast-check` 4.11.0, `typescript` 5.9.3, `@types/react` 19.3.1, `@types/react-dom` 19.3.0.
  - Add `@vitejs/plugin-react` and `vite-plugin-pwa` as devDependencies, installed inside the repo only (no global install). Pin each to the exact version the install writes, with no `^` or `~`.
  - Add `@vitejs/plugin-react` to the tech-stack table in `.kiro/steering/tech.md` (it is approved but not yet listed). `vite-plugin-pwa` is already listed as the offline shell; do not add it again.
  - Add `typecheck` (`tsc --noEmit`), `test` and `test:props` scripts, a strict `tsconfig.json`, `index.html`, `src/main.tsx`, a placeholder `src/App.tsx`, `vite.config.ts` with the React plugin, and `vitest.config.ts`.
  - Extend the root `vitest.config.ts` following its existing pattern. That file checks `existsSync` and `readdirSync` on `packages/` and adds the `packages/*` glob to `projects` only when at least one subdirectory exists, because Vitest refuses to start when a projects glob matches nothing. Add the same check for `apps/` and add `apps/*` to `projects` only when that directory exists with a subdirectory. Keep `passWithNoTests: true`.
  - Write `src/import-surface.test.ts`. It scans every file under `apps/lantern/src` and fails on any import of `yjs`, `y-indexeddb`, `y-websocket` or `@y/*`, or of any `@revenant/kit` subpath other than `/spirit-meter.css` (and `/chaos` in test files only).
  - _Requirements: 1.6, 11.1_

- [ ] 2. Write the Camp_Schema and entry-value validators in `camp.doc.ts`
  - Create `apps/lantern/src/camp.doc.ts` with `defineDoc` and `f`. The `needs` collection has `title` and `unit` (`f.lww('')`), `needed` (`f.counter()`), `urgency` (`f.max(0)`) and `courier` (`f.claim()`). The root fields are `deliveries` and `volunteers` (`f.log(guard)`).
  - Export the `isDeliveryValue` and `isVolunteerValue` type guards so `validation.ts` can reuse them.
  - Unit tests in `camp.doc.test.ts` check that each field carries the declared policy.
  - Property tests in `camp.doc.props.test.ts`: **Property 1** (entry-value validators accept exactly the valid shapes).
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

- [ ] 3. Add the Seed_Update, Sync_Url resolution, and local-first document opening
  - Create `src/seed.ts`. It exports the committed `Seed_Update` bytes (for example a base64 constant decoded to a `Uint8Array`) and the committed list of its 15 record ids. The seed holds 15 needs with at least 2 at each urgency level 0 to 3. The bytes are produced one time with public kit APIs only, as design.md describes (open a fresh Camp_Doc, `create()` the 15 needs, export with `doc.channel.exportUpdates`), and the output is committed. No test runs that script, rebuilds the seed or compares bytes.
  - Create `src/sync-url.ts` with `resolveSyncUrl(raw)`. It returns `{ serverUrl?: string; warn: boolean }` and accepts only `ws:` / `wss:` URLs.
  - Create `src/camp-session.ts`. It reads `import.meta.env.VITE_SYNC_URL`, logs at most one `console.warn`, and calls `openDoc(campDoc, { roomId: 'camp-7', serverUrl? })` once. On `ready` it applies the seed through `doc.channel.applyUpdate` inside a try/catch that calls `console.error` on failure.
  - Seed timing: the kit starts its sync session in the `ready` microtask, before Lantern's `onReady` callback runs. Applying the seed in `onReady` is still early enough, because starting the session only begins an asynchronous connect and the socket opens later; the seed is then shared like any other local update. The kit is not changed to delay this.
  - Lantern never imports kit internals or `yjs` to read or write the seed.
  - Update `App.tsx` to render a bare needs list from `useDocValues`, showing "Opening this device's copy…" until the doc is ready.
  - Unit tests check: applying the committed seed bytes to a fresh Camp_Doc yields exactly 15 needs whose record ids equal the committed id list, with at least 2 needs at each urgency 0, 1, 2 and 3; the seed-applying function, given a doc whose `channel.applyUpdate` throws, calls `console.error` and does not rethrow; and the session passes `serverUrl` to `openDoc` only when the Sync_Url is valid.
  - Property tests: **Property 2** (Seed_Update idempotent across 1 to 5 devices and 1 to 4 applications each) and **Property 3** (Sync_Url resolution).
  - _Requirements: 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_

- [ ] 4. Build the board ordering, quantity, and validation modules
  - Create `src/board-order.ts` with `orderBoard`, which splits needs into active (`needed > 0`) and met sections, each sorted by urgency descending, then title by code unit, then id. Add `urgencyLabel` and `offeredUrgencies`.
  - Create `src/quantity.ts` with `quantityDisplay` ("over by N") and `stepEnabled` for the steps −5, −1, +1 and +5.
  - Create `src/validation.ts` with `validateNeed`, `validateName` and `validateDeliveryQuantity`. Each returns a result that carries the breached-limit message, and `validateName` and `validateDeliveryQuantity` reuse the guards from `camp.doc.ts`.
  - Property tests: **Property 4** (board ordering is a permutation ordered by urgency, title, id), **Property 5** (urgency labels and offered levels), **Property 6** (add-need validation), **Property 7** (quantity display and step enabling) and **Property 8** (quantity converges to seed plus the sum of steps across 2 to 5 Camp_Docs).
  - Property 8 performs each `increment` exactly once on its origin device and never calls it a second time expecting the repeat to be ignored. "Duplicates" means delivering the same update bytes to a replica more than once, in generated orders; Yjs applies them once.
  - _Requirements: 3.1, 3.2, 3.3, 3.5, 3.6, 3.7, 3.9, 4.1, 4.3, 4.4, 4.5, 4.6, 5.2, 7.2_

- [ ] 5. Build the volunteer-name and claim/conflict view-models
  - Create `src/volunteers.ts` with `resolveDisplayName(log, deviceId)`. It picks the latest `at` for that `by` with ties broken by the greatest id, and falls back to `"Volunteer " + deviceId.slice(0, 4)`.
  - Create `src/claims.ts` with `claimView`, which covers the unclaimed, claimed-by (name plus local time) and already-claimed states. Add `conflictCard`, which lists every claimant in record order with the winner marked and includes the "check with the winner before delivering" text.
  - Unit tests cover each claim state, including the `already-claimed` `ClaimResult` branch.
  - Property tests: **Property 9** (display-name resolution is order-independent), **Property 10** (Conflict_Card lists every claimant in record order with the winner marked) and **Property 11** (claims converge to one winner and one claimant set across 2 to 5 Camp_Docs).
  - Property 11 performs each `claim` exactly once on its origin device and never calls it a second time expecting the repeat to be ignored. "Duplicates" means delivering the same update bytes to a replica more than once, in generated orders; Yjs applies them once.
  - _Requirements: 5.3, 5.4, 5.5, 6.1, 6.3, 6.4, 6.6, 6.7, 6.9_

- [ ] 6. Build the delivery log view-model
  - Create `src/deliveries.ts` with `orderDeliveries` (by `at` descending, then id descending) and `deliveryRow`. Each row has local time, need title or "Unknown need", quantity with unit, and the deliverer's Display_Name.
  - Add `recordDelivery(doc, needId, quantity)`. It validates the quantity, then in one `doc.transact` appends `{ needId, quantity }` to `deliveries` and calls `needed.increment(-quantity)`. It changes nothing when validation fails.
  - Unit tests cover the "Unknown need" row, the transact wiring, and rejection of an invalid quantity.
  - Property tests: **Property 12** (delivery log ordering) and **Property 13** (deliveries converge with each delivery exactly once across 2 to 5 Camp_Docs).
  - Property 13 performs each `append` exactly once on its origin device and never calls it a second time expecting the repeat to be ignored. "Duplicates" means delivering the same update bytes to a replica more than once, in generated orders; Yjs applies them once.
  - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_

- [ ] 7. Build the CSV printer and export builders
  - Create `src/csv.ts` with `guardCell` (formula-injection prefix), `printCsv` (RFC 4180 quoting with CRLF row endings), `boardCsvRows` (header `title,unit,urgency,needed,claimed_by,claim_conflict`, rows in board order with met rows last, claimants joined by `; `), `logCsvRows` (header `time,need,quantity,unit,delivered_by`, ISO 8601 UTC time) and `exportFilename(kind, date)` (`lantern-camp-7-<board|deliveries>-<YYYYMMDD-HHmm>.csv` in local time).
  - Add a test-only RFC 4180 `CSV_Parser` in `src/csv-parser.test-util.ts`.
  - Unit tests cover the header rows, the `claim_conflict` cell, the ISO UTC time cell and the filename format.
  - Property tests: **Property 14** (CSV formula-injection guard) and **Property 15** (CSV print/parse round-trip).
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8_

- [ ] 8. Checkpoint: make sure all tests pass
  - Make sure `pnpm typecheck && pnpm test --run` passes, and ask the user if questions arise.

- [ ] 9. Wire the single React screen with the Spirit Meter
  - Build `App.tsx` as the only component that calls hooks (`useDocValues`, `useSyncStatus`). It passes plain props (view-models from tasks 4 to 7, status, and callbacks) to hook-free PascalCase view components (`Header`, `AddNeedForm`, `NeedCard`, `ConflictCard`, `MetSection`, `DeliveryLog`, `ExportButtons`).
  - Put the handle calls in plain functions that take the `RevenantDoc`: quantity step (`needed.increment(step)`), raise urgency (`urgency.raise`), claim (`courier.claim()`, branching on `ClaimResult`), add need (`collection('needs').create`), record delivery (`recordDelivery` from task 6) and save name (`volunteers.append`).
  - The header shows the device's Display_Name, a change-name control that appends to `volunteers`, and `<SpiritMeter doc={doc} />`. Import `@revenant/kit/spirit-meter.css`.
  - Each need card has a text urgency label, quantity steps, a raise-urgency select that offers only higher levels, "I'll deliver this", a record-delivery input, and a Conflict_Card in an `aria-live="polite"` region, which stays visible in the Met_Section.
  - The add-need form shows validation messages next to each input.
  - The export buttons build CSV from local state and download it through a `Blob` object URL, with no network request.
  - Every control's accessible name includes the need title where it belongs to a need. Controls are at least 44×44 CSS px. No control is disabled, overlaid or replaced by a spinner based on connection state, and the unsent count comes only from `useSyncStatus`.
  - Unit tests run in Node with no jsdom or other DOM. They call the hook-free views with props and walk the returned React element tree the way `packages/kit/src/spirit-meter/spirit-meter.test.ts` walks `SpiritMeterView`: expand nested function components by calling them, collect host elements in tree order with their props, and assert on element types, attributes (`aria-live`, `disabled`, accessible names) and concatenated child text. `App` itself is not rendered in unit tests.
  - Unit tests check: the not-ready view shows "Opening this device's copy…" and the ready view shows the board; the tree contains the Spirit_Meter; no edit control has `disabled` for each connection state passed as props; the unsent count shown comes from the status prop; accessible names include the need title; board rows show the expected content; and each handle function calls the right kit operation on a Camp_Doc and changes its values as expected.
  - Checks that need a real browser (first render from the local copy, no socket before `ready`, downloads with no network request) are in task 11.
  - _Requirements: 2.1, 2.2, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4.1, 4.2, 4.3, 5.1, 5.2, 5.6, 6.1, 6.2, 6.3, 6.4, 6.5, 6.8, 6.10, 7.1, 7.4, 8.1, 8.4, 9.1, 9.2, 9.3, 9.4, 11.1, 11.3_

- [ ] 10. Add the PWA manifest, precache and "Reload to update" notice
  - Configure `VitePWA` in `apps/lantern/vite.config.ts` with `registerType: 'prompt'`, a manifest (name "Lantern", short name, theme colour, `display: 'standalone'`, 192 and 512 px icons under `public/`) and Workbox precache of the App_Shell. Look up the current vite-plugin-pwa API in Context7.
  - Add `src/UpdateNotice.tsx`, which uses the plugin's register hook. It shows "Reload to update" when a new version is waiting and calls `updateServiceWorker(true)` only when the user activates it.
  - Unit tests check the manifest fields and precache settings from the exported PWA options as a config smoke test. The notice's real-browser behaviour is checked in task 11.
  - _Requirements: 10.1, 10.2, 10.4_

- [ ] 11. Add Playwright browser, offline-reload and axe checks
  - Add `apps/lantern/playwright.config.ts` and `apps/lantern/e2e/` specs that run against a `vite build` + `vite preview` of Lantern, following the kit's e2e pattern (`packages/kit/e2e/run.mjs`). Add a `test:e2e` script. Pin `@playwright/test` 1.65.2 and `@axe-core/playwright` 4.14.1, the kit's versions, installed inside the repo only.
  - Local-first spec: the first render comes from the device's local copy, and no WebSocket opens before the doc is `ready`.
  - Export spec: both export buttons trigger a CSV download and issue no network request.
  - Offline spec: visit once online, wait for the service worker, edit a need, set the context offline, reload, and check that the App_Shell loads and the board shows the edit from IndexedDB.
  - Update-notice spec: when a new service worker is waiting, "Reload to update" appears, and the page reloads only after the user activates it.
  - Axe spec: on the seeded screen, check zero serious or critical violations and that need-control names include the need title.
  - Keep the e2e specs out of the Vitest `projects` glob so `pnpm test --run` stays unit and property only.
  - _Requirements: 2.1, 2.2, 2.3, 2.9, 8.1, 8.9, 10.2, 10.3, 10.4, 11.2, 11.4_

- [ ] 12. Final checkpoint: make sure all tests pass
  - Make sure `pnpm typecheck && pnpm test --run` passes, and ask the user if questions arise.

## Notes

- Property tests are folded into the task that builds the code they cover, as requested. There are no separate optional test tasks.
- After each task passes its checks, commit only the files that task changed, with a one-sentence message (per tech steering). Never commit `private/` or `.env`.
- The kit (`packages/kit`) is not modified by any task. Task 1 edits the root `vitest.config.ts` so the app's tests run and `.kiro/steering/tech.md` to list `@vitejs/plugin-react`; these are the only files outside `apps/lantern` that any task edits.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2"] },
    { "id": 2, "tasks": ["3"] },
    { "id": 3, "tasks": ["4", "5"] },
    { "id": 4, "tasks": ["6"] },
    { "id": 5, "tasks": ["7"] },
    { "id": 6, "tasks": ["8"] },
    { "id": 7, "tasks": ["9"] },
    { "id": 8, "tasks": ["10"] },
    { "id": 9, "tasks": ["11"] },
    { "id": 10, "tasks": ["12"] }
  ]
}
```
