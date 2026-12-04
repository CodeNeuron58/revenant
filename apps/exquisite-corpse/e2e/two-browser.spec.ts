// Requirements 9.6, 4.6, 5.6: two devices claim the same head while offline,
// draw on it, reconnect through the stock sync server, and agree on the head's
// artist, Done_Flag, Conflict_Card and hidden count. A third device finishes the
// creature, and every device shows the same stitched creature in the Gallery.
// Design.md's Testing Strategy, steps 1 to 7.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { PREVIEW_URL } from './env';
import {
  claim,
  drawStroke,
  expectOnline,
  gallery,
  markDone,
  meterCountText,
  meterStateText,
  openApp,
  partRow,
  selectCreature,
  startCreature,
  uniqueTitle,
  waitForServiceWorkerControl,
} from './helpers';

const SYNC_TIMEOUT = 30_000;

async function device(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: PREVIEW_URL });
  const page = await context.newPage();
  await openApp(page);
  await waitForServiceWorkerControl(page);
  await expectOnline(page);
  return { context, page };
}

async function claimantIds(page: Page): Promise<string[]> {
  return partRow(page, 'head')
    .locator('section.conflict-card [data-claimant-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-claimant-id') ?? ''));
}

async function headSnapshot(page: Page) {
  const row = partRow(page, 'head');
  return {
    artistId: await row.getAttribute('data-artist-id'),
    done: await row.getAttribute('data-done'),
    claimants: await claimantIds(page),
    hiddenText: ((await row.locator('section.conflict-card p').last().textContent()) ?? '').trim(),
  };
}

async function creaturePaths(page: Page, id: string): Promise<string[]> {
  return gallery(page)
    .locator(`figure[data-creature-id="${id}"] svg.creature-canvas path`)
    .evaluateAll((els) => els.map((el) => el.getAttribute('d') ?? ''));
}

test('9.6: offline head claims converge through the stock server, and three devices see one creature', async ({
  browser,
}) => {
  test.setTimeout(180_000);

  // 1. A and B open online, under service worker control, with the meter Online.
  const a = await device(browser);
  const b = await device(browser);
  const title = uniqueTitle('Ghost');
  const id = await startCreature(a.page, title);
  await selectCreature(b.page, title, SYNC_TIMEOUT);

  // 2. Both go offline and reload from the service worker; neither meter says Online.
  for (const d of [a, b]) {
    await d.context.setOffline(true);
    await d.page.reload();
    await expect(meterStateText(d.page)).not.toHaveText('Online');
    await expect(meterStateText(d.page)).toHaveText(/^(Offline|Connecting)$/);
    // The selection is view state, so pick the Creature again.
    await selectCreature(d.page, title);
  }

  // 3. Offline, both claim head and draw two strokes. A marks head done.
  for (const d of [a, b]) {
    await claim(d.page, 'head');
    await drawStroke(d.page, 'head', [0.2, 0.2], [0.6, 0.5]);
    await drawStroke(d.page, 'head', [0.4, 0.6], [0.8, 0.9]);
  }
  await markDone(a.page, 'head');

  // 4. Back online: both meters show Online with nothing unsent.
  await a.context.setOffline(false);
  await b.context.setOffline(false);
  for (const d of [a, b]) {
    await expect(meterStateText(d.page)).toHaveText('Online', { timeout: SYNC_TIMEOUT });
    await expect(meterCountText(d.page)).toHaveText('0 unsent', { timeout: SYNC_TIMEOUT });
  }

  // 5. Same head artist, Done_Flag, claimant list and hidden count of 2 on both.
  for (const d of [a, b]) {
    await expect(partRow(d.page, 'head').locator('section.conflict-card [data-claimant-id]')).toHaveCount(2, {
      timeout: SYNC_TIMEOUT,
    });
    await expect(partRow(d.page, 'head')).toHaveAttribute('data-done', 'true', { timeout: SYNC_TIMEOUT });
  }
  await expect
    .poll(
      async () => JSON.stringify(await headSnapshot(a.page)) === JSON.stringify(await headSnapshot(b.page)),
      { timeout: SYNC_TIMEOUT },
    )
    .toBe(true);
  const snapA = await headSnapshot(a.page);
  const snapB = await headSnapshot(b.page);
  expect(snapA).toEqual(snapB);
  expect(snapA.artistId).not.toBe('');
  expect(snapA.done).toBe('true');
  expect(snapA.claimants).toHaveLength(2);
  expect(snapA.claimants).toContain(snapA.artistId);
  expect(snapA.hiddenText).toBe('2 strokes by other claimants are kept on this device and not shown.');

  // Read the winner from the page: the device whose head row says "artist: You".
  const aWon = await partRow(a.page, 'head').getByText(/artist: You\b/).count();
  const bWon = await partRow(b.page, 'head').getByText(/artist: You\b/).count();
  expect(aWon + bWon).toBe(1);
  const loser = aWon === 1 ? b : a;
  console.log(`[two-browser] head winner: ${aWon === 1 ? 'A' : 'B'}`);

  // 6. The loser takes torso; a third device C takes legs.
  await claim(loser.page, 'torso');
  await drawStroke(loser.page, 'torso');
  await markDone(loser.page, 'torso');

  const c = await device(browser);
  await selectCreature(c.page, title, SYNC_TIMEOUT);
  await expect(partRow(c.page, 'torso')).toHaveAttribute('data-done', 'true', { timeout: SYNC_TIMEOUT });
  await claim(c.page, 'legs');
  await drawStroke(c.page, 'legs');
  await markDone(c.page, 'legs');

  // 7. All three show the creature in the Gallery with identical paths.
  const devices = [a, b, c];
  for (const d of devices) {
    await expect(gallery(d.page).locator(`figure[data-creature-id="${id}"]`)).toBeVisible({ timeout: SYNC_TIMEOUT });
    // Winner's two head strokes, one torso stroke, one legs stroke.
    await expect(gallery(d.page).locator(`figure[data-creature-id="${id}"] svg.creature-canvas path`)).toHaveCount(4, {
      timeout: SYNC_TIMEOUT,
    });
  }
  const reference = await creaturePaths(c.page, id);
  expect(reference.every((d) => d.length > 0)).toBe(true);
  for (const d of [a, b]) {
    await expect.poll(() => creaturePaths(d.page, id), { timeout: SYNC_TIMEOUT }).toEqual(reference);
  }

  for (const d of devices) await d.context.close();
});
