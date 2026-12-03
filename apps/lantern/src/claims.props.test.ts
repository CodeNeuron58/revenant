import type { Claimant, ConflictRecord } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { conflictCard } from './claims';

// Fixed seed so any failure replays (testing steering).
const P10 = { seed: 0x5ca1e0a, numRuns: 200 } as const;

const claimantArb: fc.Arbitrary<Claimant> = fc.record({
  claimId: fc.uuid(),
  deviceId: fc.string({ minLength: 1, maxLength: 8 }),
  at: fc.integer({ min: 0, max: 2_000_000_000_000 }),
});

// Claimants in arbitrary (not re-sorted) order; the card must keep that order.
const conflictArb: fc.Arbitrary<ConflictRecord | null> = fc.option(
  fc
    .array(claimantArb, { minLength: 2, maxLength: 6 })
    .map((claimants): ConflictRecord => ({ field: 'needs/n/courier', winner: claimants[0] as Claimant, claimants })),
  { freq: 5 },
);

const resolve = (id: string): string => `name<${id}>`;
const formatTime = (at: number): string => `time<${at}>`;

describe('Feature: lantern, Property 10: Conflict_Card lists every claimant in record order with the winner marked', () => {
  /** **Validates: Requirements 6.6** */
  it('follows record order, marks claimants[0], and is null without a conflict', () => {
    fc.assert(
      fc.property(conflictArb, (conflict) => {
        const card = conflictCard(conflict, resolve, formatTime);
        if (conflict === null) {
          expect(card).toBeNull();
          return;
        }
        expect(card).not.toBeNull();
        if (card === null) return;
        expect(card.claimants.map((r) => r.claimId)).toEqual(conflict.claimants.map((c) => c.claimId));
        card.claimants.forEach((row, i) => {
          const c = conflict.claimants[i] as Claimant;
          expect(row.name).toBe(resolve(c.deviceId));
          expect(row.time).toBe(formatTime(c.at));
          expect(row.isWinner).toBe(i === 0);
        });
        const winnerName = resolve((conflict.claimants[0] as Claimant).deviceId);
        expect(card.winnerName).toBe(winnerName);
        expect(card.text).toContain(winnerName);
      }),
      P10,
    );
  });
});
