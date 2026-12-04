// One-off builder for src/seed.ts (design.md, "scripts/build-seed.ts"; Req 8.1-8.6).
// It was run one time and its output is committed. Do not run it again:
// create() picks a random record id, so a second run writes different ids and
// different bytes, and devices holding the old seed would end with six creatures.
//
// Public kit API only: openDoc, collection('creatures').create, field append and
// raise, channel.exportUpdates, closeDoc. No serverUrl, so no socket. In Node
// there is no IndexedDB, so the load fails at once and the in-memory document
// is used. No claims are made, so no device can claim a seed Part and every
// seed stroke stays in Shown_Strokes. Importing this file does nothing.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { closeDoc, openDoc } from '@revenant/kit';
import { corpseDoc, isStrokeValue, PART_HEIGHT, PART_WIDTH, type Point, type StrokeValue } from '../src/corpse.doc';
import { NECK_TOP } from '../src/neck-strip';
import { PART_FIELDS, PARTS, type Part } from '../src/parts';

type XY = readonly [x: number, y: number];

const r1 = (n: number): number => Math.round(n * 10) / 10 + 0; // + 0 turns -0 into 0
const clamp = (n: number, max: number): number => Math.min(max, Math.max(0, n));

/** Densifies a polyline so perfect-freehand draws it smoothly (about one point per 20 units). */
function densify(corners: readonly XY[]): XY[] {
  const out: XY[] = [];
  corners.forEach((c, i) => {
    const next = corners[i + 1];
    out.push(c);
    if (next === undefined) return;
    const steps = Math.max(1, Math.ceil(Math.hypot(next[0] - c[0], next[1] - c[1]) / 20));
    for (let s = 1; s < steps; s++) out.push([c[0] + ((next[0] - c[0]) * s) / steps, c[1] + ((next[1] - c[1]) * s) / steps]);
  });
  return out;
}

/** A closed circle starting at its lowest point (angle 90°), 32 segments. */
function circle(cx: number, cy: number, r: number): XY[] {
  return Array.from({ length: 33 }, (_, i) => {
    const a = Math.PI / 2 + (i * 2 * Math.PI) / 32;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
  });
}

/** Mirrors corners about x = 500. */
const mirror = (corners: readonly XY[]): XY[] => corners.map(([x, y]) => [PART_WIDTH - x, y] as const);

/** Turns corners into a guard-checked stroke with rounded coordinates and a gentle, fixed pressure wave. */
function stroke(points: readonly XY[], size: number): StrokeValue {
  const pts: Point[] = points.map(([x, y], i) => [
    r1(clamp(x, PART_WIDTH)),
    r1(clamp(y, PART_HEIGHT)),
    r1(clamp(0.5 + 0.2 * Math.sin(i * 0.6), 1)),
  ]);
  const value: StrokeValue = { points: pts, size };
  if (!isStrokeValue(value)) throw new Error('build-seed: a seed stroke fails isStrokeValue');
  return value;
}

const line = (corners: readonly XY[], size = 8): StrokeValue => stroke(densify(corners), size);

interface SeedCreature {
  readonly title: string;
  readonly parts: Readonly<Record<Part, readonly StrokeValue[]>>;
}

// Seams: every head stroke that ends at y = 600 continues as a torso stroke that
// starts at y = 0 at the same x; the same holds from torso to legs.
const MOTH_BISHOP: SeedCreature = {
  title: 'Moth Bishop',
  parts: {
    head: [
      line([[400, 260], [500, 30], [600, 260], [400, 260]], 10), // mitre
      stroke(circle(500, 380, 120), 8), // face
      stroke([...circle(450, 370, 22), ...densify([[472, 370], [528, 370]]), ...circle(550, 370, 22)], 4), // spectacles
      line([[460, 495], [460, 600]]), // neck, left
      line([[540, 495], [540, 600]]), // neck, right
    ],
    torso: [
      line([[460, 0], [460, 60], [330, 160], [300, 600]], 10), // robe, left
      line([[540, 0], [540, 60], [670, 160], [700, 600]], 10), // robe, right
      line([[330, 170], [120, 60], [30, 200], [90, 380], [310, 330]], 6), // wing, left
      line(mirror([[330, 170], [120, 60], [30, 200], [90, 380], [310, 330]]), 6), // wing, right
      line([[500, 220], [500, 420], [500, 300], [440, 300], [560, 300]], 6), // cross
    ],
    legs: [
      line([[300, 0], [270, 220]], 10), // hem side, left
      line([[700, 0], [730, 220]], 10), // hem side, right
      line([[270, 220], [400, 250], [500, 230], [600, 250], [730, 220]], 8), // hem
      line([[440, 240], [430, 520], [380, 580]], 4), // moth leg, left
      line([[560, 240], [570, 520], [620, 580]], 4), // moth leg, right
    ],
  },
};

const HYDRA_NECK: readonly XY[] = [[300, 240], [400, 420], [440, 540], [440, 600]];
const TEAPOT_HYDRA: SeedCreature = {
  title: 'Teapot Hydra',
  parts: {
    head: [
      stroke([...circle(240, 150, 60), ...densify([[240, 210], ...HYDRA_NECK])], 8), // left head and neck
      stroke([...circle(500, 110, 60), ...densify([[500, 170], [500, 600]])], 8), // middle head and neck
      stroke([...circle(760, 150, 60), ...densify(mirror([[240, 210], ...HYDRA_NECK]))], 8), // right head and neck
      line([[500, 50], [500, 15], [480, 0], [500, 15], [520, 0]], 3), // forked tongue
    ],
    torso: [
      line([[440, 0], [440, 90]]), // neck into the lid, left
      line([[500, 0], [500, 90]]), // neck into the lid, middle
      line([[560, 0], [560, 90]]), // neck into the lid, right
      line(
        [[360, 90], [640, 90], [740, 250], [740, 450], [580, 540], [580, 600], [580, 540], [420, 540], [420, 600], [420, 540], [260, 450], [260, 250], [360, 90]],
        10,
      ), // pot body with two stubby feet
      line([[740, 300], [880, 220], [960, 130]], 8), // spout
    ],
    legs: [
      line([[420, 0], [400, 300], [350, 560], [300, 580]], 8), // leg, left
      line([[580, 0], [600, 300], [650, 560], [700, 580]], 8), // leg, right
      line([[250, 590], [500, 575], [750, 590]], 4), // puddle of tea
    ],
  },
};

const VELVET_STILT_WALKER: SeedCreature = {
  title: 'Velvet Stilt-Walker',
  parts: {
    head: [
      line([[360, 200], [640, 200], [580, 200], [580, 40], [420, 40], [420, 200]], 10), // top hat
      stroke(circle(500, 330, 110), 8), // face
      line([[450, 370], [475, 392], [500, 400], [525, 392], [550, 370]], 4), // smile
      line([[480, 440], [480, 600]], 6), // neck, left
      line([[520, 440], [520, 600]], 6), // neck, right
    ],
    torso: [
      line([[480, 0], [480, 80], [380, 120], [380, 500], [470, 540], [470, 600]], 8), // jacket, left
      line([[520, 0], [520, 80], [620, 120], [620, 500], [530, 540], [530, 600]], 8), // jacket, right
      line([[380, 140], [200, 300], [150, 480]], 6), // arm, left
      line(mirror([[380, 140], [200, 300], [150, 480]]), 6), // arm, right
      line([[500, 150], [500, 450]], 3), // button line
    ],
    legs: [
      line([[470, 0], [450, 590]], 6), // stilt, left
      line([[530, 0], [550, 590]], 6), // stilt, right
      line([[430, 300], [570, 300]], 4), // crossbar
      line([[420, 595], [480, 595]], 6), // foot, left
      line([[520, 595], [580, 595]], 6), // foot, right
    ],
  },
};

const CREATURES: readonly SeedCreature[] = [MOTH_BISHOP, TEAPOT_HYDRA, VELVET_STILT_WALKER];

/** Throws unless the creature meets the seed rules in design.md. */
function checkCreature(c: SeedCreature): void {
  for (const part of PARTS) {
    const n = c.parts[part].length;
    if (n < 3 || n > 5) throw new Error(`build-seed: ${c.title} ${part} has ${n} strokes, not 3 to 5`);
  }
  const reachesBand = (s: StrokeValue) => s.points.some(([, y]) => y >= NECK_TOP && y <= PART_HEIGHT);
  for (const part of ['head', 'torso'] as const) {
    if (!c.parts[part].some(reachesBand)) throw new Error(`build-seed: no ${c.title} ${part} stroke reaches the band`);
  }
  for (const [above, below] of [['head', 'torso'], ['torso', 'legs']] as const) {
    const seamXs = c.parts[above].flatMap((s) => s.points.filter(([, y]) => y === PART_HEIGHT).map(([x]) => x));
    if (seamXs.length === 0) throw new Error(`build-seed: no ${c.title} ${above} stroke ends at the seam`);
    for (const x of seamXs) {
      const met = c.parts[below].some((s) => {
        const first = s.points[0];
        return first !== undefined && first[1] <= 2 && Math.abs(first[0] - x) <= 2;
      });
      if (!met) throw new Error(`build-seed: ${c.title} ${below} has no stroke starting at x ${x}, y 0`);
    }
  }
}

export async function buildSeed(): Promise<void> {
  CREATURES.forEach(checkCreature);
  const doc = openDoc(corpseDoc, { roomId: 'corpse-gallery' });
  let ids: string[];
  let bytes: Uint8Array;
  try {
    await doc.ready;
    const creatures = doc.collection('creatures');
    ids = CREATURES.map((c) => {
      const rec = creatures.create({ title: c.title });
      for (const part of PARTS) {
        const log = rec.fields[PART_FIELDS[part].strokes];
        for (const s of c.parts[part]) log.append(s);
        rec.fields[PART_FIELDS[part].done].raise(true);
      }
      return rec.id;
    });
    bytes = doc.channel.exportUpdates();
  } finally {
    await closeDoc(doc);
  }

  const base64 = Buffer.from(bytes).toString('base64');
  const lines = base64.match(/.{1,100}/g) ?? [];
  const source = [
    '// The committed Seed_Update for corpse-gallery (design.md, "seed.ts"; Req 8.1-8.6).',
    '// These bytes were generated once by scripts/build-seed.ts with public kit APIs',
    '// only, and must never be regenerated: the record ids are random, so new bytes',
    '// would duplicate the gallery on every device that holds the old seed.',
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
    '/** The record ids of the three Seed_Creatures, in creation order. */',
    'export const SEED_CREATURE_IDS: readonly string[] = Object.freeze([',
    ...ids.map((id) => `  '${id}',`),
    ']);',
    '',
  ].join('\n');

  const target = fileURLToPath(new URL('../src/seed.ts', import.meta.url));
  writeFileSync(target, source, 'utf8');
  console.log(`build-seed: wrote ${ids.length} creatures (${ids.join(', ')}), ${bytes.length} bytes to ${target}`);
}
