/**
 * Hand-written wire codec for the stock `@y/websocket-server` (Req 5.11).
 *
 * Byte layout matches lib0's encoding, so the stock server reads it unchanged:
 * - varUint: 7-bit groups, least significant first, high bit 0x80 means
 *   "another group follows".
 * - varUint8Array: varUint length, then that many bytes.
 * - Message: varUint outer type (0 sync, 1 awareness, ...). A sync message
 *   continues with a varUint sub-type (0 step 1, 1 step 2, 2 update) and a
 *   varUint8Array payload.
 *
 * No lib0, y-protocols, y-websocket or ws import.
 */

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;

export const SYNC_STEP_1 = 0;
export const SYNC_STEP_2 = 1;
export const SYNC_UPDATE = 2;

export type SyncSub = typeof SYNC_STEP_1 | typeof SYNC_STEP_2 | typeof SYNC_UPDATE;

/**
 * 2^53 - 1 needs 53 bits, which is 8 groups of 7 bits. A varUint that has
 * not ended after 8 bytes, or whose value exceeds `Number.MAX_SAFE_INTEGER`,
 * is rejected.
 */
export const MAX_VAR_UINT_BYTES = 8;

export type DecodedMessage =
  | { readonly type: 'sync'; readonly sub: SyncSub; readonly payload: Uint8Array }
  | { readonly type: 'other' }
  | { readonly type: 'invalid' };

/** A value read at `pos`, with the offset of the next unread byte. */
export interface Read<T> {
  readonly value: T;
  readonly next: number;
}

const INVALID: DecodedMessage = Object.freeze({ type: 'invalid' });
const OTHER: DecodedMessage = Object.freeze({ type: 'other' });

function assertVarUint(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`varUint must be a safe non-negative integer, got ${String(value)}`);
  }
}

/** Number of bytes `value` takes as a varUint. */
export function varUintLength(value: number): number {
  assertVarUint(value);
  let n = value;
  let len = 1;
  while (n > 0x7f) {
    n = Math.floor(n / 128);
    len += 1;
  }
  return len;
}

/** Writes `value` as a varUint into `out` at `pos`; returns the next offset. */
export function writeVarUint(out: Uint8Array, pos: number, value: number): number {
  assertVarUint(value);
  let n = value;
  let p = pos;
  while (n > 0x7f) {
    out[p] = 0x80 | (n % 128);
    n = Math.floor(n / 128);
    p += 1;
  }
  out[p] = n;
  return p + 1;
}

/** `value` as a standalone varUint. Throws RangeError on a non-safe or negative integer. */
export function encodeVarUint(value: number): Uint8Array {
  const out = new Uint8Array(varUintLength(value));
  writeVarUint(out, 0, value);
  return out;
}

/** `bytes` as a standalone varUint8Array (length prefix, then a copy of the bytes). */
export function encodeVarUint8Array(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(varUintLength(bytes.length) + bytes.length);
  out.set(bytes, writeVarUint(out, 0, bytes.length));
  return out;
}

/**
 * Reads a varUint at `pos`. Returns `null`, never throws, when the input ends
 * mid-value, the value runs past `MAX_VAR_UINT_BYTES`, or it exceeds 2^53 - 1.
 * Non-minimal encodings (such as `80 00` for 0) are accepted, as lib0 does.
 */
export function readVarUint(bytes: Uint8Array, pos: number): Read<number> | null {
  let value = 0;
  let mult = 1;
  for (let i = 0; i < MAX_VAR_UINT_BYTES; i += 1) {
    const byte = bytes[pos + i];
    if (byte === undefined) return null;
    value += (byte & 0x7f) * mult;
    if (byte < 0x80) {
      return value > Number.MAX_SAFE_INTEGER ? null : { value, next: pos + i + 1 };
    }
    mult *= 128;
  }
  return null;
}

/**
 * Reads a varUint8Array at `pos`. The returned bytes are a copy. Returns
 * `null` when the length prefix is invalid or runs past the end of `bytes`.
 */
export function readVarUint8Array(bytes: Uint8Array, pos: number): Read<Uint8Array> | null {
  const len = readVarUint(bytes, pos);
  if (len === null) return null;
  const end = len.next + len.value;
  if (end > bytes.length) return null;
  return { value: bytes.slice(len.next, end), next: end };
}

function isSyncSub(sub: unknown): sub is SyncSub {
  return sub === SYNC_STEP_1 || sub === SYNC_STEP_2 || sub === SYNC_UPDATE;
}

/**
 * Encodes one sync message. Throws TypeError when `sub` is not 0, 1 or 2 or
 * `payload` is not a Uint8Array.
 */
export function encodeSyncMessage(sub: SyncSub, payload: Uint8Array): Uint8Array {
  if (!isSyncSub(sub)) throw new TypeError(`sync sub-type must be 0, 1 or 2, got ${String(sub)}`);
  if (!(payload instanceof Uint8Array)) throw new TypeError('sync payload must be a Uint8Array');
  const out = new Uint8Array(2 + varUintLength(payload.length) + payload.length);
  out[0] = MESSAGE_SYNC;
  out[1] = sub;
  out.set(payload, writeVarUint(out, 2, payload.length));
  return out;
}

/**
 * Decodes one WebSocket message. Never throws.
 * - `sync`: outer type 0, a known sub-type, and a payload that ends exactly at
 *   the end of the input. The payload is a copy, so it stays valid if the
 *   caller reuses or mutates the input buffer.
 * - `other`: any other well-formed outer type (awareness, auth, query
 *   awareness, future types). The rest of the message is not inspected.
 * - `invalid`: anything else, including trailing bytes after a sync message.
 */
export function decodeMessage(input: Uint8Array | ArrayBuffer): DecodedMessage {
  let bytes: Uint8Array;
  if (input instanceof Uint8Array) bytes = input;
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else return INVALID;

  const type = readVarUint(bytes, 0);
  if (type === null) return INVALID;
  if (type.value !== MESSAGE_SYNC) return OTHER;

  const sub = readVarUint(bytes, type.next);
  if (sub === null || !isSyncSub(sub.value)) return INVALID;

  const payload = readVarUint8Array(bytes, sub.next);
  if (payload === null || payload.next !== bytes.length) return INVALID;

  return { type: 'sync', sub: sub.value, payload: payload.value };
}
