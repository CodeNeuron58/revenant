import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decodeMessage,
  encodeSyncMessage,
  encodeVarUint,
  encodeVarUint8Array,
  readVarUint,
  readVarUint8Array,
  type SyncSub,
} from './wire';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const fromHex = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'hex'));

interface FixtureFrame {
  direction: string;
  type: number;
  sub: number | null;
  hex: string;
}

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'server-frames.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { frames: Record<string, FixtureFrame> };

describe('varUint', () => {
  const vectors: Array<[number, string]> = [
    [0, '00'],
    [127, '7f'],
    [128, '8001'],
    [300, 'ac02'],
    [2 ** 32, '8080808010'],
    [Number.MAX_SAFE_INTEGER, 'ffffffffffffff0f'],
  ];

  it.each(vectors)('encodes and reads %d as %s', (value, expected) => {
    const bytes = encodeVarUint(value);
    expect(hex(bytes)).toBe(expected);
    expect(readVarUint(bytes, 0)).toEqual({ value, next: bytes.length });
  });

  it('rejects values it cannot encode', () => {
    expect(() => encodeVarUint(-1)).toThrow(RangeError);
    expect(() => encodeVarUint(1.5)).toThrow(RangeError);
    expect(() => encodeVarUint(2 ** 53)).toThrow(RangeError);
  });

  it('returns null for truncated, too long or too large input', () => {
    expect(readVarUint(fromHex(''), 0)).toBeNull();
    expect(readVarUint(fromHex('80'), 0)).toBeNull();
    expect(readVarUint(fromHex('8080808080808010'), 0)).toBeNull(); // 2^53
    expect(readVarUint(fromHex('808080808080808000'), 0)).toBeNull(); // 9 bytes
  });

  it('frames a varUint8Array as length then bytes', () => {
    const bytes = encodeVarUint8Array(Uint8Array.of(1, 2, 3));
    expect(hex(bytes)).toBe('03010203');
    expect(readVarUint8Array(bytes, 0)).toEqual({ value: Uint8Array.of(1, 2, 3), next: 4 });
    expect(readVarUint8Array(fromHex('0401'), 0)).toBeNull();
  });
});

describe('server fixture frames', () => {
  it.each(Object.entries(fixture.frames))('%s decodes as recorded and re-encodes to the same bytes', (_name, frame) => {
    const decoded = decodeMessage(fromHex(frame.hex));
    expect(frame.type).toBe(0);
    if (decoded.type !== 'sync') throw new Error(`expected sync, got ${decoded.type}`);
    expect(decoded.sub).toBe(frame.sub);
    expect(hex(encodeSyncMessage(decoded.sub, decoded.payload))).toBe(frame.hex);
  });
});

describe('encodeSyncMessage / decodeMessage', () => {
  const subs: SyncSub[] = [0, 1, 2];
  const payloads = [new Uint8Array(0), Uint8Array.of(1, 2, 3, 255), new Uint8Array(200).fill(7)];

  for (const sub of subs) {
    for (const payload of payloads) {
      it(`round-trips sub ${sub} with a ${payload.length}-byte payload`, () => {
        expect(decodeMessage(encodeSyncMessage(sub, payload))).toEqual({ type: 'sync', sub, payload });
      });
    }
  }

  it('returns a copy of the payload', () => {
    const bytes = encodeSyncMessage(2, Uint8Array.of(9, 9));
    const decoded = decodeMessage(bytes);
    bytes[3] = 0;
    expect(decoded).toEqual({ type: 'sync', sub: 2, payload: Uint8Array.of(9, 9) });
  });

  it('accepts an ArrayBuffer', () => {
    const bytes = encodeSyncMessage(1, Uint8Array.of(4, 5));
    const buffer = new ArrayBuffer(bytes.length);
    new Uint8Array(buffer).set(bytes);
    expect(decodeMessage(buffer)).toEqual({ type: 'sync', sub: 1, payload: Uint8Array.of(4, 5) });
  });

  it('throws TypeError on a bad sub or payload', () => {
    expect(() => encodeSyncMessage(3 as SyncSub, new Uint8Array())).toThrow(TypeError);
    expect(() => encodeSyncMessage(0, [1, 2] as unknown as Uint8Array)).toThrow(TypeError);
  });

  it('decodes awareness and other outer types as other', () => {
    expect(decodeMessage(fromHex('01030102ff'))).toEqual({ type: 'other' });
    expect(decodeMessage(fromHex('03'))).toEqual({ type: 'other' });
    expect(decodeMessage(fromHex('ac02'))).toEqual({ type: 'other' });
  });

  it.each([
    ['empty input', ''],
    ['truncated outer type', '80'],
    ['outer type of 2^53', '8080808080808010'],
    ['missing sub', '00'],
    ['truncated sub', '0080'],
    ['unknown sub', '000300'],
    ['missing payload length', '0002'],
    ['truncated payload length', '000280'],
    ['payload length past the end', '00020301'],
    ['trailing bytes after a sync message', '0002010100'],
  ])('decodes %s as invalid', (_name, input) => {
    expect(decodeMessage(fromHex(input))).toEqual({ type: 'invalid' });
  });

  it('never throws on a non-byte input', () => {
    expect(decodeMessage('00' as unknown as Uint8Array)).toEqual({ type: 'invalid' });
  });
});
