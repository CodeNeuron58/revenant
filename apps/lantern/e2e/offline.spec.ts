// Offline reload (Req 2.1, 10.2, 10.3): after one online visit the service
// worker serves the App_Shell offline, and the board shows an edit made
// before going offline, read back from IndexedDB.
import { expect, test } from '@playwright/test';
import { openSeededBoard, waitForServiceWorkerControl, WATER, waterCard } from './helpers';

test('an edit survives an offline reload', async ({ page, context }) => {
  await openSeededBoard(page);
  await waitForServiceWorkerControl(page);
  await expect(waterCard(page).getByRole('heading', { name: WATER })).toBeVisible();

  const quantity = waterCard(page).locator('.need-card__quantity');
  const before = (await quantity.textContent()) ?? '';
  await page.getByRole('button', { name: `Increase ${WATER} by 1`, exact: true }).click();
  await expect(quantity).not.toHaveText(before);
  const after = (await quantity.textContent()) ?? '';

  // y-indexeddb writes each update fire-and-forget. Give the write time to
  // land before the page goes away.
  await page.waitForTimeout(1000);

  await context.setOffline(true);
  await page.reload();

  await expect(page.getByRole('heading', { name: 'Lantern', level: 1 })).toBeVisible();
  await expect(waterCard(page).locator('.need-card__quantity')).toHaveText(after);
});
