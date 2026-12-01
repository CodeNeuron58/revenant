// Smoke tests for the chaos harness (task 16.2). The per-policy property
// tests and the determinism property live in chaos.props.test.ts (16.3, 16.4).
import { describe, expect, it } from 'vitest';
import { CHAOS_POLICIES, runChaos, runChaosInternal, type ChaosOptions } from './chaos';

// A run takes well under 2 s alone; the margin covers a loaded full-suite run.
describe('runChaos', { timeout: 60_000 }, () => {
  it.each([
    { seed: 1, replicas: 2, operations: 20 },
    { seed: 7, replicas: 4, operations: 200 },
  ])('converges for seed $seed, $replicas replicas x $operations operations', async (opts) => {
    const result = await runChaos(opts);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result).toMatchObject({ ...opts, policies: CHAOS_POLICIES });
  });

  it('converges for 8 replicas x 500 operations and injects every fault type', { timeout: 60_000 }, async () => {
    const result = await runChaos({ seed: 20261031, replicas: 8, operations: 500 });
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.faults.partitions).toBeGreaterThan(0);
    expect(result.faults.reorders).toBeGreaterThan(0);
    expect(result.faults.duplicates).toBeGreaterThan(0);
    expect(result.faults.reconnects).toBeGreaterThan(0);
    expect(result.trace.at(-1)).toMatch(/^final .*settled=true$/);
  });

  it('edits only the requested policy', async () => {
    const result = await runChaos({ seed: 3, replicas: 3, operations: 100, policies: ['counter'] });
    expect(result.failures).toEqual([]);
    expect(result.policies).toEqual(['counter']);
    const ops = result.trace.filter((s) => s.startsWith('op '));
    expect(ops.some((s) => s.split(' ')[2] === 'counter')).toBe(true);
    for (const s of ops) expect(['counter', 'create']).toContain(s.split(' ')[2]);
  });

  it('validates its options', async () => {
    const ok: ChaosOptions = { seed: 1, replicas: 2, operations: 1 };
    await expect(runChaos({ ...ok, seed: 1.5 })).rejects.toThrow(TypeError);
    await expect(runChaos({ ...ok, replicas: 1 })).rejects.toThrow(RangeError);
    await expect(runChaos({ ...ok, replicas: 9 })).rejects.toThrow(RangeError);
    await expect(runChaos({ ...ok, operations: 0 })).rejects.toThrow(RangeError);
    await expect(runChaos({ ...ok, operations: 501 })).rejects.toThrow(RangeError);
    await expect(runChaos({ ...ok, policies: [] })).rejects.toThrow(RangeError);
    await expect(runChaos({ ...ok, policies: ['nope' as never] })).rejects.toThrow(RangeError);
  });

  it('fails with readable messages when an invalid frame reaches the server and a replica', async () => {
    const result = await runChaosInternal({ seed: 1, replicas: 2, operations: 20 }, { injectInvalidFrame: true });
    expect(result.passed).toBe(false);
    expect(result.failures).toContain('server dropped 1 invalid messages');
    expect(result.failures.some((f) => f.startsWith('replica 0 reported rejected-remote-update'))).toBe(true);
  });
});
