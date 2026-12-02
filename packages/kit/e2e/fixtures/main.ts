// Fixture page: opens the fixture board from the URL query and exposes it on
// `window.revenant`. Query: `room` (default a fresh UUID) and `server`
// (a ws:// URL, `none` for no sync, default the test sync server).
import { closeDoc, openDoc } from '../../src/index';
import { SYNC_SERVER_URL } from '../env';
import { fixtureBoard } from './fixture-board.doc';
import { allPolicies, applySeededEdits } from './seeded-edits';
import { mountSpiritMeter } from './spirit-meter-mount';
import { storeProbe } from './store-probe';
import './revenant-window';

const query = new URLSearchParams(window.location.search);
const roomId = query.get('room') ?? crypto.randomUUID();
const serverParam = query.get('server');
const serverUrl = serverParam === 'none' ? undefined : (serverParam ?? SYNC_SERVER_URL);

// Timeline of the page doc's open, for the local-first timing specs.
const timeline = { openedAt: performance.now(), readyAt: null as number | null, readyCalls: 0 };
const doc = openDoc(fixtureBoard, serverUrl === undefined ? { roomId } : { roomId, serverUrl });
doc.onReady(() => {
  timeline.readyCalls += 1;
  timeline.readyAt ??= performance.now();
});

window.revenant = {
  doc,
  roomId,
  serverUrl,
  syncServerUrl: SYNC_SERVER_URL,
  timeline,
  openDoc,
  closeDoc,
  fixtureBoard,
  allPolicies,
  applySeededEdits,
  probe: storeProbe,
  mountSpiritMeter,
};

const out = document.getElementById('status');
if (out !== null) {
  doc.onSyncStatus((s) => {
    out.textContent = `${s.connection} · ${s.unsentCount} unsent`;
  });
}
