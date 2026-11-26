import { describe, expect, it, vi } from 'vitest';
import { createSyncStatusHub, type SyncStatus } from './sync-status';

function record(hub: ReturnType<typeof createSyncStatusHub>) {
  const seen: Readonly<SyncStatus>[] = [];
  const off = hub.subscribe((s) => seen.push(s));
  return { seen, off };
}

describe('SyncStatusHub defaults (Req 7.1)', () => {
  it('starts offline, 0 unsent, never synced, no storage failure', () => {
    const hub = createSyncStatusHub();
    expect(hub.get()).toEqual({
      connection: 'offline',
      unsentCount: 0,
      lastSyncAt: null,
      storageFailure: null,
    });
  });

  it('merges a validated initial value over the defaults', () => {
    const hub = createSyncStatusHub({ unsentCount: 3 });
    expect(hub.get()).toEqual({ connection: 'offline', unsentCount: 3, lastSyncAt: null, storageFailure: null });
    expect(() => createSyncStatusHub({ unsentCount: -1 })).toThrow(TypeError);
  });
});

describe('SyncStatusHub notifications (Req 7.2)', () => {
  const changes: [string, Partial<SyncStatus>][] = [
    ['connection', { connection: 'connecting' }],
    ['unsentCount', { unsentCount: 5 }],
    ['lastSyncAt', { lastSyncAt: 1_700_000_000_000 }],
    ['storageFailure', { storageFailure: { kind: 'save', message: 'quota' } }],
  ];

  it.each(changes)('a %s change notifies every subscriber once, synchronously, with the new snapshot', (_k, patch) => {
    const hub = createSyncStatusHub();
    const a = record(hub);
    const b = record(hub);
    hub.update(patch);
    for (const { seen } of [a, b]) {
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(hub.get());
      expect(seen[0]).toMatchObject(patch);
    }
  });

  it('equal patches notify nobody and keep the same snapshot object', () => {
    const hub = createSyncStatusHub({ storageFailure: { kind: 'load', message: 'x' }, lastSyncAt: 10 });
    const { seen } = record(hub);
    const before = hub.get();
    hub.update({});
    hub.update({ connection: 'offline', unsentCount: 0, lastSyncAt: 10 });
    hub.update({ storageFailure: { kind: 'load', message: 'x' } });
    // A type error under exactOptionalPropertyTypes; at run time the key is skipped.
    hub.update({ connection: undefined } as unknown as Partial<SyncStatus>);
    expect(seen).toHaveLength(0);
    expect(hub.get()).toBe(before);
  });

  it('a storageFailure with a different message is a change; clearing it is a change', () => {
    const hub = createSyncStatusHub({ storageFailure: { kind: 'save', message: 'a' } });
    const { seen } = record(hub);
    hub.update({ storageFailure: { kind: 'save', message: 'b' } });
    hub.update({ storageFailure: null });
    expect(seen.map((s) => s.storageFailure)).toEqual([{ kind: 'save', message: 'b' }, null]);
  });
});

describe('SyncStatusHub snapshots', () => {
  it('snapshot and storageFailure are frozen copies of the input', () => {
    const hub = createSyncStatusHub();
    const failure = { kind: 'unavailable' as const, message: 'private mode', extra: 1 };
    hub.update({ storageFailure: failure });
    failure.message = 'mutated';
    const s = hub.get();
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.storageFailure)).toBe(true);
    expect(s.storageFailure).toEqual({ kind: 'unavailable', message: 'private mode' });
    expect(s.storageFailure).not.toBe(failure);
  });

  it('keeps the same storageFailure object when only another field changes', () => {
    const hub = createSyncStatusHub({ storageFailure: { kind: 'save', message: 'q' } });
    const failure = hub.get().storageFailure;
    hub.update({ unsentCount: 1, storageFailure: { kind: 'save', message: 'q' } });
    expect(hub.get().unsentCount).toBe(1);
    expect(hub.get().storageFailure).toBe(failure);
  });
});

describe('SyncStatusHub validation', () => {
  const bad: [string, unknown][] = [
    ['unknown connection', { connection: 'asleep' }],
    ['negative unsentCount', { unsentCount: -1 }],
    ['fractional unsentCount', { unsentCount: 1.5 }],
    ['unsafe unsentCount', { unsentCount: Number.MAX_SAFE_INTEGER + 1 }],
    ['NaN lastSyncAt', { lastSyncAt: Number.NaN }],
    ['Infinity lastSyncAt', { lastSyncAt: Number.POSITIVE_INFINITY }],
    ['string lastSyncAt', { lastSyncAt: '10' }],
    ['unknown storage kind', { storageFailure: { kind: 'disk', message: 'x' } }],
    ['missing storage message', { storageFailure: { kind: 'save' } }],
    ['non-object storageFailure', { storageFailure: 'save' }],
    ['unknown key', { connected: true }],
    ['non-object patch', null],
  ];

  it.each(bad)('%s throws TypeError and changes nothing', (_k, patch) => {
    const hub = createSyncStatusHub();
    const { seen } = record(hub);
    const before = hub.get();
    // A valid field alongside the bad one must not be applied either.
    const withValid = typeof patch === 'object' && patch !== null ? { unsentCount: 2, ...patch } : patch;
    expect(() => hub.update(withValid as Partial<SyncStatus>)).toThrow(TypeError);
    expect(hub.get()).toBe(before);
    expect(seen).toHaveLength(0);
  });
});

describe('SyncStatusHub subscribers', () => {
  it('a throwing subscriber is rethrown in a microtask and the others still run', () => {
    const rethrown: (() => void)[] = [];
    vi.stubGlobal('queueMicrotask', (fn: () => void) => {
      rethrown.push(fn);
    });
    try {
      const hub = createSyncStatusHub();
      hub.subscribe(() => {
        throw new Error('subscriber bug');
      });
      const { seen } = record(hub);
      expect(() => hub.update({ connection: 'online' })).not.toThrow();
      expect(seen).toHaveLength(1);
      expect(rethrown).toHaveLength(1);
      expect(rethrown[0]).toThrow('subscriber bug');
      hub.update({ unsentCount: 1 });
      expect(seen).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('unsubscribe stops notifications and is idempotent', () => {
    const hub = createSyncStatusHub();
    const { seen, off } = record(hub);
    hub.update({ unsentCount: 1 });
    off();
    off();
    hub.update({ unsentCount: 2 });
    expect(seen).toHaveLength(1);
  });

  it('unsubscribing a later subscriber during notification skips it in that round', () => {
    const hub = createSyncStatusHub();
    let offB = () => {};
    const a: number[] = [];
    hub.subscribe((s) => {
      a.push(s.unsentCount);
      offB();
    });
    const b = record(hub);
    offB = b.off;
    hub.update({ unsentCount: 1 });
    expect(a).toEqual([1]);
    expect(b.seen).toHaveLength(0);
  });

  it('a subscriber can unsubscribe itself during notification', () => {
    const hub = createSyncStatusHub();
    const calls: number[] = [];
    const off = hub.subscribe((s) => {
      calls.push(s.unsentCount);
      off();
    });
    const other = record(hub);
    hub.update({ unsentCount: 1 });
    hub.update({ unsentCount: 2 });
    expect(calls).toEqual([1]);
    expect(other.seen.map((s) => s.unsentCount)).toEqual([1, 2]);
  });

  it('a re-entrant update is applied at once and notified after the current round, in order', () => {
    const hub = createSyncStatusHub();
    const order: string[] = [];
    hub.subscribe((s) => {
      order.push(`a:${s.connection}`);
      if (s.connection === 'connecting') {
        hub.update({ connection: 'online' });
        expect(hub.get().connection).toBe('online');
      }
    });
    hub.subscribe((s) => order.push(`b:${s.connection}`));
    hub.update({ connection: 'connecting' });
    // b sees 'connecting' before anyone sees 'online'; both see the final status last.
    expect(order).toEqual(['a:connecting', 'b:connecting', 'a:online', 'b:online']);
    expect(hub.get().connection).toBe('online');
  });

  it('an equal re-entrant update queues nothing', () => {
    const hub = createSyncStatusHub();
    const { seen } = record(hub);
    hub.subscribe((s) => hub.update({ unsentCount: s.unsentCount }));
    hub.update({ unsentCount: 4 });
    expect(seen).toHaveLength(1);
  });
});
