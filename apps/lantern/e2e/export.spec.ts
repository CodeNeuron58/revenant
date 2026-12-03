// Export (Req 8.1, 8.9): both buttons download a CSV built from local values
// and make no network request.
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { openSeededBoard } from './helpers';

async function download(page: Page, name: string): Promise<{ filename: string; text: string }> {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name, exact: true }).click();
  const file = await pending;
  const path = await file.path();
  return { filename: file.suggestedFilename(), text: await readFile(path, 'utf8') };
}

test('both export buttons download a CSV with no network request', async ({ page }) => {
  await openSeededBoard(page);

  // Blob object URLs are local to the page. They are excluded only in case
  // Playwright reports them; everything else counts as a network request.
  const requests: string[] = [];
  const localUrls: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (/^(blob|data):/i.test(url)) localUrls.push(url);
    else requests.push(url);
  });

  const board = await download(page, 'Export board CSV');
  const log = await download(page, 'Export delivery log CSV');

  expect(board.filename.startsWith('lantern-camp-7-board-')).toBe(true);
  expect(board.text.startsWith('title,unit,urgency,needed,claimed_by,claim_conflict')).toBe(true);
  expect(log.filename.startsWith('lantern-camp-7-deliveries-')).toBe(true);
  expect(log.text.startsWith('time,need,quantity,unit,delivered_by')).toBe(true);

  expect(requests).toEqual([]);
  test.info().annotations.push({ type: 'blob-or-data-requests', description: String(localUrls.length) });
});
