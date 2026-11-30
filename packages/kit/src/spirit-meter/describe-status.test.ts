import { describe, expect, it } from 'vitest';
import type { StorageFailure, SyncStatus } from '../sync-status';
import { describeStatus } from './describe-status';

const base: SyncStatus = { connection: 'online', unsentCount: 0, lastSyncAt: null, storageFailure: null };
const status = (patch: Partial<SyncStatus>): SyncStatus => ({ ...base, ...patch });

// 2026-10-31T14:02:30Z
const T = Date.UTC(2026, 9, 31, 14, 2, 30);

describe('describeStatus', () => {
  it('labels each connection state distinctly', () => {
    expect(describeStatus(status({ connection: 'online' }), T).stateLabel).toBe('Online');
    expect(describeStatus(status({ connection: 'connecting' }), T).stateLabel).toBe('Connecting');
    expect(describeStatus(status({ connection: 'offline' }), T).stateLabel).toBe('Offline');
  });

  it('shows counts up to 999 and 999+ above', () => {
    const text = (n: number) => describeStatus(status({ unsentCount: n }), T).countText;
    expect(text(0)).toBe('0 unsent');
    expect(text(1)).toBe('1 unsent');
    expect(text(999)).toBe('999 unsent');
    expect(text(1000)).toBe('999+ unsent');
    expect(text(10_000)).toBe('999+ unsent');
  });

  it('shows Never synced, then the clock time of the last sync', () => {
    expect(describeStatus(status({ lastSyncAt: null }), T).lastSyncText).toBe('Never synced');
    expect(describeStatus(status({ lastSyncAt: T }), T + 3_600_000).lastSyncText).toBe('Last synced 14:02');
    expect(describeStatus(status({ lastSyncAt: Date.UTC(2026, 0, 1, 0, 0) }), T).lastSyncText).toBe(
      'Last synced 00:00',
    );
    expect(describeStatus(status({ lastSyncAt: Date.UTC(2026, 0, 1, 23, 59, 59) }), T).lastSyncText).toBe(
      'Last synced 23:59',
    );
  });

  it('applies the caller-supplied UTC offset, wrapping across midnight', () => {
    const s = status({ lastSyncAt: T });
    expect(describeStatus(s, T, { utcOffsetMinutes: 330 }).lastSyncText).toBe('Last synced 19:32');
    expect(describeStatus(s, T, { utcOffsetMinutes: -900 }).lastSyncText).toBe('Last synced 23:02');
    expect(describeStatus(s, T, { utcOffsetMinutes: 600 }).lastSyncText).toBe('Last synced 00:02');
  });

  it('shows the current time for a last sync in the future (clock skew)', () => {
    const now = Date.UTC(2026, 9, 31, 9, 15);
    expect(describeStatus(status({ lastSyncAt: T }), now).lastSyncText).toBe('Last synced 09:15');
  });

  it('shows storage text only while a storage failure is set', () => {
    expect(describeStatus(base, T).storageText).toBeNull();
    for (const kind of ['unavailable', 'load', 'save'] as const) {
      const failure: StorageFailure = { kind, message: 'boom' };
      expect(describeStatus(status({ storageFailure: failure }), T).storageText).toBe('Not saving on this device');
    }
  });

  it('keeps the state label and count text unchanged by a storage failure', () => {
    for (const connection of ['online', 'connecting', 'offline'] as const) {
      const ok = describeStatus(status({ connection, unsentCount: 42 }), T);
      const failed = describeStatus(
        status({ connection, unsentCount: 42, storageFailure: { kind: 'save', message: 'x' } }),
        T,
      );
      expect(failed.stateLabel).toBe(ok.stateLabel);
      expect(failed.countText).toBe(ok.countText);
    }
  });

  it('maps tone from the connection state only; a storage failure does not change it', () => {
    expect(describeStatus(status({ connection: 'online' }), T).tone).toBe('ok');
    expect(describeStatus(status({ connection: 'connecting' }), T).tone).toBe('waiting');
    expect(describeStatus(status({ connection: 'offline' }), T).tone).toBe('warn');
    const failure: StorageFailure = { kind: 'load', message: 'x' };
    expect(describeStatus(status({ connection: 'online', storageFailure: failure }), T).tone).toBe('ok');
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(describeStatus(base, T))).toBe(true);
  });
});
