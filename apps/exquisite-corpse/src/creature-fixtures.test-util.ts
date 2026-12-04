// Synthetic Corpse values for model tests. Every real doc in one Node process
// shares one Device_Id, so tests build values by hand instead of opening docs.

import fc from 'fast-check';
import type { Claimant, ConflictRecord, LogEntry } from '@revenant/kit';
import type { Point, StrokeValue } from './corpse.doc';
import type { CreatureValues } from './creature-model';
import { PART_FIELDS, PARTS, type Part } from './parts';

export const DEVICE_POOL = ['dev-aaaaaa1', 'dev-bbbbbb2', 'dev-cccccc3', 'dev-dddddd4'] as const;

export interface ClaimState {
  readonly winner: Claimant | null;
  readonly conflict: ConflictRecord | null;
}

export interface PartInput {
  readonly entries?: readonly LogEntry<StrokeValue>[];
  readonly done?: boolean;
  /** Claims in any order; sorted like the kit (earlier `at`, then Device_Id, then claimId). */
  readonly claims?: readonly Claimant[];
}

export type CreatureInput = { readonly title?: string } & { readonly [P in Part]?: PartInput };

let nextId = 0;

export function stroke(points: Point[], size = 8): StrokeValue {
  return { points, size };
}

export function entry(by: string, value: StrokeValue, id = `e-${nextId++}`, at = 0): LogEntry<StrokeValue> {
  return { id, at, by, value };
}

export function claimant(deviceId: string, at = 0, claimId = `c-${deviceId}-${at}`): Claimant {
  return { claimId, deviceId, at };
}

function order(a: Claimant, b: Claimant): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.deviceId !== b.deviceId) return a.deviceId < b.deviceId ? -1 : 1;
  if (a.claimId !== b.claimId) return a.claimId < b.claimId ? -1 : 1;
  return 0;
}

/** The read value of a claim Field over `claims`, shaped like the kit's. */
export function claimValue(claims: readonly Claimant[], field = 'artist'): ClaimState {
  const sorted = [...claims].sort(order);
  const winner = sorted[0] ?? null;
  if (winner === null) return { winner: null, conflict: null };
  return { winner, conflict: sorted.length > 1 ? { field, winner, claimants: sorted } : null };
}

export function creature(input: CreatureInput = {}): CreatureValues {
  const out: Record<string, unknown> = { title: input.title ?? '' };
  for (const p of PARTS) {
    const part = input[p] ?? {};
    out[PART_FIELDS[p].strokes] = part.entries ?? [];
    out[PART_FIELDS[p].done] = part.done ?? false;
    out[PART_FIELDS[p].artist] = claimValue(part.claims ?? [], PART_FIELDS[p].artist);
  }
  return out as unknown as CreatureValues;
}

// ---------------------------------------------------------------------------
// fast-check generators

export const deviceArb = fc.constantFrom(...DEVICE_POOL);

const pointArb: fc.Arbitrary<Point> = fc.tuple(
  fc.integer({ min: 0, max: 1000 }),
  fc.oneof(fc.integer({ min: 0, max: 600 }), fc.integer({ min: 540, max: 600 })),
  fc.constantFrom(0, 0.5, 1),
);

export const strokeArb: fc.Arbitrary<StrokeValue> = fc.record({
  points: fc.array(pointArb, { minLength: 2, maxLength: 5 }),
  size: fc.integer({ min: 2, max: 32 }),
});

/** A log with unique entry ids and `by` drawn from the pool. */
export const entriesArb: fc.Arbitrary<LogEntry<StrokeValue>[]> = fc
  .array(fc.tuple(deviceArb, strokeArb), { maxLength: 8 })
  .map((pairs) => pairs.map(([by, value], i) => ({ id: `e${i}`, at: i, by, value })));

/** 0 to 3 claims with distinct claimIds from pool devices. */
export const claimsArb: fc.Arbitrary<Claimant[]> = fc
  .array(fc.tuple(deviceArb, fc.integer({ min: 0, max: 3 })), { maxLength: 3 })
  .map((pairs) => pairs.map(([deviceId, at], i) => ({ claimId: `k${i}`, deviceId, at })));

export const partInputArb: fc.Arbitrary<PartInput> = fc.record({
  entries: entriesArb,
  // Biased toward true so revealed creatures (all three done) show up often.
  done: fc.oneof({ weight: 2, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
  claims: claimsArb,
});

export const titleArb = fc.constantFrom('', '', 'Zebra', 'apple', 'Émile', 'eel', 'Same', 'Same', 'Untitled creature c');

export const creatureInputArb: fc.Arbitrary<CreatureInput> = fc.record({
  title: titleArb,
  head: partInputArb,
  torso: partInputArb,
  legs: partInputArb,
});
