// DocEngine: one Y.Doc per engine, typed field handles, writes and reads.
//
// Yjs layout (design.md, "Yjs document layout"):
//   rv:root          Y.Map   lww root fields, keyed by field name
//   rv:f:<field>     Y.Map   counter, max, set, claim root fields
//   rv:text:<field>  Y.Text  text root field content
//   rv:rev           Y.Map   `rev` keys of root text fields (<field> -> uuid)
//   rv:log:<field>   Y.Array log root field entries
//   rv:c:<collection> Y.Map<id, Y.Map>  records keyed by a device-made UUID
// Root types merge by name, so no Replica ever creates a root field's
// container concurrently with another (design "Container creation").
// A record's map and every container slot in it are created inside the
// creator's one `create()` transaction under a fresh UUID; other Replicas only
// write into containers they have received.
//
// Record fields inside the record map (design policy table):
//   lww      the JSON value directly under the field key (absent = default)
//   counter, max, set, claim  a Y.Map under the field key
//   text     Y.Map{ t: Y.Text, rev: string } under the field key
//   log      a Y.Array under the field key
// A record field's path is `<collection>/<id>/<field>`. It is what `write`
// takes, what errors name, and what a record claim's Conflict_Record names.
//
// Transactions and notification:
// - A handle call goes through `write`, which resolves the path and the op
//   and throws `UnknownFieldError` / `PolicyOperationError` before any
//   transaction. The policy op validates its arguments, then opens exactly one
//   `ydoc.transact(fn, LOCAL)` (the WriteCtx carries `origin: LOCAL`), or none
//   when the call is rejected or changes nothing.
// - Inside `transact(fn)` every op joins the one outer LOCAL transaction, so
//   several calls become one update.
// - Subscribers are notified from Yjs `afterTransaction`, which runs inside
//   the same synchronous call and before Yjs emits `update` (the event that
//   storage and sync listen to). So subscribers see a change before any send
//   of it (Req 4.6, 4.7). A transaction that changed nothing (no new structs,
//   no deletions) notifies nobody.
//
// Read validation and Relayed_Data (design "Validation of reads"):
// - Reads walk the schema, never the Y.Doc, so root keys and record keys
//   the schema does not declare (Relayed_Data from another schema version)
//   are skipped. They stay in the Replica untouched, so state exports and
//   step 2 replies still carry them (Req 2.5, 2.7). They raise no event.
// - When `policy.read` says a slot is malformed, the read shows the last
//   valid value this engine read at that path (in memory only), or the
//   default when it never read one, and reports `invalid-remote-data`
//   (Req 2.6). A record entry that is not a `Y.Map` is skipped and reported
//   with path `<collection>/<id>`.
// - A merged counter total outside ±(2^53 − 1) reads as the nearest bound
//   (the policy clamps) and reports `counter-overflow`.
// - Report once per path: a path reports when it becomes invalid, then stays
//   quiet until a later read of that path is valid again. Repeated reads,
//   edits to other fields, and later changes that leave the path malformed
//   raise nothing more; the App already knows that path is bad. The same rule
//   applies to `counter-overflow` and to a malformed record entry.
//   After a changed transaction the engine builds one snapshot when anyone
//   subscribes or listens to `onError`, so a path that turns bad is reported
//   even when nobody reads it.
// - Edits on malformed data are skipped, never repaired: when the target
//   Field's stored data is malformed (or its record entry is not a Y.Map),
//   the edit writes nothing, opens no transaction, does not throw, and emits
//   `invalid-remote-data`; `claim()` returns `{ ok: false, reason:
//   'invalid-data' }`. Overwriting the stored container would merge to the
//   other Replicas and could wipe a newer schema's data. A bad argument still
//   throws: arguments are checked before the stored data.

import * as Y from 'yjs';
import type {
  DocDefinition,
  FieldDefinition,
  FieldSpec,
  JsonValue,
  PolicyName,
  SchemaInput,
  SpecValue,
} from './define-doc';
import { PolicyOperationError, UnknownFieldError } from './errors';
import { LOCAL } from './origins';
import type { KitErrorEvent } from './sync-status';
import {
  claimPolicy,
  COUNTER_LIMIT,
  counterPolicy,
  checkOpArgs,
  counterTotal,
  logPolicy,
  lwwPolicy,
  makeWriterKey,
  maxPolicy,
  recordTextSlot,
  setPolicy,
  textPolicy,
  type Claimant,
  type ClaimResult,
  type ClaimValue,
  type ConflictRecord,
  type FieldTarget,
  type LogEntry,
  type ReadResult,
  type WriteCtx,
} from './policies';

// ---------------------------------------------------------------------------
// Handle types: each policy's handle has exactly that policy's operations, so
// calling an operation the policy lacks is a type error (Req 1.6), and each
// operation takes the Field's declared value type (Req 1.5).

export interface LwwHandle<T> {
  readonly set: (value: T) => void;
}
export interface CounterHandle {
  readonly increment: (n: number) => void;
}
export interface MaxHandle<T> {
  readonly raise: (value: T) => void;
}
export interface SetHandle<T> {
  readonly add: (member: T) => void;
  readonly remove: (member: T) => void;
}
export interface TextHandle {
  readonly insert: (index: number, s: string) => void;
  readonly delete: (index: number, length: number) => void;
  readonly replace: (s: string) => void;
}
export interface LogHandle<T> {
  readonly append: (value: T) => void;
}
export interface ClaimHandle {
  readonly claim: () => ClaimResult;
  readonly winner: () => Claimant | null;
  readonly conflict: () => ConflictRecord | null;
}

/** The handle type of one Field declaration. */
export type HandleFor<F> = F extends { readonly policy: 'lww' }
  ? LwwHandle<SpecValue<F>>
  : F extends { readonly policy: 'counter' }
    ? CounterHandle
    : F extends { readonly policy: 'max' }
      ? MaxHandle<SpecValue<F>>
      : F extends { readonly policy: 'set' }
        ? SetHandle<SpecValue<F>>
        : F extends { readonly policy: 'text' }
          ? TextHandle
          : F extends { readonly policy: 'log' }
            ? LogHandle<SpecValue<F>>
            : F extends { readonly policy: 'claim' }
              ? ClaimHandle
              : never;

/** The merged value type of one Field declaration (design "Value types seen by Apps"). */
export type ValueFor<F> = F extends { readonly policy: 'lww' }
  ? SpecValue<F>
  : F extends { readonly policy: 'counter' }
    ? number
    : F extends { readonly policy: 'max' }
      ? SpecValue<F>
      : F extends { readonly policy: 'set' }
        ? ReadonlySet<SpecValue<F>>
        : F extends { readonly policy: 'text' }
          ? string
          : F extends { readonly policy: 'log' }
            ? ReadonlyArray<LogEntry<SpecValue<F> & JsonValue>>
            : F extends { readonly policy: 'claim' }
              ? ClaimValue
              : never;

/**
 * What a new record may be created with, per policy (the policy's `Initial`):
 * the value for `lww`, `counter`, `max` and `text`, members to add for `set`,
 * values to append for `log`. A `claim` Field takes none.
 */
export type InitialFor<F> = F extends { readonly policy: 'lww' }
  ? SpecValue<F>
  : F extends { readonly policy: 'counter' }
    ? number
    : F extends { readonly policy: 'max' }
      ? SpecValue<F>
      : F extends { readonly policy: 'set' }
        ? Iterable<SpecValue<F>>
        : F extends { readonly policy: 'text' }
          ? string
          : F extends { readonly policy: 'log' }
            ? ReadonlyArray<SpecValue<F>>
            : never;

/** Handles for a fields object: the root fields, or one collection's record fields. */
export type FieldHandles<F> = { readonly [K in keyof F & string]: HandleFor<F[K]> };

/** The merged values of a fields object. */
export type ValuesOf<F> = { readonly [K in keyof F & string]: ValueFor<F[K]> };

/** The root field declarations of a schema. */
export type RootFieldSpecs<S> = S extends { readonly fields: infer F } ? F : Record<never, never>;
type CollectionSpecs<S> = S extends { readonly collections: infer C } ? C : Record<never, never>;
type FieldsOf<X> = X extends { readonly fields: infer F } ? F : Record<never, never>;

/** The names of a schema's Record_Collections. */
export type CollectionName<S> = keyof CollectionSpecs<S> & string;
/** The record field declarations of one collection. */
export type CollectionFields<S, C extends CollectionName<S>> = FieldsOf<CollectionSpecs<S>[C]>;

/** The merged values of one record of collection `C`. */
export type RecordValues<S, C extends CollectionName<S>> = ValuesOf<CollectionFields<S, C>>;

/** The optional initial values of a new record of collection `C`. `claim` Fields are left out. */
export type RecordInitial<S, C extends CollectionName<S>> = {
  readonly [K in keyof CollectionFields<S, C> & string as CollectionFields<S, C>[K] extends { readonly policy: 'claim' }
    ? never
    : K]?: InitialFor<CollectionFields<S, C>[K]> | undefined;
};

/**
 * The validated snapshot of a document: every root field by name, then every
 * collection by name as `{ [recordId]: RecordValues }`.
 */
export type FieldValues<S> = ValuesOf<RootFieldSpecs<S>> & {
  readonly [C in CollectionName<S>]: Readonly<Record<string, RecordValues<S, C>>>;
};

/** One record: its id and typed handles for its fields. */
export interface RecordHandle<F> {
  readonly id: string;
  readonly fields: FieldHandles<F>;
}

export interface CollectionHandle<S, C extends CollectionName<S>> {
  /**
   * Creates a record with a device-made id (the engine's `uuid`, by default
   * `crypto.randomUUID()`), in one LOCAL transaction and one update.
   */
  create(initial?: RecordInitial<S, C>): RecordHandle<CollectionFields<S, C>>;
  /** The record with this id, or `undefined` when this Replica has none. */
  get(id: string): RecordHandle<CollectionFields<S, C>> | undefined;
  /** Every record id this Replica holds, ascending in UTF-16 code-unit order. */
  ids(): string[];
}

// ---------------------------------------------------------------------------
// Policy dispatch. The engine picks the policy by the Field's policy name, so
// the spec and slot it passes always belong to that policy.

type DynOp = (target: FieldTarget<FieldSpec>, ctx: WriteCtx, ...args: unknown[]) => unknown;

interface DynPolicy {
  readonly name: PolicyName;
  create(parent: Y.Map<unknown>, key: string, spec: FieldSpec, ctx: WriteCtx, initial?: unknown): void;
  read(slot: unknown, spec: FieldSpec, field?: string): ReadResult<unknown>;
  readonly ops: Readonly<Record<string, DynOp>>;
}

const POLICIES: Readonly<Record<PolicyName, DynPolicy>> = Object.freeze({
  lww: lwwPolicy as unknown as DynPolicy,
  counter: counterPolicy as unknown as DynPolicy,
  max: maxPolicy as unknown as DynPolicy,
  set: setPolicy as unknown as DynPolicy,
  text: textPolicy as unknown as DynPolicy,
  log: logPolicy as unknown as DynPolicy,
  claim: claimPolicy as unknown as DynPolicy,
});

const ROOT_MAP = 'rv:root';
const REV_MAP = 'rv:rev';

/** A declared collection: its root map of records and its field declarations in schema order. */
interface CollectionInfo {
  readonly name: string;
  readonly map: Y.Map<unknown>;
  readonly fields: ReadonlyMap<string, FieldSpec>;
}

/** A resolved Field: its path, declaration, policy and where it lives in the Y.Doc. */
interface ResolvedField {
  /**
   * The path named in errors and Conflict_Records: the bare name for a root
   * field, `<collection>/<id>/<field>` for a record field.
   */
  readonly path: string;
  readonly spec: FieldSpec;
  readonly policy: DynPolicy;
  /** What policy ops act on: a MapEntry for lww, a TextSlot for text, the container otherwise. */
  readonly opSlot: unknown;
  /** What `policy.read` checks: the stored value for lww, the container otherwise. */
  readSlot(): unknown;
}

function emptyValue(spec: FieldSpec): unknown {
  switch (spec.policy) {
    case 'lww':
    case 'counter':
    case 'max':
      return spec.default;
    case 'set':
      return new Set();
    case 'text':
      return '';
    case 'log':
      return Object.freeze([]);
    case 'claim':
      return Object.freeze({ winner: null, conflict: null });
  }
}

// Mirrors Yjs's own test for emitting `update`: a deletion, or a client clock
// that moved.
function changedDoc(tr: Y.Transaction): boolean {
  if (tr.deleteSet.clients.size > 0) return true;
  for (const [client, clock] of tr.afterState) {
    if (tr.beforeState.get(client) !== clock) return true;
  }
  return false;
}

export interface EngineOptions {
  /** This device's Device_Id. */
  readonly deviceId: string;
  /** Yjs client id. Default: a random one chosen by Yjs. Tests pin it for reproducible merges. */
  readonly clientId?: number;
  /** Clock for log `at` and claim `at`, integer ms. Default `Date.now`. */
  readonly now?: () => number;
  /** Id source for set tags, log entries, claims and text `rev`. Default `crypto.randomUUID`. */
  readonly uuid?: () => string;
}

export class DocEngine<S extends SchemaInput = SchemaInput> {
  /** Internal: the one Y.Doc of this engine, for the Local_Store and the Update_Channel. Never exposed to Apps. */
  readonly ydoc: Y.Doc;
  readonly deviceId: string;
  /** Typed handles for the root fields. */
  readonly fields: FieldHandles<RootFieldSpecs<S>>;

  private readonly root = new Map<string, ResolvedField>();
  private readonly collections = new Map<string, CollectionInfo>();
  private readonly collectionHandles = new Map<string, CollectionHandle<S, CollectionName<S>>>();
  private readonly subscribers = new Set<(values: FieldValues<S>) => void>();
  private readonly errorListeners = new Set<(event: KitErrorEvent) => void>();
  /** Last valid value read per path, for showing in place of malformed data. In memory only. */
  private readonly lastValid = new Map<string, unknown>();
  /** `<kind> <path>` of every path reported and not read as valid since. */
  private readonly reported = new Set<string>();
  private readonly now: () => number;
  private readonly uuid: () => string;

  constructor(def: DocDefinition<S>, options: EngineOptions) {
    if (typeof options.deviceId !== 'string' || options.deviceId === '') {
      throw new TypeError('DocEngine: deviceId must be a non-empty string');
    }
    this.deviceId = options.deviceId;
    this.now = options.now ?? (() => Date.now());
    this.uuid = options.uuid ?? (() => crypto.randomUUID());

    const ydoc = new Y.Doc();
    if (options.clientId !== undefined) {
      if (!Number.isSafeInteger(options.clientId) || options.clientId < 0) {
        throw new TypeError('DocEngine: clientId must be a non-negative safe integer');
      }
      ydoc.clientID = options.clientId;
    }
    this.ydoc = ydoc;

    // Root types are defined up front, so remote content always lands in a
    // type of the right kind.
    const defs = def.fields as unknown as Readonly<Record<string, FieldDefinition>>;
    for (const fd of Object.values(defs)) this.root.set(fd.name, this.rootField(fd.name, fd.spec));
    const cdefs = def.collections as unknown as Readonly<
      Record<string, { readonly name: string; readonly fields: Readonly<Record<string, FieldDefinition>> }>
    >;
    for (const cd of Object.values(cdefs)) {
      const fields = new Map<string, FieldSpec>(Object.values(cd.fields).map((fd) => [fd.name, fd.spec]));
      this.collections.set(cd.name, { name: cd.name, map: ydoc.getMap<unknown>(`rv:c:${cd.name}`), fields });
    }

    this.fields = Object.freeze(
      Object.fromEntries([...this.root.values()].map((f) => [f.path, this.makeHandle(f.path, f.spec)])),
    ) as FieldHandles<RootFieldSpecs<S>>;

    ydoc.on('afterTransaction', (tr: Y.Transaction) => {
      if (!changedDoc(tr)) return;
      if (this.subscribers.size === 0 && this.errorListeners.size === 0) return;
      // Building the snapshot validates every slot, so `onError` hears about
      // malformed data in this change even when nobody subscribes.
      const snapshot = this.values();
      for (const cb of [...this.subscribers]) {
        try {
          cb(snapshot);
        } catch (err) {
          // A throwing subscriber must not break the Yjs transaction cleanup,
          // which still has to emit `update` for storage and sync. Report the
          // error asynchronously instead.
          queueMicrotask(() => {
            throw err;
          });
        }
      }
    });
  }

  /**
   * Untyped write entry for JS and MCP callers; typed handles call it too.
   * `path` is a root field name (`title`) or a record field path
   * (`items/<id>/quantity`).
   * Throws `UnknownFieldError(path)` for an undeclared root key, an unknown
   * collection, a record id this Replica does not hold, or an undeclared
   * record field, and `PolicyOperationError` for an op the field's policy
   * lacks, all before any transaction. A bad argument throws next.
   * When the Field's stored data is malformed, the edit is skipped: nothing is
   * written, `invalid-remote-data` is emitted, and nothing throws.
   * Returns the `ClaimResult` of a `claim` op and `undefined` otherwise.
   */
  write(path: string, op: string, ...args: unknown[]): ClaimResult | undefined {
    const resolved = this.resolveForWrite(path);
    if (resolved.kind === 'malformed-record') {
      // The record entry is not a Y.Map: the op and its arguments are still
      // checked against the declaration, then the edit is skipped.
      this.opOf(resolved.spec, op, resolved.fieldPath);
      checkOpArgs(resolved.spec, resolved.fieldPath, op, args);
      return this.skipEdit(resolved.recordPath, resolved.spec);
    }
    const field = resolved.field;
    const fn = this.opOf(field.spec, op, field.path);
    checkOpArgs(field.spec, field.path, op, args);
    if (!field.policy.read(field.readSlot(), field.spec, field.path).ok) return this.skipEdit(field.path, field.spec);
    const target: FieldTarget<FieldSpec> = { field: field.path, spec: field.spec, slot: field.opSlot };
    return fn(target, this.ctx(), ...args) as ClaimResult | undefined;
  }

  /**
   * Runs `fn` in one LOCAL transaction, so every edit inside it becomes one
   * Local_Change and one update. Subscribers are notified once, at the end.
   * Yjs has no rollback: if `fn` throws after some edits, those edits stay.
   */
  transact(fn: () => void): void {
    this.ydoc.transact(fn, LOCAL);
  }

  /**
   * The Record_Collection `name`. Throws `UnknownFieldError(name)` when the
   * schema declares no such collection.
   */
  collection<C extends CollectionName<S>>(name: C): CollectionHandle<S, C> {
    const cached = this.collectionHandles.get(name);
    if (cached !== undefined) return cached as unknown as CollectionHandle<S, C>;
    const c = typeof name === 'string' ? this.collections.get(name) : undefined;
    if (c === undefined) throw new UnknownFieldError(String(name));
    const handle: CollectionHandle<S, C> = Object.freeze({
      create: (initial?: RecordInitial<S, C>) =>
        this.createRecord(c, initial) as RecordHandle<CollectionFields<S, C>>,
      get: (id: string) =>
        this.recordMap(c, id) === undefined
          ? undefined
          : (this.recordHandle(c, id) as RecordHandle<CollectionFields<S, C>>),
      ids: () => this.recordIds(c),
    });
    this.collectionHandles.set(name, handle as unknown as CollectionHandle<S, CollectionName<S>>);
    return handle;
  }

  /**
   * The merged values of every root field, then of every record by
   * collection: `{ ...rootFields, [collection]: { [id]: recordValues } }`.
   */
  values(): FieldValues<S> {
    // Null-prototype objects: a collection or record id named `__proto__`
    // becomes an own key instead of changing the object's prototype.
    const out = Object.create(null) as Record<string, unknown>;
    for (const f of this.root.values()) out[f.path] = this.readField(f);
    for (const c of this.collections.values()) {
      const records = Object.create(null) as Record<string, unknown>;
      for (const id of this.recordIds(c)) {
        const record = this.recordMap(c, id);
        if (record === undefined) continue;
        records[id] = Object.freeze(
          Object.fromEntries(
            [...c.fields].map(([name, spec]) => [name, this.readField(this.recordField(c, id, record, name, spec))]),
          ),
        );
      }
      out[c.name] = Object.freeze(records);
    }
    return Object.freeze(out) as FieldValues<S>;
  }

  /**
   * Every current Conflict_Record: root claim fields first, in schema order,
   * then records by collection in schema order, by id ascending, and by
   * field in schema order. `field` is the bare name for a root claim and
   * `<collection>/<id>/<field>` for a record claim.
   */
  conflicts(): ConflictRecord[] {
    const out: ConflictRecord[] = [];
    for (const f of this.root.values()) {
      if (f.spec.policy !== 'claim') continue;
      const conflict = (this.readField(f) as ClaimValue).conflict;
      if (conflict !== null) out.push(conflict);
    }
    for (const c of this.collections.values()) {
      const claims = [...c.fields].filter(([, spec]) => spec.policy === 'claim');
      if (claims.length === 0) continue;
      for (const id of this.recordIds(c)) {
        const record = this.recordMap(c, id);
        if (record === undefined) continue;
        for (const [name, spec] of claims) {
          const conflict = (this.readField(this.recordField(c, id, record, name, spec)) as ClaimValue).conflict;
          if (conflict !== null) out.push(conflict);
        }
      }
    }
    return out;
  }

  /**
   * Calls `cb` with a fresh `values()` snapshot after every transaction that
   * changed the document, whatever its origin. Returns an unsubscribe function.
   */
  subscribe(cb: (values: FieldValues<S>) => void): () => void {
    this.subscribers.add(cb);
    return () => {
      this.subscribers.delete(cb);
    };
  }

  /**
   * Calls `cb` with each `KitErrorEvent` this engine reports: malformed
   * remote data (`invalid-remote-data`) and merged counter totals outside the
   * safe range (`counter-overflow`). Errors are reported, never thrown to the
   * App. A path reports once when it becomes bad, and again only after a
   * valid read of it; an edit skipped on malformed data always reports.
   * Returns an unsubscribe function.
   */
  onError(cb: (event: KitErrorEvent) => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  destroy(): void {
    this.subscribers.clear();
    this.errorListeners.clear();
    this.ydoc.destroy();
  }

  // -------------------------------------------------------------------------

  private rootField(name: string, spec: FieldSpec): ResolvedField {
    const policy = POLICIES[spec.policy];
    const doc = this.ydoc;
    switch (spec.policy) {
      case 'lww': {
        const parent = doc.getMap<unknown>(ROOT_MAP);
        return { path: name, spec, policy, opSlot: { parent, key: name }, readSlot: () => parent.get(name) };
      }
      case 'text': {
        const text = doc.getText(`rv:text:${name}`);
        const rev = { parent: doc.getMap<unknown>(REV_MAP), key: name };
        return { path: name, spec, policy, opSlot: { text, rev }, readSlot: () => text };
      }
      case 'log': {
        const arr = doc.getArray<unknown>(`rv:log:${name}`);
        return { path: name, spec, policy, opSlot: arr, readSlot: () => arr };
      }
      case 'counter':
      case 'max':
      case 'set':
      case 'claim': {
        const map = doc.getMap<unknown>(`rv:f:${name}`);
        return { path: name, spec, policy, opSlot: map, readSlot: () => map };
      }
    }
  }

  private resolve(path: string): ResolvedField {
    if (typeof path !== 'string') throw new UnknownFieldError(String(path));
    const parts = path.split('/');
    if (parts.length === 1) {
      const field = this.root.get(path);
      if (field !== undefined) return field;
    } else if (parts.length === 3) {
      const [cname = '', id = '', name = ''] = parts;
      const c = this.collections.get(cname);
      const spec = c?.fields.get(name);
      const record = c === undefined || spec === undefined ? undefined : this.recordMap(c, id);
      if (c !== undefined && spec !== undefined && record !== undefined) {
        return this.recordField(c, id, record, name, spec);
      }
    }
    throw new UnknownFieldError(path);
  }

  /**
   * Like `resolve`, but a record id whose entry exists and is not a `Y.Map`
   * resolves to `malformed-record` instead of throwing, so the edit can be
   * skipped rather than reported to the App as an unknown field.
   */
  private resolveForWrite(
    path: string,
  ):
    | { readonly kind: 'field'; readonly field: ResolvedField }
    | { readonly kind: 'malformed-record'; readonly recordPath: string; readonly fieldPath: string; readonly spec: FieldSpec } {
    if (typeof path === 'string') {
      const parts = path.split('/');
      if (parts.length === 3) {
        const [cname = '', id = '', name = ''] = parts;
        const c = this.collections.get(cname);
        const spec = c?.fields.get(name);
        if (c !== undefined && spec !== undefined && id !== '' && c.map.has(id) && this.recordMap(c, id) === undefined) {
          return { kind: 'malformed-record', recordPath: `${c.name}/${id}`, fieldPath: path, spec };
        }
      }
    }
    return { kind: 'field', field: this.resolve(path) };
  }

  /** The policy op named `op`, or `PolicyOperationError` when the Field's policy has none. */
  private opOf(spec: FieldSpec, op: string, path: string): DynOp {
    const policy = POLICIES[spec.policy];
    const fn = typeof op === 'string' && Object.hasOwn(policy.ops, op) ? policy.ops[op] : undefined;
    if (fn === undefined) throw new PolicyOperationError(path, policy.name, String(op));
    return fn;
  }

  /**
   * Skips an edit on malformed stored data: writes nothing and emits
   * `invalid-remote-data` for `path`. A skipped edit always emits, because it
   * tells the caller this edit did not happen. It also marks the path as
   * reported, so a later read stays quiet; it is not a valid read, so it never
   * clears that mark.
   */
  private skipEdit(path: string, spec: FieldSpec): ClaimResult | undefined {
    this.reported.add(`invalid-remote-data ${path}`);
    this.emit({ kind: 'invalid-remote-data', path });
    return spec.policy === 'claim' ? Object.freeze({ ok: false, reason: 'invalid-data' }) : undefined;
  }

  /** The record map stored under `id`, or `undefined` when there is none. */
  private recordMap(c: CollectionInfo, id: string): Y.Map<unknown> | undefined {
    if (typeof id !== 'string' || id === '') return undefined;
    const record = c.map.get(id);
    // A record entry that is not a Y.Map is malformed remote data: it is
    // treated as absent (skipped in reads, unknown for writes) and reported
    // by `recordIds`.
    return record instanceof Y.Map ? (record as Y.Map<unknown>) : undefined;
  }

  /**
   * Ids of the well-formed records, ascending in UTF-16 code-unit order (the
   * same on every Replica). An entry that is not a `Y.Map` is left out and
   * reported as `invalid-remote-data` with path `<collection>/<id>`.
   */
  private recordIds(c: CollectionInfo): string[] {
    const ids: string[] = [];
    for (const [id, record] of c.map.entries()) {
      if (record instanceof Y.Map) {
        ids.push(id);
        this.reported.delete(`invalid-remote-data ${c.name}/${id}`);
      } else {
        this.report('invalid-remote-data', `${c.name}/${id}`);
      }
    }
    return ids.sort();
  }

  // Resolved per call: slots are looked up in the record map each time.
  private recordField(c: CollectionInfo, id: string, record: Y.Map<unknown>, name: string, spec: FieldSpec): ResolvedField {
    const path = `${c.name}/${id}/${name}`;
    const policy = POLICIES[spec.policy];
    switch (spec.policy) {
      case 'lww':
        return { path, spec, policy, opSlot: { parent: record, key: name }, readSlot: () => record.get(name) };
      case 'text': {
        const container = record.get(name);
        // A malformed container reads as `{ ok: false }`, so `write` skips the
        // edit before the op ever sees this placeholder slot.
        const opSlot = recordTextSlot(container) ?? { text: null, rev: { parent: record, key: 'rev' } };
        return { path, spec, policy, opSlot, readSlot: () => container };
      }
      case 'counter':
      case 'max':
      case 'set':
      case 'log':
      case 'claim': {
        const container = record.get(name);
        return { path, spec, policy, opSlot: container, readSlot: () => container };
      }
    }
  }

  /**
   * Creates a record in one LOCAL transaction: the record map under a fresh
   * id, then every field's slot through its policy's `create`, in schema order.
   * Every argument is checked first, so a rejected create opens no
   * transaction and writes nothing.
   */
  private createRecord(c: CollectionInfo, initial: unknown): RecordHandle<unknown> {
    if (initial !== undefined && (typeof initial !== 'object' || initial === null || Array.isArray(initial))) {
      throw new TypeError(`Collection '${c.name}': initial values must be an object keyed by field name`);
    }
    const provided = (initial ?? {}) as Readonly<Record<string, unknown>>;
    const id = this.uuid();
    if (typeof id !== 'string' || id === '' || id.includes('/')) {
      throw new TypeError(`Collection '${c.name}': record id must be a non-empty string without '/'`);
    }
    if (c.map.has(id)) throw new Error(`Collection '${c.name}': record id '${id}' already exists`);
    for (const key of Object.keys(provided)) {
      if (!c.fields.has(key)) throw new UnknownFieldError(`${c.name}/${id}/${key}`);
    }
    const valueOf = (name: string): unknown => (Object.hasOwn(provided, name) ? provided[name] : undefined);

    // Dry run: each policy's `create` validates its initial value before it
    // writes. Running every `create` first on a throwaway document means a bad
    // value in a later field cannot leave a half-created record behind (Yjs
    // has no rollback). The key is the field path, so errors name the record.
    const scratch = new Y.Doc();
    try {
      const dry = scratch.getMap<unknown>('dry');
      const dryCtx: WriteCtx = {
        deviceId: this.deviceId,
        clientId: scratch.clientID,
        writerKey: 'dry',
        now: () => 0,
        uuid: () => 'dry',
        origin: null,
      };
      scratch.transact(() => {
        for (const [name, spec] of c.fields) {
          POLICIES[spec.policy].create(dry, `${c.name}/${id}/${name}`, spec, dryCtx, valueOf(name));
        }
      });
    } finally {
      scratch.destroy();
    }

    const ctx = this.ctx();
    this.ydoc.transact(() => {
      const record = new Y.Map<unknown>();
      c.map.set(id, record);
      for (const [name, spec] of c.fields) POLICIES[spec.policy].create(record, name, spec, ctx, valueOf(name));
    }, LOCAL);
    return this.recordHandle(c, id);
  }

  private recordHandle(c: CollectionInfo, id: string): RecordHandle<unknown> {
    const fields = Object.freeze(
      Object.fromEntries([...c.fields].map(([name, spec]) => [name, this.makeHandle(`${c.name}/${id}/${name}`, spec)])),
    );
    return Object.freeze({ id, fields }) as RecordHandle<unknown>;
  }

  /**
   * The validated value of one field. Malformed data reads as the last valid
   * value seen at this path, or the default, and is reported; never throws.
   */
  private readField(field: ResolvedField): unknown {
    const slot = field.readSlot();
    const r = field.policy.read(slot, field.spec, field.path);
    if (!r.ok) {
      this.report('invalid-remote-data', field.path);
      return this.lastValid.has(field.path) ? this.lastValid.get(field.path) : emptyValue(field.spec);
    }
    this.reported.delete(`invalid-remote-data ${field.path}`);
    if (field.spec.policy === 'counter') {
      // The policy already read the total clamped to the bound; only the
      // report is left to the engine.
      const t = counterTotal(slot, field.spec);
      const limit = BigInt(COUNTER_LIMIT);
      if (t.ok && (t.total > limit || t.total < -limit)) this.report('counter-overflow', field.path);
      else this.reported.delete(`counter-overflow ${field.path}`);
    }
    this.lastValid.set(field.path, r.value);
    return r.value;
  }

  /**
   * Emits `{ kind, path }` when the path becomes bad: once, then not again
   * until a read of that path is valid (which deletes the mark).
   */
  private report(kind: 'invalid-remote-data' | 'counter-overflow', path: string): void {
    const key = `${kind} ${path}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.emit({ kind, path });
  }

  /**
   * Sends one event to every `onError` listener. A throwing listener must not
   * break the read, the write or a Yjs transaction, so its error is rethrown
   * from a microtask, as for subscribers.
   */
  private emit(e: { readonly kind: 'invalid-remote-data' | 'counter-overflow'; readonly path: string }): void {
    const event: KitErrorEvent = Object.freeze({ kind: e.kind, path: e.path });
    for (const cb of [...this.errorListeners]) {
      try {
        cb(event);
      } catch (err) {
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  }

  // Built per write: Yjs may change `clientID` when it sees another client
  // using it, and the writer key must follow.
  private ctx(): WriteCtx {
    const clientId = this.ydoc.clientID;
    return {
      deviceId: this.deviceId,
      clientId,
      writerKey: makeWriterKey(this.deviceId, clientId),
      now: this.now,
      uuid: this.uuid,
      origin: LOCAL,
    };
  }

  // Handles go through `write` and `resolve` on every call, so a record
  // handle always acts on the record's current slots.
  private makeHandle(path: string, spec: FieldSpec): object {
    const handle: Record<string, unknown> = {};
    for (const op of Object.keys(POLICIES[spec.policy].ops)) {
      handle[op] = (...args: unknown[]) => this.write(path, op, ...args);
    }
    if (spec.policy === 'claim') {
      handle['winner'] = () => (this.readField(this.resolve(path)) as ClaimValue).winner;
      handle['conflict'] = () => (this.readField(this.resolve(path)) as ClaimValue).conflict;
    }
    return Object.freeze(handle);
  }
}
