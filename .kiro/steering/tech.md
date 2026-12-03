---
inclusion: always
---

# Tech stack

One TypeScript monorepo using pnpm workspaces. Exact versions are pinned in each `package.json`. Do not change a major version or add a dependency outside this list without asking.

| Layer | Choice |
|---|---|
| Language and build | TypeScript (strict), Vite, pnpm workspaces |
| UI | React |
| React build plugin | `@vitejs/plugin-react` |
| CRDT | Yjs |
| Local storage | y-indexeddb |
| Online sync | Kit's own WebSocket client with a hand-written sync codec (no y-websocket client, no y-protocols); stock, unmodified `@y/websocket-server` |
| QR out | `qrcode` (numbered frames); `bc-ur` fountain codes only if scans drag |
| QR in | `qr-scanner` |
| Séance encoding | Base45 frames, browser `CompressionStream` |
| Offline shell | `vite-plugin-pwa`, with its register-hook peer `workbox-window` 7.4.1 |
| Drawing | perfect-freehand (Exquisite Corpse) |
| Tests | Vitest (unit), fast-check (property), Playwright (two-browser offline, axe) |
| MCP server | MCP TypeScript SDK over stdio, published to npm |
| Hosting | Static apps on Cloudflare Pages or Netlify; sync server on an always-on small VM behind Caddy (`wss://`) |

Never use free hosting that sleeps when idle for the sync server.

## Commands

Run from the repo root.

- `pnpm dev`: start the apps and a local sync server
- `pnpm test --run`: unit tests, single run
- `pnpm test:props --run`: property-based tests
- `pnpm typecheck`: type-check every package
- `pnpm --filter @revenant/kit test:props --run`: kit property tests only

A spec task is done only when `pnpm typecheck && pnpm test --run` passes.

After each small spec task finishes and its checks pass, make one git commit for the files that task changed. The message says what the task accomplished, in one sentence. Do not commit a failed task. Do not commit `private/`, `.env`, or anything that looks like a key. Do not push.

Install dependencies only inside this repo. Never use a global install (`npm install -g`, `pnpm add -g`, or a tool installed outside the project). Every tool the build needs is a project devDependency.

## Testing conventions

- Property tests use fixed seeds so failures replay. A failing seed becomes a regression test.
- The chaos harness lives in `packages/kit/test/chaos.ts`. Property tests, revenant-mcp and Night Watch all reuse it.
- Use Context7 for current Yjs, fast-check and vite-plugin-pwa APIs instead of guessing.
