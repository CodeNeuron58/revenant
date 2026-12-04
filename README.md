# Revenant

![Revenant](docs/banner.png)

**A starter kit for offline-first apps whose data refuses to die.**

Apps fail where networks are worst: relief camps, rural clinics, field surveys, long commutes. The usual fix is sync code that quietly uses last-write-wins, so when two people edit offline, one of them loses their work without being told.

Revenant makes every merge rule explicit. Each field in a document names how concurrent edits combine, the screen always renders from the copy on the device, and property-based tests check that every device ends up with the same data.

The repo ships the kit, a stock sync server, and two very different apps built on it.

Kiroween 2026 · Skeleton Crew

## Try it

No accounts, no login. Open either app, turn on airplane mode, keep editing, then reconnect.

| | |
|---|---|
| Lantern | https://revenant-lantern.onrender.com |
| Exquisite Corpse | https://revenant-corpse.onrender.com |
| Sync server health | https://revenant-sync.onrender.com/health (returns `okay`) |
| Demo video | https://youtu.be/v604csSwrR0 |

To see a merge, open Lantern on two devices (or two browser profiles), go offline on both, change the same need on each, then reconnect.

## What's in the box

| Package | What it is |
|---|---|
| `packages/kit` (`@revenant/kit`) | The skeleton. CRDT documents (Yjs) with a merge policy on every field, IndexedDB storage, a WebSocket sync client with a hand-written codec, and the Spirit Meter sync-status component. |
| `packages/sync-server` | The stock, unmodified `@y/websocket-server`, with persistence and a `/health` route. |
| `apps/lantern` | App 1: an offline needs-and-supplies board for relief-camp volunteers. |
| `apps/exquisite-corpse` | App 2: a multiplayer surrealist drawing game that works offline. |

Apps import only from `@revenant/kit`. They never touch Yjs, IndexedDB or the socket directly.

## Merge policies

Every field declares one of seven policies. Nothing gets last-write-wins by accident.

| Policy | What happens when two devices edit at once | Used for |
|---|---|---|
| `lww` | One deterministic winner. Use it only on purpose, for low-risk labels. | Need titles and units, creature titles |
| `counter` | Increments add up. Nobody reads a number, changes it and writes it back. | Quantity still needed |
| `max` | The highest value wins, so a value can only rise. | Urgency, a drawing part's "done" flag |
| `set` | Additions and removals merge. | (available) |
| `text` | Collaborative text. | (available) |
| `log` | Append-only entries, never overwritten. | Delivery log, volunteer names, drawing strokes |
| `claim` | One deterministic winner, plus a visible record naming every claimant. | "I'll deliver this", who draws each body part |

Merges are order-independent and idempotent. Devices that receive the same changes in any order, with duplicates, end up identical.

## The Spirit Meter

An inline sync-status readout that every app shows. It never blocks the screen.

- **Lit candle:** online.
- **Flickering flame:** connecting, retrying with backoff.
- **Unlit wick with a ghost:** offline.

The unsent count is written beside the icon, for example `Offline · 2 unsent · Last synced 14:05`.

## App 1: Lantern

A needs board for relief camps. The demo board, `camp-7`, has 15 seeded needs.

- Needs sorted by urgency, from critical down to low.
- Quantity steps (−5, −1, +1, +5) stored as a `counter`, so two deliveries made offline both count.
- Urgency can be raised and never lowered.
- "I'll deliver this" claims. If two volunteers claim the same need offline, both phones show a conflict card that names every claimant and the winner.
- A delivery log, CSV export of the board and the log, and an installable PWA.

## App 2: Exquisite Corpse

A drawing game for three. Each player claims one body part (head, torso or legs) and sees only the bottom strip of the part above it. The creature is stitched together at the reveal. Three seed creatures are in the gallery: Moth Bishop, Teapot Hydra and Velvet Stilt-Walker.

The same kit carries it: strokes are a `log`, each part's done flag is a `max`, and each part's artist is a `claim`.

## Using the kit

Declare a schema with `defineDoc`, naming a policy for every field:

```ts
import { defineDoc, f } from '@revenant/kit';

export const campDoc = defineDoc({
  name: 'camp',
  fields: {
    deliveries: f.log(isDeliveryValue),
    volunteers: f.log(isVolunteerValue),
  },
  collections: {
    needs: {
      fields: {
        title: f.lww(''),
        unit: f.lww(''),
        needed: f.counter(),
        urgency: f.max(0),
        courier: f.claim(),
      },
    },
  },
});
```

Open it. The document loads from IndexedDB first, and the server URL is optional:

```ts
import { openDoc } from '@revenant/kit';

const doc = openDoc(campDoc, { roomId: 'camp-7', serverUrl: 'wss://revenant-sync.onrender.com' });

const need = doc.collection('needs').get(needId);
need?.fields.needed.increment(-5);
need?.fields.urgency.raise(3);
const result = need?.fields.courier.claim();
```

Render from local values and show sync status:

```tsx
import '@revenant/kit/spirit-meter.css';
import { SpiritMeter, useDocValues } from '@revenant/kit';

function Board() {
  const values = useDocValues(doc);
  return (
    <>
      <SpiritMeter doc={doc} />
      {/* render values.needs */}
    </>
  );
}
```

## Built with Kiro

The project was built spec-first in Kiro. Everything Kiro used is committed in `.kiro/`.

**Steering** (`.kiro/steering/`, included in every session)

- `product.md`: what Revenant is, who it's for, and the demo constraints.
- `local-first.md`: five non-negotiable rules. Render from local first, every field declares a merge policy, never read-modify-write a shared number, make IDs on the device, and never block the UI on the network. In its own words: "Breaking one is a data-loss bug, even if the tests pass."
- `tech.md`: the pinned stack, the commands, and the rule that a task is done only when `pnpm typecheck && pnpm test --run` passes, followed by one commit per task.
- `structure.md`: the repo layout and import rules.

**Specs** (`.kiro/specs/`): requirements, design and tasks for each part.

| Spec | Requirements | Acceptance criteria | Tasks |
|---|---|---|---|
| `kit-local-first-sync` | 9 | 94 | 18 |
| `lantern` | 11 | 73 | 12 |
| `exquisite-corpse` | 9 | 61 | 8 |
| `sync-server` | 6 | 22 | 1 |
| `lantern-styles` | 5 | 11 | 1 |
| **Total** | **40** | **261** | **40, all checked** |

**Hooks** (`.kiro/hooks/`)

- **Block secrets on write:** before any file write, scans the new content for private keys and API keys, and blocks the write if it finds one.
- **Journal on stop:** appends a timestamp to `docs/kiro-journal.md` when an agent session ends.

_Add your Kiro story here: see the write-up prompt._

## Tests

| | |
|---|---|
| `pnpm test --run` | 88 files, 658 tests, including the property tests |
| `pnpm test:props --run` | 34 files, 82 property tests, with fixed seeds so failures replay |
| Browser tests (Playwright) | 32: offline, two-browser sync, storage failure, accessibility (axe) |

A chaos harness (`packages/kit/test/chaos.ts`) partitions, reorders and duplicates updates between simulated devices, and checks that they converge.

```bash
corepack pnpm typecheck
corepack pnpm test --run          # unit + property tests
corepack pnpm test:props --run    # property tests only
corepack pnpm test:e2e            # kit Playwright suite
```

## Run it locally

**Prerequisites**

1. Install Node.js 22 or newer.
2. Turn on corepack, which ships with Node: `corepack enable` (or prefix every `pnpm` command with `corepack`, as below).
3. From the repo root, install dependencies: `corepack pnpm install`.

**Sync server**

1. Run `corepack pnpm --filter @revenant/sync-server start`.
2. It listens on `0.0.0.0:1234` and stores documents in `packages/sync-server/data/`. Set `HOST`, `PORT` or `YPERSISTENCE` to change these.
3. Open `http://127.0.0.1:1234/health`. It returns `okay`.

**Apps**

1. Lantern: `corepack pnpm --filter @revenant/lantern dev`
2. Exquisite Corpse: `corepack pnpm --filter @revenant/exquisite-corpse dev`
3. To sync through your local server, set `VITE_SYNC_URL` before starting an app.
   - PowerShell: `$env:VITE_SYNC_URL = "ws://127.0.0.1:1234"; corepack pnpm --filter @revenant/lantern dev`
   - bash: `VITE_SYNC_URL=ws://127.0.0.1:1234 corepack pnpm --filter @revenant/lantern dev`

The apps work offline with no server running.

## Deploy on Render

**Sync server** (one Web Service, on a paid instance; free instances sleep when idle, and a sleeping server can't share changes)

1. Build command: `corepack enable && pnpm install --frozen-lockfile`
2. Start command: `pnpm --filter @revenant/sync-server start`
3. Add a persistent disk mounted at `/var/data`.
4. Set `HOST=0.0.0.0` and `YPERSISTENCE=/var/data`. Render sets `PORT` itself.
5. Set the health check path to `/health`.

**Apps** (one Static Site each)

| | Lantern | Exquisite Corpse |
|---|---|---|
| Build command | `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @revenant/lantern build` | `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @revenant/exquisite-corpse build` |
| Publish directory | `apps/lantern/dist` | `apps/exquisite-corpse/dist` |
| Environment | `VITE_SYNC_URL=wss://<web-service-host>` | `VITE_SYNC_URL=wss://<web-service-host>` |

Replace `<web-service-host>` with the Web Service's host name, for example `revenant-sync.onrender.com`.

## Repo layout

```
revenant/
├── .kiro/
│   ├── steering/      rules Kiro follows in every session
│   ├── specs/         one folder per spec: requirements, design, tasks
│   └── hooks/         block-secrets-on-write, journal-on-stop
├── packages/
│   ├── kit/           @revenant/kit
│   └── sync-server/   stock @y/websocket-server + /health
├── apps/
│   ├── lantern/
│   └── exquisite-corpse/
└── docs/
```

## License

MIT
