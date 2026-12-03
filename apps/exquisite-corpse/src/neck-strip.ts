// Strip_Extractor (design.md, "src/neck-strip.ts"; Req 6.3, 6.5, 6.6).

import { PART_HEIGHT } from './corpse.doc';
import type { Point } from './corpse.doc';

/** The band is NECK_TOP <= y <= PART_HEIGHT (540..600). */
export const NECK_TOP = 540;
export const NECK_HEIGHT = 60;

/** Input: a Part_Above stroke (a guard-accepted StrokeValue fits this). */
export interface StripStroke {
  readonly points: readonly Point[];
  readonly size: number;
}

/** Output: one maximal run of consecutive in-band points, y shifted into 0..60. */
export interface StripRun {
  points: Point[];
  size: number;
}

function inBand(y: number): boolean {
  return y >= NECK_TOP && y <= PART_HEIGHT;
}

/**
 * Keeps only band points, split into maximal runs of consecutive in-band
 * points, each translated by y - 540. Never interpolates: a point above the
 * band contributes nothing. A run may hold one point.
 */
export function extractNeckStrip(strokes: readonly StripStroke[]): StripRun[] {
  const runs: StripRun[] = [];
  for (const stroke of strokes) {
    let current: StripRun | null = null;
    for (const [x, y, pressure] of stroke.points) {
      if (!inBand(y)) {
        current = null;
        continue;
      }
      if (current === null) {
        current = { points: [], size: stroke.size };
        runs.push(current);
      }
      current.points.push([x, y - NECK_TOP, pressure]);
    }
  }
  return runs;
}
