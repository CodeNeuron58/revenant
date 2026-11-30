import { describe, expect, it } from 'vitest';
import type { SessionTimers, SyncSession } from './sync-session';
import { createWsTransport, OPEN_TIMEOUT_MS, type WsLike } from './ws-transport';

class FakeWs implements WsLike {
  static made: FakeWs[] = [];
  binaryType = 'blob';
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: Uint8Array[] = [];
  closed = false;
  constructor(readonly url: string) {
    FakeWs.made.push(this);
  }
  send(data: Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

function manualTimers() {
  let now = 0;
  const pending = new Map<number, { at: number; cb: () => void }>();
  let next = 1;
  const timers: SessionTimers = {
    setTimeout(cb, ms) {
      pending.set(next, { at: now + ms, cb });
      return next++;
    },
    clearTimeout(h) {
      pending.delete(h as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...pending]) {
      if (t.at <= now) {
        pending.delete(id);
        t.cb();
      }
    }
  };
  return { timers, advance };
}

function recordingSession() {
  const calls: string[] = [];
  const messages: Uint8Array[] = [];
  const session: SyncSession = {
    start: () => calls.push('start'),
    open: () => calls.push('open'),
    message: (b) => {
      calls.push('message');
      messages.push(new Uint8Array(b));
    },
    close: () => calls.push('close'),
    online: () => calls.push('online'),
    offline: () => calls.push('offline'),
    dispose: () => calls.push('dispose'),
  };
  return { session, calls, messages };
}

function setup() {
  FakeWs.made = [];
  const { timers, advance } = manualTimers();
  const t = createWsTransport({
    serverUrl: 'wss://sync.example/',
    roomId: 'camp 7',
    WebSocket: FakeWs,
    timers,
    events: null,
  });
  const s = recordingSession();
  t.attach(s.session);
  return { t, advance, ...s };
}

describe('ws-transport', () => {
  it('connect() opens one socket at the room URL with binaryType arraybuffer', () => {
    const { t } = setup();
    t.io.connect();
    expect(FakeWs.made).toHaveLength(1);
    expect(FakeWs.made[0]!.url).toBe('wss://sync.example/camp%207');
    expect(FakeWs.made[0]!.binaryType).toBe('arraybuffer');
  });

  it('rejects a non-ws URL at creation', () => {
    expect(() => createWsTransport({ serverUrl: 'https://x', roomId: 'r', events: null })).toThrow(TypeError);
  });

  it('forwards open, binary messages and one close for error then close', () => {
    const { t, calls, messages } = setup();
    t.io.connect();
    const ws = FakeWs.made[0]!;
    ws.readyState = 1;
    ws.onopen?.({});
    ws.onmessage?.({ data: new Uint8Array([0, 1, 2]).buffer });
    ws.onmessage?.({ data: 'text frame' });
    ws.onerror?.({});
    ws.onclose?.({});
    expect(calls).toEqual(['open', 'message', 'close']);
    expect([...messages[0]!]).toEqual([0, 1, 2]);
  });

  it('closes and reports once when the socket has not opened within 10 s', () => {
    const { t, calls, advance } = setup();
    t.io.connect();
    advance(OPEN_TIMEOUT_MS - 1);
    expect(calls).toEqual([]);
    advance(1);
    expect(FakeWs.made[0]!.closed).toBe(true);
    FakeWs.made[0]!.onclose?.({});
    expect(calls).toEqual(['close']);
  });
});
