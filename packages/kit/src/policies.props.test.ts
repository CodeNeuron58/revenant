// Property tests for the merge policies in `policies.ts`. Every `fc.assert`
// passes a fixed seed so a failure replays with the same inputs.
//
// Fields use the root layout from the design (`rv:f:<field>` for counter,
// max, set and claim; the root map `rv:root` for lww), on raw Y.Docs from
// `test/replicas.ts`. Each property
// gets its own `describe` block below the shared helpers.

import fc from 'fast-check';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { createReplicas } from '../test/replicas';
import {
  f,
  type CounterSpec,
  type JsonValue,
  type LogSpec,
  type LwwSpec,
  type MaxSpec,
  type MaxValue,
  type SetMember,
  type SetSpec,
  type TextSpec,
} from './define-doc';
import {
  compareMax,
  counterPolicy,
  logPolicy,
  lwwPolicy,
  maxPolicy,
  setPolicy,
  textPolicy,
  type FieldTarget,
  type LogEntry,
  type MapEntry,
  type TextSlot,
} from './policies';

// ---------------------------------------------------------------------------
// Shared schedule model
//
// A schedule is plain data, so a shrunk counterexample reads as a list of
// steps. Indexes into the update log are raw naturals reduced modulo the log
// length when the step runs, because the log grows as the schedule runs.

/** Upper bound on schedule steps. Each step records at most one update, so the log never exceeds this. */
const MAX_STEPS = 40;

/**
 * A partial exchange during a partition: the picked log entries go to the
 * listed replicas only, in pick order. Repeated picks are duplicate deliveries.
 */
interface DeliverStep {
  readonly kind: 'deliver';
  readonly to: readonly number[];
  readonly picks: readonly number[];
}

/** How one replica receives the whole log in the final, healed phase. */
interface FinalPlan {
  /** Fisher-Yates swap choices: entry `i` picks the slot swapped with `i`. */
  readonly swaps: readonly number[];
  /** Extra copies: `[seq, at]` inserts log entry `seq` (mod length) at position `at` (mod length + 1). */
  readonly dups: ReadonlyArray<readonly [number, number]>;
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

const deliverStepArb = (replicas: number): fc.Arbitrary<DeliverStep> =>
  fc.record({
    kind: fc.constant('deliver' as const),
    to: fc.subarray(range(replicas), { minLength: 1 }),
    picks: fc.array(fc.nat(), { minLength: 1, maxLength: 12 }),
  });

const finalPlanArb: fc.Arbitrary<FinalPlan> = fc.record({
  swaps: fc.array(fc.nat(), { minLength: MAX_STEPS, maxLength: MAX_STEPS }),
  dups: fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 8 }),
});

/** The log seqs of a `DeliverStep`, or none while the log is empty. */
function picked(step: DeliverStep, logLength: number): number[] {
  return logLength === 0 ? [] : step.picks.map((p) => p % logLength);
}

/** Every seq in `0..len-1` once, permuted by `plan.swaps`, plus `plan.dups` duplicates. */
function finalOrder(len: number, plan: FinalPlan): number[] {
  const order = range(len);
  for (let i = len - 1; i > 0; i--) {
    const j = (plan.swaps[i] ?? 0) % (i + 1);
    const a = order[i] as number;
    order[i] = order[j] as number;
    order[j] = a;
  }
  if (len > 0) for (const [seq, at] of plan.dups) order.splice(at % (order.length + 1), 0, seq % len);
  return order;
}

// ---------------------------------------------------------------------------
// Property 7

/**
 * Increments are mostly small (including 0 and negatives), sometimes up to
 * ±2^40. With |default| <= 2^50 and at most MAX_STEPS increments, every
 * writer's running sum and every merged total stays below 2^51, inside the
 * safe range, so no generated increment hits `CounterRangeError` and every
 * one counts toward the expected value. Range rejection is covered by the
 * unit tests in `policies.test.ts`.
 */
const BIG = 2 ** 40;
const incrementArb: fc.Arbitrary<number> = fc.oneof(
  { weight: 6, arbitrary: fc.integer({ min: -1000, max: 1000 }) },
  { weight: 2, arbitrary: fc.constantFrom(0, 1, -1) },
  { weight: 1, arbitrary: fc.integer({ min: -BIG, max: BIG }) },
);
const counterDefaultArb: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -1000, max: 1000 }),
  fc.integer({ min: -(2 ** 50), max: 2 ** 50 }),
);

interface IncrementStep {
  readonly kind: 'inc';
  readonly at: number;
  readonly n: number;
}

interface CounterScenario {
  readonly replicas: number;
  readonly d: number;
  readonly steps: ReadonlyArray<IncrementStep | DeliverStep>;
  readonly final: readonly FinalPlan[];
}

const counterScenarioArb: fc.Arbitrary<CounterScenario> = fc.integer({ min: 2, max: 5 }).chain((replicas) =>
  fc.record({
    replicas: fc.constant(replicas),
    d: counterDefaultArb,
    steps: fc.array(
      fc.oneof(
        {
          weight: 3,
          arbitrary: fc.record({
            kind: fc.constant('inc' as const),
            at: fc.integer({ min: 0, max: replicas - 1 }),
            n: incrementArb,
          }),
        },
        { weight: 2, arbitrary: deliverStepArb(replicas) },
      ),
      { maxLength: MAX_STEPS },
    ),
    final: fc.array(finalPlanArb, { minLength: replicas, maxLength: replicas }),
  }),
);

// Feature: kit-local-first-sync, Property 7: Counters sum every increment exactly once
describe('Property 7: Counters sum every increment exactly once', () => {
  it('every replica ends at default + the sum of all increments, through partitions, reordering and duplicates', () => {
    // **Validates: Requirements 3.2**
    fc.assert(
      fc.property(counterScenarioArb, ({ replicas, d, steps, final }) => {
        const spec = f.counter(d) as CounterSpec;
        const slotOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('rv:f:qty');
        const target = (doc: Y.Doc): FieldTarget<CounterSpec> => ({ field: 'qty', spec, slot: slotOf(doc) });
        const r = createReplicas(replicas);
        try {
          const docAt = (i: number): Y.Doc => r.docs[i] as Y.Doc;
          // writers[i]: the updates replica i's increments produced, in order.
          const writers: Array<Array<{ readonly seq: number; readonly n: bigint }>> = range(replicas).map(() => []);
          // received[i]: every log seq replica i has produced or been sent.
          const received: Array<Set<number>> = range(replicas).map(() => new Set());
          let expected = BigInt(d);

          // Yjs integrates one client's updates only as a gap-free prefix, and
          // each replica's increments come from its own client. So a replica
          // shows each writer's running sum at the end of the longest prefix
          // it has received: never part of an increment, never one twice.
          const visible = (i: number): bigint => {
            let total = BigInt(d);
            for (const updates of writers) {
              for (const u of updates) {
                if (!(received[i] as Set<number>).has(u.seq)) break;
                total += u.n;
              }
            }
            return total;
          };
          const expectVisible = (): void => {
            for (const i of range(replicas)) {
              expect(counterPolicy.read(slotOf(docAt(i)), spec)).toEqual({ ok: true, value: Number(visible(i)) });
            }
          };

          for (const step of steps) {
            if (step.kind === 'inc') {
              const before = r.log.length;
              counterPolicy.ops.increment(target(docAt(step.at)), r.ctx(step.at), step.n);
              // One update per non-zero increment; an increment of 0 writes nothing.
              expect(r.log.length - before).toBe(step.n === 0 ? 0 : 1);
              if (step.n !== 0) {
                (writers[step.at] as Array<{ seq: number; n: bigint }>).push({ seq: before, n: BigInt(step.n) });
                (received[step.at] as Set<number>).add(before);
              }
              expected += BigInt(step.n);
            } else {
              const seqs = picked(step, r.log.length);
              for (const to of step.to) {
                r.deliver(to, seqs);
                for (const s of seqs) (received[to] as Set<number>).add(s);
              }
            }
            expectVisible();
          }

          // Heal: every replica receives the whole log in its own order, with duplicates.
          for (const i of range(replicas)) r.deliver(i, finalOrder(r.log.length, final[i] as FinalPlan));

          for (const i of range(replicas)) {
            expect(counterPolicy.read(slotOf(docAt(i)), spec)).toEqual({ ok: true, value: Number(expected) });
          }
        } finally {
          r.destroy();
        }
      }),
      { seed: 0x2026_1047, numRuns: 200 },
    );
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Property 8
//
// -0 and 0: `maxPolicy` stores the raised value as given and does not
// normalise -0. `compareMax` orders them as equal, so a raise of -0 over 0
// (or of 0 over -0) is a no-op, and a replica that receives -0 may decode it
// as either zero. Every value check below therefore compares with
// `compareMax`, never with `Object.is` or `toEqual`.

/** Finite numbers: many small integers so equal values recur, both zeros, and extreme magnitudes. */
const maxNumberArb: fc.Arbitrary<number> = fc.oneof(
  { weight: 5, arbitrary: fc.integer({ min: -100, max: 100 }) },
  { weight: 2, arbitrary: fc.constantFrom(0, -0, 1, -1) },
  { weight: 2, arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }) },
  {
    weight: 1,
    arbitrary: fc.constantFrom(Number.MAX_VALUE, -Number.MAX_VALUE, Number.MAX_SAFE_INTEGER, -Number.MIN_VALUE, Number.MIN_VALUE),
  },
);

interface RaiseStep<V extends MaxValue> {
  readonly kind: 'raise';
  readonly at: number;
  readonly v: V;
}

interface MaxScenario<V extends MaxValue> {
  readonly replicas: number;
  readonly d: V;
  readonly steps: ReadonlyArray<RaiseStep<V> | DeliverStep>;
  readonly final: readonly FinalPlan[];
}

const maxScenarioArb = <V extends MaxValue>(valueArb: fc.Arbitrary<V>): fc.Arbitrary<MaxScenario<V>> =>
  fc.integer({ min: 2, max: 5 }).chain((replicas) =>
    fc.record({
      replicas: fc.constant(replicas),
      d: valueArb,
      steps: fc.array(
        fc.oneof(
          {
            weight: 3,
            arbitrary: fc.record({
              kind: fc.constant('raise' as const),
              at: fc.integer({ min: 0, max: replicas - 1 }),
              v: valueArb,
            }),
          },
          { weight: 2, arbitrary: deliverStepArb(replicas) },
        ),
        { maxLength: MAX_STEPS },
      ),
      final: fc.array(finalPlanArb, { minLength: replicas, maxLength: replicas }),
    }),
  );

const higher = (a: MaxValue, b: MaxValue): MaxValue => (compareMax(b, a) > 0 ? b : a);

/** Runs one scenario and checks Property 8 throughout. */
function checkMaxScenario<V extends MaxValue>({ replicas, d, steps, final }: MaxScenario<V>): void {
  const spec = f.max(d) as MaxSpec;
  const slotOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('rv:f:level');
  const target = (doc: Y.Doc): FieldTarget<MaxSpec> => ({ field: 'level', spec, slot: slotOf(doc) });
  const r = createReplicas(replicas);
  try {
    const docAt = (i: number): Y.Doc => r.docs[i] as Y.Doc;
    const read = (i: number): MaxValue => {
      const res = maxPolicy.read(slotOf(docAt(i)), spec);
      if (!res.ok) throw new Error(`replica ${i}: max field read as malformed`);
      expect(typeof res.value).toBe(typeof d);
      return res.value;
    };
    const expectSame = (actual: MaxValue, wanted: MaxValue, what: string): void => {
      expect(compareMax(actual, wanted), `${what}: got ${String(actual)}, expected ${String(wanted)}`).toBe(0);
    };

    // writers[i]: the values replica i's raises wrote, in order.
    const writers: Array<Array<{ readonly seq: number; readonly v: MaxValue }>> = range(replicas).map(() => []);
    // received[i]: every log seq replica i has produced or been sent.
    const received: Array<Set<number>> = range(replicas).map(() => new Set());
    // The greatest of the default and every raise argument, written or not.
    let expected: MaxValue = d;

    // As in Property 7: a replica shows each writer's entry at the end of the
    // longest gap-free prefix of that writer's updates it has received.
    const visible = (i: number): MaxValue => {
      let best: MaxValue = d;
      for (const updates of writers) {
        for (const u of updates) {
          if (!(received[i] as Set<number>).has(u.seq)) break;
          best = higher(best, u.v);
        }
      }
      return best;
    };

    let last = range(replicas).map(read);
    // Every replica matches the model and never reports less than before.
    const checkAll = (when: string): void => {
      last = range(replicas).map((i) => {
        const now = read(i);
        expectSame(now, visible(i), `${when}, replica ${i} vs model`);
        expect(compareMax(now, last[i] as MaxValue), `${when}, replica ${i} went down`).toBeGreaterThanOrEqual(0);
        return now;
      });
    };

    for (const [k, step] of steps.entries()) {
      if (step.kind === 'raise') {
        const before = r.log.length;
        const current = read(step.at);
        maxPolicy.ops.raise(target(docAt(step.at)), r.ctx(step.at), step.v);
        // Req 3.4: a raise at or below the merged value writes nothing; a higher one writes one update.
        const raises = compareMax(step.v, current) > 0;
        expect(r.log.length - before).toBe(raises ? 1 : 0);
        if (raises) {
          (writers[step.at] as Array<{ seq: number; v: MaxValue }>).push({ seq: before, v: step.v });
          (received[step.at] as Set<number>).add(before);
        }
        expected = higher(expected, step.v);
      } else {
        const seqs = picked(step, r.log.length);
        for (const to of step.to) {
          r.deliver(to, seqs);
          for (const s of seqs) (received[to] as Set<number>).add(s);
        }
      }
      checkAll(`step ${k}`);
    }

    // Heal: every replica receives the whole log in its own order, with
    // duplicates, one update at a time so no intermediate value can go down.
    for (const i of range(replicas)) {
      for (const seq of finalOrder(r.log.length, final[i] as FinalPlan)) {
        r.deliver(i, [seq]);
        (received[i] as Set<number>).add(seq);
        checkAll(`final delivery of ${seq} to replica ${i}`);
      }
    }

    const values = range(replicas).map(read);
    for (const [i, v] of values.entries()) expectSame(v, expected, `final, replica ${i}`);
    for (const v of values) expectSame(v, values[0] as MaxValue, 'final, replicas differ');
  } finally {
    r.destroy();
  }
}

// Feature: kit-local-first-sync, Property 8: Max never goes down
describe('Property 8: Max never goes down', () => {
  it('a numeric max ends at the greatest of the default and every raise, and never drops on any replica', () => {
    // **Validates: Requirements 3.3, 3.4**
    fc.assert(fc.property(maxScenarioArb(maxNumberArb), checkMaxScenario), { seed: 0x2026_1048, numRuns: 200 });
  }, 60_000);

  it('a boolean max ends at the greatest of the default and every raise (false < true), and true never becomes false', () => {
    // **Validates: Requirements 3.3, 3.4**
    fc.assert(fc.property(maxScenarioArb(fc.boolean()), checkMaxScenario), { seed: 0x2026_1049, numRuns: 200 });
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Property 13
//
// The lww Field `title` sits under its key in the root map `rv:root`. Every
// scenario draws its default and its written values from one pool of
// pairwise-distinct JSON values, so a replica's value names exactly one write
// (or the default). `jsonEqual` compares JSON structurally and treats 0 and
// -0 as equal, as a Yjs round trip may decode -0 as 0.
//
// Which of two concurrent writes wins is left to Yjs map-key resolution. The
// design only promises one deterministic winner, so the tests check that the
// winner is one of the concurrent writes and does not depend on delivery or
// emission order, never which one it is.

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => jsonEqual(v, b[i]));
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return (
    keys.length === Object.keys(y).length &&
    keys.every((k) => Object.prototype.hasOwnProperty.call(y, k) && jsonEqual(x[k], y[k]))
  );
}

const lwwValueArb: fc.Arbitrary<JsonValue> = fc.jsonValue({ maxDepth: 2 }) as fc.Arbitrary<JsonValue>;

/** `n` pairwise-distinct JSON values: `[0]` is the default, the rest are written in turn. */
const lwwPoolArb = (n: number): fc.Arbitrary<readonly JsonValue[]> =>
  fc.uniqueArray(lwwValueArb, { minLength: n, maxLength: n, comparator: jsonEqual });

const LWW_KEY = 'title';
const lwwEntry = (doc: Y.Doc): MapEntry => ({ parent: doc.getMap('rv:root'), key: LWW_KEY });

function lwwRead(doc: Y.Doc, spec: LwwSpec, who: string): JsonValue {
  const res = lwwPolicy.read(lwwEntry(doc).parent.get(LWW_KEY), spec);
  if (!res.ok) throw new Error(`${who}: lww field read as malformed`);
  return res.value;
}

/** Index of `v` in `pool`, or -1. Pool values are distinct, so a match is unique. */
const poolIndex = (pool: readonly JsonValue[], v: JsonValue): number => pool.findIndex((p) => jsonEqual(p, v));

// Sub-property A: concurrent writes.

interface ConcurrentScenario {
  readonly replicas: number;
  readonly clientIds: readonly number[];
  /** Distinct writer replicas; writer `k` writes `pool[k + 1]`. */
  readonly writers: readonly number[];
  readonly pool: readonly JsonValue[];
  /** Two independent healing runs, one FinalPlan per replica each. */
  readonly runs: readonly [readonly FinalPlan[], readonly FinalPlan[]];
}

const concurrentScenarioArb: fc.Arbitrary<ConcurrentScenario> = fc.integer({ min: 2, max: 5 }).chain((replicas) => {
  const plans = fc.array(finalPlanArb, { minLength: replicas, maxLength: replicas });
  return fc.record({
    replicas: fc.constant(replicas),
    clientIds: fc.uniqueArray(fc.integer({ min: 0, max: 0xffff_ffff }), { minLength: replicas, maxLength: replicas }),
    writers: fc.shuffledSubarray(range(replicas), { minLength: 2 }),
    pool: lwwPoolArb(replicas + 1),
    runs: fc.tuple(plans, plans),
  });
});

/**
 * Fresh replicas with `clientIds`; each writer sets its value before receiving
 * anything (emission order `emit`, a permutation of writer indexes); then each
 * replica receives the whole log in its own order with duplicates. Returns the
 * pool index of the converged value.
 */
function runConcurrent(s: ConcurrentScenario, emit: readonly number[], plans: readonly FinalPlan[]): number {
  const spec = f.lww(s.pool[0] as JsonValue) as LwwSpec;
  const r = createReplicas(s.replicas, { clientIds: s.clientIds });
  try {
    const docAt = (i: number): Y.Doc => r.docs[i] as Y.Doc;
    for (const k of emit) {
      const at = s.writers[k] as number;
      const value = s.pool[k + 1] as JsonValue;
      const before = r.log.length;
      lwwPolicy.ops.set({ field: LWW_KEY, spec, slot: lwwEntry(docAt(at)) }, r.ctx(at), value);
      expect(r.log.length - before, 'one set records exactly one update').toBe(1);
      expect(jsonEqual(lwwRead(docAt(at), spec, `writer ${at}`), value), `writer ${at} reads its own write`).toBe(true);
    }

    for (const i of range(s.replicas)) r.deliver(i, finalOrder(r.log.length, plans[i] as FinalPlan));

    const finals = range(s.replicas).map((i) => lwwRead(docAt(i), spec, `replica ${i}`));
    const won = poolIndex(s.pool, finals[0] as JsonValue);
    for (const [i, v] of finals.entries()) {
      expect(jsonEqual(v, finals[0]), `replica ${i} differs from replica 0`).toBe(true);
    }
    // The winner is one of the concurrently written values, never the default or a mix.
    expect(won, 'converged value is one of the concurrent writes').toBeGreaterThanOrEqual(1);
    expect(won).toBeLessThanOrEqual(s.writers.length);
    return won;
  } finally {
    r.destroy();
  }
}

// Sub-property B: observed order.
//
// Causal model. `received[i]` is every log seq replica i produced or was sent.
// `integrated[i]` is the closure: a write counts as observed by replica i
// once it is received there and every write its writer had observed is
// observed there too. When replica i sets, the new write's `deps` is
// `integrated[i]`, which already holds i's own earlier writes.
//
// Yjs integrates a map write once its own client's earlier structs and the
// item it overwrote are present. Both are among the writer's observed writes,
// so the model's `integrated` is a subset of what a replica really holds. Its
// happens-before relation is a subset of the real one, and its maximal writes
// (writes no other write observed) are a superset of the real maximal writes.
// So "the final value is a model-maximal write" is a sound check, and when
// the model has a single maximal write, every other write is in its deps (deps
// are closed under deps) and it must be the final value.

interface SetStep {
  readonly kind: 'set';
  readonly at: number;
}

interface ObservedScenario {
  readonly replicas: number;
  readonly steps: ReadonlyArray<SetStep | DeliverStep>;
  /** When set, replica `at` receives the whole log, then makes one last write that observed every write. */
  readonly closing: { readonly at: number } | null;
  readonly final: readonly FinalPlan[];
  /** `[0]` is the default; the k-th write (closing included) writes `pool[k + 1]`. */
  readonly pool: readonly JsonValue[];
}

const observedScenarioArb: fc.Arbitrary<ObservedScenario> = fc.integer({ min: 2, max: 5 }).chain((replicas) =>
  fc.record({
    replicas: fc.constant(replicas),
    steps: fc.array(
      fc.oneof(
        {
          weight: 3,
          arbitrary: fc.record({ kind: fc.constant('set' as const), at: fc.integer({ min: 0, max: replicas - 1 }) }),
        },
        { weight: 2, arbitrary: deliverStepArb(replicas) },
      ),
      { maxLength: MAX_STEPS },
    ),
    closing: fc.option(fc.record({ at: fc.integer({ min: 0, max: replicas - 1 }) }), { freq: 3, nil: null }),
    final: fc.array(finalPlanArb, { minLength: replicas, maxLength: replicas }),
    pool: lwwPoolArb(MAX_STEPS + 2),
  }),
);

function checkObservedScenario({ replicas, steps, closing, final, pool }: ObservedScenario): void {
  const spec = f.lww(pool[0] as JsonValue) as LwwSpec;
  const r = createReplicas(replicas);
  try {
    const docAt = (i: number): Y.Doc => r.docs[i] as Y.Doc;
    // writes[k]: the k-th set. Each set records one update, so its log seq is k.
    const writes: Array<{ readonly by: number; readonly deps: ReadonlySet<number> }> = [];
    const received: Array<Set<number>> = range(replicas).map(() => new Set());
    const integrated: Array<Set<number>> = range(replicas).map(() => new Set());

    const integrate = (i: number): void => {
      const got = received[i] as Set<number>;
      const have = integrated[i] as Set<number>;
      for (let changed = true; changed; ) {
        changed = false;
        for (const [k, w] of writes.entries()) {
          if (have.has(k) || !got.has(k)) continue;
          if ([...w.deps].every((d) => have.has(d))) {
            have.add(k);
            changed = true;
          }
        }
      }
    };

    const deliver = (to: number, seqs: readonly number[]): void => {
      r.deliver(to, seqs);
      for (const s of seqs) (received[to] as Set<number>).add(s);
      integrate(to);
    };

    const set = (at: number): void => {
      const k = writes.length;
      const value = pool[k + 1] as JsonValue;
      expect(r.log.length, 'log seq matches write index').toBe(k);
      lwwPolicy.ops.set({ field: LWW_KEY, spec, slot: lwwEntry(docAt(at)) }, r.ctx(at), value);
      expect(r.log.length - k, 'one set records exactly one update').toBe(1);
      writes.push({ by: at, deps: new Set(integrated[at]) });
      (received[at] as Set<number>).add(k);
      integrate(at);
      expect(jsonEqual(lwwRead(docAt(at), spec, `writer ${at}`), value), `replica ${at} reads its own write`).toBe(true);
    };

    // Every replica shows the default until it holds a write, and then only a write it has received.
    const checkAll = (when: string): void => {
      for (const i of range(replicas)) {
        const idx = poolIndex(pool, lwwRead(docAt(i), spec, `replica ${i}`));
        expect(idx, `${when}, replica ${i} shows a value nobody wrote`).toBeGreaterThanOrEqual(0);
        if (idx === 0) {
          expect((integrated[i] as Set<number>).size, `${when}, replica ${i} lost an observed write`).toBe(0);
        } else {
          expect((received[i] as Set<number>).has(idx - 1), `${when}, replica ${i} shows an unreceived write`).toBe(true);
        }
      }
    };

    for (const [k, step] of steps.entries()) {
      if (step.kind === 'set') set(step.at);
      else for (const to of step.to) deliver(to, picked(step, r.log.length));
      checkAll(`step ${k}`);
    }
    if (closing !== null) {
      deliver(closing.at, range(r.log.length));
      set(closing.at);
      expect(writes.at(-1)?.deps.size, 'the closing write observed every earlier write').toBe(writes.length - 1);
    }

    // Heal: every replica receives the whole log in its own order, with duplicates.
    for (const i of range(replicas)) deliver(i, finalOrder(r.log.length, final[i] as FinalPlan));

    const finals = range(replicas).map((i) => lwwRead(docAt(i), spec, `replica ${i}`));
    for (const [i, v] of finals.entries()) {
      expect(jsonEqual(v, finals[0]), `final, replica ${i} differs from replica 0`).toBe(true);
    }
    const won = poolIndex(pool, finals[0] as JsonValue) - 1; // write index, or -1 for the default

    if (writes.length === 0) {
      expect(won, 'no writes: every replica shows the default').toBe(-1);
      return;
    }
    expect(won, 'final value is one of the writes').toBeGreaterThanOrEqual(0);
    // A write that another write observed is overridden by it, so it never ends as the value.
    const observedBy = writes.findIndex((w) => w.deps.has(won));
    expect(observedBy, `final write ${won} was observed and overridden by write ${observedBy}`).toBe(-1);
    // With one maximal write, it causally follows every other write and must win.
    const maximal = range(writes.length).filter((k) => !writes.some((w) => w.deps.has(k)));
    if (maximal.length === 1) expect(won, 'the only maximal write is the final value').toBe(maximal[0]);
    if (closing !== null) expect(won, 'the closing write is the final value').toBe(writes.length - 1);
  } finally {
    r.destroy();
  }
}

// Feature: kit-local-first-sync, Property 13: lww is deterministic for concurrent writes and respects observed order
describe('Property 13: lww is deterministic for concurrent writes and respects observed order', () => {
  it('concurrent sets converge to one of the written values, whatever the delivery and emission order', () => {
    // **Validates: Requirements 3.11**
    fc.assert(
      fc.property(concurrentScenarioArb, (s) => {
        const emit = range(s.writers.length);
        const first = runConcurrent(s, emit, s.runs[0]);
        // Same client ids, fresh replicas, writes emitted in reverse order, a different healing order.
        const second = runConcurrent(s, [...emit].reverse(), s.runs[1]);
        expect(second, 'the winner depends on delivery or emission order').toBe(first);
      }),
      { seed: 0x2026_104a, numRuns: 200 },
    );
  }, 60_000);

  it('a set made after observing another write overrides it on every replica', () => {
    // **Validates: Requirements 3.11**
    fc.assert(fc.property(observedScenarioArb, checkObservedScenario), { seed: 0x2026_104b, numRuns: 200 });
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Property 9
//
// The set Field `tags` lives in the root type `rv:f:tags`. Members are drawn
// from a pool of 1 to 4 values, so adds and removes of one member collide
// often. The number pool often holds both 0 and -0, which must be one member.
//
// Model. Every add A of member m is an event; a remove R of m "observed" A
// iff A was integrated on R's replica when R ran. The expected set is
// { m | some add of m was observed by no remove of m }.
//
// Which adds a replica has integrated is read from its Yjs state vector, not
// from the closure rule used for Property 13. That rule is only a lower bound
// (it waits for every write the writer had seen), which is enough for lww but
// not here: an add the closure model calls unintegrated may really be
// integrated, and a remove then really observes it. The state vector is exact:
// Yjs integrates each client's structs as a gap-free clock prefix and counts
// only integrated structs (pending ones are held aside). An add is one struct
// at clock `clockOf(doc, client)` taken just before it, so A is integrated on
// replica i iff `clockOf(docs[i], A.client) > A.clock`. This reads no tags
// and no set state, so the model stays independent of `setPolicy`.
//
// Why the model is the merged value for this layout: an add writes a fresh
// tag key, so the add item is the first item under that key. A remove writes
// `on: false` only over tags it observed on, so every remove item for a tag
// has the add item as its origin and sits to its right; concurrent removes of
// one tag all write `on: false`, so whichever Yjs keeps, the tag reads off.
// Once every update is delivered, every struct is integrated, so a tag is off
// iff some remove observed its add. A remove that skips an already-off tag
// still observed that add, and an earlier remove did turn it off, so marking
// it observed gives the same set.
//
// Intermediate bounds that hold at every step, before the heal:
// - a member is present on replica i only if some add of it is integrated there;
// - if an add integrated on i was observed by no remove so far, no remove item
//   for its tag exists anywhere, so its member is present on i.

/** How many of `client`'s structs `doc` has integrated (its state-vector entry; 0 when unknown). */
const clockOf = (doc: Y.Doc, client: number): number => Y.getState(doc.store, client);

const normMember = (m: SetMember): SetMember => (Object.is(m, -0) ? 0 : m);
const sortMembers = (ms: Iterable<SetMember>): SetMember[] => [...ms].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

interface SetOpStep {
  readonly kind: 'add' | 'remove';
  readonly at: number;
  /** Index into the scenario's member pool. */
  readonly member: number;
}

interface SetScenario {
  readonly replicas: number;
  readonly pool: readonly SetMember[];
  readonly steps: ReadonlyArray<SetOpStep | DeliverStep>;
  readonly final: readonly FinalPlan[];
}

const stringPoolArb: fc.Arbitrary<readonly SetMember[]> = fc.uniqueArray(fc.string({ maxLength: 3 }), {
  minLength: 1,
  maxLength: 4,
});

const numberMemberArb: fc.Arbitrary<number> = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: -5, max: 5 }) },
  { weight: 2, arbitrary: fc.constantFrom(0, -0) },
  { weight: 1, arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }) },
);

/** Pools of distinct numbers (`SameValue`, so 0 and -0 may both appear); half of them hold both zeros. */
const numberPoolArb: fc.Arbitrary<readonly SetMember[]> = fc.oneof(
  fc.uniqueArray(numberMemberArb, { minLength: 1, maxLength: 4, comparator: 'SameValue' }),
  fc
    .uniqueArray(numberMemberArb, { maxLength: 2, comparator: 'SameValue' })
    .map((xs) => [0, -0, ...xs.filter((x) => x !== 0)]),
);

const setScenarioArb = (poolArb: fc.Arbitrary<readonly SetMember[]>): fc.Arbitrary<SetScenario> =>
  fc.integer({ min: 2, max: 5 }).chain((replicas) =>
    poolArb.chain((pool) =>
      fc.record({
        replicas: fc.constant(replicas),
        pool: fc.constant(pool),
        steps: fc.array(
          fc.oneof(
            {
              weight: 3,
              arbitrary: fc.record({
                kind: fc.constantFrom('add' as const, 'remove' as const),
                at: fc.integer({ min: 0, max: replicas - 1 }),
                member: fc.integer({ min: 0, max: pool.length - 1 }),
              }),
            },
            { weight: 2, arbitrary: deliverStepArb(replicas) },
          ),
          // Longer schedules than the default size, so removes often find
          // their member present and meet concurrent adds.
          { maxLength: MAX_STEPS, size: 'medium' },
        ),
        final: fc.array(finalPlanArb, { minLength: replicas, maxLength: replicas }),
      }),
    ),
  );

/** Counts across runs, so the test can show the interesting cases were generated. */
interface SetCoverage {
  /** Adds concurrent with a remove of the same member that no remove observed. */
  concurrentAddWins: number;
  /** Removes that turned at least one tag off. */
  effectiveRemoves: number;
}

function checkSetScenario(
  memberType: 'string' | 'number',
  { replicas, pool, steps, final }: SetScenario,
  coverage: SetCoverage,
): void {
  const spec: SetSpec = memberType === 'string' ? f.set('string') : f.set('number');
  const slotOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('rv:f:tags');
  const target = (doc: Y.Doc): FieldTarget<SetSpec> => ({ field: 'tags', spec, slot: slotOf(doc) });
  const members = [...new Set(pool.map(normMember))];
  const r = createReplicas(replicas);
  try {
    const docAt = (i: number): Y.Doc => r.docs[i] as Y.Doc;
    const clientOf = (i: number): number => docAt(i).clientID;

    interface AddEvent {
      readonly seq: number;
      readonly by: number;
      readonly client: number;
      readonly clock: number;
      readonly m: SetMember;
      /** Removes (indexes into `removes`) that observed this add. */
      readonly observedBy: number[];
      /** Removes this add's replica had fully integrated when it ran. */
      readonly sawRemoves: ReadonlySet<number>;
    }
    interface RemoveEvent {
      readonly by: number;
      readonly client: number;
      /** The remover's own clock after the remove; integrating up to here means integrating it. */
      readonly end: number;
      readonly m: SetMember;
      /** Adds (indexes into `adds`) integrated on the remover's replica when it ran. */
      readonly observed: readonly number[];
    }
    const adds: AddEvent[] = [];
    const removes: RemoveEvent[] = [];
    const received: Array<Set<number>> = range(replicas).map(() => new Set());

    const integrated = (i: number, a: AddEvent): boolean => clockOf(docAt(i), a.client) > a.clock;

    /** The replica's merged set, checked for shape: typed, no -0, ascending, each member once. */
    const read = (i: number, when: string): SetMember[] => {
      const res = setPolicy.read(slotOf(docAt(i)), spec);
      if (!res.ok) throw new Error(`${when}, replica ${i}: set field read as malformed`);
      const arr = [...res.value];
      for (const v of arr) {
        expect(typeof v, `${when}, replica ${i}: member type`).toBe(memberType);
        expect(Object.is(v, -0), `${when}, replica ${i}: -0 stored as its own member`).toBe(false);
      }
      expect(new Set(arr.map(normMember)).size, `${when}, replica ${i}: a member appears twice`).toBe(arr.length);
      expect(arr, `${when}, replica ${i}: not in ascending order`).toEqual(sortMembers(arr));
      return arr;
    };

    const checkAll = (when: string): void => {
      for (const i of range(replicas)) {
        const present = new Set(read(i, when));
        for (const v of present) expect(members.includes(v), `${when}, replica ${i}: ${String(v)} never added`).toBe(true);
        for (const m of members) {
          const integ = adds.filter((a) => a.m === m && integrated(i, a));
          for (const a of integ) {
            expect((received[i] as Set<number>).has(a.seq), `${when}, replica ${i}: add ${a.seq} integrated unreceived`).toBe(true);
          }
          if (present.has(m)) {
            expect(integ.length, `${when}, replica ${i}: ${String(m)} present with no integrated add`).toBeGreaterThan(0);
          }
          if (integ.some((a) => a.observedBy.length === 0)) {
            expect(present.has(m), `${when}, replica ${i}: ${String(m)} has an unremoved add but is absent`).toBe(true);
          }
        }
      }
    };

    for (const [k, step] of steps.entries()) {
      const when = `step ${k}`;
      if (step.kind === 'deliver') {
        const seqs = picked(step, r.log.length);
        for (const to of step.to) {
          r.deliver(to, seqs);
          for (const s of seqs) (received[to] as Set<number>).add(s);
        }
      } else {
        const doc = docAt(step.at);
        const client = clientOf(step.at);
        const member = pool[step.member] as SetMember;
        const m = normMember(member);
        const before = r.log.length;
        if (step.kind === 'add') {
          const clock = clockOf(doc, client);
          const sawRemoves = new Set(
            removes.flatMap((rm, ri) => (clockOf(doc, rm.client) >= rm.end ? [ri] : [])),
          );
          setPolicy.ops.add(target(doc), r.ctx(step.at), member);
          expect(r.log.length - before, `${when}: add records exactly one update`).toBe(1);
          expect(clockOf(doc, client), `${when}: add is one struct`).toBe(clock + 1);
          adds.push({ seq: before, by: step.at, client, clock, m, observedBy: [], sawRemoves });
          (received[step.at] as Set<number>).add(before);
          expect(read(step.at, when).includes(m), `${when}: added member is present on its replica`).toBe(true);
        } else {
          const wasPresent = read(step.at, when).includes(m);
          const observed = adds.flatMap((a, ai) => (a.m === m && integrated(step.at, a) ? [ai] : []));
          setPolicy.ops.remove(target(doc), r.ctx(step.at), member);
          const wrote = r.log.length - before;
          expect(wrote, `${when}: remove of a ${wasPresent ? 'present' : 'absent'} member`).toBe(wasPresent ? 1 : 0);
          if (wrote === 1) {
            (received[step.at] as Set<number>).add(before);
            coverage.effectiveRemoves++;
          }
          const ri = removes.length;
          removes.push({ by: step.at, client, end: clockOf(doc, client), m, observed });
          for (const ai of observed) (adds[ai] as AddEvent).observedBy.push(ri);
          expect(read(step.at, when).includes(m), `${when}: removed member is absent on its replica`).toBe(false);
        }
      }
      checkAll(when);
    }

    // Heal: every replica receives the whole log in its own order, with duplicates.
    for (const i of range(replicas)) {
      const order = finalOrder(r.log.length, final[i] as FinalPlan);
      r.deliver(i, order);
      for (const s of order) (received[i] as Set<number>).add(s);
    }

    // Every struct is integrated everywhere, so the state vectors agree.
    const sv0 = Y.encodeStateVector(docAt(0));
    for (const i of range(replicas)) expect(Y.encodeStateVector(docAt(i)), `final, replica ${i} state vector`).toEqual(sv0);
    checkAll('final');

    const expected = sortMembers(new Set(adds.filter((a) => a.observedBy.length === 0).map((a) => a.m)));
    const finals = range(replicas).map((i) => read(i, 'final'));
    for (const [i, v] of finals.entries()) {
      expect(v, `final, replica ${i} vs add-wins observed-remove model`).toEqual(expected);
    }

    // Add wins: an add concurrent with a remove of its member (neither observed
    // the other) that no remove observed leaves the member on every replica.
    for (const [ai, a] of adds.entries()) {
      if (a.observedBy.length > 0) continue;
      const concurrent = removes.some((rm, ri) => rm.m === a.m && !rm.observed.includes(ai) && !a.sawRemoves.has(ri));
      if (!concurrent) continue;
      coverage.concurrentAddWins++;
      for (const [i, v] of finals.entries()) {
        expect(v.includes(a.m), `final, replica ${i}: concurrent add of ${String(a.m)} lost to a remove`).toBe(true);
      }
    }
  } finally {
    r.destroy();
  }
}

// Feature: kit-local-first-sync, Property 9: Set matches an add-wins observed-remove model
describe('Property 9: Set matches an add-wins observed-remove model', () => {
  it('a string set ends equal to the add-wins observed-remove model on every replica', () => {
    // **Validates: Requirements 3.5, 3.6**
    const coverage: SetCoverage = { concurrentAddWins: 0, effectiveRemoves: 0 };
    fc.assert(
      fc.property(setScenarioArb(stringPoolArb), (s) => checkSetScenario('string', s, coverage)),
      { seed: 0x2026_104c, numRuns: 200 },
    );
    expect(coverage.concurrentAddWins, 'too few concurrent add and remove pairs generated').toBeGreaterThanOrEqual(100);
    expect(coverage.effectiveRemoves, 'too few removes took effect').toBeGreaterThanOrEqual(100);
  }, 120_000);

  it('a number set ends equal to the model on every replica, with 0 and -0 as one member', () => {
    // **Validates: Requirements 3.5, 3.6**
    const coverage: SetCoverage = { concurrentAddWins: 0, effectiveRemoves: 0 };
    fc.assert(
      fc.property(setScenarioArb(numberPoolArb), (s) => checkSetScenario('number', s, coverage)),
      { seed: 0x2026_104d, numRuns: 200 },
    );
    expect(coverage.concurrentAddWins, 'too few concurrent add and remove pairs generated').toBeGreaterThanOrEqual(100);
    expect(coverage.effectiveRemoves, 'too few removes took effect').toBeGreaterThanOrEqual(100);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Property 10
//
// The text Field `notes` is a root field: its characters live in the root
// type `rv:text:notes` and its `rev` under the key `notes` in the root map
// `rv:rev`.
//
// Character identity. Every inserted character is fresh within a run: the
// n-th character inserted is U+4E00 + n (CJK ideographs, one UTF-16 unit
// each, never a surrogate; a run inserts at most MAX_STEPS * 4 of them). So a
// character names its author, its op and its offset, and the test tracks
// characters by value without reading Yjs internals.
//
// Model. `author` maps every inserted character to the replica that inserted
// it. `deleted` holds every character some replica removed: the characters at
// the deleted positions of that replica's local text when the op ran. The
// merged text must hold exactly the inserted characters not in `deleted`.
//
// Order. Yjs never reorders items it has integrated: a later insert only goes
// between existing items, and every replica ends with the same item list. So
// two surviving characters that some replica once showed in some order keep
// that order in the merged text; the test checks this against a snapshot of
// every replica after every step. Author order (Req 3.7) is the case where
// both characters come from one replica R. "The order R inserted them" means
// the left-to-right order R itself gave them in its own text: a character R
// inserts before one of its earlier characters stays before it. The check:
// for each replica R, the final text restricted to R's surviving characters
// equals R's own text just before the heal restricted to the same characters.
// Every surviving character of R is in that text, as R inserted it and nobody
// deleted it.
//
// replace(s) is modelled exactly. The new text is the old one with the span
// [from, to) swapped for k fresh characters. As every character is unique,
// replace's common prefix is exactly `from` and its common suffix exactly
// `length - to` (fresh characters match nothing, and with k = 0 the two
// characters around the span differ), so it deletes exactly the span and
// inserts the fresh characters at `from`.

const TEXT_FIELD = 'notes';
const FIRST_CHAR = 0x4e00;

type TextOpStep =
  | { readonly kind: 'insert'; readonly at: number; readonly pos: number; readonly len: number }
  | { readonly kind: 'delete'; readonly at: number; readonly pos: number; readonly len: number }
  | { readonly kind: 'replace'; readonly at: number; readonly from: number; readonly span: number; readonly len: number };

interface TextScenario {
  readonly replicas: number;
  readonly steps: ReadonlyArray<TextOpStep | DeliverStep>;
  readonly final: readonly FinalPlan[];
}

/** Mostly 1 to 4 characters, sometimes 0 (a no-op). Positions are raw naturals reduced against the text length at run time. */
const textLenArb: fc.Arbitrary<number> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(0) },
  { weight: 6, arbitrary: fc.integer({ min: 1, max: 4 }) },
);

const textScenarioArb: fc.Arbitrary<TextScenario> = fc.integer({ min: 2, max: 5 }).chain((replicas) => {
  const at = fc.integer({ min: 0, max: replicas - 1 });
  return fc.record({
    replicas: fc.constant(replicas),
    steps: fc.array(
      fc.oneof(
        { weight: 3, arbitrary: fc.record({ kind: fc.constant('insert' as const), at, pos: fc.nat(), len: textLenArb }) },
        { weight: 2, arbitrary: fc.record({ kind: fc.constant('delete' as const), at, pos: fc.nat(), len: textLenArb }) },
        {
          weight: 1,
          arbitrary: fc.record({
            kind: fc.constant('replace' as const),
            at,
            from: fc.nat(),
            span: fc.nat(),
            len: fc.integer({ min: 0, max: 3 }),
          }),
        },
        { weight: 3, arbitrary: deliverStepArb(replicas) },
      ),
      { maxLength: MAX_STEPS, size: 'medium' },
    ),
    final: fc.array(finalPlanArb, { minLength: replicas, maxLength: replicas }),
  });
});

/** Counts across runs, so the test can show the interesting cases were generated. */
interface TextCoverage {
  /** Characters deleted by a replica other than their author. */
  remoteDeletes: number;
  /** Replace calls that changed the text. */
  replaces: number;
  /** Runs whose merged text holds surviving characters from two or more replicas. */
  mixedAuthors: number;
}

function checkTextScenario({ replicas, steps, final }: TextScenario, coverage: TextCoverage): void {
  const spec = f.text() as TextSpec;
  const textOf = (doc: Y.Doc): Y.Text => doc.getText(`rv:text:${TEXT_FIELD}`);
  const revOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('rv:rev');
  const target = (doc: Y.Doc): FieldTarget<TextSpec, TextSlot> => ({
    field: TEXT_FIELD,
    spec,
    slot: { text: textOf(doc), rev: { parent: revOf(doc), key: TEXT_FIELD } },
  });
  const r = createReplicas(replicas);
  try {
    const docAt = (i: number): Y.Doc => r.docs[i] as Y.Doc;
    const read = (i: number, when: string): string => {
      const res = textPolicy.read(textOf(docAt(i)), spec);
      if (!res.ok) throw new Error(`${when}, replica ${i}: text field read as malformed`);
      return res.value;
    };

    let nextChar = FIRST_CHAR;
    const fresh = (n: number): string => {
      let s = '';
      for (let k = 0; k < n; k++) s += String.fromCharCode(nextChar++);
      return s;
    };

    const author = new Map<string, number>();
    const deleted = new Set<string>();
    const deletedBy: Array<Set<string>> = range(replicas).map(() => new Set());
    const snapshots = new Set<string>();

    // Every replica: no character twice, every character was inserted, and
    // none that this replica deleted itself (local deletes are permanent).
    const checkAll = (when: string): void => {
      for (const i of range(replicas)) {
        const s = read(i, when);
        expect(new Set(s).size, `${when}, replica ${i}: a character appears twice`).toBe(s.length);
        for (const ch of s) {
          expect(author.has(ch), `${when}, replica ${i}: character never inserted`).toBe(true);
          expect((deletedBy[i] as Set<string>).has(ch), `${when}, replica ${i}: its own delete came back`).toBe(false);
        }
        snapshots.add(s);
      }
    };

    const runOp = (step: TextOpStep, when: string): void => {
      const doc = docAt(step.at);
      const ctx = r.ctx(step.at);
      const prev = read(step.at, when);
      const len = prev.length;
      let inserted = '';
      let removed = '';
      let next: string;
      let call: () => void;
      if (step.kind === 'insert') {
        const pos = step.pos % (len + 1);
        const s = fresh(step.len);
        inserted = s;
        next = prev.slice(0, pos) + s + prev.slice(pos);
        call = () => textPolicy.ops.insert(target(doc), ctx, pos, s);
      } else if (step.kind === 'delete') {
        const pos = len === 0 ? 0 : step.pos % len;
        const n = Math.min(step.len, len - pos);
        removed = prev.slice(pos, pos + n);
        next = prev.slice(0, pos) + prev.slice(pos + n);
        call = () => textPolicy.ops.delete(target(doc), ctx, pos, n);
      } else {
        const from = step.from % (len + 1);
        const to = from + (step.span % (len - from + 1));
        inserted = fresh(step.len);
        removed = prev.slice(from, to);
        const s = prev.slice(0, from) + inserted + prev.slice(to);
        next = s;
        call = () => textPolicy.ops.replace(target(doc), ctx, s);
      }

      const client = doc.clientID;
      const clockBefore = clockOf(doc, client);
      const revBefore = revOf(doc).get(TEXT_FIELD);
      const logBefore = r.log.length;
      call();
      const changed = inserted !== '' || removed !== '';

      expect(r.log.length - logBefore, `${when}: ${step.kind} records ${changed ? 'one update' : 'nothing'}`).toBe(
        changed ? 1 : 0,
      );
      // Each inserted UTF-16 unit is one clock tick; a delete adds one more for `rev`.
      expect(clockOf(doc, client) - clockBefore, `${when}: ${step.kind} clock advance`).toBe(
        inserted.length + (removed !== '' ? 1 : 0),
      );
      const revAfter = revOf(doc).get(TEXT_FIELD);
      if (removed !== '') {
        expect(typeof revAfter, `${when}: rev after a delete`).toBe('string');
        expect(revAfter, `${when}: a delete writes a new rev`).not.toBe(revBefore);
      } else {
        expect(revAfter, `${when}: an op with no delete leaves rev alone`).toBe(revBefore);
      }
      expect(read(step.at, when), `${when}: local text after ${step.kind}`).toBe(next);

      for (const ch of inserted) author.set(ch, step.at);
      for (const ch of removed) {
        deleted.add(ch);
        (deletedBy[step.at] as Set<string>).add(ch);
        if (author.get(ch) !== step.at) coverage.remoteDeletes++;
      }
      if (step.kind === 'replace' && changed) coverage.replaces++;
    };

    checkAll('start');
    for (const [k, step] of steps.entries()) {
      const when = `step ${k}`;
      if (step.kind === 'deliver') {
        const seqs = picked(step, r.log.length);
        for (const to of step.to) r.deliver(to, seqs);
      } else {
        runOp(step, when);
      }
      checkAll(when);
    }

    const beforeHeal = range(replicas).map((i) => read(i, 'before heal'));

    // Heal: every replica receives the whole log in its own order, with duplicates.
    for (const i of range(replicas)) r.deliver(i, finalOrder(r.log.length, final[i] as FinalPlan));

    const sv0 = Y.encodeStateVector(docAt(0));
    for (const i of range(replicas)) expect(Y.encodeStateVector(docAt(i)), `final, replica ${i} state vector`).toEqual(sv0);
    checkAll('final');

    const finals = range(replicas).map((i) => read(i, 'final'));
    for (const [i, v] of finals.entries()) expect(v, `final, replica ${i} differs from replica 0`).toBe(finals[0]);
    const out = [...(finals[0] as string)];

    // Exactly the inserted characters that no replica deleted, each once.
    const survivors = [...author.keys()].filter((ch) => !deleted.has(ch));
    expect([...out].sort(), 'final characters vs inserted minus deleted').toEqual([...survivors].sort());

    // Author order: each replica's surviving characters keep its own order.
    for (const i of range(replicas)) {
      const mine = (ch: string): boolean => author.get(ch) === i && !deleted.has(ch);
      expect(out.filter(mine).join(''), `final, replica ${i}: its characters out of its own order`).toBe(
        [...(beforeHeal[i] as string)].filter(mine).join(''),
      );
    }

    // Any surviving characters a replica once showed together keep that order.
    for (const snap of snapshots) {
      const kept = new Set([...snap].filter((ch) => !deleted.has(ch)));
      expect(out.filter((ch) => kept.has(ch)).join(''), 'final reorders characters a replica had shown').toBe(
        [...snap].filter((ch) => kept.has(ch)).join(''),
      );
    }

    if (new Set(survivors.map((ch) => author.get(ch))).size >= 2) coverage.mixedAuthors++;
  } finally {
    r.destroy();
  }
}

// Feature: kit-local-first-sync, Property 10: Text keeps every surviving character in author order
describe('Property 10: Text keeps every surviving character in author order', () => {
  it('concurrent inserts, deletes and replaces merge to every undeleted character, in each author’s order, on every replica', () => {
    // **Validates: Requirements 3.7**
    const coverage: TextCoverage = { remoteDeletes: 0, replaces: 0, mixedAuthors: 0 };
    fc.assert(
      fc.property(textScenarioArb, (s) => checkTextScenario(s, coverage)),
      { seed: 0x2026_104e, numRuns: 200 },
    );
    expect(coverage.remoteDeletes, 'too few characters deleted by another replica').toBeGreaterThanOrEqual(100);
    expect(coverage.replaces, 'too few replaces changed the text').toBeGreaterThanOrEqual(100);
    expect(coverage.mixedAuthors, 'too few runs merged characters from two replicas').toBeGreaterThanOrEqual(50);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Property 11
//
// The log Field `events` is a root field in the root type `rv:log:events`.
//
// Entry ids come from `r.ctx(i).uuid()`, which `test/replicas.ts` builds as
// `device-<i>-uuid-<n>`. The replica index is part of the id, so ids never
// collide across replicas; the test still checks that every accepted id is new.
//
// Model. Every accepted append is one Yjs struct by its replica's client, at
// the clock read just before it (checked). As in Property 9, the state vector
// says exactly which appends a replica has integrated: append A is integrated
// on replica i iff `clockOf(docs[i], A.client) > A.clock`. Yjs holds back a
// struct whose earlier same-client structs or whose left neighbour is missing,
// and the state vector counts only integrated structs. So the ids a replica
// reads must be exactly its integrated appends, and one author's integrated
// appends are always a prefix of that author's appends.
//
// Order. An append goes to the end of its replica's local array, after the
// replica's own earlier entries, and Yjs never reorders integrated items. So
// each author's entries keep append order on every replica, and every
// snapshot any replica showed is a subsequence of the final shared sequence.
//
// Validation. Half the scenarios declare a `validate` that rejects top-level
// strings and throws on null (a throwing validate counts as a rejection). Rare
// non-JSON values (NaN, ±Infinity, undefined) are rejected by every log field.
// A rejected append must throw TypeError and record no update; as every read
// entry must match an accepted append by id, its value never appears.

const LOG_FIELD = 'events';

/** Rejects top-level strings and throws on null. */
const strictLogValidate = (v: unknown): v is JsonValue => {
  if (v === null) throw new Error('null is not a log value here');
  return typeof v !== 'string';
};

/** Independent of `logPolicy`: whether an append of `v` must be rejected. */
const logRejects = (strict: boolean, v: unknown): boolean =>
  v === undefined ||
  (typeof v === 'number' && !Number.isFinite(v)) ||
  (strict && (v === null || typeof v === 'string'));

interface AppendStep {
  readonly kind: 'append';
  readonly at: number;
  /** Usually JSON; sometimes a non-JSON value that every log field rejects. */
  readonly v: unknown;
}

interface LogScenario {
  readonly replicas: number;
  readonly strict: boolean;
  readonly steps: ReadonlyArray<AppendStep | DeliverStep>;
  readonly final: readonly FinalPlan[];
}

const logValueArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 12, arbitrary: fc.jsonValue({ maxDepth: 2 }) },
  { weight: 1, arbitrary: fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined) },
);

const logScenarioArb: fc.Arbitrary<LogScenario> = fc.integer({ min: 2, max: 5 }).chain((replicas) =>
  fc.record({
    replicas: fc.constant(replicas),
    strict: fc.boolean(),
    steps: fc.array(
      fc.oneof(
        {
          weight: 3,
          arbitrary: fc.record({
            kind: fc.constant('append' as const),
            at: fc.integer({ min: 0, max: replicas - 1 }),
            v: logValueArb,
          }),
        },
        { weight: 2, arbitrary: deliverStepArb(replicas) },
      ),
      { maxLength: MAX_STEPS, size: 'medium' },
    ),
    final: fc.array(finalPlanArb, { minLength: replicas, maxLength: replicas }),
  }),
);

/** Counts across runs, so the test can show the interesting cases were generated. */
interface LogCoverage {
  /** Appends rejected before any transaction. */
  rejected: number;
  /** Checks where a replica had received an append's update but Yjs had not integrated it yet. */
  heldBack: number;
  /** Runs whose final sequence holds entries from two or more replicas. */
  mixedAuthors: number;
  /** Runs whose final sequence interleaves authors (some author's entries are not contiguous). */
  interleaved: number;
}

function checkLogScenario({ replicas, strict, steps, final }: LogScenario, coverage: LogCoverage): void {
  const spec = (strict ? f.log(strictLogValidate) : f.log()) as LogSpec;
  const slotOf = (doc: Y.Doc): Y.Array<unknown> => doc.getArray(`rv:log:${LOG_FIELD}`);
  const target = (doc: Y.Doc): FieldTarget<LogSpec> => ({ field: LOG_FIELD, spec, slot: slotOf(doc) });
  const r = createReplicas(replicas);
  try {
    const docAt = (i: number): Y.Doc => r.docs[i] as Y.Doc;

    interface AppendEvent {
      readonly seq: number;
      readonly by: number;
      readonly client: number;
      readonly clock: number;
      readonly entry: LogEntry;
    }
    const appends: AppendEvent[] = [];
    const byId = new Map<string, AppendEvent>();
    const received: Array<Set<number>> = range(replicas).map(() => new Set());
    const snapshots = new Map<string, readonly string[]>();

    const read = (i: number, when: string): readonly LogEntry[] => {
      const res = logPolicy.read(slotOf(docAt(i)), spec);
      if (!res.ok) throw new Error(`${when}, replica ${i}: log field read as malformed`);
      expect(Object.isFrozen(res.value), `${when}, replica ${i}: read is not frozen`).toBe(true);
      return res.value;
    };

    const integrated = (i: number, a: AppendEvent): boolean => clockOf(docAt(i), a.client) > a.clock;

    /** Every replica: no duplicate ids, only accepted entries, exactly the integrated ones, each author in append order. */
    const checkAll = (when: string): void => {
      for (const i of range(replicas)) {
        const entries = read(i, when);
        const ids = entries.map((e) => e.id);
        expect(new Set(ids).size, `${when}, replica ${i}: an entry appears twice`).toBe(ids.length);
        for (const e of entries) {
          const a = byId.get(e.id);
          if (a === undefined) throw new Error(`${when}, replica ${i}: entry ${e.id} was never appended`);
          expect(e.by, `${when}, replica ${i}: entry ${e.id} author`).toBe(a.entry.by);
          expect(e.at, `${when}, replica ${i}: entry ${e.id} time`).toBe(a.entry.at);
          expect(jsonEqual(e.value, a.entry.value), `${when}, replica ${i}: entry ${e.id} value`).toBe(true);
        }
        const integ = appends.filter((a) => integrated(i, a));
        for (const a of integ) {
          expect((received[i] as Set<number>).has(a.seq), `${when}, replica ${i}: append ${a.seq} integrated unreceived`).toBe(true);
        }
        coverage.heldBack += appends.filter((a) => (received[i] as Set<number>).has(a.seq) && !integrated(i, a)).length;
        expect([...ids].sort(), `${when}, replica ${i}: entries vs integrated appends`).toEqual(
          integ.map((a) => a.entry.id).sort(),
        );
        // Each author's entries here are that author's first appends, in append order.
        for (const author of range(replicas)) {
          const mine = appends.filter((a) => a.by === author);
          const shown = ids.filter((id) => byId.get(id)?.by === author);
          expect(shown, `${when}, replica ${i}: author ${author}'s entries out of append order`).toEqual(
            mine.slice(0, shown.length).map((a) => a.entry.id),
          );
        }
        snapshots.set(ids.join('\n'), ids);
      }
    };

    const append = (step: AppendStep, when: string): void => {
      const doc = docAt(step.at);
      const ctx = r.ctx(step.at);
      const client = doc.clientID;
      const clock = clockOf(doc, client);
      const before = r.log.length;
      const lengthBefore = read(step.at, when).length;
      if (logRejects(strict, step.v)) {
        expect(() => logPolicy.ops.append(target(doc), ctx, step.v as JsonValue), `${when}: rejected append`).toThrow(
          TypeError,
        );
        expect(r.log.length - before, `${when}: a rejected append records nothing`).toBe(0);
        expect(clockOf(doc, client), `${when}: a rejected append writes no struct`).toBe(clock);
        expect(read(step.at, when).length, `${when}: a rejected append adds no entry`).toBe(lengthBefore);
        coverage.rejected++;
        return;
      }
      logPolicy.ops.append(target(doc), ctx, step.v as JsonValue);
      expect(r.log.length - before, `${when}: an append records exactly one update`).toBe(1);
      expect(clockOf(doc, client), `${when}: an append is one struct`).toBe(clock + 1);
      const local = read(step.at, when);
      expect(local.length, `${when}: an append adds one entry locally`).toBe(lengthBefore + 1);
      const entry = local.at(-1) as LogEntry;
      expect(byId.has(entry.id), `${when}: entry id ${entry.id} reused`).toBe(false);
      expect(entry.by, `${when}: entry author`).toBe(ctx.deviceId);
      expect(Number.isFinite(entry.at), `${when}: entry time`).toBe(true);
      expect(jsonEqual(entry.value, step.v), `${when}: entry value`).toBe(true);
      const ev: AppendEvent = { seq: before, by: step.at, client, clock, entry };
      appends.push(ev);
      byId.set(entry.id, ev);
      (received[step.at] as Set<number>).add(before);
    };

    checkAll('start');
    for (const [k, step] of steps.entries()) {
      const when = `step ${k}`;
      if (step.kind === 'append') {
        append(step, when);
      } else {
        const seqs = picked(step, r.log.length);
        for (const to of step.to) {
          r.deliver(to, seqs);
          for (const s of seqs) (received[to] as Set<number>).add(s);
        }
      }
      checkAll(when);
    }

    // Heal: every replica receives the whole log in its own order, with duplicates.
    for (const i of range(replicas)) {
      const order = finalOrder(r.log.length, final[i] as FinalPlan);
      r.deliver(i, order);
      for (const s of order) (received[i] as Set<number>).add(s);
    }

    const sv0 = Y.encodeStateVector(docAt(0));
    for (const i of range(replicas)) expect(Y.encodeStateVector(docAt(i)), `final, replica ${i} state vector`).toEqual(sv0);
    checkAll('final');

    // One shared sequence on every replica, entry by entry.
    const finals = range(replicas).map((i) => read(i, 'final'));
    const first = finals[0] as readonly LogEntry[];
    for (const [i, seq] of finals.entries()) {
      expect(seq.length, `final, replica ${i} length vs replica 0`).toBe(first.length);
      for (const [k, e] of seq.entries()) {
        const o = first[k] as LogEntry;
        expect([e.id, e.at, e.by], `final, replica ${i} entry ${k} vs replica 0`).toEqual([o.id, o.at, o.by]);
        expect(jsonEqual(e.value, o.value), `final, replica ${i} entry ${k} value vs replica 0`).toBe(true);
      }
    }

    // Every accepted entry exactly once, each author's entries in append order.
    const out = first.map((e) => e.id);
    expect([...out].sort(), 'final entries vs accepted appends').toEqual(appends.map((a) => a.entry.id).sort());
    for (const author of range(replicas)) {
      expect(
        out.filter((id) => byId.get(id)?.by === author),
        `final, author ${author}'s entries out of append order`,
      ).toEqual(appends.filter((a) => a.by === author).map((a) => a.entry.id));
    }

    // Never reordered: every earlier snapshot is a subsequence of the final sequence.
    for (const snap of snapshots.values()) {
      const held = new Set(snap);
      expect(out.filter((id) => held.has(id)), 'final reorders entries a replica had shown').toEqual(snap);
    }

    const authors = out.map((id) => byId.get(id)?.by);
    if (new Set(authors).size >= 2) coverage.mixedAuthors++;
    const runs = authors.filter((a, k) => k === 0 || authors[k - 1] !== a).length;
    if (runs > new Set(authors).size) coverage.interleaved++;
  } finally {
    r.destroy();
  }
}

/** `true` only when `A` and `B` are the same type. */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

// Feature: kit-local-first-sync, Property 11: Logs are append-only, exactly once, in a shared order
describe('Property 11: Logs are append-only, exactly once, in a shared order', () => {
  it('appends delivered in any order with duplicates end as one shared sequence holding each entry once, in each author’s order', () => {
    // **Validates: Requirements 3.8**
    const coverage: LogCoverage = { rejected: 0, heldBack: 0, mixedAuthors: 0, interleaved: 0 };
    fc.assert(
      fc.property(logScenarioArb, (s) => checkLogScenario(s, coverage)),
      { seed: 0x2026_104f, numRuns: 200 },
    );
    expect(coverage.rejected, 'too few rejected appends generated').toBeGreaterThanOrEqual(100);
    expect(coverage.heldBack, 'too few appends held back by Yjs for a missing dependency').toBeGreaterThanOrEqual(100);
    expect(coverage.mixedAuthors, 'too few runs merged entries from two replicas').toBeGreaterThanOrEqual(100);
    expect(coverage.interleaved, 'too few runs interleaved authors').toBeGreaterThanOrEqual(50);
  }, 120_000);

  it('the log policy offers append and no other operation', () => {
    // **Validates: Requirements 3.8**
    // Type level: `pnpm typecheck` fails if `LogOps` gains or loses an operation.
    const onlyAppend: Exact<keyof typeof logPolicy.ops, 'append'> = true;
    expect(onlyAppend).toBe(true);
    // @ts-expect-error a log has no remove operation
    expect(logPolicy.ops.remove).toBeUndefined();
    // Runtime: the frozen ops object holds `append` and nothing else.
    expect(Object.keys(logPolicy.ops)).toEqual(['append']);
    expect(Object.isFrozen(logPolicy.ops)).toBe(true);
    expect(Object.isFrozen(logPolicy)).toBe(true);
  });
});
