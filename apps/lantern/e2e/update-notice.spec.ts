// Update notice (Req 10.4): when a new service worker is waiting, "Reload to
// update" appears and the page reloads only after the user activates it.
// A new worker is made by appending a comment to the served dist/sw.js; the
// original bytes are restored afterwards. No source file is touched.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { openSeededBoard, waitForServiceWorkerControl } from './helpers';

declare global {
  interface Window {
    __marker?: boolean;
  }
}

const SW_PATH = fileURLToPath(new URL('../dist/sw.js', import.meta.url));

test('"Reload to update" shows for a waiting worker and reloads only when activated', async ({ page }) => {
  await openSeededBoard(page);
  await waitForServiceWorkerControl(page);
  await page.evaluate(() => {
    window.__marker = true;
  });

  const original = await readFile(SW_PATH);
  try {
    await writeFile(SW_PATH, Buffer.concat([original, Buffer.from(`\n// e2e update ${Date.now()}\n`)]));
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg === undefined) throw new Error('no service worker registration');
      await reg.update();
    });

    const reload = page.getByRole('button', { name: 'Reload to update', exact: true });
    await expect(reload).toBeVisible();
    expect(await page.evaluate(() => window.__marker)).toBe(true);

    const loaded = page.waitForEvent('load');
    await reload.click();
    await loaded;
    expect(await page.evaluate(() => window.__marker)).toBeUndefined();
  } finally {
    await writeFile(SW_PATH, original);
  }
});
