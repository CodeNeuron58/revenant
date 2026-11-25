import { afterEach, describe, expect, it } from 'vitest';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import { CounterRangeError, PolicyOperationError, UnknownFieldError } from './errors';
import { LOCAL } from './origins';

const engines: { destroy(): void }[] = [];

function setup() {
  let clock = 1000;
  let ids = 0;
  const engine = new DocEngine(allPolicies, {
    deviceId: 'device-a',
    clientId: 1,
    now: () => ++clock,
    uuid: () => `uuid-${++ids}`,
  });
  engines.push(engine);
  const updates: { update: Uint8Array; origin: unknown }[] = [];
  engine.ydoc.on('update', (update: Uint8Array, origin: unknown) => updates.push({ update, origin }));
  const snapshots: ReturnType<typeof engine.values>[] = [];
  engine.subscribe((v) => snapshots.push(v));
  return { engine, updates, snapshots };
}

afterEach(() => {
  for (const e of engines.splice(0)) e.destroy();
});

describe('DocEngine root fields', () => {
  it('starts at the schema defaults', () => {
    const { engine } = setup();
    expect(engine.values()).toEqual({
      title: 'Camp board',
      headcount: 0,
      alertLevel: 0,
      zones: new Set(),
      notes: '',
      events: [],
      lead: { winner: null, conflict: null },
    });
  });

  it('applies every handle type and values() reflects it', () => {
    const { engine } = setup();
    const { fields } = engine;
    fields.title.set('Camp 7');
    fields.headcount.increment(3);
    fields.headcount.increment(-1);
    fields.alertLevel.raise(2);
    fields.zones.add('north');
    fields.zones.add('south');
    fields.zones.remove('north');
    fields.notes.insert(0, 'hello');
    fields.notes.delete(0, 1);
    fields.notes.replace('jello');
    fields.events.append({ kind: 'opened' });
    const claimed = fields.lead.claim();

    expect(claimed.ok).toBe(true);
    const v = engine.values();
    expect(v.title).toBe('Camp 7');
    expect(v.headcount).toBe(2);
    expect(v.alertLevel).toBe(2);
    expect([...v.zones]).toEqual(['south']);
    expect(v.notes).toBe('jello');
    expect(v.events).toHaveLength(1);
    expect(v.events[0]).toMatchObject({ by: 'device-a', value: { kind: 'opened' } });
    if (!claimed.ok) throw new Error('unreachable');
    expect(claimed.claimant.deviceId).toBe('device-a');
    expect(v.lead).toEqual({ winner: claimed.claimant, conflict: null });
    expect(fields.lead.winner()).toEqual(claimed.claimant);
    expect(fields.lead.conflict()).toBeNull();
  });

  it('uses the design Yjs layout and writes only schema fields', () => {
    const { engine } = setup();
    engine.fields.title.set('x');
    engine.fields.headcount.increment(1);
    engine.fields.notes.insert(0, 'ab');
    engine.fields.notes.delete(0, 1);
    engine.fields.events.append({ kind: 'k' });
    const doc = engine.ydoc;
    expect(doc.getMap('rv:root').get('title')).toBe('x');
    expect(doc.getMap('rv:f:headcount').get('device-a:1')).toBe(1);
    expect(doc.getText('rv:text:notes').toString()).toBe('b');
    expect(typeof doc.getMap('rv:rev').get('notes')).toBe('string');
    expect(doc.getArray('rv:log:events').length).toBe(1);
    const expected = ['rv:root', 'rv:rev', 'rv:text:notes', 'rv:log:events'].concat(
      ['headcount', 'alertLevel', 'zones', 'lead'].map((n) => `rv:f:${n}`),
    );
    expect([...doc.share.keys()].sort()).toEqual(expected.sort());
  });

  it('rejects an unknown key and a wrong operation before any transaction', () => {
    const { engine, updates, snapshots } = setup();
    engine.fields.title.set('before');
    const before = engine.values();
    updates.length = 0;
    snapshots.length = 0;
    let transactions = 0;
    engine.ydoc.on('beforeTransaction', () => transactions++);

    expect(() => engine.write('nope', 'set', 'x')).toThrow(UnknownFieldError);
    expect(() => engine.write('nope', 'set', 'x')).toThrow(/'nope'/);
    expect(() => engine.write('headcount', 'set', 5)).toThrow(PolicyOperationError);
    try {
      engine.write('headcount', 'set', 5);
    } catch (e) {
      expect(e).toMatchObject({ field: 'headcount', policy: 'counter', op: 'set' });
    }
    expect(() => engine.write('title', 'toString')).toThrow(PolicyOperationError);
    expect(() => engine.fields.headcount.increment(1.5)).toThrow(CounterRangeError);

    expect(transactions).toBe(0);
    expect(updates).toHaveLength(0);
    expect(snapshots).toHaveLength(0);
    expect(engine.values()).toEqual(before);
  });

  it('write() is the untyped entry and returns the claim result', () => {
    const { engine } = setup();
    engine.write('headcount', 'increment', 4);
    const r = engine.write('lead', 'claim');
    expect(engine.values().headcount).toBe(4);
    expect(r).toMatchObject({ ok: true, claimant: { deviceId: 'device-a' } });
  });

  it('returns synchronously with subscribers notified before the update is emitted', () => {
    const { engine } = setup();
    const order: string[] = [];
    engine.subscribe((v) => order.push(`sub:${v.headcount}`));
    engine.ydoc.on('update', (_u: Uint8Array, origin: unknown) => order.push(origin === LOCAL ? 'update:local' : 'update'));

    const result = engine.fields.headcount.increment(1);

    expect(result).toBeUndefined();
    expect(order).toEqual(['sub:1', 'update:local']);
  });

  it('transact(fn) groups several handle calls into one update and one notification', () => {
    const { engine, updates, snapshots } = setup();
    engine.transact(() => {
      engine.fields.title.set('grouped');
      engine.fields.headcount.increment(2);
      engine.fields.zones.add('east');
      engine.fields.notes.insert(0, 'hi');
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.origin).toBe(LOCAL);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ title: 'grouped', headcount: 2, notes: 'hi' });
  });

  it('a no-op call emits no update and notifies nobody', () => {
    const { engine, updates, snapshots } = setup();
    engine.fields.alertLevel.raise(2);
    engine.fields.lead.claim();
    updates.length = 0;
    snapshots.length = 0;

    engine.fields.alertLevel.raise(2);
    engine.fields.alertLevel.raise(1);
    engine.fields.zones.remove('absent');
    engine.fields.notes.insert(0, '');
    engine.fields.notes.delete(0, 0);
    engine.fields.notes.replace('');
    const again = engine.fields.lead.claim();
    engine.transact(() => engine.fields.alertLevel.raise(0));

    expect(again).toMatchObject({ ok: false, reason: 'already-claimed' });
    expect(updates).toHaveLength(0);
    expect(snapshots).toHaveLength(0);
  });

  it('stops notifying after unsubscribe', () => {
    const { engine } = setup();
    const seen: number[] = [];
    const off = engine.subscribe((v) => seen.push(v.headcount));
    engine.fields.headcount.increment(1);
    off();
    engine.fields.headcount.increment(1);
    expect(seen).toEqual([1]);
  });

  it('types: a missing operation or a wrong value type is a compile error', () => {
    // Checked by `pnpm typecheck`; never executed.
    const typeOnly = (e: ReturnType<typeof setup>['engine']): void => {
      // @ts-expect-error counter fields change only by increments (Req 1.6)
      e.fields.headcount.set(5);
      // @ts-expect-error log fields have no remove
      e.fields.events.remove();
      // @ts-expect-error max fields have no set
      e.fields.alertLevel.set(1);
      // @ts-expect-error lww title takes a string (Req 1.5)
      e.fields.title.set(5);
      // @ts-expect-error log entries must match the declared type (Req 1.5)
      e.fields.events.append({ kind: 1 });
      // @ts-expect-error no such field
      e.fields.nope.set('x');
      const n: number = e.values().headcount;
      const s: string = e.values().notes;
      void n;
      void s;
    };
    expect(typeof typeOnly).toBe('function');
  });
});
