// Merge policies (Req 3.12: every policy lives in this file).
//
// A policy knows how one Field is encoded in Yjs, how to read the merged value
// back with a shape check, and which operations may change it. The DocEngine
// resolves where a Field lives and calls these functions; Apps never see them.
//
// Every operation validates its arguments before it opens a transaction, and
// an operation that would change nothing opens no transaction at all, so a
// rejected or no-op call emits no update.

import * as Y from 'yjs';
import type { CounterSpec, JsonValue, LwwSpec, MaxSpec, MaxValue, PolicyName } from './define-doc';
import { CounterRangeError } from './errors';

/** Per-write context. `writerKey` names the single-writer slot this session owns. */
export interface WriteCtx {
  readonly deviceId: string;
  readonly clientId: number;
  /** `${deviceId}:${clientId}`. Each tab session has its own key, so a writer slot has one writer. */
  readonly writerKey: string;
  now(): number;
  uuid(): string;
  /** Transaction origin for writes (the engine passes its `LOCAL` origin). */
  readonly origin?: unknown;
}

/** Builds the writer key for a device and a Yjs client id. */
export function makeWriterKey(deviceId: string, clientId: number): string {
  return `${deviceId}:${clientId}`;
}

/** Result of a shape check. `{ ok: false }` means the stored data is malformed. */
export type ReadResult<Value> = { readonly ok: true; readonly value: Value } | { readonly ok: false };

/** A key in a parent `Y.Map`. `lww` stores its value directly here. */
export interface MapEntry {
  readonly parent: Y.Map<unknown>;
  readonly key: string;
}

/**
 * What an operation acts on. `field` is the path named in errors (`qty`,
 * `items.qty`). `slot` is a `MapEntry` for `lww` and the Field's container
 * (a root type or the container stored in the record) for every other policy.
 */
export interface FieldTarget<Spec, Slot = unknown> {
  readonly field: string;
  readonly spec: Spec;
  readonly slot: Slot;
}

type AnyOp = (target: never, ctx: WriteCtx, ...args: never[]) => unknown;

export interface Policy<Spec, Value, Ops extends Readonly<Record<string, AnyOp>>> {
  readonly name: PolicyName;
  /**
   * Creates the Field's slot under `key` in a new record's map, writing
   * `initial` through the policy. Runs inside the record's creation transaction.
   */
  create(parent: Y.Map<unknown>, key: string, spec: Spec, ctx: WriteCtx, initial?: Value): void;
  /**
   * Shape check of the stored data: for `lww` the stored value (`undefined`
   * when never written), for the others the container. Never throws.
   */
  read(slot: unknown, spec: Spec): ReadResult<Value>;
  readonly ops: Ops;
}

// ---------------------------------------------------------------------------
// Helpers

// Every slot these policies write is a Y.Map, so the helpers take one.
function transact(map: Y.Map<unknown>, field: string, ctx: WriteCtx, fn: () => void): void {
  const doc = map.doc;
  if (doc === null) throw new TypeError(`Field '${field}': its slot is not part of a document`);
  doc.transact(fn, ctx.origin ?? null);
}

function isJson(value: unknown, seen: Set<unknown> = new Set()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  const proto: unknown = Object.getPrototypeOf(value);
  const ok = Array.isArray(value)
    ? value.every((v) => isJson(v, seen))
    : proto === Object.prototype || proto === null
      ? Object.values(value).every((v) => isJson(v, seen))
      : false;
  seen.delete(value);
  return ok;
}

/** A container slot must be a `Y.Map`; anything else stored there is malformed. */
function asMap(slot: unknown): Y.Map<unknown> | null {
  return slot instanceof Y.Map ? (slot as Y.Map<unknown>) : null;
}

function requireMap(target: FieldTarget<unknown>): Y.Map<unknown> {
  const map = asMap(target.slot);
  if (map === null) throw new TypeError(`Field '${target.field}': its stored container is malformed`);
  return map;
}

// ---------------------------------------------------------------------------
// lww: the value sits directly under the Field key of the parent Y.Map.
// Concurrent sets resolve by Yjs map-key semantics: one deterministic winner
// whatever the delivery order, and a set made after observing another wins.

function lwwValid(spec: LwwSpec, value: unknown): value is JsonValue {
  return isJson(value) && (spec.validate === undefined || spec.validate(value) === true);
}

function lwwCheck(field: string, spec: LwwSpec, value: unknown): JsonValue {
  if (!lwwValid(spec, value)) throw new TypeError(`Field '${field}': value is not valid for this 'lww' Field`);
  return structuredClone(value);
}

export type LwwOps = {
  /** Replaces the value. */
  readonly set: (target: FieldTarget<LwwSpec, MapEntry>, ctx: WriteCtx, value: JsonValue) => void;
};

export const lwwPolicy: Policy<LwwSpec, JsonValue, LwwOps> = Object.freeze({
  name: 'lww',
  create(parent: Y.Map<unknown>, key: string, spec: LwwSpec, ctx: WriteCtx, initial?: JsonValue): void {
    if (initial === undefined) return; // read falls back to the default
    const value = lwwCheck(key, spec, initial);
    transact(parent, key, ctx, () => parent.set(key, value));
  },
  read(slot: unknown, spec: LwwSpec): ReadResult<JsonValue> {
    if (slot === undefined) return { ok: true, value: spec.default };
    return lwwValid(spec, slot) ? { ok: true, value: slot } : { ok: false };
  },
  ops: Object.freeze({
    set(target: FieldTarget<LwwSpec, MapEntry>, ctx: WriteCtx, value: JsonValue): void {
      const v = lwwCheck(target.field, target.spec, value);
      const { parent, key } = target.slot;
      transact(parent, target.field, ctx, () => parent.set(key, v));
    },
  }),
});

// ---------------------------------------------------------------------------
// counter: Y.Map<writerKey, number>. Each entry is one writer's running sum,
// so an increment rewrites only this session's own entry, never the shared
// total. The merged value is default + the sum of every entry.

export const COUNTER_LIMIT = Number.MAX_SAFE_INTEGER;
const LIMIT = BigInt(COUNTER_LIMIT);

/**
 * Exact merged total of a counter container (BigInt, so concurrent increments
 * that leave the safe range are detected rather than rounded).
 * `{ ok: false }` when the container is not a `Y.Map` or any entry is not a
 * safe integer.
 */
export function counterTotal(slot: unknown, spec: CounterSpec): { readonly ok: true; readonly total: bigint } | { readonly ok: false } {
  const map = asMap(slot);
  if (map === null) return { ok: false };
  let total = BigInt(spec.default);
  for (const v of map.values()) {
    if (!Number.isSafeInteger(v)) return { ok: false };
    total += BigInt(v as number);
  }
  return { ok: true, total };
}

function inRange(n: bigint): boolean {
  return n >= -LIMIT && n <= LIMIT;
}

export type CounterOps = {
  /** Adds a signed safe integer. Rejects with `CounterRangeError` before any transaction. */
  readonly increment: (target: FieldTarget<CounterSpec>, ctx: WriteCtx, n: number) => void;
};

export const counterPolicy: Policy<CounterSpec, number, CounterOps> = Object.freeze({
  name: 'counter',
  create(parent: Y.Map<unknown>, key: string, spec: CounterSpec, ctx: WriteCtx, initial?: number): void {
    let entry = 0;
    if (initial !== undefined) {
      if (!Number.isSafeInteger(initial)) throw new CounterRangeError(key);
      const delta = BigInt(initial) - BigInt(spec.default);
      if (!inRange(delta)) throw new CounterRangeError(key);
      entry = Number(delta);
    }
    transact(parent, key, ctx, () => {
      const map = new Y.Map<number>();
      parent.set(key, map);
      if (entry !== 0) map.set(ctx.writerKey, entry);
    });
  },
  read(slot: unknown, spec: CounterSpec): ReadResult<number> {
    const t = counterTotal(slot, spec);
    if (!t.ok) return { ok: false };
    // A merged total outside the safe range can only come from concurrent
    // increments; it reads as the nearest bound (the engine reports it).
    const clamped = t.total > LIMIT ? LIMIT : t.total < -LIMIT ? -LIMIT : t.total;
    return { ok: true, value: Number(clamped) };
  },
  ops: Object.freeze({
    increment(target: FieldTarget<CounterSpec>, ctx: WriteCtx, n: number): void {
      if (!Number.isSafeInteger(n)) throw new CounterRangeError(target.field);
      const map = requireMap(target);
      const own: unknown = map.get(ctx.writerKey) ?? 0;
      if (!Number.isSafeInteger(own)) throw new TypeError(`Field '${target.field}': its stored container is malformed`);
      const t = counterTotal(map, target.spec);
      const nextOwn = BigInt(own as number) + BigInt(n);
      // Without a valid merged total, only this writer's own entry can be bounded.
      const nextTotal = t.ok ? t.total + BigInt(n) : nextOwn;
      if (!inRange(nextOwn) || !inRange(nextTotal)) throw new CounterRangeError(target.field);
      if (n === 0) return; // nothing changes
      transact(map, target.field, ctx, () => map.set(ctx.writerKey, Number(nextOwn)));
    },
  }),
});

// ---------------------------------------------------------------------------
// max: Y.Map<writerKey, number | boolean>. Each entry is one writer's highest
// write; the merged value is the maximum of the default and every entry, with
// false < true. A raise at or below the merged value writes nothing.

/** Orders max values: numbers numerically, booleans with false < true. */
export function compareMax(a: MaxValue, b: MaxValue): number {
  const x = typeof a === 'boolean' ? Number(a) : a;
  const y = typeof b === 'boolean' ? Number(b) : b;
  return x < y ? -1 : x > y ? 1 : 0;
}

function maxValueValid(spec: MaxSpec, v: unknown): v is MaxValue {
  return typeof spec.default === 'boolean'
    ? typeof v === 'boolean'
    : typeof v === 'number' && Number.isFinite(v);
}

function maxCheck(field: string, spec: MaxSpec, v: unknown): MaxValue {
  if (!maxValueValid(spec, v)) {
    const kind = typeof spec.default === 'boolean' ? 'a boolean' : 'a finite number';
    throw new TypeError(`Field '${field}': 'max' value must be ${kind}`);
  }
  return v;
}

export type MaxOps = {
  /** Raises the value. A value at or below the merged value is a no-op with no transaction. */
  readonly raise: (target: FieldTarget<MaxSpec>, ctx: WriteCtx, value: MaxValue) => void;
};

export const maxPolicy: Policy<MaxSpec, MaxValue, MaxOps> = Object.freeze({
  name: 'max',
  create(parent: Y.Map<unknown>, key: string, spec: MaxSpec, ctx: WriteCtx, initial?: MaxValue): void {
    const v = initial === undefined ? undefined : maxCheck(key, spec, initial);
    transact(parent, key, ctx, () => {
      const map = new Y.Map<MaxValue>();
      parent.set(key, map);
      if (v !== undefined && compareMax(v, spec.default) > 0) map.set(ctx.writerKey, v);
    });
  },
  read(slot: unknown, spec: MaxSpec): ReadResult<MaxValue> {
    const map = asMap(slot);
    if (map === null) return { ok: false };
    let best: MaxValue = spec.default;
    for (const v of map.values()) {
      if (!maxValueValid(spec, v)) return { ok: false };
      if (compareMax(v, best) > 0) best = v;
    }
    return { ok: true, value: best };
  },
  ops: Object.freeze({
    raise(target: FieldTarget<MaxSpec>, ctx: WriteCtx, value: MaxValue): void {
      const v = maxCheck(target.field, target.spec, value);
      const map = requireMap(target);
      const current = maxPolicy.read(map, target.spec);
      // With malformed entries the merged value is unknown; compare against
      // this writer's own entry so its slot still only ever goes up.
      const floor: unknown = current.ok ? current.value : (map.get(ctx.writerKey) ?? target.spec.default);
      if (maxValueValid(target.spec, floor) && compareMax(v, floor) <= 0) return;
      transact(map, target.field, ctx, () => map.set(ctx.writerKey, v));
    },
  }),
});
