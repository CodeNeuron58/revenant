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
import type {
  ClaimSpec,
  CounterSpec,
  FieldSpec,
  JsonValue,
  LogSpec,
  LwwSpec,
  MaxSpec,
  MaxValue,
  PolicyName,
  SetMember,
  SetSpec,
  TextSpec,
} from './define-doc';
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
 * `items/<id>/qty`). `slot` is a `MapEntry` for `lww` and the Field's container
 * (a root type or the container stored in the record) for every other policy.
 */
export interface FieldTarget<Spec, Slot = unknown> {
  readonly field: string;
  readonly spec: Spec;
  readonly slot: Slot;
}

type AnyOp = (target: never, ctx: WriteCtx, ...args: never[]) => unknown;

/**
 * `Initial` is what a new record may be created with. It equals `Value`
 * except for `set` (members to add) and `log` (values to append).
 */
export interface Policy<Spec, Value, Ops extends Readonly<Record<string, AnyOp>>, Initial = Value> {
  readonly name: PolicyName;
  /**
   * Creates the Field's slot under `key` in a new record's map, writing
   * `initial` through the policy. Runs inside the record's creation transaction.
   */
  create(parent: Y.Map<unknown>, key: string, spec: Spec, ctx: WriteCtx, initial?: Initial): void;
  /**
   * Shape check of the stored data: for `lww` the stored value (`undefined`
   * when never written), for the others the container. Never throws.
   * `field` is the Field path; only `claim` uses it, to name the Field in its
   * Conflict_Record.
   */
  read(slot: unknown, spec: Spec, field?: string): ReadResult<Value>;
  readonly ops: Ops;
}

// ---------------------------------------------------------------------------
// Helpers

// Runs `fn` in one transaction on the document that holds `type`. Inside an
// engine transaction this joins it, as Yjs nests transactions.
function transact(type: { readonly doc: Y.Doc | null }, field: string, ctx: WriteCtx, fn: () => void): void {
  const doc = type.doc;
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

// ---------------------------------------------------------------------------
// set: an add-wins observed-remove set (design.md, "Merge policies" table, and
// Req 3.5, 3.6).
//
// Encoding: one flat Y.Map<tag, { m: member, on: boolean }>. Each `add` writes
// a fresh tag (ctx.uuid()) with `on: true`. `remove` sets `on: false` on every
// tag of that member it currently observes. A member is present when any of
// its tags is on. An add concurrent with a remove carries a tag the remover
// never saw, so it survives.
//
// Deviation from the design's `Y.Map<memberKey, Y.Map<tag, boolean>>`: that
// layout creates one nested Y.Map per member on first add. Two replicas adding
// the same absent member concurrently each create one, Yjs keeps only one, and
// every tag written into the other is lost, which can drop an add no remove
// observed. The design's own container-creation rule forbids creating the same
// nested container on two replicas, so the tags live flat in the field's
// container instead. Each tag key has one creator (its add) and later writers
// only ever set `on: false`, so concurrent writes to one key always agree.
//
// The member is stored as a typed JSON value, never as a string key, so the
// string '1' and the number 1 cannot collide; a field also accepts only its
// declared `memberType`.

interface SetEntry {
  readonly m: SetMember;
  readonly on: boolean;
}

function memberValid(spec: SetSpec, m: unknown): m is SetMember {
  return spec.memberType === 'string' ? typeof m === 'string' : typeof m === 'number' && Number.isFinite(m);
}

function memberCheck(field: string, spec: SetSpec, m: unknown): SetMember {
  if (!memberValid(spec, m)) {
    const kind = spec.memberType === 'string' ? 'a string' : 'a finite number';
    throw new TypeError(`Field '${field}': 'set' member must be ${kind}`);
  }
  return Object.is(m, -0) ? 0 : m; // one stored form for 0 and -0
}

function setEntry(spec: SetSpec, v: unknown): SetEntry | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const e = v as Record<string, unknown>;
  return typeof e['on'] === 'boolean' && memberValid(spec, e['m']) ? (e as unknown as SetEntry) : null;
}

function membersOf(field: string, spec: SetSpec, initial: unknown): SetMember[] {
  if (
    typeof initial !== 'object' ||
    initial === null ||
    typeof (initial as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== 'function'
  ) {
    throw new TypeError(`Field '${field}': a 'set' initial value must be an array or a Set of members`);
  }
  const out = new Set<SetMember>();
  for (const m of initial as Iterable<unknown>) out.add(memberCheck(field, spec, m));
  return [...out];
}

export type SetOps = {
  /** Adds a member with a fresh tag, even when it is already present, so it wins over any concurrent remove. */
  readonly add: (target: FieldTarget<SetSpec>, ctx: WriteCtx, member: SetMember) => void;
  /** Removes the member's observed tags. Removing an absent member writes nothing. */
  readonly remove: (target: FieldTarget<SetSpec>, ctx: WriteCtx, member: SetMember) => void;
};

/** Reads as a `ReadonlySet`, built in ascending member order so every replica iterates it the same way. */
export const setPolicy: Policy<SetSpec, ReadonlySet<SetMember>, SetOps, Iterable<SetMember>> = Object.freeze({
  name: 'set',
  create(parent: Y.Map<unknown>, key: string, spec: SetSpec, ctx: WriteCtx, initial?: Iterable<SetMember>): void {
    const members = initial === undefined ? [] : membersOf(key, spec, initial);
    transact(parent, key, ctx, () => {
      const map = new Y.Map<SetEntry>();
      parent.set(key, map);
      for (const m of members) map.set(ctx.uuid(), { m, on: true });
    });
  },
  read(slot: unknown, spec: SetSpec): ReadResult<ReadonlySet<SetMember>> {
    const map = asMap(slot);
    if (map === null) return { ok: false };
    const present = new Set<SetMember>();
    for (const v of map.values()) {
      const e = setEntry(spec, v);
      if (e === null) return { ok: false };
      if (e.on) present.add(e.m);
    }
    const sorted = [...present].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // one memberType per field
    return { ok: true, value: new Set(sorted) };
  },
  ops: Object.freeze({
    add(target: FieldTarget<SetSpec>, ctx: WriteCtx, member: SetMember): void {
      const m = memberCheck(target.field, target.spec, member);
      const map = requireMap(target);
      transact(map, target.field, ctx, () => map.set(ctx.uuid(), { m, on: true }));
    },
    remove(target: FieldTarget<SetSpec>, ctx: WriteCtx, member: SetMember): void {
      const m = memberCheck(target.field, target.spec, member);
      const map = requireMap(target);
      const observed: string[] = [];
      for (const [tag, v] of map.entries()) {
        const e = setEntry(target.spec, v);
        if (e !== null && e.on && e.m === m) observed.push(tag);
      }
      if (observed.length === 0) return; // absent: nothing changes
      transact(map, target.field, ctx, () => {
        for (const tag of observed) map.set(tag, { m, on: false });
      });
    },
  }),
});

// ---------------------------------------------------------------------------
// text: character-level merge through Y.Text (Req 3.7).
//
// Layout (design.md, "Yjs document layout"): a record slot is
// Y.Map{ t: Y.Text, rev: string }; a root field uses the root type
// `rv:text:<field>` and the key `<field>` in the root map `rv:rev`.
//
// Why `rev`: a Yjs state vector counts inserted structs, not deletions, so a
// delete-only edit leaves the local clock where it was. The UnsentTracker
// counts and confirms a Local_Change by its end clock (design.md, "Key design
// decisions: Delete-only changes" and "UnsentTracker"), so every op that
// deletes at least one character also writes `rev = ctx.uuid()` in the same
// transaction. Insert-only ops already advance the clock.
//
// Positions are UTF-16 code units, as in Y.Text. Arguments out of range throw
// a RangeError before any transaction; they are never clamped, so an App bug
// cannot silently edit the wrong characters.

/** Where a text Field lives: its Y.Text and the map entry holding its `rev`. */
export interface TextSlot {
  readonly text: unknown;
  readonly rev: MapEntry;
}

/** The TextSlot of a record's text container (`Y.Map{ t, rev }`), or `null` when the container is malformed. */
export function recordTextSlot(container: unknown): TextSlot | null {
  const map = asMap(container);
  return map === null ? null : { text: map.get('t'), rev: { parent: map, key: 'rev' } };
}

function requireText(target: FieldTarget<TextSpec, TextSlot>): Y.Text {
  const { text, rev } = target.slot;
  if (!(text instanceof Y.Text) || text.doc === null || rev.parent.doc !== text.doc) {
    throw new TypeError(`Field '${target.field}': its stored container is malformed`);
  }
  return text;
}

function stringCheck(field: string, s: unknown): string {
  if (typeof s !== 'string') throw new TypeError(`Field '${field}': 'text' content must be a string`);
  return s;
}

function rangeCheck(field: string, name: string, v: unknown, max: number): number {
  if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > max) {
    throw new RangeError(`Field '${field}': ${name} must be an integer from 0 to ${max}, got ${String(v)}`);
  }
  return v as number;
}

export type TextOps = {
  /** Inserts `s` before code unit `index` (0 to length). Inserting '' writes nothing. */
  readonly insert: (target: FieldTarget<TextSpec, TextSlot>, ctx: WriteCtx, index: number, s: string) => void;
  /** Deletes `length` code units from `index`; `index + length` must not pass the end. Length 0 writes nothing. */
  readonly delete: (target: FieldTarget<TextSpec, TextSlot>, ctx: WriteCtx, index: number, length: number) => void;
  /**
   * Replaces the whole text with `s`, editing only the span between the common
   * prefix and suffix so concurrent edits elsewhere keep their characters.
   * Replacing with the current text writes nothing.
   */
  readonly replace: (target: FieldTarget<TextSpec, TextSlot>, ctx: WriteCtx, s: string) => void;
};

export const textPolicy: Policy<TextSpec, string, TextOps> = Object.freeze({
  name: 'text',
  create(parent: Y.Map<unknown>, key: string, _spec: TextSpec, ctx: WriteCtx, initial?: string): void {
    const s = initial === undefined ? '' : stringCheck(key, initial);
    transact(parent, key, ctx, () => {
      const map = new Y.Map<unknown>();
      parent.set(key, map);
      const text = new Y.Text();
      map.set('t', text);
      if (s !== '') text.insert(0, s);
    });
  },
  /** `slot` is the root Y.Text, or a record's `Y.Map{ t, rev }` container. */
  read(slot: unknown): ReadResult<string> {
    const text = slot instanceof Y.Map ? (slot as Y.Map<unknown>).get('t') : slot;
    return text instanceof Y.Text ? { ok: true, value: text.toString() } : { ok: false };
  },
  ops: Object.freeze({
    insert(target: FieldTarget<TextSpec, TextSlot>, ctx: WriteCtx, index: number, s: string): void {
      const text = requireText(target);
      const str = stringCheck(target.field, s);
      const at = rangeCheck(target.field, 'index', index, text.length);
      if (str === '') return;
      transact(text, target.field, ctx, () => text.insert(at, str));
    },
    delete(target: FieldTarget<TextSpec, TextSlot>, ctx: WriteCtx, index: number, length: number): void {
      const text = requireText(target);
      const at = rangeCheck(target.field, 'index', index, text.length);
      const n = rangeCheck(target.field, 'length', length, text.length - at);
      if (n === 0) return;
      const { parent, key } = target.slot.rev;
      transact(text, target.field, ctx, () => {
        text.delete(at, n);
        parent.set(key, ctx.uuid()); // advances the local clock (see `rev` above)
      });
    },
    replace(target: FieldTarget<TextSpec, TextSlot>, ctx: WriteCtx, s: string): void {
      const text = requireText(target);
      const next = stringCheck(target.field, s);
      const prev = text.toString();
      if (prev === next) return;
      let start = 0;
      const shorter = Math.min(prev.length, next.length);
      while (start < shorter && prev[start] === next[start]) start++;
      let end = 0;
      while (end < shorter - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++;
      const removed = prev.length - start - end;
      const inserted = next.slice(start, next.length - end);
      const { parent, key } = target.slot.rev;
      transact(text, target.field, ctx, () => {
        if (removed > 0) text.delete(start, removed);
        if (inserted !== '') text.insert(start, inserted);
        if (removed > 0) parent.set(key, ctx.uuid()); // advances the local clock (see `rev` above)
      });
    },
  }),
});

// ---------------------------------------------------------------------------
// log: Y.Array<LogEntry>, append only (Req 3.8). Y.Array gives every replica
// the same order and keeps each replica's own append order; Yjs integrates
// each struct once, so duplicate delivery adds no entry. Entries are never
// edited or removed: `append` is the only operation.
//
// `read` skips entries individually (design.md, "Validation of reads"): a
// malformed entry, one whose value fails `validate`, or a repeat of an id
// already read is left out, and the rest keep their array order.

/** One log entry. `by` is the appending device's Device_Id; `at` is `ctx.now()` there. */
export interface LogEntry<T extends JsonValue = JsonValue> {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly value: T;
}

function logValueValid(spec: LogSpec, v: unknown): v is JsonValue {
  if (!isJson(v)) return false;
  if (spec.validate === undefined) return true;
  try {
    return spec.validate(v) === true;
  } catch {
    return false; // a throwing validate rejects the value; read never throws
  }
}

function logCheck(field: string, spec: LogSpec, v: unknown): JsonValue {
  if (!logValueValid(spec, v)) throw new TypeError(`Field '${field}': value is not valid for this 'log' Field`);
  return structuredClone(v);
}

function logEntry(spec: LogSpec, v: unknown): LogEntry | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const e = v as Record<string, unknown>;
  const { id, at, by, value } = e;
  if (typeof id !== 'string' || typeof by !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) return null;
  return logValueValid(spec, value) ? Object.freeze({ id, at, by, value }) : null;
}

function newEntry(ctx: WriteCtx, value: JsonValue): LogEntry {
  return { id: ctx.uuid(), at: ctx.now(), by: ctx.deviceId, value };
}

export type LogOps = {
  /** Appends `value` as a new entry. Rejects a value that is not JSON or fails `validate`, before any transaction. */
  readonly append: (target: FieldTarget<LogSpec>, ctx: WriteCtx, value: JsonValue) => void;
};

export const logPolicy: Policy<LogSpec, readonly LogEntry[], LogOps, readonly JsonValue[]> = Object.freeze({
  name: 'log',
  create(parent: Y.Map<unknown>, key: string, spec: LogSpec, ctx: WriteCtx, initial?: readonly JsonValue[]): void {
    if (initial !== undefined && !Array.isArray(initial)) {
      throw new TypeError(`Field '${key}': a 'log' initial value must be an array of values`);
    }
    const values = (initial ?? []).map((v) => logCheck(key, spec, v));
    transact(parent, key, ctx, () => {
      const arr = new Y.Array<LogEntry>();
      parent.set(key, arr);
      if (values.length > 0) arr.push(values.map((v) => newEntry(ctx, v)));
    });
  },
  read(slot: unknown, spec: LogSpec): ReadResult<readonly LogEntry[]> {
    if (!(slot instanceof Y.Array)) return { ok: false };
    const seen = new Set<string>();
    const out: LogEntry[] = [];
    for (const v of (slot as Y.Array<unknown>).toArray()) {
      const e = logEntry(spec, v);
      if (e === null || seen.has(e.id)) continue;
      seen.add(e.id);
      out.push(e);
    }
    return { ok: true, value: Object.freeze(out) };
  },
  ops: Object.freeze({
    append(target: FieldTarget<LogSpec>, ctx: WriteCtx, value: JsonValue): void {
      const v = logCheck(target.field, target.spec, value);
      const arr = target.slot;
      if (!(arr instanceof Y.Array)) throw new TypeError(`Field '${target.field}': its stored container is malformed`);
      transact(arr, target.field, ctx, () => (arr as Y.Array<LogEntry>).push([newEntry(ctx, v)]));
    },
  }),
});

// ---------------------------------------------------------------------------
// claim: Y.Map<claimId, { deviceId, at }> (design.md, "Merge policies" table,
// claim row, and "Claim rules (user decision 2)").
//
// Each claim writes one fresh key (claimId = ctx.uuid()), so every key has a
// single writer and concurrent claims never overwrite each other. Claims are
// never deleted and there is no release operation. The winner is the minimum
// valid claim under `compareClaims`, which depends only on the set of claims,
// never on arrival order (Req 3.9).
//
// A claim made while this Replica already shows a valid claim writes nothing
// and returns `already-claimed` (Req 3.15, design "Claims after a visible
// winner"). So every stored claim beyond the first was concurrent, and the
// Conflict_Record lists exactly the Concurrent_Claims (Req 3.10, 3.14).
//
// A stored entry is valid when its key is a non-empty string and its value is
// a plain object with a non-empty string `deviceId` and a safe-integer `at`
// (integer ms). Extra properties are ignored. Invalid entries are skipped one
// by one (design "Validation of reads"): they never win, never appear in a
// Conflict_Record and never block a claim.

/** One claim. `at` is `Date.now()` on the claiming device, in integer ms. */
export interface Claimant {
  readonly claimId: string;
  readonly deviceId: string;
  readonly at: number;
}

/**
 * Strict total order on claims: earlier `at` first, then smaller Device_Id,
 * then smaller `claimId` (same device, same ms). Strings compare by UTF-16
 * code units.
 */
export function compareClaims(a: Claimant, b: Claimant): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1; // earlier timestamp first
  if (a.deviceId !== b.deviceId) return a.deviceId < b.deviceId ? -1 : 1; // then smaller Device_Id (UTF-16 code-unit order)
  if (a.claimId !== b.claimId) return a.claimId < b.claimId ? -1 : 1; // then smaller claimId (same device, same ms)
  return 0; // same claim
}

/** Every Concurrent_Claim on one Field. `claimants` is sorted by `compareClaims` and `winner === claimants[0]`. */
export interface ConflictRecord {
  readonly field: string;
  readonly winner: Claimant;
  readonly claimants: readonly Claimant[];
}

/**
 * `invalid-data`: the Field's stored data is malformed, so the engine skipped
 * the claim and wrote nothing (design.md, error table). It carries no winner.
 */
export type ClaimResult =
  | { readonly ok: true; readonly claimant: Claimant }
  | { readonly ok: false; readonly reason: 'already-claimed'; readonly winner: Claimant }
  | { readonly ok: false; readonly reason: 'invalid-data' };

/** The read value of a `claim` Field. */
export interface ClaimValue {
  readonly winner: Claimant | null;
  readonly conflict: ConflictRecord | null;
}

function claimant(claimId: unknown, v: unknown): Claimant | null {
  if (typeof claimId !== 'string' || claimId === '') return null;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return null;
  const { deviceId, at } = v as Record<string, unknown>;
  if (typeof deviceId !== 'string' || deviceId === '' || !Number.isSafeInteger(at)) return null;
  return Object.freeze({ claimId, deviceId, at: at as number });
}

/** Every valid claim in a claim container, sorted by `compareClaims`, or `null` when the container is not a `Y.Map`. */
export function claimantsOf(slot: unknown): readonly Claimant[] | null {
  const map = asMap(slot);
  if (map === null) return null;
  const out: Claimant[] = [];
  for (const [key, v] of map.entries()) {
    const c = claimant(key, v);
    if (c !== null) out.push(c);
  }
  return Object.freeze(out.sort(compareClaims));
}

function claimValue(field: string, claims: readonly Claimant[]): ClaimValue {
  const winner = claims[0] ?? null;
  const conflict = winner !== null && claims.length >= 2 ? Object.freeze({ field, winner, claimants: claims }) : null;
  return Object.freeze({ winner, conflict });
}

export type ClaimOps = {
  /**
   * Claims the Field for this device. When a valid claim is already visible,
   * writes nothing and returns `already-claimed` with the current winner.
   */
  readonly claim: (target: FieldTarget<ClaimSpec>, ctx: WriteCtx) => ClaimResult;
};

/** A record's claim container starts empty: no Field is claimed at creation, so `create` takes no initial value. */
export const claimPolicy: Policy<ClaimSpec, ClaimValue, ClaimOps, never> = Object.freeze({
  name: 'claim',
  create(parent: Y.Map<unknown>, key: string, _spec: ClaimSpec, ctx: WriteCtx, initial?: never): void {
    if (initial !== undefined) throw new TypeError(`Field '${key}': a 'claim' Field takes no initial value`);
    transact(parent, key, ctx, () => parent.set(key, new Y.Map<unknown>()));
  },
  read(slot: unknown, _spec: ClaimSpec, field = ''): ReadResult<ClaimValue> {
    const claims = claimantsOf(slot);
    return claims === null ? { ok: false } : { ok: true, value: claimValue(field, claims) };
  },
  ops: Object.freeze({
    claim(target: FieldTarget<ClaimSpec>, ctx: WriteCtx): ClaimResult {
      const map = requireMap(target);
      const winner = claimantsOf(map)?.[0];
      if (winner !== undefined) return Object.freeze({ ok: false, reason: 'already-claimed', winner });
      const at = ctx.now();
      if (!Number.isSafeInteger(at)) throw new TypeError(`Field '${target.field}': claim time must be an integer ms`);
      const mine = Object.freeze({ claimId: ctx.uuid(), deviceId: ctx.deviceId, at });
      if (claimant(mine.claimId, mine) === null) {
        throw new TypeError(`Field '${target.field}': claim needs a non-empty claim id and Device_Id`);
      }
      transact(map, target.field, ctx, () => map.set(mine.claimId, { deviceId: mine.deviceId, at: mine.at }));
      return Object.freeze({ ok: true, claimant: mine });
    },
  }),
});

// ---------------------------------------------------------------------------
// Argument pre-check for the engine.

function naturalCheck(field: string, name: string, v: unknown): void {
  if (!Number.isSafeInteger(v) || (v as number) < 0) {
    throw new RangeError(`Field '${field}': ${name} must be a non-negative integer, got ${String(v)}`);
  }
}

/**
 * Runs the argument checks of `op` that do not depend on stored data, and
 * throws exactly what the op would throw for a bad argument. The engine calls
 * this before it checks the Field's stored data, so a bad argument (such as
 * `increment(0.5)`) still throws when the Field is malformed and the edit is
 * skipped. Checks against stored data (a text position against the current
 * length, a counter total against the safe range) stay in the op, which also
 * repeats these checks for direct callers.
 */
export function checkOpArgs(spec: FieldSpec, field: string, op: string, args: readonly unknown[]): void {
  switch (spec.policy) {
    case 'lww':
      lwwCheck(field, spec, args[0]);
      return;
    case 'counter':
      if (!Number.isSafeInteger(args[0])) throw new CounterRangeError(field);
      return;
    case 'max':
      maxCheck(field, spec, args[0]);
      return;
    case 'set':
      memberCheck(field, spec, args[0]);
      return;
    case 'text':
      if (op === 'insert') {
        naturalCheck(field, 'index', args[0]);
        stringCheck(field, args[1]);
      } else if (op === 'delete') {
        naturalCheck(field, 'index', args[0]);
        naturalCheck(field, 'length', args[1]);
      } else {
        stringCheck(field, args[0]);
      }
      return;
    case 'log':
      logCheck(field, spec, args[0]);
      return;
    case 'claim':
      return;
  }
}
