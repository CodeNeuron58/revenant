import { closeDoc, openDoc, type Claimant } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { campDoc } from './camp.doc';
import { conflictCard } from './claims';
import { SEED_NEED_IDS, SEED_UPDATE } from './seed';

// Fixed seed so any failure replays (testing steering).
const P11 = { seed: 0x5ca1e0b, numRuns: 100 } as const;

// Note on Device_Ids: Node has no `localStorage`, so every `openDoc` in this
// process shares one session Device_Id, and the public OpenOptions
// (`roomId`, `serverUrl`) cannot change that. Concurrent claims are still
// distinct claimants because each claim gets a fresh `claimId`; the winner
// is then decided by `at`, then Device_Id, then `claimId`.

const scenario = fc.integer({ min: 2, max: 5 }).chain((replicas) =>
  fc.record({
    replicas: fc.constant(replicas),
    needId: fc.constantFrom(...SEED_NEED_IDS),
    // Byte deliveries in generated order; a pair may repeat, and `twice`
    // delivers the same bytes again, so replicas see duplicates.
    deliveries: fc.array(
      fc.tuple(fc.nat({ max: replicas - 1 }), fc.nat({ max: replicas - 1 }), fc.boolean()),
      { maxLength: 20 },
    ),
  }),
);

const ids = (cs: readonly Claimant[]): string[] => cs.map((c) => c.claimId).sort();

describe('Feature: lantern, Property 11: Claims converge to one winner and one claimant set', () => {
  /** **Validates: Requirements 6.9** */
  it('every Camp_Doc shows the same winner and the same claimants after any exchange order', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ replicas, needId, deliveries }) => {
        const docs = Array.from({ length: replicas }, () => openDoc(campDoc, { roomId: 'camp-test' }));
        try {
          await Promise.all(docs.map((d) => d.ready));

          // Isolated: seed, then claim once on each doc before any exchange.
          const made: Claimant[] = [];
          for (const d of docs) {
            d.channel.applyUpdate(SEED_UPDATE);
            const courier = d.collection('needs').get(needId)?.fields.courier;
            expect(courier).toBeDefined();
            const result = courier?.claim();
            expect(result?.ok).toBe(true);
            if (result?.ok) made.push(result.claimant);
          }

          // Full-state bytes after the claims, delivered in generated order, some twice.
          const full = docs.map((d) => d.channel.exportUpdates());
          for (const [from, to, twice] of deliveries) {
            const bytes = full[from];
            const target = docs[to];
            if (bytes === undefined || target === undefined || from === to) continue;
            target.channel.applyUpdate(bytes);
            if (twice) target.channel.applyUpdate(bytes);
          }
          // Then every pair, so all replicas hold the same updates.
          for (const b of docs) for (const a of docs) if (a !== b) b.channel.applyUpdate(a.channel.exportUpdates(b.channel.stateSummary()));
          for (const d of docs) for (const bytes of full) d.channel.applyUpdate(bytes);

          const claims = docs.map((d) => d.values().needs[needId]?.courier);
          const first = claims[0];
          expect(first?.winner).not.toBeNull();
          for (const c of claims) {
            expect(c?.winner).toEqual(first?.winner);
            const conflict = c?.conflict ?? null;
            expect(conflict).not.toBeNull();
            expect(ids(conflict?.claimants ?? [])).toEqual(ids(made));
            expect(conflict?.claimants).toEqual(first?.conflict?.claimants);
            expect(conflictCard(conflict, (id) => id, String)).not.toBeNull();
          }
        } finally {
          await Promise.all(docs.map((d) => closeDoc(d)));
        }
      }),
      P11,
    );
  }, 30_000);
});
