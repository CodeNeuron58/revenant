// One Part's drawing surface plus the Neck_Strip above it
// (design.md, views table; Req 3.4, 5.1, 6.1-6.3). Hook-free: pen callbacks
// come from App, and penHandlers is a plain function tests can call.
import { PART_HEIGHT, PART_WIDTH, type Point, type StrokeValue } from './corpse.doc';
import { NECK_HEIGHT, type StripRun } from './neck-strip';
import { partAbove, type Part } from './parts';
import { clampPoint, sampleOf, STROKE_SIZE, type PointerEventLike, type PointerSample, type RectLike } from './pointer';
import { StrokePaths } from './StrokePaths';

export interface PenCallbacks {
  readonly onPenDown: (part: Part, sample: PointerSample) => void;
  readonly onPenMove: (part: Part, sample: PointerSample) => void;
  readonly onPenUp: (part: Part) => void;
  readonly onPenCancel: (part: Part) => void;
}

/** The parts of a DOM pointer event the handlers read. */
export interface PenEvent extends PointerEventLike {
  readonly pointerId: number;
  readonly currentTarget: { getBoundingClientRect(): RectLike; setPointerCapture?: (pointerId: number) => void };
}

export interface PenHandlerProps {
  onPointerDown: (e: PenEvent) => void;
  onPointerMove: (e: PenEvent) => void;
  onPointerUp: (e: PenEvent) => void;
  onPointerCancel: (e: PenEvent) => void;
}

/** Captures the pointer when the element supports it. A capture failure never blocks drawing. */
function capture(e: PenEvent): void {
  const target = e.currentTarget;
  if (typeof target.setPointerCapture !== 'function') return;
  try {
    target.setPointerCapture(e.pointerId);
  } catch {
    // An inactive pointer id throws; the gesture still works without capture.
  }
}

/** The four pointer props for a drawable Part_Canvas. */
export function penHandlers(part: Part, cb: PenCallbacks): PenHandlerProps {
  return {
    onPointerDown: (e) => {
      capture(e);
      cb.onPenDown(part, sampleOf(e));
    },
    onPointerMove: (e) => cb.onPenMove(part, sampleOf(e)),
    onPointerUp: () => cb.onPenUp(part),
    onPointerCancel: () => cb.onPenCancel(part),
  };
}

export interface PartCanvasProps extends PenCallbacks {
  readonly part: Part;
  readonly strokes: readonly StrokeValue[];
  readonly neckStrip: readonly StripRun[] | null;
  /** Points of the in-flight gesture on this Part, or null. */
  readonly draft: readonly Point[] | null;
  readonly canDraw: boolean;
}

export function PartCanvas(props: PartCanvasProps) {
  const { part, strokes, neckStrip, draft, canDraw } = props;
  const above = partAbove(part);
  const draftStrokes = draft !== null && draft.length > 0 ? [{ points: draft.map(clampPoint), size: STROKE_SIZE }] : [];
  const handlers = canDraw ? penHandlers(part, props) : {};
  return (
    <div className="part-canvas" data-part={part}>
      {neckStrip !== null && (
        <svg
          viewBox={`0 0 ${PART_WIDTH} ${NECK_HEIGHT}`}
          role="img"
          aria-label={`Bottom edge of the ${above ?? 'part above'}, to join your ${part} to`}
          className="neck-strip"
        >
          <StrokePaths strokes={neckStrip} />
        </svg>
      )}
      <svg
        viewBox={`0 0 ${PART_WIDTH} ${PART_HEIGHT}`}
        role="img"
        aria-label={canDraw ? `Drawing area for the ${part}` : `Drawing of the ${part}`}
        data-stroke-count={strokes.length}
        style={{ touchAction: 'none' }}
        className="part-surface"
        {...handlers}
      >
        <StrokePaths strokes={strokes} />
        <StrokePaths strokes={draftStrokes} />
      </svg>
    </div>
  );
}
