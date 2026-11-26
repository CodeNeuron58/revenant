import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import { LOCAL } from './origins';
import { createUnsentTracker } from './unsent-tracker';
import { createUpdateChannel } from './update-channel';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function setup(deviceId = 'device-a', clientId = 1) {
  let clock = 1000;
  let ids = 0;
  let wall = 5000;
  const engine = new DocEngine(allPolicies, {
    deviceId,
    clientId,
    now: () => ++clock,
    uuid: () => `${deviceId}-uuid-${++ids}`,
  });
  const tracker = createUnsentTracker(engine, { now: () => ++wall });
  cleanups.push(() => {
    tracker.destroy();
    engine.destroy();
  });
  // Every LOCAL update, as the SyncSession would send it.
  const sent: Uint8Array[] = [];
  engine.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) sent.push(u);
  });
  return { engine, tracker, sent, binding: createUpdateChannel(engine) };
}

/** A server doc that holds exactly `updates`; returns its step 1 payload. */
function stepOne(updates: readonly Uint8Array[]): Uint8Array {
  const server = new Y.Doc();
  for (const u of updates) Y.applyUpdate(server, u);
  const sv = Y.encodeStateVector(server);
  server.destroy();
  return sv;
}

/** An update made on another device, as bytes. */
function remoteUpdate(clientId: number): Uint8Array {
  const other = new DocEngine(allPolicies, { deviceId: 'device-b', clientId, now: () => 1, uuid: () => 'b-1' });
  other.fields.headcount.increment(3);
  other.fields.zones.add('north');
  const u = Y.encodeStateAsUpdate(other.ydoc);
  other.destroy();
  return u;
}

describe('UnsentTracker counting', () => {
  it('adds exactly one per LOCAL edit, for every policy', () => {
    const { engine, tracker } = setup();
    const { fields } = engine;
    fields.title.set('Camp 7');
    fields.headcount.increment(2);
    fields.alertLevel.raise(2);
    fields.zones.add('north');
    fields.notes.insert(0, 'abc');
    fields.events.append({ kind: 'opened' });
    fields.lead.claim();
    expect(tracker.unsentCount()).toBe(7);
    const item = engine.collection('items').create({ label: 'water' });
    expect(tracker.unsentCount()).toBe(8);
    item.fields.quantity.increment(5);
    expect(tracker.unsentCount()).toBe(9);
  });

  it('counts a transact group as one Local_Change', () => {
    const { engine, tracker, sent } = setup();
    engine.transact(() => {
      engine.fields.title.set('Camp 7');
      engine.fields.headcount.increment(1);
      engine.fields.notes.insert(0, 'x');
    });
    expect(tracker.unsentCount()).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it('adds nothing for no-op edits or an empty transact', () => {
    const { engine, tracker } = setup();
    engine.fields.alertLevel.raise(3);
    engine.fields.zones.add('north');
    expect(tracker.unsentCount()).toBe(2);
    engine.fields.alertLevel.raise(1);
    engine.fields.zones.remove('south');
    engine.transact(() => {});
    expect(tracker.unsentCount()).toBe(2);
  });

  it('adds one for a delete-only text edit', () => {
    const { engine, tracker } = setup();
    engine.fields.notes.insert(0, 'abc');
    engine.fields.notes.delete(0, 2);
    expect(tracker.unsentCount()).toBe(2);
  });

  it('adds nothing for CHANNEL or SERVER applies', () => {
    const { tracker, binding } = setup();
    binding.channel.applyUpdate(remoteUpdate(2));
    binding.applyRemote(remoteUpdate(3));
    expect(tracker.unsentCount()).toBe(0);
  });
});

describe('UnsentTracker confirmation', () => {
  it('a step 1 covering some changes removes exactly those and sets lastSyncAt', () => {
    const { engine, tracker, sent } = setup();
    engine.fields.title.set('a');
    engine.fields.headcount.increment(1);
    engine.fields.zones.add('north');
    expect(tracker.lastSyncAt()).toBeNull();
    tracker.onServerStepOne(stepOne(sent.slice(0, 2)));
    expect(tracker.unsentCount()).toBe(1);
    expect(tracker.lastSyncAt()).toBe(5001);
  });

  it('a step 1 covering nothing leaves lastSyncAt null', () => {
    const { engine, tracker } = setup();
    engine.fields.title.set('a');
    tracker.onServerStepOne(stepOne([]));
    expect(tracker.unsentCount()).toBe(1);
    expect(tracker.lastSyncAt()).toBeNull();
  });

  it('an echo of a sent update confirms it; a duplicate echo or smaller step 1 changes nothing', () => {
    const { engine, tracker, sent } = setup();
    engine.fields.title.set('a');
    engine.fields.headcount.increment(1);
    tracker.onServerStepOne(stepOne([]));
    tracker.onServerUpdate(sent[0]!);
    expect(tracker.unsentCount()).toBe(1);
    const at = tracker.lastSyncAt();
    tracker.onServerUpdate(sent[0]!);
    tracker.onServerStepOne(stepOne([]));
    expect(tracker.unsentCount()).toBe(1);
    expect(tracker.lastSyncAt()).toBe(at);
    tracker.onServerUpdate(sent[1]!);
    expect(tracker.unsentCount()).toBe(0);
    tracker.onServerUpdate(sent[1]!);
    tracker.onServerStepOne(stepOne([]));
    expect(tracker.unsentCount()).toBe(0);
  });

  it('a well-formed empty update changes nothing', () => {
    const { engine, tracker } = setup();
    engine.fields.title.set('a');
    tracker.onServerUpdate(Y.encodeStateAsUpdate(new Y.Doc()));
    expect(tracker.unsentCount()).toBe(1);
  });

  it('onDisconnect keeps pending and clears serverSV; an update before the next step 1 starts from empty', () => {
    const { engine, tracker, sent } = setup();
    engine.fields.title.set('a');
    engine.fields.headcount.increment(1);
    tracker.onServerStepOne(stepOne([sent[0]!]));
    expect(tracker.unsentCount()).toBe(1);
    tracker.onDisconnect();
    expect(tracker.unsentCount()).toBe(1);
    // serverSV is gone: confirm() alone removes nothing.
    tracker.confirm();
    expect(tracker.unsentCount()).toBe(1);
    // A remote update before step 1 raises only its own clients.
    tracker.onServerUpdate(remoteUpdate(9));
    expect(tracker.unsentCount()).toBe(1);
    tracker.onServerUpdate(sent[1]!);
    expect(tracker.unsentCount()).toBe(0);
  });
});

describe('UnsentTracker rows', () => {
  it('round-trips through toRows/fromRows', () => {
    const a = setup('device-a', 1);
    a.engine.fields.title.set('a');
    a.engine.fields.headcount.increment(1);
    a.engine.fields.notes.insert(0, 'x');
    a.tracker.onServerStepOne(stepOne([a.sent[0]!]));
    const rows = a.tracker.toRows('camp-7');
    expect(rows).toEqual([{ roomId: 'camp-7', clientId: 1, clocks: expect.any(Array) }]);
    expect(rows[0]!.clocks).toHaveLength(2);

    // Reopen: a fresh engine loaded with the same local data.
    const b = setup('device-a', 1);
    Y.applyUpdate(b.engine.ydoc, Y.encodeStateAsUpdate(a.engine.ydoc));
    b.tracker.fromRows(rows, Y.encodeStateVector(b.engine.ydoc));
    expect(b.tracker.unsentCount()).toBe(2);
    expect(b.tracker.toRows('camp-7')).toEqual(rows);
    // Loading again adds no duplicates.
    b.tracker.fromRows(rows, Y.encodeStateVector(b.engine.ydoc));
    expect(b.tracker.unsentCount()).toBe(2);
    // The restored entries confirm like live ones.
    b.tracker.onServerStepOne(stepOne(a.sent));
    expect(b.tracker.unsentCount()).toBe(0);
  });

  it('drops clocks beyond the local state vector and skips malformed rows', () => {
    const { engine, tracker } = setup('device-a', 1);
    engine.fields.title.set('a');
    const sv = Y.encodeStateVector(engine.ydoc);
    const end = Y.decodeStateVector(sv).get(1)!;
    const fresh = setup('device-a', 1);
    Y.applyUpdate(fresh.engine.ydoc, Y.encodeStateAsUpdate(engine.ydoc));
    fresh.tracker.fromRows(
      [
        { roomId: 'camp-7', clientId: 1, clocks: [end, end + 5] },
        { roomId: 'camp-7', clientId: 77, clocks: [3] },
        null,
        'row',
        { roomId: 'camp-7', clientId: -1, clocks: [1] },
        { roomId: 'camp-7', clientId: 1, clocks: 'nope' },
        { roomId: 'camp-7', clientId: 1, clocks: [0, 1.5, '2', Number.NaN] },
      ],
      sv,
    );
    expect(fresh.tracker.unsentCount()).toBe(1);
    expect(fresh.tracker.toRows('camp-7')).toEqual([{ roomId: 'camp-7', clientId: 1, clocks: [end] }]);
    expect(tracker.unsentCount()).toBe(1);
  });
});

describe('UnsentTracker onChange', () => {
  it('fires only when the count or lastSyncAt changes', () => {
    const { engine, tracker, sent } = setup();
    let calls = 0;
    const off = tracker.onChange(() => calls++);
    engine.fields.title.set('a');
    expect(calls).toBe(1);
    engine.fields.alertLevel.raise(0);
    engine.transact(() => {});
    tracker.onServerStepOne(stepOne([]));
    tracker.onDisconnect();
    expect(calls).toBe(1);
    tracker.onServerUpdate(sent[0]!);
    expect(calls).toBe(2);
    tracker.onServerUpdate(sent[0]!);
    expect(calls).toBe(2);
    off();
    engine.fields.title.set('b');
    expect(calls).toBe(2);
  });

  it('destroy stops counting', () => {
    const { engine, tracker } = setup();
    tracker.destroy();
    engine.fields.title.set('a');
    expect(tracker.unsentCount()).toBe(0);
  });
});
