// Requirement 9.5: the seeded screen, with a selected Creature, a claimed Part
// and one stroke, has no serious or critical axe violations. No rule is disabled.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { claim, drawStroke, openApp, startCreature, uniqueTitle } from './helpers';

test('9.5: no serious or critical axe violations with a claimed Part and one stroke', async ({ page }) => {
  // The first spec also pays for the cold browser start, and axe walks every seed path.
  test.setTimeout(60_000);
  await openApp(page);
  await startCreature(page, uniqueTitle('Axe'));
  await claim(page, 'head');
  await drawStroke(page, 'head');

  const result = await new AxeBuilder({ page }).analyze();
  const serious = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  console.log(`[axe] ${result.violations.length} violations, ${serious.length} serious or critical`);
  expect(serious).toEqual([]);
});
