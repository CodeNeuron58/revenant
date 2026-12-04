import { closeDoc, openDoc } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import * as actions from './actions';
import { appendStroke, claimPart, markDone, saveTitle, startCreature } from './actions';
import { corpseDoc, type StrokeValue } from './corpse.doc';

const STROKE: StrokeValue = { points: [[10, 20, 0.5], [30, 40, 0.5]], size: 4 };
const BAD_STROKE = { points: [[10, 20, 0.5]], size: 4 } as unknown as StrokeValue; // one point: guard rejects

describe('actions', () => {
  it('writes through the kit synchronously and writes nothing on a rejected call', async () => {
    const doc = openDoc(corpseDoc, { roomId: 'corpse-actions-test' });
    try {
      await doc.ready;
      const creatures = () => doc.values().creatures;
      const bytes = () => doc.channel.exportUpdates();

      // startCreature: one record, title '' (4.1).
      const id = startCreature(doc);
      expect(typeof id).toBe('string');
      if (id === null) throw new Error('startCreature failed');
      expect(creatures()[id]?.title).toBe('');

      // saveTitle stores the normalised title.
      expect(saveTitle(doc, id, '   Moth   King   ')).toBe(true);
      expect(creatures()[id]?.title).toBe('Moth   King');

      // saveTitle on a missing id: false, state unchanged.
      let before = bytes();
      expect(saveTitle(doc, 'no-such-creature', 'x')).toBe(false);
      expect(bytes()).toEqual(before);

      // claimPart once, then a second claim on the same Part writes nothing (4.4, 4.5).
      expect(claimPart(doc, id, 'head')).toEqual({ kind: 'claimed' });
      const winner = creatures()[id]?.headArtist.winner;
      expect(winner?.deviceId).toBe(doc.deviceId);
      before = bytes();
      expect(claimPart(doc, id, 'head')).toEqual({ kind: 'already-claimed', winner });
      expect(bytes()).toEqual(before);
      expect(claimPart(doc, 'no-such-creature', 'head')).toEqual({ kind: 'missing' });

      // appendStroke appends once; an invalid stroke writes nothing (5.2).
      expect(appendStroke(doc, id, 'head', STROKE)).toBe(true);
      expect(creatures()[id]?.headStrokes.map((e) => e.value)).toEqual([STROKE]);
      before = bytes();
      expect(appendStroke(doc, id, 'head', BAD_STROKE)).toBe(false);
      expect(bytes()).toEqual(before);
      expect(creatures()[id]?.headStrokes).toHaveLength(1);

      // markDone raises to true (7.2).
      expect(creatures()[id]?.headDone).toBe(false);
      const done = markDone(doc, id, 'head');
      expect(done).toBe(true);
      expect(creatures()[id]?.headDone).toBe(true);

      // Every result is a plain value, never a promise (2.8).
      for (const r of [id, done, claimPart(doc, id, 'torso')]) expect(r).not.toBeInstanceOf(Promise);
    } finally {
      await closeDoc(doc);
    }
  });

  it('exports no way to lower a Done_Flag (7.3)', () => {
    expect(Object.keys(actions).sort()).toEqual(['appendStroke', 'claimPart', 'markDone', 'saveTitle', 'startCreature']);
  });
});
