import { closeDoc, openDoc } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import { corpseDoc, isStrokeValue } from './corpse.doc';
import { buildScreen, partView } from './creature-model';
import { PART_FIELDS, PARTS } from './parts';
import { SEED_CREATURE_IDS, SEED_UPDATE } from './seed';

// Req 8.1-8.5. The committed bytes are applied to a fresh real document; the
// tests never rebuild them.

describe('the committed seed', () => {
  it('holds three finished, unclaimed creatures that land in the gallery', async () => {
    const doc = openDoc(corpseDoc, { roomId: 'corpse-seed-test' });
    try {
      await doc.ready;
      doc.channel.applyUpdate(SEED_UPDATE);
      const values = doc.values();
      expect(SEED_CREATURE_IDS).toHaveLength(3);
      expect(new Set(Object.keys(values.creatures))).toEqual(new Set(SEED_CREATURE_IDS));

      for (const id of SEED_CREATURE_IDS) {
        const c = values.creatures[id];
        if (c === undefined) throw new Error(`missing seed creature ${id}`);
        expect(c.title.length).toBeGreaterThan(0);
        for (const part of PARTS) {
          const f = PART_FIELDS[part];
          const log = c[f.strokes];
          expect(log.length).toBeGreaterThan(0);
          expect(log.every((e) => isStrokeValue(e.value))).toBe(true);
          expect(c[f.done]).toBe(true);
          expect(c[f.artist].winner).toBeNull();
          expect(c[f.artist].conflict).toBeNull();

          for (const local of [doc.deviceId, 'some-other-device']) {
            const view = partView(c, part, local);
            expect(view.canClaim).toBe(false);
            expect(view.strokes).toEqual(log.map((e) => e.value));
          }
        }
      }

      const screen = buildScreen(values, doc.deviceId, null);
      expect(new Set(screen.gallery.map((g) => g.id))).toEqual(new Set(SEED_CREATURE_IDS));
      expect(screen.inProgress).toEqual([]);
    } finally {
      await closeDoc(doc);
    }
  });
});
