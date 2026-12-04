// Requirements 2.1, 2.6, 9.2: a stroke survives a reload served by the service
// worker while offline, and the three seed creatures still show.
import { expect, test } from '@playwright/test';
import {
  claim,
  drawingArea,
  drawStroke,
  expectSeedGallery,
  openApp,
  selectCreature,
  startCreature,
  uniqueTitle,
  waitForServiceWorkerControl,
} from './helpers';

test('2.6, 9.2: a stroke survives an offline reload served by the service worker', async ({ page, context }) => {
  // Service worker install, one control reload and an offline reload exceed the 30 s default.
  test.setTimeout(60_000);
  await openApp(page);
  await waitForServiceWorkerControl(page);
  await expectSeedGallery(page);

  const title = uniqueTitle('Lantern-less');
  await startCreature(page, title);
  await claim(page, 'head');
  await drawStroke(page, 'head');
  // Give the IndexedDB write its moment before the network goes away.
  await page.waitForTimeout(1_000);

  await context.setOffline(true);
  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  await expectSeedGallery(page);

  // The selection is view state and is not stored, so pick the Creature again.
  await selectCreature(page, title);
  await expect(drawingArea(page, 'head')).toHaveAttribute('data-stroke-count', '1');
});
