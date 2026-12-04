import { closeDoc, openDoc } from '@revenant/kit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { appendStroke, claimPart, markDone, startCreature } from './actions';
import { corpseDoc, isStrokeValue, type Point, type StrokeValue } from './corpse.doc';
import type { CorpseRevenantDoc } from './creature-model';
import { PART_FIELDS, PARTS, type Part } from './parts';

// Fixed seeds so failures replay (testing steering).
const P10 = { seed: 0xc1a10, numRuns: 100 } as const;
const P11 = { seed: 0x5710e, numRuns: 100 } as const;
const P12 = { seed: 0xd0e12, numRuns: 100 } as const;

// Node has no localStorage, so every openDoc here shares one Device_Id. Separate
// claims still get separate claimIds, so they are still distinct claimants.

type Delivery = [from: number, to: number, twice: boolean];

const deliveries = (n: number) =>
  fc.array(fc.tuple(fc.nat({ max: n - 1 }), fc.nat({ max: n - 1 }), fc.boolean()), { maxLength: 16 });

/** Opens n replicas, creates one Creature on the first, and gives its bytes to every other replica. */
async function openShared(n: number, roomId: string): Promise<{ docs: CorpseRevenantDoc[]; id: string }> {
  const docs = Array.from({ length: n }, () => openDoc(corpseDoc, { roomId }));
  await Promise.all(docs.map((d) => d.ready));
  const [creator, ...others] = docs;
  if (creator === undefined) throw new Error('no replicas');
  const id = startCreature(creator);
  if (id === null) throw new Error('startCreature failed');
  const created = creator.channel.exportUpdates();
  for (const d of others) d.channel.applyUpdate(created);
  return { docs, id };
}

/** Delivers the given bytes in generated order (some twice), skipping self-deliveries. */
function deliver(docs: CorpseRevenantDoc[], bytesOf: (from: number) => Uint8Array, plan: readonly Delivery[], after?: () => void): void {
  for (const [from, to, twice] of plan) {
    const target = docs[to];
    if (target === undefined || from === to) continue;
    const bytes = bytesOf(from);
    target.channel.applyUpdate(bytes);
    if (twice) target.channel.applyUpdate(bytes); // same bytes again, never a second edit
    after?.();
  }
}

/** Every pair exchanges what the other lacks. */
function exchangeAll(docs: CorpseRevenantDoc[]): void {
  for (const b of docs) for (const a of docs) if (a !== b) b.channel.applyUpdate(a.channel.exportUpdates(b.channel.stateSummary()));
}

const closeAll = (docs: CorpseRevenantDoc[]) => Promise.all(docs.map((d) => closeDoc(d)));

describe('Feature: exquisite-corpse, Property 10: Part claims converge', () => {
  /** **Validates: Requirements 4.7** */
  it('every replica shows the same Part_Artist and the same conflict record naming every claim', async () => {
    const scenario = fc.integer({ min: 2, max: 5 }).chain((n) =>
      fc.record({ n: fc.constant(n), part: fc.constantFrom(...PARTS), plan: deliveries(n) }),
    );
    await fc.assert(
      fc.asyncProperty(scenario, async ({ n, part, plan }) => {
        let docs: CorpseRevenantDoc[] = [];
        try {
          const shared = await openShared(n, 'corpse-p10');
          docs = shared.docs;
          const { id } = shared;
          const field = PART_FIELDS[part].artist;

          // Isolated: each replica claims once; its own winner is the claim it just made.
          const made: string[] = [];
          for (const d of docs) {
            if (claimPart(d, id, part).kind !== 'claimed') continue;
            const mine = d.values().creatures[id]?.[field].winner;
            if (mine) made.push(mine.claimId);
          }

          const full = docs.map((d) => d.channel.exportUpdates());
          deliver(docs, (from) => full[from] ?? new Uint8Array(), plan);
          exchangeAll(docs);

          const claims = docs.map((d) => d.values().creatures[id]?.[field]);
          const first = claims[0];
          const claimantIds = (first?.conflict?.claimants ?? []).map((c) => c.claimId).sort();
          expect({
            claimed: made.length,
            winnerSet: first?.winner != null,
            allSame: claims.every((c) => JSON.stringify(c) === JSON.stringify(first)),
            claimantIds,
          }).toEqual({ claimed: n, winnerSet: true, allSame: true, claimantIds: [...made].sort() });
        } finally {
          await closeAll(docs);
        }
      }),
      P10,
    );
  }, 30_000);
});

// Small guard-accepted strokes. Integer coordinates avoid -0 and keep JSON round-trips exact.
const point: fc.Arbitrary<Point> = fc.tuple(
  fc.integer({ min: 0, max: 1000 }),
  fc.integer({ min: 0, max: 600 }),
  fc.integer({ min: 0, max: 100 }).map((p) => p / 100),
);
const stroke: fc.Arbitrary<StrokeValue> = fc.record({
  points: fc.array(point, { minLength: 2, maxLength: 4 }),
  size: fc.integer({ min: 2, max: 32 }),
});

describe('Feature: exquisite-corpse, Property 11: Stroke_Logs converge with each stroke once', () => {
  /** **Validates: Requirements 5.7** */
  it('every replica holds the same Stroke_Log and each appended stroke appears exactly once', async () => {
    const scenario = fc.integer({ min: 2, max: 4 }).chain((n) =>
      fc.record({
        n: fc.constant(n),
        part: fc.constantFrom(...PARTS),
        strokes: fc.uniqueArray(fc.tuple(stroke, fc.nat({ max: n - 1 })), {
          minLength: 1,
          maxLength: 8,
          selector: ([s]) => JSON.stringify(s),
        }),
        plan: deliveries(n),
      }),
    );
    await fc.assert(
      fc.asyncProperty(scenario, async ({ n, part, strokes, plan }) => {
        let docs: CorpseRevenantDoc[] = [];
        try {
          const shared = await openShared(n, 'corpse-p11');
          docs = shared.docs;
          const { id } = shared;
          const field = PART_FIELDS[part].strokes;

          // Isolated: each stroke is appended once, on its owning replica.
          let accepted = 0;
          for (const [s, owner] of strokes) {
            const d = docs[owner];
            if (d !== undefined && isStrokeValue(s) && appendStroke(d, id, part, s)) accepted++;
          }

          const full = docs.map((d) => d.channel.exportUpdates());
          deliver(docs, (from) => full[from] ?? new Uint8Array(), plan);
          exchangeAll(docs);

          const logs = docs.map((d) => d.values().creatures[id]?.[field] ?? []);
          const first = logs[0] ?? [];
          const key = (v: unknown) => JSON.stringify(v);
          expect({
            accepted,
            allSame: logs.every((l) => key(l) === key(first)),
            values: first.map((e) => key(e.value)).sort(),
          }).toEqual({
            accepted: strokes.length,
            allSame: true,
            values: strokes.map(([s]) => key(s)).sort(),
          });
        } finally {
          await closeAll(docs);
        }
      }),
      P11,
    );
  }, 30_000);
});

describe('Feature: exquisite-corpse, Property 12: Done_Flags never fall back', () => {
  /** **Validates: Requirements 7.7** */
  it('a Done_Flag is true exactly when a raise was seen, and never returns to false', async () => {
    const scenario = fc.integer({ min: 2, max: 4 }).chain((n) =>
      fc.record({
        n: fc.constant(n),
        raises: fc.array(fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()), { minLength: n, maxLength: n }),
        plan: deliveries(n),
      }),
    );
    await fc.assert(
      fc.asyncProperty(scenario, async ({ n, raises, plan }) => {
        let docs: CorpseRevenantDoc[] = [];
        try {
          const shared = await openShared(n, 'corpse-p12');
          docs = shared.docs;
          const { id } = shared;
          const flags = () => docs.map((d) => PARTS.map((p) => d.values().creatures[id]?.[PART_FIELDS[p].done] === true));

          // Isolated: at most one raise(true) per replica and Part.
          docs.forEach((d, i) => PARTS.forEach((p: Part, j) => raises[i]?.[j] && markDone(d, id, p)));
          const isolatedOk = flags().every((row, i) => row.every((f, j) => f === (raises[i]?.[j] === true)));

          // Deliveries export the sender's current state; check monotonicity after every step.
          let seen = flags();
          let monotone = true;
          deliver(
            docs,
            (from) => docs[from]?.channel.exportUpdates() ?? new Uint8Array(),
            plan,
            () => {
              const now = flags();
              if (seen.some((row, i) => row.some((f, j) => f && now[i]?.[j] !== true))) monotone = false;
              seen = now;
            },
          );
          exchangeAll(docs);
          const end = flags();
          if (seen.some((row, i) => row.some((f, j) => f && end[i]?.[j] !== true))) monotone = false;

          const anyRaised = PARTS.map((_, j) => raises.some((r) => r[j] === true));
          expect({
            isolatedOk,
            monotone,
            end,
          }).toEqual({ isolatedOk: true, monotone: true, end: docs.map(() => anyRaised) });
        } finally {
          await closeAll(docs);
        }
      }),
      P12,
    );
  }, 30_000);
});
