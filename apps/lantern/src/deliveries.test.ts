import { closeDoc, openDoc } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import { campDoc } from './camp.doc';
import { deliveryRow, recordDelivery, UNKNOWN_NEED_TITLE, type DeliveryEntry } from './deliveries';
import { SEED_NEED_IDS, SEED_UPDATE } from './seed';
import { DELIVERY_LIMIT_MESSAGE } from './validation';

const NEED_ID = SEED_NEED_IDS[0] ?? '';

async function openSeeded() {
  const doc = openDoc(campDoc, { roomId: 'camp-test' });
  await doc.ready;
  doc.channel.applyUpdate(SEED_UPDATE);
  return doc;
}

const bytesOf = (u: Uint8Array): number[] => Array.from(u);

describe('deliveryRow', () => {
  const entry: DeliveryEntry = { id: 'e1', at: 1000, by: 'dev-a', value: { needId: 'missing', quantity: 4 } };

  it('shows "Unknown need" and no unit for a need the doc does not hold', () => {
    const row = deliveryRow(entry, {}, (id) => 'Name of ' + id, (at) => 't' + at);
    expect(row).toEqual({
      id: 'e1',
      time: 't1000',
      title: UNKNOWN_NEED_TITLE,
      known: false,
      quantity: 4,
      unit: '',
      name: 'Name of dev-a',
    });
  });

  it('shows the need title and unit when the need is known', () => {
    const row = deliveryRow(entry, { missing: { title: 'Tarps', unit: 'pieces' } }, String, String);
    expect(row.title).toBe('Tarps');
    expect(row.unit).toBe('pieces');
    expect(row.known).toBe(true);
  });
});

describe('recordDelivery', () => {
  it('adds exactly one log entry and lowers needed by the quantity', async () => {
    const doc = await openSeeded();
    try {
      const before = doc.values();
      const neededBefore = before.needs[NEED_ID]?.needed;
      expect(neededBefore).toBeDefined();
      expect(recordDelivery(doc, NEED_ID, 3)).toEqual({ ok: true });
      const after = doc.values();
      expect(after.deliveries.length).toBe(before.deliveries.length + 1);
      const added = after.deliveries.filter((e) => !before.deliveries.some((b) => b.id === e.id));
      expect(added.map((e) => e.value)).toEqual([{ needId: NEED_ID, quantity: 3 }]);
      expect(after.needs[NEED_ID]?.needed).toBe((neededBefore ?? 0) - 3);
    } finally {
      await closeDoc(doc);
    }
  });

  it('notifies subscribers once: both writes are one transaction', async () => {
    const doc = await openSeeded();
    try {
      let calls = 0;
      const off = doc.subscribe(() => calls++);
      recordDelivery(doc, NEED_ID, 2);
      off();
      expect(calls).toBe(1);
    } finally {
      await closeDoc(doc);
    }
  });

  it.each([0, -1, 1.5, 100001, Number.NaN])('rejects quantity %s and leaves the doc unchanged', async (q) => {
    const doc = await openSeeded();
    try {
      const before = bytesOf(doc.channel.exportUpdates());
      expect(recordDelivery(doc, NEED_ID, q)).toEqual({
        ok: false,
        reason: 'invalid-quantity',
        error: DELIVERY_LIMIT_MESSAGE,
      });
      expect(bytesOf(doc.channel.exportUpdates())).toEqual(before);
    } finally {
      await closeDoc(doc);
    }
  });

  it('rejects an unknown need id and leaves the doc unchanged', async () => {
    const doc = await openSeeded();
    try {
      const before = bytesOf(doc.channel.exportUpdates());
      expect(recordDelivery(doc, 'no-such-need', 5)).toEqual({ ok: false, reason: 'unknown-need' });
      expect(bytesOf(doc.channel.exportUpdates())).toEqual(before);
    } finally {
      await closeDoc(doc);
    }
  });
});
