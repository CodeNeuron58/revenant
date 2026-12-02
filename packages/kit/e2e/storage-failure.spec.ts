// Save failures in a real browser (task 17.3, Req 4.10, 6.10, 9.10).
// An init script wraps IDBObjectStore `put` and `add`: while the page sets
// `__idbFault.failing`, every call throws a QuotaExceededError, so the room
// database (y-indexeddb) and the kit meta DB (pending rows) both reject their
// writes. Reads are untouched, so the probe (fixtures/store-probe.ts) can show
// what IndexedDB really holds. The doc is opened with `server=none`: nothing
// is ever confirmed, so the Unsent_Count only moves with Local_Changes.
import { expect, test, type Page } from '@playwright/test';

/** STORAGE_RETRY_MS in src/storage-health.ts (Req 4.10). */
const RETRY_MS = 5000;
/** Slack for timers and IndexedDB round trips on a loaded machine. */
const SLACK_MS = 1500;

interface BlockedWrite {
  readonly store: string;
  readonly at: number;
}

interface IdbFault {
  failing: boolean;
  readonly blocked: BlockedWrite[];
}

declare global {
  interface Window {
    __idbFault?: IdbFault;
  }
}

const uid = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

async function openWithFault(page: Page, room: string): Promise<void> {
  await page.addInitScript(() => {
    const fault: IdbFault = { failing: false, blocked: [] };
    window.__idbFault = fault;
    type Write = (this: IDBObjectStore, ...args: unknown[]) => IDBRequest;
    const proto = IDBObjectStore.prototype as unknown as Record<'put' | 'add', Write>;
    for (const name of ['put', 'add'] as const) {
      const original = proto[name];
      proto[name] = function write(this: IDBObjectStore, ...args: unknown[]): IDBRequest {
        if (fault.failing) {
          fault.blocked.push({ store: this.name, at: performance.now() });
          throw new DOMException('Injected IndexedDB write failure', 'QuotaExceededError');
        }
        return original.apply(this, args);
      };
    }
  });
  await page.goto(`/?room=${room}&server=none`);
  await page.waitForFunction(() => window.revenant !== undefined);
  // Let the open settle (ready, and the Device_Id written to the meta DB)
  // before any write is made to fail.
  await page.evaluate(async () => {
    const { doc, probe } = window.revenant;
    await doc.ready;
    for (let i = 0; i < 100 && (await probe.readMetaDeviceId()) === null; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
  });
}

/** Turns failing on, makes Local_Changes, and waits for the `save` Storage_Failure. */
async function failAChange(page: Page): Promise<{ marker: string; unsent: number; failedAt: number }> {
  return page.evaluate(async () => {
    const { doc } = window.revenant;
    const fault = window.__idbFault as IdbFault;
    if (doc.syncStatus().storageFailure !== null) throw new Error('storage failure set before the fault');
    fault.failing = true;
    const marker = `unsaved-${crypto.randomUUID()}`;
    doc.fields.title.set(marker);
    doc.fields.headcount.increment(3);
    const t0 = performance.now();
    while (doc.syncStatus().storageFailure === null) {
      if (performance.now() - t0 > 3000) throw new Error('no storage failure within 3 s of the failed write');
      await new Promise((r) => setTimeout(r, 10));
    }
    return { marker, unsent: doc.syncStatus().unsentCount, failedAt: performance.now() };
  });
}

/** What the page holds in memory and what IndexedDB holds, read through the probe. */
async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const { doc, roomId, fixtureBoard, probe } = window.revenant;
    const [stored, rows] = await Promise.all([
      probe.readStoredValues(fixtureBoard, roomId),
      probe.readPendingRows(roomId),
    ]);
    const status = doc.syncStatus();
    return {
      memory: { title: doc.values().title, headcount: doc.values().headcount },
      stored: { title: stored.title, headcount: stored.headcount },
      rows: rows.length,
      unsent: status.unsentCount,
      storageFailure: status.storageFailure,
    };
  });
}

/** Polls until the Storage_Failure clears; returns `performance.now()` at that moment, or null. */
async function waitForClear(page: Page, timeoutMs: number): Promise<number | null> {
  return page.evaluate(async (limit) => {
    const { doc } = window.revenant;
    const t0 = performance.now();
    while (doc.syncStatus().storageFailure !== null) {
      if (performance.now() - t0 > limit) return null;
      await new Promise((r) => setTimeout(r, 10));
    }
    return performance.now();
  }, timeoutMs);
}

test('4.10, 6.10: a failed write keeps the change; the 5 s retry clears the failure once writes work', async ({ page }) => {
  test.setTimeout(45_000);
  await openWithFault(page, uid('sf-timed'));
  const { marker, unsent, failedAt } = await failAChange(page);

  // While writes fail: the change is in memory and in the Unsent_Count, not in IndexedDB.
  const failing = await snapshot(page);
  expect(failing.storageFailure?.kind).toBe('save');
  expect(failing.storageFailure?.message).not.toBe('');
  expect(failing.memory).toEqual({ title: marker, headcount: 3 });
  expect(unsent).toBeGreaterThan(0);
  expect(failing.unsent).toBe(unsent);
  expect(failing.stored.title).not.toBe(marker);
  expect(failing.stored.headcount).toBe(0);
  expect(failing.rows).toBe(0);

  // The timed retry runs about 5 s later, fails too, and the failure stays.
  const retry = await page.evaluate(
    async ({ after, limit }) => {
      const fault = window.__idbFault as IdbFault;
      const t0 = performance.now();
      for (;;) {
        const hit = fault.blocked.find((b) => b.at >= after);
        if (hit !== undefined) return hit;
        if (performance.now() - t0 > limit) return null;
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    { after: failedAt + RETRY_MS - SLACK_MS, limit: RETRY_MS + SLACK_MS },
  );
  expect(retry).not.toBeNull();
  const firstRetryGap = (retry?.at ?? 0) - failedAt;
  console.log(`[timing] first retry after the failure: ${firstRetryGap.toFixed(0)} ms (interval ${RETRY_MS} ms)`);
  expect(firstRetryGap).toBeLessThan(RETRY_MS + SLACK_MS);
  const stillFailing = await snapshot(page);
  expect(stillFailing.storageFailure?.kind).toBe('save');
  expect(stillFailing.memory).toEqual({ title: marker, headcount: 3 });
  expect(stillFailing.unsent).toBe(unsent);

  // Writes work again. With no further Local_Change, only the timed retry can clear it.
  const healedAt = await page.evaluate(() => {
    (window.__idbFault as IdbFault).failing = false;
    return performance.now();
  });
  const clearedAt = await waitForClear(page, RETRY_MS + 2 * SLACK_MS);
  expect(clearedAt).not.toBeNull();
  const sinceRetry = (clearedAt ?? 0) - (retry?.at ?? 0);
  console.log(`[timing] cleared ${sinceRetry.toFixed(0)} ms after the failed retry (interval ${RETRY_MS} ms)`);
  expect(clearedAt ?? 0).toBeGreaterThan(healedAt);
  expect(sinceRetry).toBeGreaterThan(RETRY_MS - SLACK_MS);
  expect(sinceRetry).toBeLessThan(RETRY_MS + 2 * SLACK_MS);

  // The change really is in IndexedDB now, and still unsent (nothing was confirmed).
  const healed = await snapshot(page);
  expect(healed.storageFailure).toBeNull();
  expect(healed.stored).toEqual({ title: marker, headcount: 3 });
  expect(healed.memory).toEqual({ title: marker, headcount: 3 });
  expect(healed.unsent).toBe(unsent);
  expect(healed.rows).toBeGreaterThan(0);

  // A reload restores the same values and Unsent_Count from IndexedDB alone.
  await page.reload();
  await page.waitForFunction(() => window.revenant !== undefined);
  const reopened = await page.evaluate(async () => {
    const { doc } = window.revenant;
    await doc.ready;
    const s = doc.syncStatus();
    return { title: doc.values().title, headcount: doc.values().headcount, unsent: s.unsentCount, failure: s.storageFailure };
  });
  expect(reopened).toEqual({ title: marker, headcount: 3, unsent, failure: null });
});

test('4.10: a later Local_Change retries at once and clears the failure', async ({ page }) => {
  await openWithFault(page, uid('sf-change'));
  const { marker, unsent } = await failAChange(page);

  const result = await page.evaluate(async () => {
    const { doc } = window.revenant;
    (window.__idbFault as IdbFault).failing = false;
    const t0 = performance.now();
    doc.fields.headcount.increment(2);
    while (doc.syncStatus().storageFailure !== null) {
      if (performance.now() - t0 > 10_000) return { ms: null, unsent: doc.syncStatus().unsentCount };
      await new Promise((r) => setTimeout(r, 10));
    }
    return { ms: performance.now() - t0, unsent: doc.syncStatus().unsentCount };
  });
  expect(result.ms).not.toBeNull();
  console.log(`[timing] cleared ${(result.ms ?? 0).toFixed(0)} ms after the later Local_Change`);
  // Well under the 5 s interval: this was the change-triggered retry, not the timed one.
  expect(result.ms ?? Number.POSITIVE_INFINITY).toBeLessThan(RETRY_MS - SLACK_MS * 2);
  expect(result.unsent).toBeGreaterThan(unsent);

  // Both the failed change and the later one are in IndexedDB.
  const healed = await snapshot(page);
  expect(healed.storageFailure).toBeNull();
  expect(healed.stored).toEqual({ title: marker, headcount: 5 });
  expect(healed.memory).toEqual({ title: marker, headcount: 5 });
  expect(healed.rows).toBeGreaterThan(0);
});

test('4.4, 4.10: after a failed write and recovery, a later change is saved on its own within 1 s', async ({ page }) => {
  await openWithFault(page, uid('sf-later'));
  await failAChange(page);

  // Recover: writes work again and a Local_Change triggers the retry that clears the failure.
  const clearedMs = await page.evaluate(async () => {
    const { doc } = window.revenant;
    (window.__idbFault as IdbFault).failing = false;
    const t0 = performance.now();
    doc.fields.headcount.increment(2);
    while (doc.syncStatus().storageFailure !== null) {
      if (performance.now() - t0 > 10_000) return null;
      await new Promise((r) => setTimeout(r, 10));
    }
    return performance.now() - t0;
  });
  expect(clearedMs).not.toBeNull();

  // A later change, with no close, hide or reload: only the per-update write can store it.
  // A full-state store would replace the rows with one, so the row count shows which write ran.
  const later = await page.evaluate(async () => {
    const { doc, roomId, fixtureBoard, probe } = window.revenant;
    const rowsBefore = (await probe.readStoredUpdates(roomId)).length;
    const marker = `later-${crypto.randomUUID()}`;
    const t0 = performance.now();
    doc.fields.title.set(marker);
    for (;;) {
      const stored = await probe.readStoredValues(fixtureBoard, roomId);
      const ms = performance.now() - t0;
      if (stored.title === marker || ms > 1000) {
        return {
          ms,
          storedTitle: stored.title,
          marker,
          rowsBefore,
          rowsAfter: (await probe.readStoredUpdates(roomId)).length,
          failure: doc.syncStatus().storageFailure,
        };
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  });
  console.log(`[timing] later change in IndexedDB after ${later.ms.toFixed(0)} ms (bound 1000 ms)`);
  expect(later.storedTitle).toBe(later.marker);
  expect(later.ms).toBeLessThanOrEqual(1000);
  expect(later.rowsAfter).toBe(later.rowsBefore + 1);
  expect(later.failure).toBeNull();
});
