import type { LogEntry } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveDisplayName } from './volunteers';

// Fixed seed so any failure replays (testing steering).
const P9 = { seed: 0x5ca1e09, numRuns: 200 } as const;

const devices = ['dev-a', 'dev-b', 'dev-c', 'xy'] as const;

// Few distinct `at` values so ties are common; unique ids, as the kit's log guarantees.
const logArb = fc
  .uniqueArray(
    fc.record({
      id: fc.string({ minLength: 1, maxLength: 4 }),
      at: fc.integer({ min: 0, max: 3 }),
      by: fc.constantFrom(...devices),
      name: fc.string({ minLength: 1, maxLength: 10 }),
    }),
    { selector: (r) => r.id, maxLength: 12 },
  )
  .map((rows) => rows.map(({ id, at, by, name }) => ({ id, at, by, value: { name } }) as LogEntry));

/** Reference: sort a copy by (at, id) descending under `<`, take the first. */
function expected(log: readonly LogEntry[], deviceId: string): string {
  const mine = log.filter((x) => x.by === deviceId);
  mine.sort((x, y) => (x.at !== y.at ? y.at - x.at : x.id < y.id ? 1 : x.id > y.id ? -1 : 0));
  const top = mine[0];
  return top === undefined ? 'Volunteer ' + deviceId.slice(0, 4) : (top.value as { name: string }).name;
}

describe('Feature: lantern, Property 9: Display-name resolution is order-independent', () => {
  /** **Validates: Requirements 5.3, 5.4, 5.5** */
  it('returns the latest (at, then id) name or the fallback, for any entry order', () => {
    fc.assert(
      fc.property(
        logArb.chain((log) => fc.tuple(fc.constant(log), fc.shuffledSubarray(log, { minLength: log.length }))),
        fc.constantFrom(...devices, 'nobody-here'),
        ([log, shuffled], deviceId) => {
          const snapshot = JSON.stringify(log);
          const name = resolveDisplayName(log, deviceId);
          expect(name).toBe(expected(log, deviceId));
          expect(resolveDisplayName(shuffled, deviceId)).toBe(name);
          expect(JSON.stringify(log)).toBe(snapshot);
        },
      ),
      P9,
    );
  });
});
