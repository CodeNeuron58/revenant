// Hook-free views, checked by calling them as plain functions outside React
// and walking the host elements they return (design.md, Testing Strategy;
// Req 2.5, 2.7, 4.3, 4.6, 5.1, 5.6, 7.4, 9.1, 9.3, 9.4). No DOM, no renderer.
import { closeDoc, openDoc, SpiritMeter } from '@revenant/kit';
import { createElement, useState, type ReactNode } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appendStroke, claimPart, markDone, startCreature } from './actions';
import { ConflictCard } from './ConflictCard';
import { corpseDoc, type StrokeValue } from './corpse.doc';
import { claimant, creature, entry, stroke } from './creature-fixtures.test-util';
import { buildScreen, partView, type ConflictCardView, type CorpseRevenantDoc, type ScreenModel } from './creature-model';
import { CreatureCanvas } from './CreatureCanvas';
import { PartCanvas, penHandlers, type PenCallbacks, type PenEvent } from './PartCanvas';
import type { PlayDrafts, PlayHandlers } from './PlayArea';
import type { PointerSample } from './pointer';
import { OPENING_TEXT, Screen } from './Screen';
import { SEED_CREATURE_IDS, SEED_UPDATE } from './seed';
import { TOUCH_TARGET } from './touch-target';
import { accessibleName, hosts, isControl, text, type Host } from './tree-walk.test-util';

const noop = (): void => {};
const HANDLERS: PlayHandlers = {
  onTitleDraft: noop,
  onSaveTitle: noop,
  onClaim: noop,
  onDone: noop,
  onPenDown: noop,
  onPenMove: noop,
  onPenUp: noop,
  onPenCancel: noop,
};
const DRAFTS: PlayDrafts = { titleDraft: '', notes: {}, draft: null };
const STROKE: StrokeValue = { points: [[10, 20, 0.5], [30, 40, 0.5]], size: 8 };

let doc: CorpseRevenantDoc;

beforeAll(async () => {
  doc = openDoc(corpseDoc, { roomId: 'corpse-views-test' });
  await doc.ready;
  doc.channel.applyUpdate(SEED_UPDATE);
});

afterAll(async () => {
  await closeDoc(doc);
});

function screen(ready: boolean, model: ScreenModel, drafts: PlayDrafts = DRAFTS): ReactNode {
  return createElement(Screen, {
    ready,
    spiritMeter: createElement(SpiritMeter, { doc }),
    model,
    play: { ...drafts, ...HANDLERS },
    onStart: noop,
    onSelect: noop,
  });
}

function modelFor(selectedId: string | null): ScreenModel {
  return buildScreen(doc.values(), doc.deviceId, selectedId);
}

const buttonsNamed = (all: readonly Host[], name: RegExp): Host[] =>
  all.filter((h) => h.type === 'button' && name.test(accessibleName(h, all)));

const row = (all: readonly Host[], part: string): Host | undefined =>
  all.find((h) => h.type === 'li' && h.props['data-part'] === part);

function expectControlsAccessible(node: ReactNode): void {
  const all = hosts(node);
  const controls = all.filter(isControl);
  for (const c of controls) {
    expect(accessibleName(c, all).trim()).not.toBe('');
    expect(c.props.style).toMatchObject(TOUCH_TARGET);
  }
}

describe('hook-free views', () => {
  it('a hook called outside a renderer throws, so the walker would catch hook use (9.3)', () => {
    function UsesHook(): ReactNode {
      useState(0);
      return null;
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => hosts(createElement(UsesHook))).toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it('shows the opening text and the Spirit Meter leaf before ready (2.5)', () => {
    const node = screen(false, modelFor(null));
    const all = hosts(node);
    expect(all.filter((h) => h.type === 'SpiritMeter')).toHaveLength(1);
    expect(text(node)).toContain(OPENING_TEXT);
    expect(all.some((h) => h.type === 'figure')).toBe(false);
    expectControlsAccessible(node);
  });

  it('after ready shows the seed gallery, the list, the Spirit Meter, and no login or unsent count (2.5, 2.7, 9.1)', () => {
    const node = screen(true, modelFor(null));
    const all = hosts(node);
    expect(all.filter((h) => h.type === 'SpiritMeter')).toHaveLength(1);
    expect(text(node)).not.toContain(OPENING_TEXT);
    const figures = all.filter((h) => h.type === 'figure');
    expect(new Set(figures.map((f) => f.props['data-creature-id']))).toEqual(new Set(SEED_CREATURE_IDS));
    const values = doc.values().creatures;
    for (const id of SEED_CREATURE_IDS) expect(text(node)).toContain(values[id]?.title ?? '<missing>');
    expect(buttonsNamed(all, /^Start a new creature$/)).toHaveLength(1);
    expect(text(node)).not.toMatch(/log ?in|sign ?in|password|unsent/i);
    expect(all.some((h) => h.type === 'input' && h.props.type === 'password')).toBe(false);
    // No creature selected: no title control.
    expect(all.some((h) => h.type === 'input')).toBe(false);
    expectControlsAccessible(node);
  });

  it('claim, done and title controls follow the model flags (4.3, 5.1, 7.1)', () => {
    const id = startCreature(doc);
    if (id === null) throw new Error('startCreature failed');

    // Fresh creature: every Part claimable, nothing drawable, title control shown.
    let node = screen(true, modelFor(id));
    let all = hosts(node);
    expect(buttonsNamed(all, /^Claim (head|torso|legs)$/)).toHaveLength(3);
    expect(buttonsNamed(all, /^Done with/)).toHaveLength(0);
    expect(all.filter((h) => h.type === 'input' && accessibleName(h, all) === 'Creature title')).toHaveLength(1);
    expect(buttonsNamed(all, /^Save title$/)).toHaveLength(1);
    expect(all.some((h) => h.type === 'svg' && h.props.viewBox === '0 0 1000 600')).toBe(false);
    expectControlsAccessible(node);

    // Claimed head: no claim controls (own head, and one Part per device), no done yet.
    expect(claimPart(doc, id, 'head')).toEqual({ kind: 'claimed' });
    node = screen(true, modelFor(id));
    all = hosts(node);
    expect(buttonsNamed(all, /^Claim/)).toHaveLength(0);
    expect(buttonsNamed(all, /^Done with/)).toHaveLength(0);
    expect(row(all, 'head')?.props['data-artist-id']).toBe(doc.deviceId);
    expect(text(node)).toContain('artist: You');

    // One stroke: "Done with head" appears.
    expect(appendStroke(doc, id, 'head', STROKE)).toBe(true);
    node = screen(true, modelFor(id));
    all = hosts(node);
    expect(buttonsNamed(all, /^Done with head$/)).toHaveLength(1);
    expectControlsAccessible(node);

    // Done: no done control, no claim control on the finished Part.
    expect(markDone(doc, id, 'head')).toBe(true);
    node = screen(true, modelFor(id));
    all = hosts(node);
    expect(row(all, 'head')?.props['data-status']).toBe('done');
    expect(row(all, 'head')?.props['data-done']).toBe('true');
    expect(buttonsNamed(all, /^Done with/)).toHaveLength(0);
    expect(buttonsNamed(all, /^Claim head$/)).toHaveLength(0);
  });

  it('a finished seed creature offers no claim or done control and shows the stitched canvas (4.3, 7.4)', () => {
    const id = SEED_CREATURE_IDS[0];
    if (id === undefined) throw new Error('no seed id');
    const node = screen(true, modelFor(id));
    const all = hosts(node);
    const play = all.find((h) => h.type === 'section' && h.props['data-creature-id'] === id);
    expect(play).toBeDefined();
    expect(buttonsNamed(all, /^Claim/)).toHaveLength(0);
    expect(buttonsNamed(all, /^Done with/)).toHaveLength(0);
    // Three gallery canvases plus the play area's reveal; no Part canvases.
    expect(all.filter((h) => h.type === 'svg' && h.props.viewBox === '0 0 1000 1800')).toHaveLength(4);
    expect(all.some((h) => h.type === 'svg' && h.props.viewBox === '0 0 1000 600')).toBe(false);
    expectControlsAccessible(node);
  });

  it('ConflictCard lists every claimant, marks the winner and states the hidden count (4.6, 5.6)', () => {
    const card: ConflictCardView = {
      part: 'torso',
      claimants: [
        { id: 'dev-aaaaaa1', label: 'Ghost dev-aa', won: true },
        { id: doc.deviceId, label: 'You', won: false },
      ],
      hiddenCount: 2,
      hiddenText: '2 strokes by other claimants are kept on this device and not shown.',
    };
    const node = createElement(ConflictCard, { card });
    const all = hosts(node);
    expect(all[0]?.type).toBe('section');
    expect(all[0]?.props.role).toBe('status');
    const items = all.filter((h) => h.type === 'li').map((h) => text(h.props.children));
    expect(items).toEqual(['Ghost dev-aa (won)', 'You']);
    expect(text(node)).toContain(card.hiddenText);
    expect(hosts(createElement(ConflictCard, { card: null }))).toEqual([]);
  });

  it('a conflict in the model reaches the Part row (4.6)', () => {
    const local = 'dev-bbbbbb2';
    const c = creature({ head: { claims: [claimant('dev-aaaaaa1', 0), claimant(local, 1)] } });
    const pv = partView(c, 'head', local);
    expect(pv.conflict).not.toBeNull();
    const node = createElement(ConflictCard, { card: pv.conflict });
    expect(text(node)).toContain('Ghost dev-aa (won)');
    expect(text(node)).toContain('You');
  });

  it('CreatureCanvas stacks the Parts at 0, 600 and 1200 in a 1000 × 1800 viewBox (7.4)', () => {
    const node = createElement(CreatureCanvas, { title: 'T', reveal: { head: [STROKE], torso: [STROKE], legs: [] } });
    const all = hosts(node);
    expect(all[0]?.type).toBe('svg');
    expect(all[0]?.props.viewBox).toBe('0 0 1000 1800');
    expect(all.filter((h) => h.type === 'g').map((h) => [h.props['data-part'], h.props.transform])).toEqual([
      ['head', 'translate(0 0)'],
      ['torso', 'translate(0 600)'],
      ['legs', 'translate(0 1200)'],
    ]);
    expect(all.filter((h) => h.type === 'path')).toHaveLength(2);
  });

  describe('PartCanvas', () => {
    const base = {
      part: 'torso' as const,
      strokes: [STROKE],
      draft: null,
      onPenDown: noop,
      onPenMove: noop,
      onPenUp: noop,
      onPenCancel: noop,
    };
    const POINTER_PROPS = ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel'];

    it('shows the Neck_Strip svg only when neckStrip is non-null', () => {
      const without = hosts(createElement(PartCanvas, { ...base, neckStrip: null, canDraw: true }));
      expect(without.filter((h) => h.type === 'svg').map((h) => h.props.viewBox)).toEqual(['0 0 1000 600']);
      const strip = [{ points: [[5, 10, 0.5] as [number, number, number]], size: 8 }];
      const withStrip = hosts(createElement(PartCanvas, { ...base, neckStrip: strip, canDraw: true }));
      const svgs = withStrip.filter((h) => h.type === 'svg');
      expect(svgs.map((h) => h.props.viewBox)).toEqual(['0 0 1000 60', '0 0 1000 600']);
      expect(typeof svgs[0]?.props['aria-label']).toBe('string');
      expect(svgs[1]?.props['data-stroke-count']).toBe(1);
      expect(svgs[1]?.props.style).toMatchObject({ touchAction: 'none' });
    });

    it('the model gives a Neck_Strip to an own torso and none to an own head', () => {
      const local = 'dev-aaaaaa1';
      const headStroke = stroke([[100, 500, 0.5], [120, 560, 0.5]]);
      const torso = partView(creature({ head: { entries: [entry('x', headStroke)], done: true }, torso: { claims: [claimant(local)] } }), 'torso', local);
      expect(torso.neckStrip).not.toBeNull();
      const head = partView(creature({ head: { claims: [claimant(local)] } }), 'head', local);
      expect(head.neckStrip).toBeNull();
    });

    it('attaches pointer handlers only when canDraw', () => {
      const surface = (canDraw: boolean) =>
        hosts(createElement(PartCanvas, { ...base, neckStrip: null, canDraw })).find(
          (h) => h.type === 'svg' && h.props.viewBox === '0 0 1000 600',
        );
      const off = surface(false);
      for (const k of POINTER_PROPS) expect(off?.props[k]).toBeUndefined();
      const on = surface(true);
      for (const k of POINTER_PROPS) expect(typeof on?.props[k]).toBe('function');
    });

    it('pointer props hand samples to the callbacks and survive a throwing pointer capture', () => {
      const calls: string[] = [];
      const samples: PointerSample[] = [];
      const cb: PenCallbacks = {
        onPenDown: (part, s) => {
          calls.push('down:' + part);
          samples.push(s);
        },
        onPenMove: (part, s) => {
          calls.push('move:' + part);
          samples.push(s);
        },
        onPenUp: (part) => calls.push('up:' + part),
        onPenCancel: (part) => calls.push('cancel:' + part),
      };
      const rect = { left: 10, top: 20, width: 500, height: 300 };
      const captured: number[] = [];
      const event = (throwOnCapture: boolean): PenEvent => ({
        clientX: 60,
        clientY: 80,
        pressure: 0.5,
        pointerId: 7,
        currentTarget: {
          getBoundingClientRect: () => rect,
          setPointerCapture: (id) => {
            if (throwOnCapture) throw new Error('inactive pointer');
            captured.push(id);
          },
        },
      });
      const h = penHandlers('legs', cb);
      h.onPointerDown(event(false));
      h.onPointerDown(event(true));
      h.onPointerDown({ ...event(false), currentTarget: { getBoundingClientRect: () => rect } });
      h.onPointerMove(event(false));
      h.onPointerUp(event(false));
      h.onPointerCancel(event(false));
      expect(calls).toEqual(['down:legs', 'down:legs', 'down:legs', 'move:legs', 'up:legs', 'cancel:legs']);
      expect(captured).toEqual([7]);
      expect(samples[0]).toEqual({ clientX: 60, clientY: 80, pressure: 0.5, rect });
    });
  });
});
