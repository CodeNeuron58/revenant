import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveSyncUrl } from './sync-url';

// Fixed seed so failures replay (testing steering).
const P3 = { seed: 0x5e3c0, numRuns: 200 } as const;

/** Toggles the case of each letter by a generated mask. */
const mixedCase = (word: string) =>
  fc
    .array(fc.boolean(), { minLength: word.length, maxLength: word.length })
    .map((mask) => Array.from(word, (ch, i) => (mask[i] ? ch.toUpperCase() : ch)).join(''));

const rest = fc
  .tuple(
    fc.stringMatching(/^[a-z][a-z0-9]{0,10}(\.[a-z]{2,5})?$/),
    fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
    fc.stringMatching(/^(\/[a-z0-9]{0,6}){0,3}$/),
  )
  .map(([host, port, path]) => `://${host}${port === undefined ? '' : `:${port}`}${path}`);

type Case = { kind: 'any' | 'ws' | 'other' | 'spaced'; raw: string | undefined };

const cases: fc.Arbitrary<Case> = fc.oneof(
  fc.string().map((raw): Case => ({ kind: 'any', raw })),
  fc.constant<Case>({ kind: 'any', raw: undefined }),
  fc.constant<Case>({ kind: 'any', raw: '' }),
  fc
    .tuple(fc.constantFrom('ws', 'wss').chain(mixedCase), rest)
    .map(([s, r]): Case => ({ kind: 'ws', raw: s + r })),
  fc
    .tuple(fc.constantFrom('http', 'https', 'ftp', 'file', 'mailto', 'wsx', 'w').chain(mixedCase), rest)
    .map(([s, r]): Case => ({ kind: 'other', raw: s + r })),
  fc
    .tuple(fc.constantFrom('ws', 'wss', 'https'), rest)
    .map(([s, r]): Case => ({ kind: 'spaced', raw: ' ' + s + r })),
);

/** The rule in design.md: `new URL(raw)` parses and its protocol is ws: or wss:. */
function isWsUrl(raw: string): boolean {
  try {
    const p = new URL(raw).protocol;
    return p === 'ws:' || p === 'wss:';
  } catch {
    return false;
  }
}

describe('Feature: exquisite-corpse, Property 3: Sync_Url resolution', () => {
  /** **Validates: Requirements 2.2, 2.3, 2.4** */
  it('returns serverUrl exactly for ws:/wss: URLs and warns exactly for other present values', () => {
    fc.assert(
      fc.property(cases, ({ kind, raw }) => {
        const r = resolveSyncUrl(raw);
        expect(r.serverUrl).not.toBe('');
        if (raw === undefined || raw === '') {
          expect(r).toEqual({ warn: false });
          return;
        }
        const valid = isWsUrl(raw);
        if (kind === 'ws') expect(valid).toBe(true);
        if (kind === 'other') expect(valid).toBe(false);
        if (valid) expect(r).toEqual({ serverUrl: raw, warn: false });
        else {
          expect(r).toEqual({ warn: true });
          expect(r).not.toHaveProperty('serverUrl');
        }
      }),
      P3,
    );
  });
});
