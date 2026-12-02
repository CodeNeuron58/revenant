// Sync with the stock, unmodified @y/websocket-server (task 17.5;
// Req 5.2, 5.3, 5.4, 5.11, 6.3, 6.5, 6.6, 6.9).
//
// The server is the pinned bin started by playwright.config.ts with no
// persistence, so it is never patched or instrumented. All traffic is observed
// from the browser side: an init script subclasses `WebSocket` for sockets to
// the sync server port (the Vite client opens its own socket on the fixture
// port, which is ignored) and records every frame sent and received, in one
// ordered log with the doc's Sync_Status and values events. The frames are
// decoded here with the kit's own codec (src/sync/wire.ts) and inspected with
// Yjs update metadata, the same rule the kit uses for Confirmations: the
// server holds a change once its state vector (step 1) or the `to` clocks of
// an update it sent (step 2 or echo) reach the change's end clock.
//
// Each test uses fresh room ids, so tests never share server state. The host
// page opens with `server=none`; the room under test is opened in the page
// with the sync server URL, so the recorder subscribes before any socket.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import * as Y from 'yjs';
import type { RevenantDoc } from '../src/index';
import { decodeMessage, SYNC_STEP_1 } from '../src/sync/wire';
import { SYNC_SERVER_PORT } from './env';
import type { FixtureSchema } from './fixtures/revenant-window';

/** Req 5.2, 5.3: send a Local_Change / apply a remote update within 1 s. */
const ONE_SECOND = 1000;
/** Req 6.5: start sending Unsent_Changes within 5 s of the connection opening. */
const FIVE_SECONDS = 5000;

type LogEvent =
  | { readonly kind: 'construct'; readonly seq: number; readonly t: number; readonly socket: number; readonly unsent: number | null; readonly ready: boolean }
  | { readonly kind: 'open' | 'close'; readonly seq: number; readonly t: number; readonly socket: number }
  | { readonly kind: 'send' | 'recv'; readonly seq: number; readonly t: number; readonly socket: number; readonly bytes: number[] }
  | { readonly kind: 'status'; readonly seq: number; readonly t: number; readonly unsent: number; readonly connection: string }
  | { readonly kind: 'values'; readonly seq: number; readonly t: number; readonly title: string; readonly headcount: number; readonly alertLevel: number; readonly items: number }
  | { readonly kind: 'mark'; readonly seq: number; readonly t: number; readonly label: string };

type NewEvent = { kind: LogEvent['kind'] } & Record<string, unknown>;

interface RoomHandle {
  readonly doc: RevenantDoc<FixtureSchema>;
  ready: boolean;
}

declare global {
  interface Window {
    __wire?: { readonly log: LogEvent[]; push(e: NewEvent): void };
    __room?: RoomHandle;
  }
}

const uid = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

/** Records the kit's sync sockets in every page of `context`. Observes only: every call goes through unchanged. */
async function recordWire(context: BrowserContext): Promise<void> {
  await context.addInitScript((port: number) => {
    const log: LogEvent[] = [];
    let seq = 0;
    const push = (e: NewEvent): void => {
      log.push({ ...e, seq: seq++, t: performance.now() } as unknown as LogEvent);
    };
    window.__wire = { log, push };
    const Native = window.WebSocket;
    let sockets = 0;
    const ids = new WeakMap<WebSocket, number>();
    class RecordingWebSocket extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(String(url)).port !== String(port)) return;
        const socket = ++sockets;
        ids.set(this, socket);
        const room = window.__room;
        push({ kind: 'construct', socket, unsent: room ? room.doc.syncStatus().unsentCount : null, ready: room?.ready ?? false });
        // Registered before the kit sets `onmessage`, so each frame is logged before the kit handles it.
        this.addEventListener('open', () => push({ kind: 'open', socket }));
        this.addEventListener('close', () => push({ kind: 'close', socket }));
        this.addEventListener('message', (ev: MessageEvent) => {
          if (ev.data instanceof ArrayBuffer) push({ kind: 'recv', socket, bytes: Array.from(new Uint8Array(ev.data)) });
        });
      }
      override send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        const socket = ids.get(this);
        if (socket !== undefined && this.readyState === Native.OPEN && ArrayBuffer.isView(data)) {
          push({ kind: 'send', socket, bytes: Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) });
        }
        super.send(data);
      }
    }
    window.WebSocket = RecordingWebSocket;
  }, SYNC_SERVER_PORT);
}

async function openHost(page: Page): Promise<void> {
  await page.goto(`/?room=${uid('ss-host')}&server=none`);
  await page.waitForFunction(() => window.revenant !== undefined && window.__wire !== undefined);
}

/** Opens `room` with the sync server URL on `window.__room`, logging its status and values from the start. */
async function openRoom(page: Page, room: string): Promise<{ unsentAtReady: number }> {
  return page.evaluate(async (roomId) => {
    const { openDoc, fixtureBoard, syncServerUrl } = window.revenant;
    const wire = window.__wire!;
    const doc = openDoc(fixtureBoard, { roomId, serverUrl: syncServerUrl });
    const handle: RoomHandle = { doc, ready: false };
    window.__room = handle;
    const logStatus = (): void => {
      const s = doc.syncStatus();
      wire.push({ kind: 'status', unsent: s.unsentCount, connection: s.connection });
    };
    const logValues = (): void => {
      const v = doc.values();
      wire.push({ kind: 'values', title: v.title, headcount: v.headcount, alertLevel: v.alertLevel, items: Object.keys(v.items).length });
    };
    logStatus();
    doc.onSyncStatus(logStatus);
    doc.subscribe(logValues);
    let unsentAtReady = -1;
    doc.onReady(() => {
      handle.ready = true;
      unsentAtReady = doc.syncStatus().unsentCount;
      wire.push({ kind: 'mark', label: 'ready' });
    });
    await doc.ready;
    await new Promise((r) => setTimeout(r, 0));
    return { unsentAtReady };
  }, room);
}

const status = (page: Page): Promise<{ connection: string; unsent: number }> =>
  page.evaluate(() => {
    const s = window.__room!.doc.syncStatus();
    return { connection: s.connection, unsent: s.unsentCount };
  });

const values = (page: Page): Promise<{ title: string; headcount: number; alertLevel: number; labels: string[] }> =>
  page.evaluate(() => {
    const v = window.__room!.doc.values();
    return {
      title: v.title,
      headcount: v.headcount,
      alertLevel: v.alertLevel,
      labels: Object.values(v.items)
        .map((r) => r.label)
        .sort(),
    };
  });

async function expectSynced(page: Page): Promise<void> {
  await expect.poll(() => status(page), { timeout: 15_000 }).toEqual({ connection: 'online', unsent: 0 });
}

const readLog = (page: Page): Promise<LogEvent[]> => page.evaluate(() => window.__wire!.log);

// ---- Frame decoding (the kit's codec plus Yjs update metadata) ----

interface Frame {
  readonly seq: number;
  readonly t: number;
  readonly dir: 'send' | 'recv';
  readonly socket: number;
  readonly sub: 0 | 1 | 2;
  readonly payload: Uint8Array;
  /** Update frames (step 2 and update): first and end clock per client of the structs carried. */
  readonly from: ReadonlyMap<number, number>;
  readonly to: ReadonlyMap<number, number>;
}

const EMPTY = new Map<number, number>();

function framesOf(log: readonly LogEvent[]): Frame[] {
  const out: Frame[] = [];
  for (const e of log) {
    if (e.kind !== 'send' && e.kind !== 'recv') continue;
    const m = decodeMessage(Uint8Array.from(e.bytes));
    expect(m.type, `${e.kind} frame #${e.seq} decodes as a sync message`).toBe('sync');
    if (m.type !== 'sync') continue;
    const meta = m.sub === SYNC_STEP_1 ? null : Y.parseUpdateMeta(m.payload);
    out.push({
      seq: e.seq,
      t: e.t,
      dir: e.kind,
      socket: e.socket,
      sub: m.sub,
      payload: m.payload,
      from: meta?.from ?? EMPTY,
      to: meta?.to ?? EMPTY,
    });
  }
  return out;
}

const isUpdate = (f: Frame): boolean => f.sub !== SYNC_STEP_1;

/** Yjs client ids whose structs this device sent: the device's own clients. */
function ownClients(frames: readonly Frame[]): Set<number> {
  const ids = new Set<number>();
  for (const f of frames) if (f.dir === 'send' && isUpdate(f)) for (const c of f.from.keys()) ids.add(c);
  return ids;
}

/** Highest end clock this device sent per own client: every Local_Change it sent ends at or below it. */
function sentEndClocks(frames: readonly Frame[]): Map<number, number> {
  const end = new Map<number, number>();
  for (const f of frames) {
    if (f.dir !== 'send' || !isUpdate(f)) continue;
    for (const [c, clock] of f.to) end.set(c, Math.max(end.get(c) ?? 0, clock));
  }
  return end;
}

const sockets = (log: readonly LogEvent[]): number[] => [
  ...new Set(log.flatMap((e) => (e.kind === 'construct' ? [e.socket] : []))),
];

/**
 * Req 6.3, 6.6, 6.7: the Unsent_Count never drops except as the direct result of
 * a frame received from the server. The hub and tracker notify synchronously,
 * and the recorder logs a frame before the kit handles it, so the last frame
 * event before a drop must be a `recv`, and its socket must be the open one.
 * A Connection_State change never lowers the count by itself.
 */
function expectDropsOnlyOnServerFrames(log: readonly LogEvent[], who: string): void {
  let prev: Extract<LogEvent, { kind: 'status' }> | null = null;
  let lastFrame: Extract<LogEvent, { kind: 'send' | 'recv' }> | null = null;
  for (const e of log) {
    if (e.kind === 'send' || e.kind === 'recv') lastFrame = e;
    if (e.kind !== 'status') continue;
    expect(e.unsent, `${who}: Unsent_Count stays at or above zero`).toBeGreaterThanOrEqual(0);
    if (prev !== null && e.unsent < prev.unsent) {
      expect(lastFrame?.kind, `${who}: Unsent_Count ${prev.unsent} -> ${e.unsent} (event #${e.seq}) follows a server frame`).toBe('recv');
      expect(e.connection, `${who}: a status change that lowers the count is not also a connection change`).toBe(prev.connection);
    }
    prev = e;
  }
}

/**
 * Replays what the server is known to hold on one socket, from received frames
 * only: its step 1 state vector, raised by the `to` clocks of every step 2 and
 * update it sent. Returns the known clocks just after the frame with `uptoSeq`.
 */
function serverKnowledge(frames: readonly Frame[], socket: number, uptoSeq: number): Map<number, number> {
  const known = new Map<number, number>();
  for (const f of frames) {
    if (f.socket !== socket || f.dir !== 'recv' || f.seq > uptoSeq) continue;
    const clocks = f.sub === SYNC_STEP_1 ? Y.decodeStateVector(f.payload) : f.to;
    if (f.sub === SYNC_STEP_1) known.clear();
    for (const [c, clock] of clocks) known.set(c, Math.max(known.get(c) ?? 0, clock));
  }
  return known;
}

const covers = (known: ReadonlyMap<number, number>, need: ReadonlyMap<number, number>): boolean =>
  [...need].every(([c, clock]) => (known.get(c) ?? 0) >= clock);

/**
 * Req 6.3, 6.6: every time the count falls to 0, it does so on the received
 * frame that first shows the server holding every change the device has sent
 * so far: that frame covers them all, and the server frames before it on the
 * same socket do not. Returns the status events where the count fell to 0.
 */
function expectZerosAtConfirmation(log: readonly LogEvent[], who: string): Extract<LogEvent, { kind: 'status' }>[] {
  const frames = framesOf(log);
  const zeros: Extract<LogEvent, { kind: 'status' }>[] = [];
  let prev: Extract<LogEvent, { kind: 'status' }> | null = null;
  for (const e of log) {
    if (e.kind !== 'status') continue;
    if (prev !== null && prev.unsent > 0 && e.unsent === 0) {
      const last = frames.filter((f) => f.seq < e.seq).at(-1);
      expect(last?.dir, `${who}: 0 unsent (event #${e.seq}) on a server frame`).toBe('recv');
      const need = sentEndClocks(frames.filter((f) => f.seq < e.seq));
      expect(need.size, `${who}: sent own changes before event #${e.seq}`).toBeGreaterThan(0);
      expect(covers(serverKnowledge(frames, last!.socket, last!.seq), need), `${who}: frame #${last!.seq} confirms every sent change`).toBe(
        true,
      );
      const earlier = frames.filter((f) => f.socket === last!.socket && f.dir === 'recv' && f.seq < last!.seq).at(-1);
      if (earlier !== undefined) {
        expect(
          covers(serverKnowledge(frames, last!.socket, earlier.seq), need),
          `${who}: the server frame before #${last!.seq} did not yet confirm everything`,
        ).toBe(false);
      }
      zeros.push(e);
    }
    prev = e;
  }
  return zeros;
}

/** Req 6.6: the status event where `socket` went online, which must still show unsent changes. */
function onlineEvent(log: readonly LogEvent[], socket: number): Extract<LogEvent, { kind: 'status' }> {
  const openAt = log.find((e) => e.kind === 'open' && e.socket === socket)!.seq;
  const ev = log.find(
    (e): e is Extract<LogEvent, { kind: 'status' }> => e.kind === 'status' && e.seq > openAt && e.connection === 'online',
  );
  expect(ev, `socket ${socket} reaches online`).toBeDefined();
  return ev!;
}

/**
 * Req 5.3: a device never sends the server structs it did not author. Its own
 * clients are disjoint from every other device's, and no update it sends
 * repeats, byte for byte, a non-empty update it received.
 */
function expectNoEcho(logs: Readonly<Record<string, readonly LogEvent[]>>): void {
  const owners = Object.entries(logs).map(([who, log]) => ({ who, frames: framesOf(log), own: ownClients(framesOf(log)) }));
  for (const a of owners) {
    expect(a.own.size, `${a.who} sent its own changes`).toBeGreaterThan(0);
    for (const b of owners) {
      if (a === b) continue;
      const shared = [...a.own].filter((c) => b.own.has(c));
      expect(shared, `${a.who} sent no structs authored by ${b.who}`).toEqual([]);
    }
    // Updates from the server carrying another device's structs. (The server's echo of the
    // device's own update is byte-identical to what it sent, so own-only updates are skipped.)
    const foreign = a.frames.filter((f) => f.dir === 'recv' && isUpdate(f) && [...f.from.keys()].some((c) => !a.own.has(c)));
    expect(foreign.length, `${a.who} received another device's changes`).toBeGreaterThan(0);
    const hex = (f: Frame): string => Buffer.from(f.payload).toString('hex');
    const echoed = a.frames.filter(
      (s) => s.dir === 'send' && isUpdate(s) && foreign.some((r) => hex(r) === hex(s)),
    );
    expect(echoed.map((f) => f.seq), `${a.who} sent back no update it received`).toEqual([]);
  }
}

function timing(label: string, ms: number, bound: number): void {
  console.log(`[timing] ${label}: ${ms.toFixed(1)} ms (bound ${bound} ms)`);
}

const markOf = (log: readonly LogEvent[], label: string): Extract<LogEvent, { kind: 'mark' }> => {
  const m = log.find((e): e is Extract<LogEvent, { kind: 'mark' }> => e.kind === 'mark' && e.label === label);
  expect(m, `mark ${label}`).toBeDefined();
  return m!;
};

test('5.11: the kit speaks to the stock server with its own client and codec', () => {
  const kitDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(readFileSync(resolve(kitDir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
  const deps = { ...manifest.dependencies, ...manifest.devDependencies };
  expect(Object.keys(deps)).not.toContain('y-websocket');
  expect(Object.keys(deps)).not.toContain('y-protocols');
  // The server under test is the exact-pinned stock package, run from its own bin.
  expect(deps['@y/websocket-server']).toMatch(/^\d+\.\d+\.\d+$/);
});

test('5.2, 5.3, 5.4, 6.3, 6.5, 6.6: two devices; offline changes sync on reconnect, counted down only by Confirmations', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const room = uid('ss-two');
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  try {
    await recordWire(ctxA);
    await recordWire(ctxB);
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await openHost(a);
    await openHost(b);
    await openRoom(a, room);
    await openRoom(b, room);
    await expectSynced(a);
    await expectSynced(b);

    // Req 5.2, 5.3: a change on B while online reaches the server within 1 s and A applies it within 1 s.
    await b.evaluate(() => {
      window.__wire!.push({ kind: 'mark', label: 'b-online-edit' });
      window.__room!.doc.fields.headcount.increment(2);
    });
    await expectSynced(b);
    await expect.poll(async () => (await values(a)).headcount, { timeout: 5_000 }).toBe(2);

    // A goes offline and edits; B edits while A is away.
    await ctxA.setOffline(true);
    await expect.poll(async () => (await status(a)).connection, { timeout: 5_000 }).toBe('offline');
    const offline = await a.evaluate(() => {
      const doc = window.__room!.doc;
      window.__wire!.push({ kind: 'mark', label: 'a-offline-edits' });
      doc.fields.title.set('Edited offline on A');
      doc.fields.headcount.increment(3);
      doc.collection('items').create({ label: 'tent' });
      return { unsent: doc.syncStatus().unsentCount, connection: doc.syncStatus().connection };
    });
    expect(offline).toEqual({ unsent: 3, connection: 'offline' });
    await b.evaluate(() => {
      window.__room!.doc.fields.alertLevel.raise(2);
    });
    await expectSynced(b);
    expect(await status(a)).toEqual({ connection: 'offline', unsent: 3 });

    // A comes back: its offline changes reach B, and B's change reaches A.
    await a.evaluate(() => window.__wire!.push({ kind: 'mark', label: 'a-back-online' }));
    await ctxA.setOffline(false);
    await expectSynced(a);
    const want = { title: 'Edited offline on A', headcount: 5, alertLevel: 2, labels: ['tent'] };
    await expect.poll(() => values(b), { timeout: 5_000 }).toEqual(want);
    await expect.poll(() => values(a), { timeout: 5_000 }).toEqual(want);
    await expectSynced(b);

    const logA = await readLog(a);
    const logB = await readLog(b);
    const framesA = framesOf(logA);
    const framesB = framesOf(logB);

    // Req 5.2: B's online change was sent as one update within 1 s.
    const bMark = markOf(logB, 'b-online-edit');
    const bSent = framesB.find((f) => f.dir === 'send' && f.sub === 2 && f.seq > bMark.seq);
    expect(bSent).toBeDefined();
    timing('5.2 B change sent while online', bSent!.t - bMark.t, ONE_SECOND);
    expect(bSent!.t - bMark.t).toBeLessThan(ONE_SECOND);

    // Req 5.3: A applied B's update within 1 s of receiving it.
    const bClients = ownClients(framesB);
    const aRecv = framesA.find((f) => f.dir === 'recv' && isUpdate(f) && [...f.from.keys()].some((c) => bClients.has(c)));
    expect(aRecv).toBeDefined();
    const aApplied = logA.find((e) => e.kind === 'values' && e.seq > aRecv!.seq && e.headcount === 2);
    expect(aApplied).toBeDefined();
    timing('5.3 A applied a remote update after receipt', aApplied!.t - aRecv!.t, ONE_SECOND);
    expect(aApplied!.t - aRecv!.t).toBeLessThan(ONE_SECOND);

    // Req 5.4, 6.5: on the reconnect socket A's step 2 carries every offline change, sent within 5 s of opening.
    const backMark = markOf(logA, 'a-back-online');
    const reconnect = sockets(logA).find((s) => logA.some((e) => e.kind === 'open' && e.socket === s && e.seq > backMark.seq));
    expect(reconnect, 'A opened a new socket after coming back online').toBeDefined();
    const opened = logA.find((e) => e.kind === 'open' && e.socket === reconnect)!;
    const stepTwo = framesA.find((f) => f.socket === reconnect && f.dir === 'send' && f.sub === 1);
    expect(stepTwo).toBeDefined();
    const offlineEnd = sentEndClocks(framesA.filter((f) => f.socket === reconnect));
    expect(covers(stepTwo!.to, offlineEnd), 'step 2 carries every offline change').toBe(true);
    expect(stepTwo!.from.size).toBeGreaterThan(0);
    timing('6.5 A step 2 after the socket opened', stepTwo!.t - opened.t, FIVE_SECONDS);
    expect(stepTwo!.t - opened.t).toBeLessThan(FIVE_SECONDS);
    // Req 5.4: the server's step 2 brought B's alertLevel change, which A lacked.
    expect(
      framesA.some((f) => f.socket === reconnect && f.dir === 'recv' && f.sub === 1 && [...f.from.keys()].some((c) => bClients.has(c))),
      "the server's step 2 carried B's change",
    ).toBe(true);

    // Req 6.6: online after the handshake, with the offline changes still unsent.
    const online = onlineEvent(logA, reconnect!);
    expect(online.unsent, 'online does not by itself lower the count').toBe(3);
    // Req 6.3: the count reaches 0 exactly on the server frame that confirms every change.
    const zerosA = expectZerosAtConfirmation(logA, 'A');
    expect(zerosA).toHaveLength(1);
    expect(zerosA[0]!.seq).toBeGreaterThan(online.seq);
    timing('6.6 A unsent 0 after online', zerosA[0]!.t - online.t, ONE_SECOND);
    expect(zerosA[0]!.t - online.t).toBeLessThan(ONE_SECOND);
    expectDropsOnlyOnServerFrames(logA, 'A');
    // B's two online changes were each counted down by a Confirmation.
    expect(expectZerosAtConfirmation(logB, 'B')).toHaveLength(2);
    expectDropsOnlyOnServerFrames(logB, 'B');

    // Req 5.3: neither device sent the server's updates back to it.
    expectNoEcho({ A: logA, B: logB });
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

test('6.3, 6.5, 6.6, 6.9: a change sent but unconfirmed stays counted, a reload restores the count before the network, and each change applies once', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const room = uid('ss-reload');
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  try {
    await recordWire(ctxA);
    await recordWire(ctxB);
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await openHost(a);
    await openHost(b);
    await openRoom(a, room);
    await openRoom(b, room);
    await expectSynced(a);
    await expectSynced(b);
    await b.evaluate(() => {
      window.__room!.doc.fields.alertLevel.raise(1);
    });
    await expectSynced(b);
    await expect.poll(async () => (await values(a)).alertLevel, { timeout: 5_000 }).toBe(1);

    // Req 6.9: send a change, then leave `online` in the same task, before any echo can be handled.
    // The browser reports the network as gone; the kit closes the socket at once.
    const sentUnconfirmed = await a.evaluate(() => {
      const doc = window.__room!.doc;
      const wire = window.__wire!;
      wire.push({ kind: 'mark', label: 'a-sent-then-offline' });
      doc.fields.headcount.increment(5);
      window.dispatchEvent(new Event('offline'));
      wire.push({ kind: 'mark', label: 'a-offline-dispatched' });
      return { unsent: doc.syncStatus().unsentCount, connection: doc.syncStatus().connection };
    });
    await ctxA.setOffline(true);
    expect(sentUnconfirmed).toEqual({ unsent: 1, connection: 'offline' });
    const early = await readLog(a);
    const sentMark = markOf(early, 'a-sent-then-offline');
    const dispatchedMark = markOf(early, 'a-offline-dispatched');
    const sentFrame = framesOf(early).find((f) => f.dir === 'send' && f.sub === 2 && f.seq > sentMark.seq && f.seq < dispatchedMark.seq);
    expect(sentFrame, 'the change was sent before the connection was left').toBeDefined();
    expect(
      early.some((e) => e.kind === 'recv' && e.seq > sentMark.seq),
      'no frame was handled after the change was sent',
    ).toBe(false);
    // Still counted once the context is really offline (a backoff retry could not reconnect).
    expect(await status(a)).toEqual({ connection: 'offline', unsent: 1 });

    // More changes while offline.
    await a.evaluate(() => {
      const doc = window.__room!.doc;
      doc.fields.headcount.increment(1);
      doc.fields.title.set('Reload me');
    });
    expect(await status(a)).toEqual({ connection: 'offline', unsent: 3 });
    const closed = await a.evaluate(async () => {
      const doc = window.__room!.doc;
      await window.revenant.closeDoc(doc);
      return doc.syncStatus().unsentCount;
    });
    expect(closed).toBe(3);
    const beforeReload = await readLog(a);

    // Reload (the fixture page needs the network), then reopen the room with the sync server reachable.
    await ctxA.setOffline(false);
    await a.reload();
    await a.waitForFunction(() => window.revenant !== undefined && window.__wire !== undefined);
    const reopened = await openRoom(a, room);
    expect(reopened.unsentAtReady, 'Req 6.4: count restored at ready').toBe(3);
    await expectSynced(a);
    const want = { title: 'Reload me', headcount: 6, alertLevel: 1, labels: [] };
    await expect.poll(() => values(a), { timeout: 5_000 }).toEqual(want);
    // Each change is applied exactly once on the other device too (6.9).
    await expect.poll(() => values(b), { timeout: 5_000 }).toEqual(want);

    const logA = await readLog(a);
    const framesA = framesOf(logA);
    const [first] = sockets(logA);
    expect(first).toBeDefined();
    const construct = logA.find((e): e is Extract<LogEvent, { kind: 'construct' }> => e.kind === 'construct' && e.socket === first)!;
    // The restored count was published before the first sync socket existed.
    expect(construct.ready, 'the doc was ready before the first sync socket').toBe(true);
    expect(construct.unsent, 'the restored count was there before the network started').toBe(3);
    const firstStatus = logA.find((e): e is Extract<LogEvent, { kind: 'status' }> => e.kind === 'status' && e.unsent === 3);
    expect(firstStatus).toBeDefined();
    expect(firstStatus!.seq).toBeLessThan(construct.seq);

    // Req 6.5: the restored changes were sent in step 2 within 5 s of opening.
    const opened = logA.find((e) => e.kind === 'open' && e.socket === first)!;
    const stepTwo = framesA.find((f) => f.socket === first && f.dir === 'send' && f.sub === 1);
    expect(stepTwo).toBeDefined();
    expect(stepTwo!.from.size, 'step 2 carried the restored offline changes').toBeGreaterThan(0);
    timing('6.5 restored changes sent after the socket opened', stepTwo!.t - opened.t, FIVE_SECONDS);
    expect(stepTwo!.t - opened.t).toBeLessThan(FIVE_SECONDS);

    // Req 6.6: online after the handshake with changes still counted; 6.3: 0 only on Confirmation.
    const online = onlineEvent(logA, first!);
    expect(online.unsent, 'online does not by itself lower the count').toBeGreaterThan(0);
    const zeros = expectZerosAtConfirmation(logA, 'A after reload');
    expect(zeros).toHaveLength(1);
    expect(zeros[0]!.seq).toBeGreaterThan(online.seq);
    expectDropsOnlyOnServerFrames(logA, 'A after reload');
    // Before the reload the count never fell: the sent change was never confirmed.
    expect(expectZerosAtConfirmation(beforeReload, 'A before reload')).toHaveLength(0);
    expectDropsOnlyOnServerFrames(beforeReload, 'A before reload');
    const lastBefore = beforeReload.filter((e): e is Extract<LogEvent, { kind: 'status' }> => e.kind === 'status').at(-1);
    expect(lastBefore?.unsent).toBe(3);

    // Req 5.3: no echo. A's two page lives are one device; their logs are joined.
    const logB = await readLog(b);
    expect(expectZerosAtConfirmation(logB, 'B')).toHaveLength(1);
    expectNoEcho({ A: [...beforeReload, ...logA], B: logB });
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
