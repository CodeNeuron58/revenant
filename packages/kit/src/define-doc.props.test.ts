// Property tests for `defineDoc`. Every `fc.assert` passes a fixed seed so a
// failure replays with the same inputs.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { defineDoc, f, POLICY_NAMES, type FieldSpec, type JsonValue, type PolicyName, type SchemaInput, type ValueType } from './define-doc';
import { SchemaError } from './errors';

// ---------------------------------------------------------------------------
// Shared arbitraries
// ---------------------------------------------------------------------------

/**
 * Valid Field and collection names: non-empty and free of `/` and `.`. Mixes
 * random graphemes with names that are easy to get wrong on plain objects
 * (`__proto__`, `constructor`, inherited method names), integer-like keys that
 * reorder in `Object.keys`, whitespace and non-ASCII text.
 */
const validNameArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: 'grapheme', minLength: 1, maxLength: 12 }).filter((s) => !s.includes('/') && !s.includes('.')),
  fc.constantFrom(
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'hasOwnProperty',
    'valueOf',
    ' ',
    'a b',
    '名前',
    '😀',
    '0',
    '42',
    '-1',
  ),
);

/** A field declaration made only through the `f.*` builders, with the policy and value type it must produce. */
interface BuiltField {
  readonly spec: FieldSpec;
  readonly policy: PolicyName;
  readonly valueType: ValueType;
}

const acceptAnyJson = (v: unknown): v is JsonValue => v !== undefined;

const lwwArb: fc.Arbitrary<BuiltField> = fc
  .tuple(fc.jsonValue({ maxDepth: 3, stringUnit: 'grapheme' }), fc.boolean())
  .map(([d, withValidate]) => {
    const value = d as JsonValue;
    return {
      spec: withValidate ? f.lww(value, acceptAnyJson) : f.lww(value),
      policy: 'lww' as const,
      valueType: 'json' as const,
    };
  });

const counterArb: fc.Arbitrary<BuiltField> = fc
  .option(fc.maxSafeInteger(), { nil: undefined })
  .map((d) => ({
    spec: d === undefined ? f.counter() : f.counter(d),
    policy: 'counter' as const,
    valueType: 'integer' as const,
  }));

const maxArb: fc.Arbitrary<BuiltField> = fc.oneof(
  fc.double({ noNaN: true, noDefaultInfinity: true }).map((d) => ({
    spec: f.max(d),
    policy: 'max' as const,
    valueType: 'number' as const,
  })),
  fc.boolean().map((d) => ({ spec: f.max(d), policy: 'max' as const, valueType: 'boolean' as const })),
);

const setArb: fc.Arbitrary<BuiltField> = fc.constantFrom(
  { spec: f.set('string'), policy: 'set' as const, valueType: 'string-set' as const },
  { spec: f.set('number'), policy: 'set' as const, valueType: 'number-set' as const },
);

const textArb: fc.Arbitrary<BuiltField> = fc.constant(null).map(() => ({
  spec: f.text(),
  policy: 'text' as const,
  valueType: 'string' as const,
}));

const logArb: fc.Arbitrary<BuiltField> = fc.boolean().map((withValidate) => ({
  spec: withValidate ? f.log(acceptAnyJson) : f.log(),
  policy: 'log' as const,
  valueType: 'json-log' as const,
}));

const claimArb: fc.Arbitrary<BuiltField> = fc.constant(null).map(() => ({
  spec: f.claim(),
  policy: 'claim' as const,
  valueType: 'claim' as const,
}));

/** Any builder-made field, across all seven policies. */
const builtFieldArb: fc.Arbitrary<BuiltField> = fc.oneof(
  lwwArb,
  counterArb,
  maxArb,
  setArb,
  textArb,
  logArb,
  claimArb,
);

/** A non-empty-or-empty list of uniquely named fields. */
const namedFieldsArb = (minLength: number): fc.Arbitrary<Array<readonly [string, BuiltField]>> =>
  fc.uniqueArray(fc.tuple(validNameArb, builtFieldArb), {
    minLength,
    maxLength: 8,
    selector: ([name]) => name,
  });

/** A valid schema plan: 0..8 root fields and 0..4 collections of 1..8 fields each, with at least one field overall. */
interface SchemaPlan {
  readonly name: string;
  readonly root: ReadonlyArray<readonly [string, BuiltField]>;
  readonly collections: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, BuiltField]>]>;
}

const schemaPlanArb: fc.Arbitrary<SchemaPlan> = fc
  .record({
    name: fc.string({ unit: 'grapheme', minLength: 1, maxLength: 16 }),
    root: namedFieldsArb(0),
    collections: fc.uniqueArray(fc.tuple(validNameArb, namedFieldsArb(1)), {
      minLength: 0,
      maxLength: 4,
      selector: ([name]) => name,
    }),
  })
  .filter((plan) => plan.root.length + plan.collections.length > 0)
  // A collection may not share its name with a root Field, so keep the two name sets disjoint.
  .filter((plan) => plan.collections.every(([c]) => !plan.root.some(([n]) => n === c)));

/**
 * Builds the schema object handed to `defineDoc`. `Object.fromEntries` defines
 * own properties, so a name such as `__proto__` becomes a real key rather than
 * changing the object's prototype.
 */
function toSchemaInput(plan: SchemaPlan): SchemaInput {
  const fieldMap = (entries: ReadonlyArray<readonly [string, BuiltField]>): Record<string, FieldSpec> =>
    Object.fromEntries(entries.map(([n, b]) => [n, b.spec]));
  return {
    name: plan.name,
    fields: fieldMap(plan.root),
    collections: Object.fromEntries(plan.collections.map(([c, entries]) => [c, { fields: fieldMap(entries) }])),
  };
}

// Loose view of a definition for runtime inspection with arbitrary names.
interface LooseFieldDef {
  readonly name: string;
  readonly policy: string;
  readonly valueType: string;
  readonly spec: unknown;
}
interface LooseDefinition {
  readonly name: string;
  readonly fields: Readonly<Record<string, LooseFieldDef>>;
  readonly collections: Readonly<Record<string, { readonly name: string; readonly fields: Readonly<Record<string, LooseFieldDef>> }>>;
}

function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(isDeepFrozen);
}

const sorted = (keys: Iterable<string>): string[] => [...keys].sort();

// ---------------------------------------------------------------------------
// Property 1
// ---------------------------------------------------------------------------

// Feature: kit-local-first-sync, Property 1: Valid schema definitions mirror their declarations
describe('Property 1: Valid schema definitions mirror their declarations', () => {
  it('lists exactly the declared root and collection fields with their name, policy and value type', () => {
    // **Validates: Requirements 1.1, 1.8**
    fc.assert(
      fc.property(schemaPlanArb, (plan) => {
        const def = defineDoc(toSchemaInput(plan)) as unknown as LooseDefinition;

        const expectFields = (
          actual: Readonly<Record<string, LooseFieldDef>>,
          declared: ReadonlyArray<readonly [string, BuiltField]>,
        ): void => {
          expect(sorted(Object.keys(actual))).toEqual(sorted(declared.map(([n]) => n)));
          for (const [fieldName, built] of declared) {
            expect(Object.hasOwn(actual, fieldName)).toBe(true);
            const entry = actual[fieldName];
            expect(entry).toEqual({
              name: fieldName,
              policy: built.policy,
              valueType: built.valueType,
              spec: built.spec,
            });
            expect(entry?.policy).toBe(built.spec.policy);
            expect(POLICY_NAMES).toContain(entry?.policy);
          }
        };

        expect(def.name).toBe(plan.name);
        expect(sorted(Object.keys(def))).toEqual(['collections', 'fields', 'name']);
        expectFields(def.fields, plan.root);

        expect(sorted(Object.keys(def.collections))).toEqual(sorted(plan.collections.map(([c]) => c)));
        for (const [collectionName, declared] of plan.collections) {
          expect(Object.hasOwn(def.collections, collectionName)).toBe(true);
          const collection = def.collections[collectionName];
          expect(collection?.name).toBe(collectionName);
          expect(sorted(Object.keys(collection ?? {}))).toEqual(['fields', 'name']);
          expectFields(collection?.fields ?? {}, declared);
        }

        expect(isDeepFrozen(def)).toBe(true);
      }),
      { seed: 0x2026_1031, numRuns: 200 },
    );
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Property 2
// ---------------------------------------------------------------------------

/** One way to break a valid declaration, with the reason `defineDoc` must give for it. */
interface Corruption {
  readonly kind: 'missing' | 'unknown' | 'multi';
  /** Readable name, so a counterexample shows which corruption was used. */
  readonly label: string;
  /** Returns a broken copy of the declaration. Never mutates `spec`. */
  readonly apply: (spec: FieldSpec) => unknown;
  /** Start of the reason `defineDoc` reports for the offending path. */
  readonly reason: string;
}

const withPolicy = (spec: FieldSpec, policy: unknown): Record<string, unknown> => ({ ...spec, policy });

const withoutPolicy = (spec: FieldSpec): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...spec };
  delete copy['policy'];
  return copy;
};

const isPolicyString = (v: unknown): boolean =>
  typeof v === 'string' && (POLICY_NAMES as readonly string[]).includes(v);

/** Missing policy: key removed, `undefined`, an empty array, or a declaration that is not an object. */
const missingPolicyArb: fc.Arbitrary<Corruption> = fc.constantFrom<Corruption>(
  { kind: 'missing', label: 'policy key removed', apply: withoutPolicy, reason: 'missing policy' },
  { kind: 'missing', label: 'policy: undefined', apply: (s) => withPolicy(s, undefined), reason: 'missing policy' },
  { kind: 'missing', label: 'policy: []', apply: (s) => withPolicy(s, []), reason: 'missing policy' },
  { kind: 'missing', label: 'empty declaration {}', apply: () => ({}), reason: 'missing policy' },
  { kind: 'missing', label: 'null declaration', apply: () => null, reason: 'missing policy' },
);

/** Unknown policy: any string other than the seven names, near-misses, and non-string values. */
const unknownPolicyArb: fc.Arbitrary<Corruption> = fc
  .oneof(
    fc.string({ unit: 'grapheme', maxLength: 12 }).filter((s) => !isPolicyString(s)),
    fc.constantFrom<unknown>(
      'LWW',
      ' lww',
      'lww ',
      '',
      'Lww',
      'Counter',
      'counters',
      'lww,counter',
      'lww|counter',
      'last-write-wins',
      'toString',
      '__proto__',
    ),
    fc.constantFrom<unknown>(null, 0, 42, Number.NaN, true, false, {}, { policy: 'lww' }),
  )
  .map((value) => ({
    kind: 'unknown' as const,
    label: `policy: ${String(typeof value === 'string' ? JSON.stringify(value) : value)}`,
    apply: (s: FieldSpec) => withPolicy(s, value),
    reason: 'unknown policy',
  }));

/**
 * More than one policy. `defineDoc` reads an array `policy` with two or more
 * entries as several policies, whatever the entries are. A one-element array
 * is also rejected, as "must be a single name".
 */
const multiPolicyArb: fc.Arbitrary<Corruption> = fc.oneof(
  fc
    .oneof(
      fc.array(fc.constantFrom(...POLICY_NAMES), { minLength: 2, maxLength: 7 }),
      fc.array(fc.oneof(fc.constantFrom(...POLICY_NAMES), fc.string({ maxLength: 6 })), {
        minLength: 2,
        maxLength: 4,
      }),
    )
    .map((policies) => ({
      kind: 'multi' as const,
      label: `policy: ${JSON.stringify(policies)}`,
      apply: (s: FieldSpec) => withPolicy(s, policies),
      reason: 'more than one policy',
    })),
  fc.constantFrom(...POLICY_NAMES).map((p) => ({
    kind: 'multi' as const,
    label: `policy: ["${p}"]`,
    apply: (s: FieldSpec) => withPolicy(s, [p]),
    reason: 'policy must be a single name',
  })),
);

const corruptionArb: fc.Arbitrary<Corruption> = fc.oneof(missingPolicyArb, unknownPolicyArb, multiPolicyArb);

/** A valid schema plan plus one optional corruption per field (root fields first, then each collection in order). */
interface CorruptPlan {
  readonly plan: SchemaPlan;
  readonly corruptions: ReadonlyArray<Corruption | null>;
}

const corruptPlanArb: fc.Arbitrary<CorruptPlan> = schemaPlanArb.chain((plan) => {
  const total = plan.root.length + plan.collections.reduce((n, [, entries]) => n + entries.length, 0);
  return fc
    .array(fc.option(corruptionArb, { nil: null }), { minLength: total, maxLength: total })
    .filter((corruptions) => corruptions.some((c) => c !== null))
    .map((corruptions) => ({ plan, corruptions }));
});

interface Offending {
  readonly path: string;
  readonly collection: string | null;
  readonly field: string;
  readonly corruption: Corruption;
}

/** Builds the broken schema object and lists every field that was corrupted. */
function toInvalidInput({ plan, corruptions }: CorruptPlan): { input: unknown; offending: Offending[] } {
  const offending: Offending[] = [];
  let index = 0;
  const fieldMap = (
    entries: ReadonlyArray<readonly [string, BuiltField]>,
    collection: string | null,
  ): Record<string, unknown> =>
    Object.fromEntries(
      entries.map(([field, built]) => {
        const corruption = corruptions[index++] ?? null;
        if (corruption === null) return [field, built.spec];
        const path = collection === null ? field : `${collection}.${field}`;
        offending.push({ path, collection, field, corruption });
        return [field, corruption.apply(built.spec)];
      }),
    );
  const input = {
    name: plan.name,
    fields: fieldMap(plan.root, null),
    collections: Object.fromEntries(plan.collections.map(([c, entries]) => [c, { fields: fieldMap(entries, c) }])),
  };
  return { input, offending };
}

// Runtime test: the compile-time `ValidSchema` check is bypassed on purpose.
const defineDocUnchecked = defineDoc as unknown as (schema: unknown) => unknown;

// Feature: kit-local-first-sync, Property 2: Invalid schemas are rejected completely
describe('Property 2: Invalid schemas are rejected completely', () => {
  it('throws one SchemaError naming the schema, every offending path and all seven policies, and returns nothing', () => {
    // **Validates: Requirements 1.3, 1.4, 1.9**
    fc.assert(
      fc.property(corruptPlanArb, (corruptPlan) => {
        const { input, offending } = toInvalidInput(corruptPlan);
        const schemaName = corruptPlan.plan.name;

        let result: unknown;
        let thrown: unknown;
        try {
          result = defineDocUnchecked(input);
        } catch (e) {
          thrown = e;
        }

        // Req 1.3: no definition, partial or otherwise.
        expect(result).toBeUndefined();
        expect(thrown).toBeInstanceOf(SchemaError);
        const error = thrown as SchemaError;

        // Names the schema.
        expect(error.schemaName).toBe(schemaName);
        expect(error.message).toContain(`Schema '${schemaName}'`);

        // Lists the seven accepted policies.
        expect(error.message).toContain(`Every Field must declare exactly one policy: ${POLICY_NAMES.join(', ')}.`);
        for (const p of POLICY_NAMES) expect(error.message).toContain(p);

        // Names every offending field and no valid one. Names cannot contain
        // '.', so each path names one declaration.
        expect(sorted(error.paths)).toEqual(sorted(offending.map((o) => o.path)));
        expect(new Set(error.paths).size).toBe(error.paths.length);
        for (const { path, corruption } of offending) {
          // Req 1.4: a field without a policy is reported, never read as `lww`.
          expect(error.message).toContain(`  - ${path}: ${corruption.reason}`);
        }

        // Req 1.9: collection fields are named by collection name and field name.
        for (const o of offending) {
          if (o.collection !== null) expect(error.paths).toContain(`${o.collection}.${o.field}`);
        }
      }),
      { seed: 0x2026_1032, numRuns: 200 },
    );
  }, 30_000);
});
