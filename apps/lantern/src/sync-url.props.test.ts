import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveSyncUrl } from './sync-url';

// Fixed seed so any failure replays (testing steering). No examples are
// added, so every one of the runs is generated.
const PARAMS = { seed: 0x5ca1e3, numRuns: 300 } as const;

/** The scheme check openDoc applies to serverUrl. */
function isWsUrl(raw: string): boolean {
  try {
    const p = new URL(raw).protocol;
    return p === 'ws:' || p === 'wss:';
  } catch {
    return false;
  }
}

const host = fc.oneof(fc.domain(), fc.constant('localhost'), fc.ipV4());
const port = fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined });
const path = fc.array(fc.stringMatching(/^[a-z0-9-]{1,8}$/), { maxLength: 3 }).map((s) => (s.length ? '/' + s.join('/') : ''));
const urlWith = (schemes: readonly string[]) =>
  fc
    .tuple(fc.constantFrom(...schemes), host, port, path)
    .map(([scheme, h, p, rest]) => `${scheme}://${h}${p === undefined ? '' : `:${p}`}${rest}`);

const wsUrl = urlWith(['ws', 'wss', 'WS', 'Wss']);
const otherUrl = urlWith(['http', 'https', 'ftp', 'file', 'wsx', 'ws-s']);
const input = fc.oneof(
  fc.constant(undefined),
  fc.string(),
  fc.string({ unit: 'grapheme' }),
  wsUrl,
  otherUrl,
  wsUrl.map((u) => ` ${u}`),
);

describe('Feature: lantern, Property 3: Sync_Url resolution', () => {
  /** **Validates: Requirements 2.7, 2.8** */
  it('yields serverUrl iff the value is a ws:/wss: URL; warns only for a present invalid value', () => {
    fc.assert(
      fc.property(input, (raw) => {
        const r = resolveSyncUrl(raw);
        if (raw === undefined || raw === '') {
          expect(r).toEqual({ warn: false });
          expect(r).not.toHaveProperty('serverUrl');
        } else if (isWsUrl(raw)) {
          expect(r).toEqual({ serverUrl: raw, warn: false });
        } else {
          expect(r).toEqual({ warn: true });
          expect(r).not.toHaveProperty('serverUrl');
        }
        expect(r.serverUrl).not.toBe('');
      }),
      PARAMS,
    );
  });

  /** **Validates: Requirements 2.7** */
  it('accepts every generated ws:/wss: URL unchanged', () => {
    fc.assert(
      fc.property(wsUrl, (raw) => {
        expect(resolveSyncUrl(raw)).toEqual({ serverUrl: raw, warn: false });
      }),
      PARAMS,
    );
  });
});
