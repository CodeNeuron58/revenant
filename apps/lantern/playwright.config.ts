// Playwright config for Lantern's browser tests (task 11). Run through
// `pnpm test:e2e` (e2e/run.mjs), which points PLAYWRIGHT_BROWSERS_PATH at the
// Chromium already inside node_modules. Vitest never loads e2e/: its include
// is src/** only.
//
// The web server builds Lantern and serves dist/ with `vite preview`, so the
// service worker and precache are the real ones. No sync server is started and
// VITE_SYNC_URL is removed, so the build has no Sync_Url and opens no socket.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { PREVIEW_HOST, PREVIEW_PORT, PREVIEW_URL } from './e2e/env';

const appDir = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** Absolute path of a package's bin, read from its own manifest. */
function binPath(pkg: string, bin: string): string {
  const manifestPath = require.resolve(`${pkg}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { bin: string | Record<string, string> };
  const rel = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin[bin];
  if (rel === undefined) throw new Error(`${pkg} has no ${bin} bin`);
  return resolve(dirname(manifestPath), rel);
}

const q = (p: string): string => JSON.stringify(p);
const vite = `node ${q(binPath('vite', 'vite'))}`;

// The web server inherits process.env. Drop any Sync_Url from the shell so
// the build cannot bake one in.
delete process.env.VITE_SYNC_URL;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  // One worker: the update-notice spec rewrites dist/sw.js for a moment.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? 'line' : 'list',
  use: { baseURL: PREVIEW_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `${vite} build && ${vite} preview --host ${PREVIEW_HOST} --port ${PREVIEW_PORT} --strictPort`,
    cwd: appDir,
    url: PREVIEW_URL,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
