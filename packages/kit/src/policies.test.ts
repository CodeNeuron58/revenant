import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createReplicas, type Replicas } from '../test/replicas';
import {
  f,
  type ClaimSpec,
  type CounterSpec,
  type JsonValue,
  type LogSpec,
  type LwwSpec,
  type MaxSpec,
  type SetSpec,
  type TextSpec,
} from './define-doc';
import { CounterRangeError } from './errors';
import {
  claimPolicy,
  compareClaims,
  compareMax,
  counterPolicy,
  logPolicy,
  lwwPolicy,
  maxPolicy,
  recordTextSlot,
  setPolicy,
  textPolicy,
  type Claimant,
  type ClaimValue,
  type FieldTarget,
  type LogEntry,
  type MapEntry,
  type TextSlot,
  type WriteCtx,
} from './policies';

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

  it('Req 3.13: a non-safe-integer increment and a negative overflow throw CounterRangeError naming the field', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    counterPolicy.ops.increment(counterAt(d), r.ctx(0), -Number.MAX_SAFE_INTEGER); // total 2 − (2^53 − 1)
    const transactions = countTransactions(d);
    const before = { log: r.log.length, value: readQty(d) };
    for (const n of [0.5, -(2 ** 53), -3]) {
      let thrown: unknown;
      try {
        counterPolicy.ops.increment(counterAt(d), r.ctx(0), n);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(CounterRangeError);
      expect((thrown as CounterRangeError).field).toBe('qty');
    }
    expect({ log: r.log.length, value: readQty(d), transactions: transactions() }).toEqual({ ...before, transactions: 0 });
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

// Root layout: set in `rv:f:<field>`, text in `rv:text:<field>` plus `rv:rev`, log in `rv:log:<field>`.
const tags = f.set('string') as SetSpec;
const sizes = f.set('number') as SetSpec;
const notes = f.text() as TextSpec;
type Delivery = { qty: number; note: string };
const isDelivery = (v: unknown): v is Delivery =>
  typeof v === 'object' && v !== null && typeof (v as Delivery).qty === 'number' && typeof (v as Delivery).note === 'string';
const deliveries = f.log<Delivery>(isDelivery) as LogSpec;

const setAt = (d: Y.Doc, field: 'tags' | 'sizes' = 'tags'): FieldTarget<SetSpec> => ({
  field,
  spec: field === 'tags' ? tags : sizes,
  slot: d.getMap(`rv:f:${field}`),
});
const readSet = (d: Y.Doc, field: 'tags' | 'sizes' = 'tags') => {
  const res = setPolicy.read(d.getMap(`rv:f:${field}`), field === 'tags' ? tags : sizes);
  if (!res.ok) throw new Error('set read failed');
  return [...res.value];
};

const textAt = (d: Y.Doc): FieldTarget<TextSpec, TextSlot> => ({
  field: 'notes',
  spec: notes,
  slot: { text: d.getText('rv:text:notes'), rev: { parent: d.getMap('rv:rev'), key: 'notes' } },
});
const readText = (d: Y.Doc) => textPolicy.read(d.getText('rv:text:notes'), notes);

const logAt = (d: Y.Doc): FieldTarget<LogSpec> => ({
  field: 'deliveries',
  spec: deliveries,
  slot: d.getArray('rv:log:deliveries'),
});
const readLog = (d: Y.Doc): readonly LogEntry[] => {
  const res = logPolicy.read(d.getArray('rv:log:deliveries'), deliveries);
  if (!res.ok) throw new Error('log read failed');
  return res.value;
};

/** Counts transactions on `d` from now on, so a test can prove an op opened none. */
function countTransactions(d: Y.Doc): () => number {
  let n = 0;
  d.on('afterTransaction', () => n++);
  return () => n;
}

describe('set', () => {
  it('a concurrent add and remove of the same member keeps it on every replica, in any order', () => {
    const r = createReplicas(4);
    setPolicy.ops.add(setAt(doc(r, 0)), r.ctx(0), 'water'); // seq 0
    r.deliverAll();
    setPolicy.ops.remove(setAt(doc(r, 1)), r.ctx(1), 'water'); // seq 1, observed only seq 0's tag
    setPolicy.ops.add(setAt(doc(r, 0)), r.ctx(0), 'water'); // seq 2, concurrent with seq 1
    r.deliver(0, [1]);
    r.deliver(1, [2, 2]);
    r.deliver(2, [1, 2]);
    r.deliver(3, [2, 1, 1]);
    for (const d of r.docs) expect(readSet(d)).toEqual(['water']);
  });

  it('a re-add survives when another replica concurrently first-adds and removes the same member', () => {
    // Under a nested per-member Y.Map layout, two concurrent first adds would each
    // create the member's container and Yjs would keep one, losing replica 2's re-add.
    const r = createReplicas(3);
    setPolicy.ops.add(setAt(doc(r, 0)), r.ctx(0), 'x'); // seq 0
    r.deliver(2, [0]);
    setPolicy.ops.remove(setAt(doc(r, 2)), r.ctx(2), 'x'); // seq 1
    setPolicy.ops.add(setAt(doc(r, 2)), r.ctx(2), 'x'); // seq 2, observed by no remove
    setPolicy.ops.add(setAt(doc(r, 1)), r.ctx(1), 'x'); // seq 3, concurrent first add
    setPolicy.ops.remove(setAt(doc(r, 1)), r.ctx(1), 'x'); // seq 4
    r.deliverAll((to) => (to === 1 ? [2, 1, 0] : [4, 3, 0, 1, 2]));
    for (const d of r.docs) expect(readSet(d)).toEqual(['x']);
  });

  it('a remove that observed the add removes the member everywhere', () => {
    const r = createReplicas(2);
    setPolicy.ops.add(setAt(doc(r, 0)), r.ctx(0), 'rice');
    setPolicy.ops.add(setAt(doc(r, 0)), r.ctx(0), 'rice'); // a second tag for the same member
    r.deliver(1, [0, 1]);
    setPolicy.ops.remove(setAt(doc(r, 1)), r.ctx(1), 'rice');
    r.deliverAll();
    for (const d of r.docs) expect(readSet(d)).toEqual([]);
  });

  it('removing an absent member emits no update', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    const transactions = countTransactions(d);
    setPolicy.ops.remove(setAt(d), r.ctx(0), 'ghost');
    setPolicy.ops.add(setAt(d), r.ctx(0), 'a');
    setPolicy.ops.remove(setAt(d), r.ctx(0), 'a');
    const before = { log: r.log.length, transactions: transactions() };
    setPolicy.ops.remove(setAt(d), r.ctx(0), 'a'); // already removed
    expect({ log: r.log.length, transactions: transactions() }).toEqual(before);
  });

  it("keeps the string '1' and the number 1 distinct and checks member types", () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    setPolicy.ops.add(setAt(d, 'tags'), r.ctx(0), '1');
    setPolicy.ops.add(setAt(d, 'sizes'), r.ctx(0), 1);
    setPolicy.ops.add(setAt(d, 'sizes'), r.ctx(0), 10);
    setPolicy.ops.add(setAt(d, 'sizes'), r.ctx(0), 2);
    expect(readSet(d, 'tags')).toEqual(['1']);
    expect(readSet(d, 'sizes')).toEqual([1, 2, 10]);
    const logged = r.log.length;
    expect(() => setPolicy.ops.add(setAt(d, 'sizes'), r.ctx(0), '1')).toThrow(TypeError);
    expect(() => setPolicy.ops.remove(setAt(d, 'tags'), r.ctx(0), 1)).toThrow(TypeError);
    expect(() => setPolicy.ops.add(setAt(d, 'sizes'), r.ctx(0), Number.NaN)).toThrow(TypeError);
    expect(r.log).toHaveLength(logged);
    d.getMap('rv:f:tags').set('bad-tag', { m: 1, on: true }); // a number in a string set
    expect(setPolicy.read(d.getMap('rv:f:tags'), tags)).toEqual({ ok: false });
    expect(setPolicy.read('not a map', tags)).toEqual({ ok: false });
  });

  it('duplicate delivery is idempotent', () => {
    const r = createReplicas(2);
    setPolicy.ops.add(setAt(doc(r, 0)), r.ctx(0), 'a');
    setPolicy.ops.add(setAt(doc(r, 0)), r.ctx(0), 'b');
    setPolicy.ops.remove(setAt(doc(r, 0)), r.ctx(0), 'a');
    r.deliver(1, [2, 0, 1, 2, 1, 0]);
    expect(readSet(doc(r, 1))).toEqual(['b']);
    expect(doc(r, 1).getMap('rv:f:tags').size).toBe(doc(r, 0).getMap('rv:f:tags').size);
  });

  it('create adds each distinct initial member once', () => {
    const r = createReplicas(1);
    const record = new Y.Map<unknown>();
    doc(r, 0).getMap('rv:c:items').set('rec-1', record);
    setPolicy.create(record, 'tags', tags, r.ctx(0), ['b', 'a', 'b']);
    expect(setPolicy.read(record.get('tags'), tags)).toEqual({ ok: true, value: new Set(['a', 'b']) });
    expect(() => setPolicy.create(record, 'tags2', tags, r.ctx(0), 'ab' as never)).toThrow(TypeError);
  });
});

describe('text', () => {
  it('concurrent inserts converge and keep each replica characters in author order', () => {
    const r = createReplicas(3);
    textPolicy.ops.insert(textAt(doc(r, 0)), r.ctx(0), 0, 'abc');
    textPolicy.ops.insert(textAt(doc(r, 0)), r.ctx(0), 3, 'de');
    textPolicy.ops.insert(textAt(doc(r, 1)), r.ctx(1), 0, 'XY');
    textPolicy.ops.insert(textAt(doc(r, 1)), r.ctx(1), 1, 'Z'); // XZY
    r.deliverAll((to) => (to === 2 ? [3, 1, 2, 0, 3] : [2, 3, 0, 1, 1]));
    const merged = readText(doc(r, 0));
    for (const d of r.docs) expect(readText(d)).toEqual(merged);
    const s = (merged as { value: string }).value;
    expect(s).toHaveLength(8);
    expect([...s].filter((c) => 'abcde'.includes(c)).join('')).toBe('abcde');
    expect([...s].filter((c) => 'XYZ'.includes(c)).join('')).toBe('XZY');
  });

  it('merges a concurrent delete and insert at character level', () => {
    const r = createReplicas(2);
    textPolicy.ops.insert(textAt(doc(r, 0)), r.ctx(0), 0, 'hello');
    r.deliverAll();
    textPolicy.ops.insert(textAt(doc(r, 0)), r.ctx(0), 5, ' world');
    textPolicy.ops.delete(textAt(doc(r, 1)), r.ctx(1), 0, 1);
    r.deliverAll();
    for (const d of r.docs) expect(readText(d)).toEqual({ ok: true, value: 'ello world' });
  });

  it('a delete writes rev so the local state vector advances; an insert does not need it', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    textPolicy.ops.insert(textAt(d), r.ctx(0), 0, 'abc');
    expect(d.getMap('rv:rev').has('notes')).toBe(false);
    const before = Y.decodeStateVector(Y.encodeStateVector(d)).get(d.clientID) ?? 0;
    textPolicy.ops.delete(textAt(d), r.ctx(0), 1, 1);
    const after = Y.decodeStateVector(Y.encodeStateVector(d)).get(d.clientID) ?? 0;
    expect(after).toBeGreaterThan(before);
    expect(typeof d.getMap('rv:rev').get('notes')).toBe('string');
    expect(readText(d)).toEqual({ ok: true, value: 'ac' });
  });

  it('rejects out-of-range positions and treats empty edits as no-ops', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    textPolicy.ops.insert(textAt(d), r.ctx(0), 0, 'abc');
    const transactions = countTransactions(d);
    expect(() => textPolicy.ops.insert(textAt(d), r.ctx(0), 4, 'x')).toThrow(RangeError);
    expect(() => textPolicy.ops.insert(textAt(d), r.ctx(0), -1, 'x')).toThrow(RangeError);
    expect(() => textPolicy.ops.delete(textAt(d), r.ctx(0), 2, 2)).toThrow(RangeError);
    expect(() => textPolicy.ops.delete(textAt(d), r.ctx(0), 0.5, 1)).toThrow(RangeError);
    expect(() => textPolicy.ops.insert(textAt(d), r.ctx(0), 0, 7 as never)).toThrow(TypeError);
    textPolicy.ops.insert(textAt(d), r.ctx(0), 1, '');
    textPolicy.ops.delete(textAt(d), r.ctx(0), 3, 0);
    textPolicy.ops.replace(textAt(d), r.ctx(0), 'abc');
    expect({ log: r.log.length, transactions: transactions() }).toEqual({ log: 1, transactions: 0 });
  });

  it('replace edits only the changed span and writes rev when it deletes', () => {
    const r = createReplicas(2);
    textPolicy.ops.insert(textAt(doc(r, 0)), r.ctx(0), 0, 'hello world');
    r.deliverAll();
    textPolicy.ops.replace(textAt(doc(r, 0)), r.ctx(0), 'hello there');
    textPolicy.ops.insert(textAt(doc(r, 1)), r.ctx(1), 0, '> '); // concurrent, outside the replaced span
    r.deliverAll();
    for (const d of r.docs) expect(readText(d)).toEqual({ ok: true, value: '> hello there' });
    expect(typeof doc(r, 0).getMap('rv:rev').get('notes')).toBe('string');
  });

  it('creates record slots as Y.Map{ t, rev } and reads malformed slots as invalid', () => {
    const r = createReplicas(1);
    const record = new Y.Map<unknown>();
    doc(r, 0).getMap('rv:c:items').set('rec-1', record);
    textPolicy.create(record, 'notes', notes, r.ctx(0), 'hi there');
    const slot = recordTextSlot(record.get('notes'));
    if (slot === null) throw new Error('no slot');
    textPolicy.ops.delete({ field: 'items.notes', spec: notes, slot }, r.ctx(0), 2, 6);
    expect(textPolicy.read(record.get('notes'), notes)).toEqual({ ok: true, value: 'hi' });
    expect(typeof (record.get('notes') as Y.Map<unknown>).get('rev')).toBe('string');
    expect(textPolicy.read(42, notes)).toEqual({ ok: false });
    expect(recordTextSlot('nope')).toBeNull();
    expect(() =>
      textPolicy.ops.insert(
        { field: 'notes', spec: notes, slot: { text: 'x', rev: { parent: record, key: 'rev' } } },
        r.ctx(0),
        0,
        'a',
      ),
    ).toThrow(TypeError);
  });
});

describe('log', () => {
  const entry = (qty: number, note = ''): JsonValue => ({ qty, note });

  it('appends from several replicas converge to one sequence, each entry once, in author order', () => {
    const r = createReplicas(3);
    logPolicy.ops.append(logAt(doc(r, 0)), r.ctx(0), entry(1, 'a1'));
    logPolicy.ops.append(logAt(doc(r, 0)), r.ctx(0), entry(2, 'a2'));
    logPolicy.ops.append(logAt(doc(r, 1)), r.ctx(1), entry(3, 'b1'));
    logPolicy.ops.append(logAt(doc(r, 2)), r.ctx(2), entry(4, 'c1'));
    logPolicy.ops.append(logAt(doc(r, 2)), r.ctx(2), entry(5, 'c2'));
    r.deliverAll((to) => [[4, 1, 0, 2, 3, 1], [0, 3, 3, 4, 2, 1], [2, 2, 1, 4, 0, 3]][to] ?? []);
    const ids = readLog(doc(r, 0)).map((e) => e.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    for (const d of r.docs) expect(readLog(d).map((e) => e.id)).toEqual(ids);
    const notesBy = (by: string) => readLog(doc(r, 1)).filter((e) => e.by === by).map((e) => (e.value as Delivery).note);
    expect(notesBy('device-0')).toEqual(['a1', 'a2']);
    expect(notesBy('device-2')).toEqual(['c1', 'c2']);
    expect(readLog(doc(r, 0))[0]).toMatchObject({ by: expect.any(String), at: expect.any(Number) });
  });

  it('rejects an invalid value before any transaction', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    const target = logAt(d); // the first root-type lookup on a fresh Y.Doc opens an empty transaction of its own
    const transactions = countTransactions(d);
    for (const bad of [{ qty: 'one', note: '' }, { qty: Number.NaN, note: '' }, 'text', null]) {
      expect(() => logPolicy.ops.append(target, r.ctx(0), bad as JsonValue)).toThrow(TypeError);
    }
    expect({ log: r.log.length, transactions: transactions() }).toEqual({ log: 0, transactions: 0 });
  });

  it('read skips malformed entries, entries failing validate and repeated ids', () => {
    const r = createReplicas(1);
    const d = doc(r, 0);
    logPolicy.ops.append(logAt(d), r.ctx(0), entry(1, 'ok'));
    const first = readLog(d)[0];
    d.getArray('rv:log:deliveries').push([
      'garbage',
      { id: 'x', at: 1, by: 'device-9', value: { qty: 'no' } },
      { id: 'y', at: 'later', by: 'device-9', value: { qty: 2, note: '' } },
      { ...first },
      { id: 'z', at: 2, by: 'device-9', value: { qty: 3, note: 'kept' } },
    ]);
    expect(readLog(d).map((e) => e.id)).toEqual([first?.id, 'z']);
    expect(logPolicy.read(d.getMap('not-an-array'), deliveries)).toEqual({ ok: false });
  });

  it('offers append and nothing else', () => {
    expect(Object.keys(logPolicy.ops)).toEqual(['append']);
    expect(Object.isFrozen(logPolicy.ops)).toBe(true);
  });

  it('create appends initial values in order', () => {
    const r = createReplicas(1);
    const record = new Y.Map<unknown>();
    doc(r, 0).getMap('rv:c:items').set('rec-1', record);
    logPolicy.create(record, 'deliveries', deliveries, r.ctx(0), [entry(1, 'x'), entry(2, 'y')]);
    const res = logPolicy.read(record.get('deliveries'), deliveries);
    expect(res.ok && res.value.map((e) => (e.value as Delivery).note)).toEqual(['x', 'y']);
  });
});

// Root layout: claim in `rv:f:<field>`.
const courier = f.claim() as ClaimSpec;
const claimAt = (d: Y.Doc): FieldTarget<ClaimSpec> => ({ field: 'courier', spec: courier, slot: d.getMap('rv:f:courier') });
const readClaim = (d: Y.Doc): ClaimValue => {
  const res = claimPolicy.read(d.getMap('rv:f:courier'), courier, 'courier');
  if (!res.ok) throw new Error('claim read failed');
  return res.value;
};

/** A write context for replica `i` whose clock and Device_Id the test fixes. */
function claimCtx(r: Replicas, i: number, at: number, deviceId?: string): WriteCtx {
  const base = r.ctx(i);
  return { ...base, deviceId: deviceId ?? base.deviceId, now: () => at, uuid: base.uuid };
}

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

/** Makes one concurrent claim per entry on its own replica, then checks every delivery permutation, with duplicates. */
function expectConcurrentClaims(claims: readonly { at: number; deviceId?: string }[]): ClaimValue {
  const n = claims.length;
  const made = createReplicas(n);
  const mine = claims.map((c, i) => claimPolicy.ops.claim(claimAt(doc(made, i)), claimCtx(made, i, c.at, c.deviceId)));
  const claimants = mine.map((res) => {
    if (!res.ok) throw new Error('concurrent claim was rejected');
    return res.claimant;
  });
  const sorted = [...claimants].sort(compareClaims);
  const updates = made.log.map((u) => u.update);
  expect(updates).toHaveLength(n);

  let first: ClaimValue | undefined;
  for (const order of permutations(updates.map((_, i) => i))) {
    for (const withDupes of [order, [...order, ...order.slice().reverse()]]) {
      const d = new Y.Doc();
      for (const seq of withDupes) Y.applyUpdate(d, updates[seq] as Uint8Array);
      const v = readClaim(d);
      expect(v.winner).toEqual(sorted[0]);
      expect(v.conflict).toEqual({ field: 'courier', winner: sorted[0], claimants: sorted });
      expect(v.conflict?.winner).toBe(v.conflict?.claimants[0]);
      first ??= v;
      expect(v).toEqual(first);
    }
  }
  made.deliverAll();
  for (const d of made.docs) expect(readClaim(d)).toEqual(first);
  return first as ClaimValue;
}

describe('claim', () => {
  it('orders claims by at, then Device_Id, then claimId, by UTF-16 code units', () => {
    const c = (at: number, deviceId: string, claimId: string) => ({ at, deviceId, claimId });
    expect(compareClaims(c(1, 'z', 'z'), c(2, 'a', 'a'))).toBeLessThan(0);
    expect(compareClaims(c(1, 'B', 'z'), c(1, 'a', 'a'))).toBeLessThan(0); // 'B' (66) < 'a' (97)
    expect(compareClaims(c(1, 'a', 'k1'), c(1, 'a', 'k2'))).toBeLessThan(0);
    expect(compareClaims(c(1, 'a', 'k'), c(1, 'a', 'k'))).toBe(0);
  });

  it('a single claim wins on every replica with no Conflict_Record', () => {
    const r = createReplicas(3);
    const res = claimPolicy.ops.claim(claimAt(doc(r, 1)), claimCtx(r, 1, 1000));
    expect(res).toEqual({ ok: true, claimant: { claimId: expect.any(String), deviceId: 'device-1', at: 1000 } });
    r.deliverAll();
    for (const d of r.docs) {
      expect(readClaim(d)).toEqual({ winner: (res as { claimant: Claimant }).claimant, conflict: null });
    }
    expect(doc(r, 0).getMap('rv:f:courier').toJSON()).toEqual({
      [(res as { claimant: Claimant }).claimant.claimId]: { deviceId: 'device-1', at: 1000 },
    });
  });

  it('two or three concurrent claims pick the same winner and record every claimant in any order', () => {
    expect(expectConcurrentClaims([{ at: 20 }, { at: 10 }]).winner?.deviceId).toBe('device-1');
    expect(expectConcurrentClaims([{ at: 30 }, { at: 5 }, { at: 12 }]).winner?.deviceId).toBe('device-1');
  });

  it('equal at falls through to the smaller Device_Id', () => {
    const v = expectConcurrentClaims([{ at: 7, deviceId: 'dev-b' }, { at: 7, deviceId: 'dev-a' }, { at: 7, deviceId: 'dev-c' }]);
    expect(v.conflict?.claimants.map((c) => c.deviceId)).toEqual(['dev-a', 'dev-b', 'dev-c']);
  });

  it('equal at and Device_Id (one device, two tabs) falls through to claimId and lists both claims', () => {
    const v = expectConcurrentClaims([{ at: 7, deviceId: 'phone' }, { at: 7, deviceId: 'phone' }]);
    expect(v.conflict?.claimants).toHaveLength(2);
    const ids = v.conflict?.claimants.map((c) => c.claimId) ?? [];
    expect(new Set(ids).size).toBe(2);
    expect(ids).toEqual([...ids].sort());
    expect(v.winner?.claimId).toBe(ids[0]);
  });

  it('a claim on a replica that already sees a winner returns already-claimed and emits no update', () => {
    const r = createReplicas(2);
    const first = claimPolicy.ops.claim(claimAt(doc(r, 0)), claimCtx(r, 0, 50));
    if (!first.ok) throw new Error('first claim rejected');
    r.deliverAll();
    for (const i of [1, 0]) {
      const d = doc(r, i);
      const target = claimAt(d);
      const transactions = countTransactions(d);
      const logged = r.log.length;
      const res = claimPolicy.ops.claim(target, claimCtx(r, i, 1)); // an earlier time still loses: it was not concurrent
      expect(res).toEqual({ ok: false, reason: 'already-claimed', winner: first.claimant });
      expect({ log: r.log.length, transactions: transactions() }).toEqual({ log: logged, transactions: 0 });
    }
    expect(readClaim(doc(r, 1)).conflict).toBeNull();
  });

  it('ignores invalid entries, which do not block a claim, and keeps the Conflict_Record through later updates', () => {
    const r = createReplicas(2);
    const raw = doc(r, 0).getMap('rv:f:courier');
    raw.set('bad-1', 'not an object');
    raw.set('bad-2', { deviceId: '', at: 1 });
    raw.set('bad-3', { deviceId: 'x', at: 1.5 });
    raw.set('bad-4', { deviceId: 'x', at: '1' });
    raw.set('bad-5', [{ deviceId: 'x', at: 1 }]);
    raw.set('bad-6', new Y.Map());
    raw.set('', { deviceId: 'x', at: 1 });
    expect(readClaim(doc(r, 0))).toEqual({ winner: null, conflict: null });

    const a = claimPolicy.ops.claim(claimAt(doc(r, 0)), claimCtx(r, 0, 9));
    const b = claimPolicy.ops.claim(claimAt(doc(r, 1)), claimCtx(r, 1, 3));
    if (!a.ok || !b.ok) throw new Error('claim rejected');
    r.deliverAll();
    const expected = { winner: b.claimant, conflict: { field: 'courier', winner: b.claimant, claimants: [b.claimant, a.claimant] } };
    for (const d of r.docs) expect(readClaim(d)).toEqual(expected);

    counterPolicy.ops.increment(counterAt(doc(r, 0)), r.ctx(0), 1);
    lwwPolicy.ops.set(lwwAt(doc(r, 1)), r.ctx(1), 'later');
    raw.set('bad-7', { at: 0 });
    r.deliverAll();
    for (const d of r.docs) expect(readClaim(d)).toEqual(expected);
  });

  it('names the Field path in the Conflict_Record and creates empty record containers', () => {
    const r = createReplicas(1);
    const record = new Y.Map<unknown>();
    doc(r, 0).getMap('rv:c:items').set('rec-1', record);
    claimPolicy.create(record, 'courier', courier, r.ctx(0));
    expect(claimPolicy.read(record.get('courier'), courier, 'items/rec-1/courier')).toEqual({
      ok: true,
      value: { winner: null, conflict: null },
    });
    const slot = record.get('courier') as Y.Map<unknown>;
    slot.set('k1', { deviceId: 'a', at: 1 });
    slot.set('k2', { deviceId: 'b', at: 1 });
    const res = claimPolicy.read(slot, courier, 'items/rec-1/courier');
    expect(res.ok && res.value.conflict?.field).toBe('items/rec-1/courier');
    expect(() => claimPolicy.create(record, 'c2', courier, r.ctx(0), true as never)).toThrow(TypeError);
    expect(claimPolicy.read('not a map', courier)).toEqual({ ok: false });
    expect(() => claimPolicy.ops.claim({ field: 'courier', spec: courier, slot: 'x' }, r.ctx(0))).toThrow(TypeError);
  });

  it('offers claim and nothing else, so a claim is never released or deleted', () => {
    expect(Object.keys(claimPolicy.ops)).toEqual(['claim']);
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
