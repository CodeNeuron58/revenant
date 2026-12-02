// Smoke test for the Playwright setup (task 17.1): the fixture page loads,
// the doc becomes ready on real IndexedDB, an edit shows in values(), and
// with the stock server the doc reaches `online`.
import { expect, test } from '@playwright/test';

test('fixture page opens the doc, edits locally, and goes online with the stock server', async ({ page }) => {
  const room = `smoke-${crypto.randomUUID()}`;
  await page.goto(`/?room=${room}`);
  await page.waitForFunction(() => window.revenant !== undefined);

  const title = await page.evaluate(async () => {
    const { doc } = window.revenant;
    await doc.ready;
    doc.fields.title.set('Smoke board');
    return doc.values().title;
  });
  expect(title).toBe('Smoke board');

  await page.waitForFunction(() => window.revenant.doc.syncStatus().connection === 'online', undefined, {
    timeout: 10_000,
  });
});

test('server=none stays offline and still edits', async ({ page }) => {
  await page.goto(`/?room=smoke-offline-${crypto.randomUUID()}&server=none`);
  await page.waitForFunction(() => window.revenant !== undefined);
  const result = await page.evaluate(async () => {
    const { doc, serverUrl } = window.revenant;
    await doc.ready;
    doc.fields.headcount.increment(3);
    return { serverUrl, headcount: doc.values().headcount, connection: doc.syncStatus().connection };
  });
  expect(result).toEqual({ serverUrl: undefined, headcount: 3, connection: 'offline' });
});
