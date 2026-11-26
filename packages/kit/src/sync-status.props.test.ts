// Property tests for the SyncStatusHub. Every `fc.assert` passes a fixed seed
// so a failure replays with the same inputs.
//
// The LocalStore (task 9) and SyncSession (task 12) do not exist yet, and the
// hub is not wired to the UnsentTracker. Events are therefore modelled as the
// hub patches those components will send: tracker `{ unsentCount }` /
// `{ lastSyncAt }`, session `{ connection }` (sometimes with `lastSyncAt`),
// store `{ storageFailure }`, no-op repeats and multi-field patches. Some
// tracker events come from a real `createUnsentTracker` on a DocEngine: its
// `onChange` values are forwarded into `hub.update`. Wiring-level checks
// (the real components calling the hub) are deferred to tasks 9, 12 and 13.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { allPolicies } from '../test/fixtures/all-policies.doc';
import { DocEngine } from './doc-engine';
import {
  createSyncStatusHub,
  type ConnectionState,
  type StorageFailure,
  type SyncStatus,
  type SyncStatusHub,
} from './sync-status';
import { createUnsentTracker } from './unsent-tracker';

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

type Key = keyof SyncStatus;
const KEYS: readonly Key[] = ['connection', 'unsentCount', 'lastSyncAt', 'storageFailure'];

const DEFAULTS: SyncStatus = { connection: 'offline', unsentCount: 0, lastSyncAt: null, storageFailure: null };

function copyFailure(f: StorageFailure | null): StorageFailure | null {
  return f === null ? null : { kind: f.kind, message: f.message };
}

function applyPatch(m: SyncStatus, patch: Partial<SyncStatus>): SyncStatus {
  const next: SyncStatus = { ...m, storageFailure: copyFailure(m.storageFailure) };
  if (patch.connection !== undefined) next.connection = patch.connection;
  if (patch.unsentCount !== undefined) next.unsentCount = patch.unsentCount;
  if (patch.lastSyncAt !== undefined) next.lastSyncAt = patch.lastSyncAt;
  if (patch.storageFailure !== undefined) next.storageFailure = copyFailure(patch.storageFailure);
  return next;
}

function sameModel(a: SyncStatus, b: SyncStatus): boolean {
  const fa = a.storageFailure;
  const fb = b.storageFailure;
  const sameFailure = fa === null || fb === null ? fa === fb : fa.kind === fb.kind && fa.message === fb.message;
  return (
    a.connection === b.connection && a.unsentCount === b.unsentCount && a.lastSyncAt === b.lastSyncAt && sameFailure
  );
}

/** A patch repeating `m`'s values for `keys`, with a fresh storageFailure object. */
function repeatOf(m: SyncStatus, keys: readonly Key[]): Partial<SyncStatus> {
  const out: Partial<SyncStatus> = {};
  for (const k of keys) {
    if (k === 'connection') out.connection = m.connection;
    if (k === 'unsentCount') out.unsentCount = m.unsentCount;
    if (k === 'lastSyncAt') out.lastSyncAt = m.lastSyncAt;
    if (k === 'storageFailure') out.storageFailure = copyFailure(m.storageFailure);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

// Small ranges so repeats (no-ops) happen often.
const connArb = fc.constantFrom<ConnectionState>('offline', 'connecting', 'online');
const countArb = fc.nat(3);
const syncAtArb = fc.integer({ min: 1, max: 4 });
const failureArb: fc.Arbitrary<StorageFailure | null> = fc.oneof(
  fc.constant(null),
  fc.record({
    kind: fc.constantFrom<StorageFailure['kind']>('unavailable', 'load', 'save'),
    message: fc.constantFrom('quota', 'blocked'),
  }),
);

const trackerPatchArb: fc.Arbitrary<Partial<SyncStatus>> = fc.oneof(
  fc.record({ unsentCount: countArb }),
  fc.record({ lastSyncAt: syncAtArb }),
  fc.record({ unsentCount: countArb, lastSyncAt: syncAtArb }),
);
const sessionPatchArb: fc.Arbitrary<Partial<SyncStatus>> = fc.record(
  { connection: connArb, lastSyncAt: syncAtArb },
  { requiredKeys: ['connection'] },
);
const storePatchArb: fc.Arbitrary<Partial<SyncStatus>> = fc.record({ storageFailure: failureArb });
const multiPatchArb: fc.Arbitrary<Partial<SyncStatus>> = fc.record(
  {
    connection: connArb,
    unsentCount: countArb,
    lastSyncAt: fc.oneof(fc.constant(null), syncAtArb),
    storageFailure: failureArb,
  },
  { requiredKeys: [] },
);

/** Follow-up patch a re-entrant subscriber issues: none, a repeat of the current status, or a real patch. */
type Nested = null | 'noop' | Partial<SyncStatus>;
const nestedArb: fc.Arbitrary<Nested> = fc.oneof(
  { arbitrary: fc.constant(null), weight: 2 },
  { arbitrary: fc.constant('noop' as const), weight: 1 },
  { arbitrary: fc.oneof(trackerPatchArb, sessionPatchArb, storePatchArb, multiPatchArb), weight: 2 },
);

type Ev =
  | { k: 'patch'; src: 'tracker' | 'session' | 'store' | 'multi'; patch: Partial<SyncStatus>; nested: Nested }
  | { k: 'noop'; keys: Key[]; nested: Nested }
  | { k: 'sameFailure'; nested: Nested }
  | { k: 'edit'; n: number; nested: Nested }
  | { k: 'confirm'; nested: Nested }
  | { k: 'subscribe'; throws: boolean }
  | { k: 'unsubscribe'; i: number };

const throwsArb = fc.integer({ min: 0, max: 4 }).map((n) => n === 0);

const evArb: fc.Arbitrary<Ev> = fc.oneof(
  { arbitrary: fc.record({ k: fc.constant('patch' as const), src: fc.constant('tracker' as const), patch: trackerPatchArb, nested: nestedArb }), weight: 2 },
  { arbitrary: fc.record({ k: fc.constant('patch' as const), src: fc.constant('session' as const), patch: sessionPatchArb, nested: nestedArb }), weight: 2 },
  { arbitrary: fc.record({ k: fc.constant('patch' as const), src: fc.constant('store' as const), patch: storePatchArb, nested: nestedArb }), weight: 2 },
  { arbitrary: fc.record({ k: fc.constant('patch' as const), src: fc.constant('multi' as const), patch: multiPatchArb, nested: nestedArb }), weight: 2 },
  { arbitrary: fc.record({ k: fc.constant('noop' as const), keys: fc.subarray([...KEYS], { minLength: 1 }), nested: nestedArb }), weight: 1 },
  { arbitrary: fc.record({ k: fc.constant('sameFailure' as const), nested: nestedArb }), weight: 1 },
  { arbitrary: fc.record({ k: fc.constant('edit' as const), n: fc.integer({ min: 1, max: 3 }), nested: nestedArb }), weight: 2 },
  { arbitrary: fc.record({ k: fc.constant('confirm' as const), nested: nestedArb }), weight: 1 },
  { arbitrary: fc.record({ k: fc.constant('subscribe' as const), throws: throwsArb }), weight: 1 },
  { arbitrary: fc.record({ k: fc.constant('unsubscribe' as const), i: fc.nat() }), weight: 1 },
);

const runArb = fc.record({
  initial: fc.option(multiPatchArb, { nil: undefined }),
  subs: fc.array(fc.record({ throws: throwsArb }), { minLength: 1, maxLength: 4 }),
  /** Subscriber 0 issues follow-up patches from inside its callback. */
  reentrant: fc.boolean(),
  events: fc.array(evArb, { maxLength: 30 }),
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface Sub {
  readonly throws: boolean;
  readonly reentrant: boolean;
  /** Each notification and whether it arrived while `hub.update` was running. */
  readonly seen: { s: Readonly<SyncStatus>; sync: boolean }[];
  off: (() => void) | null;
  /** Status-changing updates made while subscribed. */
  expected: number;
}

const coverage = {
  runs: 0,
  noopEvents: 0,
  unchangedUpdates: 0,
  equalFreshFailure: 0,
  multiFieldPatches: 0,
  reentrantRuns: 0,
  nestedChanged: 0,
  nestedNoop: 0,
  throwingRuns: 0,
  subChurnRuns: 0,
  realTrackerUpdates: 0,
  realTrackerRuns: 0,
};

type Run = typeof runArb extends fc.Arbitrary<infer T> ? T : never;

function runOnce(run: Run): void {
  const rethrown: (() => void)[] = [];
  vi.stubGlobal('queueMicrotask', (fn: () => void) => {
    rethrown.push(fn);
  });

  let clock = 1000;
  let ids = 0;
  let wall = 100;
  const engine = new DocEngine(allPolicies, {
    deviceId: 'device-a',
    clientId: 1,
    now: () => ++clock,
    uuid: () => `device-a-uuid-${++ids}`,
  });
  const tracker = createUnsentTracker(engine, { now: () => ++wall });
  // Forwarded later through `step`, so assertions never run inside the tracker's own try/catch.
  const forwarded: Partial<SyncStatus>[] = [];
  tracker.onChange(() => {
    const at = tracker.lastSyncAt();
    forwarded.push(at === null ? { unsentCount: tracker.unsentCount() } : { unsentCount: tracker.unsentCount(), lastSyncAt: at });
  });

  try {
    const initial = run.initial ?? {};
    const hub: SyncStatusHub = createSyncStatusHub(initial);
    let model = applyPatch(DEFAULTS, initial);
    expect(hub.get()).toEqual(model);

    let inUpdate = false;
    let pendingNested: Partial<SyncStatus> | null = null;
    let captured: Readonly<SyncStatus> | null = null;
    let expectedThrows = 0;
    const flags = { reentrant: false, throwing: false, churn: false, realTracker: false };

    const subs: Sub[] = [];
    const addSub = (throws: boolean, reentrant: boolean): void => {
      const sub: Sub = { throws, reentrant, seen: [], off: null, expected: 0 };
      sub.off = hub.subscribe((s) => {
        sub.seen.push({ s, sync: inUpdate });
        if (sub.reentrant && pendingNested !== null) {
          const p = pendingNested;
          pendingNested = null; // once per event
          captured = hub.get();
          hub.update(p);
        }
        if (sub.throws) throw new Error('subscriber bug');
      });
      subs.push(sub);
    };
    run.subs.forEach((s, i) => addSub(s.throws, run.reentrant && i === 0));
    const active = (): Sub[] => subs.filter((s) => s.off !== null);

    const step = (patch: Partial<SyncStatus>, nested: Nested): void => {
      const before = hub.get();
      const m1 = applyPatch(model, patch);
      const changed1 = !sameModel(model, m1);
      const nestedPatch = nested === null ? null : nested === 'noop' ? repeatOf(m1, KEYS) : nested;
      const nester = active().find((s) => s.reentrant);
      const willNest = changed1 && nester !== undefined && nestedPatch !== null;
      const m2 = willNest ? applyPatch(m1, nestedPatch) : m1;
      const changed2 = willNest && !sameModel(m1, m2);
      const rounds = (changed1 ? 1 : 0) + (changed2 ? 1 : 0);

      if (Object.keys(patch).length >= 2) coverage.multiFieldPatches++;
      if (!changed1) coverage.unchangedUpdates++;
      if (willNest) {
        flags.reentrant = true;
        if (changed2) coverage.nestedChanged++;
        else coverage.nestedNoop++;
      }

      const listening = active();
      const marks = subs.map((s) => s.seen.length);
      pendingNested = willNest ? nestedPatch : null;
      captured = null;
      inUpdate = true;
      try {
        hub.update(patch);
      } finally {
        inUpdate = false;
      }
      // The nested patch is consumed iff it was expected to be issued.
      expect(pendingNested).toBeNull();
      expect(captured !== null).toBe(willNest);

      const after = hub.get();
      expect(after).toEqual(m2);
      if (!changed1) expect(after).toBe(before);
      if (willNest && !changed2) expect(after).toBe(captured);

      let first: Readonly<SyncStatus> | null = null;
      subs.forEach((sub, i) => {
        const got = sub.seen.slice(marks[i]);
        if (!listening.includes(sub)) {
          expect(got).toHaveLength(0);
          return;
        }
        expect(got).toHaveLength(rounds);
        sub.expected += rounds;
        if (sub.throws) expectedThrows += rounds;
        for (const g of got) expect(g.sync).toBe(true);
        if (rounds === 0) return;
        // Outer round first, carrying the status right after the outer update.
        expect(got[0]!.s).toEqual(m1);
        if (willNest) expect(got[0]!.s).toBe(captured);
        if (first === null) first = got[0]!.s;
        expect(got[0]!.s).toBe(first);
        // The last notification is the final status.
        expect(got[got.length - 1]!.s).toBe(after);
        if (changed2) expect(got[1]!.s).toEqual(m2);
      });
      model = m2;
    };

    const forward = (nested: Nested): void => {
      const patches = forwarded.splice(0);
      if (patches.length > 0) flags.realTracker = true;
      patches.forEach((p, i) => {
        coverage.realTrackerUpdates++;
        step(p, i === 0 ? nested : null);
      });
    };

    for (const ev of run.events) {
      switch (ev.k) {
        case 'patch':
          step(ev.patch, ev.nested);
          break;
        case 'noop':
          coverage.noopEvents++;
          step(repeatOf(model, ev.keys), ev.nested);
          break;
        case 'sameFailure':
          if (model.storageFailure !== null) coverage.equalFreshFailure++;
          step({ storageFailure: copyFailure(model.storageFailure) }, ev.nested);
          break;
        case 'edit':
          for (let j = 0; j < ev.n; j++) engine.fields.headcount.increment(1);
          forward(ev.nested);
          break;
        case 'confirm':
          tracker.onServerStepOne(Y.encodeStateVector(engine.ydoc));
          forward(ev.nested);
          break;
        case 'subscribe':
          if (active().length < 4) {
            addSub(ev.throws, false);
            flags.churn = true;
          }
          break;
        case 'unsubscribe': {
          const list = active();
          if (list.length > 1) {
            const sub = list[ev.i % list.length]!;
            sub.off!();
            sub.off = null;
            flags.churn = true;
          }
          break;
        }
      }
    }

    // Whole run: one notification per status-changing update inside each subscription window.
    for (const sub of subs) expect(sub.seen).toHaveLength(sub.expected);
    // One rethrow per throw, each carrying the subscriber's error.
    expect(rethrown).toHaveLength(expectedThrows);
    for (const fn of rethrown) expect(fn).toThrow('subscriber bug');
    expect(hub.get()).toEqual(model);

    coverage.runs++;
    if (flags.reentrant) coverage.reentrantRuns++;
    if (expectedThrows > 0) flags.throwing = true;
    if (flags.throwing) coverage.throwingRuns++;
    if (flags.churn) coverage.subChurnRuns++;
    if (flags.realTracker) coverage.realTrackerRuns++;
  } finally {
    tracker.destroy();
    engine.destroy();
    vi.unstubAllGlobals();
  }
}

describe('SyncStatusHub properties', () => {
  // Feature: kit-local-first-sync, Property 21: Every status change is published
  // **Validates: Requirements 7.2**
  it(
    'Property 21: every status change is published once, synchronously, to every subscriber',
    () => {
      for (const k of Object.keys(coverage) as (keyof typeof coverage)[]) coverage[k] = 0;
      fc.assert(fc.property(runArb, runOnce), { seed: 0x2026_105a, numRuns: 200 });

      expect(coverage.runs).toBe(200);
      // Floors at about half of the counts measured with this seed (in comments).
      const floors: Partial<Record<keyof typeof coverage, number>> = {
        noopEvents: 37, // 75 events
        unchangedUpdates: 130, // 264 updates
        equalFreshFailure: 21, // 43 events
        multiFieldPatches: 200, // 401 updates
        reentrantRuns: 37, // 75 runs
        nestedChanged: 50, // 102 nested updates
        nestedNoop: 40, // 80 nested updates
        throwingRuns: 34, // 69 runs
        subChurnRuns: 42, // 84 runs
        realTrackerUpdates: 175, // 351 forwarded updates
        realTrackerRuns: 53, // 106 runs
      };
      for (const [label, floor] of Object.entries(floors)) {
        expect(coverage[label as keyof typeof coverage], label).toBeGreaterThanOrEqual(floor);
      }
    },
    60_000,
  );
});
