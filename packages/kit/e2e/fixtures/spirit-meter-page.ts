// Spirit Meter fixture page (task 17.6): the real `<SpiritMeter>` rendered by
// react-dom beside a few edit controls bound to the fixture board. Query:
// `room` (default a fresh UUID) and `server` (a ws:// URL, `none` for no
// sync, default the test sync server). A MutationObserver records every
// change inside the meter's live region and count text from the first render.
// Written with `createElement` so the e2e tsconfig (`**/*.ts`) type-checks it.
import { createElement as h, type ChangeEvent, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { openDoc, SpiritMeter, useDocValues, type RevenantDoc } from '../../src/index';
import '../../src/spirit-meter/spirit-meter.css';
import { SYNC_SERVER_URL } from '../env';
import { fixtureBoard } from './fixture-board.doc';
import type { FixtureSchema } from './revenant-window';
import type { MeterRecord } from './spirit-meter-window';
import './spirit-meter-window';

const query = new URLSearchParams(window.location.search);
const roomId = query.get('room') ?? crypto.randomUUID();
const serverParam = query.get('server');
const serverUrl = serverParam === 'none' ? undefined : (serverParam ?? SYNC_SERVER_URL);
const doc = openDoc(fixtureBoard, serverUrl === undefined ? { roomId } : { roomId, serverUrl });

function Board({ doc }: { doc: RevenantDoc<FixtureSchema> }): ReactElement {
  const values = useDocValues(doc);
  const items = doc.collection('items').ids().length;
  return h(
    'main',
    null,
    h('h1', null, 'Spirit Meter fixture'),
    h('div', { id: 'meter-host' }, h(SpiritMeter, { doc })),
    h(
      'section',
      { 'aria-labelledby': 'board-heading' },
      h('h2', { id: 'board-heading' }, 'Board'),
      h('label', { htmlFor: 'title-input' }, 'Board title'),
      h('input', {
        id: 'title-input',
        type: 'text',
        value: values.title,
        onChange: (e: ChangeEvent<HTMLInputElement>) => doc.fields.title.set(e.currentTarget.value),
      }),
      h('p', { id: 'headcount' }, `Headcount: ${values.headcount}`),
      h('button', { id: 'add-person', type: 'button', onClick: () => doc.fields.headcount.increment(1) }, 'Add one person'),
      h('p', { id: 'item-count' }, `Items: ${items}`),
      h('button', { id: 'add-item', type: 'button', onClick: () => doc.collection('items').create({ label: 'tent' }) }, 'Add a tent'),
    ),
  );
}

const host = document.getElementById('root');
if (host === null) throw new Error('spirit-meter.html has no #root');
const liveRecords: MeterRecord[] = [];
const countRecords: MeterRecord[] = [];

const root = createRoot(host);
flushSync(() => root.render(h(Board, { doc })));

const meter = host.querySelector('.rv-spirit-meter');
if (meter === null) throw new Error('Spirit Meter did not render');
const touches = (records: MutationRecord[], selector: string): boolean => {
  const el = meter.querySelector(selector);
  return records.some(
    (r) =>
      (el !== null && el.contains(r.target)) ||
      [...r.addedNodes, ...r.removedNodes].some((n) => n instanceof Element && (n.matches(selector) || n.querySelector(selector) !== null)),
  );
};
new MutationObserver((records) => {
  const at = performance.now();
  if (touches(records, '[aria-live]')) {
    liveRecords.push({ text: meter.querySelector('[aria-live]')?.textContent ?? '', at });
  }
  if (touches(records, '.rv-spirit-meter__count')) {
    countRecords.push({ text: meter.querySelector('.rv-spirit-meter__count')?.textContent ?? '', at });
  }
}).observe(meter, { subtree: true, childList: true, characterData: true, attributes: true });

window.spiritMeterPage = { doc, roomId, liveRecords, countRecords };
