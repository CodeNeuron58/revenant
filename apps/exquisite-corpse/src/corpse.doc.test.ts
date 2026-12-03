import { describe, expect, it } from 'vitest';
import { corpseDoc, isStrokeValue, type Point, type StrokeValue } from './corpse.doc';

const fields = corpseDoc.collections.creatures.fields;

function stroke(points: Point[] = [[0, 0, 0.5], [10, 10, 0.5]], size = 8): StrokeValue {
  return { points, size };
}
function nPoints(n: number): Point[] {
  return Array.from({ length: n }, (_, i): Point => [i % 1000, i % 600, 0.5]);
}

describe('Corpse_Schema', () => {
  it('has one collection named creatures', () => {
    expect(Object.keys(corpseDoc.collections)).toEqual(['creatures']);
    expect(Object.keys(corpseDoc.fields)).toEqual([]);
  });

  it('declares ten fields with the expected policies', () => {
    const policies = Object.fromEntries(Object.entries(fields).map(([k, d]) => [k, d.policy]));
    expect(policies).toEqual({
      title: 'lww',
      headStrokes: 'log',
      headDone: 'max',
      headArtist: 'claim',
      torsoStrokes: 'log',
      torsoDone: 'max',
      torsoArtist: 'claim',
      legsStrokes: 'log',
      legsDone: 'max',
      legsArtist: 'claim',
    });
  });

  it('title defaults to an empty string with no validator', () => {
    expect(fields.title.spec.default).toBe('');
    expect('validate' in fields.title.spec).toBe(false);
  });

  it('Done_Flags default to false', () => {
    expect(fields.headDone.spec.default).toBe(false);
    expect(fields.torsoDone.spec.default).toBe(false);
    expect(fields.legsDone.spec.default).toBe(false);
  });

  it('each Stroke_Log validates with isStrokeValue', () => {
    expect(fields.headStrokes.spec.validate).toBe(isStrokeValue);
    expect(fields.torsoStrokes.spec.validate).toBe(isStrokeValue);
    expect(fields.legsStrokes.spec.validate).toBe(isStrokeValue);
  });
});

describe('isStrokeValue', () => {
  it('accepts 2 and 1000 points, rejects 0, 1 and 1001', () => {
    expect(isStrokeValue(stroke(nPoints(2)))).toBe(true);
    expect(isStrokeValue(stroke(nPoints(1000)))).toBe(true);
    expect(isStrokeValue(stroke(nPoints(0)))).toBe(false);
    expect(isStrokeValue(stroke(nPoints(1)))).toBe(false);
    expect(isStrokeValue(stroke(nPoints(1001)))).toBe(false);
  });

  it('accepts size 2 and 32, rejects 1, 33, 2.5, NaN and a string', () => {
    expect(isStrokeValue(stroke(undefined, 2))).toBe(true);
    expect(isStrokeValue(stroke(undefined, 32))).toBe(true);
    for (const size of [1, 33, 2.5, Number.NaN, Infinity]) expect(isStrokeValue(stroke(undefined, size))).toBe(false);
    expect(isStrokeValue({ points: nPoints(2), size: '8' })).toBe(false);
    expect(isStrokeValue({ points: nPoints(2) })).toBe(false);
  });

  it('accepts coordinates on every bound and rejects just outside each', () => {
    expect(isStrokeValue(stroke([[0, 0, 0], [1000, 600, 1]]))).toBe(true);
    const outside: Point[] = [
      [-0.1, 0, 0.5],
      [1000.1, 0, 0.5],
      [0, -0.1, 0.5],
      [0, 600.1, 0.5],
      [0, 0, -0.01],
      [0, 0, 1.01],
    ];
    for (const p of outside) expect(isStrokeValue(stroke([[5, 5, 0.5], p]))).toBe(false);
  });

  it('rejects NaN and Infinity in any coordinate', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      expect(isStrokeValue(stroke([[5, 5, 0.5], [bad, 5, 0.5]]))).toBe(false);
      expect(isStrokeValue(stroke([[5, 5, 0.5], [5, bad, 0.5]]))).toBe(false);
      expect(isStrokeValue(stroke([[5, 5, 0.5], [5, 5, bad]]))).toBe(false);
    }
  });

  it('rejects points with 2 or 4 numbers, non-array points and non-number items', () => {
    expect(isStrokeValue({ points: [[5, 5, 0.5], [5, 5]], size: 8 })).toBe(false);
    expect(isStrokeValue({ points: [[5, 5, 0.5], [5, 5, 0.5, 1]], size: 8 })).toBe(false);
    expect(isStrokeValue({ points: [[5, 5, 0.5], { 0: 5, 1: 5, 2: 0.5, length: 3 }], size: 8 })).toBe(false);
    expect(isStrokeValue({ points: [[5, 5, 0.5], ['5', 5, 0.5]], size: 8 })).toBe(false);
    expect(isStrokeValue({ points: 'abc', size: 8 })).toBe(false);
  });

  it('allows extra keys on a plain stroke object', () => {
    expect(isStrokeValue({ ...stroke(), colour: 'red' })).toBe(true);
  });

  it('accepts a null-prototype stroke', () => {
    const s = Object.create(null) as Record<string, unknown>;
    s['points'] = nPoints(3);
    s['size'] = 8;
    expect(isStrokeValue(s)).toBe(true);
  });

  it('rejects null, primitives and non-plain carriers', () => {
    class Carrier {
      points = nPoints(2);
      size = 8;
    }
    const withProto = Object.assign(Object.create({ inherited: true }) as object, stroke());
    const date = Object.assign(new Date(0), stroke());
    // Map.prototype.size is a getter, so define own data properties instead of assigning.
    const map = Object.defineProperties(new Map(), { points: { value: nPoints(2) }, size: { value: 8 } });
    const arr = Object.assign([] as unknown[], stroke());
    for (const v of [null, undefined, 0, 'stroke', true, arr, new Carrier(), date, map, withProto]) {
      expect(isStrokeValue(v)).toBe(false);
    }
  });
});
