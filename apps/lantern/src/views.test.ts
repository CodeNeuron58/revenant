// Hook-free Lantern views, checked by walking the element tree they return
// (no DOM), as packages/kit/src/spirit-meter/spirit-meter.test.ts does.
// App itself calls hooks and is not rendered here.
import { closeDoc, openDoc, SpiritMeter, type Claimant, type ConnectionState, type SyncStatus } from '@revenant/kit';
import { createElement } from 'react';
import { afterAll, describe, expect, it } from 'vitest';
import { AddNeedForm, EMPTY_NEED_DRAFT } from './AddNeedForm';
import { Board, OPENING_TEXT, type BoardProps } from './Board';
import { campDoc } from './camp.doc';
import type { FormatTime, ResolveName } from './claims';
import { BOARD_HEADER } from './csv';
import type { DeliveryEntry } from './deliveries';
import { DeliveryLog } from './DeliveryLog';
import { boardExport } from './export-files';
import { Header, type HeaderProps } from './Header';
import type { NeedHandlers } from './NeedCard';
import { Screen, type ScreenProps } from './Screen';
import type { BoardNeedRow } from './screen-model';
import { accessibleName, hosts, inside, isControl, text, type Host } from './tree-walk.test-util';
import { DELIVERY_LIMIT_MESSAGE, NAME_LIMIT_MESSAGE, TITLE_LIMIT_MESSAGE } from './validation';

const resolve: ResolveName = (id) => `Name-${id}`;
const formatTime: FormatTime = (at) => `t${at}`;
const noop = () => {};
const handlers: NeedHandlers = { onStep: noop, onRaise: noop, onClaim: noop, onDeliveryDraft: noop, onDeliver: noop };

const A: Claimant = { claimId: 'c1', deviceId: 'dev-a', at: 100 };
const B: Claimant = { claimId: 'c2', deviceId: 'dev-b', at: 200 };

const WATER: BoardNeedRow = {
  id: 'w',
  title: 'Drinking water',
  unit: 'litres',
  needed: 200,
  urgency: 3,
  claim: { winner: null, conflict: null },
};
const ROPE: BoardNeedRow = {
  id: 'r',
  title: 'Rope',
  unit: 'metres',
  needed: 30,
  urgency: 0,
  claim: { winner: A, conflict: null },
};
const TARPS: BoardNeedRow = {
  id: 't',
  title: 'Tarps',
  unit: 'pieces',
  needed: -4,
  urgency: 2,
  claim: { winner: A, conflict: { field: 'needs/t/courier', winner: A, claimants: [A, B] } },
};
const NEEDS = [TARPS, ROPE, WATER];

function boardProps(patch: Partial<BoardProps> = {}): BoardProps {
  return {
    ready: true,
    needs: NEEDS,
    resolve,
    formatTime,
    claimNotes: {},
    deliveryDrafts: {},
    deliveryErrors: {},
    handlers,
    ...patch,
  };
}

const STATUS: SyncStatus = { connection: 'offline', unsentCount: 7, lastSyncAt: null, storageFailure: null };

// A real doc, only so the SpiritMeter element has a valid prop. The walker never calls SpiritMeter.
const meterDoc = openDoc(campDoc, { roomId: 'camp-views-test' });
afterAll(() => closeDoc(meterDoc));

function headerProps(patch: Partial<HeaderProps> = {}): HeaderProps {
  return {
    displayName: 'Asha',
    nameDraft: '',
    nameError: null,
    onNameDraft: noop,
    onSaveName: noop,
    status: STATUS,
    spiritMeter: createElement(SpiritMeter, { doc: meterDoc }),
    ...patch,
  };
}

function screenProps(status: SyncStatus, board: Partial<BoardProps> = {}): ScreenProps {
  return {
    header: headerProps({ status }),
    addNeed: { draft: EMPTY_NEED_DRAFT, errors: {}, onChange: noop, onSubmit: noop },
    board: boardProps(board),
    log: { entries: [], needs: {}, resolve, formatTime },
    exports: { onExportBoard: noop, onExportLog: noop },
  };
}

const cardOf = (id: string) => (h: Host) => h.type === 'li' && h.props['data-need-id'] === id;
const cardIds = (nodes: Host[]) => nodes.filter((h) => h.props.className === 'need-card').map((h) => h.props['data-need-id']);

describe('Board', () => {
  it('shows only the opening text until the doc is ready', () => {
    const nodes = hosts(createElement(Board, boardProps({ ready: false })));
    expect(OPENING_TEXT).toBe("Opening this device's copy\u2026");
    expect(nodes.some((h) => text(h.props.children) === OPENING_TEXT)).toBe(true);
    expect(cardIds(nodes)).toEqual([]);
  });

  it('shows active needs in board order, then the Met_Section', () => {
    const el = createElement(Board, boardProps());
    const nodes = hosts(el);
    expect(nodes.some((h) => text(h.props.children) === OPENING_TEXT)).toBe(false);
    expect(cardIds(nodes)).toEqual(['w', 'r', 't']);
    expect(cardIds(inside(el, (h) => h.props.className === 'met-section'))).toEqual(['t']);
    expect(cardIds(inside(el, (h) => h.props.className === 'board__active'))).toEqual(['w', 'r']);
  });

  it('shows title, quantity, unit, urgency label and claim status on each card', () => {
    const el = createElement(Board, boardProps());
    const water = text(hosts(el).find(cardOf('w'))?.props.children);
    expect(water).toContain('Drinking water');
    expect(water).toContain('200 litres');
    expect(water).toContain('Urgency: critical');
    expect(water).toContain("I'll deliver this");
    const rope = text(hosts(el).find(cardOf('r'))?.props.children);
    expect(rope).toContain('Urgency: low');
    expect(rope).toContain('Claimed by Name-dev-a at t100');
    expect(rope).not.toContain("I'll deliver this");
    const tarps = text(hosts(el).find(cardOf('t'))?.props.children);
    expect(tarps).toContain('0 pieces');
    expect(tarps).toContain('over by 4');
    expect(tarps).toContain('Urgency: high');
  });

  it('shows "Already claimed by" from the claim note', () => {
    const el = createElement(Board, boardProps({ claimNotes: { w: 'Already claimed by Name-dev-b' } }));
    expect(text(hosts(el).find(cardOf('w'))?.props.children)).toContain('Already claimed by Name-dev-b');
  });

  it('gives every control on a card an accessible name holding the need title', () => {
    const el = createElement(Board, boardProps());
    for (const need of NEEDS) {
      const card = inside(el, cardOf(need.id));
      const controls = card.filter(isControl);
      expect(controls.length).toBeGreaterThanOrEqual(6);
      for (const c of controls) expect(accessibleName(c, card)).toContain(need.title);
    }
  });

  it('offers only urgency levels above the current one', () => {
    const el = createElement(Board, boardProps());
    const options = (id: string) =>
      inside(el, cardOf(id))
        .filter((h) => h.type === 'option')
        .map((h) => h.props.value);
    expect(options('r')).toEqual(['', '1', '2', '3']);
    expect(options('t')).toEqual(['', '3']);
    expect(options('w')).toEqual([]);
  });

  it('disables a negative step only when stepEnabled says so', () => {
    const tarps = inside(createElement(Board, boardProps()), cardOf('t'));
    const step = (label: string) => tarps.find((h) => h.props['aria-label'] === label)?.props.disabled;
    expect(step('Decrease Tarps by 5')).toBe(true);
    expect(step('Decrease Tarps by 1')).toBe(true);
    expect(step('Increase Tarps by 1')).toBe(false);
    expect(step('Increase Tarps by 5')).toBe(false);
  });

  it('keeps the Conflict_Card on a met need inside a polite live region', () => {
    const tarps = inside(createElement(Board, boardProps()), cardOf('t'));
    const live = tarps.filter((h) => h.props['aria-live'] !== undefined);
    expect(live).toHaveLength(1);
    expect(live[0]?.props['aria-live']).toBe('polite');
    const card = text(live[0]?.props.children);
    expect(card).toContain('Name-dev-a, t100 (winner)');
    expect(card).toContain('Name-dev-b, t200');
    expect(card).toContain('Check with Name-dev-a before delivering.');
  });
});

describe('Header', () => {
  it('holds the SpiritMeter, the display name and the unsent count from the status prop', () => {
    const nodes = hosts(createElement(Header, headerProps({ status: { ...STATUS, unsentCount: 42 } })));
    expect(nodes.filter((h) => h.type === 'SpiritMeter')).toHaveLength(1);
    expect(nodes.find((h) => h.props.className === 'lantern-header__unsent')?.props.children).toBe('42 unsent edits');
    expect(nodes.some((h) => text(h.props.children) === 'You are Asha')).toBe(true);
  });
});

describe('Screen', () => {
  const states: ConnectionState[] = ['offline', 'connecting', 'online'];

  it.each(states)('disables no control and shows no spinner or overlay while %s', (connection) => {
    // Every need has needed >= 5, so stepEnabled allows every step.
    const nodes = hosts(createElement(Screen, screenProps({ ...STATUS, connection }, { needs: [WATER, ROPE] })));
    const controls = nodes.filter(isControl);
    expect(controls.length).toBeGreaterThan(10);
    for (const c of controls) expect(c.props.disabled ?? false).toBe(false);
    for (const h of nodes) expect(String(h.props.className ?? '')).not.toMatch(/spinner|overlay|modal/);
  });

  it('keeps every control enabled before the doc is ready', () => {
    const nodes = hosts(createElement(Screen, screenProps(STATUS, { ready: false })));
    expect(nodes.some((h) => text(h.props.children) === OPENING_TEXT)).toBe(true);
    for (const c of nodes.filter(isControl)) expect(c.props.disabled ?? false).toBe(false);
  });

  it('gives every button, input and select a touch target of at least 44 by 44 CSS px', () => {
    const nodes = hosts(createElement(Screen, screenProps(STATUS)));
    const controls = nodes.filter(isControl);
    expect(controls.length).toBeGreaterThan(10);
    for (const c of controls) {
      const style = c.props.style as { minWidth?: number; minHeight?: number } | undefined;
      expect(style?.minWidth ?? 0).toBeGreaterThanOrEqual(44);
      expect(style?.minHeight ?? 0).toBeGreaterThanOrEqual(44);
    }
  });

  it('shows the Spirit_Meter and both export buttons on the one screen', () => {
    const nodes = hosts(createElement(Screen, screenProps(STATUS)));
    expect(nodes.filter((h) => h.type === 'SpiritMeter')).toHaveLength(1);
    const buttons = nodes.filter((h) => h.type === 'button').map((h) => text(h.props.children));
    expect(buttons).toContain('Export board CSV');
    expect(buttons).toContain('Export delivery log CSV');
  });
});

describe('validation messages', () => {
  function expectMessageAfter(nodes: Host[], inputId: string, message: string) {
    const i = nodes.findIndex((h) => (h.type === 'input' || h.type === 'select') && h.props.id === inputId);
    expect(i).toBeGreaterThanOrEqual(0);
    const next = nodes[i + 1];
    expect(next?.type).toBe('p');
    expect(text(next?.props.children)).toBe(message);
    expect(nodes[i]?.props['aria-describedby']).toBe(next?.props.id);
  }

  it('shows the add-need limit next to its input', () => {
    const nodes = hosts(
      createElement(AddNeedForm, { draft: EMPTY_NEED_DRAFT, errors: { title: TITLE_LIMIT_MESSAGE }, onChange: noop, onSubmit: noop }),
    );
    expectMessageAfter(nodes, 'add-need-title', TITLE_LIMIT_MESSAGE);
    expect(nodes.filter((h) => h.props.className === 'field-error')).toHaveLength(1);
  });

  it('shows the delivery limit next to the need delivery input', () => {
    const nodes = hosts(createElement(Board, boardProps({ deliveryErrors: { r: DELIVERY_LIMIT_MESSAGE } })));
    expectMessageAfter(nodes, 'deliver-r', DELIVERY_LIMIT_MESSAGE);
  });

  it('shows the name limit next to the name input', () => {
    const nodes = hosts(createElement(Header, headerProps({ nameError: NAME_LIMIT_MESSAGE })));
    expectMessageAfter(nodes, 'lantern-name', NAME_LIMIT_MESSAGE);
  });
});

describe('DeliveryLog', () => {
  it('lists newest first and shows "Unknown need" for a need the doc lacks', () => {
    const entries: DeliveryEntry[] = [
      { id: 'e1', at: 100, by: 'dev-a', value: { needId: 'w', quantity: 5 } },
      { id: 'e2', at: 300, by: 'dev-b', value: { needId: 'gone', quantity: 2 } },
      { id: 'e3', at: 200, by: 'dev-a', value: { needId: 'r', quantity: 1 } },
    ];
    const needs = { w: { title: 'Drinking water', unit: 'litres' }, r: { title: 'Rope', unit: 'metres' } };
    const rows = hosts(createElement(DeliveryLog, { entries, needs, resolve, formatTime })).filter((h) => h.type === 'li');
    expect(rows.map((h) => h.props['data-entry-id'])).toEqual(['e2', 'e3', 'e1']);
    expect(text(rows[0]?.props.children)).toBe('t300 \u00b7 Unknown need \u00b7 2 \u00b7 Name-dev-b');
    expect(text(rows[2]?.props.children)).toBe('t100 \u00b7 Drinking water \u00b7 5 litres \u00b7 Name-dev-a');
  });
});

describe('boardExport', () => {
  it('builds the board CSV and filename from local rows', () => {
    const file = boardExport(NEEDS, resolve, new Date(2026, 9, 31, 7, 5));
    expect(file.filename).toBe('lantern-camp-7-board-20261031-0705.csv');
    expect(file.text.startsWith(BOARD_HEADER.join(',') + '\r\n')).toBe(true);
    expect(file.text).toContain('Name-dev-a; Name-dev-b');
  });
});
