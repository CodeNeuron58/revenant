// Playwright config for Exquisite Corpse's browser tests (task 8). Run through
// `pnpm test:e2e` (e2e/run.mjs), which points PLAYWRIGHT_BROWSERS_PATH at the
// Chromium already inside node_modules. Vitest never loads e2e/: its include
// is src/** only.
//
// Two web servers:
// 1. The stock @y/websocket-server, the kit's own dev dependency. Its bin path
//    is read from its manifest, found through a require anchored at the kit's
//    package.json. Nothing from @y/* is imported or required here.
// 2. The app, built with VITE_SYNC_URL pointing at that server and served by
//    `vite preview`, so the service worker and precache are the real ones.
//
// Playwright 1.65.2 starts each web server with
// `{ ...DEFAULT_ENVIRONMENT_VARIABLES, ...process.env, ...webServer.env }`
// (lib/runner/index.js), so env is merged with process.env. Keys must be
// removed from process.env itself to keep them out of the child.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { PREVIEW_HOST, PREVIEW_PORT, PREVIEW_URL, SYNC_SERVER_PORT, SYNC_URL } from './e2e/env';

const appDir = dirname(fileURLToPath(import.meta.url));
const appRequire = createRequire(import.meta.url);
const kitRequire = createRequire(resolve(appDir, '../../packages/kit/package.json'));

type Resolver = { resolve(id: string): string };

/** Absolute path of a package's bin, read from its own manifest. */
function binPath(from: Resolver, pkg: string, bin: string): string {
  const manifestPath = from.resolve(`${pkg}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { bin: string | Record<string, string> };
  const rel = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin[bin];
  if (rel === undefined) throw new Error(`${pkg} has no ${bin} bin`);
  return resolve(dirname(manifestPath), rel);
}

const q = (p: string): string => JSON.stringify(p);
const vite = `node ${q(binPath(appRequire, 'vite', 'vite'))}`;
const SYNC_SERVER_BIN = binPath(kitRequire, '@y/websocket-server', 'y-websocket-server');

// The stock server reads HOST and PORT. YPERSISTENCE stays unset, so rooms
// live in memory and every run starts empty; CALLBACK_URL stays unset too.
delete process.env.YPERSISTENCE;
delete process.env.CALLBACK_URL;

function fullEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env.YPERSISTENCE;
  delete env.CALLBACK_URL;
  return { ...env, ...extra };
}

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? 'line' : 'list',
  use: { baseURL: PREVIEW_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `node ${q(SYNC_SERVER_BIN)}`,
      cwd: appDir,
      port: SYNC_SERVER_PORT,
      env: fullEnv({ HOST: PREVIEW_HOST, PORT: String(SYNC_SERVER_PORT) }),
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `${vite} build && ${vite} preview --host ${PREVIEW_HOST} --port ${PREVIEW_PORT} --strictPort`,
      cwd: appDir,
      url: PREVIEW_URL,
      env: fullEnv({ VITE_SYNC_URL: SYNC_URL }),
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
