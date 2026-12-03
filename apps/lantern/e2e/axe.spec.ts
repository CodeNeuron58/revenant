// Accessibility (Req 11.2, 11.4): the seeded screen has no serious or
// critical axe violations, and need controls are named with the need title.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openSeededBoard, WATER } from './helpers';

test('the seeded screen has no serious or critical axe violations', async ({ page }) => {
  await openSeededBoard(page);

  const results = await new AxeBuilder({ page }).analyze();
  const severe = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(' ')) }));
  expect(severe).toEqual([]);

  await expect(page.getByRole('button', { name: new RegExp(WATER) }).first()).toBeVisible();
});
