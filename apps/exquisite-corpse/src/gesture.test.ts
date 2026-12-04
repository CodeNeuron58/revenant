// Pen gesture steps on a real doc, and the claim notes (Req 3.4, 3.5, 4.5, 5.2).
import { closeDoc, openDoc } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import { claimPart, startCreature } from './actions';
import { corpseDoc, isStrokeValue } from './corpse.doc';
import { buildScreen } from './creature-model';
import { cancelGesture, claimNote, endGesture, extendGesture, startGesture } from './gesture';
import type { PointerSample } from './pointer';

const RECT = { left: 0, top: 0, width: 500, height: 300 };
const at = (clientX: number, clientY: number): PointerSample => ({ clientX, clientY, pressure: 0.5, rect: RECT });

describe('pen gestures', () => {
  it('down, move, up appends exactly one guard-accepted stroke; cancel writes nothing', async () => {
    const doc = openDoc(corpseDoc, { roomId: 'corpse-gesture-test' });
    try {
      await doc.ready;
      const id = startCreature(doc);
      if (id === null) throw new Error('startCreature failed');
      expect(claimPart(doc, id, 'head')).toEqual({ kind: 'claimed' });
      const head = buildScreen(doc.values(), doc.deviceId, id).play?.parts.find((p) => p.part === 'head');
      expect(head?.canDraw).toBe(true);
      const log = () => doc.values().creatures[id]?.headStrokes ?? [];

      // A Part that cannot be drawn on starts no gesture.
      expect(startGesture('torso', false, at(10, 10))).toBeNull();

      let g = startGesture('head', true, at(50, 30));
      g = extendGesture(g, 'head', at(100, 60));
      g = extendGesture(g, 'torso', at(400, 200)); // other Part: ignored
      g = extendGesture(g, 'head', { ...at(150, 90), rect: { ...RECT, width: 0 } }); // unusable rect: ignored
      g = extendGesture(g, 'head', at(600, 90)); // outside: clamped on finish
      expect(g?.points).toEqual([
        [100, 60, 0.5],
        [200, 120, 0.5],
        [1200, 180, 0.5],
      ]);
      expect(endGesture(doc, id, g, 'head', true)).toBe(true);
      expect(log()).toHaveLength(1);
      const value = log()[0]?.value;
      expect(isStrokeValue(value)).toBe(true);
      expect(value?.points).toEqual([
        [100, 60, 0.5],
        [200, 120, 0.5],
        [1000, 180, 0.5],
      ]);

      // Cancel: the gesture is dropped and nothing is written.
      const before = doc.channel.exportUpdates();
      let c = startGesture('head', true, at(10, 10));
      c = extendGesture(c, 'head', at(20, 20));
      expect(c?.points).toHaveLength(2);
      c = cancelGesture();
      expect(c).toBeNull();
      expect(endGesture(doc, id, c, 'head', true)).toBe(false);
      // A one-point tap and a Part that is no longer drawable write nothing either.
      expect(endGesture(doc, id, startGesture('head', true, at(10, 10)), 'head', true)).toBe(false);
      expect(endGesture(doc, id, extendGesture(startGesture('head', true, at(1, 1)), 'head', at(2, 2)), 'head', false)).toBe(false);
      expect(doc.channel.exportUpdates()).toEqual(before);
      expect(log()).toHaveLength(1);
    } finally {
      await closeDoc(doc);
    }
  });
});

describe('claimNote', () => {
  const local = 'dev-local01';
  it('names the winner for already-claimed', () => {
    expect(claimNote({ kind: 'already-claimed', winner: { claimId: 'k', deviceId: 'abcdef123', at: 0 } }, local)).toBe(
      'Already claimed by Ghost abcdef.',
    );
    expect(claimNote({ kind: 'already-claimed', winner: { claimId: 'k', deviceId: local, at: 0 } }, local)).toBe(
      'Already claimed by You.',
    );
  });

  it('says the claim data is damaged for invalid-data, and is silent otherwise', () => {
    expect(claimNote({ kind: 'invalid-data' }, local)).toBe("This part's claim data is damaged on this device.");
    expect(claimNote({ kind: 'claimed' }, local)).toBeNull();
    expect(claimNote({ kind: 'missing' }, local)).toBeNull();
  });
});
