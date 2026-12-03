// Corpse_Schema and Stroke_Guard (design.md, "src/corpse.doc.ts"; Req 1.1-1.4, 3.1-3.3, 3.6).

import { defineDoc, f } from '@revenant/kit';
import type { JsonValue } from '@revenant/kit';

/** One captured point on a Part_Canvas: x in [0, 1000], y in [0, 600], pressure in [0, 1]. */
export type Point = [x: number, y: number, pressure: number];

/** One stroke log entry. A type alias (not an interface) so it fits the kit's JsonValue. */
export type StrokeValue = { points: Point[]; size: number };

// Compile-time check: StrokeValue must be assignable to the kit's JsonValue,
// because `f.log` requires `T extends JsonValue`. If this line stops compiling,
// switch to the StoredStroke fallback described in design.md.
type Assert<T extends true> = T;
export type StrokeValueFitsJson = Assert<StrokeValue extends JsonValue ? true : false>;

export const PART_WIDTH = 1000;
export const PART_HEIGHT = 600;
export const MIN_POINTS = 2;
export const MAX_POINTS = 1000;
export const MIN_SIZE = 2;
export const MAX_SIZE = 32;

function inRange(n: unknown, max: number): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max;
}

function isPoint(p: unknown): boolean {
  if (!Array.isArray(p) || p.length !== 3) return false;
  return inRange(p[0], PART_WIDTH) && inRange(p[1], PART_HEIGHT) && inRange(p[2], 1);
}

/**
 * Stroke_Guard. True only for a plain object (prototype `Object.prototype` or
 * `null`) whose `points` holds 2 to 1000 valid points and whose `size` is an
 * integer from 2 to 32. Extra keys on the stroke object are allowed (design.md).
 * Reads only through typeof, Array.isArray, Object.getPrototypeOf and indexed
 * access on values already checked, so it never throws.
 */
export function isStrokeValue(v: unknown): v is StrokeValue {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return false;
  const rec = v as { readonly points?: unknown; readonly size?: unknown };
  const size = rec.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < MIN_SIZE || size > MAX_SIZE) return false;
  const points = rec.points;
  if (!Array.isArray(points) || points.length < MIN_POINTS || points.length > MAX_POINTS) return false;
  for (let i = 0; i < points.length; i++) {
    if (!isPoint(points[i])) return false;
  }
  return true;
}

export const corpseDoc = defineDoc({
  name: 'corpse',
  collections: {
    creatures: {
      fields: {
        title: f.lww(''), // lww on purpose: a low-risk label
        headStrokes: f.log(isStrokeValue),
        headDone: f.max(false),
        headArtist: f.claim(),
        torsoStrokes: f.log(isStrokeValue),
        torsoDone: f.max(false),
        torsoArtist: f.claim(),
        legsStrokes: f.log(isStrokeValue),
        legsDone: f.max(false),
        legsArtist: f.claim(),
      },
    },
  },
});
export type CorpseDoc = typeof corpseDoc;
