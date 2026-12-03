import { describe, expect, it } from 'vitest';
import { corpseDoc } from './corpse.doc';
import { PART_FIELDS, PARTS, partAbove, partIndex } from './parts';

describe('parts', () => {
  it('lists the Parts top to bottom', () => {
    expect(PARTS).toEqual(['head', 'torso', 'legs']);
  });

  it('partAbove gives the Part drawn directly above', () => {
    expect(partAbove('head')).toBeNull();
    expect(partAbove('torso')).toBe('head');
    expect(partAbove('legs')).toBe('torso');
  });

  it('partIndex matches the PARTS order', () => {
    for (const [i, p] of PARTS.entries()) expect(partIndex(p)).toBe(i);
  });

  it('PART_FIELDS names fields declared in the schema with the right policies', () => {
    const fields = corpseDoc.collections.creatures.fields as Record<string, { policy: string } | undefined>;
    for (const p of PARTS) {
      expect(PART_FIELDS[p]).toEqual({ strokes: `${p}Strokes`, done: `${p}Done`, artist: `${p}Artist` });
      expect(fields[PART_FIELDS[p].strokes]?.policy).toBe('log');
      expect(fields[PART_FIELDS[p].done]?.policy).toBe('max');
      expect(fields[PART_FIELDS[p].artist]?.policy).toBe('claim');
    }
    const named = PARTS.flatMap((p) => Object.values(PART_FIELDS[p]));
    expect([...named, 'title'].sort()).toEqual(Object.keys(fields).sort());
  });
});
