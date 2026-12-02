// Launcher for `pnpm test:e2e`. Sets PLAYWRIGHT_BROWSERS_PATH=0 before
// Playwright starts, so the runner and its workers read Chromium from
// node_modules/playwright-core/.local-browsers and never from a global cache.
// Setting it inside playwright.config.ts is too late: playwright-core reads it
// when its registry module loads, before the config is evaluated.
// Extra arguments pass through, e.g. `pnpm test:e2e smoke`.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const kitDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const manifestPath = require.resolve('@playwright/test/package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const cli = resolve(dirname(manifestPath), manifest.bin.playwright);

// Vitest-style `--run` from `pnpm test:e2e --run` means nothing to Playwright.
const args = process.argv.slice(2).filter((a) => a !== '--run');
const child = spawn(process.execPath, [cli, 'test', ...args], {
  cwd: kitDir,
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: '0' },
  stdio: 'inherit',
});
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
