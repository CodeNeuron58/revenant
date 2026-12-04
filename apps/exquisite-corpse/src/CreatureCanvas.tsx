// The stitched 1000 × 1800 creature (design.md, views table; Req 7.4). Hook-free.
import type { StrokeValue } from './corpse.doc';
import { PART_HEIGHT } from './corpse.doc';
import { PARTS, partIndex, type Part } from './parts';
import { StrokePaths } from './StrokePaths';

export interface CreatureCanvasProps {
  readonly title: string;
  readonly reveal: Readonly<Record<Part, readonly StrokeValue[]>>;
}

export function CreatureCanvas({ title, reveal }: CreatureCanvasProps) {
  return (
    <svg viewBox="0 0 1000 1800" role="img" aria-label={'The creature ' + title} className="creature-canvas">
      {PARTS.map((part) => (
        <g key={part} data-part={part} transform={`translate(0 ${PART_HEIGHT * partIndex(part)})`}>
          <StrokePaths strokes={reveal[part]} />
        </g>
      ))}
    </svg>
  );
}
