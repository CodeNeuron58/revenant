// Launcher for `pnpm test:e2e` in Exquisite Corpse, a copy of Lantern's
// e2e/run.mjs. It points PLAYWRIGHT_BROWSERS_PATH at the Chromium that already
// sits inside this repo (playwright-core's .local-browsers) before Playwright
// starts, so the runner, its workers and the browser launch never look at a
// global cache. Setting it inside playwright.config.ts is too late:
// playwright-core reads it when its registry module loads.
// Nothing here downloads a browser. If Chromium is missing, the run stops.
// Extra arguments pass through, e.g. `pnpm test:e2e offline`.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROMIUM_DIR = 'chromium-1255';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const manifestPath = require.resolve('@playwright/test/package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const cli = resolve(dirname(manifestPath), manifest.bin.playwright);

// Resolve playwright-core the way @playwright/test does:
// @playwright/test -> playwright -> playwright-core.
const fromTest = createRequire(manifestPath);
const playwrightManifest = fromTest.resolve('playwright/package.json');
const fromPlaywright = createRequire(playwrightManifest);
const coreDir = realpathSync(dirname(fromPlaywright.resolve('playwright-core/package.json')));
const browsersPath = join(coreDir, '.local-browsers');

if (!existsSync(join(browsersPath, CHROMIUM_DIR))) {
  console.error(
    `Exquisite Corpse e2e: ${CHROMIUM_DIR} was not found in ${browsersPath}.\n` +
      'This launcher never downloads browsers and never runs `playwright install`. ' +
      'Put the existing Chromium build there and run again.',
  );
  process.exit(1);
}

// Vitest-style `--run` from `pnpm test:e2e --run` means nothing to Playwright.
const args = process.argv.slice(2).filter((a) => a !== '--run');
const child = spawn(process.execPath, [cli, 'test', '--config', join(appDir, 'playwright.config.ts'), ...args], {
  cwd: appDir,
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' },
  stdio: 'inherit',
});
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
