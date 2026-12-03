// Part names and their field keys in the Corpse_Schema (design.md, "src/parts.ts").

export const PARTS = ['head', 'torso', 'legs'] as const;
export type Part = (typeof PARTS)[number];

export interface PartFieldNames<P extends Part = Part> {
  readonly strokes: `${P}Strokes`;
  readonly done: `${P}Done`;
  readonly artist: `${P}Artist`;
}

export const PART_FIELDS: Readonly<{ [P in Part]: PartFieldNames<P> }> = Object.freeze({
  head: Object.freeze({ strokes: 'headStrokes', done: 'headDone', artist: 'headArtist' }),
  torso: Object.freeze({ strokes: 'torsoStrokes', done: 'torsoDone', artist: 'torsoArtist' }),
  legs: Object.freeze({ strokes: 'legsStrokes', done: 'legsDone', artist: 'legsArtist' }),
});

/** The Part drawn directly above `part`: torso → head, legs → torso, head → null. */
export function partAbove(part: Part): Part | null {
  switch (part) {
    case 'head':
      return null;
    case 'torso':
      return 'head';
    case 'legs':
      return 'torso';
  }
}

/** Position of `part` from the top: head 0, torso 1, legs 2. */
export function partIndex(part: Part): 0 | 1 | 2 {
  switch (part) {
    case 'head':
      return 0;
    case 'torso':
      return 1;
    case 'legs':
      return 2;
  }
}
