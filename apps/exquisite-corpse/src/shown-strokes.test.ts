import { describe, expect, it } from 'vitest';
import { claimant, claimValue, entry, stroke } from './creature-fixtures.test-util';
import { hiddenClaimantStrokes, shownStrokes } from './shown-strokes';

const s = stroke([
  [0, 0, 0.5],
  [10, 10, 0.5],
]);
const a1 = entry('dev-a', s, 'a1');
const b1 = entry('dev-b', s, 'b1');
const n1 = entry('dev-n', s, 'n1');
const a2 = entry('dev-a', s, 'a2');
const log = [a1, b1, n1, a2];

describe('shownStrokes', () => {
  it('returns every entry in read order when there is no artist', () => {
    expect(shownStrokes(log, null)).toEqual(log);
  });

  it("returns only the artist's entries in read order", () => {
    expect(shownStrokes(log, 'dev-a')).toEqual([a1, a2]);
    expect(shownStrokes(log, 'dev-z')).toEqual([]);
  });
});

describe('hiddenClaimantStrokes', () => {
  it('is 0 with no conflict', () => {
    expect(hiddenClaimantStrokes(log, null)).toBe(0);
  });

  it("counts only non-winning claimants' entries, not a non-claimant's", () => {
    const { conflict } = claimValue([claimant('dev-a', 1), claimant('dev-b', 2)]);
    expect(conflict?.winner.deviceId).toBe('dev-a');
    expect(hiddenClaimantStrokes(log, conflict)).toBe(1); // b1 only; n1 never claimed
  });
});
