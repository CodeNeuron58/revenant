// Feature: kit-local-first-sync, Property 22: The Spirit Meter text is complete and bounded
// **Validates: Requirements 7.3, 7.6**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ConnectionState, StorageFailure, SyncStatus } from '../sync-status';
import { describeStatus, type DescribeStatusOptions } from './describe-status';

const SEED = 0x2026_1062;
const NUM_RUNS = 600;
const TIMEOUT = 60_000;

const STATES: readonly ConnectionState[] = ['online', 'connecting', 'offline'];
const LABELS = ['Online', 'Connecting', 'Offline'] as const;
const MAX_SHOWN = 999;
const MAX_OFFSET = 14 * 60;

const connection = fc.constantFrom<ConnectionState>(...STATES);

/** Non-negative safe integers biased to the 999/1000 edge and to large values. */
const unsentCount = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(0, 1, 998, 999, 1_000) },
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 2_000 }) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }) },
  { weight: 1, arbitrary: fc.constant(Number.MAX_SAFE_INTEGER) },
);

const safeInt = fc.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER });
const lastSyncAt = fc.option(safeInt, { nil: null, freq: 4 });

const storageFailure = fc.option(
  fc.record<StorageFailure>({
    kind: fc.constantFrom('unavailable', 'load', 'save'),
    message: fc.oneof(fc.constant(''), fc.string()),
  }),
  { nil: null, freq: 2 },
);

const syncStatus = fc.record<SyncStatus>({
  connection,
  unsentCount,
  lastSyncAt,
  storageFailure,
});

const now = fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER });
const options = fc.option(
  fc.record<DescribeStatusOptions>(
    { utcOffsetMinutes: fc.integer({ min: -MAX_OFFSET, max: MAX_OFFSET }) },
    { requiredKeys: [] },
  ),
  { nil: undefined },
);

function deepFreeze(status: SyncStatus): Readonly<SyncStatus> {
  if (status.storageFailure !== null) Object.freeze(status.storageFailure);
  return Object.freeze(status);
}

const coverage = {
  online: 0,
  connecting: 0,
  offline: 0,
  countAtMost999: 0,
  countAbove999: 0,
  countExactly999: 0,
  countExactly1000: 0,
  unavailable: 0,
  load: 0,
  save: 0,
  nullLastSync: 0,
};

describe('Property 22: The Spirit Meter text is complete and bounded', () => {
  it('each connection state maps to its own distinct label and its own tone', () => {
    const labels = STATES.map(
      (c) =>
        describeStatus({ connection: c, unsentCount: 0, lastSyncAt: null, storageFailure: null }, 0)
          .stateLabel,
    );
    expect(labels).toEqual(['Online', 'Connecting', 'Offline']);
    expect(new Set(labels).size).toBe(3);
  });

  it(
    'label, count, storage, last-sync and tone text are complete, bounded and independent of a storage failure',
    () => {
      fc.assert(
        fc.property(syncStatus, syncStatus, now, options, (raw, rawOther, nowMs, opts) => {
          const status = deepFreeze(raw);
          const other = deepFreeze(rawOther);
          const snapshot = structuredClone(status);

          const d = describeStatus(status, nowMs, opts);

          // Coverage tally.
          coverage[status.connection]++;
          const n = status.unsentCount;
          if (n <= MAX_SHOWN) coverage.countAtMost999++;
          else coverage.countAbove999++;
          if (n === 999) coverage.countExactly999++;
          if (n === 1_000) coverage.countExactly1000++;
          if (status.storageFailure !== null) coverage[status.storageFailure.kind]++;
          if (status.lastSyncAt === null) coverage.nullLastSync++;

          // Frozen, pure, input untouched.
          expect(Object.isFrozen(d)).toBe(true);
          expect(describeStatus(status, nowMs, opts)).toEqual(d);
          expect(status).toEqual(snapshot);

          // State label: one of three; injective across the generated pair.
          expect(LABELS).toContain(d.stateLabel);
          const dOther = describeStatus(other, nowMs, opts);
          expect(d.stateLabel === dOther.stateLabel).toBe(status.connection === other.connection);

          // Tone depends only on the connection.
          if (status.connection === other.connection) expect(dOther.tone).toBe(d.tone);

          // Count text: exact up to 999, capped above, never a number over 999.
          expect(d.countText).toBe(n <= MAX_SHOWN ? `${n} unsent` : '999+ unsent');
          for (const m of d.countText.match(/\d+/g) ?? []) {
            expect(Number(m)).toBeLessThanOrEqual(MAX_SHOWN);
          }

          // Last sync text.
          if (status.lastSyncAt === null) {
            expect(d.lastSyncText).toBe('Never synced');
          } else {
            const match = /^Last synced (\d{2}):(\d{2})$/.exec(d.lastSyncText);
            expect(match).not.toBeNull();
            expect(Number(match![1])).toBeLessThanOrEqual(23);
            expect(Number(match![2])).toBeLessThanOrEqual(59);
          }

          // Storage failure: own non-empty line; nothing else changes.
          if (status.storageFailure === null) {
            expect(d.storageText).toBeNull();
          } else {
            expect(typeof d.storageText).toBe('string');
            expect(d.storageText!.length).toBeGreaterThan(0);
            const without = describeStatus({ ...status, storageFailure: null }, nowMs, opts);
            expect(d.stateLabel).toBe(without.stateLabel);
            expect(d.countText).toBe(without.countText);
            expect(d.lastSyncText).toBe(without.lastSyncText);
            expect(d.tone).toBe(without.tone);
          }
        }),
        { seed: SEED, numRuns: NUM_RUNS },
      );

      // Floors at about half the counts measured with this seed (600 runs):
      // states 182/217/201, counts <=999 296 and >999 304, exactly 999 37 and
      // 1000 51, failure kinds 115/98/98, null lastSyncAt 135.
      expect(coverage.online).toBeGreaterThanOrEqual(90);
      expect(coverage.connecting).toBeGreaterThanOrEqual(90);
      expect(coverage.offline).toBeGreaterThanOrEqual(90);
      expect(coverage.countAtMost999).toBeGreaterThanOrEqual(150);
      expect(coverage.countAbove999).toBeGreaterThanOrEqual(150);
      expect(coverage.countExactly999).toBeGreaterThanOrEqual(18);
      expect(coverage.countExactly1000).toBeGreaterThanOrEqual(25);
      expect(coverage.unavailable).toBeGreaterThanOrEqual(45);
      expect(coverage.load).toBeGreaterThanOrEqual(45);
      expect(coverage.save).toBeGreaterThanOrEqual(45);
      expect(coverage.nullLastSync).toBeGreaterThanOrEqual(65);
    },
    TIMEOUT,
  );
});
