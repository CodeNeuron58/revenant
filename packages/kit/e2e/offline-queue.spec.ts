// Offline queue in a real browser (task 17.4, Req 6.1, 6.4, 7.3, 9.10).
// The host page opens with `server=none`; the network is then taken offline
// and the queue room is opened in the page with the sync server URL set, so
// its Connection_State stays `offline` or `connecting` throughout. 10,000
// Local_Changes are made in synchronous batches, and every change must be
// saved within 1 s of being applied, timed from the batch's first change.
// A batch counts as saved when IndexedDB
// reports `complete` for the room DB's one write per change (y-indexeddb) and
// for the next pending-rows write (kit meta DB); an init script records those
// commit events without changing any call. The probe
// (fixtures/store-probe.ts) then reads IndexedDB through its own connections
// to check the stored values and pending rows. The probe is not used for
// timing: decoding the stored room costs it hundreds of milliseconds.
// The doc is then closed, the page reloaded, and the room reopened offline
// with a WebSocket recorder in place: the restored Unsent_Count must be there
// when the first sync socket is constructed.
import { expect, test, type Page } from '@playwright/test';
import type { RevenantDoc } from '../src/index';
import { SYNC_SERVER_PORT } from './env';
import type { FixtureSchema } from './fixtures/revenant-window';

/** Req 6.1: at least 10,000 Unsent_Changes held at once. */
const TOTAL_CHANGES = 10_000;
/**
 * Changes per synchronous batch. Every change of a batch must be saved within
 * SAVE_BOUND_MS of the batch's first change. y-indexeddb commits one IndexedDB
 * transaction per change (about 0.5-0.8 ms each here), so a 1,000-change burst
 * takes 0.6-0.8 s to commit on its own; 250 keeps the burst well inside 1 s.
 */
const BATCH_SIZE = 250;
/** The probe decodes the whole stored room, so it checks contents every 1,000 changes. */
const PROBE_EVERY = 1_000;
/** Req 6.1: saved to the Local_Store within 1 s of the change. */
const SAVE_BOUND_MS = 1000;

interface QueueWsRecord {
  readonly url: string;
  readonly at: number;
  readonly readyAt: number | null;
  readonly unsent: number | null;
}

interface QueueHandle {
  readonly doc: RevenantDoc<FixtureSchema>;
  readyAt: number | null;
  unsentAtReady: number | null;
}

/** One readwrite IndexedDB transaction the page opened. */
interface IdbWrite {
  readonly db: string;
  readonly stores: readonly string[];
  readonly at: number;
  doneAt: number | null;
  outcome: 'complete' | 'abort' | 'error' | null;
}

interface BatchResult {
  readonly applyMs: number;
  readonly savedAfterBatchMs: number | null;
  readonly savedAfterFirstChangeMs: number | null;
  readonly notCommitted: number;
  readonly roomWrites: number;
  /** Where the save time went, relative to the end of the batch. */
  readonly diag: string;
  readonly errors: number;
  readonly unsent: number;
  readonly connection: string;
  /** Probe reading, only on batches that end at a multiple of PROBE_EVERY. */
  readonly stored: Readonly<Record<string, unknown>> | null;
  readonly want: Readonly<Record<string, unknown>> | null;
}

declare global {
  interface Window {
    __queue?: QueueHandle;
    __queueWsLog?: QueueWsRecord[];
    __idbWrites?: IdbWrite[];
  }
}

/** Records when each readwrite transaction commits. Observes only: every call goes through unchanged. */
async function recordIdbWrites(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const writes: IdbWrite[] = [];
    window.__idbWrites = writes;
    const native = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function transaction(
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase['transaction']>
    ): IDBTransaction {
      const tx = native.apply(this, args);
      if (tx.mode === 'readwrite') {
        const w: IdbWrite = { db: this.name, stores: [...tx.objectStoreNames], at: performance.now(), doneAt: null, outcome: null };
        writes.push(w);
        const done = (outcome: 'complete' | 'abort' | 'error') => () => {
          if (w.outcome !== null) return;
          w.doneAt = performance.now();
          w.outcome = outcome;
        };
        tx.addEventListener('complete', done('complete'));
        tx.addEventListener('abort', done('abort'));
        tx.addEventListener('error', done('error'));
      }
      return tx;
    };
  });
}

const uid = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

async function openHost(page: Page): Promise<void> {
  await page.goto(`/?room=${uid('oq-host')}&server=none`);
  await page.waitForFunction(() => window.revenant !== undefined);
}

/** Opens `room` in the page with the sync server URL, keeps it on `window.__queue`, and mounts its Spirit Meter. */
async function openQueue(page: Page, room: string): Promise<{ connection: string; unsent: number }> {
  return page.evaluate(async (roomId) => {
    const { openDoc, fixtureBoard, syncServerUrl, mountSpiritMeter } = window.revenant;
    const doc = openDoc(fixtureBoard, { roomId, serverUrl: syncServerUrl });
    const q: QueueHandle = { doc, readyAt: null, unsentAtReady: null };
    window.__queue = q;
    doc.onReady(() => {
      q.readyAt = performance.now();
      q.unsentAtReady = doc.syncStatus().unsentCount;
    });
    const host = document.createElement('div');
    host.id = 'queue-meter';
    document.body.append(host);
    mountSpiritMeter(doc, host);
    await doc.ready;
    return { connection: doc.syncStatus().connection, unsent: doc.syncStatus().unsentCount };
  }, room);
}

test('6.1, 6.4, 7.3: 10,000 offline changes are saved per batch, shown as 999+, and restored before the network', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const room = uid('oq-room');
  await recordIdbWrites(page);
  await openHost(page);
  await context.setOffline(true);
  const opened = await openQueue(page, room);
  expect(opened.connection).not.toBe('online');
  expect(opened.unsent).toBe(0);

  // Batches of Local_Changes: per 10, 8 counter increments, 1 lww title and 1 item create.
  const batches: BatchResult[] = [];
  for (let from = 0; from < TOTAL_CHANGES; from += BATCH_SIZE) {
    const batch = await page.evaluate(
      async ({ from: first, size, limit, checkEvery }) => {
        const { fixtureBoard, probe } = window.revenant;
        const doc = window.__queue!.doc;
        const roomId = doc.roomId;
        const writes = window.__idbWrites!;
        let errors = 0;
        const t0 = performance.now();
        for (let i = first; i < first + size; i++) {
          try {
            const kind = i % 10;
            if (kind === 8) doc.fields.title.set(`title-${i}`);
            else if (kind === 9) doc.collection('items').create({ label: `item-${i}` });
            else doc.fields.headcount.increment(1);
          } catch {
            errors += 1;
          }
        }
        const applied = performance.now();
        const unsent = doc.syncStatus().unsentCount;
        // The batch's room writes are the ones opened before the next macrotask; y-indexeddb's
        // trim runs from a 1 s timer, so it cannot be among them.
        await new Promise((r) => setTimeout(r, 0));
        const mark = performance.now();
        const room = writes.filter((w) => w.db === roomId && w.at >= t0 && w.at <= mark);

        // Saved: the room DB's write of every change and the next pending-rows write have committed.
        let savedAt: number | null = null;
        let diag = '';
        while (performance.now() - applied < limit) {
          const rows = writes.filter((w) => w.db === 'revenant-kit' && w.stores.includes('pending') && w.at >= t0);
          const rowsDone = rows.find((w) => w.doneAt !== null);
          if (room.every((w) => w.doneAt !== null) && rowsDone !== undefined) {
            const roomDone = Math.max(...room.map((w) => w.doneAt!));
            savedAt = Math.max(rowsDone.doneAt!, roomDone);
            diag = `room writes done +${(roomDone - applied).toFixed(0)}, rows write opened +${(rowsDone.at - applied).toFixed(0)} done +${(rowsDone.doneAt! - applied).toFixed(0)}`;
            break;
          }
          await new Promise((r) => setTimeout(r, 5));
        }
        const notCommitted = writes.filter((w) => w.at >= t0 && w.outcome !== null && w.outcome !== 'complete').length;

        // What IndexedDB holds, read through the probe's own connections, every `checkEvery` changes.
        const total = first + size;
        const want = { headcount: (total / 10) * 8, title: `title-${total - 2}`, items: total / 10, rowClocks: total };
        let stored: Record<string, unknown> | null = null;
        if (total % checkEvery === 0) {
          const [values, rows] = await Promise.all([
            probe.readStoredValues(fixtureBoard, roomId),
            probe.readPendingRows(roomId),
          ]);
          stored = {
            headcount: values.headcount,
            title: values.title,
            items: Object.keys(values.items).length,
            rowClocks: rows.reduce((n, r) => n + r.clocks.length, 0),
          };
        }
        return {
          applyMs: applied - t0,
          savedAfterBatchMs: savedAt === null ? null : savedAt - applied,
          savedAfterFirstChangeMs: savedAt === null ? null : savedAt - t0,
          notCommitted,
          roomWrites: room.length,
          diag,
          errors,
          unsent,
          connection: doc.syncStatus().connection,
          stored,
          want: stored === null ? null : want,
        };
      },
      { from, size: BATCH_SIZE, limit: 5_000, checkEvery: PROBE_EVERY },
    );
    batches.push(batch);
    const fmt = (ms: number | null): string => (ms === null ? 'never' : `${ms.toFixed(0)} ms`);
    console.log(
      `[timing] changes ${from + 1}-${from + BATCH_SIZE}: applied in ${batch.applyMs.toFixed(0)} ms; ` +
        `saved ${fmt(batch.savedAfterBatchMs)} after the batch, ${fmt(batch.savedAfterFirstChangeMs)} after its first change (bound ${SAVE_BOUND_MS} ms); ${batch.diag}`,
    );
  }
  const worst = Math.max(...batches.map((b) => b.savedAfterFirstChangeMs ?? Number.POSITIVE_INFINITY));
  console.log(`[timing] slowest batch saved ${worst.toFixed(0)} ms after its first change (bound ${SAVE_BOUND_MS} ms)`);
  batches.forEach((b, i) => {
    const total = (i + 1) * BATCH_SIZE;
    expect(b.errors, `errors in changes up to ${total}`).toBe(0);
    expect(b.unsent, `Unsent_Count after ${total} changes`).toBe(total);
    expect(b.connection).not.toBe('online');
    expect(b.notCommitted, `aborted IndexedDB writes up to ${total}`).toBe(0);
    expect(b.roomWrites, `room DB writes for changes up to ${total}`).toBe(BATCH_SIZE);
    expect(b.stored, `IndexedDB after ${total} changes`).toEqual(b.want);
    expect(b.savedAfterFirstChangeMs, `changes up to ${total} saved`).not.toBeNull();
    expect(b.savedAfterFirstChangeMs ?? Number.POSITIVE_INFINITY, `save time of changes up to ${total}`).toBeLessThan(
      SAVE_BOUND_MS,
    );
  });

  // Req 7.3: more than 999 unsent shows as 999+.
  await expect(page.locator('#queue-meter .rv-spirit-meter__count')).toHaveText('999+ unsent', { timeout: 1000 });

  // Close the doc while still offline, so nothing is ever sent or confirmed.
  const closed = await page.evaluate(async () => {
    const { closeDoc, probe } = window.revenant;
    const doc = window.__queue!.doc;
    const unsent = doc.syncStatus().unsentCount;
    await closeDoc(doc);
    const rows = await probe.readPendingRows(doc.roomId);
    return { unsent, rowClocks: rows.reduce((n, r) => n + r.clocks.length, 0), failure: doc.syncStatus().storageFailure };
  });
  expect(closed).toEqual({ unsent: TOTAL_CHANGES, rowClocks: TOTAL_CHANGES, failure: null });

  // Record every WebSocket construction, with the reopened doc's state at that moment.
  // Only sockets to the sync server port are the kit's; the Vite client opens its own.
  await page.addInitScript(() => {
    const log: QueueWsRecord[] = [];
    window.__queueWsLog = log;
    const Native = window.WebSocket;
    class RecordingWebSocket extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        const q = window.__queue;
        log.push({
          url: String(url),
          at: performance.now(),
          readyAt: q?.readyAt ?? null,
          unsent: q ? q.doc.syncStatus().unsentCount : null,
        });
        super(url, protocols);
      }
    }
    window.WebSocket = RecordingWebSocket;
  });

  // Reloading needs the network (the fixture page is served over HTTP); take it offline again before reopening.
  await context.setOffline(false);
  await page.reload();
  await page.waitForFunction(() => window.revenant !== undefined);
  await context.setOffline(true);
  const reopened = await openQueue(page, room);
  const port = `:${SYNC_SERVER_PORT}`;
  await page.waitForFunction((p) => (window.__queueWsLog ?? []).some((w) => w.url.includes(p)), port, {
    timeout: 10_000,
  });
  const after = await page.evaluate(() => ({
    log: window.__queueWsLog ?? [],
    readyAt: window.__queue!.readyAt,
    unsentAtReady: window.__queue!.unsentAtReady,
    values: window.__queue!.doc.values(),
  }));
  const first = after.log.find((w) => w.url.includes(port));
  expect(reopened.unsent).toBe(TOTAL_CHANGES);
  expect(after.unsentAtReady).toBe(TOTAL_CHANGES);
  expect(first?.readyAt).not.toBeNull();
  expect(first?.readyAt).toBe(after.readyAt);
  expect(first?.at ?? 0).toBeGreaterThanOrEqual(after.readyAt ?? Number.POSITIVE_INFINITY);
  expect(first?.unsent).toBe(TOTAL_CHANGES);
  expect({
    headcount: after.values.headcount,
    title: after.values.title,
    items: Object.keys(after.values.items).length,
  }).toEqual({ headcount: 8000, title: `title-${TOTAL_CHANGES - 2}`, items: 1000 });
  await expect(page.locator('#queue-meter .rv-spirit-meter__count')).toHaveText('999+ unsent', { timeout: 1000 });
  console.log(
    `[timing] reopen: ready ${(after.readyAt ?? 0).toFixed(0)} ms, first WebSocket ${(first?.at ?? 0).toFixed(0)} ms (page clock)`,
  );
});
