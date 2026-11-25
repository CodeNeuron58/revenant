// Property tests for the merge policies in `policies.ts`. Every `fc.assert`
// passes a fixed seed so a failure replays with the same inputs.
//
// Fields use the root layout from the design (`rv:f:<field>` for counter,
// max, set and claim), on raw Y.Docs from `test/replicas.ts`. Each property
// gets its own `describe` block below the shared helpers.

import fc from 'fast-check';
import type * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { createReplicas } from '../test/replicas';
import { f, type CounterSpec } from './define-doc';
import { counterPolicy, type FieldTarget } from './policies';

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
