import { describe, expect, it } from 'vitest';
import { claimant, creature, entry, stroke } from './creature-fixtures.test-util';
import {
  buildScreen,
  compareCreatures,
  deviceLabel,
  displayTitle,
  normalizeTitle,
  partStatus,
  partView,
  playView,
  type CorpseSchema,
  type CreatureValues,
} from './creature-model';
import type { FieldValues } from '@revenant/kit';
import { extractNeckStrip } from './neck-strip';

const ME = 'dev-me0001';
const OTHER = 'dev-ot0002';

const bandStroke = stroke([
  [100, 500, 0.5],
  [120, 560, 0.5],
  [140, 590, 0.5],
]);
const topStroke = stroke([
  [10, 10, 0.5],
  [20, 20, 0.5],
]);

function screenOf(creatures: Record<string, CreatureValues>): FieldValues<CorpseSchema> {
  return { creatures } as unknown as FieldValues<CorpseSchema>;
}

describe('partStatus', () => {
  it('is free with no artist and not done', () => {
    expect(partStatus(creature(), 'head')).toBe('free');
  });
  it('is claimed with an artist and no shown strokes', () => {
    const c = creature({ head: { claims: [claimant(ME)], entries: [entry(OTHER, topStroke)] } });
    expect(partStatus(c, 'head')).toBe('claimed');
  });
  it('is in-progress with an artist and shown strokes', () => {
    const c = creature({ head: { claims: [claimant(ME)], entries: [entry(ME, topStroke)] } });
    expect(partStatus(c, 'head')).toBe('in-progress');
  });
  it('is done when the done flag is true, even with no artist', () => {
    expect(partStatus(creature({ head: { done: true } }), 'head')).toBe('done');
  });
});

describe('deviceLabel', () => {
  it("is 'You' for this device and 'Ghost ' + 6 chars otherwise", () => {
    expect(deviceLabel(ME, ME)).toBe('You');
    expect(deviceLabel('abcdef123456', ME)).toBe('Ghost abcdef');
  });
});

describe('titles', () => {
  it('normalizeTitle trims and cuts to 60 code points', () => {
    expect(normalizeTitle('  Moth  ')).toBe('Moth');
    expect(normalizeTitle('😀'.repeat(70))).toBe('😀'.repeat(60));
    expect(normalizeTitle('a'.repeat(59) + ' b')).toBe('a'.repeat(59));
  });
  it('displayTitle falls back for an empty title', () => {
    expect(displayTitle('abcdef-123', '')).toBe('Untitled creature abcdef');
    expect(displayTitle('abcdef-123', 'Moth')).toBe('Moth');
  });
});

describe('controls', () => {
  it('a done Part with no artist has canClaim false and shows every entry count', () => {
    const c = creature({ head: { done: true, entries: [entry(OTHER, topStroke), entry(ME, topStroke)] } });
    const v = partView(c, 'head', ME);
    expect(v.canClaim).toBe(false);
    expect(v.strokeCount).toBe(2);
  });
  it('a device that owns another Part cannot claim', () => {
    const c = creature({ head: { claims: [claimant(ME)] } });
    expect(partView(c, 'torso', ME).canClaim).toBe(false);
    expect(partView(c, 'torso', OTHER).canClaim).toBe(true);
  });
  it('canDone needs own, not done, and shown strokes', () => {
    const empty = creature({ head: { claims: [claimant(ME)] } });
    expect(partView(empty, 'head', ME)).toMatchObject({ canDraw: true, canDone: false });
    const drawn = creature({ head: { claims: [claimant(ME)], entries: [entry(ME, topStroke)] } });
    expect(partView(drawn, 'head', ME)).toMatchObject({ canDraw: true, canDone: true });
    expect(partView(drawn, 'head', OTHER)).toMatchObject({ canDraw: false, canDone: false, strokes: null });
  });
});

describe('neck strip', () => {
  it('changes after a stroke is added to the Part above', () => {
    const before = creature({ head: { claims: [claimant(OTHER)] }, torso: { claims: [claimant(ME)] } });
    expect(partView(before, 'torso', ME).neckStrip).toEqual([]);
    const after = creature({
      head: { claims: [claimant(OTHER)], entries: [entry(OTHER, bandStroke)] },
      torso: { claims: [claimant(ME)] },
    });
    const strip = partView(after, 'torso', ME).neckStrip;
    expect(strip).toEqual(extractNeckStrip([bandStroke]));
    expect(strip).toHaveLength(1);
    expect(partView(after, 'head', OTHER).neckStrip).toBeNull();
  });
});

describe('conflict card', () => {
  it('lists every claimant in record order, marks the winner and counts hidden strokes', () => {
    const c = creature({
      head: {
        claims: [claimant(OTHER, 2), claimant(ME, 1)],
        entries: [entry(ME, topStroke), entry(OTHER, topStroke), entry(OTHER, topStroke), entry('dev-x', topStroke)],
      },
    });
    const card = partView(c, 'head', ME).conflict;
    expect(card?.claimants).toEqual([
      { id: ME, label: 'You', won: true },
      { id: OTHER, label: 'Ghost dev-ot', won: false },
    ]);
    expect(card?.hiddenCount).toBe(2);
    expect(card?.hiddenText).toBe('2 strokes by other claimants are kept on this device and not shown.');
  });
});

describe('ordering and screen', () => {
  it("'Zebra' sorts before 'apple'", () => {
    expect(compareCreatures({ id: 'b', title: 'Zebra' }, { id: 'a', title: 'apple' })).toBe(-1);
  });

  it('an untitled creature sorts by its fallback text', () => {
    const done = { done: true };
    const screen = buildScreen(
      screenOf({
        zzz111: creature({ title: 'Untitled creature b', head: done, torso: done, legs: done }),
        aaa222: creature({ title: '', head: done, torso: done, legs: done }),
        mmm333: creature({ title: 'Untitled creature z', head: done, torso: done, legs: done }),
      }),
      ME,
      null,
    );
    expect(screen.gallery.map((g) => g.title)).toEqual([
      'Untitled creature aaa222',
      'Untitled creature b',
      'Untitled creature z',
    ]);
  });

  it('splits revealed and in-progress creatures and selects by id', () => {
    const done = { done: true };
    const values = screenOf({
      r: creature({ title: 'R', head: done, torso: done, legs: done }),
      p: creature({ title: 'P', head: done }),
    });
    const screen = buildScreen(values, ME, 'p');
    expect(screen.gallery.map((g) => g.id)).toEqual(['r']);
    expect(screen.inProgress.map((g) => g.id)).toEqual(['p']);
    expect(screen.play?.id).toBe('p');
    expect(buildScreen(values, ME, 'nope').play).toBeNull();
    expect(buildScreen(values, ME, null).play).toBeNull();
  });

  it('shows every stroke at the reveal', () => {
    const done = { done: true };
    const c = creature({
      head: { ...done, entries: [entry(OTHER, topStroke)] },
      torso: { ...done, claims: [claimant(OTHER)], entries: [entry(OTHER, bandStroke), entry(ME, topStroke)] },
      legs: done,
    });
    const v = playView('x', c, ME);
    expect(v.reveal).toEqual({ head: [topStroke], torso: [bandStroke], legs: [] });
    expect(v.parts.map((p) => p.strokes)).toEqual([[topStroke], [bandStroke], []]);
    expect(v.parts.every((p) => p.neckStrip === null)).toBe(true);
  });
});
