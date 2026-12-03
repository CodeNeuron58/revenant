import { closeDoc, openDoc, type OpenOptions } from '@revenant/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { campDoc, type CampDoc } from './camp.doc';
import { openCampSession, type CampRevenantDoc } from './camp-session';
import { SEED_NEED_IDS } from './seed';

// Req 2.3, 2.7, 2.8. The injected opener records the options, then opens a
// real Camp_Doc without serverUrl, so no WebSocket can ever be created.

class ForbiddenWebSocket {
  static constructed = 0;
  constructor() {
    ForbiddenWebSocket.constructed += 1;
    throw new Error('no WebSocket may be opened in this test');
  }
}

function recordingOpener() {
  const calls: OpenOptions[] = [];
  const docs: CampRevenantDoc[] = [];
  const open = (def: CampDoc, opts: OpenOptions): CampRevenantDoc => {
    calls.push(opts);
    const doc = openDoc(def, { roomId: opts.roomId });
    docs.push(doc);
    return doc;
  };
  return { calls, docs, open };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('openCampSession', () => {
  it.each([
    ['missing', undefined, undefined, 0],
    ['empty', '', undefined, 0],
    ['valid wss', 'wss://sync.example.org', 'wss://sync.example.org', 0],
    ['valid ws', 'ws://localhost:1234', 'ws://localhost:1234', 0],
    ['http scheme', 'https://sync.example.org', undefined, 1],
    ['not a URL', 'sync server', undefined, 1],
  ] as const)('%s Sync_Url: serverUrl only when valid, warns only when invalid', async (_name, raw, expected, warnings) => {
    ForbiddenWebSocket.constructed = 0;
    vi.stubGlobal('WebSocket', ForbiddenWebSocket);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { calls, docs, open } = recordingOpener();

    const doc = openCampSession({ syncUrl: raw, open });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.roomId).toBe('camp-7');
    if (expected === undefined) expect(calls[0]).not.toHaveProperty('serverUrl');
    else expect(calls[0]?.serverUrl).toBe(expected);
    expect(warn).toHaveBeenCalledTimes(warnings);

    await doc.ready;
    await Promise.resolve();
    expect(ForbiddenWebSocket.constructed).toBe(0);
    for (const d of docs) await closeDoc(d);
  });

  it('applies the seed when the doc is ready', async () => {
    const { docs, open } = recordingOpener();
    const doc = openCampSession({ syncUrl: undefined, open });
    await doc.ready;
    expect(new Set(doc.collection('needs').ids())).toEqual(new Set(SEED_NEED_IDS));
    for (const d of docs) await closeDoc(d);
  });

  it('uses campDoc as the definition', () => {
    let seen: unknown;
    const fake = (def: CampDoc, opts: OpenOptions): CampRevenantDoc => {
      seen = def;
      return openDoc(def, { roomId: opts.roomId });
    };
    const doc = openCampSession({ syncUrl: undefined, open: fake });
    expect(seen).toBe(campDoc);
    return closeDoc(doc);
  });
});
