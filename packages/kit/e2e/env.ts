// Fixed ports for the Playwright suite (task 17.1). Chosen high and unusual so
// they do not clash with `pnpm dev` (Vite 5173) or a local sync server (1234).
// Shared by playwright.config.ts, the fixture Vite config, the fixture page and specs.

/** Vite serving e2e/fixtures/. */
export const FIXTURE_PORT = 41730;
/** The pinned, unmodified stock @y/websocket-server (no YPERSISTENCE). */
export const SYNC_SERVER_PORT = 41731;

export const FIXTURE_URL = `http://127.0.0.1:${FIXTURE_PORT}`;
export const SYNC_SERVER_URL = `ws://127.0.0.1:${SYNC_SERVER_PORT}`;
