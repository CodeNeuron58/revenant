// Chaos regression table (Req 9.6). Each row replays one seed through
// `runChaos` and asserts the replicas converged. Runs under `pnpm test --run`.
//
// How to add a row: copy `seed`, `replicas`, `operations` and `policies` from
// a failing `runChaos` report (the chaos property test, Night Watch or
// revenant-mcp), add a `note` with the date and the issue or run it came
// from, then fix the bug until the row passes. Never delete a row.
//
// No failing seed has been found yet, so the table starts with baseline rows.
import { describe, expect, it } from 'vitest';
import type { PolicyName } from '../src/define-doc';
import { runChaos, type ChaosOptions, type ChaosResult } from './chaos';

interface Regression {
  readonly seed: number;
  readonly replicas: number;
  readonly operations: number;
  /** Omitted means all seven policies. */
  readonly policies?: readonly PolicyName[];
  readonly note: string;
}

const REGRESSIONS: readonly Regression[] = [
  { seed: 20261031, replicas: 8, operations: 500, note: 'baseline, all policies' },
  { seed: 20261031, replicas: 8, operations: 500, policies: ['claim'], note: 'baseline, claim only' },
];

function describeFailure(opts: ChaosOptions, result: ChaosResult): string {
  const shown = result.failures.slice(0, 5).join('\n  ');
  const more = result.failures.length > 5 ? `\n  ... and ${result.failures.length - 5} more` : '';
  return (
    `runChaos(${JSON.stringify(opts)}) failed ` +
    `(seed=${result.seed}, replicas=${result.replicas}, operations=${result.operations}, policy=${result.policies.join(',')}):\n  ` +
    shown +
    more
  );
}

describe('chaos regressions (Req 9.6)', () => {
  it.each(REGRESSIONS)('seed $seed ($note)', { timeout: 60_000 }, async (row) => {
    const opts: ChaosOptions = {
      seed: row.seed,
      replicas: row.replicas,
      operations: row.operations,
      ...(row.policies ? { policies: row.policies } : {}),
    };
    const result = await runChaos(opts);
    expect(result.passed, describeFailure(opts, result)).toBe(true);
  });
});
