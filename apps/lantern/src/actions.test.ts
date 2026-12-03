// The screen's write functions on a real Camp_Doc (no serverUrl).
import { closeDoc, openDoc } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import { addNeed, claimNeed, deliver, parseQuantity, raiseUrgency, saveName, stepQuantity } from './actions';
import { campDoc } from './camp.doc';
import type { CampRevenantDoc } from './camp-session';
import { SEED_NEED_IDS, SEED_UPDATE } from './seed';
import { NAME_LIMIT_MESSAGE, TITLE_LIMIT_MESSAGE } from './validation';

const NEED_ID = SEED_NEED_IDS[0] ?? '';
const resolve = (id: string) => 'Name-' + id;
const bytesOf = (u: Uint8Array): number[] => Array.from(u);

async function withDoc(seed: boolean, fn: (doc: CampRevenantDoc) => void) {
  const doc = openDoc(campDoc, { roomId: 'camp-actions-test' });
  try {
    await doc.ready;
    if (seed) doc.channel.applyUpdate(SEED_UPDATE);
    fn(doc);
  } finally {
    await closeDoc(doc);
  }
}

describe('parseQuantity', () => {
  it('reads numbers and turns blank text into NaN', () => {
    expect(parseQuantity('12')).toBe(12);
    expect(parseQuantity('  ')).toBeNaN();
    expect(parseQuantity('')).toBeNaN();
  });
});

describe('write functions', () => {
  it('stepQuantity increments needed by the step', () =>
    withDoc(true, (doc) => {
      const before = doc.values().needs[NEED_ID]?.needed ?? 0;
      expect(stepQuantity(doc, NEED_ID, 5)).toBe(true);
      expect(stepQuantity(doc, NEED_ID, -1)).toBe(true);
      expect(doc.values().needs[NEED_ID]?.needed).toBe(before + 4);
      expect(stepQuantity(doc, 'no-such-need', 1)).toBe(false);
    }));

  it('raiseUrgency raises the urgency', () =>
    withDoc(true, (doc) => {
      expect(raiseUrgency(doc, NEED_ID, 3)).toBe(true);
      expect(doc.values().needs[NEED_ID]?.urgency).toBe(3);
    }));

  it('claimNeed claims once, then reports already-claimed and writes nothing', () =>
    withDoc(true, (doc) => {
      const first = claimNeed(doc, NEED_ID, resolve);
      expect(first?.kind).toBe('ok');
      expect(doc.values().needs[NEED_ID]?.courier.winner?.deviceId).toBe(doc.deviceId);
      const before = bytesOf(doc.channel.exportUpdates());
      const second = claimNeed(doc, NEED_ID, resolve);
      expect(second).toMatchObject({ kind: 'already-claimed', wroteClaim: false, text: 'Already claimed by Name-' + doc.deviceId });
      expect(bytesOf(doc.channel.exportUpdates())).toEqual(before);
    }));

  it('addNeed writes nothing for invalid input and creates one need for valid input', () =>
    withDoc(false, (doc) => {
      const bad = addNeed(doc, { title: '', unit: 'boxes', needed: 3, urgency: 1 });
      expect(bad).toEqual({ ok: false, errors: { title: TITLE_LIMIT_MESSAGE } });
      expect(Object.keys(doc.values().needs)).toEqual([]);
      const good = addNeed(doc, { title: 'Soap', unit: 'bars', needed: 40, urgency: 2 });
      expect(good.ok).toBe(true);
      const needs = doc.values().needs;
      expect(Object.keys(needs)).toHaveLength(1);
      const id = good.ok ? good.id : '';
      expect(needs[id]).toMatchObject({ title: 'Soap', unit: 'bars', needed: 40, urgency: 2 });
    }));

  it('saveName writes nothing for an invalid name and appends the trimmed name', () =>
    withDoc(false, (doc) => {
      expect(saveName(doc, '   ')).toEqual({ ok: false, error: NAME_LIMIT_MESSAGE });
      expect(saveName(doc, 'x'.repeat(41))).toEqual({ ok: false, error: NAME_LIMIT_MESSAGE });
      expect(doc.values().volunteers).toHaveLength(0);
      expect(saveName(doc, '  Asha  ')).toEqual({ ok: true, name: 'Asha' });
      const log = doc.values().volunteers;
      expect(log.map((e) => [e.by, e.value])).toEqual([[doc.deviceId, { name: 'Asha' }]]);
    }));

  it('deliver appends a log entry and lowers needed', () =>
    withDoc(true, (doc) => {
      const before = doc.values().needs[NEED_ID]?.needed ?? 0;
      expect(deliver(doc, NEED_ID, 6)).toEqual({ ok: true });
      const after = doc.values();
      expect(after.deliveries.map((e) => e.value)).toEqual([{ needId: NEED_ID, quantity: 6 }]);
      expect(after.needs[NEED_ID]?.needed).toBe(before - 6);
    }));
});
