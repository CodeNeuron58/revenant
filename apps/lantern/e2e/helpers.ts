// Small helpers shared by Lantern's browser specs.
import { expect, type Locator, type Page } from '@playwright/test';

export const WATER = 'Drinking water';

/** Opens the board and waits until the seeded Drinking water card shows. */
export async function openSeededBoard(page: Page): Promise<void> {
  await page.goto('/');
  await expect(waterCard(page).getByRole('heading', { name: WATER })).toBeVisible();
}

/** The card for the seeded Drinking water need. */
export function waterCard(page: Page): Locator {
  return page.locator('li.need-card').filter({ has: page.getByRole('heading', { name: WATER, exact: true }) });
}

/**
 * Waits until a service worker controls the page. With registerType 'prompt'
 * the first worker does not claim the page that registered it, so the page is
 * reloaded once after the worker is active, the standard way to gain control.
 */
export async function waitForServiceWorkerControl(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const controlled = await page.evaluate(() => navigator.serviceWorker.controller !== null);
  if (!controlled) await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}
