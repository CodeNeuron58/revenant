// Per-policy chaos property tests (task 16.3; Req 9.4, 9.5, 9.7, 9.8).
//
// Each property drives `runChaos` with one policy edited (`policies: [p]`) and
// asserts `passed`. `runChaos` itself checks, after every partition heals and
// every queued frame is delivered:
// - Property 6: identical `values()` and `conflicts()` on every Replica.
// - Property 7: every `counter` field equals default + the oracle's sum of increments.
// - Property 8: every `max` field equals the greatest of default and the oracle's raises.
// - Property 12: every `claim` field's winner is the oracle minimum under
//   `compareClaims`, with a Conflict_Record naming every claimant when there
//   are two or more claims, and none when there is one.
// - Property 19: Unsent_Count is 0 on every SimServer-connected Replica.
// Which run exercises which property: all seven runs exercise 6 and 19; the
// counter run exercises 7, the max run 8, and the claim run 12.
//
// Faults come from the harness: partitions, reorders, duplicates, reconnects.
// Coverage floors below make sure the generated runs actually hit each fault
// type (and, for claim, a Conflict_Record), at about half the counts measured
// with these seeds.
//
// Sizes: runs draw 2-8 Replicas and 1-MAX_OPS operations, plus fixed examples
// at 8 Replicas x 500 operations so the full scale runs every time. Measured
// on the dev machine (avg of 3 seeds, one policy): 150 ops took 30-135 ms,
// 500 ops took 130-820 ms. With MAX_OPS = 150 the whole file (7 x 103 runs)
// took about 36 s alone, roughly 5 s per policy.
//
// On failure the thrown message holds seed, replicas, operations, policy and
// the first failures; fast-check adds its own seed, path and shrunk
// counterexample, so `runChaos(<options>)` replays it (Req 9.5).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PolicyName } from '../src/define-doc';
import { CHAOS_POLICIES, runChaos, type ChaosOptions, type ChaosResult } from './chaos';

/** Generated cases per policy (Req 9.4). fast-check counts `examples` inside `numRuns`, so they are added on top. */
const NUM_RUNS = 100;
const MAX_OPS = 150;
const FULL_SCALE_SEEDS = [20261031, 7, 424242] as const;
const TOTAL_RUNS = NUM_RUNS + FULL_SCALE_SEEDS.length;

const SEEDS: Readonly<Record<PolicyName, number>> = {
  lww: 0x5eed_0001,
  counter: 0x5eed_0002,
  max: 0x5eed_0003,
  set: 0x5eed_0004,
  text: 0x5eed_0005,
  log: 0x5eed_0006,
  claim: 0x5eed_0007,
};

const TAGS: Readonly<Record<PolicyName, string>> = {
  lww: 'Properties 6, 19',
  counter: 'Properties 6, 7, 19',
  max: 'Properties 6, 8, 19',
  set: 'Properties 6, 19',
  text: 'Properties 6, 19',
  log: 'Properties 6, 19',
  claim: 'Properties 6, 12, 19',
};

interface Coverage {
  runs: number;
  partitions: number;
  duplicates: number;
  reorders: number;
  reconnects: number;
  conflicts: number;
}

// Runs (of 103) with at least one fault of each type, measured with the seeds
// above: partitions 77-87, duplicates 68-72, reorders 103, reconnects 75-83;
// claim runs ending with a Conflict_Record: 90. Floors are about half.
const FLOORS: Readonly<Omit<Coverage, 'runs' | 'conflicts'>> = {
  partitions: 38,
  duplicates: 34,
  reorders: 51,
  reconnects: 37,
};
const CLAIM_CONFLICT_FLOOR = 45;

/** True when some claim field got two or more successful claims, so the final state holds a Conflict_Record. */
function hadConflictRecord(result: ChaosResult): boolean {
  const ok = new Map<string, number>();
  for (const step of result.trace) {
    const parts = step.split(' ');
    if (parts[0] !== 'op' || parts[2] !== 'claim' || !/ ok@\d+$/.test(step)) continue;
    const path = parts[3] ?? '';
    const n = (ok.get(path) ?? 0) + 1;
    if (n >= 2) return true;
    ok.set(path, n);
  }
  return false;
}

function describeFailure(opts: ChaosOptions, result: ChaosResult): string {
  const shown = result.failures.slice(0, 5).join('\n  ');
  const more = result.failures.length > 5 ? `\n  ... and ${result.failures.length - 5} more` : '';
  return (
    `runChaos(${JSON.stringify(opts)}) failed ` +
    `(seed=${result.seed}, replicas=${result.replicas}, operations=${result.operations}, policy=${opts.policies?.join(',')}):\n  ` +
    shown +
    more
  );
}

describe('runChaos per policy', () => {
  // Feature: kit-local-first-sync, Property 6 under chaos (all seven policies)
  // Feature: kit-local-first-sync, Property 7 under chaos (counter)
  // Feature: kit-local-first-sync, Property 8 under chaos (max)
  // Feature: kit-local-first-sync, Property 12 under chaos (claim)
  // Feature: kit-local-first-sync, Property 19 under chaos (all seven policies)
  // **Validates: Requirements 9.4, 9.5, 9.7, 9.8**
  it.each(CHAOS_POLICIES.map((policy) => ({ policy, tag: TAGS[policy] })))(
    '$policy converges under chaos ($tag)',
    { timeout: 120_000 },
    async ({ policy }) => {
      const cov: Coverage = { runs: 0, partitions: 0, duplicates: 0, reorders: 0, reconnects: 0, conflicts: 0 };
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            seed: fc.integer({ min: 0, max: 0x7fff_ffff }),
            replicas: fc.integer({ min: 2, max: 8 }),
            operations: fc.integer({ min: 1, max: MAX_OPS }),
          }),
          async (gen) => {
            const opts: ChaosOptions = { ...gen, policies: [policy] };
            const result = await runChaos(opts);
            cov.runs += 1;
            if (result.faults.partitions > 0) cov.partitions += 1;
            if (result.faults.duplicates > 0) cov.duplicates += 1;
            if (result.faults.reorders > 0) cov.reorders += 1;
            if (result.faults.reconnects > 0) cov.reconnects += 1;
            if (policy === 'claim' && hadConflictRecord(result)) cov.conflicts += 1;
            if (!result.passed) throw new Error(describeFailure(opts, result));
          },
        ),
        {
          seed: SEEDS[policy],
          numRuns: TOTAL_RUNS,
          examples: FULL_SCALE_SEEDS.map((seed): [ChaosOptions] => [{ seed, replicas: 8, operations: 500 }]),
        },
      );
      expect(cov.runs).toBeGreaterThanOrEqual(TOTAL_RUNS);
      expect(cov.partitions).toBeGreaterThanOrEqual(FLOORS.partitions);
      expect(cov.duplicates).toBeGreaterThanOrEqual(FLOORS.duplicates);
      expect(cov.reorders).toBeGreaterThanOrEqual(FLOORS.reorders);
      expect(cov.reconnects).toBeGreaterThanOrEqual(FLOORS.reconnects);
      if (policy === 'claim') expect(cov.conflicts).toBeGreaterThanOrEqual(CLAIM_CONFLICT_FLOOR);
    },
  );
});

// Property 25 (task 16.4; Req 9.2, 9.3): same options give the same run.
//
// Generator: any safe integer seed (negatives and 0 included; `validate()`
// accepts every safe integer), 2-8 Replicas, operations weighted 4:1 between
// 1-60 and 1-500 so most runs stay small, and `policies` either omitted (all
// seven) or a random non-empty subset. Plus fixed examples at 8 Replicas x
// 500 operations; fast-check counts them inside `numRuns`, so they are added.
//
// Isolation: `runChaos` is async (it awaits each doc open), so both runs with
// the same options and the seed + 1 run start together under `Promise.all` and
// interleave at those awaits. Equal results then also show no shared module
// state between runs.
//
// Seed matters: for runs with at least SEED_SENSITIVE_MIN_OPS operations, the
// seed + 1 run must differ in its trace on at least SEED_DIFF_FLOOR of them
// (tiny runs could coincide, so it is not required on every run). Measured
// with 102 cases (at a 9:1 weighting): 87 eligible, all 87 differed.
const DET_SEED = 0x5eed_0019;
/**
 * 50, not 100: each case is three full runs, and 100 cases measured 79-85 s
 * alone on an idle dev machine (142 s under load), against about 5 s for each
 * per-policy property above. 50 cases measured 10.5 s.
 */
const DET_NUM_RUNS = 50;
const DET_FULL_SCALE: readonly ChaosOptions[] = [
  { seed: 20261031, replicas: 8, operations: 500 },
  { seed: -987654321, replicas: 8, operations: 500, policies: ['counter', 'claim', 'text'] },
];
const DET_TOTAL_RUNS = DET_NUM_RUNS + DET_FULL_SCALE.length;
const SEED_SENSITIVE_MIN_OPS = 5;
/** Fraction of eligible runs whose seed + 1 trace must differ. */
const SEED_DIFF_FLOOR = 0.9;

type DetInput = {
  seed: number;
  replicas: number;
  operations: number;
  policies: PolicyName[] | undefined;
};

function toOptions(input: DetInput): ChaosOptions {
  const { policies, ...rest } = input;
  return policies === undefined ? rest : { ...rest, policies };
}

function firstTraceDiff(a: readonly string[], b: readonly string[]): string {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) return `line ${i}: ${JSON.stringify(a[i])} vs ${JSON.stringify(b[i])}`;
  }
  return 'none';
}

describe('runChaos determinism', () => {
  // Feature: kit-local-first-sync, Property 25: The chaos harness is deterministic
  // **Validates: Requirements 9.2, 9.3**
  it('same options give equal traces, faults and results', { timeout: 180_000 }, async () => {
    let runs = 0;
    let eligible = 0;
    let differed = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          seed: fc.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER - 1 }),
          replicas: fc.integer({ min: 2, max: 8 }),
          operations: fc.oneof(
            { arbitrary: fc.integer({ min: 1, max: 60 }), weight: 4 },
            { arbitrary: fc.integer({ min: 1, max: 500 }), weight: 1 },
          ),
          policies: fc.option(fc.subarray([...CHAOS_POLICIES], { minLength: 1 }), { nil: undefined }),
        }),
        async (input) => {
          const opts = toOptions(input);
          const [a, b, other] = await Promise.all([
            runChaos(opts),
            runChaos(opts),
            runChaos({ ...opts, seed: opts.seed + 1 }),
          ]);
          runs += 1;
          const where = `runChaos(${JSON.stringify(opts)}) first trace diff: ${firstTraceDiff(a.trace, b.trace)}`;
          expect(a.seed, where).toBe(opts.seed);
          expect(b.seed, where).toBe(opts.seed);
          expect(a.trace, where).toEqual(b.trace);
          expect(a.faults, where).toEqual(b.faults);
          expect(a.failures, where).toEqual(b.failures);
          expect(a.passed, where).toBe(b.passed);
          expect(a, where).toEqual(b);
          if (opts.operations >= SEED_SENSITIVE_MIN_OPS) {
            eligible += 1;
            if (firstTraceDiff(a.trace, other.trace) !== 'none') differed += 1;
          }
        },
      ),
      {
        seed: DET_SEED,
        numRuns: DET_TOTAL_RUNS,
        examples: DET_FULL_SCALE.map((o): [DetInput] => [
          { seed: o.seed, replicas: o.replicas, operations: o.operations, policies: o.policies ? [...o.policies] : undefined },
        ]),
      },
    );
    expect(runs).toBeGreaterThanOrEqual(DET_TOTAL_RUNS);
    expect(eligible).toBeGreaterThan(0);
    expect(differed).toBeGreaterThanOrEqual(Math.ceil(eligible * SEED_DIFF_FLOOR));
  });
});
