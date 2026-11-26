import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { defineDoc, f } from './define-doc';
import { DocEngine } from './doc-engine';
import { CounterRangeError, PolicyOperationError, UnknownFieldError } from './errors';
import { LOCAL } from './origins';
import type { KitErrorEvent } from './sync-status';

const engines: { destroy(): void }[] = [];

function setup(deviceId = 'device-a', clientId = 1, idPrefix = 'uuid') {
  let clock = 1000;
  let ids = 0;
  const engine = new DocEngine(allPolicies, {
    deviceId,
    clientId,
    now: () => ++clock,
    uuid: () => `${idPrefix}-${++ids}`,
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
      items: {},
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
    const expected = ['rv:root', 'rv:rev', 'rv:text:notes', 'rv:log:events', 'rv:c:items'].concat(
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

// Delivers every update each replica holds to the other (full state both ways).
function exchange(a: { ydoc: Y.Doc }, b: { ydoc: Y.Doc }): void {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc));
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc));
}

const ITEM_DEFAULTS = {
  label: '',
  quantity: 0,
  urgency: 0,
  done: false,
  tags: new Set(),
  notes: '',
  deliveries: [],
  courier: { winner: null, conflict: null },
};

describe('DocEngine record collections', () => {
  it('create() without initial: id from the injected uuid, every container slot, one update', () => {
    const { engine, updates, snapshots } = setup();
    const items = engine.collection('items');

    const rec = items.create();

    expect(rec.id).toBe('uuid-1');
    expect(items.ids()).toEqual(['uuid-1']);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.origin).toBe(LOCAL);
    expect(snapshots).toHaveLength(1);
    expect(engine.values().items).toEqual({ 'uuid-1': ITEM_DEFAULTS });

    const record = engine.ydoc.getMap('rv:c:items').get('uuid-1') as Y.Map<unknown>;
    expect(record).toBeInstanceOf(Y.Map);
    // lww without initial stores nothing (read falls back to the default).
    expect([...record.keys()].sort()).toEqual(
      ['quantity', 'urgency', 'done', 'tags', 'notes', 'deliveries', 'courier'].sort(),
    );
    for (const k of ['quantity', 'urgency', 'done', 'tags', 'courier']) expect(record.get(k)).toBeInstanceOf(Y.Map);
    expect((record.get('notes') as Y.Map<unknown>).get('t')).toBeInstanceOf(Y.Text);
    expect(record.get('deliveries')).toBeInstanceOf(Y.Array);
  });

  it('create(initial) writes each value through its policy in the same single update', () => {
    const { engine, updates, snapshots } = setup();
    const rec = engine.collection('items').create({
      label: 'Water',
      quantity: 12,
      urgency: 2,
      done: true,
      tags: ['b', 'a', 'b'],
      notes: 'hi',
      deliveries: [{ qty: 1, note: 'first' }],
    });

    expect(updates).toHaveLength(1);
    expect(snapshots).toHaveLength(1);
    const v = engine.values().items[rec.id];
    expect(v).toMatchObject({ label: 'Water', quantity: 12, urgency: 2, done: true, notes: 'hi' });
    expect([...(v?.tags ?? [])]).toEqual(['a', 'b']);
    expect(v?.deliveries).toHaveLength(1);
    expect(v?.deliveries[0]).toMatchObject({ by: 'device-a', value: { qty: 1, note: 'first' } });
    expect(v?.courier).toEqual({ winner: null, conflict: null });

    const record = engine.ydoc.getMap('rv:c:items').get(rec.id) as Y.Map<unknown>;
    expect(record.get('label')).toBe('Water');
    expect((record.get('quantity') as Y.Map<number>).toJSON()).toEqual({ 'device-a:1': 12 });
    expect((record.get('urgency') as Y.Map<number>).toJSON()).toEqual({ 'device-a:1': 2 });
  });

  it('the creator counter entry is initial − default', () => {
    const def = defineDoc({ name: 'rows', collections: { rows: { fields: { n: f.counter(5) } } } });
    const engine = new DocEngine(def, { deviceId: 'd', clientId: 7, uuid: () => 'row-1' });
    engines.push(engine);

    engine.collection('rows').create({ n: 8 });

    const record = engine.ydoc.getMap('rv:c:rows').get('row-1') as Y.Map<unknown>;
    expect((record.get('n') as Y.Map<number>).toJSON()).toEqual({ 'd:7': 3 });
    expect(engine.values().rows['row-1']).toEqual({ n: 8 });
  });

  it('a rejected create opens no transaction and leaves no record', () => {
    const { engine, updates, snapshots } = setup();
    const items = engine.collection('items');
    let transactions = 0;
    engine.ydoc.on('beforeTransaction', () => transactions++);
    const loose = items as unknown as { create(initial: unknown): unknown };

    expect(() => loose.create({ quantity: 1.5 })).toThrow(CounterRangeError);
    try {
      loose.create({ quantity: 1.5 });
    } catch (e) {
      expect((e as CounterRangeError).field).toMatch(/^items\/uuid-\d+\/quantity$/);
    }
    expect(() => loose.create({ nope: 1 })).toThrow(UnknownFieldError);
    // The last field in schema order is bad; the earlier ones must not be written.
    expect(() => loose.create({ label: 'ok', deliveries: [{ qty: 'x' }] })).toThrow(TypeError);
    expect(() => loose.create({ courier: 'me' })).toThrow(TypeError);
    expect(() => loose.create(5)).toThrow(TypeError);

    expect(transactions).toBe(0);
    expect(updates).toHaveLength(0);
    expect(snapshots).toHaveLength(0);
    expect(items.ids()).toEqual([]);
    expect(engine.values().items).toEqual({});
  });

  it('record handles, write paths and their errors', () => {
    const { engine, updates } = setup();
    const items = engine.collection('items');
    const rec = items.create();
    const path = (field: string) => `items/${rec.id}/${field}`;

    rec.fields.quantity.increment(3);
    engine.write(path('quantity'), 'increment', 2);
    rec.fields.label.set('Rice');
    rec.fields.urgency.raise(3);
    rec.fields.done.raise(true);
    rec.fields.tags.add('dry');
    rec.fields.notes.replace('two sacks');
    rec.fields.deliveries.append({ qty: 2, note: 'north gate' });
    const claimed = rec.fields.courier.claim();
    expect(claimed.ok).toBe(true);
    expect(rec.fields.courier.conflict()).toBeNull();
    expect(items.get(rec.id)?.fields.courier.winner()).toEqual(claimed.ok ? claimed.claimant : null);
    expect(engine.values().items[rec.id]).toMatchObject({
      label: 'Rice',
      quantity: 5,
      urgency: 3,
      done: true,
      notes: 'two sacks',
    });

    updates.length = 0;
    let transactions = 0;
    engine.ydoc.on('beforeTransaction', () => transactions++);
    expect(() => engine.write(`nope/${rec.id}/quantity`, 'increment', 1)).toThrow(UnknownFieldError);
    expect(() => engine.write('items/missing/quantity', 'increment', 1)).toThrow(/'items\/missing\/quantity'/);
    expect(() => engine.write(path('nope'), 'increment', 1)).toThrow(UnknownFieldError);
    expect(() => engine.write(`items/${rec.id}`, 'increment', 1)).toThrow(UnknownFieldError);
    expect(() => engine.write(`items/${rec.id}/quantity/x`, 'increment', 1)).toThrow(UnknownFieldError);
    expect(() => engine.write(path('quantity'), 'set', 1)).toThrow(PolicyOperationError);
    try {
      engine.write(path('quantity'), 'set', 1);
    } catch (e) {
      expect(e).toMatchObject({ field: path('quantity'), policy: 'counter', op: 'set' });
    }
    expect(() => rec.fields.quantity.increment(0.5)).toThrow(CounterRangeError);
    try {
      rec.fields.quantity.increment(0.5);
    } catch (e) {
      expect(e).toBeInstanceOf(CounterRangeError);
      expect((e as CounterRangeError).field).toBe(path('quantity'));
    }
    expect(() => (engine as unknown as { collection(n: string): unknown }).collection('nope')).toThrow(
      UnknownFieldError,
    );
    expect(items.get('missing')).toBeUndefined();
    expect(transactions).toBe(0);
    expect(updates).toHaveLength(0);
  });

  it('two replicas create records concurrently, edit each other’s records and converge', () => {
    const a = setup('device-a', 1, 'a').engine;
    const b = setup('device-b', 2, 'b').engine;
    const ra = a.collection('items').create({ label: 'Water', quantity: 10 });
    const rb = b.collection('items').create({ label: 'Rice', tags: ['dry'] });
    exchange(a, b);

    // Concurrent edits on both records from both replicas.
    a.collection('items').get(rb.id)?.fields.quantity.increment(4);
    b.collection('items').get(rb.id)?.fields.quantity.increment(-1);
    a.collection('items').get(ra.id)?.fields.tags.add('cold');
    b.collection('items').get(ra.id)?.fields.quantity.increment(5);
    b.collection('items').get(ra.id)?.fields.urgency.raise(2);
    a.collection('items').get(ra.id)?.fields.urgency.raise(1);
    b.collection('items').get(ra.id)?.fields.deliveries.append({ qty: 3, note: 'b' });
    exchange(a, b);

    expect(a.collection('items').ids()).toEqual(['a-1', 'b-1']);
    expect(b.collection('items').ids()).toEqual(['a-1', 'b-1']);
    expect(a.values()).toEqual(b.values());
    const items = a.values().items;
    expect(items[ra.id]).toMatchObject({ label: 'Water', quantity: 15, urgency: 2 });
    expect([...(items[ra.id]?.tags ?? [])]).toEqual(['cold']);
    expect(items[ra.id]?.deliveries).toHaveLength(1);
    expect(items[rb.id]).toMatchObject({ label: 'Rice', quantity: 3 });
    expect([...(items[rb.id]?.tags ?? [])]).toEqual(['dry']);
  });

  it('conflicts() lists root and record Conflict_Records with their field paths', () => {
    const a = setup('device-a', 1, 'a').engine;
    const b = setup('device-b', 2, 'b').engine;
    const rec = a.collection('items').create();
    a.collection('items').create(); // a record without a conflict
    exchange(a, b);
    expect(a.conflicts()).toEqual([]);

    a.fields.lead.claim();
    b.fields.lead.claim();
    a.collection('items').get(rec.id)?.fields.courier.claim();
    b.collection('items').get(rec.id)?.fields.courier.claim();
    exchange(a, b);

    const conflicts = a.conflicts();
    expect(b.conflicts()).toEqual(conflicts);
    expect(conflicts.map((c) => c.field)).toEqual(['lead', `items/${rec.id}/courier`]);
    for (const c of conflicts) {
      expect(c.claimants.map((x) => x.deviceId).sort()).toEqual(['device-a', 'device-b']);
      expect(c.winner).toEqual(c.claimants[0]);
    }
    expect(a.values().items[rec.id]?.courier.conflict).toEqual(conflicts[1]);
    expect(b.collection('items').get(rec.id)?.fields.courier.conflict()).toEqual(conflicts[1]);
  });

  it('types: record handles and initial values are typed per collection', () => {
    // Checked by `pnpm typecheck`; never executed.
    const typeOnly = (e: ReturnType<typeof setup>['engine']): void => {
      const items = e.collection('items');
      const rec = items.create({ label: 'x', quantity: 1, tags: ['a'], deliveries: [{ qty: 1, note: '' }] });
      // @ts-expect-error counter record fields change only by increments
      rec.fields.quantity.set(5);
      // @ts-expect-error lww label takes a string
      items.create({ label: 5 });
      // @ts-expect-error claim fields take no initial value
      items.create({ courier: null });
      // @ts-expect-error no such collection
      e.collection('nope');
      const q: number | undefined = e.values().items['id']?.quantity;
      void q;
    };
    expect(typeof typeOnly).toBe('function');
  });
});

// An edit by another writer that bypasses the kit: a plain Y.Doc that starts
// from the engine's state, edits it, and sends back only its own changes.
function remoteEdit(engine: { ydoc: Y.Doc }, edit: (doc: Y.Doc) => void): void {
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(engine.ydoc));
  const before = Y.encodeStateVector(remote);
  edit(remote);
  Y.applyUpdate(engine.ydoc, Y.encodeStateAsUpdate(remote, before), 'remote');
  remote.destroy();
}

// An `lww` Field without a validator accepts any JSON value, so a nested Yjs
// type is what makes its slot malformed.
function notJson(): Y.Map<unknown> {
  return new Y.Map<unknown>();
}

function remoteRecord(doc: Y.Doc, id: string): Y.Map<unknown> {
  return doc.getMap<unknown>('rv:c:items').get(id) as Y.Map<unknown>;
}

describe('DocEngine read validation and Relayed_Data', () => {
  it('a malformed root slot shows the last valid value and reports once until a valid read', () => {
    const { engine, snapshots } = setup();
    const events: KitErrorEvent[] = [];
    const off = engine.onError((e) => events.push(e));
    engine.fields.title.set('Camp 7');

    expect(() => remoteEdit(engine, (d) => d.getMap('rv:root').set('title', notJson()))).not.toThrow();
    expect(engine.values().title).toBe('Camp 7');
    expect(snapshots.at(-1)?.title).toBe('Camp 7');
    expect(events).toEqual([{ kind: 'invalid-remote-data', path: 'title' }]);

    // Repeated reads, an edit to another field, and a later change that
    // leaves the slot malformed all stay quiet.
    engine.values();
    engine.values();
    engine.fields.headcount.increment(1);
    remoteEdit(engine, (d) => d.getMap('rv:root').set('title', notJson()));
    expect(engine.values().title).toBe('Camp 7');
    expect(events).toHaveLength(1);

    // A valid remote value is read as valid, which clears the mark.
    remoteEdit(engine, (d) => d.getMap('rv:root').set('title', 'Camp 8'));
    expect(engine.values().title).toBe('Camp 8');
    expect(events).toHaveLength(1);

    // Becoming malformed again after that valid read reports again.
    remoteEdit(engine, (d) => d.getMap('rv:root').set('title', notJson()));
    expect(engine.values().title).toBe('Camp 8');
    expect(events).toEqual([
      { kind: 'invalid-remote-data', path: 'title' },
      { kind: 'invalid-remote-data', path: 'title' },
    ]);

    off();
    remoteEdit(engine, (d) => d.getMap('rv:root').set('title', 'Camp 9'));
    remoteEdit(engine, (d) => d.getMap('rv:root').set('title', notJson()));
    expect(events).toHaveLength(2);
  });

  it('an edit on a malformed root field is skipped: nothing written, reported, no throw', () => {
    const { engine, updates } = setup();
    engine.fields.title.set('Camp 7');
    engine.fields.headcount.increment(2);
    remoteEdit(engine, (d) => {
      d.getMap('rv:root').set('title', notJson());
      d.getMap('rv:f:headcount').set('someone', 'nope');
    });
    const events: KitErrorEvent[] = [];
    engine.onError((e) => events.push(e));
    let transactions = 0;
    engine.ydoc.on('beforeTransaction', () => transactions++);
    const before = updates.length;
    const stored = engine.ydoc.getMap('rv:root').get('title');

    // lww set no longer overwrites the malformed value.
    expect(() => engine.fields.title.set('Camp 8')).not.toThrow();
    expect(() => engine.write('headcount', 'increment', 1)).not.toThrow();
    expect(engine.write('headcount', 'increment', 1)).toBeUndefined();

    expect(transactions).toBe(0);
    expect(updates).toHaveLength(before);
    expect(engine.ydoc.getMap('rv:root').get('title')).toBe(stored);
    expect(engine.values()).toMatchObject({ title: 'Camp 7', headcount: 2 });
    // Every skipped edit reports; the read afterwards stays quiet.
    expect(events).toEqual([
      { kind: 'invalid-remote-data', path: 'title' },
      { kind: 'invalid-remote-data', path: 'headcount' },
      { kind: 'invalid-remote-data', path: 'headcount' },
    ]);

    // A bad argument still throws on a malformed field, before anything else.
    expect(() => engine.fields.headcount.increment(0.5)).toThrow(CounterRangeError);
    expect(() => engine.write('title', 'set', Number.NaN)).toThrow(TypeError);
    expect(() => engine.write('headcount', 'set', 1)).toThrow(PolicyOperationError);
    expect(transactions).toBe(0);
    expect(events).toHaveLength(3);
  });

  it('a slot that was never valid reads as the default', () => {
    const engine = new DocEngine(allPolicies, { deviceId: 'device-a', clientId: 1 });
    engines.push(engine);
    const events: KitErrorEvent[] = [];
    engine.onError((e) => events.push(e));

    remoteEdit(engine, (d) => d.getMap('rv:f:headcount').set('someone', 'nope'));
    expect(engine.values().headcount).toBe(0);
    expect(events).toEqual([{ kind: 'invalid-remote-data', path: 'headcount' }]);
  });

  it('malformed record fields show their last valid values under the record field path', () => {
    const { engine } = setup();
    const rec = engine.collection('items').create({ label: 'Water', quantity: 3 });
    const path = (name: string) => `items/${rec.id}/${name}`;
    const events: KitErrorEvent[] = [];
    engine.onError((e) => events.push(e));

    remoteEdit(engine, (d) => {
      remoteRecord(d, rec.id).set('label', notJson());
      remoteRecord(d, rec.id).set('quantity', 'not a map');
    });
    expect(engine.values().items[rec.id]).toMatchObject({ label: 'Water', quantity: 3 });
    expect(events).toEqual([
      { kind: 'invalid-remote-data', path: path('label') },
      { kind: 'invalid-remote-data', path: path('quantity') },
    ]);
    engine.values();
    expect(events).toHaveLength(2);

    // Edits on the malformed record fields are skipped and reported each time.
    remoteEdit(engine, (d) => remoteRecord(d, rec.id).set('courier', 'not a map'));
    expect(events).toHaveLength(3);
    let transactions = 0;
    engine.ydoc.on('beforeTransaction', () => transactions++);
    expect(() => rec.fields.label.set('Rice')).not.toThrow();
    expect(() => rec.fields.quantity.increment(1)).not.toThrow();
    expect(rec.fields.courier.claim()).toEqual({ ok: false, reason: 'invalid-data' });
    expect(transactions).toBe(0);
    expect(engine.values().items[rec.id]).toMatchObject({ label: 'Water', quantity: 3 });
    expect(events.slice(3)).toEqual([
      { kind: 'invalid-remote-data', path: path('label') },
      { kind: 'invalid-remote-data', path: path('quantity') },
      { kind: 'invalid-remote-data', path: path('courier') },
    ]);

    // A bad argument still throws.
    expect(() => rec.fields.quantity.increment(0.5)).toThrow(CounterRangeError);
    expect(transactions).toBe(0);
  });

  it('an edit on a record entry that is not a Y.Map is skipped and reported, not thrown', () => {
    const { engine, updates } = setup();
    const events: KitErrorEvent[] = [];
    engine.onError((e) => events.push(e));
    remoteEdit(engine, (d) => d.getMap('rv:c:items').set('bogus', 5));
    engine.values();
    expect(events).toEqual([{ kind: 'invalid-remote-data', path: 'items/bogus' }]);
    const before = updates.length;

    expect(engine.write('items/bogus/quantity', 'increment', 1)).toBeUndefined();
    expect(engine.write('items/bogus/courier', 'claim')).toEqual({ ok: false, reason: 'invalid-data' });
    expect(updates).toHaveLength(before);
    expect(engine.ydoc.getMap('rv:c:items').get('bogus')).toBe(5);
    expect(events.slice(1)).toEqual([
      { kind: 'invalid-remote-data', path: 'items/bogus' },
      { kind: 'invalid-remote-data', path: 'items/bogus' },
    ]);

    // The declaration is still checked: a bad argument, an unknown op or an unknown field throws.
    expect(() => engine.write('items/bogus/quantity', 'increment', 0.5)).toThrow(CounterRangeError);
    expect(() => engine.write('items/bogus/quantity', 'set', 1)).toThrow(PolicyOperationError);
    expect(() => engine.write('items/bogus/nope', 'set', 1)).toThrow(UnknownFieldError);
    expect(() => engine.write('items/missing/quantity', 'increment', 1)).toThrow(UnknownFieldError);
  });

  it('a record entry that is not a Y.Map is skipped, reported and kept in the Replica', () => {
    const { engine } = setup();
    const rec = engine.collection('items').create();
    const events: KitErrorEvent[] = [];
    engine.onError((e) => events.push(e));

    remoteEdit(engine, (d) => d.getMap('rv:c:items').set('bogus', 5));
    expect(engine.collection('items').ids()).toEqual([rec.id]);
    expect(Object.keys(engine.values().items)).toEqual([rec.id]);
    expect(engine.collection('items').get('bogus')).toBeUndefined();
    expect(events).toEqual([{ kind: 'invalid-remote-data', path: 'items/bogus' }]);
    expect(engine.ydoc.getMap('rv:c:items').get('bogus')).toBe(5);
  });

  it('undeclared root and record keys are hidden from the App and relayed unchanged', () => {
    const { engine, snapshots } = setup();
    const rec = engine.collection('items').create();
    const events: KitErrorEvent[] = [];
    engine.onError((e) => events.push(e));

    remoteEdit(engine, (d) => {
      d.getMap('rv:root').set('future', 'x');
      d.getMap('rv:other').set('k', 1);
      remoteRecord(d, rec.id).set('extra', 'y');
    });
    engine.fields.title.set('After');

    const rootKeys = ['title', 'headcount', 'alertLevel', 'zones', 'notes', 'events', 'lead', 'items'];
    const recordKeys = ['label', 'quantity', 'urgency', 'done', 'tags', 'notes', 'deliveries', 'courier'];
    for (const v of [engine.values(), snapshots.at(-1)]) {
      expect(Object.keys(v ?? {})).toEqual(rootKeys);
      expect(Object.keys(v?.items[rec.id] ?? {})).toEqual(recordKeys);
    }
    expect(events).toEqual([]);

    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(engine.ydoc));
    expect(copy.getMap('rv:root').get('future')).toBe('x');
    expect(copy.getMap('rv:other').get('k')).toBe(1);
    expect(remoteRecord(copy, rec.id).get('extra')).toBe('y');
    copy.destroy();
  });

  it('a merged counter total beyond the safe range clamps and reports counter-overflow once', () => {
    const a = setup('device-a', 1);
    const b = setup('device-b', 2);
    const events: KitErrorEvent[] = [];
    a.engine.onError((e) => events.push(e));

    a.engine.fields.headcount.increment(Number.MAX_SAFE_INTEGER);
    b.engine.fields.headcount.increment(Number.MAX_SAFE_INTEGER);
    expect(() => exchange(a.engine, b.engine)).not.toThrow();

    expect(a.engine.values().headcount).toBe(Number.MAX_SAFE_INTEGER);
    expect(b.engine.values().headcount).toBe(Number.MAX_SAFE_INTEGER);
    a.engine.values();
    expect(events).toEqual([{ kind: 'counter-overflow', path: 'headcount' }]);
  });

  it('a throwing onError listener does not break the engine or later edits', () => {
    const rethrown: (() => void)[] = [];
    vi.stubGlobal('queueMicrotask', (fn: () => void) => {
      rethrown.push(fn);
    });
    try {
      const { engine, updates } = setup();
      engine.onError(() => {
        throw new Error('listener bug');
      });
      const events: KitErrorEvent[] = [];
      engine.onError((e) => events.push(e));

      expect(() => remoteEdit(engine, (d) => d.getMap('rv:root').set('title', notJson()))).not.toThrow();
      expect(events).toHaveLength(1);
      expect(rethrown).toHaveLength(1);
      expect(rethrown[0]).toThrow('listener bug');

      const before = updates.length;
      engine.fields.headcount.increment(4);
      expect(engine.values().headcount).toBe(4);
      expect(updates).toHaveLength(before + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('DocEngine local-first edits (Req 4.6, 4.7, 4.8)', () => {
  it('Req 4.8: without a uuid option, create() takes the record id from crypto.randomUUID on the device', () => {
    const made: string[] = [];
    const real = crypto.randomUUID.bind(crypto);
    const spy = vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
      const id = real();
      made.push(id);
      return id;
    });
    const fetchSpy = vi.fn();
    const socketSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('WebSocket', socketSpy);
    try {
      const engine = new DocEngine(allPolicies, { deviceId: 'device-a', clientId: 1 });
      engines.push(engine);

      const rec = engine.collection('items').create();

      expect(spy).toHaveBeenCalled();
      expect(made).toContain(rec.id);
      expect(rec.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      // The id is usable at once: no promise, no server round trip.
      expect(Object.keys(engine.values().items)).toEqual([rec.id]);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(socketSpy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  function makeCtx() {
    const { engine } = setup();
    const rec = engine.collection('items').create();
    return { engine, rec };
  }
  type Ctx = ReturnType<typeof makeCtx>;
  type Snapshot = ReturnType<Ctx['engine']['values']>;
  interface EditCase {
    readonly name: string;
    readonly prep?: (c: Ctx) => void;
    readonly act: (c: Ctx) => unknown;
    readonly check: (v: Snapshot, c: Ctx, result: unknown) => void;
  }
  const item = (v: Snapshot, c: Ctx) => v.items[c.rec.id];

  const cases: readonly EditCase[] = [
    // Root fields
    { name: 'root lww set', act: (c) => c.engine.fields.title.set('Camp 7'), check: (v) => expect(v.title).toBe('Camp 7') },
    { name: 'root counter increment', act: (c) => c.engine.fields.headcount.increment(2), check: (v) => expect(v.headcount).toBe(2) },
    { name: 'root max raise', act: (c) => c.engine.fields.alertLevel.raise(3), check: (v) => expect(v.alertLevel).toBe(3) },
    { name: 'root set add', act: (c) => c.engine.fields.zones.add('north'), check: (v) => expect([...v.zones]).toEqual(['north']) },
    {
      name: 'root set remove',
      prep: (c) => c.engine.fields.zones.add('north'),
      act: (c) => c.engine.fields.zones.remove('north'),
      check: (v) => expect(v.zones.size).toBe(0),
    },
    { name: 'root text insert', act: (c) => c.engine.fields.notes.insert(0, 'hi'), check: (v) => expect(v.notes).toBe('hi') },
    {
      name: 'root text delete',
      prep: (c) => c.engine.fields.notes.insert(0, 'hi'),
      act: (c) => c.engine.fields.notes.delete(0, 1),
      check: (v) => expect(v.notes).toBe('i'),
    },
    { name: 'root text replace', act: (c) => c.engine.fields.notes.replace('new'), check: (v) => expect(v.notes).toBe('new') },
    {
      name: 'root log append',
      act: (c) => c.engine.fields.events.append({ kind: 'opened' }),
      check: (v) => expect(v.events.map((e) => e.value)).toEqual([{ kind: 'opened' }]),
    },
    {
      name: 'root claim',
      act: (c) => c.engine.fields.lead.claim(),
      check: (v) => expect(v.lead.winner?.deviceId).toBe('device-a'),
    },
    // Record fields
    { name: 'record lww set', act: (c) => c.rec.fields.label.set('Rice'), check: (v, c) => expect(item(v, c)?.label).toBe('Rice') },
    {
      name: 'record counter increment',
      act: (c) => c.rec.fields.quantity.increment(5),
      check: (v, c) => expect(item(v, c)?.quantity).toBe(5),
    },
    { name: 'record max raise (number)', act: (c) => c.rec.fields.urgency.raise(2), check: (v, c) => expect(item(v, c)?.urgency).toBe(2) },
    { name: 'record max raise (boolean)', act: (c) => c.rec.fields.done.raise(true), check: (v, c) => expect(item(v, c)?.done).toBe(true) },
    { name: 'record set add', act: (c) => c.rec.fields.tags.add('dry'), check: (v, c) => expect([...(item(v, c)?.tags ?? [])]).toEqual(['dry']) },
    {
      name: 'record set remove',
      prep: (c) => c.rec.fields.tags.add('dry'),
      act: (c) => c.rec.fields.tags.remove('dry'),
      check: (v, c) => expect(item(v, c)?.tags.size).toBe(0),
    },
    { name: 'record text insert', act: (c) => c.rec.fields.notes.insert(0, 'hi'), check: (v, c) => expect(item(v, c)?.notes).toBe('hi') },
    {
      name: 'record text delete',
      prep: (c) => c.rec.fields.notes.insert(0, 'hi'),
      act: (c) => c.rec.fields.notes.delete(1, 1),
      check: (v, c) => expect(item(v, c)?.notes).toBe('h'),
    },
    { name: 'record text replace', act: (c) => c.rec.fields.notes.replace('new'), check: (v, c) => expect(item(v, c)?.notes).toBe('new') },
    {
      name: 'record log append',
      act: (c) => c.rec.fields.deliveries.append({ qty: 1, note: 'gate' }),
      check: (v, c) => expect(item(v, c)?.deliveries.map((e) => e.value)).toEqual([{ qty: 1, note: 'gate' }]),
    },
    {
      name: 'record claim',
      act: (c) => c.rec.fields.courier.claim(),
      check: (v, c) => expect(item(v, c)?.courier.winner?.deviceId).toBe('device-a'),
    },
    // Record creation and grouped edits
    {
      name: 'collection.create',
      act: (c) => c.engine.collection('items').create({ label: 'Water' }),
      check: (v, _c, result) => {
        const id = (result as { id: string }).id;
        expect(v.items[id]?.label).toBe('Water');
      },
    },
    {
      name: 'transact block',
      act: (c) =>
        c.engine.transact(() => {
          c.engine.fields.title.set('grouped');
          c.engine.fields.headcount.increment(1);
          c.rec.fields.quantity.increment(4);
          c.rec.fields.notes.insert(0, 'x');
        }),
      check: (v, c) => {
        expect(v).toMatchObject({ title: 'grouped', headcount: 1 });
        expect(item(v, c)).toMatchObject({ quantity: 4, notes: 'x' });
      },
    },
  ];

  const isThenable = (x: unknown): boolean =>
    x !== null && (typeof x === 'object' || typeof x === 'function') && typeof (x as { then?: unknown }).then === 'function';

  it.each(cases)('Req 4.6, 4.7: $name returns synchronously after notifying subscribers with the change', (tc) => {
    const ctx = makeCtx();
    tc.prep?.(ctx);
    const order: string[] = [];
    const seen: Snapshot[] = [];
    ctx.engine.subscribe((v) => {
      order.push('subscriber called');
      seen.push(v);
    });

    const result = tc.act(ctx);
    order.push('call returned');

    expect(isThenable(result)).toBe(false);
    expect(result).not.toBeInstanceOf(Promise);
    expect(order).toEqual(['subscriber called', 'call returned']);
    const snapshot = seen[0];
    if (snapshot === undefined) throw new Error('subscriber was not called');
    tc.check(snapshot, ctx, result);
  });
});

describe('DocEngine values() with reserved names', () => {
  it('a collection named __proto__ with one record is an own key of values() and leaves the prototype alone', () => {
    const schema = defineDoc({
      name: 'proto-names',
      fields: { title: f.lww('') },
      collections: { ['__proto__']: { fields: { qty: f.counter(0) } } },
    });
    const engine = new DocEngine(schema, { deviceId: 'device-a', clientId: 1 });
    engines.push(engine);
    const loose = engine as unknown as { collection(name: string): { create(): { readonly id: string } } };
    const rec = loose.collection('__proto__').create();

    const values = engine.values() as unknown as Record<string, unknown>;
    expect(Object.getPrototypeOf(values)).toBeNull();
    expect(Object.hasOwn(values, '__proto__')).toBe(true);
    expect(Object.keys(values)).toEqual(['title', '__proto__']);

    const records = values['__proto__'] as Record<string, unknown>;
    expect(Object.getPrototypeOf(records)).toBeNull();
    expect(Object.keys(records)).toEqual([rec.id]);
    expect(records[rec.id]).toEqual({ qty: 0 });
    expect(Object.isFrozen(values) && Object.isFrozen(records)).toBe(true);
  });
});
