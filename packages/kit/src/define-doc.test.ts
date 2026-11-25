import { describe, expect, expectTypeOf, it } from 'vitest';
import { defineDoc, f, POLICY_NAMES, type FieldSpec, type LwwSpec, type SchemaInput, type SetSpec } from './define-doc';
import { SchemaError } from './errors';

const isDelivery = (v: unknown): v is { qty: number; note: string } =>
  typeof v === 'object' && v !== null && typeof (v as { qty?: unknown }).qty === 'number';

const campBoard = defineDoc({
  name: 'camp-board',
  fields: { title: f.lww('Camp board') },
  collections: {
    items: {
      fields: {
        label: f.lww(''),
        urgency: f.max(0),
        done: f.max(false),
        quantity: f.counter(0),
        notes: f.text(),
        tags: f.set<string>('string'),
        bins: f.set('number'),
        deliveries: f.log(isDelivery),
        courier: f.claim(),
      },
    },
  },
});

// Calls defineDoc with an untyped value, as a JS caller or a generated schema would.
function defineUntyped(schema: unknown) {
  return defineDoc(schema as SchemaInput);
}

function schemaErrorOf(fn: () => unknown): SchemaError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SchemaError);
    return e as SchemaError;
  }
  throw new Error('expected a SchemaError');
}

describe('defineDoc with a valid schema', () => {
  it('mirrors every root and collection field with its name, policy and value type', () => {
    expect(campBoard.name).toBe('camp-board');
    expect(campBoard.fields.title).toMatchObject({ name: 'title', policy: 'lww', valueType: 'json' });
    expect(campBoard.fields.title.spec).toEqual({ policy: 'lww', default: 'Camp board' });

    const items = campBoard.collections.items;
    expect(items.name).toBe('items');
    const summary = Object.fromEntries(
      Object.values(items.fields).map((d) => [d.name, [d.policy, d.valueType]]),
    );
    expect(summary).toEqual({
      label: ['lww', 'json'],
      urgency: ['max', 'number'],
      done: ['max', 'boolean'],
      quantity: ['counter', 'integer'],
      notes: ['text', 'string'],
      tags: ['set', 'string-set'],
      bins: ['set', 'number-set'],
      deliveries: ['log', 'json-log'],
      courier: ['claim', 'claim'],
    });
    expect(items.fields.deliveries.spec).toMatchObject({ policy: 'log', validate: isDelivery });
  });

  it('returns a deeply frozen definition', () => {
    expect(Object.isFrozen(campBoard)).toBe(true);
    expect(Object.isFrozen(campBoard.fields)).toBe(true);
    expect(Object.isFrozen(campBoard.fields.title)).toBe(true);
    expect(Object.isFrozen(campBoard.fields.title.spec)).toBe(true);
    expect(Object.isFrozen(campBoard.collections)).toBe(true);
    expect(Object.isFrozen(campBoard.collections.items)).toBe(true);
    expect(Object.isFrozen(campBoard.collections.items.fields)).toBe(true);
  });

  it('copies lww defaults so later edits to the input do not leak in', () => {
    const input = { tags: ['a'] };
    const def = defineDoc({ name: 'copy', fields: { meta: f.lww(input) } });
    input.tags.push('b');
    expect(def.fields.meta.spec).toEqual({ policy: 'lww', default: { tags: ['a'] } });
  });

  it('accepts a schema with only collections or only root fields', () => {
    expect(Object.keys(defineDoc({ name: 'root-only', fields: { n: f.counter() } }).collections)).toEqual([]);
    const def = defineDoc({ name: 'coll-only', collections: { parts: { fields: { done: f.max(false) } } } });
    expect(Object.keys(def.fields)).toEqual([]);
    expect(def.collections.parts.fields.done.policy).toBe('max');
  });

  it('carries value types in the builder results', () => {
    expectTypeOf(f.lww('')).toEqualTypeOf<LwwSpec<string>>();
    expectTypeOf(f.set<string>('string')).toEqualTypeOf<SetSpec<string>>();
    expectTypeOf(f.set('number')).toEqualTypeOf<SetSpec<number>>();
    expectTypeOf(campBoard.collections.items.fields.quantity.policy).toEqualTypeOf<'counter'>();
    expectTypeOf(campBoard.fields.title.policy).toEqualTypeOf<'lww'>();
  });
});

describe('defineDoc with invalid fields', () => {
  it('collects missing, unknown and two-policy declarations at the root and in collections into one error', () => {
    const err = schemaErrorOf(() =>
      defineUntyped({
        name: 'broken-board',
        fields: {
          title: { default: 'x' },
          ok: f.counter(),
          status: { policy: 'lwww', default: 'x' },
        },
        collections: {
          items: {
            fields: {
              qty: { policy: ['lww', 'counter'], default: 0 },
              label: f.lww(''),
              owner: {},
            },
          },
        },
      }),
    );
    expect(err.schemaName).toBe('broken-board');
    expect([...err.paths].sort()).toEqual(['items.owner', 'items.qty', 'status', 'title']);
    expect(err.message).toContain("Schema 'broken-board'");
    for (const path of ['title', 'status', 'items.qty', 'items.owner']) expect(err.message).toContain(path);
    for (const policy of POLICY_NAMES) expect(err.message).toContain(policy);
    expect(err.message).toContain('missing policy');
    expect(err.message).toContain("unknown policy 'lwww'");
    expect(err.message).toContain("more than one policy ('lww', 'counter')");
    expect(err.message).not.toMatch(/  - ok:/);
  });

  it('never treats a field without a policy as lww', () => {
    const err = schemaErrorOf(() => defineUntyped({ name: 'no-default', fields: { title: { default: 'x' } } }));
    expect(err.paths).toEqual(['title']);
  });

  it('rejects invalid builder parameters for the declared policy', () => {
    const err = schemaErrorOf(() =>
      defineUntyped({
        name: 'params',
        fields: {
          n: { policy: 'counter', default: 1.5 },
          m: { policy: 'max', default: 'high' },
          s: { policy: 'set', memberType: 'object' },
          j: { policy: 'lww', default: undefined },
        },
      }),
    );
    expect([...err.paths].sort()).toEqual(['j', 'm', 'n', 's']);
  });

  it("rejects '.' in Field and collection names alongside other offences", () => {
    const err = schemaErrorOf(() =>
      defineUntyped({
        name: 'dotted',
        fields: { 'a.b': f.lww(''), status: { policy: 'lwww' } },
        collections: {
          'items.v2': { fields: { label: f.lww('') } },
          items: { fields: { 'q.ty': f.counter(), label: f.lww('') } },
        },
      }),
    );
    expect([...err.paths].sort()).toEqual(['a.b', 'items.q.ty', 'items.v2', 'status']);
    expect(err.message).toContain("  - a.b: Field names must be non-empty and contain no '/' or '.'");
    expect(err.message).toContain("  - items.q.ty: Field names must be non-empty and contain no '/' or '.'");
    expect(err.message).toContain("  - items.v2: collection names must be non-empty and contain no '/' or '.'");
    expect(err.message).toContain("  - status: unknown policy 'lwww'");
  });

  it('rejects a collection that shares its name with a root Field', () => {
    const err = schemaErrorOf(() =>
      defineUntyped({
        name: 'clash',
        fields: { items: f.lww('') },
        collections: { items: { fields: { label: f.lww('') } } },
      }),
    );
    expect(err.paths).toEqual(['items']);
    expect(err.message).toContain('  - items: collection name clashes with a root Field of the same name');
  });

  it('reports a name clash in the same error as other offences', () => {
    const err = schemaErrorOf(() =>
      defineUntyped({
        name: 'clash-and-more',
        fields: { items: f.counter(), title: { default: 'x' } },
        collections: { items: { fields: { label: f.lww('') } } },
      }),
    );
    expect([...err.paths].sort()).toEqual(['items', 'title']);
    expect(err.message).toContain('  - items: collection name clashes with a root Field of the same name');
    expect(err.message).toContain('  - title: missing policy');
  });

  it('rejects a collection without a fields object', () => {
    const err = schemaErrorOf(() =>
      defineUntyped({ name: 'bad-coll', fields: { t: f.text() }, collections: { items: {} } }),
    );
    expect(err.paths).toEqual(['items']);
  });
});

describe('defineDoc with zero fields', () => {
  it.each([
    { name: 'empty' },
    { name: 'empty', fields: {} },
    { name: 'empty', fields: {}, collections: {} },
    { name: 'empty', fields: {}, collections: { items: { fields: {} } } },
  ])('throws the no-Fields error for %j', (schema) => {
    const err = schemaErrorOf(() => defineUntyped(schema));
    expect(err.message).toBe("Schema 'empty' declares no Fields");
    expect(err.schemaName).toBe('empty');
  });
});

describe('defineDoc type checks', () => {
  it('accepts a dynamically built Record<string, FieldSpec>', () => {
    const fields: Record<string, FieldSpec> = { a: f.text(), b: f.claim() };
    const def = defineDoc({ name: 'dynamic', fields });
    expect(Object.keys(def.fields)).toEqual(['a', 'b']);
  });
});
