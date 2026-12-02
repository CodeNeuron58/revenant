// Playwright config for the kit's browser tests (task 17.1, Req 9.10).
// Run through `pnpm test:e2e` (e2e/run.mjs), which sets
// PLAYWRIGHT_BROWSERS_PATH=0 so Chromium is read from inside node_modules.
// Vitest never loads this folder: vitest.config.ts excludes e2e/**.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { FIXTURE_URL, SYNC_SERVER_PORT } from './e2e/env';

const kitDir = dirname(fileURLToPath(import.meta.url));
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

// The stock server reads HOST and PORT only. YPERSISTENCE stays unset, so
// rooms live in memory and every run starts empty.
const serverEnv: Record<string, string> = { HOST: '127.0.0.1', PORT: String(SYNC_SERVER_PORT) };
delete process.env.YPERSISTENCE;
delete process.env.CALLBACK_URL;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? 'line' : 'list',
  use: { baseURL: FIXTURE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `node ${q(binPath('vite', 'vite'))} --config ${q(resolve(kitDir, 'e2e/fixtures/vite.config.ts'))}`,
      cwd: kitDir,
      url: FIXTURE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: `node ${q(binPath('@y/websocket-server', 'y-websocket-server'))}`,
      cwd: kitDir,
      port: SYNC_SERVER_PORT,
      env: serverEnv,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
