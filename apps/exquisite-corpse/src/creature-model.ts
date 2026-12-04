// Screen model (design.md, "src/creature-model.ts"; Req 4.2, 4.3, 4.6, 5.1, 5.4-5.6, 5.8,
// 6.1, 6.2, 6.4, 7.1, 7.3-7.6, 7.8, 8.5, 9.7). Pure functions from synthetic or
// real FieldValues to plain view data. Nothing here offers a way to lower a Done_Flag.

import type { Claimant, ConflictRecord, DocDefinition, FieldValues, RecordValues, RevenantDoc } from '@revenant/kit';
import type { CorpseDoc, StrokeValue } from './corpse.doc';
import { extractNeckStrip, type StripRun } from './neck-strip';
import { PART_FIELDS, PARTS, partAbove, type Part } from './parts';
import { hiddenClaimantStrokes, shownStrokes } from './shown-strokes';

/** The schema behind `corpseDoc`. Later tasks re-export this so there is one definition. */
export type CorpseSchema = CorpseDoc extends DocDefinition<infer S> ? S : never;
/** An open Corpse document. Later tasks re-export this so there is one definition. */
export type CorpseRevenantDoc = RevenantDoc<CorpseSchema>;
export type CreatureValues = RecordValues<CorpseSchema, 'creatures'>;
export type PartStatus = 'free' | 'claimed' | 'in-progress' | 'done';

export const TITLE_MAX_CODE_POINTS = 60;

interface ClaimState {
  readonly winner: Claimant | null;
  readonly conflict: ConflictRecord | null;
}

function doneOf(c: CreatureValues, part: Part): boolean {
  return c[PART_FIELDS[part].done] === true;
}

function claimOf(c: CreatureValues, part: Part): ClaimState {
  return c[PART_FIELDS[part].artist];
}

function logOf(c: CreatureValues, part: Part) {
  return c[PART_FIELDS[part].strokes];
}

/** Shown_Strokes values of one Part. */
function shownValues(c: CreatureValues, part: Part): StrokeValue[] {
  return shownStrokes(logOf(c, part), artistOf(c, part)).map((e) => e.value);
}

export function isRevealed(c: CreatureValues): boolean {
  return doneOf(c, 'head') && doneOf(c, 'torso') && doneOf(c, 'legs');
}

export function artistOf(c: CreatureValues, part: Part): string | null {
  return claimOf(c, part).winner?.deviceId ?? null;
}

export function partStatus(c: CreatureValues, part: Part): PartStatus {
  if (doneOf(c, part)) return 'done';
  const artist = artistOf(c, part);
  if (artist === null) return 'free';
  return shownStrokes(logOf(c, part), artist).length > 0 ? 'in-progress' : 'claimed';
}

export function deviceLabel(deviceId: string, local: string): string {
  return deviceId === local ? 'You' : 'Ghost ' + deviceId.slice(0, 6);
}

/** Trim, keep the first 60 code points, then trim the end again. */
export function normalizeTitle(raw: string): string {
  return Array.from(raw.trim()).slice(0, TITLE_MAX_CODE_POINTS).join('').trimEnd();
}

export function displayTitle(id: string, title: string): string {
  return title === '' ? 'Untitled creature ' + id.slice(0, 6) : title;
}

/** By title (already the Display_Title) with `<`, then id with `<`. Never localeCompare. */
export function compareCreatures(
  a: { readonly id: string; readonly title: string },
  b: { readonly id: string; readonly title: string },
): -1 | 0 | 1 {
  if (a.title !== b.title) return a.title < b.title ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

export interface ConflictCardView {
  part: Part;
  claimants: { id: string; label: string; won: boolean }[];
  hiddenCount: number;
  hiddenText: string;
}

export interface PartView {
  part: Part;
  status: PartStatus;
  artistLabel: string | null;
  artistId: string | null;
  canClaim: boolean;
  canDraw: boolean;
  canDone: boolean;
  strokes: StrokeValue[] | null; // null = hidden from this device
  neckStrip: StripRun[] | null; // non-null only for an own torso/legs Part before the Reveal
  strokeCount: number; // Shown_Strokes length; shown even when strokes are hidden
  conflict: ConflictCardView | null;
}

export interface CreatureSummary {
  id: string;
  title: string; // Display_Title
  revealed: boolean;
  parts: Record<Part, PartStatus>;
}

export interface PlayView {
  id: string;
  title: string;
  revealed: boolean;
  parts: PartView[]; // head, torso, legs order
  reveal: Record<Part, StrokeValue[]> | null; // non-null only when revealed
}

export interface ScreenModel {
  gallery: (CreatureSummary & { reveal: Record<Part, StrokeValue[]> })[];
  inProgress: CreatureSummary[];
  play: PlayView | null;
}

function hiddenText(n: number): string {
  return n === 1
    ? '1 stroke by another claimant is kept on this device and not shown.'
    : `${n} strokes by other claimants are kept on this device and not shown.`;
}

function conflictCard(c: CreatureValues, part: Part, local: string): ConflictCardView | null {
  const conflict = claimOf(c, part).conflict;
  if (conflict === null) return null;
  const hiddenCount = hiddenClaimantStrokes(logOf(c, part), conflict);
  return {
    part,
    claimants: conflict.claimants.map((cl) => ({
      id: cl.deviceId,
      label: deviceLabel(cl.deviceId, local),
      won: cl.claimId === conflict.winner.claimId,
    })),
    hiddenCount,
    hiddenText: hiddenText(hiddenCount),
  };
}

export function partView(c: CreatureValues, part: Part, local: string): PartView {
  const artist = artistOf(c, part);
  const done = doneOf(c, part);
  const revealed = isRevealed(c);
  const shown = shownValues(c, part);
  const ownsAnother = PARTS.some((p) => p !== part && artistOf(c, p) === local);
  const own = artist === local;
  const canDraw = own && !done;
  const above = partAbove(part);
  return {
    part,
    status: partStatus(c, part),
    artistLabel: artist === null ? null : deviceLabel(artist, local),
    artistId: artist,
    canClaim: artist === null && !done && !ownsAnother,
    canDraw,
    canDone: canDraw && shown.length > 0,
    strokes: revealed || own ? shown : null,
    neckStrip: !revealed && own && above !== null ? extractNeckStrip(shownValues(c, above)) : null,
    strokeCount: shown.length,
    conflict: conflictCard(c, part, local),
  };
}

function revealRecord(c: CreatureValues): Record<Part, StrokeValue[]> {
  return { head: shownValues(c, 'head'), torso: shownValues(c, 'torso'), legs: shownValues(c, 'legs') };
}

export function playView(id: string, c: CreatureValues, local: string): PlayView {
  const revealed = isRevealed(c);
  return {
    id,
    title: displayTitle(id, c.title),
    revealed,
    parts: PARTS.map((p) => partView(c, p, local)),
    reveal: revealed ? revealRecord(c) : null,
  };
}

function summaryOf(id: string, c: CreatureValues): CreatureSummary {
  return {
    id,
    title: displayTitle(id, c.title),
    revealed: isRevealed(c),
    parts: { head: partStatus(c, 'head'), torso: partStatus(c, 'torso'), legs: partStatus(c, 'legs') },
  };
}

export function buildScreen(
  values: FieldValues<CorpseSchema>,
  local: string,
  selectedId: string | null,
): ScreenModel {
  const creatures = values.creatures;
  const gallery: ScreenModel['gallery'] = [];
  const inProgress: CreatureSummary[] = [];
  for (const [id, c] of Object.entries(creatures)) {
    const s = summaryOf(id, c);
    if (s.revealed) gallery.push({ ...s, reveal: revealRecord(c) });
    else inProgress.push(s);
  }
  gallery.sort(compareCreatures);
  inProgress.sort(compareCreatures);
  const selected =
    selectedId !== null && Object.prototype.hasOwnProperty.call(creatures, selectedId) ? creatures[selectedId] : undefined;
  return {
    gallery,
    inProgress,
    play: selectedId !== null && selected !== undefined ? playView(selectedId, selected, local) : null,
  };
}
