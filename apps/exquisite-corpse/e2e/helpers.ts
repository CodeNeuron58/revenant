// Small helpers shared by Exquisite Corpse's browser specs. Selectors use the
// screen's roles and accessible names first, and the existing data-* attributes
// (data-part, data-artist-id, data-done, data-stroke-count, data-creature-id).
import { expect, type Locator, type Page } from '@playwright/test';

export type Part = 'head' | 'torso' | 'legs';

/** Titles of the three committed seed creatures (scripts/build-seed.ts). */
export const SEED_TITLES = ['Moth Bishop', 'Teapot Hydra', 'Velvet Stilt-Walker'] as const;

/** A title no other test or run uses. */
export function uniqueTitle(prefix: string): string {
  return `${prefix} ${Date.now()}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The Gallery section. */
export function gallery(page: Page): Locator {
  return page.getByRole('region', { name: 'Gallery' });
}

/** Expects the heading and every seed creature in the Gallery. */
export async function expectSeedGallery(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Exquisite Corpse' })).toBeVisible();
  for (const title of SEED_TITLES) {
    await expect(gallery(page).locator('figcaption', { hasText: title }).first()).toBeVisible();
  }
}

/** Opens the screen and waits until the local copy is read and the seed gallery shows. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expectSeedGallery(page);
}

/**
 * Waits until a service worker controls the page. With registerType 'prompt'
 * the first worker does not claim the page that registered it, so the page is
 * reloaded once after the worker is active, the standard way to gain control.
 * Returns whether that reload happened.
 */
export async function waitForServiceWorkerControl(page: Page): Promise<boolean> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const controlled = await page.evaluate(() => navigator.serviceWorker.controller !== null);
  if (!controlled) await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  return !controlled;
}

/** The selected Creature's play area. */
export function playArea(page: Page): Locator {
  return page.locator('section.play-area');
}

/** One Part row of the selected Creature. */
export function partRow(page: Page, part: Part): Locator {
  return playArea(page).locator(`li.part-row[data-part="${part}"]`);
}

/** The drawable Part_Canvas svg of an own Part. */
export function drawingArea(page: Page, part: Part): Locator {
  return page.getByRole('img', { name: `Drawing area for the ${part}`, exact: true });
}

/** Starts a Creature, saves `title` on it, and returns its id. */
export async function startCreature(page: Page, title: string): Promise<string> {
  await page.getByRole('button', { name: 'Start a new creature' }).click();
  await page.getByLabel('Creature title').fill(title);
  await page.getByRole('button', { name: 'Save title' }).click();
  await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
  const id = await playArea(page).getAttribute('data-creature-id');
  if (id === null || id === '') throw new Error('the play area has no creature id');
  return id;
}

/** The in-progress list button for the Creature titled `title`. */
export function creatureButton(page: Page, title: string): Locator {
  return page.getByRole('button', { name: new RegExp(`^${escapeRegExp(title)} \\(`) });
}

/** Selects an in-progress Creature by title, waiting for it to arrive. */
export async function selectCreature(page: Page, title: string, timeout = 15_000): Promise<void> {
  await expect(creatureButton(page, title)).toBeVisible({ timeout });
  await creatureButton(page, title).click();
  await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
}

/** Claims a Part and waits for its drawing area. */
export async function claim(page: Page, part: Part): Promise<void> {
  await partRow(page, part).getByRole('button', { name: `Claim ${part}`, exact: true }).click();
  await expect(drawingArea(page, part)).toBeVisible();
}

/**
 * Draws one stroke with real mouse moves over the Part svg's bounding box.
 * `from` and `to` are fractions of the box (0 to 1). Waits for the stroke count to rise by one.
 */
export async function drawStroke(
  page: Page,
  part: Part,
  from: readonly [number, number] = [0.25, 0.3],
  to: readonly [number, number] = [0.75, 0.7],
): Promise<void> {
  const svg = drawingArea(page, part);
  await svg.scrollIntoViewIfNeeded();
  const before = Number(await svg.getAttribute('data-stroke-count'));
  const box = await svg.boundingBox();
  if (box === null) throw new Error(`the ${part} drawing area has no box`);
  const at = (t: number): [number, number] => [
    box.x + box.width * (from[0] + (to[0] - from[0]) * t),
    box.y + box.height * (from[1] + (to[1] - from[1]) * t),
  ];
  const [x0, y0] = at(0);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    const [x, y] = at(i / 8);
    await page.mouse.move(x, y, { steps: 2 });
  }
  await page.mouse.up();
  await expect(svg).toHaveAttribute('data-stroke-count', String(before + 1));
}

/** Raises a Part's Done_Flag through its button. */
export async function markDone(page: Page, part: Part): Promise<void> {
  await partRow(page, part).getByRole('button', { name: `Done with ${part}`, exact: true }).click();
  await expect(partRow(page, part)).toHaveAttribute('data-done', 'true');
}

/** The Spirit Meter's visible state text. */
export function meterStateText(page: Page): Locator {
  return page.locator('.rv-spirit-meter .rv-spirit-meter__state');
}

/** The Spirit Meter's unsent count text, e.g. "0 unsent". */
export function meterCountText(page: Page): Locator {
  return page.locator('.rv-spirit-meter .rv-spirit-meter__count');
}

/** The Spirit Meter label: 'Online', 'Connecting' or 'Offline'. */
export async function meterState(page: Page): Promise<string> {
  return ((await meterStateText(page).textContent()) ?? '').trim();
}

/** Waits until the Spirit Meter shows Online. */
export async function expectOnline(page: Page, timeout = 15_000): Promise<void> {
  await expect(meterStateText(page)).toHaveText('Online', { timeout });
}
