// Schema declaration. Every Field names exactly one merge policy, checked at
// compile time by the types below and at runtime by `defineDoc` (Req 1).
// No default policy is ever filled in (Req 1.4).

import { SchemaError } from './errors';

/** The seven merge policies. */
export type PolicyName = 'lww' | 'counter' | 'max' | 'set' | 'text' | 'log' | 'claim';

/** Every accepted policy, in the order used in error messages. */
export const POLICY_NAMES: readonly PolicyName[] = Object.freeze([
  'lww',
  'counter',
  'max',
  'set',
  'text',
  'log',
  'claim',
]);

export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
export type MaxValue = number | boolean;
export type SetMember = string | number;

/**
 * Runtime description of a Field's value type, recorded in the definition.
 * `lww` and `log` values are any JSON (narrowed by `validate`), `counter` is a
 * safe integer, `max` is a number or a boolean (from its default), `set`
 * members are strings or numbers, `text` is a string and `claim` holds claimants.
 */
export type ValueType =
  | 'json'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'string-set'
  | 'number-set'
  | 'string'
  | 'json-log'
  | 'claim';

// Phantom carrier for a Field's value type. Never present at runtime.
declare const valueTag: unique symbol;
interface Phantom<T> {
  readonly [valueTag]?: T;
}

export interface LwwSpec<T extends JsonValue = JsonValue> extends Phantom<T> {
  readonly policy: 'lww';
  readonly default: T;
  readonly validate?: (v: unknown) => boolean;
}
export interface CounterSpec {
  readonly policy: 'counter';
  readonly default: number;
}
export interface MaxSpec<T extends MaxValue = MaxValue> extends Phantom<T> {
  readonly policy: 'max';
  readonly default: T;
}
export interface SetSpec<T extends SetMember = SetMember> extends Phantom<T> {
  readonly policy: 'set';
  readonly memberType: 'string' | 'number';
}
export interface TextSpec {
  readonly policy: 'text';
}
export interface LogSpec<T extends JsonValue = JsonValue> extends Phantom<T> {
  readonly policy: 'log';
  readonly validate?: (v: unknown) => boolean;
}
export interface ClaimSpec {
  readonly policy: 'claim';
}

/** A Field declaration: a discriminated union on a single literal `policy`. */
export type FieldSpec = LwwSpec | CounterSpec | MaxSpec | SetSpec | TextSpec | LogSpec | ClaimSpec;

/** The value type carried by a Field declaration. */
export type SpecValue<F> =
  F extends LwwSpec<infer T>
    ? T
    : F extends MaxSpec<infer T>
      ? T
      : F extends SetSpec<infer T>
        ? T
        : F extends LogSpec<infer T>
          ? T
          : F extends CounterSpec
            ? number
            : F extends TextSpec
              ? string
              : never;

type Widen<T> = T extends string ? string : T extends number ? number : T extends boolean ? boolean : T;

function lww<T extends JsonValue>(defaultValue: NoInfer<T>, validate: (v: unknown) => v is T): LwwSpec<T>;
function lww<T extends JsonValue>(defaultValue: T, validate?: (v: unknown) => boolean): LwwSpec<Widen<T>>;
function lww(defaultValue: JsonValue, validate?: (v: unknown) => boolean): LwwSpec {
  return validate === undefined
    ? { policy: 'lww', default: defaultValue }
    : { policy: 'lww', default: defaultValue, validate };
}

function counter(defaultValue = 0): CounterSpec {
  return { policy: 'counter', default: defaultValue };
}

function max<T extends MaxValue>(defaultValue: T): MaxSpec<Widen<T>> {
  return { policy: 'max', default: defaultValue as Widen<T> };
}

function set<T extends string = string>(memberType: 'string'): SetSpec<T>;
function set<T extends number = number>(memberType: 'number'): SetSpec<T>;
function set(memberType: 'string' | 'number'): SetSpec {
  return { policy: 'set', memberType };
}

function text(): TextSpec {
  return { policy: 'text' };
}

function log<T extends JsonValue = JsonValue>(validate?: (v: unknown) => v is T): LogSpec<T> {
  return validate === undefined ? { policy: 'log' } : { policy: 'log', validate };
}

function claim(): ClaimSpec {
  return { policy: 'claim' };
}

/**
 * Field builders. Each returns a declaration whose `policy` is one literal and
 * whose value type is carried in a phantom type parameter.
 *
 * `f.lww(default)` widens a literal default (`f.lww('')` is a string field);
 * pass a type guard as `validate` to keep a narrower type.
 */
export const f = Object.freeze({ lww, counter, max, set, text, log, claim });

export interface CollectionInput {
  readonly fields: Readonly<Record<string, FieldSpec>>;
}

export interface SchemaInput {
  readonly name: string;
  readonly fields?: Readonly<Record<string, FieldSpec>>;
  readonly collections?: Readonly<Record<string, CollectionInput>>;
}

type IsUnion<T, U = T> = [T] extends [never] ? false : T extends unknown ? ([U] extends [T] ? false : true) : never;

/** Maps a declaration whose `policy` is a widened union (such as `'lww' | 'counter'`) to `never`. */
type SinglePolicy<F> = F extends { readonly policy: infer P } ? (true extends IsUnion<P> ? never : F) : never;

type ValidFields<F> = { readonly [K in keyof F]: SinglePolicy<F[K]> };

/** Compile-time check that every Field, at the root and in every collection, names a single policy. */
export type ValidSchema<S> = (S extends { readonly fields: infer F } ? { readonly fields: ValidFields<F> } : unknown) &
  (S extends { readonly collections: infer C }
    ? {
        readonly collections: {
          readonly [K in keyof C]: C[K] extends { readonly fields: infer F } ? { readonly fields: ValidFields<F> } : never;
        };
      }
    : unknown);

/** One Field in a definition: its name, policy, value type, and a frozen copy of its declaration. */
export interface FieldDefinition<F = FieldSpec> {
  readonly name: string;
  readonly policy: F extends { readonly policy: infer P } ? P : never;
  readonly valueType: ValueType;
  readonly spec: F;
}

export interface CollectionDefinition<F = Readonly<Record<string, FieldSpec>>> {
  readonly name: string;
  readonly fields: { readonly [K in keyof F & string]: FieldDefinition<F[K]> };
}

type RootSpecs<S> = S extends { readonly fields: infer F } ? F : {};
type CollectionSpecs<S> = S extends { readonly collections: infer C } ? C : {};
type CollectionFields<C> = C extends { readonly fields: infer F } ? F : never;

declare const schemaTag: unique symbol;

/** The frozen result of `defineDoc`. */
export interface DocDefinition<S extends SchemaInput = SchemaInput> {
  readonly name: string;
  readonly fields: { readonly [K in keyof RootSpecs<S> & string]: FieldDefinition<RootSpecs<S>[K]> };
  readonly collections: {
    readonly [C in keyof CollectionSpecs<S> & string]: CollectionDefinition<CollectionFields<CollectionSpecs<S>[C]>>;
  };
  /** Phantom: the declared schema type, used to derive typed handles. Never present at runtime. */
  readonly [schemaTag]?: S;
}

const POLICY_SET: ReadonlySet<string> = new Set(POLICY_NAMES);

/** True when `value` is exactly one of the seven policy names. */
export function isPolicyName(value: unknown): value is PolicyName {
  return typeof value === 'string' && POLICY_SET.has(value);
}

interface Offence {
  readonly path: string;
  readonly reason: string;
}

type Checked = { readonly ok: true; readonly def: FieldDefinition } | { readonly ok: false; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJson(value: unknown, seen: Set<unknown> = new Set()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  const ok = Array.isArray(value)
    ? value.every((v) => isJson(v, seen))
    : Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
      ? Object.values(value).every((v) => isJson(v, seen))
      : false;
  seen.delete(value);
  return ok;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

function isValidName(name: string): boolean {
  return name.length > 0 && !name.includes('/') && !name.includes('.');
}

function describePolicy(value: unknown): string {
  if (typeof value === 'string') return `'${value}'`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

// Checks one declaration and returns a frozen copy of it. The copy holds only
// the known keys of its policy, so nothing undeclared reaches the engine.
function checkField(name: string, raw: unknown): Checked {
  if (!isRecord(raw) || raw['policy'] === undefined) return { ok: false, reason: 'missing policy' };
  const policy: unknown = raw['policy'];
  if (Array.isArray(policy)) {
    if (policy.length === 0) return { ok: false, reason: 'missing policy' };
    if (policy.length > 1) return { ok: false, reason: `more than one policy (${policy.map(describePolicy).join(', ')})` };
    return { ok: false, reason: `policy must be a single name, got ${describePolicy(policy)}` };
  }
  if (!isPolicyName(policy)) return { ok: false, reason: `unknown policy ${describePolicy(policy)}` };

  const validate: unknown = raw['validate'];
  if ((policy === 'lww' || policy === 'log') && validate !== undefined && typeof validate !== 'function') {
    return { ok: false, reason: `'${policy}' validate must be a function` };
  }

  let spec: FieldSpec;
  let valueType: ValueType;
  switch (policy) {
    case 'lww': {
      const d = raw['default'];
      if (!isJson(d)) return { ok: false, reason: "'lww' default must be a JSON value" };
      if (typeof validate === 'function' && validate(d) !== true) {
        return { ok: false, reason: "'lww' default does not pass its validate function" };
      }
      const copy = structuredClone(d);
      spec =
        typeof validate === 'function'
          ? { policy, default: copy, validate: validate as (v: unknown) => boolean }
          : { policy, default: copy };
      valueType = 'json';
      break;
    }
    case 'counter': {
      const d = raw['default'];
      if (!Number.isSafeInteger(d)) return { ok: false, reason: "'counter' default must be a safe integer" };
      spec = { policy, default: d as number };
      valueType = 'integer';
      break;
    }
    case 'max': {
      const d = raw['default'];
      if (typeof d === 'boolean') {
        spec = { policy, default: d };
        valueType = 'boolean';
      } else if (typeof d === 'number' && Number.isFinite(d)) {
        spec = { policy, default: d };
        valueType = 'number';
      } else {
        return { ok: false, reason: "'max' default must be a finite number or a boolean" };
      }
      break;
    }
    case 'set': {
      const m = raw['memberType'];
      if (m !== 'string' && m !== 'number') return { ok: false, reason: "'set' memberType must be 'string' or 'number'" };
      spec = { policy, memberType: m };
      valueType = m === 'string' ? 'string-set' : 'number-set';
      break;
    }
    case 'text':
      spec = { policy };
      valueType = 'string';
      break;
    case 'log':
      spec =
        typeof validate === 'function' ? { policy, validate: validate as (v: unknown) => boolean } : { policy };
      valueType = 'json-log';
      break;
    case 'claim':
      spec = { policy };
      valueType = 'claim';
      break;
  }
  return { ok: true, def: deepFreeze({ name, policy, valueType, spec }) };
}

// Checks every declaration in one fields object. Offending paths are prefixed
// with the collection name (`items.qty`) for collection fields.
function checkFields(
  raw: Record<string, unknown>,
  prefix: string,
  offences: Offence[],
): Record<string, FieldDefinition> {
  const out: Record<string, FieldDefinition> = Object.create(null);
  for (const [name, decl] of Object.entries(raw)) {
    const path = prefix + name;
    if (!isValidName(name)) {
      offences.push({ path, reason: "Field names must be non-empty and contain no '/' or '.'" });
      continue;
    }
    const checked = checkField(name, decl);
    if (checked.ok) out[name] = checked.def;
    else offences.push({ path, reason: checked.reason });
  }
  return out;
}

/**
 * Turns a schema declaration into a frozen, typed document definition.
 *
 * Every Field at the root and in every collection must name exactly one of
 * `lww`, `counter`, `max`, `set`, `text`, `log`, `claim`. Otherwise one
 * `SchemaError` names the schema, every offending field path and the seven
 * accepted policies, and no definition is returned.
 */
export function defineDoc<const S extends SchemaInput>(schema: S & ValidSchema<S>): DocDefinition<S> {
  const raw: unknown = schema;
  if (!isRecord(raw) || typeof raw['name'] !== 'string' || raw['name'].length === 0) {
    throw new SchemaError('A schema must have a non-empty string name');
  }
  const schemaName = raw['name'];
  const rawFields = raw['fields'] ?? {};
  const rawCollections = raw['collections'] ?? {};
  if (!isRecord(rawFields)) {
    throw new SchemaError(`Schema '${schemaName}': fields must be an object of Field declarations`, { schemaName });
  }
  if (!isRecord(rawCollections)) {
    throw new SchemaError(`Schema '${schemaName}': collections must be an object of collection declarations`, {
      schemaName,
    });
  }

  const offences: Offence[] = [];
  let declared = Object.keys(rawFields).length;
  const fields = checkFields(rawFields, '', offences);

  const collections: Record<string, CollectionDefinition> = Object.create(null);
  for (const [cname, cdecl] of Object.entries(rawCollections)) {
    if (!isValidName(cname)) {
      offences.push({ path: cname, reason: "collection names must be non-empty and contain no '/' or '.'" });
      continue;
    }
    // `values()` holds root Fields and collections at the same top level.
    if (Object.hasOwn(rawFields, cname)) {
      offences.push({ path: cname, reason: 'collection name clashes with a root Field of the same name' });
    }
    const cfields = isRecord(cdecl) ? cdecl['fields'] : undefined;
    if (!isRecord(cfields)) {
      offences.push({ path: cname, reason: 'collection must declare a fields object' });
      continue;
    }
    declared += Object.keys(cfields).length;
    collections[cname] = { name: cname, fields: Object.freeze(checkFields(cfields, `${cname}.`, offences)) };
  }

  if (offences.length > 0) {
    const lines = offences.map((o) => `  - ${o.path}: ${o.reason}`).join('\n');
    throw new SchemaError(
      `Schema '${schemaName}' has invalid Field declarations:\n${lines}\n` +
        `Every Field must declare exactly one policy: ${POLICY_NAMES.join(', ')}.`,
      { schemaName, paths: offences.map((o) => o.path) },
    );
  }
  if (declared === 0) {
    throw new SchemaError(`Schema '${schemaName}' declares no Fields`, { schemaName });
  }

  for (const c of Object.values(collections)) Object.freeze(c);
  return Object.freeze({
    name: schemaName,
    fields: Object.freeze(fields),
    collections: Object.freeze(collections),
  }) as unknown as DocDefinition<S>;
}
