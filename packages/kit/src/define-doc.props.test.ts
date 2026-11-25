// Property tests for `defineDoc`. Every `fc.assert` passes a fixed seed so a
// failure replays with the same inputs.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { defineDoc, f, POLICY_NAMES, type FieldSpec, type JsonValue, type PolicyName, type SchemaInput, type ValueType } from './define-doc';

// ---------------------------------------------------------------------------
// Shared arbitraries
// ---------------------------------------------------------------------------

/**
 * Valid Field and collection names: non-empty and free of `/`. Mixes random
 * graphemes with names that are easy to get wrong on plain objects
 * (`__proto__`, `constructor`, inherited method names), integer-like keys that
 * reorder in `Object.keys`, whitespace, dots and non-ASCII text.
 */
const validNameArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: 'grapheme', minLength: 1, maxLength: 12 }).filter((s) => !s.includes('/')),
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
    '.',
    'items.qty',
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
  .filter((plan) => plan.root.length + plan.collections.length > 0);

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
  });
});
