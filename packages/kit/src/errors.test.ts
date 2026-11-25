import { describe, expect, it } from 'vitest';
import {
  CounterRangeError,
  InvalidStateSummaryError,
  InvalidUpdateError,
  PolicyOperationError,
  SchemaError,
  UnknownFieldError,
} from './errors';

describe('kit errors', () => {
  it('name the key, field, policy and operation involved', () => {
    const unknown = new UnknownFieldError('colour');
    expect(unknown).toBeInstanceOf(Error);
    expect(unknown.name).toBe('UnknownFieldError');
    expect(unknown.key).toBe('colour');
    expect(unknown.message).toContain("'colour'");

    const op = new PolicyOperationError('items.qty', 'counter', 'set');
    expect(op.name).toBe('PolicyOperationError');
    expect(op).toMatchObject({ field: 'items.qty', policy: 'counter', op: 'set' });
    expect(op.message).toBe("Field 'items.qty' uses the 'counter' policy, which has no 'set' operation");

    const range = new CounterRangeError('quantity');
    expect(range.name).toBe('CounterRangeError');
    expect(range.field).toBe('quantity');
    expect(range.message).toContain("'quantity'");
  });

  it('mark invalid updates and state summaries and keep the cause', () => {
    const cause = new Error('decoder');
    const update = new InvalidUpdateError('zero-length input', { cause });
    expect(update.name).toBe('InvalidUpdateError');
    expect(update.message).toBe('Invalid update: zero-length input');
    expect(update.cause).toBe(cause);

    const summary = new InvalidStateSummaryError('does not re-encode');
    expect(summary.name).toBe('InvalidStateSummaryError');
    expect(summary.message).toBe('Invalid State_Summary: does not re-encode');
  });

  it('SchemaError carries the schema name and a frozen copy of the paths', () => {
    const paths = ['items.qty'];
    const err = new SchemaError('bad', { schemaName: 'board', paths });
    paths.push('later');
    expect(err.name).toBe('SchemaError');
    expect(err.schemaName).toBe('board');
    expect(err.paths).toEqual(['items.qty']);
    expect(Object.isFrozen(err.paths)).toBe(true);
    expect(new SchemaError('x').paths).toEqual([]);
  });
});
