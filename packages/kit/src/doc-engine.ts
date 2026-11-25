// DocEngine: one Y.Doc per engine, typed field handles, writes and reads.
//
// Yjs layout (design.md, "Yjs document layout"):
//   rv:root          Y.Map   lww root fields, keyed by field name
//   rv:f:<field>     Y.Map   counter, max, set, claim root fields
//   rv:text:<field>  Y.Text  text root field content
//   rv:rev           Y.Map   `rev` keys of root text fields (<field> -> uuid)
//   rv:log:<field>   Y.Array log root field entries
// Root types merge by name, so no Replica ever creates a root field's
// container concurrently with another (design "Container creation").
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
import {
  claimPolicy,
  counterPolicy,
  logPolicy,
  lwwPolicy,
  makeWriterKey,
  maxPolicy,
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

/** Handles for a fields object (`S['fields']`, or a collection's fields in task 5.2). */
export type FieldHandles<F> = { readonly [K in keyof F & string]: HandleFor<F[K]> };

type RootFieldSpecs<S> = S extends { readonly fields: infer F } ? F : Record<never, never>;

/** The validated snapshot of a document's root fields. Record collections are added in task 5.2. */
export type FieldValues<S> = { readonly [K in keyof RootFieldSpecs<S> & string]: ValueFor<RootFieldSpecs<S>[K]> };

// ---------------------------------------------------------------------------
// Policy dispatch. The engine picks the policy by the Field's policy name, so
// the spec and slot it passes always belong to that policy.

type DynOp = (target: FieldTarget<FieldSpec>, ctx: WriteCtx, ...args: unknown[]) => unknown;

interface DynPolicy {
  readonly name: PolicyName;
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

/** A resolved Field: its path, declaration, policy and where it lives in the Y.Doc. */
interface ResolvedField {
  /** The path named in errors and Conflict_Records: the bare name for a root field. */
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
  private readonly subscribers = new Set<(values: FieldValues<S>) => void>();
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

    this.fields = Object.freeze(
      Object.fromEntries([...this.root.values()].map((f) => [f.path, this.makeHandle(f)])),
    ) as FieldHandles<RootFieldSpecs<S>>;

    ydoc.on('afterTransaction', (tr: Y.Transaction) => {
      if (this.subscribers.size === 0 || !changedDoc(tr)) return;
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
   * `path` is a root field name (`title`). Record paths
   * (`<collection>/<id>/<field>`) arrive in task 5.2.
   * Throws `UnknownFieldError` for an undeclared key and `PolicyOperationError`
   * for an op the field's policy lacks, both before any transaction.
   * Returns the `ClaimResult` of a `claim` op and `undefined` otherwise.
   */
  write(path: string, op: string, ...args: unknown[]): ClaimResult | undefined {
    const field = this.resolve(path);
    const fn = typeof op === 'string' && Object.hasOwn(field.policy.ops, op) ? field.policy.ops[op] : undefined;
    if (fn === undefined) throw new PolicyOperationError(field.path, field.policy.name, String(op));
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

  /** The merged values of every root field, read through its policy. */
  values(): FieldValues<S> {
    return Object.freeze(
      Object.fromEntries([...this.root.values()].map((f) => [f.path, this.readField(f)])),
    ) as FieldValues<S>;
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

  destroy(): void {
    this.subscribers.clear();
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
    if (typeof path === 'string' && !path.includes('/')) {
      const field = this.root.get(path);
      if (field !== undefined) return field;
    }
    // TODO(5.2): resolve record paths `<collection>/<id>/<field>`.
    throw new UnknownFieldError(String(path));
  }

  private readField(field: ResolvedField): unknown {
    const r = field.policy.read(field.readSlot(), field.spec, field.path);
    // TODO(5.3): on { ok: false }, use the last valid value cached for this
    // path and emit `invalid-remote-data`. For now, show the default.
    return r.ok ? r.value : emptyValue(field.spec);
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

  private makeHandle(field: ResolvedField): object {
    const handle: Record<string, unknown> = {};
    for (const op of Object.keys(field.policy.ops)) {
      handle[op] = (...args: unknown[]) => this.write(field.path, op, ...args);
    }
    if (field.spec.policy === 'claim') {
      handle['winner'] = () => (this.readField(field) as ClaimValue).winner;
      handle['conflict'] = () => (this.readField(field) as ClaimValue).conflict;
    }
    return Object.freeze(handle);
  }
}
