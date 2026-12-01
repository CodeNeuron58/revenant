import { describe, expect, it } from 'vitest';
import * as kit from './index';

// The runtime exports of @revenant/kit, exactly (design.md, "Public API";
// Req 8.1). An internal added to the entry point by accident fails here.
// Type-only exports are checked by the declaration guard (task 14.2).
const RUNTIME_EXPORTS = [
  'InvalidStateSummaryError',
  'InvalidUpdateError',
  'SpiritMeter',
  'closeDoc',
  'defineDoc',
  'f',
  'openDoc',
  'useDocValues',
  'useSyncStatus',
];

describe('@revenant/kit entry point', () => {
  it('exports exactly the public runtime API', () => {
    expect(Object.keys(kit).sort()).toEqual(RUNTIME_EXPORTS);
  });

  it('exports functions, the error classes and the frozen field builder', () => {
    for (const name of RUNTIME_EXPORTS.filter((n) => n !== 'f')) {
      expect(typeof kit[name as keyof typeof kit]).toBe('function');
    }
    expect(Object.isFrozen(kit.f)).toBe(true);
    expect(new kit.InvalidUpdateError('x')).toBeInstanceOf(Error);
    expect(new kit.InvalidStateSummaryError('x')).toBeInstanceOf(Error);
  });
});
