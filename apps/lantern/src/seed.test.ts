import { closeDoc, openDoc } from '@revenant/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { campDoc } from './camp.doc';
import { applySeed } from './camp-session';
import { SEED_NEED_IDS, SEED_UPDATE } from './seed';

// Req 2.3, 2.4, 2.6. Docs open with no serverUrl; in Node IndexedDB is
// missing, so the load fails at once and the in-memory doc is used.

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Seed_Update', () => {
  it('applied to a fresh Camp_Doc yields exactly the 15 committed ids, at least 2 per urgency level', async () => {
    const doc = openDoc(campDoc, { roomId: 'camp-7' });
    await doc.ready;
    doc.channel.applyUpdate(SEED_UPDATE);

    const ids = doc.collection('needs').ids();
    expect(SEED_NEED_IDS).toHaveLength(15);
    expect(new Set(ids)).toEqual(new Set(SEED_NEED_IDS));
    expect(ids).toHaveLength(15);

    const needs = Object.values(doc.values().needs);
    for (const level of [0, 1, 2, 3]) {
      expect(needs.filter((n) => n.urgency === level).length).toBeGreaterThanOrEqual(2);
    }
    for (const n of needs) {
      expect(n.title).not.toBe('');
      expect(n.unit).not.toBe('');
      expect(n.needed).toBeGreaterThan(0);
    }
    await closeDoc(doc);
  });

  it('applySeed logs with console.error and does not rethrow when applyUpdate throws', async () => {
    const doc = openDoc(campDoc, { roomId: 'camp-7' });
    await doc.ready;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The kit's applyUpdate throws when called inside an open transaction.
    let applied: boolean | undefined;
    expect(() => doc.transact(() => {
      applied = applySeed(doc);
    })).not.toThrow();
    expect(applied).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(doc.collection('needs').ids()).toEqual([]);
    // The doc stays usable.
    doc.collection('needs').create({ title: 'Tarps', unit: 'pieces', needed: 3, urgency: 1 });
    expect(doc.collection('needs').ids()).toHaveLength(1);
    await closeDoc(doc);
  });
});
