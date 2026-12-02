// Local_Store in a real browser (task 17.2, Req 4.1-4.5, 4.9, 4.11, 4.12, 9.10).
// Real IndexedDB through y-indexeddb and the kit meta DB; stored data is read
// back through the probe's own connections (fixtures/store-probe.ts). Where a
// criterion says "with no network", the browser context is taken offline
// after the fixture page has loaded and the doc is opened with the sync
// server URL set.
import { expect, test, type Page } from '@playwright/test';
import { SYNC_SERVER_PORT } from './env';

/** Req 4.2, 4.3, 4.9. */
const READY_BOUND_MS = 2000;
/** Req 4.4. */
const SAVE_BOUND_MS = 1000;
/** ROW_DEBOUNCE_MS in src/indexeddb-local-store.ts: a hidden page must not wait for it (Req 4.12). */
const ROW_DEBOUNCE_MS = 250;
/** Req 4.2: "up to 5 MB". */
const FIVE_MB = 5 * 1024 * 1024;

const DEFAULTS = { title: 'Fixture board', headcount: 0, alertLevel: 0, items: {} };

interface WsRecord {
  readonly url: string;
  readonly at: number;
  readonly readyAt: number | null;
  readonly title: string | null;
  readonly headcount: number | null;
}

declare global {
  interface Window {
    __wsLog?: WsRecord[];
  }
}

const uid = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

async function openFixture(page: Page, query: string): Promise<void> {
  await page.goto(`/?${query}`);
  await page.waitForFunction(() => window.revenant !== undefined);
}

function timing(label: string, ms: number, bound: number): void {
  console.log(`[timing] ${label}: ${ms.toFixed(1)} ms (bound ${bound} ms)`);
}

test('4.1: the saved Replica is loaded before any sync WebSocket is constructed', async ({ page }) => {
  const room = uid('ls-first');
  await openFixture(page, `room=${room}&server=none`);
  await page.evaluate(async () => {
    const { doc, closeDoc } = window.revenant;
    await doc.ready;
    doc.fields.title.set('Saved before the network');
    doc.fields.headcount.increment(4);
    await closeDoc(doc);
  });

  // Record every WebSocket construction, with what the page doc held at that moment.
  await page.addInitScript(() => {
    const log: WsRecord[] = [];
    window.__wsLog = log;
    const Native = window.WebSocket;
    class RecordingWebSocket extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        const r = window.revenant as typeof window.revenant | undefined;
        log.push({
          url: String(url),
          at: performance.now(),
          readyAt: r?.timeline.readyAt ?? null,
          title: r ? r.doc.values().title : null,
          headcount: r ? r.doc.values().headcount : null,
        });
        super(url, protocols);
      }
    }
    window.WebSocket = RecordingWebSocket;
  });

  await openFixture(page, `room=${room}`);
  const port = `:${SYNC_SERVER_PORT}`;
  await page.waitForFunction((p) => (window.__wsLog ?? []).some((w) => w.url.includes(p)), port);
  const { log, readyAt } = await page.evaluate(() => ({
    log: window.__wsLog ?? [],
    readyAt: window.revenant.timeline.readyAt,
  }));
  const first = log.find((w) => w.url.includes(port));
  expect(first).toBeDefined();
  expect(readyAt).not.toBeNull();
  expect(first?.readyAt).toBe(readyAt);
  expect(first?.at ?? 0).toBeGreaterThanOrEqual(readyAt ?? Number.POSITIVE_INFINITY);
  expect({ title: first?.title, headcount: first?.headcount }).toEqual({
    title: 'Saved before the network',
    headcount: 4,
  });
});

test('4.2: a stored 5 MB Replica is ready within 2 s, exactly once, with no network', async ({ page, context }) => {
  test.setTimeout(60_000);
  const room = uid('ls-big');
  await openFixture(page, `room=${uid('ls-host')}&server=none`);
  const stored = await page.evaluate(async (bigRoom) => {
    const { openDoc, closeDoc, fixtureBoard, probe } = window.revenant;
    const doc = openDoc(fixtureBoard, { roomId: bigRoom });
    await doc.ready;
    // 50 labels of 104,000 random letters: about 5.2 MB of state, under 5 MiB.
    const letters = (n: number): string => {
      let s = '';
      for (let i = 0; i < n; i += 8192) {
        // getRandomValues fills at most 64 KiB per call.
        const bytes = crypto.getRandomValues(new Uint8Array(Math.min(8192, n - i)));
        s += String.fromCharCode(...Array.from(bytes, (b) => 97 + (b % 26)));
      }
      return s;
    };
    for (let i = 0; i < 50; i++) doc.collection('items').create({ label: letters(104_000) });
    doc.fields.title.set('Big board');
    await closeDoc(doc);
    return probe.storedBytes(bigRoom);
  }, room);
  expect(stored).toBeGreaterThan(5_000_000);
  expect(stored).toBeLessThanOrEqual(FIVE_MB);

  // Fresh page memory; then no network while the doc opens with a server URL.
  await page.reload();
  await page.waitForFunction(() => window.revenant !== undefined);
  await context.setOffline(true);
  const result = await page.evaluate(async (bigRoom) => {
    const { openDoc, closeDoc, fixtureBoard, syncServerUrl } = window.revenant;
    let readyCalls = 0;
    const t0 = performance.now();
    const doc = openDoc(fixtureBoard, { roomId: bigRoom, serverUrl: syncServerUrl });
    doc.onReady(() => {
      readyCalls += 1;
    });
    await doc.ready;
    const ms = performance.now() - t0;
    const values = doc.values();
    const labels = Object.values(values.items).map((r) => r.label.length);
    await new Promise((r) => setTimeout(r, 300));
    const out = {
      ms,
      readyCalls,
      title: values.title,
      records: labels.length,
      labelChars: labels.reduce((a, b) => a + b, 0),
      storageFailure: doc.syncStatus().storageFailure,
      connection: doc.syncStatus().connection,
    };
    await closeDoc(doc);
    return out;
  }, room);
  timing('4.2 ready, stored 5 MB Replica, offline', result.ms, READY_BOUND_MS);
  expect(result.ms).toBeLessThan(READY_BOUND_MS);
  expect(result.readyCalls).toBe(1);
  expect(result).toMatchObject({ title: 'Big board', records: 50, labelChars: 50 * 104_000, storageFailure: null });
  expect(result.connection).not.toBe('online');
});

test('4.3: an empty room is ready within 2 s, exactly once, with defaults and no network', async ({ page, context }) => {
  await openFixture(page, `room=${uid('ls-host')}&server=none`);
  await context.setOffline(true);
  const result = await page.evaluate(async (emptyRoom) => {
    const { openDoc, closeDoc, fixtureBoard, syncServerUrl } = window.revenant;
    let readyCalls = 0;
    const t0 = performance.now();
    const doc = openDoc(fixtureBoard, { roomId: emptyRoom, serverUrl: syncServerUrl });
    doc.onReady(() => {
      readyCalls += 1;
    });
    await doc.ready;
    const ms = performance.now() - t0;
    const values = doc.values();
    await new Promise((r) => setTimeout(r, 300));
    const out = { ms, readyCalls, values, storageFailure: doc.syncStatus().storageFailure };
    await closeDoc(doc);
    return out;
  }, uid('ls-empty'));
  timing('4.3 ready, empty room, offline', result.ms, READY_BOUND_MS);
  expect(result.ms).toBeLessThan(READY_BOUND_MS);
  expect(result.readyCalls).toBe(1);
  expect(result.values).toEqual(DEFAULTS);
  expect(result.storageFailure).toBeNull();
});

test('4.4: a Local_Change is in IndexedDB within 1 s, with no network', async ({ page, context }) => {
  const room = uid('ls-save');
  await openFixture(page, `room=${room}`);
  await context.setOffline(true);
  const ms = await page.evaluate(async () => {
    const { doc, roomId, fixtureBoard, probe } = window.revenant;
    await doc.ready;
    const marker = `saved-${crypto.randomUUID()}`;
    doc.fields.title.set(marker);
    doc.fields.headcount.increment(5);
    const t0 = performance.now();
    for (;;) {
      const stored = await probe.readStoredValues(fixtureBoard, roomId);
      const elapsed = performance.now() - t0;
      if (stored.title === marker && stored.headcount === 5) return elapsed;
      if (elapsed > 5000) return null;
    }
  });
  expect(ms).not.toBeNull();
  timing('4.4 change visible in IndexedDB', ms ?? 0, SAVE_BOUND_MS);
  expect(ms ?? Number.POSITIVE_INFINITY).toBeLessThan(SAVE_BOUND_MS);
});

// Fixed seeds so a failure replays (count 0 and 200 are the bounds of Req 4.5).
const ROUND_TRIP_CASES = [
  { seed: 1, count: 0 },
  { seed: 7, count: 1 },
  { seed: 42, count: 57 },
  { seed: 31337, count: 143 },
  { seed: 2026, count: 200 },
] as const;

for (const { seed, count } of ROUND_TRIP_CASES) {
  test(`4.5: close and reopen keeps every value (seed ${seed}, ${count} changes)`, async ({ page }) => {
    const room = uid(`ls-rt-${seed}`);
    await openFixture(page, `room=${uid('ls-host')}&server=none`);
    const before = await page.evaluate(
      async ({ roomId, seed: s, count: n }) => {
        const { openDoc, closeDoc, allPolicies, applySeededEdits, probe } = window.revenant;
        const doc = openDoc(allPolicies, { roomId });
        await doc.ready;
        const edited = applySeededEdits(doc, s, n);
        const values = probe.canon(doc.values());
        await closeDoc(doc);
        return { edited, values, storageFailure: doc.syncStatus().storageFailure };
      },
      { roomId: room, seed, count },
    );
    expect(before.storageFailure).toBeNull();
    if (count === 200) expect(before.edited).toEqual(['lww', 'counter', 'max', 'set', 'text', 'log', 'claim']);

    await page.reload();
    await page.waitForFunction(() => window.revenant !== undefined);
    const after = await page.evaluate(async (roomId) => {
      const { openDoc, closeDoc, allPolicies, probe } = window.revenant;
      const doc = openDoc(allPolicies, { roomId });
      await doc.ready;
      const out = { values: probe.canon(doc.values()), storageFailure: doc.syncStatus().storageFailure };
      await closeDoc(doc);
      return out;
    }, room);
    expect(after.storageFailure).toBeNull();
    expect(after.values).toBe(before.values);
  });
}

test('4.9: IndexedDB blocked on open gives ready with defaults within 2 s and a load failure', async ({ page }) => {
  // Every IndexedDB open hangs: no success, error, upgrade or blocked event ever fires.
  await page.addInitScript(() => {
    IDBFactory.prototype.open = function open(): IDBOpenDBRequest {
      const request = {
        result: undefined,
        error: null,
        readyState: 'pending',
        source: null,
        transaction: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => true,
      };
      return request as unknown as IDBOpenDBRequest;
    };
  });
  await openFixture(page, `room=${uid('ls-blocked')}&server=none`);
  await page.waitForFunction(() => window.revenant.timeline.readyAt !== null, undefined, { timeout: 10_000 });
  const result = await page.evaluate(async () => {
    const { doc, timeline } = window.revenant;
    await new Promise((r) => setTimeout(r, 300));
    const values = doc.values();
    const storageFailure = doc.syncStatus().storageFailure;
    doc.fields.headcount.increment(2);
    doc.fields.title.set('Edited in memory');
    return {
      ms: (timeline.readyAt ?? Number.POSITIVE_INFINITY) - timeline.openedAt,
      readyCalls: timeline.readyCalls,
      values,
      storageFailure,
      afterEdit: { title: doc.values().title, headcount: doc.values().headcount },
    };
  });
  timing('4.9 ready, IndexedDB open hangs', result.ms, READY_BOUND_MS);
  expect(result.ms).toBeLessThan(READY_BOUND_MS);
  expect(result.readyCalls).toBe(1);
  expect(result.values).toEqual(DEFAULTS);
  expect(result.storageFailure?.kind).toBe('load');
  expect(result.storageFailure?.message).not.toBe('');
  expect(result.afterEdit).toEqual({ title: 'Edited in memory', headcount: 2 });
});

test('4.11: the Device_Id is reused across reloads and rooms', async ({ page, context, browser }) => {
  await openFixture(page, `room=${uid('ls-dev-a')}&server=none`);
  const first = await page.evaluate(async () => {
    const { doc, probe } = window.revenant;
    await doc.ready;
    // The meta DB copy is written in the background after open.
    let meta: string | null = null;
    for (let i = 0; i < 100 && meta === null; i++) {
      meta = await probe.readMetaDeviceId();
      if (meta === null) await new Promise((r) => setTimeout(r, 20));
    }
    return { id: doc.deviceId, meta, local: localStorage.getItem('revenant.deviceId') };
  });
  expect(first.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(first.meta).toBe(first.id);
  expect(first.local).toBe(first.id);

  const idOf = async (p: Page): Promise<string> => p.evaluate(() => window.revenant.doc.deviceId);
  await page.reload();
  await page.waitForFunction(() => window.revenant !== undefined);
  expect(await idOf(page)).toBe(first.id);

  await openFixture(page, `room=${uid('ls-dev-b')}&server=none`);
  expect(await idOf(page)).toBe(first.id);

  const second = await context.newPage();
  await openFixture(second, `room=${uid('ls-dev-c')}&server=none`);
  expect(await idOf(second)).toBe(first.id);
  await second.close();

  // A different device (fresh browser storage) gets its own id.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await openFixture(otherPage, `room=${uid('ls-dev-d')}&server=none`);
  expect(await idOf(otherPage)).not.toBe(first.id);
  await other.close();
});

test('4.12: closing writes pending changes and rows before it resolves', async ({ page }) => {
  await openFixture(page, `room=${uid('ls-close')}&server=none`);
  const result = await page.evaluate(async () => {
    const { doc, roomId, closeDoc, openDoc, fixtureBoard, probe } = window.revenant;
    await doc.ready;
    const marker = `closed-${crypto.randomUUID()}`;
    doc.fields.title.set(marker);
    doc.fields.headcount.increment(3);
    const unsent = doc.syncStatus().unsentCount;
    const t0 = performance.now();
    await closeDoc(doc);
    const closeMs = performance.now() - t0;
    // Read at once: no waiting after close resolved.
    const [stored, rows] = await Promise.all([
      probe.readStoredValues(fixtureBoard, roomId),
      probe.readPendingRows(roomId),
    ]);
    const reopened = openDoc(fixtureBoard, { roomId });
    await reopened.ready;
    const reopenedUnsent = reopened.syncStatus().unsentCount;
    await closeDoc(reopened);
    return {
      marker,
      closeMs,
      stored: { title: stored.title, headcount: stored.headcount },
      rows: rows.length,
      unsent,
      reopenedUnsent,
      storageFailure: doc.syncStatus().storageFailure,
    };
  });
  timing('4.12 closeDoc duration', result.closeMs, ROW_DEBOUNCE_MS);
  expect(result.stored).toEqual({ title: result.marker, headcount: 3 });
  expect(result.rows).toBeGreaterThan(0);
  expect(result.unsent).toBeGreaterThan(0);
  expect(result.reopenedUnsent).toBe(result.unsent);
  expect(result.storageFailure).toBeNull();
});

test('4.12: a hidden page writes pending rows at once, without the debounce', async ({ page }) => {
  await openFixture(page, `room=${uid('ls-hide')}&server=none`);
  const result = await page.evaluate(async () => {
    const { doc, roomId, fixtureBoard, probe } = window.revenant;
    await doc.ready;
    const marker = `hidden-${crypto.randomUUID()}`;
    doc.fields.title.set(marker);
    doc.fields.headcount.increment(2);
    const t0 = performance.now();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    let rows = 0;
    let ms: number | null = null;
    while (performance.now() - t0 < 3000) {
      rows = (await probe.readPendingRows(roomId)).length;
      if (rows > 0) {
        ms = performance.now() - t0;
        break;
      }
    }
    const stored = await probe.readStoredValues(fixtureBoard, roomId);
    return { marker, ms, rows, stored: { title: stored.title, headcount: stored.headcount } };
  });
  expect(result.ms).not.toBeNull();
  timing('4.12 rows written after page hide', result.ms ?? 0, ROW_DEBOUNCE_MS);
  expect(result.ms ?? Number.POSITIVE_INFINITY).toBeLessThan(ROW_DEBOUNCE_MS);
  expect(result.stored).toEqual({ title: result.marker, headcount: 2 });
});
