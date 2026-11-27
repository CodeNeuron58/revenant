// SimServer (task 12.5) against the stock server behaviour recorded in task 2.1
// (test/fixtures/server-frames.json). Req 5.4, 9.1.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { decodeMessage, encodeSyncMessage, SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE } from '../src/sync/wire';
import { createSimServer, type SimServer } from './sim-server';

const fixture = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'server-frames.json'), 'utf8'),
) as { frames: Record<string, { hex: string }> };

function frame(name: string): Uint8Array {
  const f = fixture.frames[name];
  if (f === undefined) throw new Error(`fixture frame ${name} missing`);
  return Uint8Array.from(Buffer.from(f.hex, 'hex'));
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

function sync(bytes: Uint8Array | undefined): { sub: number; payload: Uint8Array } {
  if (bytes === undefined) throw new Error('no message');
  const msg = decodeMessage(bytes);
  if (msg.type !== 'sync') throw new Error(`not a sync message: ${msg.type}`);
  return msg;
}

function clientDoc(clientID: number, key: string, value: string): { doc: Y.Doc; update: Uint8Array } {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  doc.getMap('m').set(key, value);
  return { doc, update: Y.encodeStateAsUpdate(doc) };
}

let server: SimServer;
afterEach(() => server.destroy());

describe('SimServer', () => {
  it('queues step 1 with the server state vector on connect, matching the recorded empty-room frame', () => {
    server = createSimServer();
    const conn = server.connect();
    const out = conn.take();
    expect(out).toHaveLength(1);
    expect(hex(out[0] as Uint8Array)).toBe(hex(frame('stepOneOnConnectEmptyRoom')));
    const msg = sync(out[0]);
    expect(msg.sub).toBe(SYNC_STEP_1);
    expect(hex(msg.payload)).toBe(hex(server.stateVector()));
    expect(server.connectionCount()).toBe(1);
  });

  it('echoes a client update to the sender and every other connection, matching the recorded echo', () => {
    server = createSimServer();
    const a = server.connect();
    const b = server.connect();
    a.take();
    b.take();
    a.receive(frame('clientUpdate'));
    expect(a.take().map(hex)).toEqual([hex(frame('echoUpdate'))]);
    expect(b.take().map(hex)).toEqual([hex(frame('echoUpdate'))]);
    expect(sync(frame('echoUpdate')).sub).toBe(SYNC_UPDATE);
  });

  it('sends no broadcast when a client re-sends content the server holds', () => {
    server = createSimServer();
    const a = server.connect();
    const b = server.connect();
    a.receive(frame('clientUpdate'));
    a.take();
    b.take();
    a.receive(frame('clientUpdate'));
    b.receive(frame('clientUpdate'));
    expect(a.pendingCount()).toBe(0);
    expect(b.pendingCount()).toBe(0);
  });

  it('answers a client step 1 with a step 2 that gives the client the server content, matching the recorded frames', () => {
    server = createSimServer();
    server.connect().receive(frame('clientUpdate'));
    const later = server.connect();
    expect(later.take().map(hex)).toEqual([hex(frame('stepOneAfterUpdate'))]);
    later.receive(frame('clientStepOneEmpty'));
    const out = later.take();
    expect(out.map(hex)).toEqual([hex(frame('stepTwoReply'))]);
    const reply = sync(out[0]);
    expect(reply.sub).toBe(SYNC_STEP_2);
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, reply.payload);
    expect(fresh.getMap('contract').get('greeting')).toBe('hello');
  });

  it('step 2 against a partial client state vector holds only what the client lacks', () => {
    server = createSimServer();
    const a = server.connect();
    const one = clientDoc(1, 'x', 'one');
    const two = clientDoc(2, 'y', 'two');
    a.receive(encodeSyncMessage(SYNC_UPDATE, one.update));
    a.receive(encodeSyncMessage(SYNC_UPDATE, two.update));
    a.take();
    a.receive(encodeSyncMessage(SYNC_STEP_1, Y.encodeStateVector(one.doc)));
    const reply = sync(a.take()[0]);
    Y.applyUpdate(one.doc, reply.payload);
    expect(one.doc.getMap('m').toJSON()).toEqual({ x: 'one', y: 'two' });
    expect(Y.parseUpdateMeta(reply.payload).from.has(1)).toBe(false);
  });

  it('broadcasts content learned from a client step 2 to every connection, and sends no reply to step 2', () => {
    server = createSimServer();
    const a = server.connect();
    const b = server.connect();
    a.take();
    b.take();
    const { update } = clientDoc(7, 'k', 'v');
    a.receive(encodeSyncMessage(SYNC_STEP_2, update));
    for (const conn of [a, b]) {
      const out = conn.take();
      expect(out).toHaveLength(1);
      const msg = sync(out[0]);
      expect(msg.sub).toBe(SYNC_UPDATE);
      expect(Y.decodeUpdate(msg.payload)).toEqual(Y.decodeUpdate(update));
    }
    a.receive(encodeSyncMessage(SYNC_STEP_2, update));
    expect(a.pendingCount() + b.pendingCount()).toBe(0);
  });

  it('sends nothing to a closed connection; a new connection gets a step 1 covering earlier updates', () => {
    server = createSimServer();
    const a = server.connect();
    const b = server.connect();
    a.close();
    expect(a.isOpen).toBe(false);
    expect(a.pendingCount()).toBe(0);
    expect(server.connectionCount()).toBe(1);
    b.receive(encodeSyncMessage(SYNC_UPDATE, clientDoc(9, 'k', 'v').update));
    a.receive(encodeSyncMessage(SYNC_UPDATE, clientDoc(10, 'k', 'w').update));
    expect(a.take()).toEqual([]);
    const sv = Y.decodeStateVector(server.stateVector());
    expect(sv.get(10)).toBeUndefined();
    const c = server.connect();
    const step1 = sync(c.take()[0]);
    expect(step1.sub).toBe(SYNC_STEP_1);
    expect(Y.decodeStateVector(step1.payload).get(9)).toBe(1);
  });

  it('never throws on invalid bytes, keeps the connection open and changes nothing', () => {
    server = createSimServer();
    const a = server.connect();
    a.receive(frame('clientUpdate'));
    a.take();
    const before = hex(server.encodeState());
    const bad = [
      new Uint8Array(),
      Uint8Array.from([0x80]),
      Uint8Array.from([0, 3, 0]),
      Uint8Array.from([0, 2, 5, 1]),
      Uint8Array.from([...frame('clientUpdate'), 0]),
      encodeSyncMessage(SYNC_STEP_1, Uint8Array.from([5, 0xff])),
      encodeSyncMessage(SYNC_UPDATE, Uint8Array.from([0xff, 0xff, 0xff, 0x01, 0x02])),
    ];
    for (const bytes of bad) expect(() => a.receive(bytes)).not.toThrow();
    expect(server.errorCount()).toBe(bad.length);
    // Awareness is not modelled: dropped, not counted as an error.
    a.receive(Uint8Array.from([1, 1, 0]));
    expect(server.errorCount()).toBe(bad.length);
    expect(a.pendingCount()).toBe(0);
    expect(a.isOpen).toBe(true);
    expect(hex(server.encodeState())).toBe(before);
  });
});
