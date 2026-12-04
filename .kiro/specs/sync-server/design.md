# Design Document: sync-server

## Overview

`packages/sync-server` is a start wrapper around stock `@y/websocket-server` 0.1.1. It sets environment defaults, makes sure the persistence directory exists, then imports the stock server entry. The stock server already serves `/health` with HTTP 200 and `okay`; that response stays as it is. The README gains a setup section for local runs and a Render deployment.

### Hosting note

`tech.md` lists "an always-on small VM behind Caddy" for the sync server and Cloudflare Pages or Netlify for the static apps. The user chose Render instead, with a paid always-on Web Service for the sync server. A paid instance does not sleep, so this satisfies "never use free hosting that sleeps when idle". This spec does not change `tech.md`.

## Architecture

### Package layout

```
packages/sync-server/
├── package.json      name @revenant/sync-server, dep @y/websocket-server 0.1.1 (exact), "start" script
├── src/start.mjs     env defaults, mkdir, import stock entry
└── data/             default persistence dir (git-ignored)
```

No changes to `packages/kit` or either app.

### start.mjs flow

1. If `HOST` is unset, set `process.env.HOST = '0.0.0.0'`.
2. Read `PORT`, defaulting to `1234`.
3. Read `YPERSISTENCE`, defaulting to `data/`, and write it back to `process.env`.
4. Create the persistence directory with `mkdir(dir, { recursive: true })`.
5. Dynamically import the stock server entry, which starts listening.

Before writing, confirm against the installed package: the import specifier for the server entry, the env names it reads (`HOST`, `PORT`, `YPERSISTENCE`) and the `/health` response. If the entry is not exported, or persistence needs a package that is not installed, stop and report.

```js
// sketch only; confirm specifier against node_modules/@y/websocket-server/package.json
import { mkdir } from 'node:fs/promises'
process.env.HOST ??= '0.0.0.0'
process.env.PORT ??= '1234'
process.env.YPERSISTENCE ??= 'data/'
await mkdir(process.env.YPERSISTENCE, { recursive: true })
await import('<stock server entry>')
```

### Install rule

If pnpm reports it ignored the `leveldown` build script, add only `leveldown` to `pnpm.onlyBuiltDependencies` in the root `package.json` and install again. Approve no other script.

### Render layout

- One paid Web Service (not the free instance) running this package's start command, with a disk mounted at `/var/data`, env `HOST=0.0.0.0` and `YPERSISTENCE=/var/data`, and health check path `/health`.
- Two static sites, `apps/lantern` and `apps/exquisite-corpse`, each built with `VITE_SYNC_URL=wss://<web-service-host>`.
- No accounts for app users.

## Components and Interfaces

- `start.mjs`: no exports. Inputs are env vars `HOST`, `PORT`, `YPERSISTENCE`. Side effects: creates the persistence directory and starts the stock server.
- Stock server: WebSocket sync on `ws://HOST:PORT/<room>` and HTTP `GET /health` returning 200 `okay`.
- `package.json` `start` script: `node src/start.mjs`.

## Data Models

The package defines no data models. Yjs documents are persisted by the stock server in the persistence directory (`data/` locally, `/var/data` on Render).

## Error Handling

- Missing persistence directory: created at start.
- Missing export or missing persistence dependency: stop and report rather than patch around it.

## Testing Strategy

No property tests; the wrapper has no logic that varies with input. Checks, run one at a time in PowerShell 5 with `corepack pnpm`:

1. `corepack pnpm typecheck` from the repo root.
2. `corepack pnpm test --run` from the repo root.
3. Start the server, request `http://127.0.0.1:1234/health`, confirm the body is `okay`, then stop only that server.

If any check fails, stop.
