// One SVG path per stroke (design.md, views table; Req 5.3). Hook-free.
import { strokePath, type PathSource } from './stroke-path';

export interface StrokePathsProps {
  readonly strokes: readonly PathSource[];
}

export function StrokePaths({ strokes }: StrokePathsProps) {
  return (
    <>
      {strokes.map((s, i) => (
        <path key={i} d={strokePath(s)} fill="currentColor" />
      ))}
    </>
  );
}
