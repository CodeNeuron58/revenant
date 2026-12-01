import { describe, expect, it } from 'vitest';
import * as kit from './index';

// The runtime exports of @revenant/kit, exactly (design.md, "Public API";
// Req 8.1). An internal added to the entry point by accident fails here.
// Type-only exports are checked by the declaration guard (test/public-types.test.ts).
const RUNTIME_EXPORTS = [
  'CounterRangeError',
  'InvalidStateSummaryError',
  'InvalidUpdateError',
  'PolicyOperationError',
  'SchemaError',
  'SpiritMeter',
  'UnknownFieldError',
  'closeDoc',
  'defineDoc',
  'f',
  'openDoc',
  'useDocValues',
  'useSyncStatus',
];

const ERROR_CLASSES = [
  'CounterRangeError',
  'InvalidStateSummaryError',
  'InvalidUpdateError',
  'PolicyOperationError',
  'SchemaError',
  'UnknownFieldError',
] as const;

describe('@revenant/kit entry point', () => {
  it('exports exactly the public runtime API', () => {
    expect(Object.keys(kit).sort()).toEqual(RUNTIME_EXPORTS);
  });

  it('exports functions and the frozen field builder', () => {
    for (const name of RUNTIME_EXPORTS.filter((n) => n !== 'f')) {
      expect(typeof kit[name as keyof typeof kit]).toBe('function');
    }
    expect(Object.isFrozen(kit.f)).toBe(true);
  });

  it.each(ERROR_CLASSES)('exports %s as a class extending Error', (name) => {
    const cls = kit[name];
    expect(Object.getPrototypeOf(cls.prototype)).toBe(Error.prototype);
    expect(cls.prototype).toBeInstanceOf(Error);
  });
});
