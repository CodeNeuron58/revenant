# Implementation Plan: sync-server

## Overview

One task adds `packages/sync-server` as a start wrapper around stock `@y/websocket-server` and adds the README setup section.

## Tasks

- [x] 1. Add packages/sync-server and the README setup section
  - Do not change packages/kit or either app. Do not commit docs/kiro-journal.md. Do not push. Do not start a séance.
  - Package name `@revenant/sync-server`. Depend on `@y/websocket-server` `0.1.1` exactly, with no `^` or `~`. Do not modify that package. Do not add a second sync protocol.
  - `src/start.mjs` sets `HOST` to `0.0.0.0` when `HOST` is unset, reads `PORT` (default `1234`), and reads `YPERSISTENCE` (default `data/`). It creates that directory if it is missing, then imports the stock server entry so the process listens. The stock server already returns HTTP 200 and the text `okay` for `/health`; leave that response as it is. Confirm the import specifier, the env names and the `/health` response against the installed package before writing; if the server entry isn't exported, or persistence needs a package that isn't installed, stop and report.
  - Add a `start` script. If pnpm says it ignored the `leveldown` build script, add only `leveldown` to `pnpm.onlyBuiltDependencies` in the root `package.json` and install again. Do not approve any other ignored script.
  - Keep `packages/sync-server/data/` out of git.
  - `README.md` must say, in plain steps: how to run the server locally, how to run each app, and how to deploy on Render: one paid Web Service, not the free instance, start command for this package, a disk mounted at `/var/data`, env `HOST=0.0.0.0` and `YPERSISTENCE=/var/data`, health check path `/health`; two static sites, `apps/lantern` and `apps/exquisite-corpse`, each built with `VITE_SYNC_URL` set to `wss://` and the Web Service host. No accounts.
  - Use `corepack pnpm` inside the repo. PowerShell 5: run commands one at a time.
  - From the repo root run `corepack pnpm typecheck` and then `corepack pnpm test --run` as two separate commands. Start the server, request `http://127.0.0.1:1234/health`, and confirm the body is `okay`. Stop only that server. If a check fails, stop.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1, 4.1, 4.2, 5.1, 5.2, 5.3, 5.4, 5.5, 6.1, 6.2, 6.3, 6.4_

## Notes

- No property tests; checks are typecheck, unit tests and a manual `/health` request.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] }
  ]
}
```
