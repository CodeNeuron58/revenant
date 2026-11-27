// Feature: kit-local-first-sync, wire codec round trip
// The design has no numbered correctness property for the wire codec; these
// properties cover task 12.2 directly.
// **Validates: Requirements 5.10, 5.11**
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_VAR_UINT_BYTES,
  SYNC_STEP_1,
  SYNC_STEP_2,
  SYNC_UPDATE,
  type SyncSub,
  decodeMessage,
  encodeSyncMessage,
  encodeVarUint,
  readVarUint,
  varUintLength,
} from './wire';

const TIMEOUT = 60_000;
const NUM_RUNS = 200;

interface FixtureFrame {
  direction: string;
  type: number;
  sub: number;
  hex: string;
}

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'server-frames.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { frames: Record<string, FixtureFrame> };
const fromHex = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'hex'));

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const concat = (...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const ab = new ArrayBuffer(bytes.length);
  new Uint8Array(ab).set(bytes);
  return ab;
};

/** Independent reference encoder: 7-bit groups, least significant first, via BigInt. */
const refVarUint = (value: number): number[] => {
  let n = BigInt(value);
  const out: number[] = [];
  while (n >= 128n) {
    out.push(Number(n & 127n) | 0x80);
    n >>= 7n;
  }
  out.push(Number(n));
  return out;
};

/** Reference encoding of `value` padded with `extra` redundant zero groups (non-minimal when extra > 0). */
const paddedVarUint = (value: number, extra: number): number[] => {
  const out = refVarUint(value);
  if (extra === 0) return out;
  out[out.length - 1] = (out[out.length - 1] ?? 0) | 0x80;
  for (let i = 1; i < extra; i += 1) out.push(0x80);
  out.push(0x00);
  return out;
};

const subArb = fc.constantFrom<SyncSub>(SYNC_STEP_1, SYNC_STEP_2, SYNC_UPDATE);
const payloadArb = fc.uint8Array({ minLength: 0, maxLength: 4096 });

/** 0, 1, 2^53 - 1 and 2^(7k) - 1, 2^(7k), 2^(7k) + 1 for every k that stays safe. */
const BOUNDARIES: number[] = [0, 1, Number.MAX_SAFE_INTEGER];
for (let k = 1; k <= 7; k += 1) {
  const p = 2 ** (7 * k);
  for (const v of [p - 1, p, p + 1]) if (v <= Number.MAX_SAFE_INTEGER) BOUNDARIES.push(v);
}
const safeNatArb = fc.oneof(
  { arbitrary: fc.constantFrom(...BOUNDARIES), weight: 2 },
  { arbitrary: fc.integer({ min: 0, max: 0xffff }), weight: 1 },
  { arbitrary: fc.maxSafeNat(), weight: 1 },
);

describe('wire codec properties', () => {
  // Property 1: sync message round trip, Uint8Array and ArrayBuffer input.
  it('decode(encodeSyncMessage(sub, p)) is { sync, sub, p } with a copied payload', () => {
    fc.assert(
      fc.property(subArb, payloadArb, (sub, payload) => {
        const encoded = encodeSyncMessage(sub, payload);
        const decoded = decodeMessage(encoded);
        expect(decoded).toEqual({ type: 'sync', sub, payload });
        if (decoded.type !== 'sync') return;
        expect(bytesEqual(decoded.payload, payload)).toBe(true);
        expect(decoded.payload.buffer).not.toBe(encoded.buffer);
        expect(decoded.payload.buffer).not.toBe(payload.buffer);

        const viaBuffer = decodeMessage(toArrayBuffer(encoded));
        expect(viaBuffer).toEqual({ type: 'sync', sub, payload });
      }),
      { seed: 1_220_201, numRuns: NUM_RUNS },
    );
  }, TIMEOUT);

  // Property 2: varUint round trip against an independent reference encoder.
  it('readVarUint(encodeVarUint(n)) gives n, varUintLength matches, bytes match the reference', () => {
    fc.assert(
      fc.property(safeNatArb, (n) => {
        const bytes = encodeVarUint(n);
        expect(readVarUint(bytes, 0)).toEqual({ value: n, next: bytes.length });
        expect(varUintLength(n)).toBe(bytes.length);
        expect(Array.from(bytes)).toEqual(refVarUint(n));
        expect(bytes.length).toBeLessThanOrEqual(MAX_VAR_UINT_BYTES);
      }),
      { seed: 1_220_202, numRuns: NUM_RUNS },
    );
  }, TIMEOUT);

  // Property 3: every strict prefix of a valid sync message is invalid.
  it('every strict prefix of a sync message decodes as invalid', () => {
    fc.assert(
      fc.property(subArb, payloadArb, fc.array(fc.nat(), { maxLength: 16 }), (sub, payload, cuts) => {
        const encoded = encodeSyncMessage(sub, payload);
        const lengths = new Set<number>();
        if (encoded.length <= 128) {
          for (let i = 0; i < encoded.length; i += 1) lengths.add(i);
        } else {
          for (let i = 0; i <= 8; i += 1) lengths.add(i);
          lengths.add(encoded.length - 1);
          for (const c of cuts) lengths.add(c % encoded.length);
        }
        for (const len of lengths) {
          expect(decodeMessage(encoded.subarray(0, len))).toEqual({ type: 'invalid' });
        }
      }),
      { seed: 1_220_203, numRuns: NUM_RUNS },
    );
  }, TIMEOUT);

  // Property 4: trailing bytes after a sync message make it invalid.
  it('a sync message followed by extra bytes decodes as invalid', () => {
    fc.assert(
      fc.property(
        subArb,
        fc.uint8Array({ maxLength: 512 }),
        fc.uint8Array({ minLength: 1, maxLength: 16 }),
        (sub, payload, extra) => {
          const bytes = concat(encodeSyncMessage(sub, payload), extra);
          expect(decodeMessage(bytes)).toEqual({ type: 'invalid' });
        },
      ),
      { seed: 1_220_204, numRuns: NUM_RUNS },
    );
  }, TIMEOUT);

  // Property 5: recorded server frames decode as recorded; their strict prefixes are invalid.
  it('server fixture frames decode as sync with the recorded sub, and their prefixes are invalid', () => {
    const frames = Object.entries(fixture.frames);
    expect(frames.length).toBeGreaterThan(0);
    fc.assert(
      fc.property(fc.constantFrom(...frames), fc.boolean(), ([name, frame], asArrayBuffer) => {
        const bytes = fromHex(frame.hex);
        const decoded = decodeMessage(asArrayBuffer ? toArrayBuffer(bytes) : bytes);
        expect(decoded.type, name).toBe('sync');
        if (decoded.type !== 'sync') return;
        expect(frame.type, name).toBe(0);
        expect(decoded.sub, name).toBe(frame.sub);
        for (let i = 0; i < bytes.length; i += 1) {
          expect(decodeMessage(bytes.subarray(0, i)), `${name} prefix ${String(i)}`).toEqual({ type: 'invalid' });
        }
      }),
      { seed: 1_220_205, numRuns: NUM_RUNS },
    );
  }, TIMEOUT);

  // Property 6: decodeMessage never throws; a sync result re-encodes to the input
  // exactly when every varUint in the input header was minimal.
  it('never throws on arbitrary bytes, and sync results re-encode to the input unless a varUint was non-minimal', () => {
    // Mostly minimal varUints, sometimes padded with redundant zero groups.
    const padArb = fc.oneof(
      { arbitrary: fc.constant(0), weight: 3 },
      { arbitrary: fc.integer({ min: 1, max: 3 }), weight: 1 },
    );
    const framedArb = fc
      .record({
        sub: fc.constantFrom(0, 1, 2),
        payload: fc.uint8Array({ maxLength: 32 }),
        padType: padArb,
        padSub: padArb,
        padLen: padArb,
        lenDelta: fc.constantFrom(0, 0, 0, -1, 1),
        tail: fc.oneof(
          { arbitrary: fc.constant(new Uint8Array(0)), weight: 3 },
          { arbitrary: fc.uint8Array({ minLength: 1, maxLength: 2 }), weight: 1 },
        ),
      })
      .map(({ sub, payload, padType, padSub, padLen, lenDelta, tail }) =>
        concat(
          paddedVarUint(0, padType),
          paddedVarUint(sub, padSub),
          paddedVarUint(Math.max(0, payload.length + lenDelta), padLen),
          payload,
          tail,
        ),
      );
    const syncLookingArb = fc
      .tuple(fc.constantFrom(0, 1, 2, 3, 0x80), fc.uint8Array({ maxLength: 32 }))
      .map(([sub, rest]) => concat([0x00, sub], rest));
    const inputArb = fc.oneof(
      { arbitrary: fc.uint8Array({ maxLength: 64 }), weight: 2 },
      { arbitrary: syncLookingArb, weight: 1 },
      { arbitrary: framedArb, weight: 2 },
    );

    const counts = { sync: 0, syncNonMinimal: 0, other: 0, invalid: 0 };
    fc.assert(
      fc.property(inputArb, (input) => {
        // A throw here fails the property, and fast-check reports the input.
        const decoded = decodeMessage(input);
        expect(['sync', 'other', 'invalid']).toContain(decoded.type);
        counts[decoded.type] += 1;
        if (decoded.type !== 'sync') return;

        // Re-read the three header varUints from the input and compare the
        // bytes each one used with its minimal length.
        const type = readVarUint(input, 0);
        const sub = type && readVarUint(input, type.next);
        const len = sub && readVarUint(input, sub.next);
        if (!type || !sub || !len) throw new Error('sync result but header varUints do not parse');
        const extraBytes =
          type.next - varUintLength(type.value) +
          (sub.next - type.next - varUintLength(sub.value)) +
          (len.next - sub.next - varUintLength(len.value));

        const reencoded = encodeSyncMessage(decoded.sub, decoded.payload);
        expect(input.length - reencoded.length).toBe(extraBytes);
        expect(bytesEqual(reencoded, input)).toBe(extraBytes === 0);
        if (extraBytes > 0) counts.syncNonMinimal += 1;
      }),
      { seed: 1_220_206, numRuns: 500 },
    );
    console.info('wire.props never-throws coverage', counts);
    expect(counts.sync).toBeGreaterThan(0);
    expect(counts.syncNonMinimal).toBeGreaterThan(0);
    expect(counts.other).toBeGreaterThan(0);
    expect(counts.invalid).toBeGreaterThan(0);
  }, TIMEOUT);

  // Property 7: a well-formed non-zero outer type decodes as other, whatever follows.
  it('a well-formed non-zero outer type decodes as other regardless of the rest', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: 1, max: 300 }), fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER })),
        fc.integer({ min: 0, max: 7 }),
        fc.uint8Array({ maxLength: 64 }),
        (outer, pad, rest) => {
          const extra = Math.min(pad, MAX_VAR_UINT_BYTES - varUintLength(outer));
          const bytes = concat(paddedVarUint(outer, extra), rest);
          expect(decodeMessage(bytes)).toEqual({ type: 'other' });
        },
      ),
      { seed: 1_220_207, numRuns: NUM_RUNS },
    );
  }, TIMEOUT);
});
