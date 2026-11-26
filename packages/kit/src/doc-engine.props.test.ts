// Property tests for `DocEngine`. Every `fc.assert` passes a fixed seed so a
// failure replays with the same inputs.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import { CounterRangeError, PolicyOperationError, UnknownFieldError } from './errors';
import { COUNTER_LIMIT } from './policies';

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
