// Pointer samples to Part_Canvas points and finished strokes
// (design.md, "src/pointer.ts"; Req 3.4, 3.5).

import { isStrokeValue, MAX_POINTS, MIN_POINTS, PART_HEIGHT, PART_WIDTH } from './corpse.doc';
import type { Point, StrokeValue } from './corpse.doc';

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PointerSample {
  clientX: number;
  clientY: number;
  pressure: number;
  rect: RectLike;
}

export interface PointerEventLike {
  clientX: number;
  clientY: number;
  pressure: number;
  currentTarget: { getBoundingClientRect(): RectLike };
}

/** One fixed stroke size. Requirement 3 asks for no size picker. */
export const STROKE_SIZE = 8;

/** Pressure used for mouse and devices that report no usable pressure. */
export const DEFAULT_PRESSURE = 0.5;

/** Reads the four values the pure helpers need from a DOM pointer event. */
export function sampleOf(e: PointerEventLike): PointerSample {
  const r = e.currentTarget.getBoundingClientRect();
  return {
    clientX: e.clientX,
    clientY: e.clientY,
    pressure: e.pressure,
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
  };
}

function positiveFinite(n: number): boolean {
  return Number.isFinite(n) && n > 0;
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function clamp(n: number, max: number): number {
  return Math.min(Math.max(n, 0), max);
}

/**
 * Maps a sample to Part_Canvas coordinates (x 0..1000, y 0..600), rounded to
 * one decimal. Not clamped here: a sample outside the rect maps outside the
 * range, and finishGesture clamps it. Returns null for an unusable rect or a
 * non-finite client coordinate.
 */
export function toCanvasPoint(s: PointerSample): Point | null {
  const { rect } = s;
  if (!positiveFinite(rect.width) || !positiveFinite(rect.height)) return null;
  if (!Number.isFinite(s.clientX) || !Number.isFinite(s.clientY)) return null;
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return null;
  const x = round(((s.clientX - rect.left) / rect.width) * PART_WIDTH, 1);
  const y = round(((s.clientY - rect.top) / rect.height) * PART_HEIGHT, 1);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const p = s.pressure;
  const pressure = Number.isFinite(p) && p >= 0 && p <= 1 ? round(p, 2) : DEFAULT_PRESSURE;
  return [x, y, pressure];
}

/** Clamps x to [0, 1000], y to [0, 600] and pressure to [0, 1]. NaN stays NaN. */
export function clampPoint(p: Point): Point {
  return [clamp(p[0], PART_WIDTH), clamp(p[1], PART_HEIGHT), clamp(p[2], 1)];
}

/**
 * Turns a gesture's captured points into a Stroke_Log value: keeps the first
 * 1000, clamps each, and returns null when fewer than 2 remain or when the
 * Stroke_Guard rejects the result.
 */
export function finishGesture(points: readonly Point[], size: number = STROKE_SIZE): StrokeValue | null {
  const kept = points.slice(0, MAX_POINTS).map(clampPoint);
  if (kept.length < MIN_POINTS) return null;
  const value: StrokeValue = { points: kept, size };
  return isStrokeValue(value) ? value : null;
}
