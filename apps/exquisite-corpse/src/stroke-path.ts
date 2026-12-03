// perfect-freehand outline to SVG path (design.md, "src/stroke-path.ts"; Req 5.3).
//
// Checked against the installed perfect-freehand 1.2.3 types
// (dist/types/getStroke.d.ts, dist/types/types.d.ts):
//   getStroke(points: (number[] | {x, y, pressure?})[], options?: StrokeOptions): Vec2[]
//   StrokeOptions: size, thinning, smoothing, streamline, easing, simulatePressure, start, end, last

import { getStroke } from 'perfect-freehand';
import type { Point } from './corpse.doc';

/** simulatePressure is false because every point carries a recorded pressure. */
export const FREEHAND_OPTIONS = {
  thinning: 0.5,
  smoothing: 0.5,
  streamline: 0.5,
  simulatePressure: false,
  last: true,
} as const;

/** Anything with points and a size: a stored stroke or a Neck_Strip run. */
export interface PathSource {
  readonly points: readonly Point[];
  readonly size: number;
}

function num(n: number): string {
  return n.toFixed(2);
}

/**
 * Builds one closed quadratic SVG path from an outline polygon:
 * `M x0 y0 Q x0 y0 m0x m0y Q x1 y1 m1x m1y … Z`, where mi is the midpoint of
 * point i and point i + 1 (wrapping to point 0). Points with a non-finite
 * coordinate are skipped; if none remain the result is ''.
 */
export function outlineToPath(outline: readonly (readonly number[])[]): string {
  const pts: [number, number][] = [];
  for (const p of outline) {
    const x = p[0];
    const y = p[1];
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push([x, y]);
  }
  const first = pts[0];
  if (first === undefined) return '';
  const parts: string[] = [`M ${num(first[0])} ${num(first[1])}`];
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i] as [number, number];
    const [x1, y1] = pts[(i + 1) % pts.length] as [number, number];
    // Halve before adding so two huge finite numbers cannot overflow to Infinity.
    parts.push(`Q ${num(x0)} ${num(y0)} ${num(x0 / 2 + x1 / 2)} ${num(y0 / 2 + y1 / 2)}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

/** The SVG path for one stroke or Neck_Strip run. */
export function strokePath(stroke: PathSource): string {
  const input = stroke.points.map((p) => [p[0], p[1], p[2]]);
  return outlineToPath(getStroke(input, { ...FREEHAND_OPTIONS, size: stroke.size }));
}
