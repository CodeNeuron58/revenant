import type { OpenOptions } from '@revenant/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { corpseDoc, type CorpseDoc } from './corpse.doc';
import { applySeed, CORPSE_ROOM_ID, openCorpseSession, ROOM_ID, type CorpseRevenantDoc } from './corpse-session';
import { SEED_UPDATE } from './seed';

// Req 2.1-2.4, 8.1-8.4. The fake opener records its arguments and returns a
// fake doc that records the onReady callback and every applyUpdate call.

class ForbiddenWebSocket {
  static constructed = 0;
  constructor() {
    ForbiddenWebSocket.constructed += 1;
    throw new Error('no WebSocket may be opened in this test');
  }
}

function fakeOpener(applyUpdate: (u: Uint8Array) => void = () => {}) {
  const calls: { def: CorpseDoc; opts: OpenOptions }[] = [];
  const ready: (() => void)[] = [];
  const applied: Uint8Array[] = [];
  const doc = {
    onReady(cb: () => void) {
      ready.push(cb);
      return () => {};
    },
    channel: {
      applyUpdate(u: Uint8Array) {
        applied.push(u);
        applyUpdate(u);
      },
    },
  } as unknown as CorpseRevenantDoc;
  const open = (def: CorpseDoc, opts: OpenOptions): CorpseRevenantDoc => {
    calls.push({ def, opts });
    return doc;
  };
  return { calls, ready, applied, doc, open };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('openCorpseSession', () => {
  it('uses the corpse-gallery room id', () => {
    expect(CORPSE_ROOM_ID).toBe('corpse-gallery');
    expect(ROOM_ID).toBe('corpse-gallery');
  });

  it.each([
    ['missing', undefined, undefined, 0],
    ['empty', '', undefined, 0],
    ['valid ws', 'ws://localhost:1234', 'ws://localhost:1234', 0],
    ['valid wss', 'wss://sync.example.org', 'wss://sync.example.org', 0],
    ['https scheme', 'https://sync.example.org', undefined, 1],
    ['garbage', 'sync server', undefined, 1],
  ] as const)('%s Sync_Url: opens once, serverUrl only when valid, warns only when invalid', (_name, raw, expected, warnings) => {
    ForbiddenWebSocket.constructed = 0;
    vi.stubGlobal('WebSocket', ForbiddenWebSocket);
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { calls, doc, open } = fakeOpener();

      expect(openCorpseSession({ syncUrl: raw, open })).toBe(doc);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.def).toBe(corpseDoc);
      expect(calls[0]?.opts.roomId).toBe('corpse-gallery');
      if (expected === undefined) expect(calls[0]?.opts).not.toHaveProperty('serverUrl');
      else expect(calls[0]?.opts.serverUrl).toBe(expected);
      expect(warn).toHaveBeenCalledTimes(warnings);
      expect(ForbiddenWebSocket.constructed).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('registers onReady right after open and applies the seed from it', () => {
    const { ready, applied, open } = fakeOpener();
    openCorpseSession({ syncUrl: undefined, open });
    expect(ready).toHaveLength(1);
    expect(applied).toHaveLength(0); // nothing before ready
    ready[0]?.();
    expect(applied).toEqual([SEED_UPDATE]);
    expect(applied[0]).toBe(SEED_UPDATE);
  });
});

describe('applySeed', () => {
  it('returns true when the update applies', () => {
    const { doc, applied } = fakeOpener();
    expect(applySeed(doc)).toBe(true);
    expect(applied[0]).toBe(SEED_UPDATE);
  });

  it('logs one console.error and returns false when applyUpdate throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { doc } = fakeOpener(() => {
      throw new Error('broken channel');
    });
    expect(applySeed(doc)).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
