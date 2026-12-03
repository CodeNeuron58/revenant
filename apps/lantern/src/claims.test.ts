import type { Claimant, ClaimResult, ConflictRecord } from '@revenant/kit';
import { describe, expect, it } from 'vitest';
import { alreadyClaimedView, claimView, conflictCard } from './claims';

const names: Record<string, string> = { 'dev-a': 'Asha', 'dev-b': 'Bo' };
const resolve = (id: string): string => names[id] ?? 'Volunteer ' + id.slice(0, 4);
const formatTime = (at: number): string => `t${at}`;

const a: Claimant = { claimId: 'c1', deviceId: 'dev-a', at: 100 };
const b: Claimant = { claimId: 'c2', deviceId: 'dev-b', at: 200 };

describe('claimView', () => {
  it('shows the claim button when unclaimed', () => {
    expect(claimView({ winner: null, conflict: null }, resolve, formatTime)).toEqual({
      kind: 'unclaimed',
      label: "I'll deliver this",
    });
  });

  it('shows the winner name and formatted time when claimed', () => {
    const v = claimView({ winner: a, conflict: null }, resolve, formatTime);
    expect(v).toEqual({ kind: 'claimed', winner: a, name: 'Asha', time: 't100', text: 'Claimed by Asha' });
  });
});

describe('alreadyClaimedView', () => {
  it('ok: the successful claim, which the kit stored', () => {
    const r: ClaimResult = { ok: true, claimant: a };
    expect(alreadyClaimedView(r, resolve)).toEqual({ kind: 'ok', wroteClaim: true, claimant: a });
  });

  it('already-claimed: names the winner and wrote nothing', () => {
    const r: ClaimResult = { ok: false, reason: 'already-claimed', winner: b };
    expect(alreadyClaimedView(r, resolve)).toEqual({
      kind: 'already-claimed',
      wroteClaim: false,
      winner: b,
      text: 'Already claimed by Bo',
    });
  });

  it('invalid-data: wrote nothing and names no winner', () => {
    const r: ClaimResult = { ok: false, reason: 'invalid-data' };
    expect(alreadyClaimedView(r, resolve)).toEqual({ kind: 'invalid-data', wroteClaim: false, winner: null });
  });
});

describe('conflictCard', () => {
  it('is null with no conflict', () => {
    expect(conflictCard(null, resolve, formatTime)).toBeNull();
  });

  it('lists claimants in record order, marks the first, and tells others to check with the winner', () => {
    const c: ConflictRecord = { field: 'needs/x/courier', winner: a, claimants: [a, b] };
    expect(conflictCard(c, resolve, formatTime)).toEqual({
      claimants: [
        { claimId: 'c1', deviceId: 'dev-a', name: 'Asha', time: 't100', isWinner: true },
        { claimId: 'c2', deviceId: 'dev-b', name: 'Bo', time: 't200', isWinner: false },
      ],
      winnerName: 'Asha',
      text: 'Check with Asha before delivering.',
    });
  });
});
