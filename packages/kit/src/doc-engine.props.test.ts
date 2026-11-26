// Property tests for `DocEngine`. Every `fc.assert` passes a fixed seed so a
// failure replays with the same inputs.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { defineDoc, f, type DocDefinition, type FieldSpec, type SchemaInput } from './define-doc';
import { DocEngine } from './doc-engine';
import { CounterRangeError, PolicyOperationError, UnknownFieldError } from './errors';
import { LOCAL } from './origins';
import { COUNTER_LIMIT, makeWriterKey } from './policies';

// ---------------------------------------------------------------------------
// The all-policies fixture, as plain tables
// ---------------------------------------------------------------------------

/** The operations each policy defines. Anything else must be rejected. */
const OPS = {
  lww: ['set'],
  counter: ['increment'],
  max: ['raise'],
  set: ['add', 'remove'],
  text: ['insert', 'delete', 'replace'],
  log: ['append'],
  claim: ['claim'],
} as const;
type Policy = keyof typeof OPS;
const ALL_OPS: readonly string[] = Object.values(OPS).flat();

const ROOT_FIELDS: Readonly<Record<string, Policy>> = {
  title: 'lww',
  headcount: 'counter',
  alertLevel: 'max',
  zones: 'set',
  notes: 'text',
  events: 'log',
  lead: 'claim',
};
const RECORD_FIELDS: Readonly<Record<string, Policy>> = {
  label: 'lww',
  quantity: 'counter',
  urgency: 'max',
  done: 'max',
  tags: 'set',
  notes: 'text',
  deliveries: 'log',
  courier: 'claim',
};
const ROOT_NAMES = Object.keys(ROOT_FIELDS);
const RECORD_NAMES = Object.keys(RECORD_FIELDS);

/** Keys that are easy to get wrong on plain objects, plus near-misses of real names. */
const TRICKY_KEYS = ['__proto__', 'toString', 'constructor', 'hasOwnProperty', 'valueOf', '', ' ', 'Title', 'rev'];

function newEngine() {
  let clock = 1000;
  let ids = 0;
  return new DocEngine(allPolicies, {
    deviceId: 'device-a',
    clientId: 1,
    now: () => ++clock,
    uuid: () => `uuid-${++ids}`,
  });
}
type Engine = ReturnType<typeof newEngine>;

// ---------------------------------------------------------------------------
// Valid edits that build a random document state
// ---------------------------------------------------------------------------

const textArb = fc.string({ maxLength: 8 });
const smallIntArb = fc.integer({ min: -1000, max: 1000 });
const zoneArb = fc.constantFrom('north', 'south', 'east');
const viaWriteArb = fc.boolean();

const rootEditArb = fc.oneof(
  fc.record({ k: fc.constant('title' as const), v: textArb, w: viaWriteArb }),
  fc.record({ k: fc.constant('headcount' as const), n: smallIntArb, w: viaWriteArb }),
  fc.record({ k: fc.constant('alertLevel' as const), n: fc.nat(10), w: viaWriteArb }),
  fc.record({ k: fc.constant('zoneAdd' as const), m: zoneArb, w: viaWriteArb }),
  fc.record({ k: fc.constant('zoneRemove' as const), m: zoneArb, w: viaWriteArb }),
  fc.record({ k: fc.constant('notesInsert' as const), at: fc.nat(), s: textArb, w: viaWriteArb }),
  fc.record({ k: fc.constant('notesDelete' as const), at: fc.nat(), len: fc.nat(), w: viaWriteArb }),
  fc.record({ k: fc.constant('notesReplace' as const), s: textArb, w: viaWriteArb }),
  fc.record({ k: fc.constant('event' as const), kind: textArb, w: viaWriteArb }),
  fc.record({ k: fc.constant('claimLead' as const), w: viaWriteArb }),
);

const recordEditArb = fc.oneof(
  fc.record({ k: fc.constant('label' as const), v: textArb }),
  fc.record({ k: fc.constant('quantity' as const), n: smallIntArb }),
  fc.record({ k: fc.constant('urgency' as const), n: fc.nat(3) }),
  fc.record({ k: fc.constant('done' as const), b: fc.boolean() }),
  fc.record({ k: fc.constant('tagAdd' as const), m: zoneArb }),
  fc.record({ k: fc.constant('tagRemove' as const), m: zoneArb }),
  fc.record({ k: fc.constant('notesInsert' as const), at: fc.nat(), s: textArb }),
  fc.record({ k: fc.constant('notesReplace' as const), s: textArb }),
  fc.record({ k: fc.constant('delivery' as const), qty: fc.nat(50), note: textArb }),
  fc.record({ k: fc.constant('courier' as const) }),
);

const editArb = fc.oneof(
  { arbitrary: rootEditArb, weight: 3 },
  {
    arbitrary: fc.record({
      k: fc.constant('create' as const),
      label: fc.option(textArb, { nil: undefined }),
      quantity: fc.option(smallIntArb, { nil: undefined }),
    }),
    weight: 1,
  },
  { arbitrary: fc.record({ k: fc.constant('rec' as const), r: fc.nat(), e: recordEditArb, w: viaWriteArb }), weight: 2 },
);
type Edit = typeof editArb extends fc.Arbitrary<infer T> ? T : never;
type RootEdit = typeof rootEditArb extends fc.Arbitrary<infer T> ? T : never;
type RecordEdit = typeof recordEditArb extends fc.Arbitrary<infer T> ? T : never;

function applyRootEdit(engine: Engine, e: RootEdit): void {
  const h = engine.fields;
  const notesLen = engine.values().notes.length;
  switch (e.k) {
    case 'title':
      return e.w ? void engine.write('title', 'set', e.v) : h.title.set(e.v);
    case 'headcount':
      return e.w ? void engine.write('headcount', 'increment', e.n) : h.headcount.increment(e.n);
    case 'alertLevel':
      return e.w ? void engine.write('alertLevel', 'raise', e.n) : h.alertLevel.raise(e.n);
    case 'zoneAdd':
      return e.w ? void engine.write('zones', 'add', e.m) : h.zones.add(e.m);
    case 'zoneRemove':
      return e.w ? void engine.write('zones', 'remove', e.m) : h.zones.remove(e.m);
    case 'notesInsert': {
      const at = e.at % (notesLen + 1);
      return e.w ? void engine.write('notes', 'insert', at, e.s) : h.notes.insert(at, e.s);
    }
    case 'notesDelete': {
      const at = e.at % (notesLen + 1);
      const len = e.len % (notesLen - at + 1);
      return e.w ? void engine.write('notes', 'delete', at, len) : h.notes.delete(at, len);
    }
    case 'notesReplace':
      return e.w ? void engine.write('notes', 'replace', e.s) : h.notes.replace(e.s);
    case 'event':
      return e.w ? void engine.write('events', 'append', { kind: e.kind }) : h.events.append({ kind: e.kind });
    case 'claimLead':
      return void (e.w ? engine.write('lead', 'claim') : h.lead.claim());
  }
}

function applyRecordEdit(engine: Engine, id: string, e: RecordEdit, viaWrite: boolean): void {
  const record = engine.collection('items').get(id);
  if (record === undefined) throw new Error(`test setup: record ${id} is missing`);
  const h = record.fields;
  const path = (field: string) => `items/${id}/${field}`;
  switch (e.k) {
    case 'label':
      return viaWrite ? void engine.write(path('label'), 'set', e.v) : h.label.set(e.v);
    case 'quantity':
      return viaWrite ? void engine.write(path('quantity'), 'increment', e.n) : h.quantity.increment(e.n);
    case 'urgency':
      return viaWrite ? void engine.write(path('urgency'), 'raise', e.n) : h.urgency.raise(e.n);
    case 'done':
      return viaWrite ? void engine.write(path('done'), 'raise', e.b) : h.done.raise(e.b);
    case 'tagAdd':
      return viaWrite ? void engine.write(path('tags'), 'add', e.m) : h.tags.add(e.m);
    case 'tagRemove':
      return viaWrite ? void engine.write(path('tags'), 'remove', e.m) : h.tags.remove(e.m);
    case 'notesInsert': {
      const at = e.at % (engine.values().items[id]!.notes.length + 1);
      return viaWrite ? void engine.write(path('notes'), 'insert', at, e.s) : h.notes.insert(at, e.s);
    }
    case 'notesReplace':
      return viaWrite ? void engine.write(path('notes'), 'replace', e.s) : h.notes.replace(e.s);
    case 'delivery': {
      const d = { qty: e.qty, note: e.note };
      return viaWrite ? void engine.write(path('deliveries'), 'append', d) : h.deliveries.append(d);
    }
    case 'courier':
      return void (viaWrite ? engine.write(path('courier'), 'claim') : h.courier.claim());
  }
}

function applyEdit(engine: Engine, e: Edit): void {
  const items = engine.collection('items');
  if (e.k === 'create') {
    items.create({
      ...(e.label === undefined ? {} : { label: e.label }),
      ...(e.quantity === undefined ? {} : { quantity: e.quantity }),
    });
  } else if (e.k === 'rec') {
    const ids = items.ids();
    if (ids.length === 0) return; // nothing to edit yet
    applyRecordEdit(engine, ids[e.r % ids.length]!, e.e, e.w);
  } else {
    applyRootEdit(engine, e);
  }
}

// ---------------------------------------------------------------------------
// One rejected write
// ---------------------------------------------------------------------------

/** A root key the schema does not declare, and that is not a record-field path. */
const undeclaredRootKeyArb = fc
  .oneof(
    fc.constantFrom(...TRICKY_KEYS, 'items', 'items/x', 'title/', '/title', 'zones/', 'items/'),
    fc.string({ maxLength: 12 }),
  )
  .filter((s) => !ROOT_NAMES.includes(s) && s.split('/').length !== 3);

const collectionNameArb = fc
  .oneof(fc.constantFrom(...TRICKY_KEYS, 'Items', 'item', 'title', 'headcount'), fc.string({ maxLength: 8 }))
  .filter((s) => s !== 'items' && !s.includes('/'));

const recordIdArb = fc.oneof(
  fc.constantFrom(...TRICKY_KEYS, 'uuid-999999', 'uuid-0'),
  fc.string({ maxLength: 10 }),
).filter((s) => !s.includes('/'));

const undeclaredRecordFieldArb = fc
  .oneof(fc.constantFrom(...TRICKY_KEYS, 'Label', 'qty', 'id', 'title', 'headcount'), fc.string({ maxLength: 8 }))
  .filter((s) => !RECORD_NAMES.includes(s) && !s.includes('/'));

const opNameArb = fc.oneof(
  fc.constantFrom(...ALL_OPS, ...TRICKY_KEYS, 'winner', 'conflict', 'read', 'create', 'ops', 'SET'),
  fc.string({ maxLength: 8 }),
);

const fieldTargetArb = fc.oneof(
  fc.record({ scope: fc.constant('root' as const), field: fc.constantFrom(...ROOT_NAMES), r: fc.nat() }),
  fc.record({ scope: fc.constant('record' as const), field: fc.constantFrom(...RECORD_NAMES), r: fc.nat() }),
);

const counterTargetArb = fc.oneof(
  fc.record({ scope: fc.constant('root' as const), field: fc.constant('headcount'), r: fc.nat() }),
  fc.record({ scope: fc.constant('record' as const), field: fc.constant('quantity'), r: fc.nat() }),
);

/** Increments that are not safe integers, labelled by why. */
const badIncrementArb: fc.Arbitrary<{ readonly why: string; readonly n: unknown }> = fc.oneof(
  fc.constantFrom(NaN, Infinity, -Infinity).map((n) => ({ why: 'non-finite', n })),
  fc
    .double({ noNaN: true, noDefaultInfinity: true, min: -1e6, max: 1e6 })
    .filter((n) => !Number.isInteger(n))
    .map((n) => ({ why: 'non-integer', n })),
  fc
    .oneof(
      fc.constantFrom(2 ** 53, -(2 ** 53), 2 ** 60, -(2 ** 64), Number.MAX_VALUE, -Number.MAX_VALUE),
      fc.double({ min: 2 ** 53, noDefaultInfinity: true }),
      fc.double({ max: -(2 ** 53), noDefaultInfinity: true }),
    )
    .map((n) => ({ why: 'unsafe-integer', n })),
  fc.constantFrom<unknown>('1', null, undefined, true, 1n, {}, [1]).map((n) => ({ why: 'non-number', n })),
);

const rejectionArb = fc.oneof(
  fc.record({ kind: fc.constant('unknown-root' as const), path: undeclaredRootKeyArb, op: fc.constantFrom(...ALL_OPS) }),
  fc.record({
    kind: fc.constant('unknown-collection' as const),
    collection: collectionNameArb,
    field: fc.constantFrom(...RECORD_NAMES),
    r: fc.nat(),
  }),
  fc.record({ kind: fc.constant('unknown-id' as const), id: recordIdArb, field: fc.constantFrom(...RECORD_NAMES) }),
  fc.record({
    kind: fc.constant('bad-shape' as const),
    shape: fc.constantFrom('record-only', 'extra-part', 'trailing-slash', 'root-with-field'),
    field: fc.constantFrom(...RECORD_NAMES),
    r: fc.nat(),
  }),
  fc.record({ kind: fc.constant('undeclared-record-field' as const), field: undeclaredRecordFieldArb, r: fc.nat() }),
  fc.record({
    kind: fc.constant('wrong-op' as const),
    target: fieldTargetArb,
    op: opNameArb,
    args: fc.constantFrom<unknown[]>([], [1], ['x'], [0, 'x']),
  }),
  fc.record({ kind: fc.constant('counter-arg' as const), target: counterTargetArb, bad: badIncrementArb, viaHandle: fc.boolean() }),
  fc.record({
    kind: fc.constant('counter-range' as const),
    target: counterTargetArb,
    dir: fc.constantFrom(1, -1),
    headroom: fc.nat(1000),
    extra: fc.oneof(fc.nat(1000), fc.constant(COUNTER_LIMIT)),
    viaHandle: fc.boolean(),
  }),
);
type Rejection = typeof rejectionArb extends fc.Arbitrary<infer T> ? T : never;

type Expected =
  | { readonly error: 'unknown'; readonly path: string }
  | { readonly error: 'op'; readonly path: string; readonly policy: Policy; readonly op: string }
  | { readonly error: 'range'; readonly path: string };

/** A prepared rejected write: what to call and which error it must throw. */
interface Prepared {
  readonly label: string;
  readonly call: () => unknown;
  readonly expected: Expected;
}

/** An existing record id, creating one record first when the state has none. */
function someRecordId(engine: Engine, r: number): string {
  const items = engine.collection('items');
  if (items.ids().length === 0) items.create();
  const ids = items.ids();
  return ids[r % ids.length]!;
}

function counterValue(engine: Engine, path: string): number {
  const v = engine.values();
  if (path === 'headcount') return v.headcount;
  const id = path.split('/')[1]!;
  return v.items[id]!.quantity;
}

function incrementCall(engine: Engine, path: string, n: unknown, viaHandle: boolean): () => unknown {
  if (!viaHandle) return () => engine.write(path, 'increment', n);
  if (path === 'headcount') return () => engine.fields.headcount.increment(n as number);
  const record = engine.collection('items').get(path.split('/')[1]!)!;
  return () => record.fields.quantity.increment(n as number);
}

/**
 * Turns a rejection plan into a call against this state. Any setup it needs
 * (a record to target, valid increments that bring a counter near the bound)
 * runs here, before the "before" snapshot is taken.
 */
function prepare(engine: Engine, rej: Rejection): Prepared {
  switch (rej.kind) {
    case 'unknown-root':
      return {
        label: rej.kind,
        call: () => engine.write(rej.path, rej.op, 1),
        expected: { error: 'unknown', path: rej.path },
      };
    case 'unknown-collection': {
      const ids = engine.collection('items').ids();
      const id = ids.length === 0 ? 'uuid-1' : ids[rej.r % ids.length]!;
      const path = `${rej.collection}/${id}/${rej.field}`;
      const op = OPS[RECORD_FIELDS[rej.field]!][0];
      return { label: rej.kind, call: () => engine.write(path, op), expected: { error: 'unknown', path } };
    }
    case 'unknown-id': {
      const ids = engine.collection('items').ids();
      let id = rej.id;
      while (ids.includes(id)) id += '~';
      const path = `items/${id}/${rej.field}`;
      const op = OPS[RECORD_FIELDS[rej.field]!][0];
      return { label: rej.kind, call: () => engine.write(path, op), expected: { error: 'unknown', path } };
    }
    case 'bad-shape': {
      const id = someRecordId(engine, rej.r);
      const path = {
        'record-only': `items/${id}`,
        'extra-part': `items/${id}/${rej.field}/x`,
        'trailing-slash': `items/${id}/${rej.field}/`,
        'root-with-field': `title/${rej.field}`,
      }[rej.shape];
      const op = OPS[RECORD_FIELDS[rej.field]!][0];
      return {
        label: `${rej.kind}:${rej.shape}`,
        call: () => engine.write(path, op),
        expected: { error: 'unknown', path },
      };
    }
    case 'undeclared-record-field': {
      const path = `items/${someRecordId(engine, rej.r)}/${rej.field}`;
      return { label: rej.kind, call: () => engine.write(path, 'set', 'x'), expected: { error: 'unknown', path } };
    }
    case 'wrong-op': {
      const { scope, field, r } = rej.target;
      const policy = scope === 'root' ? ROOT_FIELDS[field]! : RECORD_FIELDS[field]!;
      const path = scope === 'root' ? field : `items/${someRecordId(engine, r)}/${field}`;
      // An op the policy has is not a rejection; fall back to one it lacks.
      const allowed: readonly string[] = OPS[policy];
      const op = allowed.includes(rej.op) ? (policy === 'counter' ? 'set' : 'increment') : rej.op;
      return {
        label: rej.kind,
        call: () => engine.write(path, op, ...rej.args),
        expected: { error: 'op', path, policy, op },
      };
    }
    case 'counter-arg': {
      const { scope, r } = rej.target;
      const path = scope === 'root' ? 'headcount' : `items/${someRecordId(engine, r)}/quantity`;
      return {
        label: `${rej.kind}:${rej.bad.why}`,
        call: incrementCall(engine, path, rej.bad.n, rej.viaHandle),
        expected: { error: 'range', path },
      };
    }
    case 'counter-range': {
      const { scope, r } = rej.target;
      const path = scope === 'root' ? 'headcount' : `items/${someRecordId(engine, r)}/quantity`;
      // Valid increments first: bring the total to within `headroom` of the
      // bound. Back to 0, then out to the target, so each step is itself a
      // safe integer (one step from a negative total could exceed 2^53 - 1).
      const target = rej.dir * (COUNTER_LIMIT - rej.headroom);
      const current = counterValue(engine, path);
      if (current !== 0) incrementCall(engine, path, -current, true)();
      if (target !== 0) incrementCall(engine, path, target, true)();
      expect(counterValue(engine, path)).toBe(target);
      // Then one safe-integer increment that would step past it.
      const step = Math.min(rej.headroom + 1 + rej.extra, COUNTER_LIMIT);
      return {
        label: `${rej.kind}:${rej.dir > 0 ? 'up' : 'down'}`,
        call: incrementCall(engine, path, rej.dir * step, rej.viaHandle),
        expected: { error: 'range', path },
      };
    }
  }
}

function checkError(thrown: unknown, expected: Expected): void {
  switch (expected.error) {
    case 'unknown': {
      expect(thrown).toBeInstanceOf(UnknownFieldError);
      const e = thrown as UnknownFieldError;
      expect(e.key).toBe(expected.path);
      expect(e.message).toContain(`'${expected.path}'`);
      return;
    }
    case 'op': {
      expect(thrown).toBeInstanceOf(PolicyOperationError);
      const e = thrown as PolicyOperationError;
      expect(e.field).toBe(expected.path);
      expect(e.policy).toBe(expected.policy);
      expect(e.op).toBe(expected.op);
      expect(e.message).toContain(`'${expected.path}'`);
      expect(e.message).toContain(`'${expected.policy}'`);
      expect(e.message).toContain(`'${expected.op}'`);
      return;
    }
    case 'range': {
      expect(thrown).toBeInstanceOf(CounterRangeError);
      const e = thrown as CounterRangeError;
      expect(e.field).toBe(expected.path);
      expect(e.message).toContain(`'${expected.path}'`);
      return;
    }
  }
}

// ---------------------------------------------------------------------------

// Feature: kit-local-first-sync, Property 3: Rejected writes have no effect
describe('Property 3: Rejected writes have no effect', () => {
  it('throws the named error synchronously and leaves values and the Y.Doc untouched, with no update emitted', () => {
    // **Validates: Requirements 2.1, 2.2, 2.3, 3.13**
    //
    // Deferred: the engine-level Unsent_Count, Local_Store and Update_Channel
    // do not exist yet (tasks 6, 9, 12). Both of them, and the Unsent_Count,
    // are fed only by the Y.Doc `update` event, so "no `beforeTransaction`
    // and no `update` fired, state vector unchanged" stands in for all three
    // here. The direct store/channel/unsent-count assertions are added when
    // those parts land.
    const coverage = new Map<string, number>();
    const count = (label: string) => coverage.set(label, (coverage.get(label) ?? 0) + 1);

    fc.assert(
      fc.property(fc.array(editArb, { maxLength: 25 }), rejectionArb, (edits, rejection) => {
        const engine = newEngine();
        try {
          for (const e of edits) applyEdit(engine, e);
          const { label, call, expected } = prepare(engine, rejection);
          count(rejection.kind);
          if (label !== rejection.kind) count(label);

          const before = engine.values();
          const stateVector = Y.encodeStateVector(engine.ydoc);
          let transactions = 0;
          let updates = 0;
          let notified = 0;
          const errors: unknown[] = [];
          const onBefore = () => void transactions++;
          const onUpdate = () => void updates++;
          engine.ydoc.on('beforeTransaction', onBefore);
          engine.ydoc.on('update', onUpdate);
          const unsubscribe = engine.subscribe(() => void notified++);
          const offError = engine.onError((ev) => void errors.push(ev));

          let returned: unknown = 'no-throw';
          let thrown: unknown;
          try {
            returned = call();
          } catch (err) {
            thrown = err;
          }

          engine.ydoc.off('beforeTransaction', onBefore);
          engine.ydoc.off('update', onUpdate);
          unsubscribe();
          offError();

          // Thrown synchronously, with the error that names the path.
          expect(returned).toBe('no-throw');
          checkError(thrown, expected);

          // No effect.
          expect(transactions).toBe(0);
          expect(updates).toBe(0);
          expect(notified).toBe(0);
          expect(errors).toEqual([]);
          expect(Y.encodeStateVector(engine.ydoc)).toEqual(stateVector);
          expect(engine.values()).toEqual(before);
        } finally {
          engine.destroy();
        }
      }),
      { seed: 0x2026_1053, numRuns: 200 },
    );

    // Every rejection kind is exercised. Floors are about half the counts
    // measured for this seed (shown after each floor), so a generator change
    // that starves a kind fails here.
    const floors: Readonly<Record<string, number>> = {
      'unknown-root': 10, // 21
      'unknown-collection': 8, // 16
      'unknown-id': 12, // 25
      'bad-shape': 16, // 33
      'bad-shape:record-only': 6, // 12
      'bad-shape:extra-part': 2, // 5
      'bad-shape:trailing-slash': 4, // 9
      'bad-shape:root-with-field': 3, // 7
      'undeclared-record-field': 13, // 27
      'wrong-op': 11, // 22
      'counter-arg': 13, // 27
      'counter-arg:non-finite': 1, // 3
      'counter-arg:non-integer': 4, // 9
      'counter-arg:unsafe-integer': 4, // 9
      'counter-arg:non-number': 3, // 6
      'counter-range': 14, // 29
      'counter-range:up': 8, // 16
      'counter-range:down': 6, // 13
    };
    for (const [label, floor] of Object.entries(floors)) {
      expect(coverage.get(label) ?? 0, label).toBeGreaterThanOrEqual(floor);
    }
  }, 240_000);
});

// ---------------------------------------------------------------------------
// Property 4 helpers: where each struct of a LOCAL update sits, and whether
// the schema allows a key there
// ---------------------------------------------------------------------------

/** A schema's declared names: root field -> policy, collection -> record field -> policy. */
interface SchemaInfo {
  readonly root: ReadonlyMap<string, Policy>;
  readonly collections: ReadonlyMap<string, ReadonlyMap<string, Policy>>;
}

type FieldDefs = Readonly<Record<string, { readonly name: string; readonly policy: Policy }>>;

function schemaInfo<S extends SchemaInput>(def: DocDefinition<S>): SchemaInfo {
  const fieldsOf = (defs: FieldDefs) => new Map(Object.values(defs).map((d) => [d.name, d.policy] as const));
  const colls = def.collections as unknown as Readonly<Record<string, { readonly name: string; readonly fields: FieldDefs }>>;
  return {
    root: fieldsOf(def.fields as unknown as FieldDefs),
    collections: new Map(Object.values(colls).map((c) => [c.name, fieldsOf(c.fields)] as const)),
  };
}

/** The dynamic map keys this engine may write in one run. */
interface LocalKeys {
  readonly deviceId: string;
  /** `makeWriterKey(deviceId, clientId)`: the only key counter and max maps may get. */
  readonly writerKey: string;
  /** Every value the engine's injected `uuid` returned (set tags, claim ids, log ids, `rev`s, record ids). */
  readonly issued: ReadonlySet<string>;
  /** Record ids that `create()` returned on this engine, per collection. */
  readonly created: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Where an integrated item sits: its root type's name, then the map key of
 * each container on the way down, ending with the item's own key (`null` for
 * array or text content). A container's key is the `parentSub` of the item
 * that holds it (`type._item`); a root type has no such item.
 */
function locate(item: Y.Item): { readonly root: string; readonly keys: readonly (string | null)[] } | string {
  const keys: (string | null)[] = [item.parentSub];
  let parent = item.parent;
  while (parent instanceof Y.AbstractType && parent._item !== null) {
    keys.unshift(parent._item.parentSub);
    parent = parent._item.parent;
  }
  if (!(parent instanceof Y.AbstractType)) return 'violation: item parent is not an integrated type';
  return { root: Y.findRootTypeKey(parent), keys };
}

const ROOT_PREFIXES = [
  ['rv:f:', ['counter', 'max', 'set', 'claim']],
  ['rv:text:', ['text']],
  ['rv:log:', ['log']],
] as const;

/** The label of an allowed location, or a string starting with `violation:`. */
function classify(info: SchemaInfo, local: LocalKeys, root: string, keys: readonly (string | null)[]): string {
  const bad = (why: string) => `violation: ${why} at ${JSON.stringify(root)} ${JSON.stringify(keys)}`;
  const [k0, k1, k2, k3] = keys;
  const n = keys.length;
  // Keys inside counter/max maps are this session's writer key; inside set
  // and claim maps they are tags and claim ids from the engine's `uuid`.
  const ownKey = (policy: Policy, key: string | null | undefined): boolean =>
    policy === 'counter' || policy === 'max'
      ? key === local.writerKey
      : (policy === 'set' || policy === 'claim') && typeof key === 'string' && local.issued.has(key);

  if (root === 'rv:root') {
    return n === 1 && typeof k0 === 'string' && info.root.get(k0) === 'lww' ? 'root-lww' : bad('not a root lww field');
  }
  if (root === 'rv:rev') {
    return n === 1 && typeof k0 === 'string' && info.root.get(k0) === 'text' ? 'root-rev' : bad('not a root text field');
  }
  for (const [prefix, policies] of ROOT_PREFIXES) {
    if (!root.startsWith(prefix)) continue;
    const policy = info.root.get(root.slice(prefix.length));
    if (policy === undefined || !(policies as readonly string[]).includes(policy)) return bad('undeclared root type');
    if (n !== 1) return bad('nested content in a root field');
    if (policy === 'text' || policy === 'log') return k0 === null ? `root-${policy}` : bad('map key in list content');
    return ownKey(policy, k0) ? `root-${policy}` : bad(`key this engine never made for a ${policy}`);
  }
  if (root.startsWith('rv:c:')) {
    const cname = root.slice('rv:c:'.length);
    const fields = info.collections.get(cname);
    if (fields === undefined) return bad('undeclared collection');
    if (typeof k0 !== 'string' || !(local.created.get(cname)?.has(k0) ?? false)) return bad('record id not created here');
    if (n === 1) return 'record-created';
    const policy = typeof k1 === 'string' ? fields.get(k1) : undefined;
    if (policy === undefined) return bad('undeclared record field');
    if (n === 2) return `record-slot-${policy}`;
    if (n === 3) {
      if (policy === 'text') return k2 === 't' ? 'record-text-t' : k2 === 'rev' ? 'record-rev' : bad('text container key');
      if (policy === 'log') return k2 === null ? 'record-log' : bad('map key in list content');
      if (policy === 'lww') return bad('content inside an lww value');
      return ownKey(policy, k2) ? `record-${policy}` : bad(`key this engine never made for a ${policy}`);
    }
    if (n === 4 && policy === 'text' && k2 === 't' && k3 === null) return 'record-text';
    return bad('nested too deep');
  }
  return bad('undeclared root type');
}

/** Checks the JSON values a set, claim or log struct carries. Returns extra labels or a violation. */
function checkValues(label: string, struct: Y.Item, local: LocalKeys): string[] {
  const policy = /^(?:root|record)-(set|claim|log)$/.exec(label)?.[1];
  if (policy === undefined) return [];
  if (!(struct.content instanceof Y.ContentAny)) return [`violation: ${label} content is not plain JSON`];
  const out: string[] = [];
  for (const v of struct.content.arr as unknown[]) {
    const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
    const keys = Object.keys(o).sort().join(',');
    const ok =
      policy === 'set'
        ? keys === 'm,on' && typeof o['on'] === 'boolean'
        : policy === 'claim'
          ? keys === 'at,deviceId' && o['deviceId'] === local.deviceId && Number.isSafeInteger(o['at'])
          : keys === 'at,by,id,value' &&
            o['by'] === local.deviceId &&
            typeof o['id'] === 'string' &&
            local.issued.has(o['id']) &&
            Number.isSafeInteger(o['at']);
    if (!ok) return [`violation: ${label} value ${JSON.stringify(v)}`];
    if (policy === 'set' && o['on'] === true) out.push('set-add');
  }
  return out;
}

/**
 * Labels for everything one update writes or deletes; violations start with
 * `violation:`. Each decoded struct is looked up by id in the engine's own
 * store (`Y.getItem`), where it is integrated: there `parent` is always the
 * type and `parentSub` the key, even when the encoding left them out (an item
 * with an origin takes its parent from that origin, so the decoded `parent`
 * and `parentSub` are `null`). Whatever the decoded struct does carry must
 * agree with the store.
 */
function inspectUpdate(ydoc: Y.Doc, info: SchemaInfo, local: LocalKeys, update: Uint8Array): string[] {
  const out: string[] = [];
  const at = (item: Y.Item): string => {
    const loc = locate(item);
    return typeof loc === 'string' ? loc : classify(info, local, loc.root, loc.keys);
  };
  const { structs, ds } = Y.decodeUpdate(update);
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) {
      out.push(`violation: ${struct.constructor.name} struct in a local update`);
      continue;
    }
    const item = Y.getItem(ydoc.store, struct.id);
    if (!(item instanceof Y.Item)) {
      out.push('violation: struct is not an item in the store');
      continue;
    }
    const loc = locate(item);
    if (typeof loc !== 'string') {
      if (typeof struct.parent === 'string' && struct.parent !== loc.root) out.push('violation: decoded root differs');
      if (struct.parentSub !== null && struct.parentSub !== loc.keys[loc.keys.length - 1]) {
        out.push('violation: decoded key differs');
      }
    }
    const label = at(item);
    out.push(label);
    if (!label.startsWith('violation:')) out.push(...checkValues(label, struct, local));
  }
  for (const [client, ranges] of ds.clients) {
    for (const { clock, len } of ranges) {
      for (let c = clock; c < clock + len; ) {
        const item = Y.getItem(ydoc.store, Y.createID(client, c));
        if (!(item instanceof Y.Item)) {
          out.push('violation: deleted struct is not an item');
          break;
        }
        const label = at(item);
        out.push(label.startsWith('violation:') ? label : `delete:${label}`);
        c = item.id.clock + item.length;
      }
    }
  }
  return out;
}

/** An engine whose injected `uuid` records what it hands out, and that keeps its updates by origin. */
function trackedEngine<S extends SchemaInput>(def: DocDefinition<S>, deviceId: string, clientId: number) {
  const issued = new Set<string>();
  const localUpdates: Uint8Array[] = [];
  let otherUpdates = 0;
  let clock = 1000;
  let ids = 0;
  const engine = new DocEngine(def, {
    deviceId,
    clientId,
    now: () => ++clock,
    uuid: () => {
      const id = `uuid-${++ids}`;
      issued.add(id);
      return id;
    },
  });
  engine.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) localUpdates.push(update);
    else otherUpdates++;
  });
  return { engine, issued, localUpdates, otherUpdates: () => otherUpdates };
}

// ---------------------------------------------------------------------------
// Random schemas and edits on them
// ---------------------------------------------------------------------------

const POLICY_LIST = Object.keys(OPS) as Policy[];

/** One Field of a random schema. `variant` picks `max(false)` over `max(0)` and number over string set members. */
interface FieldPlan {
  readonly policy: Policy;
  readonly variant: boolean;
}
type NamedField = FieldPlan & { readonly name: string };

const fieldPlanArb = fc.record({ policy: fc.constantFrom(...POLICY_LIST), variant: fc.boolean() });

/** Valid names (non-empty, no '/' or '.'), with some that look like the engine's own keys. */
const nameArb = fc.oneof(
  { weight: 4, arbitrary: fc.string({ minLength: 1, maxLength: 6 }).filter((s) => !s.includes('/') && !s.includes('.')) },
  { weight: 1, arbitrary: fc.constantFrom('t', 'rev', 'id', 'rv:root', 'rv:f:x', ':', 'constructor', 'toString') },
);

/**
 * Every policy is placed at the root, in collection 0, or both, so each
 * schema has all seven; up to three extra Fields go anywhere. Root Field and
 * collection names come from one unique list, so they are disjoint.
 */
const schemaPlanArb = fc.record({
  placement: fc.array(fc.constantFrom('root', 'record', 'both'), { minLength: 7, maxLength: 7 }),
  variants: fc.array(fc.boolean(), { minLength: 14, maxLength: 14 }),
  extraRoot: fc.array(fieldPlanArb, { maxLength: 3 }),
  extraRecord: fc.array(fc.record({ field: fieldPlanArb, c: fc.nat(1) }), { maxLength: 3 }),
  collectionCount: fc.integer({ min: 1, max: 2 }),
  topNames: fc.uniqueArray(nameArb, { minLength: 12, maxLength: 12 }),
  recordNames: fc.array(fc.uniqueArray(nameArb, { minLength: 10, maxLength: 10 }), { minLength: 2, maxLength: 2 }),
});
type SchemaPlan = typeof schemaPlanArb extends fc.Arbitrary<infer T> ? T : never;

interface RandomSchema {
  readonly def: DocDefinition;
  readonly root: readonly NamedField[];
  readonly collections: readonly { readonly name: string; readonly fields: readonly NamedField[] }[];
}

function specOf(p: FieldPlan): FieldSpec {
  switch (p.policy) {
    case 'lww':
      return f.lww('');
    case 'counter':
      return f.counter(0);
    case 'max':
      return p.variant ? f.max(false) : f.max(0);
    case 'set':
      return p.variant ? f.set('number') : f.set('string');
    case 'text':
      return f.text();
    case 'log':
      return f.log();
    case 'claim':
      return f.claim();
  }
}

function buildSchema(plan: SchemaPlan): RandomSchema {
  const rootPlans: FieldPlan[] = [];
  const recordPlans: { readonly field: FieldPlan; readonly c: number }[] = [];
  POLICY_LIST.forEach((policy, i) => {
    const where = plan.placement[i];
    if (where !== 'record') rootPlans.push({ policy, variant: plan.variants[i]! });
    if (where !== 'root') recordPlans.push({ field: { policy, variant: plan.variants[7 + i]! }, c: 0 });
  });
  rootPlans.push(...plan.extraRoot);
  recordPlans.push(...plan.extraRecord);
  const root = rootPlans.map((p, i) => ({ ...p, name: plan.topNames[i]! }));
  const collections = Array.from({ length: plan.collectionCount }, (_, c) => ({
    name: plan.topNames[10 + c]!,
    fields: recordPlans
      .filter((r) => r.c % plan.collectionCount === c)
      .map((r, i) => ({ ...r.field, name: plan.recordNames[c]![i]! })),
  }));
  const def = defineDoc<SchemaInput>({
    name: 'random',
    fields: Object.fromEntries(root.map((p) => [p.name, specOf(p)])),
    collections: Object.fromEntries(
      collections.map((c) => [c.name, { fields: Object.fromEntries(c.fields.map((p) => [p.name, specOf(p)])) }]),
    ),
  });
  return { def, root, collections };
}

const randomOpArb = fc.record({
  kind: fc.constantFrom('root', 'root', 'record', 'record', 'record', 'create', 'text', 'text'),
  i: fc.nat(),
  r: fc.nat(),
  a: fc.nat(1000),
  b: fc.nat(1000),
  s: textArb,
  flag: fc.boolean(),
});
type RandomOp = typeof randomOpArb extends fc.Arbitrary<infer T> ? T : never;

function memberOf(p: FieldPlan, b: number): string | number {
  return p.variant ? b % 3 : ['x', 'y', 'z'][b % 3]!;
}

function initialOf(p: FieldPlan, op: RandomOp): unknown {
  switch (p.policy) {
    case 'lww':
    case 'text':
      return op.s;
    case 'counter':
      return op.a - 500;
    case 'max':
      return p.variant ? op.flag : op.a % 10;
    case 'set':
      return [memberOf(p, op.b)];
    case 'log':
      return [{ n: op.a }];
    case 'claim':
      return undefined;
  }
}

/** One valid edit of a Field through the untyped `write`. */
function applyFieldOp(engine: DocEngine, path: string, p: FieldPlan, op: RandomOp, textNow: () => string): void {
  switch (p.policy) {
    case 'lww':
      return void engine.write(path, 'set', op.s);
    case 'counter':
      return void engine.write(path, 'increment', op.a - 500);
    case 'max':
      return void engine.write(path, 'raise', p.variant ? op.flag : op.a % 10);
    case 'set':
      return void engine.write(path, op.flag ? 'add' : 'remove', memberOf(p, op.b));
    case 'text': {
      // An empty text gets an insert; otherwise a delete always removes at
      // least one character, so it writes `rev`.
      const len = textNow().length;
      const mode = len === 0 ? 0 : op.b % 3;
      if (mode === 0) return void engine.write(path, 'insert', op.a % (len + 1), op.s);
      if (mode === 1) {
        const at = op.a % len;
        return void engine.write(path, 'delete', at, 1 + (Math.floor(op.b / 3) % (len - at)));
      }
      return void engine.write(path, 'replace', op.s);
    }
    case 'log':
      return void engine.write(path, 'append', { n: op.a, s: op.s });
    case 'claim':
      return void engine.write(path, 'claim');
  }
}

function applyRandomOp(
  engine: DocEngine,
  schema: RandomSchema,
  op: RandomOp,
  created: ReadonlyMap<string, Set<string>>,
): void {
  const values = () => engine.values() as unknown as Readonly<Record<string, unknown>>;
  const recordValue = (cname: string, id: string, field: string) =>
    (values()[cname] as Readonly<Record<string, Readonly<Record<string, unknown>>>>)[id]![field];
  if (op.kind === 'text') {
    // A text Field anywhere: text edits are rare among all the Fields
    // otherwise, and deletes are what write `rev`.
    const targets: { readonly path: string; readonly p: NamedField; readonly now: () => string }[] = [
      ...schema.root.filter((p) => p.policy === 'text').map((p) => ({ path: p.name, p, now: () => values()[p.name] as string })),
      ...schema.collections.flatMap((c) =>
        c.fields
          .filter((p) => p.policy === 'text')
          .flatMap((p) =>
            [...created.get(c.name)!].map((id) => ({
              path: `${c.name}/${id}/${p.name}`,
              p,
              now: () => recordValue(c.name, id, p.name) as string,
            })),
          ),
      ),
    ];
    if (targets.length === 0) return;
    const t = targets[op.i % targets.length]!;
    return applyFieldOp(engine, t.path, t.p, op, t.now);
  }
  if (op.kind === 'create') {
    const c = schema.collections[op.i % schema.collections.length]!;
    const initial = op.flag
      ? Object.fromEntries(c.fields.filter((p) => p.policy !== 'claim').map((p) => [p.name, initialOf(p, op)]))
      : undefined;
    const rec = engine.collection(c.name as never).create(initial as never);
    created.get(c.name)!.add(rec.id);
  } else if (op.kind === 'root') {
    if (schema.root.length === 0) return;
    const p = schema.root[op.i % schema.root.length]!;
    applyFieldOp(engine, p.name, p, op, () => values()[p.name] as string);
  } else {
    const c = schema.collections[op.r % schema.collections.length]!;
    const ids = [...created.get(c.name)!];
    if (ids.length === 0 || c.fields.length === 0) return;
    const id = ids[Math.floor(op.r / schema.collections.length) % ids.length]!;
    const p = c.fields[op.i % c.fields.length]!;
    applyFieldOp(engine, `${c.name}/${id}/${p.name}`, p, op, () => recordValue(c.name, id, p.name) as string);
  }
}

const caseArb = fc.oneof(
  fc.record({ kind: fc.constant('fixture' as const), edits: fc.array(editArb, { maxLength: 25 }) }),
  fc.record({ kind: fc.constant('random' as const), plan: schemaPlanArb, ops: fc.array(randomOpArb, { maxLength: 40, size: 'medium' }) }),
);
type Case = typeof caseArb extends fc.Arbitrary<infer T> ? T : never;

/** Runs one case and returns the labels of every LOCAL update (violations included) and the count of other updates. */
function runCase(c: Case, deviceId: string, clientId: number): { labels: string[]; otherUpdates: number } {
  if (c.kind === 'fixture') {
    const t = trackedEngine(allPolicies, deviceId, clientId);
    const created = new Set<string>();
    try {
      for (const e of c.edits) {
        // Only a create edit adds an id, so the new ids are the ones it made.
        const before = e.k === 'create' ? new Set(t.engine.collection('items').ids()) : null;
        applyEdit(t.engine, e);
        if (before !== null) for (const id of t.engine.collection('items').ids()) if (!before.has(id)) created.add(id);
      }
      const local: LocalKeys = {
        deviceId,
        writerKey: makeWriterKey(deviceId, t.engine.ydoc.clientID),
        issued: t.issued,
        created: new Map([['items', created]]),
      };
      const info = schemaInfo(allPolicies);
      const labels = t.localUpdates.flatMap((u) => inspectUpdate(t.engine.ydoc, info, local, u));
      return { labels: ['fixture', ...labels], otherUpdates: t.otherUpdates() };
    } finally {
      t.engine.destroy();
    }
  }
  const schema = buildSchema(c.plan);
  const t = trackedEngine(schema.def, deviceId, clientId);
  const created = new Map(schema.collections.map((col) => [col.name, new Set<string>()]));
  try {
    for (const op of c.ops) applyRandomOp(t.engine, schema, op, created);
    const local: LocalKeys = {
      deviceId,
      writerKey: makeWriterKey(deviceId, t.engine.ydoc.clientID),
      issued: t.issued,
      created,
    };
    const info = schemaInfo(schema.def);
    const labels = t.localUpdates.flatMap((u) => inspectUpdate(t.engine.ydoc, info, local, u));
    return { labels: ['random-schema', ...labels], otherUpdates: t.otherUpdates() };
  } finally {
    t.engine.destroy();
  }
}

const deviceIdArb = fc.oneof(fc.constant('device-a'), fc.string({ minLength: 1, maxLength: 8 }));

// Feature: kit-local-first-sync, Property 4: Locally originated updates carry only schema data
describe('Property 4: Locally originated updates carry only schema data', () => {
  it('every LOCAL update touches only root types and keys derived from the schema', () => {
    // **Validates: Requirements 2.4**
    //
    // Allowed locations (engine layout): `rv:root` keyed by root lww names;
    // `rv:rev` keyed by root text names; `rv:f:<field>` for root counter/max
    // (key = this session's writer key) and set/claim (key = a tag or claim
    // id from the injected `uuid`); `rv:text:<field>` and `rv:log:<field>`
    // list content; `rv:c:<collection>` keyed by ids `create()` returned; a
    // record map keyed by declared record field names; inside a record
    // field's container the same per-policy keys, `t`/`rev` for text, list
    // content for log and for a text container's `t`. Deletions are checked
    // the same way. Set, claim and log values are checked for shape.
    const runs = new Map<string, number>();
    fc.assert(
      fc.property(caseArb, deviceIdArb, fc.nat(0x7fff_ffff), (c, deviceId, clientId) => {
        const { labels, otherUpdates } = runCase(c, deviceId, clientId);
        expect(otherUpdates).toBe(0);
        expect(labels.filter((l) => l.startsWith('violation:'))).toEqual([]);
        const seen = new Set<string>(labels);
        const has = (...ls: string[]) => ls.some((l) => seen.has(l));
        const hits: Record<string, boolean> = {
          'random-schema': seen.has('random-schema'),
          'random:record-created': seen.has('random-schema') && seen.has('record-created'),
          'record-created': has('record-created'),
          'text-delete-rev': has('root-rev', 'record-rev'),
          'record-rev': has('record-rev'),
          'set-add': has('set-add'),
          claim: has('root-claim', 'record-claim'),
          'record-text': has('record-text'),
        };
        for (const [k, v] of Object.entries(hits)) if (v) runs.set(k, (runs.get(k) ?? 0) + 1);
      }),
      { seed: 0x2026_1054, numRuns: 200 },
    );

    // Runs that exercised each case. Floors are about half the counts
    // measured for this seed (shown after each floor).
    const floors: Readonly<Record<string, number>> = {
      'random-schema': 53, // 107
      'random:record-created': 42, // 85
      'record-created': 63, // 127
      'text-delete-rev': 39, // 78
      'record-rev': 21, // 42
      'set-add': 42, // 85
      claim: 41, // 83
      'record-text': 32, // 64
    };
    for (const [label, floor] of Object.entries(floors)) {
      expect(runs.get(label) ?? 0, label).toBeGreaterThanOrEqual(floor);
    }
  }, 240_000);

  it('the checker flags a raw LOCAL write to an undeclared key (negative control)', () => {
    type RawWrite = (doc: Y.Doc, record: Y.Map<unknown>, writerKey: string) => void;
    // Each raw write, and the reason the checker must give for it.
    const writes: Readonly<Record<string, readonly [RawWrite, string]>> = {
      'undeclared lww root key': [(doc) => doc.getMap('rv:root').set('undeclared', 1), 'not a root lww field'],
      'root text rev for an lww field': [(doc) => doc.getMap('rv:rev').set('title', 'x'), 'not a root text field'],
      'undeclared root type': [(doc, _r, wk) => doc.getMap('rv:f:nope').set(wk, 1), 'undeclared root type'],
      'root map of a text field': [(doc, _r, wk) => doc.getMap('rv:f:notes').set(wk, 1), 'undeclared root type'],
      'counter key of another writer': [
        (doc) => doc.getMap('rv:f:headcount').set('someone-else:7', 5),
        'never made for a counter',
      ],
      'set tag the engine never made': [
        (doc) => doc.getMap('rv:f:zones').set('made-up', { m: 'x', on: true }),
        'never made for a set',
      ],
      'log entry with a foreign id': [
        (doc) => doc.getArray('rv:log:events').push([{ id: 'nope', at: 1, by: 'device-a', value: { kind: 'x' } }]),
        'root-log value',
      ],
      'record id not created here': [
        (doc) => doc.getMap('rv:c:items').set('not-created', new Y.Map()),
        'record id not created here',
      ],
      'undeclared collection': [(doc) => doc.getMap('rv:c:other').set('uuid-1', new Y.Map()), 'undeclared collection'],
      'undeclared record field': [(_d, record) => record.set('extra', 1), 'undeclared record field'],
      'extra key in a record text container': [
        (_d, record) => (record.get('notes') as Y.Map<unknown>).set('x', 1),
        'text container key',
      ],
      'claim id the engine never made': [
        (_d, record) => (record.get('courier') as Y.Map<unknown>).set('made-up', { deviceId: 'device-a', at: 1 }),
        'never made for a claim',
      ],
    };
    for (const [name, [write, reason]] of Object.entries(writes)) {
      const t = trackedEngine(allPolicies, 'device-a', 1);
      try {
        const id = t.engine.collection('items').create({ label: 'a' }).id;
        t.engine.fields.headcount.increment(1);
        const local: LocalKeys = {
          deviceId: 'device-a',
          writerKey: makeWriterKey('device-a', 1),
          issued: t.issued,
          created: new Map([['items', new Set([id])]]),
        };
        const info = schemaInfo(allPolicies);
        // The legitimate edits pass the checker...
        const legit = t.localUpdates.flatMap((u) => inspectUpdate(t.engine.ydoc, info, local, u));
        expect(legit.filter((l) => l.startsWith('violation:')), name).toEqual([]);
        // ...and the raw write is caught.
        const record = t.engine.ydoc.getMap<unknown>('rv:c:items').get(id) as Y.Map<unknown>;
        t.engine.ydoc.transact(() => write(t.engine.ydoc, record, local.writerKey), LOCAL);
        const last = t.localUpdates[t.localUpdates.length - 1]!;
        const labels = inspectUpdate(t.engine.ydoc, info, local, last);
        expect(labels.some((l) => l.startsWith('violation:') && l.includes(reason)), `${name}: ${labels.join(' | ')}`).toBe(true);
      } finally {
        t.engine.destroy();
      }
    }
  });
});
