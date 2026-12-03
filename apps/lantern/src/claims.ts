// Claim-status and Conflict_Card view-models for a Need's Courier_Claim
// (Req 6.1–6.7). Pure: no Date calls here; the caller injects time formatting
// in the device's local clock, and display names through `resolve`.
import type { Claimant, ClaimResult, ConflictRecord } from '@revenant/kit';

/** The stored shape of a `claim` field, as read from the Camp_Doc values. */
export interface StoredClaim {
  readonly winner: Claimant | null;
  readonly conflict: ConflictRecord | null;
}

/** Resolves a Device_Id to its Display_Name. */
export type ResolveName = (deviceId: string) => string;
/** Formats a claim time (integer ms) in the device's local clock. */
export type FormatTime = (at: number) => string;

export const CLAIM_LABEL = "I'll deliver this";

export type ClaimView =
  | { readonly kind: 'unclaimed'; readonly label: typeof CLAIM_LABEL }
  | {
      readonly kind: 'claimed';
      readonly winner: Claimant;
      readonly name: string;
      readonly time: string;
      /** "Claimed by <name>". */
      readonly text: string;
    };

/** The claim status shown on a Need (Req 6.1, 6.4). */
export function claimView(claim: StoredClaim, resolve: ResolveName, formatTime: FormatTime): ClaimView {
  const winner = claim.winner;
  if (winner === null) return { kind: 'unclaimed', label: CLAIM_LABEL };
  const name = resolve(winner.deviceId);
  return { kind: 'claimed', winner, name, time: formatTime(winner.at), text: 'Claimed by ' + name };
}

/**
 * What to show after `courier.claim()` returned `result` (Req 6.3).
 * `wroteClaim` says whether the kit stored a new claim: only `ok` did.
 * `already-claimed` and `invalid-data` wrote nothing, and `invalid-data`
 * names no winner. This function itself never writes.
 */
export type ClaimAttemptView =
  | { readonly kind: 'ok'; readonly wroteClaim: true; readonly claimant: Claimant }
  | {
      readonly kind: 'already-claimed';
      readonly wroteClaim: false;
      readonly winner: Claimant;
      /** "Already claimed by <winner name>". */
      readonly text: string;
    }
  | { readonly kind: 'invalid-data'; readonly wroteClaim: false; readonly winner: null };

export function alreadyClaimedView(result: ClaimResult, resolve: ResolveName): ClaimAttemptView {
  if (result.ok) return { kind: 'ok', wroteClaim: true, claimant: result.claimant };
  if (result.reason === 'already-claimed') {
    return {
      kind: 'already-claimed',
      wroteClaim: false,
      winner: result.winner,
      text: 'Already claimed by ' + resolve(result.winner.deviceId),
    };
  }
  return { kind: 'invalid-data', wroteClaim: false, winner: null };
}

export interface ConflictClaimantRow {
  readonly claimId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly time: string;
  readonly isWinner: boolean;
}

export interface ConflictCardView {
  /** Every claimant, in the Conflict_Record's order; the first is the winner. */
  readonly claimants: readonly ConflictClaimantRow[];
  readonly winnerName: string;
  /** "Check with <winner name> before delivering." */
  readonly text: string;
}

/** The Conflict_Card for a Need, or null with no Conflict_Record (Req 6.5–6.7). */
export function conflictCard(
  conflict: ConflictRecord | null,
  resolve: ResolveName,
  formatTime: FormatTime,
): ConflictCardView | null {
  if (conflict === null) return null;
  const claimants = conflict.claimants.map(
    (c, i): ConflictClaimantRow => ({
      claimId: c.claimId,
      deviceId: c.deviceId,
      name: resolve(c.deviceId),
      time: formatTime(c.at),
      isWinner: i === 0,
    }),
  );
  const winnerName = claimants[0]?.name ?? resolve(conflict.winner.deviceId);
  return { claimants, winnerName, text: `Check with ${winnerName} before delivering.` };
}
