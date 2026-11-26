import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import { InvalidStateSummaryError, InvalidUpdateError } from './errors';
import { CHANNEL, SERVER } from './origins';
import { createUpdateChannel } from './update-channel';

const cleanups: (() => void)[] = [];
type Engine = ReturnType<typeof setup>['engine'];

afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function setup(deviceId: string, clientId: number) {
  let clock = 1000;
  let ids = 0;
  const engine = new DocEngine(allPolicies, {
    deviceId,
    clientId,
    now: () => ++clock,
    uuid: () => `${deviceId}-uuid-${++ids}`,
  });
  cleanups.push(() => engine.destroy());
  const binding = createUpdateChannel(engine);
  return { engine, channel: binding.channel, applyRemote: binding.applyRemote };
}

function edit(engine: Engine, tag: string): void {
  const { fields } = engine;
  fields.title.set(`Board ${tag}`);
  fields.headcount.increment(2);
  fields.alertLevel.raise(tag.length);
  fields.zones.add(`zone-${tag}`);
  fields.notes.insert(0, tag);
  fields.events.append({ kind: `event-${tag}` });
  fields.lead.claim();
  const item = engine.collection('items').create({ label: `item-${tag}` });
  item.fields.quantity.increment(5);
  item.fields.courier.claim();
}

/** Watches everything a rejected call must not touch. */
function watch(engine: Engine) {
  const seen = { transactions: 0, updates: 0, subscribers: 0, errors: 0 };
  engine.ydoc.on('beforeTransaction', () => seen.transactions++);
  engine.ydoc.on('update', () => seen.updates++);
  engine.subscribe(() => seen.subscribers++);
  engine.onError(() => seen.errors++);
  return seen;
}

describe('UpdateChannel exports', () => {
  it('stateSummary equals Y.encodeStateVector of the engine doc', () => {
    const { engine, channel } = setup('device-a', 1);
    expect(channel.stateSummary()).toEqual(Y.encodeStateVector(engine.ydoc));
    edit(engine, 'a');
    expect(channel.stateSummary()).toEqual(Y.encodeStateVector(engine.ydoc));
  });

  it('a full export applied to a fresh engine gives equal values and conflicts', () => {
    const a = setup('device-a', 1);
    const b = setup('device-b', 2);
    edit(a.engine, 'a');
    edit(b.engine, 'b');
    a.channel.applyUpdate(b.channel.exportUpdates());
    expect(a.engine.conflicts().length).toBeGreaterThan(0);

    const c = setup('device-c', 3);
    c.channel.applyUpdate(a.channel.exportUpdates());
    expect(c.engine.values()).toEqual(a.engine.values());
    expect(c.engine.conflicts()).toEqual(a.engine.conflicts());
  });

  it('an export against a summary carries only the changes the summary lacks', () => {
    const a = setup('device-a', 1);
    const b = setup('device-b', 2);
    edit(a.engine, 'a');
    b.channel.applyUpdate(a.channel.exportUpdates());
    a.engine.fields.headcount.increment(7);
    a.engine.fields.notes.insert(0, 'new ');

    const bSummary = Y.decodeStateVector(b.channel.stateSummary());
    const diff = a.channel.exportUpdates(b.channel.stateSummary());
    const { structs } = Y.decodeUpdate(diff);
    expect(structs.length).toBeGreaterThan(0);
    expect(structs.length).toBeLessThan(Y.decodeUpdate(a.channel.exportUpdates()).structs.length);
    for (const s of structs) expect(s.id.clock).toBeGreaterThanOrEqual(bSummary.get(s.id.client) ?? 0);

    b.channel.applyUpdate(diff);
    expect(b.engine.values()).toEqual(a.engine.values());
    expect(Y.decodeUpdate(a.channel.exportUpdates(a.channel.stateSummary())).structs).toEqual([]);
  });

  it('two engines exchange both ways through the channel and converge', () => {
    const a = setup('device-a', 1);
    const b = setup('device-b', 2);
    edit(a.engine, 'a');
    edit(b.engine, 'bb');

    b.channel.applyUpdate(a.channel.exportUpdates(b.channel.stateSummary()));
    a.channel.applyUpdate(b.channel.exportUpdates(a.channel.stateSummary()));

    expect(a.engine.values()).toEqual(b.engine.values());
    expect(a.engine.conflicts()).toEqual(b.engine.conflicts());
    expect(a.engine.values().headcount).toBe(4);
    expect(a.channel.stateSummary()).toEqual(b.channel.stateSummary());
  });

  it('passes Relayed_Data on unchanged and keeps it hidden from values()', () => {
    const raw = new Y.Doc();
    raw.clientID = 99;
    cleanups.push(() => raw.destroy());
    raw.getMap('rv:root').set('futureField', 'from a newer schema');
    raw.getMap('rv:f:futureCounter').set('x', 1);

    const b = setup('device-b', 2);
    edit(b.engine, 'b');
    b.channel.applyUpdate(Y.encodeStateAsUpdate(raw));

    const c = setup('device-c', 3);
    c.channel.applyUpdate(b.channel.exportUpdates());
    expect(c.engine.ydoc.getMap('rv:root').get('futureField')).toBe('from a newer schema');
    expect(c.engine.ydoc.getMap('rv:f:futureCounter').get('x')).toBe(1);
    expect(Object.keys(c.engine.values())).not.toContain('futureField');
    expect(Object.keys(c.engine.values())).not.toContain('futureCounter');
    expect(c.engine.values()).toEqual(b.engine.values());
    expect(Y.decodeStateVector(c.channel.stateSummary()).get(99)).toBe(2);
  });
});

describe('UpdateChannel applying updates', () => {
  it('applyUpdate uses origin CHANNEL and notifies subscribers before it returns', () => {
    const a = setup('device-a', 1);
    const b = setup('device-b', 2);
    edit(a.engine, 'a');
    const origins: unknown[] = [];
    b.engine.ydoc.on('update', (_u: Uint8Array, origin: unknown) => origins.push(origin));
    const snapshots: unknown[] = [];
    b.engine.subscribe((v) => snapshots.push(v));

    b.channel.applyUpdate(a.channel.exportUpdates());
    expect(origins).toEqual([CHANNEL]);
    expect(snapshots).toEqual([a.engine.values()]);
  });

  it('applyRemote applies with origin SERVER', () => {
    const a = setup('device-a', 1);
    const b = setup('device-b', 2);
    edit(a.engine, 'a');
    const origins: unknown[] = [];
    b.engine.ydoc.on('update', (_u: Uint8Array, origin: unknown) => origins.push(origin));
    b.applyRemote(a.channel.exportUpdates());
    expect(origins).toEqual([SERVER]);
    expect(b.engine.values()).toEqual(a.engine.values());
  });

  it('the public channel object carries no applyRemote', () => {
    const { channel } = setup('device-a', 1);
    expect(Object.keys(channel).sort()).toEqual(['applyUpdate', 'exportUpdates', 'onLocalUpdate', 'stateSummary']);
    expect(Object.isFrozen(channel)).toBe(true);
  });

  it('onLocalUpdate fires for LOCAL and CHANNEL, not SERVER or other origins', () => {
    const a = setup('device-a', 1);
    const src = setup('device-s', 5);
    const got: Uint8Array[] = [];
    const off = a.channel.onLocalUpdate((u) => got.push(u));

    a.engine.fields.headcount.increment(1);
    expect(got).toHaveLength(1);

    src.engine.fields.title.set('via channel');
    a.channel.applyUpdate(src.channel.exportUpdates(a.channel.stateSummary()));
    expect(got).toHaveLength(2);

    src.engine.fields.title.set('via server');
    a.applyRemote(src.channel.exportUpdates(a.channel.stateSummary()));
    expect(got).toHaveLength(2);

    src.engine.fields.title.set('raw other origin');
    Y.applyUpdate(a.engine.ydoc, src.channel.exportUpdates(a.channel.stateSummary()), 'other');
    a.engine.ydoc.transact(() => a.engine.ydoc.getMap('rv:root').set('rawKey', 1));
    expect(got).toHaveLength(2);

    // What the listener received rebuilds the LOCAL and CHANNEL changes.
    const replay = new Y.Doc();
    cleanups.push(() => replay.destroy());
    for (const u of got) Y.applyUpdate(replay, u);
    const replayed = Y.decodeStateVector(Y.encodeStateVector(replay));
    expect([...replayed.keys()].sort()).toEqual([1, 5]);

    off();
    a.engine.fields.headcount.increment(1);
    expect(got).toHaveLength(2);
  });

  it('a throwing onLocalUpdate listener does not break the transaction or other listeners', async () => {
    const a = setup('device-a', 1);
    const thrown: unknown[] = [];
    const original = globalThis.queueMicrotask;
    globalThis.queueMicrotask = (fn) =>
      original(() => {
        try {
          fn();
        } catch (err) {
          thrown.push(err);
        }
      });
    try {
      const boom = new Error('listener failed');
      a.channel.onLocalUpdate(() => {
        throw boom;
      });
      const got: Uint8Array[] = [];
      a.channel.onLocalUpdate((u) => got.push(u));
      a.engine.fields.headcount.increment(3);
      expect(got).toHaveLength(1);
      expect(a.engine.values().headcount).toBe(3);
      await Promise.resolve();
      expect(thrown).toEqual([boom]);
    } finally {
      globalThis.queueMicrotask = original;
    }
  });
});

describe('UpdateChannel rejects invalid input', () => {
  const badUpdates: [string, Uint8Array][] = [
    ['empty', new Uint8Array()],
    ['truncated varint', new Uint8Array([0xff, 0xff, 0xff])],
    ['garbage', new Uint8Array([1, 200, 7, 3, 0xff, 0xff])],
  ];

  for (const entry of [['applyUpdate'], ['applyRemote']] as const) {
    const [method] = entry;
    it.each(badUpdates)(`${method} throws InvalidUpdateError on %s bytes and touches nothing`, (_name, bytes) => {
      const a = setup('device-a', 1);
      edit(a.engine, 'a');
      const before = { values: a.engine.values(), summary: a.channel.stateSummary() };
      const seen = watch(a.engine);
      const local: Uint8Array[] = [];
      a.channel.onLocalUpdate((u) => local.push(u));

      const call = method === 'applyUpdate' ? () => a.channel.applyUpdate(bytes) : () => a.applyRemote(bytes);
      expect(call).toThrow(InvalidUpdateError);
      expect(seen).toEqual({ transactions: 0, updates: 0, subscribers: 0, errors: 0 });
      expect(local).toEqual([]);
      expect(a.engine.values()).toEqual(before.values);
      expect(a.channel.stateSummary()).toEqual(before.summary);
    });
  }

  it('non-Uint8Array input throws InvalidUpdateError', () => {
    const a = setup('device-a', 1);
    expect(() => a.channel.applyUpdate([1, 2] as unknown as Uint8Array)).toThrow(InvalidUpdateError);
  });

  const valid = Y.encodeStateVector(new Map([[7, 3]]));
  const badSummaries: [string, Uint8Array, RegExp][] = [
    ['zero-length', new Uint8Array(), /do not decode/],
    ['garbage', new Uint8Array([0xff]), /do not decode/],
    ['truncated', new Uint8Array([2, 1, 5]), /do not decode/],
    // client 1, clock 2^56 - 1: the last varint byte passes 2^53 - 1 without a decoder error.
    ['unsafe clock', new Uint8Array([1, 1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]), /safe integer/],
    ['padded varint', new Uint8Array([1, 1, 0x85, 0x00]), /canonical/],
    ['repeated client', new Uint8Array([2, 1, 5, 1, 6]), /canonical/],
    ['unordered clients', new Uint8Array([2, 1, 5, 2, 6]), /canonical/],
    ['trailing bytes', new Uint8Array([...valid, 0]), /canonical/],
  ];

  it.each(badSummaries)('exportUpdates throws InvalidStateSummaryError on a %s summary', (_name, bytes, reason) => {
    const a = setup('device-a', 1);
    edit(a.engine, 'a');
    const seen = watch(a.engine);
    let result: Uint8Array | undefined;
    const call = () => {
      result = a.channel.exportUpdates(bytes);
    };
    expect(call).toThrow(InvalidStateSummaryError);
    expect(call).toThrow(reason);
    expect(result).toBeUndefined();
    expect(seen.transactions).toBe(0);
  });

  it('accepts canonical summaries, including the empty one', () => {
    const a = setup('device-a', 1);
    edit(a.engine, 'a');
    expect(a.channel.exportUpdates(Y.encodeStateVector(new Map()))).toEqual(a.channel.exportUpdates());
    expect(() => a.channel.exportUpdates(valid)).not.toThrow();
  });
});

describe('UpdateChannel open-transaction guard', () => {
  it('applyUpdate and applyRemote throw inside engine.transact and apply nothing', () => {
    const a = setup('device-a', 1);
    const b = setup('device-b', 2);
    edit(b.engine, 'b');
    const bytes = b.channel.exportUpdates();
    const summary = a.channel.stateSummary();
    const values = a.engine.values();

    for (const apply of [a.channel.applyUpdate, a.applyRemote]) {
      expect(() => a.engine.transact(() => apply(bytes))).toThrow(/open transaction/);
      expect(a.channel.stateSummary()).toEqual(summary);
      expect(a.engine.values()).toEqual(values);
    }

    // Outside a transaction the same bytes apply normally.
    a.channel.applyUpdate(bytes);
    expect(a.engine.values()).toEqual(b.engine.values());
  });
});
