# Design Document: Exquisite Corpse

## Overview

Exquisite Corpse is the second Revenant app, in `apps/exquisite-corpse`. It is a one-screen Vite + React PWA on `@revenant/kit`. Three players each claim and draw one Part (`head`, `torso`, `legs`) of a Creature. While a Creature is not revealed, a device sees only the Part it is the artist of, plus the Neck_Strip of the Part_Above. When all three Done_Flags are `true`, every device shows the stitched 1000 × 1800 creature.

The design copies the patterns Lantern already proved, without importing anything from Lantern:

- Committed Seed_Update bytes plus a fixed id list, built once by a script that uses only public kit APIs.
- A session module that resolves `VITE_SYNC_URL`, opens the doc once per page, and applies the seed in an `onReady` callback registered right after `openDoc`.
- `App` is the only component that calls hooks. Every other view is hook-free and gets plain props, so unit tests walk the returned element tree in Node with no jsdom, and treat the kit's `SpiritMeter` element as a leaf.
- Edits are plain write functions that take the doc.
- The VitePWA options are a plain object tested directly.
- Playwright runs through an `e2e/run.mjs` launcher that points `PLAYWRIGHT_BROWSERS_PATH` at the `chromium-1255` build already inside `playwright-core/.local-browsers`, with one Chromium project and one worker.

The drawing surface is split so that everything except the DOM wiring is a pure function: pointer samples become Part_Canvas points in `pointer.ts`, perfect-freehand output becomes an SVG path string in `stroke-path.ts`, and the Neck_Strip is computed in `neck-strip.ts`. The canvas view only maps props to SVG elements.

### Key decisions

| Decision | Choice | Why |
|---|---|---|
| Per-part fields | Nine flat record fields (`headStrokes`, `headDone`, `headArtist`, …) plus `title` | The kit's collection records take every policy, so no kit change is needed. Flat names keep each field's policy visible in one place. |
| Which strokes are drawn | Shown_Strokes = entries by the Part_Artist when there is one, else every entry | Confirmed by the user. Losers' strokes stay in the log and are counted on the Conflict_Card. Seed Creatures have no claims, so all their strokes show. |
| Claiming a done Part | Not allowed: `canClaim` is `false` whenever the Done_Flag is `true` | Directed by the user. Seed Parts are done and unclaimed, so nobody can claim them and every seed stroke stays visible. |
| Done after a lost claim | A `raise(true)` from either claimant stands | `max` never goes back down. Confirmed by the user. |
| List order | Display_Title compared with `<` (UTF-16 code units), then id with `<` | Directed by the user. `localeCompare` depends on the browser's locale data, so two devices could order the same Creatures differently. |
| Neck_Strip | Band points only, split into maximal runs, never interpolated | Requirement 6.5 forbids any point derived from a point above the band. |
| Stroke size | One fixed size, 8 | Requirement 3 bounds size but asks for no size picker (YAGNI). The seed may use other sizes. |
| Service worker update | `registerType: 'prompt'` with the auto-injected register script and no update UI | A new version waits until every tab closes, so an in-progress gesture is never lost to an automatic reload. Keeps every hook in `App`. |
| Sync server in e2e | The stock `@y/websocket-server` bin, resolved through the kit's own dependency | Same command and env as the kit's `playwright.config.ts`. The app adds no dependency on `@y/*` and imports no `@y/*` module. |
| e2e ports | Preview 41733, sync server 41734 | 41730 and 41731 belong to the kit's e2e, 41732 to Lantern's. |

### Research findings

- **Kit public API** (`packages/kit/src/index.ts`, `define-doc.ts`, `doc-engine.ts`, `policies.ts`): `f.log(guard)` types entries as `LogEntry<T>` with `{ id, at, by, value }`. `f.max(false)` widens to a boolean field with `raise`. A claim handle's `claim()` returns `{ ok: true, claimant } | { ok: false, reason: 'already-claimed', winner } | { ok: false, reason: 'invalid-data' }`. A read claim value is `{ winner: Claimant | null, conflict: ConflictRecord | null }`, where `ConflictRecord.claimants` is sorted and `winner === claimants[0]`. A handle call throws `UnknownFieldError` or `PolicyOperationError` before any transaction, and a bad argument throws next. Field names must be non-empty and contain no `/` or `.`.
- **Kit sync** (`sync/backoff.ts`, `sync/ws-transport.ts`): reconnect delays are 500 ms × 2ⁿ capped at 30 s, and the transport also reconnects on the browser `online` event. Playwright's `context.setOffline(false)` fires that event, so a reconnect in the e2e test does not wait for the backoff. Spirit Meter labels are `Online`, `Connecting` and `Offline`.
- **Kit e2e sync server** (`packages/kit/playwright.config.ts`, `e2e/env.ts`): a `webServer` entry runs `node <bin of @y/websocket-server y-websocket-server>` with env `HOST=127.0.0.1`, `PORT=<port>`, and deletes `YPERSISTENCE` and `CALLBACK_URL` from `process.env`, so rooms live in memory and every run starts empty. The bin path is read from the package manifest through `createRequire`.
- **Lantern e2e** (`apps/lantern/e2e/run.mjs`, `playwright.config.ts`): the launcher resolves `@playwright/test → playwright → playwright-core`, checks `.local-browsers/chromium-1255` exists, never downloads, and sets `PLAYWRIGHT_BROWSERS_PATH` and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`. The web server runs `vite build && vite preview --strictPort`, so the real service worker is tested.
- **Vitest projects**: the root `vitest.config.ts` adds `apps/*` as projects, so the new app joins `pnpm test --run` with its own `vitest.config.ts` (Node environment, `src/**/*.test.ts`, `e2e/**` excluded).
- **perfect-freehand**: not installed and not read from the network. Its well-known API is `getStroke(points, options) → number[][]`, where `points` are `[x, y, pressure]` arrays and `options` include `size`, `thinning`, `smoothing`, `streamline`, `simulatePressure` and `last`. The result is the outline polygon of the stroke. The implementing task installs it with an exact version pin through corepack pnpm inside the repo, then confirms these names against the installed type declarations in `node_modules/perfect-freehand` before writing `stroke-path.ts`.

## Architecture

```mermaid
flowchart TD
  subgraph Browser["Corpse_App (one page)"]
    main[main.tsx] --> App
    App -->|hooks: useDocValues, useState, onReady| session[corpse-session.ts]
    session -->|openDoc once, onReady → applySeed| kit[(@revenant/kit RevenantDoc)]
    session --> syncurl[sync-url.ts]
    session --> seed[seed.ts SEED_UPDATE]
    App -->|values, deviceId| model[creature-model.ts]
    model --> shown[shown-strokes.ts]
    model --> strip[neck-strip.ts]
    App -->|pointer samples| pointer[pointer.ts]
    App -->|write functions| actions[actions.ts]
    actions --> kit
    App -->|plain props| Screen[Screen and hook-free views]
    Screen --> paths[stroke-path.ts]
    paths --> pf[perfect-freehand getStroke]
    Screen --> meter[kit SpiritMeter]
  end
  kit <-->|IndexedDB| idb[(y-indexeddb via kit)]
  kit <-.->|wss, only when Sync_Url valid| server[(stock @y/websocket-server)]
```

Data flow for one stroke:

1. `PartCanvas` receives pointer events and calls `onPenDown`, `onPenMove` and `onPenUp` with a `PointerSample` built by `sampleOf(event)`.
2. `App` keeps the gesture's raw points in state and converts each sample with `toCanvasPoint`.
3. On pen up, `App` calls `finishGesture(points, STROKE_SIZE)`. A non-null result goes to `appendStroke(doc, creatureId, part, value)`, which calls `append` once.
4. The kit writes to IndexedDB and, when online, shares the update. `useDocValues` re-renders `App`, `buildScreen` recomputes the screen model, and every view re-renders from props.

No edit awaits anything. Sync progress shows only in the Spirit Meter.

## Components and Interfaces

All paths are under `apps/exquisite-corpse/`. Imports come only from `@revenant/kit`, `@revenant/kit/spirit-meter.css`, `react`, `react-dom`, `perfect-freehand`, and (in `*.test.ts` only) `@revenant/kit/chaos` and `fast-check`.

### Package scaffold

- `package.json`: name `@revenant/exquisite-corpse`, scripts `dev`, `build`, `test`, `test:props`, `test:e2e` (`node e2e/run.mjs`), `typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p e2e/tsconfig.json`). Dependencies `@revenant/kit: workspace:*`, `react 19.3.1`, `react-dom 19.3.1`, `perfect-freehand` (exact pin chosen at install). Dev dependencies are the same versions Lantern pins: `@axe-core/playwright 4.14.1`, `@playwright/test 1.65.2`, `@types/node 22.20.5`, `@types/react 19.3.1`, `@types/react-dom 19.3.0`, `@vitejs/plugin-react 6.3.1`, `fast-check 4.11.0`, `typescript 5.9.3`, `vite 8.3.8`, `vite-plugin-pwa 2.0.0`, `vitest 4.1.12`, `workbox-window 7.4.1`.
- `tsconfig.json` covers `src/` and `scripts/`; `e2e/tsconfig.json` covers `e2e/` and `playwright.config.ts`.
- `vite.config.ts`: `plugins: [react(), VitePWA(pwaOptions)]`.
- `vitest.config.ts`: project name `@revenant/exquisite-corpse`, environment `node`, include `src/**/*.test.ts`, exclude `e2e/**`.
- `index.html` (`lang="en"`, title "Exquisite Corpse", theme colour meta), `public/icon-192.png`, `public/icon-512.png`. The icons are solid-colour PNGs written once by a short Node script using `node:zlib`, with no new dependency.
- `src/pwa-options.ts`: plain object `satisfies Partial<VitePWAOptions>` (type-only import): `registerType: 'prompt'`, `injectRegister: 'auto'`, manifest (name and short name "Exquisite Corpse", `display: 'standalone'`, both icons), `workbox.globPatterns: ['**/*.{html,js,css,png}']`, `devOptions.enabled: false`. The task confirms these keys against the installed `vite-plugin-pwa` types.
- `src/import-surface.test.ts`: scans every source file under `apps/exquisite-corpse` except `node_modules/` and `dist/` (so `src/`, `scripts/`, `e2e/` and the config files) and fails on `yjs`, `y-indexeddb`, `y-websocket`, `y-protocols`, any `@y/*`, or any `@revenant/kit/*` subpath other than `/spirit-meter.css` (and `/chaos` in `*.test.ts`). It uses the same specifier regex as Lantern's test. `playwright.config.ts` resolves the sync server's manifest path as a string through `createRequire(...).resolve`, which is not an import and does not match.

### `src/corpse.doc.ts` — schema and stroke guard

```ts
export type Point = [x: number, y: number, pressure: number];
export type StrokeValue = { points: Point[]; size: number };

export const PART_WIDTH = 1000;
export const PART_HEIGHT = 600;
export const MIN_POINTS = 2;
export const MAX_POINTS = 1000;
export const MIN_SIZE = 2;
export const MAX_SIZE = 32;

export function isStrokeValue(v: unknown): v is StrokeValue;

export const corpseDoc = defineDoc({
  name: 'corpse',
  collections: {
    creatures: {
      fields: {
        title: f.lww(''),                       // lww on purpose: a low-risk label
        headStrokes: f.log(isStrokeValue),
        headDone: f.max(false),
        headArtist: f.claim(),
        torsoStrokes: f.log(isStrokeValue),
        torsoDone: f.max(false),
        torsoArtist: f.claim(),
        legsStrokes: f.log(isStrokeValue),
        legsDone: f.max(false),
        legsArtist: f.claim(),
      },
    },
  },
});
export type CorpseDoc = typeof corpseDoc;
```

`isStrokeValue` returns `true` only for a plain object: `typeof v === 'object'`, `v !== null`, `!Array.isArray(v)`, and `Object.getPrototypeOf(v)` is `Object.prototype` or `null`. Arrays, class instances, `Date`, `Map`, `Set`, typed arrays and boxed primitives are rejected by that prototype check. The plain object's `points` must be an array of length 2 to 1000 and its `size` an integer from 2 to 32. Each point must be an array of length exactly 3 whose items are finite numbers with `0 ≤ x ≤ 1000`, `0 ≤ y ≤ 600`, `0 ≤ pressure ≤ 1`. Extra keys on the stroke object are allowed. It never throws: it reads only through `typeof`, `Array.isArray`, `Object.getPrototypeOf` and indexed access on values it has already checked are arrays or plain objects.

**JsonValue fit.** `f.log` requires `T extends JsonValue`. `StrokeValue` is a type alias (not an interface) with a mutable `Point` tuple, so it should be assignable to the kit's `JsonValue` (`packages/kit/src/define-doc.ts`); the task confirms this with a compile-time check. If it is not assignable, the app widens the stored type and leaves the kit unchanged: `corpse.doc.ts` exports `StoredStroke = { points: number[][]; size: number }` (JSON-compatible), the log is declared with a guard typed `(v: unknown) => v is StoredStroke` that runs the same checks, and a `toStrokeValue(s: StoredStroke): StrokeValue` helper narrows each entry on read, relying on the guard having already checked every point's length and range. The rest of the app keeps using `StrokeValue`.

### `src/parts.ts` — Part names and field keys

```ts
export const PARTS = ['head', 'torso', 'legs'] as const;
export type Part = (typeof PARTS)[number];
export const PART_FIELDS: Readonly<Record<Part, { strokes: 'headStrokes' | 'torsoStrokes' | 'legsStrokes'; done: …; artist: … }>>;
export function partAbove(part: Part): Part | null;   // torso → head, legs → torso, head → null
export function partIndex(part: Part): 0 | 1 | 2;
```

### `src/pointer.ts` — pointer samples to points and strokes

```ts
export interface RectLike { left: number; top: number; width: number; height: number }
export interface PointerSample { clientX: number; clientY: number; pressure: number; rect: RectLike }
export interface PointerEventLike {
  clientX: number; clientY: number; pressure: number;
  currentTarget: { getBoundingClientRect(): RectLike };
}

export const STROKE_SIZE = 8;

export function sampleOf(e: PointerEventLike): PointerSample;
export function toCanvasPoint(s: PointerSample): Point | null;
export function clampPoint(p: Point): Point;
export function finishGesture(points: readonly Point[], size: number): StrokeValue | null;
```

- `toCanvasPoint` returns `null` when the rect's width or height is not a positive finite number, or when `clientX` or `clientY` is not finite. Otherwise `x = (clientX − left) / width × 1000`, `y = (clientY − top) / height × 600`, rounded to one decimal. Pressure is kept when it is finite and in `[0, 1]`, otherwise it is 0.5 (mouse and unknown devices), rounded to two decimals.
- `clampPoint` clamps x to `[0, 1000]`, y to `[0, 600]` and pressure to `[0, 1]`.
- `finishGesture` keeps the first 1000 points, clamps each, and returns `null` when fewer than 2 remain or when `isStrokeValue` rejects the result (for example a non-finite number). Otherwise it returns `{ points, size }`.

The view builds a `PointerSample` with `sampleOf(event)` inside its inline handler and calls `event.currentTarget.setPointerCapture(event.pointerId)` on pen down. Those two DOM calls are the only untested lines; the rest of the path is pure.

### `src/stroke-path.ts` — perfect-freehand outline to SVG path

```ts
export const FREEHAND_OPTIONS: { thinning: 0.5; smoothing: 0.5; streamline: 0.5; simulatePressure: false; last: true };
export function outlineToPath(outline: readonly (readonly number[])[]): string;
export function strokePath(points: readonly Point[], size: number): string;
```

- `strokePath` calls `getStroke(points, { ...FREEHAND_OPTIONS, size })` and passes the outline to `outlineToPath`. `simulatePressure` is `false` because every point carries a recorded pressure.
- `outlineToPath` returns `''` for an empty outline. Otherwise it builds the standard closed quadratic path: `M x0 y0 Q x0 y0 m0x m0y` then `Q xi yi mix miy` for each following point, where `mi` is the midpoint of point `i` and point `i + 1` (wrapping to point 0), ending with `Z`. Numbers are written with `toFixed(2)`. Points with a non-finite coordinate are skipped.

### `src/neck-strip.ts` — Strip_Extractor

```ts
export const NECK_TOP = 540;        // band is 540 ≤ y ≤ 600
export const NECK_HEIGHT = 60;
export interface StripRun { points: Point[]; size: number }
export function extractNeckStrip(strokes: readonly { points: readonly Point[]; size: number }[]): StripRun[];
```

For each stroke in order, it walks the points and starts a new run at every in-band point that follows an out-of-band point (or the start), and closes the run at the next out-of-band point (or the end). Each kept point becomes `[x, y − 540, pressure]`. Runs keep the stroke's size. A run may hold one point; perfect-freehand draws it as a dot. No point is interpolated.

### `src/shown-strokes.ts` — Shown_Strokes and hidden count

```ts
export function shownStrokes<T>(entries: readonly LogEntry<T>[], artist: string | null): LogEntry<T>[];
export function hiddenClaimantStrokes<T>(entries: readonly LogEntry<T>[], conflict: ConflictRecord | null): number;
```

- `shownStrokes(entries, null)` returns every entry in read order. With an artist Device_Id it returns the entries whose `by` equals it, in read order.
- `hiddenClaimantStrokes` returns 0 for `null`. Otherwise it counts entries whose `by` is the Device_Id of some claimant in `conflict.claimants` and is not `conflict.winner.deviceId`. Entries by devices that never claimed are neither shown nor counted.

These are pure functions tested on synthetic `LogEntry` arrays, because every `openDoc` in one Node process shares one Device_Id.

### `src/creature-model.ts` — screen model

Pure functions from `FieldValues` of the Corpse_Doc and the Local_Device id to plain view data. `App` calls `buildScreen` on every render.

```ts
export type CreatureValues = /* RecordValues of the creatures collection */;
export type PartStatus = 'free' | 'claimed' | 'in-progress' | 'done';

export function isRevealed(c: CreatureValues): boolean;              // headDone && torsoDone && legsDone
export function artistOf(c: CreatureValues, part: Part): string | null;   // winner?.deviceId ?? null
export function partStatus(c: CreatureValues, part: Part): PartStatus;
export function deviceLabel(deviceId: string, local: string): string;    // 'You' or 'Ghost ' + first 6 chars
export function normalizeTitle(raw: string): string;
export function displayTitle(id: string, title: string): string;        // Display_Title: title, or 'Untitled creature ' + first 6 chars of id when title is ''
export function compareCreatures(a: { id: string; title: string }, b: { id: string; title: string }): -1 | 0 | 1;  // by title (already the Display_Title) with <, then id with <

export interface PartView {
  part: Part;
  status: PartStatus;
  artistLabel: string | null;
  artistId: string | null;
  canClaim: boolean;
  canDraw: boolean;
  canDone: boolean;
  strokes: StrokeValue[] | null;      // null = hidden from this device
  neckStrip: StripRun[] | null;       // non-null only for an own torso/legs Part before the Reveal
  strokeCount: number;                // Shown_Strokes length; shown even when strokes are hidden
  conflict: ConflictCardView | null;
}
export interface ConflictCardView {
  part: Part;
  claimants: { id: string; label: string; won: boolean }[];
  hiddenCount: number;
  hiddenText: string;   // e.g. '2 strokes by other claimants are kept on this device and not shown.'
}
export interface CreatureSummary { id: string; title: string /* Display_Title */; revealed: boolean; parts: Record<Part, PartStatus> }
export interface PlayView {
  id: string; title: string; revealed: boolean;
  parts: PartView[];                                   // head, torso, legs order
  reveal: Record<Part, StrokeValue[]> | null;          // non-null only when revealed
}
export interface ScreenModel { gallery: (CreatureSummary & { reveal: Record<Part, StrokeValue[]> })[]; inProgress: CreatureSummary[]; play: PlayView | null }

export function partView(c: CreatureValues, part: Part, local: string): PartView;
export function playView(id: string, c: CreatureValues, local: string): PlayView;
export function buildScreen(values: FieldValues<CorpseSchema>, local: string, selectedId: string | null): ScreenModel;
```

Rules the model enforces:

- **Status** (7.6): `done` when the Done_Flag is `true`; else `free` when there is no Part_Artist; else `in-progress` when Shown_Strokes is non-empty; else `claimed`.
- **Controls** (4.3, 5.1, 7.1, 7.3): `canClaim` when the Part has no Part_Artist, its Done_Flag is `false`, and the Local_Device is not the Part_Artist of another Part of the Creature. A done Part is never claimable, so the Seed_Creatures' Parts (done, no claims) offer no claim control and keep showing every stroke, because Shown_Strokes with no Part_Artist is every entry. `canDraw` when the Local_Device is the Part_Artist and the Done_Flag is `false`. `canDone` when `canDraw` holds and Shown_Strokes is non-empty. No field, handler or view offers a way to lower a Done_Flag.
- **Visibility** (6.1, 6.2, 7.4, 7.5): when the Creature is revealed, every Part's `strokes` is its Shown_Strokes values. Before the Reveal, `strokes` is non-null only for Parts whose Part_Artist is the Local_Device. `neckStrip` is `extractNeckStrip(Shown_Strokes of partAbove)` only for such a Part when it is `torso` or `legs` and not revealed; it is `null` for `head` and for every Part the Local_Device does not own. `strokeCount` reveals only a number, never content.
- **Conflict** (4.6, 5.6): `conflict` is non-null when the kit's claim value has a conflict record. Claimant labels come from `deviceLabel`; `won` marks the winner; `hiddenCount` comes from `hiddenClaimantStrokes`.
- **Lists** (8.5, 9.1, 9.7): `gallery` lists every revealed Creature, Seed_Creatures included. `inProgress` lists the rest. Both sort with `compareCreatures`: first the Display_Title (the exact string `displayTitle(id, title)` returns and the list shows, including the `Untitled creature …` fallback), compared with JavaScript `<` on UTF-16 code units; on equal Display_Titles, the id compared with `<`. `localeCompare` is not used, so the order does not depend on the browser's locale and every replica shows the same order.
- **Selection**: `play` is `null` when `selectedId` is `null` or names no Creature on this replica.
- **Title** (4.2): `normalizeTitle(raw)` trims, keeps the first 60 code points (`Array.from`), then trims the end again so a cut never leaves trailing whitespace.

### `src/actions.ts` — write functions

Each takes the doc first, performs at most one kit write, never awaits, and never throws to the caller.

```ts
export function startCreature(doc: CorpseRevenantDoc): string;                       // collection('creatures').create({ title: '' }).id
export function saveTitle(doc, id: string, raw: string): boolean;                     // fields.title.set(normalizeTitle(raw))
export type ClaimOutcome = { kind: 'claimed' } | { kind: 'already-claimed'; winner: Claimant } | { kind: 'invalid-data' } | { kind: 'missing' };
export function claimPart(doc, id: string, part: Part): ClaimOutcome;                 // fields[artist].claim() once
export function appendStroke(doc, id: string, part: Part, value: StrokeValue): boolean; // guard check, then fields[strokes].append(value) once
export function markDone(doc, id: string, part: Part): boolean;                       // fields[done].raise(true)
```

`missing` means the record is not on this replica (`collection.get(id)` is `undefined`). Each function wraps the kit call in `try/catch` and logs one `console.error` on an unexpected throw, returning `false` or `{ kind: 'missing' }`. `appendStroke` checks `isStrokeValue` first, so the kit's own guard rejection never fires in normal use.

`App` turns a `claimPart` result into a per-Part note: `already-claimed` → "Already claimed by {label}." (4.5), `invalid-data` → "This part's claim data is damaged on this device.".

### `src/sync-url.ts`, `src/corpse-session.ts`, `src/seed.ts`, `scripts/build-seed.ts`

- `sync-url.ts`: `resolveSyncUrl(raw) → { serverUrl?: string; warn: boolean }`, the same check `openDoc` makes (`new URL(raw)` parses and its protocol is `ws:` or `wss:`). It is a copy of Lantern's module, because apps never import from each other.
- `corpse-session.ts`:

  ```ts
  export const CORPSE_ROOM_ID = 'corpse-gallery';
  export type CorpseSchema = CorpseDoc extends DocDefinition<infer S> ? S : never;
  export type CorpseRevenantDoc = RevenantDoc<CorpseSchema>;
  export interface CorpseSessionDeps { syncUrl?: string | undefined; open?: (def: CorpseDoc, opts: OpenOptions) => CorpseRevenantDoc }
  export function applySeed(doc: Pick<CorpseRevenantDoc, 'channel'>): boolean;   // try applyUpdate(SEED_UPDATE); catch → one console.error, false
  export function openCorpseSession(deps?: CorpseSessionDeps): CorpseRevenantDoc;
  export function corpseSession(): CorpseRevenantDoc;                          // page singleton
  ```

  `openCorpseSession` resolves the Sync_Url (default `import.meta.env.VITE_SYNC_URL`), logs one `console.warn` when `warn` is true, calls `open(corpseDoc, { roomId, serverUrl? })` once, then registers `doc.onReady(() => applySeed(doc))` on the next line.
- `seed.ts`: generated. `SEED_UPDATE: Uint8Array` (base64 decoded with `atob`) and `SEED_CREATURE_IDS: readonly string[]` (three ids, frozen). A header comment says it must never be regenerated.
- `scripts/build-seed.ts`: exports `buildSeed()`. It opens `corpseDoc` with no `serverUrl` (in Node the IndexedDB load fails at once and the in-memory doc works), creates three Creatures with titles (for example "Moth Bishop", "Teapot Hydra", "Velvet Stilt-Walker"), appends three to five procedurally drawn strokes per Part (circles, arcs and polylines from fixed parameters, rounded to one decimal, each checked with `isStrokeValue`), raises all nine Done_Flags, makes no claims, exports `channel.exportUpdates()`, closes the doc and writes `src/seed.ts`. In each Creature, at least one head stroke and one torso stroke reach into the 540–600 band, and the torso and legs strokes start near y = 0 at matching x positions, so the seams meet at the Reveal. Because the seed makes no claims and every Part is done, no device can claim a seed Part and every seed stroke stays in Shown_Strokes.
- **Running the seed script once.** Node cannot run the kit's extensionless `.ts` imports directly, so the task runs `buildSeed()` once through Vitest from a throwaway runner that lives outside `src/`: `scripts/seed-gen.run.ts`, which calls `buildSeed()` inside one `it()`, plus a throwaway `scripts/seed-gen.vitest.config.ts` whose `include` names only that file. The task runs it by explicit path, `corepack pnpm --filter @revenant/exquisite-corpse exec vitest run --config scripts/seed-gen.vitest.config.ts scripts/seed-gen.run.ts`. The runner does not end in `.test.ts` and is outside `src/`, so the app's `vitest.config.ts` (`include: ['src/**/*.test.ts']`) and the root projects list never pick it up. Both throwaway files are deleted before `pnpm typecheck` and `pnpm test --run` run, and are never committed. `scripts/build-seed.ts` stays and is committed.

### Views (hook-free)

| File | Props (plain data and callbacks) | Renders |
|---|---|---|
| `Screen.tsx` | `{ ready, spiritMeter: ReactNode, model: ScreenModel, play: PlayHandlers & PlayDrafts, onStart, onSelect }` | `header` with `h1` "Exquisite Corpse" and the Spirit Meter; `main` with `Gallery`, `CreatureList`, `PlayArea`. Before `ready` it adds "Reading this device's copy…". |
| `Gallery.tsx` | `{ items }` | `section` "Gallery" with one `figure` per revealed Creature: `CreatureCanvas` and a `figcaption` title. |
| `CreatureList.tsx` | `{ items, selectedId, onSelect, onStart }` | "Start a new creature" button and one button per in-progress Creature with its title and Part statuses as text (for example "head: done, torso: in progress, legs: free"). |
| `PlayArea.tsx` | `{ view: PlayView | null, titleDraft, notes, draft, handlers }` | Title input with label and "Save title" button; per Part a row (`data-part`, `data-status`, `data-done`, `data-artist-id`) with status, artist label, "Claim {part}" button when `canClaim`, note, `ConflictCard`, and `PartCanvas` when `strokes` is non-null; "Done with {part}" button when `canDone`. When revealed, `CreatureCanvas` instead of the Part canvases. |
| `PartCanvas.tsx` | `{ part, strokes, neckStrip, draft: Point[] | null, canDraw, onPenDown, onPenMove, onPenUp }` | Neck_Strip `svg` (`viewBox="0 0 1000 60"`, `aria-label`) above the Part `svg` (`viewBox="0 0 1000 600"`, `role="img"`, `aria-label`, `touch-action: none`, `data-stroke-count`). Pointer handlers only when `canDraw`. |
| `CreatureCanvas.tsx` | `{ title, reveal: Record<Part, StrokeValue[]> }` | One `svg` with `viewBox="0 0 1000 1800"`, a `g` per Part with `transform="translate(0 {600 × index})"`. |
| `StrokePaths.tsx` | `{ strokes: { points, size }[] }` | One `path` per stroke with `d={strokePath(points, size)}`. |
| `ConflictCard.tsx` | `{ card: ConflictCardView | null }` | `null`, or a `section` with `role="status"` listing every claimant label, "(won)" on the winner, and `hiddenText`. |
| `touch-target.ts` | – | `TOUCH_TARGET = { minWidth: 44, minHeight: 44 }`, applied to every button and input. |

### `src/App.tsx` and `src/main.tsx`

`App` is the only hook caller. It gets `doc = corpseSession()`, `values = useDocValues(doc)`, `ready` (state set from `doc.onReady` in an effect), and state for `selectedId`, `titleDraft`, `notes: Partial<Record<Part, string>>`, and the current gesture `{ part, points: Point[] } | null`. It calls `buildScreen(values, doc.deviceId, selectedId)` and passes `<SpiritMeter doc={doc} />` as a prop. Pen handlers: down starts a gesture when the Part's `canDraw` holds, move appends `toCanvasPoint(sample)` when non-null, up calls `finishGesture` and `appendStroke`, then clears the gesture. A pointer cancel clears the gesture without appending. `App` shows no unsent count of its own; the Spirit Meter shows the kit's `unsentCount` (2.7).

`main.tsx` imports `@revenant/kit/spirit-meter.css` and `./styles.css`, and renders `<App />` into `#root` with `createRoot`. The register script is injected by `vite-plugin-pwa`.

### Playwright e2e

- `e2e/env.ts`: `PREVIEW_HOST = '127.0.0.1'`, `PREVIEW_PORT = 41733`, `SYNC_SERVER_PORT = 41734`, `PREVIEW_URL`, `SYNC_URL = 'ws://127.0.0.1:41734'`.
- `e2e/run.mjs`: copy of Lantern's launcher with the message text changed: requires `chromium-1255` in `playwright-core/.local-browsers`, sets `PLAYWRIGHT_BROWSERS_PATH` to that folder and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, drops `--run`, and never downloads.
- `playwright.config.ts`: `workers: 1`, `fullyParallel: false`, `retries: 0`, one `chromium` project (`devices['Desktop Chrome']`), `baseURL: PREVIEW_URL`. Two `webServer` entries:
  1. Sync server: `node <bin>`. The config builds `const kitRequire = createRequire(resolve(appDir, '../../packages/kit/package.json'))`, gets the manifest path with `kitRequire.resolve('@y/websocket-server/package.json')`, reads that file with `readFileSync` and `JSON.parse`, and sets `<bin>` to `resolve(dirname(manifestPath), manifest.bin['y-websocket-server'])` (or `manifest.bin` when it is a string). It never calls `require('@y/…')` or imports the package, so nothing `@y/*` is loaded into the config and the import-surface regex (which matches `require(`, not `.resolve(`) does not flag it. The package is the kit's existing dev dependency (pinned 0.1.1). Env `HOST=127.0.0.1`, `PORT=41734`; `YPERSISTENCE` and `CALLBACK_URL` are deleted from `process.env`; `port: 41734`; `reuseExistingServer: false`. Rooms live in memory and each run starts empty.
  2. App: `vite build && vite preview --host 127.0.0.1 --port 41733 --strictPort`, with env `VITE_SYNC_URL=ws://127.0.0.1:41734`, `url: PREVIEW_URL`, `reuseExistingServer: false`, `timeout: 180_000`.

  The task confirms that Playwright merges `webServer.env` with `process.env` (the kit's config already relies on `node` being found on `PATH` with only `HOST` and `PORT` given).
- `e2e/helpers.ts`: `openApp(page)`, `waitForServiceWorkerControl(page)`, `startCreature(page, title)` (unique title per test), `claim(page, part)`, `drawStroke(page, part, from, to)` (mouse down, several moves, up over the Part `svg` bounding box), `meterState(page)` reading the Spirit Meter label.
- `e2e/axe.spec.ts` (9.5): seeded gallery plus a selected Creature with a claimed Part and one stroke; `AxeBuilder` result filtered to `serious` and `critical` must be empty.
- `e2e/offline.spec.ts` (9.2, 2.6): online visit, wait for service worker control, start a Creature, claim head, draw a stroke, wait 1 s for the IndexedDB write, `setOffline(true)`, reload, and expect the heading, the Gallery's three seed figures and the head canvas `data-stroke-count="1"`.
- `e2e/two-browser.spec.ts` (9.6, 4.6, 5.6): see Testing Strategy.

## Data Models

### Corpse_Doc

| Path | Policy | Value read by `values()` | Written by |
|---|---|---|---|
| `creatures[id].title` | `lww('')` | `string` | `startCreature` (initial `''`), `saveTitle` |
| `creatures[id].{part}Strokes` | `log(isStrokeValue)` | `LogEntry<StrokeValue>[]` in kit read order, bad and repeated entries skipped | `appendStroke`, seed |
| `creatures[id].{part}Done` | `max(false)` | `boolean` | `markDone`, seed |
| `creatures[id].{part}Artist` | `claim()` | `{ winner: Claimant \| null; conflict: ConflictRecord \| null }` | `claimPart` |

`{part}` is `head`, `torso` or `legs`. There are no root fields. Record ids are made on the device by `collection.create`.

### StrokeValue

```ts
{ points: [x, y, pressure][]; size: number }
// 2 ≤ points.length ≤ 1000; 0 ≤ x ≤ 1000; 0 ≤ y ≤ 600; 0 ≤ pressure ≤ 1; size integer 2..32
```

Coordinates are in Part_Canvas units with y downward. App-made strokes have size 8 and coordinates rounded to one decimal, which keeps each update small (about 15 bytes per point in the log's JSON).

### StripRun

`{ points: [x, y − 540, pressure][]; size }`, 1 or more points, y from 0 to 60. Derived on every render, never stored.

### Seed_Update

Three Creatures, each with a non-empty title, 3 to 5 strokes per Part, all nine Done_Flags `true`, no claims. Every seed Part is therefore done and unclaimed: it cannot be claimed, and its Shown_Strokes are every log entry. Committed as base64 in `src/seed.ts` with `SEED_CREATURE_IDS`. Applying it any number of times on any replica is idempotent, because the bytes are fixed Yjs updates with fixed client ids and clocks.

### View state held in App (never stored)

| State | Type | Cleared when |
|---|---|---|
| `selectedId` | `string \| null` | never; a missing id gives `play: null` |
| `titleDraft` | `string` | after "Save title", and when the selection changes |
| `notes` | `Partial<Record<Part, string>>` | on the next claim attempt, and when the selection changes |
| `gesture` | `{ part: Part; points: Point[] } \| null` | pen up, pen cancel, selection change |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The prework folded overlapping criteria together: the guard criteria 3.1, 3.2, 3.3 and 3.6 form one validator property; status and the three controls share one model property; visibility, the reveal check and the Gallery split share another. Properties on the screen model and on Shown_Strokes use synthetic values with Device_Ids drawn from a small pool, because every `openDoc` in one Node process shares one Device_Id. Properties 10 to 13 open real documents and exchange real update bytes.

### Property 1: Stroke guard accepts exactly the bounded strokes

*For any* value, `isStrokeValue` returns a boolean without throwing, and it returns `true` if and only if the value is a plain object (a non-array object whose prototype is `Object.prototype` or `null`) whose `points` is an array of 2 to 1000 points, each an array of exactly three finite numbers with x in [0, 1000], y in [0, 600] and pressure in [0, 1], and whose `size` is an integer in [2, 32]. Generators: valid strokes as object literals and as `Object.create(null)` copies (must be `true`); valid strokes with exactly one defect such as a point count of 1 or 1001, a fourth coordinate, a non-finite or out-of-range number, or a fractional or out-of-range size (must be `false`); valid stroke fields carried by a non-plain object, namely an array, a class instance, a `Date`, a `Map`, or an object whose prototype is another object (must be `false`); `null` (must be `false`); and `fc.anything()` (must not throw).

**Validates: Requirements 3.1, 3.2, 3.3, 3.6**

### Property 2: Finished gestures are clamped, capped and guarded

*For any* rect with positive size and any sequence of pointer samples with finite client coordinates (inside and outside the rect), mapping the samples with `toCanvasPoint` and passing the result to `finishGesture` gives `null` exactly when fewer than 2 points were captured. Otherwise it gives a stroke that `isStrokeValue` accepts, with `min(n, 1000)` points, where each point equals `clampPoint` of the corresponding captured point.

**Validates: Requirements 3.4, 3.5**

### Property 3: Sync_Url resolution

*For any* string or `undefined`, `resolveSyncUrl` returns a `serverUrl` equal to the input exactly when the input parses as a URL with protocol `ws:` or `wss:`; it sets `warn` exactly when the input is a non-empty string that is not such a URL; and for `undefined` or `''` it returns no `serverUrl` and no warning.

**Validates: Requirements 2.2, 2.3, 2.4**

### Property 4: Title normalisation

*For any* string, `normalizeTitle` returns a string with no leading or trailing whitespace and at most 60 code points; applying it twice gives the same result as applying it once; and when the trimmed input has at most 60 code points the result equals the trimmed input.

**Validates: Requirements 4.2**

### Property 5: Shown_Strokes and the Conflict_Card partition a Stroke_Log

*For any* array of synthetic `LogEntry` values with `by` drawn from a small Device_Id pool, and any claim value (no winner, a winner with no conflict, or a conflict record over claimants from the same pool): `shownStrokes` returns a subsequence of the input in read order; with no winner it returns every entry; with a winner it contains every entry by the winner and no entry by any other device; `hiddenClaimantStrokes` equals the number of entries whose `by` belongs to a non-winning claimant; and the Conflict_Card view lists every claimant once, in the record's order, with `won` set only on the winner.

**Validates: Requirements 4.6, 5.4, 5.5, 5.6, 5.8**

### Property 6: Stroke paths are well formed

*For any* stroke accepted by `isStrokeValue`, and for any Neck_Strip run, `strokePath(points, size)` returns a non-empty string that starts with `M`, ends with `Z`, and in which every number is finite.

**Validates: Requirements 5.3**

### Property 7: Neck_Strip holds exactly the translated band points

*For any* array of valid strokes (generated with points biased toward the 540–600 band and its edges), the output of `extractNeckStrip` satisfies: concatenating each stroke's runs and adding 540 to every y gives exactly that stroke's points with y in [540, 600], in input order, each once; every output y is in [0, 60]; x, pressure and size are unchanged; the number of runs for a stroke equals the number of maximal in-band segments of its points; and when no input point is in the band the output is empty.

**Validates: Requirements 6.3, 6.5, 6.6**

### Property 8: Status and controls follow the claim and done rules

*For any* synthetic Creature values (random Stroke_Logs, Done_Flags and claim values over a small Device_Id pool) and any Local_Device id from the pool, every `PartView` from `playView` satisfies: `canClaim` holds exactly when the Part has no Part_Artist, its Done_Flag is `false`, and the Local_Device is not the Part_Artist of another Part, so a done Part is never claimable; `canDraw` holds exactly when the Local_Device is the Part_Artist and the Done_Flag is `false`; `canDone` holds exactly when `canDraw` holds and Shown_Strokes is non-empty; `status` is `done`, `free`, `in-progress` or `claimed` by the rule in the screen model; and no part of the view offers an operation that sets a Done_Flag to `false`.

**Validates: Requirements 4.3, 5.1, 7.1, 7.3, 7.6**

### Property 9: Nothing is shown early, everything is shown at the Reveal

*For any* synthetic Corpse_Doc values with several Creatures and any Local_Device id: `isRevealed` is `true` exactly when all three Done_Flags are `true`; for a revealed Creature every Part's strokes and the `reveal` record equal its Shown_Strokes values, in head, torso, legs order; for an unrevealed Creature a Part's `strokes` is non-null only when the Local_Device is its Part_Artist, `neckStrip` is non-null only for such a `torso` or `legs` Part and equals `extractNeckStrip` of the Part_Above's Shown_Strokes, `head` never has a `neckStrip`, and `reveal` is `null`; and `buildScreen` puts exactly the revealed Creatures in `gallery` and the rest in `inProgress`, each list ordered so that for every adjacent pair the first Display_Title is `<` the second, or the Display_Titles are equal and the first id is `<` the second. Generators include empty titles (so the `Untitled creature …` fallback is sorted as shown), equal titles, and titles where `<` and `localeCompare` disagree (for example `'Z'` and `'a'`, or accented letters).

**Validates: Requirements 6.1, 6.2, 7.4, 7.5, 7.8, 8.5, 9.7**

### Property 10: Part claims converge

*For any* number of replicas from 2 to 5, where one replica creates the shared Creature and that create's update bytes are applied to every other replica before any claim, then each replica claims the same Part of that Creature once while isolated, and any generated order of full-state byte deliveries in which some deliveries repeat the same update bytes (never a second `claim()` call), after a final all-pairs exchange every replica reports the same Part_Artist and the same conflict record, whose claimant ids are exactly the claims that were made.

**Validates: Requirements 4.7**

### Property 11: Stroke_Logs converge with each stroke once

*For any* number of replicas from 2 to 4, where one replica creates the shared Creature and that create's update bytes are applied to every other replica before any append, then each replica appends a generated list of distinct valid strokes to the same Part of that Creature while isolated, and any generated order of full-state byte deliveries in which some deliveries repeat the same update bytes (never a second `append` call), after a final all-pairs exchange every replica holds an identical Stroke_Log array, and the multiset of its entry values equals the multiset of appended strokes, each appearing exactly once.

**Validates: Requirements 5.7**

### Property 12: Done_Flags never fall back

*For any* number of replicas from 2 to 4, where one replica creates the shared Creature and that create's update bytes are applied to every other replica before any raise, and any generated schedule mixing at most one `raise(true)` per replica and Part with byte deliveries (each delivery exporting the sender's current state, some delivering the same update bytes twice, never a second `raise` call), after every step each replica's Done_Flag for a Part is `true` exactly when that replica has seen a `raise(true)` for that Part, directly or through delivered bytes, and once `true` it stays `true` for the rest of the schedule.

**Validates: Requirements 7.7**

### Property 13: The seed is idempotent

*For any* number of replicas from 1 to 4 and any per-replica count of Seed_Update applications from 1 to 3, followed by byte exchanges in a generated order with repeats, every replica holds exactly three Creatures, their ids equal `SEED_CREATURE_IDS`, and their values are identical across replicas.

**Validates: Requirements 8.6**

## Error Handling

| Situation | Behaviour |
|---|---|
| `VITE_SYNC_URL` set but not `ws:`/`wss:` | One `console.warn`; the doc opens with no `serverUrl`; the app works offline-only. |
| Sync server down or network gone | The kit retries with backoff and on the browser `online` event. The Spirit Meter shows `Offline` or `Connecting` and the unsent count. No control is disabled. |
| IndexedDB unavailable or a save fails | The kit reports it in `syncStatus().storageFailure` and the Spirit Meter shows it. The in-memory doc keeps working. |
| `applySeed` throws | One `console.error`; the screen stays usable without the seed. |
| `claim()` returns `already-claimed` | Note "Already claimed by {label}." on that Part; nothing written. |
| `claim()` returns `invalid-data` | Note "This part's claim data is damaged on this device."; nothing written. |
| Concurrent claims meet after sync | Conflict_Card names every claimant, marks the winner, and counts the losers' kept-but-hidden strokes. The loser's strokes stay in the log. A `raise(true)` the loser made stays. |
| A gesture gives fewer than 2 points or a value the guard rejects | Discarded with no write and no message (a tap). |
| Pointer cancel (for example a system gesture) | The gesture is cleared with no write. |
| A record is missing on this replica (selected id from an old state) | Write functions return `false` or `{ kind: 'missing' }`; `play` is `null` and the play area says "Pick a creature or start a new one." |
| A kit call throws unexpectedly | The write function logs one `console.error` and returns `false`; the UI does not crash. |
| A stored stroke from another device fails the guard | The kit skips it on read, so it is never drawn or counted. |
| perfect-freehand returns an empty outline or a point with a non-finite number | `outlineToPath` returns `''` or skips the point; the `path` renders nothing. |

## Testing Strategy

PBT applies: the guard, gesture conversion, Neck_Strip extraction, Shown_Strokes, the screen model and the merge convergence are pure logic or in-memory documents with large input spaces. The views, the PWA shell and the network path use example tests and Playwright.

### Property tests

- Library: fast-check 4.11.0 with Vitest 4.1.12. No hand-rolled generators framework.
- Each property above is one `it()` in a `*.props.test.ts` file beside its module, inside a `describe` titled `Feature: exquisite-corpse, Property {number}: {title}` with a `**Validates: Requirements …**` comment.
- Each `fc.assert` passes a fixed `seed` (a distinct hex constant per property) and `numRuns: 100` or more, so failures replay. A failing seed's counterexample becomes a regression example test in the matching `*.test.ts`.
- Properties 10 to 13 open several real documents per case with `openDoc(corpseDoc, { roomId })` and no `serverUrl`, await `ready`, close every doc in `finally`, and pass `30_000` as the last numeric argument to `it()`. In 10, 11 and 12, one replica calls `startCreature`, and its `exportUpdates()` bytes are applied to every other replica before any isolated `claim`, `append` or `raise`, so every replica edits a record it already holds. A duplicate is the same update bytes passed to `applyUpdate` twice; tests never call `append`, `claim` or `raise` twice to make a duplicate.
- `@revenant/kit/chaos` stays available for test files. These properties exchange bytes directly through `doc.channel`, the same way Lantern's convergence tests do, because they need control over which Part is edited.

| File | Properties |
|---|---|
| `corpse.doc.props.test.ts` | 1 |
| `pointer.props.test.ts` | 2 |
| `sync-url.props.test.ts` | 3 |
| `creature-model.props.test.ts` | 4, 8, 9 |
| `shown-strokes.props.test.ts` | 5 |
| `stroke-path.props.test.ts` | 6 |
| `neck-strip.props.test.ts` | 7 |
| `convergence.props.test.ts` | 10, 11, 12 |
| `seed.props.test.ts` | 13 |

### Unit tests (examples and edge cases)

- `corpse.doc.test.ts`: one collection `creatures`; ten fields with the expected policies; `title` default `''`; each log spec's `validate` is `isStrokeValue` (1.1–1.4).
- `import-surface.test.ts`: the file scan (1.5).
- `pwa-options.test.ts`: `registerType`, manifest name, icons, `display`, glob patterns, dev SW off (9.2).
- `stroke-path.test.ts`: empty outline gives `''`; a two-point stroke gives a closed path.
- `neck-strip.test.ts`: a stroke crossing the band twice gives two runs; a single in-band point gives a one-point run; boundary values 540 and 600 are kept, 539.9 is not.
- `creature-model.test.ts`: the strip updates after a stroke is added to the Part_Above (6.4); labels; `displayTitle`; a done Part with no Part_Artist has `canClaim: false` (4.3); `'Zebra'` sorts before `'apple'` and an untitled Creature sorts by its `Untitled creature …` text (9.7); `play` is `null` for an unknown id.
- `actions.test.ts` with a real Node doc: `startCreature` makes a record with title `''` (4.1); `saveTitle` stores the normalised title; `claimPart` calls `claim` once and a second claim returns `already-claimed` with the winner (4.4, 4.5); `appendStroke` appends once and rejects an invalid stroke with no write (5.2); `markDone` raises to `true` and `actions.ts` exports no way to lower it (7.2, 7.3); each returns synchronously (2.8).
- `corpse-session.test.ts` with a fake `open`: opens once with the room id; `serverUrl` passed only when valid; one warning for an invalid value; `onReady` is registered right after `open` and applies the seed; a throwing `applyUpdate` logs one error and returns `false` (2.1–2.4, 8.3, 8.4).
- `seed.test.ts`: applying `SEED_UPDATE` to a fresh doc gives exactly the three `SEED_CREATURE_IDS`, each with a non-empty title, at least one guard-valid stroke per Part, all Done_Flags `true`, and no claims; all three appear in `buildScreen(...).gallery`; every seed Part has `canClaim: false` and shows all of its log entries (8.1, 8.5, 4.3, 5.5).
- `views.test.ts` with `tree-walk.test-util.ts` (a copy of Lantern's walker that keeps `SpiritMeter` as a leaf): views are called as plain functions outside React, which would throw if any called a hook (9.3); the Spirit Meter leaf appears in every screen state (2.5); no login control and no unsent count of the app's own (9.1, 2.7); every `button` and `input` has an accessible name and the `TOUCH_TARGET` style (9.4); the claim, done and title controls appear only under the model's flags; `ConflictCard` lists claimants, "(won)" and the hidden text (4.6, 5.6); `CreatureCanvas` has `viewBox="0 0 1000 1800"` and Part offsets 0, 600, 1200 (7.4); `PartCanvas` attaches pointer handlers only when `canDraw`, and shows a Neck_Strip `svg` only when `neckStrip` is non-null.

### Playwright (Chromium, one worker)

- `axe.spec.ts`: zero serious or critical violations on the seeded screen with a claimed Part and one stroke (9.5).
- `offline.spec.ts`: a stroke survives an offline reload served by the service worker (2.1, 2.6, 9.2).
- `two-browser.spec.ts` (9.6), against the stock sync server on port 41734:
  1. Contexts A and B open the app online and wait for service worker control and Spirit Meter `Online`. A starts a Creature with a unique title; B waits until it appears and selects it.
  2. Both contexts go offline with `context.setOffline(true)` and reload, so the page is served by the service worker and the doc reopens with no live socket; each Spirit Meter must not show `Online`. Each context selects the Creature again by its title, since the selection is view state.
  3. Offline, A and B both claim `head` (each replica sees it free) and each draws two strokes. A also marks head done.
  4. Both go online with `setOffline(false)`; the kit reconnects on the `online` event. Wait (up to 30 s) until both Spirit Meters show `Online` with no unsent edits.
  5. Both contexts show the same head Part_Artist (`data-artist-id` on the Part row), the same Done_Flag, the same Conflict_Card claimant list, and the same hidden count of 2.
  6. The head loser claims `torso`, draws one stroke and marks it done. A third context C opens online, selects the Creature, claims `legs`, draws one stroke and marks it done.
  7. All three contexts show the Creature in the Gallery, and the `d` attributes of every `path` in its `CreatureCanvas` are identical across A, B and C. This compares the Stroke_Logs (through Shown_Strokes), the Done_Flags and the Part_Artists on every device.

  The test reads which context won `head` from the page instead of assuming it, because the winner depends on the claim timestamps.

### Commands

- `pnpm test --run` and `pnpm test:props --run` from the repo root pick up the app through the root Vitest projects list.
- `pnpm typecheck` runs the app's `typecheck` script, which covers `src/`, `scripts/` and `e2e/`.
- `pnpm --filter @revenant/exquisite-corpse test:e2e` runs Playwright through `e2e/run.mjs`.

### Module-to-task map

The modules group into about eight single-checkbox tasks:

1. Scaffold the package (manifest, configs, `index.html`, icons, `pwa-options.ts`, `import-surface.test.ts`) and install perfect-freehand with an exact pin.
2. `corpse.doc.ts` and `parts.ts`, with the schema tests and the guard property.
3. `pointer.ts`, `stroke-path.ts` and `neck-strip.ts`, with their tests and properties.
4. `shown-strokes.ts` and `creature-model.ts`, with their tests and properties.
5. `actions.ts`, with its tests and `convergence.props.test.ts`.
6. `sync-url.ts`, `corpse-session.ts`, `scripts/build-seed.ts` and the committed `seed.ts`, with their tests and the seed property.
7. The hook-free views, `App.tsx`, `main.tsx` and `styles.css`, with `views.test.ts`.
8. Playwright: `run.mjs`, `env.ts`, `playwright.config.ts`, helpers, and the axe, offline and two-browser specs.
