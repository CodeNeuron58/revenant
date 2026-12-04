// Pen gesture steps and claim notes as plain functions, so App only wires
// state to them and tests can call them on a real doc
// (design.md, "src/App.tsx"; Req 3.4, 3.5, 4.5, 5.2).

import type { ClaimOutcome } from './actions';
import { appendStroke } from './actions';
import { MAX_POINTS, type Point } from './corpse.doc';
import { deviceLabel, type CorpseRevenantDoc } from './creature-model';
import type { Part } from './parts';
import { finishGesture, toCanvasPoint, type PointerSample } from './pointer';

/** The in-flight gesture App holds in state. Never stored in the doc. */
export interface Gesture {
  readonly part: Part;
  readonly points: readonly Point[];
}

/** Pen down: starts a gesture only when the Part can be drawn on. The down sample is its first point. */
export function startGesture(part: Part, canDraw: boolean, sample: PointerSample): Gesture | null {
  if (!canDraw) return null;
  const p = toCanvasPoint(sample);
  return { part, points: p === null ? [] : [p] };
}

/**
 * Pen move: adds toCanvasPoint(sample) when it is non-null. A move on another
 * Part, with no gesture, or past MAX_POINTS returns the gesture unchanged
 * (finishGesture keeps only the first MAX_POINTS anyway).
 */
export function extendGesture(g: Gesture | null, part: Part, sample: PointerSample): Gesture | null {
  if (g === null || g.part !== part || g.points.length >= MAX_POINTS) return g;
  const p = toCanvasPoint(sample);
  return p === null ? g : { part, points: [...g.points, p] };
}

/**
 * Pen up: finishGesture then one appendStroke. Returns whether a stroke was
 * appended. Writes nothing when there is no gesture for this Part, when the
 * Part can no longer be drawn on, or when the gesture is too short.
 */
export function endGesture(
  doc: CorpseRevenantDoc,
  creatureId: string,
  g: Gesture | null,
  part: Part,
  canDraw: boolean,
): boolean {
  if (g === null || g.part !== part || !canDraw) return false;
  const stroke = finishGesture(g.points);
  if (stroke === null) return false;
  return appendStroke(doc, creatureId, part, stroke);
}

/** Pen cancel: drops the gesture with no write. */
export function cancelGesture(): null {
  return null;
}

/** The per-Part note for a claim result, or null when there is nothing to say. */
export function claimNote(outcome: ClaimOutcome, local: string): string | null {
  switch (outcome.kind) {
    case 'already-claimed':
      return 'Already claimed by ' + deviceLabel(outcome.winner.deviceId, local) + '.';
    case 'invalid-data':
      return "This part's claim data is damaged on this device.";
    case 'claimed':
    case 'missing':
      return null;
  }
}
