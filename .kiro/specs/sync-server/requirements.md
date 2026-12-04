# Requirements Document

## Introduction

Add `packages/sync-server`, a thin start wrapper around the stock, unmodified `@y/websocket-server`, plus a README section that explains how to run it locally, how to run each app, and how to deploy everything on Render. No accounts or logins.

## Glossary

- **Sync_Server**: the `@revenant/sync-server` package in `packages/sync-server`.
- **Start_Script**: `packages/sync-server/src/start.mjs`, which sets environment defaults and imports the stock server entry.
- **Stock_Server**: the server entry exported by `@y/websocket-server` 0.1.1.
- **Persistence_Dir**: the directory named by `YPERSISTENCE`.
- **README**: the repo root `README.md`.

## Requirements

### Requirement 1: Package

**User Story:** As a developer, I want a sync server package that uses the stock server, so that the apps have one known sync protocol.

#### Acceptance Criteria

1. THE Sync_Server SHALL be named `@revenant/sync-server` and depend on `@y/websocket-server` at exactly `0.1.1`, with no `^` or `~`.
2. THE Sync_Server SHALL use the Stock_Server unmodified and SHALL add no second sync protocol.
3. THE Sync_Server SHALL provide a `start` script that runs the Start_Script.
4. THE repository SHALL keep `packages/sync-server/data/` out of git.

### Requirement 2: Start script defaults and persistence

**User Story:** As an operator, I want sensible defaults, so that the server starts with no configuration.

#### Acceptance Criteria

1. WHEN `HOST` is unset, THE Start_Script SHALL set `HOST` to `0.0.0.0`.
2. WHEN `PORT` is unset, THE Start_Script SHALL use port `1234`.
3. WHEN `YPERSISTENCE` is unset, THE Start_Script SHALL use `data/` as the Persistence_Dir.
4. WHEN the Persistence_Dir is missing, THE Start_Script SHALL create the Persistence_Dir before importing the Stock_Server.
5. WHEN the Persistence_Dir exists, THE Start_Script SHALL import the Stock_Server so the process listens.
6. IF the Stock_Server entry is not exported, or persistence needs a package that is not installed, THEN THE implementer SHALL stop and report.

### Requirement 3: Health endpoint unchanged

**User Story:** As an operator, I want a health check, so that the host can tell the server is up.

#### Acceptance Criteria

1. WHEN a client requests `/health`, THE Sync_Server SHALL return the Stock_Server response, HTTP 200 with body `okay`, unchanged.

### Requirement 4: leveldown build script

**User Story:** As a developer, I want only the build scripts persistence needs, so that no other install script runs.

#### Acceptance Criteria

1. IF pnpm reports that it ignored the `leveldown` build script, THEN THE implementer SHALL add only `leveldown` to `pnpm.onlyBuiltDependencies` in the root `package.json` and install again.
2. THE implementer SHALL approve no other ignored build script.

### Requirement 5: README setup section

**User Story:** As a judge or developer, I want plain setup steps, so that I can run and deploy everything without accounts.

#### Acceptance Criteria

1. THE README SHALL give plain steps to run the Sync_Server locally.
2. THE README SHALL give plain steps to run each app.
3. THE README SHALL describe a Render deployment with one paid Web Service (not the free instance), the start command for the Sync_Server, a disk mounted at `/var/data`, env `HOST=0.0.0.0` and `YPERSISTENCE=/var/data`, and health check path `/health`.
4. THE README SHALL describe two Render static sites, `apps/lantern` and `apps/exquisite-corpse`, each built with `VITE_SYNC_URL` set to `wss://` plus the Web Service host.
5. THE README SHALL require no accounts for app users.

### Requirement 6: Verification

**User Story:** As a developer, I want the change checked before it is done, so that nothing else breaks.

#### Acceptance Criteria

1. WHEN the change is complete, THE implementer SHALL run `corepack pnpm typecheck` and then `corepack pnpm test --run` from the repo root as two separate commands, and both SHALL pass.
2. WHEN the Sync_Server is running locally, a request to `http://127.0.0.1:1234/health` SHALL return body `okay`.
3. WHEN the health check is done, THE implementer SHALL stop only that server process.
4. IF a check fails, THEN THE implementer SHALL stop and report.
