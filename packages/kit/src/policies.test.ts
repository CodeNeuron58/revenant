import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createReplicas, type Replicas } from '../test/replicas';
import { f, type CounterSpec, type LwwSpec, type MaxSpec } from './define-doc';
import { CounterRangeError } from './errors';
import { compareMax, counterPolicy, lwwPolicy, maxPolicy, type FieldTarget, type MapEntry } from './policies';

// Root layout from the design: lww in `rv:root`, counter and max in `rv:f:<field>`.
const title = f.lww('Camp board') as LwwSpec;
const qty = f.counter(2) as CounterSpec;
const urgency = f.max(0) as MaxSpec;
const done = f.max(false) as MaxSpec;

const lwwAt = (doc: Y.Doc): FieldTarget<LwwSpec, MapEntry> => ({
  field: 'title',
  spec: title,
  slot: { parent: doc.getMap('rv:root'), key: 'title' },
});
const readTitle = (doc: Y.Doc) => lwwPolicy.read(doc.getMap('rv:root').get('title'), title);

const counterAt = (doc: Y.Doc): FieldTarget<CounterSpec> => ({ field: 'qty', spec: qty, slot: doc.getMap('rv:f:qty') });
const readQty = (doc: Y.Doc) => counterPolicy.read(doc.getMap('rv:f:qty'), qty);

const maxAt = (doc: Y.Doc, field: 'urgency' | 'done'): FieldTarget<MaxSpec> => ({
  field,
  spec: field === 'urgency' ? urgency : done,
  slot: doc.getMap(`rv:f:${field}`),
});
const readMax = (doc: Y.Doc, field: 'urgency' | 'done') =>
  maxPolicy.read(doc.getMap(`rv:f:${field}`), field === 'urgency' ? urgency : done);

function doc(r: Replicas, i: number): Y.Doc {
  const d = r.docs[i];
  if (d === undefined) throw new Error(`no replica ${i}`);
  return d;
}

describe('lww', () => {
  it('reads the default before any write', () => {
    const r = createReplicas(1);
    expect(readTitle(doc(r, 0))).toEqual({ ok: true, value: 'Camp board' });
  });

  it('concurrent sets converge to one value in either delivery order', () => {
    const r = createReplicas(4);
    lwwPolicy.ops.set(lwwAt(doc(r, 0)), r.ctx(0), 'Camp A');
    lwwPolicy.ops.set(lwwAt(doc(r, 1)), r.ctx(1), 'Camp B');
    r.deliver(2, [0, 1]);
    r.deliver(3, [1, 0]);
    r.deliver(0, [1]);
    r.deliver(1, [0]);
    const values = r.docs.map((d) => readTitle(d));
    expect(new Set(values.map((v) => JSON.stringify(v))).size).toBe(1);
    expect(['Camp A', 'Camp B']).toContain((values[0] as { value: string }).value);
  });

  it('a set made after observing another write wins everywhere', () => {
    const r = createReplicas(3, { clientIds: [9, 1, 5] });
    lwwPolicy.ops.set(lwwAt(doc(r, 0)), r.ctx(0), 'first');
    r.deliver(1, [0]);
    lwwPolicy.ops.set(lwwAt(doc(r, 1)), r.ctx(1), 'second');
    r.deliver(2, [1, 0, 1]); // dependent update first, then its dependency, then a duplicate
    r.deliver(0, [1]);
    for (const d of r.docs) expect(readTitle(d)).toEqual({ ok: true, value: 'second' });
  });

  it('rejects invalid values and malformed stored data', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    expect(() => lwwPolicy.ops.set(lwwAt(d), r.ctx(0), Number.NaN)).toThrow(TypeError);
    expect(r.log).toHaveLength(0);
    d.getMap('rv:root').set('title', new Y.Map());
    expect(readTitle(d)).toEqual({ ok: false });
    const onlyStrings = f.lww('x', (v: unknown): v is string => typeof v === 'string') as LwwSpec;
    expect(lwwPolicy.read(42, onlyStrings)).toEqual({ ok: false });
  });
});

describe('counter', () => {
  it('sums concurrent increments, and duplicate delivery does not double count', () => {
    const r = createReplicas(2);
    counterPolicy.ops.increment(counterAt(doc(r, 0)), r.ctx(0), 3);
    counterPolicy.ops.increment(counterAt(doc(r, 0)), r.ctx(0), -1);
    counterPolicy.ops.increment(counterAt(doc(r, 1)), r.ctx(1), 5);
    r.deliverAll((to) => (to === 0 ? [2, 2, 0, 1] : [1, 0, 1, 0, 2]));
    for (const d of r.docs) expect(readQty(d)).toEqual({ ok: true, value: 2 + 3 - 1 + 5 });
  });

  it('rejects a bad increment before any transaction', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    let transactions = 0;
    d.on('afterTransaction', () => transactions++);
    counterPolicy.ops.increment(counterAt(d), r.ctx(0), Number.MAX_SAFE_INTEGER - 2);
    const before = { log: r.log.length, transactions, value: readQty(d) };
    for (const n of [1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 1]) {
      expect(() => counterPolicy.ops.increment(counterAt(d), r.ctx(0), n)).toThrow(CounterRangeError);
    }
    try {
      counterPolicy.ops.increment(counterAt(d), r.ctx(0), 1);
    } catch (e) {
      expect((e as CounterRangeError).field).toBe('qty');
    }
    expect({ log: r.log.length, transactions, value: readQty(d) }).toEqual(before);
  });

  it('increments only this writer entry and treats malformed containers as invalid', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    counterPolicy.ops.increment(counterAt(d), r.ctx(0), 4);
    counterPolicy.ops.increment(counterAt(d), r.ctx(0), 6);
    expect(d.getMap('rv:f:qty').toJSON()).toEqual({ [r.ctx(0).writerKey]: 10 });
    expect(counterPolicy.read(7, qty)).toEqual({ ok: false });
    d.getMap('rv:f:qty').set('intruder', 'x');
    expect(readQty(d)).toEqual({ ok: false });
  });

  it('create writes initial minus default as the creator entry', () => {
    const r = createReplicas(1);
    const record = new Y.Map<unknown>();
    doc(r, 0).getMap('rv:c:items').set('rec-1', record);
    counterPolicy.create(record, 'qty', qty, r.ctx(0), 5);
    expect(counterPolicy.read(record.get('qty'), qty)).toEqual({ ok: true, value: 5 });
    expect((record.get('qty') as Y.Map<number>).get(r.ctx(0).writerKey)).toBe(3);
  });
});

describe('max', () => {
  it('converges to the highest concurrent raise and never goes down', () => {
    const r = createReplicas(2);
    maxPolicy.ops.raise(maxAt(doc(r, 0), 'urgency'), r.ctx(0), 3);
    maxPolicy.ops.raise(maxAt(doc(r, 1), 'urgency'), r.ctx(1), 2);
    const seen: number[] = [];
    for (const seq of [1, 0, 1, 0]) {
      r.deliver(0, [seq]);
      r.deliver(1, [seq]);
      seen.push((readMax(doc(r, 1), 'urgency') as { value: number }).value);
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    for (const d of r.docs) expect(readMax(d, 'urgency')).toEqual({ ok: true, value: 3 });
  });

  it('a raise at or below the merged value emits no update', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    let transactions = 0;
    d.on('afterTransaction', () => transactions++);
    maxPolicy.ops.raise(maxAt(d, 'urgency'), r.ctx(0), 2);
    const before = { log: r.log.length, transactions };
    maxPolicy.ops.raise(maxAt(d, 'urgency'), r.ctx(0), 2);
    maxPolicy.ops.raise(maxAt(d, 'urgency'), r.ctx(0), 1);
    maxPolicy.ops.raise(maxAt(d, 'urgency'), r.ctx(0), 0); // the default
    expect({ log: r.log.length, transactions }).toEqual(before);
    expect(readMax(d, 'urgency')).toEqual({ ok: true, value: 2 });
  });

  it('orders false below true, so false never overwrites true', () => {
    expect(compareMax(false, true)).toBeLessThan(0);
    const r = createReplicas(2);
    maxPolicy.ops.raise(maxAt(doc(r, 0), 'done'), r.ctx(0), true);
    maxPolicy.ops.raise(maxAt(doc(r, 1), 'done'), r.ctx(1), false); // equals the default: no-op
    expect(r.log).toHaveLength(1);
    r.deliverAll();
    for (const d of r.docs) expect(readMax(d, 'done')).toEqual({ ok: true, value: true });
    maxPolicy.ops.raise(maxAt(doc(r, 1), 'done'), r.ctx(1), false);
    expect(r.log).toHaveLength(1);
  });

  it('rejects values of the wrong type and reads malformed entries as invalid', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    expect(() => maxPolicy.ops.raise(maxAt(d, 'done'), r.ctx(0), 1)).toThrow(TypeError);
    expect(() => maxPolicy.ops.raise(maxAt(d, 'urgency'), r.ctx(0), Number.NaN)).toThrow(TypeError);
    expect(r.log).toHaveLength(0);
    d.getMap('rv:f:urgency').set('intruder', true);
    expect(readMax(d, 'urgency')).toEqual({ ok: false });
    expect(maxPolicy.read('not a map', urgency)).toEqual({ ok: false });
  });
});

describe('replicas helper', () => {
  function run(order: readonly number[]): Uint8Array[] {
    const r = createReplicas(3);
    counterPolicy.ops.increment(counterAt(doc(r, 0)), r.ctx(0), 1);
    lwwPolicy.ops.set(lwwAt(doc(r, 1)), r.ctx(1), 'B');
    maxPolicy.ops.raise(maxAt(doc(r, 2), 'urgency'), r.ctx(2), 2);
    lwwPolicy.ops.set(lwwAt(doc(r, 2)), r.ctx(2), 'C');
    r.deliverAll(() => order);
    return r.docs.map((d) => Y.encodeStateAsUpdate(d));
  }

  it('records only each replica own updates and delivers deterministically', () => {
    const r = createReplicas(2);
    counterPolicy.ops.increment(counterAt(doc(r, 0)), r.ctx(0), 1);
    r.deliver(1, [0, 0]);
    expect(r.log.map((u) => [u.seq, u.from])).toEqual([[0, 0]]);
    expect(run([3, 1, 0, 2, 1, 3])).toEqual(run([3, 1, 0, 2, 1, 3]));
  });

  it('permutations with duplicates reach the same state', () => {
    const states = [
      [0, 1, 2, 3],
      [3, 2, 1, 0],
      [2, 2, 0, 3, 1, 0, 3],
    ].map((order) => run(order).map((u) => readTitle(applied(u))));
    for (const s of states) expect(s).toEqual(states[0]);
  });

  it('rejects unknown replicas and updates', () => {
    const r = createReplicas(1);
    expect(() => r.deliver(0, [0])).toThrow(RangeError);
    expect(() => r.ctx(1)).toThrow(RangeError);
    expect(() => createReplicas(2, { clientIds: [1, 1] })).toThrow(RangeError);
  });
});

function applied(update: Uint8Array): Y.Doc {
  const d = new Y.Doc();
  Y.applyUpdate(d, update);
  return d;
}
