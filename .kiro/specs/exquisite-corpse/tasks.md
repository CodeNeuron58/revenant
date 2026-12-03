# Implementation Plan: Exquisite Corpse

## Overview

This plan builds `apps/exquisite-corpse` in eight steps that follow the module-to-task map in design.md. It starts with the package scaffold and PWA shell, then the schema and stroke guard, the pure drawing helpers, the screen model, the write functions and convergence, the session and committed seed, the hook-free views wired into `App`, and finally Playwright with the last checkpoint. Each property test from design.md sits in the task that builds the code it covers.

Rules for every task:

- A task is done only when `pnpm typecheck` and then `pnpm test --run` both pass from the repo root. Task 8 also needs `corepack pnpm --filter @revenant/exquisite-corpse test:e2e` to pass.
- PowerShell 5 does not support `&&`, and it turns stderr into errors when streams are merged. Run the commands one at a time and check each exit code.
- Use `corepack pnpm`. Install only inside the repo, never globally, with exact version pins (no `^` or `~`).
- Do not change `packages/kit` or `apps/lantern`, and import nothing from Lantern. Copy a Lantern pattern into this app when design.md says to.
- Imports come only from `@revenant/kit`, `@revenant/kit/spirit-meter.css`, `react`, `react-dom` and `perfect-freehand`. Test files may also import `@revenant/kit/chaos` and `fast-check`.
- Node facts: there is no IndexedDB, so the kit's load fails at once and the in-memory doc works. Every `openDoc` in one Node process shares one Device_Id. Use no fake-indexeddb and no localStorage stand-in. Tests that need distinct authors use synthetic `LogEntry` arrays on the pure functions.
- Every property test uses fast-check with a fixed `seed` (a distinct hex constant per property) and `numRuns` of 100 or more. Each one sits in a `describe` titled `Feature: exquisite-corpse, Property {n}: {title}` with a `**Validates: Requirements …**` comment. A failing seed's counterexample becomes a regression example in the matching `*.test.ts`.
- After a task passes, make one git commit with that task's files and a one-sentence message. Never commit `private/`, `.env` or anything that looks like a key, and do not push.

## Tasks

- [x] 1. Scaffold the package, PWA shell and import-surface test
  - Create `apps/exquisite-corpse/package.json` (`@revenant/exquisite-corpse`, private, `type: module`, MIT) with the scripts `dev`, `build`, `test`, `test:props`, `test:e2e` (`node e2e/run.mjs`) and `typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p e2e/tsconfig.json`), as design.md lists them.
  - Copy these exact versions from `apps/lantern/package.json`: `react`, `react-dom`, `vite`, `vitest`, `fast-check`, `typescript`, `@types/react`, `@types/react-dom`, `@types/node`, `@vitejs/plugin-react`, `vite-plugin-pwa`, `workbox-window`, `@playwright/test` and `@axe-core/playwright`. Add `@revenant/kit: workspace:*`.
  - Install `perfect-freehand` with `corepack pnpm --filter @revenant/exquisite-corpse add perfect-freehand --save-exact`, and keep the exact version the install writes. It is already on the tech-stack list, so leave `tech.md` unchanged unless the user approves a change. Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` in the shell for every install, and never run `playwright install`.
  - Add `tsconfig.json` (covers `src/` and `scripts/`), `e2e/tsconfig.json` (covers `e2e/` and `playwright.config.ts`, with an empty placeholder `e2e/env.ts` so the project is not empty), `vite.config.ts` (`react()`, `VitePWA(pwaOptions)`), and `vitest.config.ts` (project name `@revenant/exquisite-corpse`, Node environment, `src/**/*.test.ts`, `e2e/**` excluded). The root `vitest.config.ts` already adds `apps/*` when the folder has a subdirectory, so the root config needs no change.
  - Add `index.html` (`lang="en"`, title "Exquisite Corpse", theme-colour meta, `#root`), and a minimal `src/main.tsx` that renders a placeholder so `vite build` has an entry. Task 7 replaces the placeholder.
  - Write `public/icon-192.png` and `public/icon-512.png` once as solid-colour PNGs from a short Node script that uses `node:zlib`, with no new dependency. Delete the script afterwards.
  - Write `src/pwa-options.ts` as a plain object `satisfies Partial<VitePWAOptions>` (type-only import) with `registerType: 'prompt'`, `injectRegister: 'auto'`, the manifest, `workbox.globPatterns: ['**/*.{html,js,css,png}']` and `devOptions.enabled: false`. Confirm these keys against the installed `vite-plugin-pwa` types. `vite-plugin-pwa` needs `workbox-window` resolvable from the app if `virtual:pwa-register` is ever imported. Unit tests do not build, so run a real `corepack pnpm --filter @revenant/exquisite-corpse build` and confirm the service worker and manifest land in `dist/`.
  - Write `src/pwa-options.test.ts` for `registerType`, manifest name, icons, `display`, glob patterns and the dev service worker being off.
  - Write `src/import-surface.test.ts` with the same specifier regex as Lantern's test. It scans every source file under `apps/exquisite-corpse` except `node_modules/` and `dist/`, and fails on `yjs`, `y-indexeddb`, `y-websocket`, `y-protocols`, any `@y/*`, or any `@revenant/kit/*` subpath other than `/spirit-meter.css` (and `/chaos` in `*.test.ts`).
  - _Requirements: 1.5, 9.2_

- [ ] 2. Define the Corpse_Schema, stroke guard and Part helpers
  - Write `src/corpse.doc.ts` with the `Point` and `StrokeValue` types, the bound constants, `isStrokeValue`, and `corpseDoc` with one `creatures` collection holding `title: f.lww('')` (commented as an intentional `lww`) plus `{part}Strokes: f.log(isStrokeValue)`, `{part}Done: f.max(false)` and `{part}Artist: f.claim()` for head, torso and legs.
  - Confirm with a compile-time check that `StrokeValue` (a type alias with a mutable `Point` tuple) is assignable to the kit's `JsonValue`. If it is not, widen the stored type in this app as design.md describes: export `StoredStroke = { points: number[][]; size: number }`, type the log guard as `v is StoredStroke`, and add `toStrokeValue` to narrow entries on read. Do not change `packages/kit`.
  - `isStrokeValue` accepts only a plain object: a non-array object whose `Object.getPrototypeOf` is `Object.prototype` or `null`. It rejects arrays, class instances, `Date`, `Map` and every other non-plain object, then applies the field limits. It reads only through `typeof`, `Array.isArray`, `Object.getPrototypeOf` and indexed access on values it has already checked, so it never throws.
  - Write `src/parts.ts` with `PARTS`, `Part`, `PART_FIELDS`, `partAbove` and `partIndex`.
  - Write `src/corpse.doc.test.ts`: one collection named `creatures`, ten fields with the expected policies, `title` defaults to `''`, and each log spec's `validate` is `isStrokeValue`. Add examples for the bounds (1 and 1001 points, size 1, 33 and 8.5, a four-number point, `NaN`, `null`, an array) and for the prototype rule (a valid stroke made with `Object.create(null)` is accepted; the same fields on a class instance, a `Date`, a `Map` or an object with a custom prototype are rejected).
  - Write `src/corpse.doc.props.test.ts` for Property 1 (stroke guard accepts exactly the bounded plain-object strokes), with generators for null-prototype strokes and non-plain carriers, and `fc.anything()` to check it never throws.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 3.1, 3.2, 3.3, 3.6_

- [ ] 3. Build the pure drawing helpers: pointer, stroke path and Neck_Strip
  - Write `src/pointer.ts` with `RectLike`, `PointerSample`, `PointerEventLike`, `STROKE_SIZE = 8`, `sampleOf`, `toCanvasPoint`, `clampPoint` and `finishGesture`, following the rounding, default-pressure and null rules in design.md.
  - Before writing `src/stroke-path.ts`, read the installed type declarations in `node_modules/perfect-freehand` and confirm `getStroke` and its option names (`size`, `thinning`, `smoothing`, `streamline`, `simulatePressure`, `last`). Context7 is unavailable, so the installed types are the source of truth. Then write `FREEHAND_OPTIONS`, `outlineToPath` and `strokePath`.
  - Write `src/neck-strip.ts` with `NECK_TOP = 540`, `NECK_HEIGHT = 60`, `StripRun` and `extractNeckStrip`. It keeps band points only, splits them into maximal runs, translates y by −540, and never interpolates.
  - Write `src/stroke-path.test.ts` (an empty outline gives `''`, a two-point stroke gives a closed path) and `src/neck-strip.test.ts` (a stroke crossing the band twice gives two runs, a single in-band point gives a one-point run, y = 540 and y = 600 are kept, y = 539.9 is dropped).
  - Write `src/pointer.props.test.ts` for Property 2 (finished gestures are clamped, capped and guarded), `src/stroke-path.props.test.ts` for Property 6 (stroke paths are well formed) and `src/neck-strip.props.test.ts` for Property 7 (Neck_Strip holds exactly the translated band points).
  - _Requirements: 3.4, 3.5, 5.3, 6.3, 6.5, 6.6_

- [ ] 4. Build Shown_Strokes and the screen model
  - Write `src/shown-strokes.ts` with `shownStrokes` and `hiddenClaimantStrokes` as design.md defines them. Entries by devices that never claimed are neither shown nor counted.
  - Write `src/creature-model.ts` with `isRevealed`, `artistOf`, `partStatus`, `deviceLabel`, `normalizeTitle`, `displayTitle`, `partView`, `playView` and `buildScreen`, plus the `PartView`, `ConflictCardView`, `CreatureSummary`, `PlayView` and `ScreenModel` types. Add `compareCreatures`. It enforces the status, control, visibility, conflict, list-order and selection rules in design.md. No field offers a way to lower a Done_Flag.
  - `canClaim` is `false` for any Part whose Done_Flag is `true`, so seed Parts (done, unclaimed) are never claimable, and Shown_Strokes with no Part_Artist stays every entry.
  - Both lists sort by Display_Title (the exact `displayTitle(id, title)` string, including the `Untitled creature …` fallback) with JavaScript `<`, then by id with `<`. Do not use `localeCompare`.
  - Build all model tests from synthetic `FieldValues` and `LogEntry` arrays, with Device_Ids drawn from a small pool, because every real doc in one Node process shares one Device_Id.
  - Write `src/creature-model.test.ts`: the Neck_Strip changes after a stroke is added to the Part_Above, `deviceLabel` gives 'You' or 'Ghost xxxxxx', `displayTitle` falls back for an empty title, a done Part with no Part_Artist has `canClaim: false`, `'Zebra'` sorts before `'apple'`, an untitled Creature sorts by its fallback text, and `play` is `null` for an unknown id.
  - Write `src/shown-strokes.props.test.ts` for Property 5 (Shown_Strokes and the Conflict_Card partition a Stroke_Log).
  - Write `src/creature-model.props.test.ts` for Property 4 (title normalisation), Property 8 (status and controls follow the claim and done rules, including no claim on a done Part) and Property 9 (nothing is shown early, everything is shown at the Reveal, and both lists follow the `<` order).
  - _Requirements: 4.2, 4.3, 4.6, 5.1, 5.4, 5.5, 5.6, 5.8, 6.1, 6.2, 6.4, 7.1, 7.3, 7.4, 7.5, 7.6, 7.8, 8.5, 9.7_

- [ ] 5. Write the edit functions and prove convergence
  - Write `src/actions.ts` with `startCreature`, `saveTitle`, `claimPart` (returning `ClaimOutcome`), `appendStroke` and `markDone`. Each one takes the doc first, makes at most one kit write, never awaits, wraps the kit call in `try/catch` with one `console.error`, and returns `false` or `{ kind: 'missing' }` for a record that is not on this replica. `appendStroke` checks `isStrokeValue` before calling `append`. No function lowers a Done_Flag.
  - Define `CorpseSchema` and `CorpseRevenantDoc` in this task if `actions.ts` needs them before task 6. Put them where task 6's `corpse-session.ts` can re-export them, so there is one definition.
  - Write `src/actions.test.ts` against a real Node doc opened with no `serverUrl`: `startCreature` makes a record with title `''`, `saveTitle` stores the normalised title, `claimPart` calls `claim` once and a second claim returns `already-claimed` with the winner, `appendStroke` appends once and writes nothing for an invalid stroke, `markDone` raises to `true`, `actions.ts` exports nothing that lowers a Done_Flag, and every function returns synchronously.
  - Write `src/convergence.props.test.ts` for Property 10 (Part claims converge), Property 11 (Stroke_Logs converge with each stroke once) and Property 12 (Done_Flags never fall back). Open real docs with no `serverUrl`, await `ready`, exchange bytes through `doc.channel.exportUpdates()` and `doc.channel.applyUpdate()`, and close every doc in `finally`.
  - In each of these three properties, one replica creates the shared Creature with `startCreature`, and that replica's update bytes are applied to every other replica before any isolated claim, append or raise. Only then do the replicas edit while isolated.
  - A duplicate means passing the same update bytes to `applyUpdate` twice. Never call `append`, `claim` or `raise` twice to make a duplicate.
  - These tests open several real documents per case, so pass `30_000` as the last numeric argument of `it()`. Vitest 4 rejects an options object in third position.
  - _Requirements: 2.6, 2.8, 4.1, 4.4, 4.5, 4.7, 5.2, 5.7, 7.2, 7.3, 7.7_

- [ ] 6. Add the Sync_Url check, the session and the committed seed
  - Write `src/sync-url.ts` with `resolveSyncUrl` as a copy of Lantern's module, because apps never import from each other.
  - Write `src/corpse-session.ts` with `CORPSE_ROOM_ID = 'corpse-gallery'`, `CorpseSchema`, `CorpseRevenantDoc`, `CorpseSessionDeps`, `applySeed`, `openCorpseSession` and the page singleton `corpseSession`. `openCorpseSession` logs one `console.warn` for an invalid Sync_Url, calls `open` once, and registers `doc.onReady(() => applySeed(doc))` on the next line.
  - Write `scripts/build-seed.ts` exporting `buildSeed()`, using only public `@revenant/kit` APIs. It makes three titled Creatures with three to five procedurally drawn, guard-checked strokes per Part, rounded to one decimal. In each Creature, at least one head stroke and one torso stroke reach into the 540–600 band, and torso and legs strokes start near y = 0 at matching x. It raises all nine Done_Flags, makes no claims, exports `channel.exportUpdates()`, closes the doc and writes `src/seed.ts`.
  - Run `buildSeed()` exactly once through Vitest, because Node cannot run the kit's extensionless `.ts` imports directly. Put the throwaway runner outside `src/` as `scripts/seed-gen.run.ts` (no `.test.ts` suffix) with a throwaway `scripts/seed-gen.vitest.config.ts` whose `include` names only that file, and run it by explicit path: `corepack pnpm --filter @revenant/exquisite-corpse exec vitest run --config scripts/seed-gen.vitest.config.ts scripts/seed-gen.run.ts`. The app's `include: ['src/**/*.test.ts']` never picks it up. Delete both throwaway files before running `pnpm typecheck` and `pnpm test --run`, and never commit them. Commit `src/seed.ts` (base64 `SEED_UPDATE` decoded with `atob`, frozen `SEED_CREATURE_IDS`, and a header comment saying never regenerate). Tests never rebuild the bytes.
  - Write `src/corpse-session.test.ts` with a fake `open`: it opens once with the room id, passes `serverUrl` only when valid, logs one warning for an invalid value, registers `onReady` right after `open` and applies the seed, and when `applyUpdate` throws it logs one error and `applySeed` returns `false`.
  - Write `src/seed.test.ts`: applying `SEED_UPDATE` to a fresh doc gives exactly the three `SEED_CREATURE_IDS`, each with a non-empty title, at least one guard-valid stroke per Part, all Done_Flags `true` and no claims, all three appear in `buildScreen(...).gallery`, and every seed Part has `canClaim: false` and shows every log entry.
  - Write `src/sync-url.props.test.ts` for Property 3 (Sync_Url resolution) and `src/seed.props.test.ts` for Property 13 (the seed is idempotent). The seed property opens real docs, so pass `30_000` as the last numeric argument of `it()`, and make duplicates by repeating byte deliveries.
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 4.3, 5.5, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_

- [ ] 7. Build the hook-free views and wire them into App
  - Write `src/touch-target.ts` and the hook-free views `Screen.tsx`, `Gallery.tsx`, `CreatureList.tsx`, `PlayArea.tsx`, `PartCanvas.tsx`, `CreatureCanvas.tsx`, `StrokePaths.tsx` and `ConflictCard.tsx` with the props and output in design.md's views table. Every view's output depends only on its props.
  - Write `src/App.tsx` as the only hook caller. It uses `corpseSession()`, `useDocValues`, `ready` from `doc.onReady` in an effect, and state for `selectedId`, `titleDraft`, `notes` and the current gesture. It calls `buildScreen` and passes `<SpiritMeter doc={doc} />` as a prop. Pen down starts a gesture only when `canDraw`, move adds `toCanvasPoint(sample)`, up calls `finishGesture` then `appendStroke`, and cancel clears the gesture with no write. It maps `claimPart` outcomes to the notes in design.md, shows no unsent count of its own, and awaits nothing.
  - Replace the placeholder `src/main.tsx`: import `@revenant/kit/spirit-meter.css` and `./styles.css`, and render `<App />` with `createRoot`. Write `src/styles.css`.
  - Write `src/tree-walk.test-util.ts` as a copy of Lantern's walker that keeps the `SpiritMeter` element as a leaf. Use no jsdom.
  - Write `src/views.test.ts`, calling views as plain functions outside React, which throws if a view calls a hook. Check that the Spirit Meter leaf appears in every screen state, there is no login control and no app-made unsent count, every `button` and `input` has an accessible name and the `TOUCH_TARGET` style, the claim, done and title controls appear only under the model's flags, `ConflictCard` lists claimants with "(won)" and the hidden text, `CreatureCanvas` has `viewBox="0 0 1000 1800"` with Part offsets 0, 600 and 1200, and `PartCanvas` attaches pointer handlers only when `canDraw` and shows the Neck_Strip `svg` only when `neckStrip` is non-null.
  - Run `corepack pnpm --filter @revenant/exquisite-corpse build` again and confirm it succeeds with the real `App`.
  - _Requirements: 2.5, 2.6, 2.7, 2.8, 4.5, 4.6, 5.1, 5.6, 7.4, 9.1, 9.3, 9.4_

- [ ] 8. Add the Playwright tests and run the final checkpoint
  - Fill in `e2e/env.ts` with `PREVIEW_HOST = '127.0.0.1'`, `PREVIEW_PORT = 41733`, `SYNC_SERVER_PORT = 41734`, `PREVIEW_URL` and `SYNC_URL`. Ports 41730 to 41732 belong to the kit and Lantern.
  - Write `e2e/run.mjs` as a copy of Lantern's launcher with its own message text. It requires `chromium-1255` in `playwright-core/.local-browsers`, sets `PLAYWRIGHT_BROWSERS_PATH` to that folder and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, drops `--run`, and never downloads or runs `playwright install`.
  - Write `playwright.config.ts` with one worker, no retries, one Chromium project and two `webServer` entries. The first is the stock `y-websocket-server` bin. Anchor `createRequire` at `packages/kit/package.json`, get the manifest path with `.resolve('@y/websocket-server/package.json')`, read it with `readFileSync` and `JSON.parse`, and derive the bin path from its `bin` field relative to that manifest's folder. Never call `require('@y/…')` or import the package. Run it with `HOST=127.0.0.1` and `PORT=41734`, and `YPERSISTENCE` and `CALLBACK_URL` deleted from `process.env`. The second is `vite build && vite preview --host 127.0.0.1 --port 41733 --strictPort` with `VITE_SYNC_URL=ws://127.0.0.1:41734`. Confirm that Playwright merges `webServer.env` with `process.env`.
  - Write `e2e/helpers.ts` with `openApp`, `waitForServiceWorkerControl`, `startCreature` (a unique title per test), `claim`, `drawStroke` and `meterState`.
  - Write `e2e/axe.spec.ts`: on the seeded screen with a claimed Part and one stroke, there are zero serious or critical violations.
  - Write `e2e/offline.spec.ts`: a stroke survives a reload served by the service worker while offline, and the three seed figures still show.
  - Write `e2e/two-browser.spec.ts` following design.md's seven steps. Read the head winner from the page instead of assuming it, and finish by comparing every `path` `d` attribute in the revealed `CreatureCanvas` across contexts A, B and C.
  - Final checkpoint: `pnpm typecheck`, `pnpm test --run`, `pnpm test:props --run` and `corepack pnpm --filter @revenant/exquisite-corpse test:e2e` all pass, run one at a time in PowerShell. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 2.1, 2.6, 4.6, 5.6, 9.2, 9.5, 9.6_

## Notes

- Each task has one checkbox. Its tests and property tests are part of the task, not optional extras.
- The property numbers in this plan refer to the Correctness Properties in design.md. Every property from 1 to 13 is assigned to exactly one task.
- Tasks run in order because each one builds on the modules before it and adds to the same package manifest and test run.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2"] },
    { "id": 2, "tasks": ["3"] },
    { "id": 3, "tasks": ["4"] },
    { "id": 4, "tasks": ["5"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["7"] },
    { "id": 7, "tasks": ["8"] }
  ]
}
```
