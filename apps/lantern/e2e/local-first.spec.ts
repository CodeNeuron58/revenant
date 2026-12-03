// Local-first (Req 2.1, 2.2, 2.3): the board renders from the device's copy
// and, with no Sync_Url in the build, no WebSocket is ever opened.
import { expect, test } from '@playwright/test';
import { openSeededBoard } from './helpers';

declare global {
  interface Window {
    __wsCount?: number;
  }
}

test('the seeded board renders from the local copy with no WebSocket', async ({ page }) => {
  // Count every WebSocket construction, from before any page script runs.
  await page.addInitScript(() => {
    window.__wsCount = 0;
    const Original = window.WebSocket;
    const Counted = new Proxy(Original, {
      construct(target, args: ConstructorParameters<typeof WebSocket>) {
        window.__wsCount = (window.__wsCount ?? 0) + 1;
        return new target(...args);
      },
    });
    window.WebSocket = Counted;
  });

  const socketUrls: string[] = [];
  page.on('request', (req) => {
    if (/^wss?:/i.test(req.url())) socketUrls.push(req.url());
  });
  page.on('websocket', (ws) => socketUrls.push(ws.url()));

  await openSeededBoard(page);

  expect(await page.evaluate(() => window.__wsCount)).toBe(0);
  expect(socketUrls).toEqual([]);
});
