# revenant

Revenant is a starter kit for offline-first apps: two example apps (Lantern and Exquisite Corpse) and a small sync server that shares their changes when a network is around.

## Setup

### Prerequisites

1. Install Node.js 22 or newer.
2. Turn on corepack, which ships with Node: `corepack enable` (or prefix every `pnpm` command with `corepack`, as below).
3. From the repo root, install dependencies: `corepack pnpm install`.

### Run the sync server locally

1. From the repo root, run `corepack pnpm --filter @revenant/sync-server start`.
2. The server listens on `0.0.0.0:1234` and stores documents in `packages/sync-server/data/`. Set `HOST`, `PORT` or `YPERSISTENCE` to change these.
3. Open `http://127.0.0.1:1234/health`. It returns `okay`.

### Run each app

1. Lantern: `corepack pnpm --filter @revenant/lantern dev`
2. Exquisite Corpse: `corepack pnpm --filter @revenant/exquisite-corpse dev`
3. To sync through your local server, set `VITE_SYNC_URL` before starting an app.
   - PowerShell: `$env:VITE_SYNC_URL = "ws://127.0.0.1:1234"; corepack pnpm --filter @revenant/lantern dev`
   - bash: `VITE_SYNC_URL=ws://127.0.0.1:1234 corepack pnpm --filter @revenant/lantern dev`
4. The apps work offline with no server running. Nobody needs an account or a login.

### Deploy on Render

Sync server:

1. Create one Web Service from this repo on a paid instance type. Do not use the free instance: free instances sleep when idle, and a sleeping sync server can't share changes.
2. Build command: `corepack enable && pnpm install --frozen-lockfile`
3. Start command: `pnpm --filter @revenant/sync-server start`
4. Add a persistent disk mounted at `/var/data`.
5. Set environment variables `HOST=0.0.0.0` and `YPERSISTENCE=/var/data`. Render sets `PORT` itself.
6. Set the health check path to `/health`.

Apps (one Static Site each):

1. Create a Static Site for Lantern.
   - Build command: `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @revenant/lantern build`
   - Publish directory: `apps/lantern/dist`
   - Environment variable: `VITE_SYNC_URL=wss://<web-service-host>`
2. Create a Static Site for Exquisite Corpse.
   - Build command: `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @revenant/exquisite-corpse build`
   - Publish directory: `apps/exquisite-corpse/dist`
   - Environment variable: `VITE_SYNC_URL=wss://<web-service-host>`
3. Replace `<web-service-host>` with the Web Service's host name, for example `revenant-sync.onrender.com`.

The deployed apps need no accounts.
