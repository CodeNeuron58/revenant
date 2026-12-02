// Fixture page: opens the fixture board from the URL query and exposes it on
// `window.revenant`. Query: `room` (default a fresh UUID) and `server`
// (a ws:// URL, `none` for no sync, default the test sync server).
import { closeDoc, openDoc } from '../../src/index';
import { SYNC_SERVER_URL } from '../env';
import { fixtureBoard } from './fixture-board.doc';
import './revenant-window';

const query = new URLSearchParams(window.location.search);
const roomId = query.get('room') ?? crypto.randomUUID();
const serverParam = query.get('server');
const serverUrl = serverParam === 'none' ? undefined : (serverParam ?? SYNC_SERVER_URL);

const doc = openDoc(fixtureBoard, serverUrl === undefined ? { roomId } : { roomId, serverUrl });

window.revenant = { doc, roomId, serverUrl, openDoc, closeDoc, fixtureBoard };

const out = document.getElementById('status');
if (out !== null) {
  doc.onSyncStatus((s) => {
    out.textContent = `${s.connection} · ${s.unsentCount} unsent`;
  });
}
