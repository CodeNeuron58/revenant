import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { FieldValues, LogEntry } from '@revenant/kit';
import type { StrokeValue } from './corpse.doc';
import {
  creature,
  creatureInputArb,
  deviceArb,
  type CreatureInput,
  type PartInput,
} from './creature-fixtures.test-util';
import {
  buildScreen,
  displayTitle,
  isRevealed,
  normalizeTitle,
  playView,
  type CorpseSchema,
  type CreatureValues,
} from './creature-model';
import { extractNeckStrip } from './neck-strip';
import { PARTS, partAbove, type Part } from './parts';

// Fixed seeds so any failure replays (testing steering). One distinct seed per property.
const P4 = { seed: 0x71e4a0, numRuns: 300 } as const;
const P8 = { seed: 0x8c0a7d, numRuns: 200 } as const;
const P9 = { seed: 0x9e3ea1, numRuns: 200 } as const;

// ---------------------------------------------------------------------------
// Expected values, computed independently of creature-model.ts

function winnerOf(p: PartInput): string | null {
  const claims = [...(p.claims ?? [])].sort((a, b) =>
    a.at !== b.at ? a.at - b.at : a.deviceId !== b.deviceId ? (a.deviceId < b.deviceId ? -1 : 1) : a.claimId < b.claimId ? -1 : 1,
  );
  return claims[0]?.deviceId ?? null;
}

function shownOf(p: PartInput): StrokeValue[] {
  const w = winnerOf(p);
  const entries: readonly LogEntry<StrokeValue>[] = p.entries ?? [];
  return entries.filter((e) => w === null || e.by === w).map((e) => e.value);
}

function partOf(input: CreatureInput, part: Part): PartInput {
  return input[part] ?? {};
}

function hasFunction(v: unknown): boolean {
  if (typeof v === 'function') return true;
  if (typeof v !== 'object' || v === null) return false;
  return Object.values(v).some(hasFunction);
}

// ---------------------------------------------------------------------------

const TRICKY = [' ', '\t', '\n', '\u00a0', '\u2003', '\u3000', '\ufeff', '😀', '𝔸', 'a', 'Z', 'é'];
const rawTitleArb = fc.oneof(
  fc.constantFrom('', '   ', '\t\n\u3000', '😀'.repeat(61), ' ' + 'x'.repeat(59) + ' y '),
  fc
    .array(fc.oneof(fc.constantFrom(...TRICKY), fc.string({ unit: 'binary', maxLength: 3 })), { maxLength: 90 })
    .map((parts) => parts.join('')),
);

describe('Feature: exquisite-corpse, Property 4: Title normalisation', () => {
  // **Validates: Requirements 4.2**
  it('trims, caps at 60 code points, and is idempotent', () => {
    fc.assert(
      fc.property(rawTitleArb, (raw) => {
        const out = normalizeTitle(raw);
        const trimmed = raw.trim();
        expect({
          trimmed: out === out.trim(),
          short: Array.from(out).length <= 60,
          idempotent: normalizeTitle(out) === out,
          keepsShort: Array.from(trimmed).length > 60 || out === trimmed,
        }).toEqual({ trimmed: true, short: true, idempotent: true, keepsShort: true });
      }),
      P4,
    );
  });
});

describe('Feature: exquisite-corpse, Property 8: Status and controls follow the claim and done rules', () => {
  // **Validates: Requirements 4.3, 5.1, 7.1, 7.3, 7.6**
  it('derives status, canClaim, canDraw and canDone from claims and done flags only', () => {
    fc.assert(
      fc.property(creatureInputArb, deviceArb, (input, local) => {
        const view = playView('cid', creature(input), local);
        const artists = Object.fromEntries(PARTS.map((p) => [p, winnerOf(partOf(input, p))])) as Record<Part, string | null>;
        const expected = PARTS.map((part) => {
          const p = partOf(input, part);
          const done = p.done === true;
          const artist = artists[part];
          const shown = shownOf(p);
          const ownsAnother = PARTS.some((q) => q !== part && artists[q] === local);
          const canDraw = artist === local && !done;
          return {
            part,
            status: done ? 'done' : artist === null ? 'free' : shown.length > 0 ? 'in-progress' : 'claimed',
            canClaim: artist === null && !done && !ownsAnother,
            canDraw,
            canDone: canDraw && shown.length > 0,
          };
        });
        expect({
          parts: view.parts.map(({ part, status, canClaim, canDraw, canDone }) => ({ part, status, canClaim, canDraw, canDone })),
          noOperations: !hasFunction(view),
        }).toEqual({ parts: expected, noOperations: true });
      }),
      P8,
    );
  });
});

// Ids that share a 6-char prefix make equal fallback titles, so the id tie-break is exercised.
const idArb = fc.constantFrom('aaa111', 'aaa111-x', 'aaa111-y', 'Zeb000', 'bbb222', 'ccc333', 'é00000');
const creaturesArb = fc.uniqueArray(fc.tuple(idArb, creatureInputArb), {
  selector: ([id]) => id,
  minLength: 1,
  maxLength: 6,
});

function ordered(list: readonly { id: string; title: string }[]): boolean {
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1]!;
    const b = list[i]!;
    if (!(a.title < b.title || (a.title === b.title && a.id < b.id))) return false;
  }
  return true;
}

describe('Feature: exquisite-corpse, Property 9: Nothing is shown early, everything is shown at the Reveal', () => {
  // **Validates: Requirements 6.1, 6.2, 7.4, 7.5, 7.8, 8.5, 9.7**
  it('hides other Parts before the Reveal, shows all after it, and orders both lists with <', () => {
    fc.assert(
      fc.property(creaturesArb, deviceArb, (pairs, local) => {
        const creatures: Record<string, CreatureValues> = {};
        for (const [id, input] of pairs) creatures[id] = creature(input);
        const values = { creatures } as unknown as FieldValues<CorpseSchema>;
        const selected = pairs[0]![0];
        const screen = buildScreen(values, local, selected);

        const actual = pairs.map(([id]) => {
          const v = playView(id, creatures[id]!, local);
          return {
            revealed: isRevealed(creatures[id]!),
            parts: v.parts.map((p) => ({ strokes: p.strokes, neckStrip: p.neckStrip })),
            reveal: v.reveal,
          };
        });
        const expected = pairs.map(([, input]) => {
          const revealed = PARTS.every((p) => partOf(input, p).done === true);
          const parts = PARTS.map((part) => {
            const p = partOf(input, part);
            const own = winnerOf(p) === local;
            const above = partAbove(part);
            return {
              strokes: revealed || own ? shownOf(p) : null,
              neckStrip: !revealed && own && above !== null ? extractNeckStrip(shownOf(partOf(input, above))) : null,
            };
          });
          const reveal = revealed
            ? { head: shownOf(partOf(input, 'head')), torso: shownOf(partOf(input, 'torso')), legs: shownOf(partOf(input, 'legs')) }
            : null;
          return { revealed, parts, reveal };
        });

        const revealedIds = pairs.filter((_, i) => expected[i]!.revealed).map(([id]) => id).sort();
        const restIds = pairs.filter((_, i) => !expected[i]!.revealed).map(([id]) => id).sort();
        const titles = Object.fromEntries(pairs.map(([id, input]) => [id, displayTitle(id, input.title ?? '')]));

        expect({
          creatures: actual,
          galleryIds: screen.gallery.map((g) => g.id).sort(),
          inProgressIds: screen.inProgress.map((g) => g.id).sort(),
          titlesShown: [...screen.gallery, ...screen.inProgress].every((s) => s.title === titles[s.id]),
          galleryOrdered: ordered(screen.gallery),
          inProgressOrdered: ordered(screen.inProgress),
          galleryReveal: Object.fromEntries(screen.gallery.map((g) => [g.id, g.reveal])),
          playId: screen.play?.id ?? null,
        }).toEqual({
          creatures: expected,
          galleryIds: revealedIds,
          inProgressIds: restIds,
          titlesShown: true,
          galleryOrdered: true,
          inProgressOrdered: true,
          galleryReveal: Object.fromEntries(
            pairs.flatMap(([id], i) => (expected[i]!.revealed ? [[id, expected[i]!.reveal]] : [])),
          ),
          playId: selected,
        });
      }),
      P9,
    );
  });
});
