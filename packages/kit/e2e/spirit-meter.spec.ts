// The Spirit Meter in a real browser (task 17.6, Req 7.4-7.8), on
// fixtures/spirit-meter.html: the real `<SpiritMeter>` rendered by react-dom
// beside edit controls bound to the fixture board.
//
// Connection_States are driven for real: `online` and `offline` with the stock
// sync server and `context.setOffline`; `connecting` with a routed WebSocket
// that opens but never answers the handshake (the kit stays `connecting` until
// its 10 s handshake timeout, then retries); `offline` also with `server=none`.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { SpiritMeterPageApi } from './fixtures/spirit-meter-window';

type State = 'Online' | 'Connecting' | 'Offline';

/** A ws:// URL nothing listens on; tests route it to a socket that never replies. */
const HUNG_SERVER_URL = 'ws://127.0.0.1:41739';

const uid = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

const meter = (page: Page) => page.locator('#meter-host .rv-spirit-meter');
const stateText = (page: Page) => meter(page).locator('.rv-spirit-meter__state');
const countText = (page: Page) => meter(page).locator('.rv-spirit-meter__count');
const liveRegion = (page: Page) => meter(page).locator('[aria-live]');
const storageBadge = (page: Page) => meter(page).locator('.rv-spirit-meter__storage');

async function openPage(page: Page, room: string, server?: string): Promise<void> {
  const q = new URLSearchParams({ room });
  if (server !== undefined) q.set('server', server);
  await page.goto(`/spirit-meter.html?${q.toString()}`);
  await page.waitForFunction(() => window.spiritMeterPage !== undefined);
  await page.evaluate(() => window.spiritMeterPage!.doc.ready);
}

/** Routes HUNG_SERVER_URL to a socket that opens and never sends a message. */
async function hangServer(page: Page): Promise<void> {
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:41739\//, () => {
    // Not calling connectToServer() keeps the socket mocked: open, silent.
  });
}

async function expectState(page: Page, state: State, timeout = 5_000): Promise<void> {
  await expect(stateText(page)).toHaveText(state, { timeout });
  await expect(liveRegion(page)).toHaveText(state, { timeout: 1_000 });
}

const liveLength = (page: Page) => page.evaluate(() => window.spiritMeterPage!.liveRecords.length);
const records = (page: Page, key: 'liveRecords' | 'countRecords', from: number) =>
  page.evaluate(({ key, from }) => window.spiritMeterPage![key].slice(from).map((r) => r.text), { key, from });

async function status(page: Page) {
  return page.evaluate(() => {
    const s = window.spiritMeterPage!.doc.syncStatus();
    return { connection: s.connection, unsent: s.unsentCount, storageFailure: s.storageFailure?.kind ?? null };
  });
}

async function values(page: Page) {
  return page.evaluate(() => {
    const doc = (window.spiritMeterPage as SpiritMeterPageApi).doc;
    return { title: doc.values().title, headcount: doc.values().headcount, items: doc.collection('items').ids().length };
  });
}

/** Zero axe violations on the whole page; logs the result for the report. */
async function expectNoAxeViolations(page: Page, label: string): Promise<void> {
  const result = await new AxeBuilder({ page }).analyze();
  const inMeter = await new AxeBuilder({ page }).include('#meter-host').analyze();
  console.log(
    `[axe] ${label}: page ${result.violations.length} violations, ${result.passes.length} passes; ` +
      `meter ${inMeter.violations.length} violations, ${inMeter.passes.length} passes`,
  );
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  expect(inMeter.violations).toEqual([]);
}

/** Req 7.5: every edit control is enabled, uncovered, and its edit lands in the local doc. */
async function expectControlsEditable(page: Page): Promise<void> {
  for (const id of ['title-input', 'add-person', 'add-item']) {
    const control = page.locator(`#${id}`);
    await expect(control).toBeVisible();
    await expect(control).toBeEnabled();
    // Nothing (spinner, modal, overlay) sits on top of the control.
    const onTop = await control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top !== null && (top === el || el.contains(top));
    });
    expect(onTop, `#${id} is covered`).toBe(true);
  }
  await expect(page.locator('#title-input')).toBeEditable();
  const before = await values(page);
  const title = `edited-${crypto.randomUUID().slice(0, 8)}`;
  await page.locator('#title-input').fill(title);
  await page.locator('#add-person').click();
  await page.locator('#add-item').click();
  expect(await values(page)).toEqual({ title, headcount: before.headcount + 1, items: before.items + 1 });
  await expect(page.locator('#title-input')).toHaveValue(title);
}

/** Req 7.5: tabbing through the page never lands in the meter, and the meter has no tab stop. */
async function expectMeterNeverFocused(page: Page): Promise<void> {
  const markup = await meter(page).evaluate((el) => ({
    tabindexed: [el, ...el.querySelectorAll('*')].filter((n) => n.hasAttribute('tabindex')).length,
    role: el.getAttribute('role'),
    svgFocusable: el.querySelector('svg')?.getAttribute('focusable') ?? null,
  }));
  expect(markup).toEqual({ tabindexed: 0, role: null, svgFocusable: 'false' });

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen: string[] = [];
  // Three controls; extra presses wrap past the end of the page and back.
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const active = document.activeElement;
      const m = document.querySelector('#meter-host .rv-spirit-meter');
      return { id: active?.id || active?.tagName || 'none', inMeter: m !== null && active !== null && m.contains(active) };
    });
    expect(focus.inMeter, `Tab ${i + 1} focused the meter`).toBe(false);
    seen.push(focus.id);
  }
  // The walk did reach every control, so it really passed the meter.
  expect(seen).toEqual(expect.arrayContaining(['title-input', 'add-person', 'add-item']));
}

/** The visible and accessible text carry state, count and last sync (Req 7.4). */
async function expectReadableText(page: Page, state: State): Promise<void> {
  const snapshot = await meter(page).ariaSnapshot();
  expect(snapshot).toContain(state);
  expect(snapshot).toMatch(/\d+\+? unsent/);
  expect(snapshot).toMatch(/Never synced|Last synced \d{2}:\d{2}/);
}

/**
 * Runs `check` and returns true only if the meter showed `state` for the whole
 * run: shown at the start, no live-region change during it, shown at the end.
 */
async function heldState(page: Page, state: State, check: () => Promise<void>): Promise<boolean> {
  await expectState(page, state, 15_000);
  const from = await liveLength(page);
  await check();
  const during = await records(page, 'liveRecords', from);
  return during.length === 0 && (await liveRegion(page).textContent()) === state;
}

/**
 * Runs every check while the meter shows `state`. A check that a real state
 * change interrupted (the `connecting` handshake timeout) runs once more
 * after the state returns.
 */
async function checkState(page: Page, state: State): Promise<void> {
  const checks: Array<[string, () => Promise<void>]> = [
    ['text', () => expectReadableText(page, state)],
    ['axe', () => expectNoAxeViolations(page, state)],
    ['focus', () => expectMeterNeverFocused(page)],
    ['controls', () => expectControlsEditable(page)],
  ];
  for (const [name, check] of checks) {
    if (await heldState(page, state, check)) continue;
    console.log(`[state] ${state} changed during the ${name} check; running it again`);
    expect(await heldState(page, state, check), `${state} did not hold through the ${name} check`).toBe(true);
  }
}

test.describe('7.4, 7.5: every Connection_State', () => {
  test('online, then offline through the network, with the stock server', async ({ page, context }) => {
    await openPage(page, uid('sm-online'));
    await checkState(page, 'Online');
    await expect.poll(async () => (await status(page)).unsent, { timeout: 5_000 }).toBe(0);
    await expect(meter(page).locator('.rv-spirit-meter__last-sync')).toHaveText(/^Last synced \d{2}:\d{2}$/);

    await context.setOffline(true);
    await checkState(page, 'Offline');
    expect((await status(page)).unsent).toBeGreaterThan(0);
    await context.setOffline(false);
    await expectState(page, 'Online');
  });

  test('offline with no sync server', async ({ page }) => {
    await openPage(page, uid('sm-none'), 'none');
    await checkState(page, 'Offline');
    await expect(meter(page).locator('.rv-spirit-meter__last-sync')).toHaveText('Never synced');
  });

  test('connecting while the server never answers the handshake', async ({ page }) => {
    test.setTimeout(60_000);
    await hangServer(page);
    await openPage(page, uid('sm-hung'), HUNG_SERVER_URL);
    await checkState(page, 'Connecting');
  });
});

test('7.5, 7.7: the live region announces state changes only, and focus stays put', async ({ page, context }) => {
  await openPage(page, uid('sm-live'));
  await expectState(page, 'Online');
  await expect(liveRegion(page)).toHaveAttribute('aria-live', 'polite');
  await expect.poll(async () => (await status(page)).unsent, { timeout: 5_000 }).toBe(0);

  // Online count changes (up, then down on Confirmation): no announcement.
  let mark = await liveLength(page);
  await page.locator('#add-person').click();
  await page.locator('#add-person').click();
  await expect.poll(async () => (await status(page)).unsent, { timeout: 5_000 }).toBe(0);
  await expect(countText(page)).toHaveText('0 unsent');
  expect(await records(page, 'liveRecords', mark)).toEqual([]);

  // State change: online to offline is announced once, without moving focus.
  mark = await liveLength(page);
  await page.locator('#title-input').focus();
  await context.setOffline(true);
  await expectState(page, 'Offline');
  expect(await records(page, 'liveRecords', mark)).toEqual(['Offline']);
  await expect(page.locator('#title-input')).toBeFocused();

  // Offline count changes: the count text moves, the live region does not.
  mark = await liveLength(page);
  const countMark = (await records(page, 'countRecords', 0)).length;
  for (let i = 0; i < 5; i++) await page.locator('#add-person').click();
  await page.locator('#add-item').click();
  await expect(countText(page)).toHaveText('6 unsent');
  expect((await records(page, 'countRecords', countMark)).length).toBeGreaterThan(0);
  expect(await records(page, 'liveRecords', mark)).toEqual([]);

  // Back online: Connecting (if it rendered) then Online; the count drains to 0 silently.
  mark = await liveLength(page);
  await page.locator('#title-input').focus();
  await context.setOffline(false);
  await expectState(page, 'Online');
  await expect(countText(page)).toHaveText('0 unsent', { timeout: 5_000 });
  const back = await records(page, 'liveRecords', mark);
  expect([['Connecting', 'Online'], ['Online']]).toContainEqual(back);
  await expect(page.locator('#title-input')).toBeFocused();
  console.log(`[live] announcements on reconnect: ${JSON.stringify(back)}`);
});

test('7.6: the storage badge shows beside the state and count until the failure clears', async ({ page }) => {
  // As in storage-failure.spec.ts: while `__idbFault.failing`, IndexedDB put/add throw.
  await page.addInitScript(() => {
    const fault = { failing: false };
    (window as unknown as { __idbFault: typeof fault }).__idbFault = fault;
    type Write = (this: IDBObjectStore, ...args: unknown[]) => IDBRequest;
    const proto = IDBObjectStore.prototype as unknown as Record<'put' | 'add', Write>;
    for (const name of ['put', 'add'] as const) {
      const original = proto[name];
      proto[name] = function write(this: IDBObjectStore, ...args: unknown[]): IDBRequest {
        if (fault.failing) throw new DOMException('Injected IndexedDB write failure', 'QuotaExceededError');
        return original.apply(this, args);
      };
    }
  });
  const setFailing = (on: boolean) =>
    page.evaluate((v) => {
      (window as unknown as { __idbFault: { failing: boolean } }).__idbFault.failing = v;
    }, on);

  await openPage(page, uid('sm-storage'));
  await expectState(page, 'Online');
  await expect(storageBadge(page)).toHaveCount(0);
  const liveMark = await liveLength(page);

  await setFailing(true);
  await page.locator('#add-person').click();
  await expect(storageBadge(page)).toHaveText('Not saving on this device', { timeout: 3_000 });
  expect((await status(page)).storageFailure).toBe('save');

  // State and count stay visible, in the same meter as the badge, each with its own text.
  await expect(stateText(page)).toBeVisible();
  await expect(stateText(page)).toHaveText('Online');
  await expect(countText(page)).toBeVisible();
  await expect(countText(page)).toHaveText(`${(await status(page)).unsent} unsent`);
  const layout = await meter(page).evaluate((el) => {
    const kids = [...el.children].map((c) => c.className.toString());
    return { kids, badgeText: el.querySelector('.rv-spirit-meter__storage')?.textContent };
  });
  expect(layout.kids).toEqual(
    expect.arrayContaining(['rv-spirit-meter__state', 'rv-spirit-meter__count', 'rv-spirit-meter__storage']),
  );
  const snapshot = await meter(page).ariaSnapshot();
  expect(snapshot).toContain('Not saving on this device');
  expect(snapshot).toContain('Online');
  await expectNoAxeViolations(page, 'Online + storage failure');
  await expectMeterNeverFocused(page);
  await expectControlsEditable(page);
  await expect(storageBadge(page)).toBeVisible();

  // Writes work again; the next Local_Change retries at once and the badge goes.
  await setFailing(false);
  await page.locator('#add-person').click();
  await expect(storageBadge(page)).toHaveCount(0, { timeout: 3_000 });
  expect((await status(page)).storageFailure).toBeNull();
  // A storage failure is not a Connection_State change: nothing was announced.
  expect(await records(page, 'liveRecords', liveMark)).toEqual([]);
});

test.describe('7.8: reduced motion removes animation and keeps the same text', () => {
  /** Every running animation or transition in the meter, plus the animated icon parts' computed names. */
  const motion = (page: Page) =>
    meter(page).evaluate((el) => {
      const parts = [...el.querySelectorAll('.rv-spirit-meter__flame, .rv-spirit-meter__ghost')].map((p) => {
        const cs = getComputedStyle(p);
        return { part: p.getAttribute('class'), animation: cs.animationName, transition: cs.transitionDuration };
      });
      return { running: el.getAnimations({ subtree: true }).length, parts };
    });
  const text = (page: Page) =>
    meter(page).evaluate((el) =>
      [...el.querySelectorAll('span')].map((s) => s.textContent).join(' | '),
    );

  for (const c of [
    { state: 'Connecting' as const, part: 'rv-spirit-meter__flame', name: 'flicker' },
    { state: 'Offline' as const, part: 'rv-spirit-meter__ghost', name: 'drift' },
  ]) {
    test(`${c.state}: ${c.name} runs only without reduced motion`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      if (c.state === 'Connecting') {
        await hangServer(page);
        await openPage(page, uid('sm-motion'), HUNG_SERVER_URL);
      } else {
        await openPage(page, uid('sm-motion'), 'none');
      }
      await expectState(page, c.state);
      const animated = await motion(page);
      expect(animated.running).toBeGreaterThan(0);
      expect(animated.parts).toEqual([{ part: c.part, animation: c.name, transition: '0s' }]);
      const animatedText = await text(page);

      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(async () => (await motion(page)).running, { timeout: 1_000 }).toBe(0);
      expect((await motion(page)).parts).toEqual([{ part: c.part, animation: 'none', transition: '0s' }]);
      await expectState(page, c.state, 1_000);
      expect(await text(page)).toBe(animatedText);
      await expectNoAxeViolations(page, `${c.state}, reduced motion`);

      // A fresh load with reduced motion already on starts without animation.
      await page.reload();
      await page.waitForFunction(() => window.spiritMeterPage !== undefined);
      await expectState(page, c.state);
      expect(await motion(page)).toEqual({ running: 0, parts: [{ part: c.part, animation: 'none', transition: '0s' }] });
    });
  }
});
