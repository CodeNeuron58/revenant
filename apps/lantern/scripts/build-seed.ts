// One-off builder for src/seed.ts (design.md, "Seed_Update"). It was run one
// time and its output is committed. Do not run it again: create() picks a
// random record id, so a second run writes different ids and different bytes,
// and devices holding the old seed would end with 30 needs.
//
// Public kit API only: openDoc, collection('needs').create, channel.exportUpdates,
// closeDoc. No serverUrl, so no socket. In Node there is no IndexedDB, so the
// load fails at once and the in-memory document is used.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { closeDoc, openDoc } from '@revenant/kit';
import { campDoc } from '../src/camp.doc';

type SeedNeed = readonly [title: string, unit: string, needed: number, urgency: number];

const NEEDS: readonly SeedNeed[] = [
  ['Drinking water', 'litres', 200, 3],
  ['Oral rehydration salts', 'packets', 80, 3],
  ['Bandages', 'rolls', 40, 3],
  ['Antibiotics', 'courses', 20, 3],
  ['Rice', 'kg', 100, 2],
  ['Lentils', 'kg', 40, 2],
  ['Baby formula', 'tins', 15, 2],
  ['Blankets', 'pieces', 30, 2],
  ['Soap', 'bars', 50, 1],
  ['Sanitary pads', 'packs', 40, 1],
  ['Torches', 'pieces', 12, 1],
  ['Cooking oil', 'litres', 20, 1],
  ['Notebooks', 'pieces', 25, 0],
  ['Pencils', 'pieces', 40, 0],
  ['Rope', 'metres', 30, 0],
];

export async function buildSeed(): Promise<void> {
  const doc = openDoc(campDoc, { roomId: 'camp-7' });
  await doc.ready;
  const needs = doc.collection('needs');
  const ids = NEEDS.map(([title, unit, needed, urgency]) => needs.create({ title, unit, needed, urgency }).id);
  const bytes = doc.channel.exportUpdates();
  await closeDoc(doc);

  const base64 = Buffer.from(bytes).toString('base64');
  const lines = base64.match(/.{1,100}/g) ?? [];
  const source = [
    '// The committed Seed_Update for camp-7 (design.md, "Seed_Update"; Req 2.3-2.5).',
    '// Generated once by scripts/build-seed.ts with public kit APIs only. Never',
    '// regenerate: the record ids are random, so new bytes would duplicate the board.',
    '',
    'const SEED_BASE64 =',
    lines.map((l) => `  '${l}'`).join(' +\n') + ';',
    '',
    'function decodeBase64(b64: string): Uint8Array {',
    '  const bin = atob(b64);',
    '  const out = new Uint8Array(bin.length);',
    '  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);',
    '  return out;',
    '}',
    '',
    '/** The Seed_Update bytes. Applied through doc.channel.applyUpdate; never modify. */',
    'export const SEED_UPDATE: Uint8Array = decodeBase64(SEED_BASE64);',
    '',
    '/** The record ids of the 15 seeded needs, in creation order. */',
    'export const SEED_NEED_IDS: readonly string[] = Object.freeze([',
    ...ids.map((id) => `  '${id}',`),
    ']);',
    '',
  ].join('\n');

  const target = fileURLToPath(new URL('../src/seed.ts', import.meta.url));
  writeFileSync(target, source, 'utf8');
  console.log(`build-seed: wrote ${ids.length} needs, ${bytes.length} bytes to ${target}`);
}
