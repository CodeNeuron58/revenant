import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { claimsArb, claimValue, creature, deviceArb, entriesArb } from './creature-fixtures.test-util';
import { partView } from './creature-model';
import { hiddenClaimantStrokes, shownStrokes } from './shown-strokes';

// Fixed seed so any failure replays (testing steering).
const PARAMS = { seed: 0x5b0e51, numRuns: 200 } as const;

function isSubsequence<T>(sub: readonly T[], all: readonly T[]): boolean {
  let i = 0;
  for (const x of all) if (i < sub.length && sub[i] === x) i++;
  return i === sub.length;
}

describe('Feature: exquisite-corpse, Property 5: Shown_Strokes and the Conflict_Card partition a Stroke_Log', () => {
  // **Validates: Requirements 4.6, 5.4, 5.5, 5.6, 5.8**
  it('shows the winner only, counts the losing claimants, and lists every claimant once', () => {
    fc.assert(
      fc.property(entriesArb, claimsArb, deviceArb, (entries, claims, local) => {
        const { winner, conflict } = claimValue(claims, 'headArtist');
        const artist = winner?.deviceId ?? null;
        const shown = shownStrokes(entries, artist);

        const losers = new Set(
          (conflict?.claimants ?? []).map((c) => c.deviceId).filter((d) => d !== conflict?.winner.deviceId),
        );
        const card = partView(creature({ head: { entries, claims } }), 'head', local).conflict;

        expect({
          subsequence: isSubsequence(shown, entries),
          shown,
          hidden: hiddenClaimantStrokes(entries, conflict),
          card:
            card === null
              ? null
              : { claimants: card.claimants.map((c) => [c.id, c.won]), hiddenCount: card.hiddenCount },
        }).toEqual({
          subsequence: true,
          shown: artist === null ? entries : entries.filter((e) => e.by === artist),
          hidden: entries.filter((e) => losers.has(e.by)).length,
          card:
            conflict === null
              ? null
              : {
                  claimants: conflict.claimants.map((c) => [c.deviceId, c.claimId === conflict.winner.claimId]),
                  hiddenCount: entries.filter((e) => losers.has(e.by)).length,
                },
        });
      }),
      PARAMS,
    );
  });
});
