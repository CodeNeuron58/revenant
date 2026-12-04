// Write functions (design.md, "src/actions.ts"; Req 2.8, 4.1, 4.4, 4.5, 5.2, 7.2, 7.3).
// Each takes the doc first, performs at most one kit write, never awaits, and
// never throws to the caller: an unexpected throw logs one console.error and
// returns a failure result. Nothing here lowers a Done_Flag.

import type { Claimant } from '@revenant/kit';
import { isStrokeValue, type StrokeValue } from './corpse.doc';
import { normalizeTitle, type CorpseRevenantDoc } from './creature-model';
import { PART_FIELDS, type Part } from './parts';

export type ClaimOutcome =
  | { kind: 'claimed' }
  | { kind: 'already-claimed'; winner: Claimant }
  | { kind: 'invalid-data' }
  | { kind: 'missing' };

function record(doc: CorpseRevenantDoc, id: string) {
  return doc.collection('creatures').get(id);
}

/** Creates one Creature with title '' and returns its device-made id, or null if the kit threw. */
export function startCreature(doc: CorpseRevenantDoc): string | null {
  try {
    return doc.collection('creatures').create({ title: '' }).id;
  } catch (err) {
    console.error('Exquisite Corpse: could not start a creature', err);
    return null;
  }
}

/** Stores normalizeTitle(raw). False when the Creature is not on this replica or the kit threw. */
export function saveTitle(doc: CorpseRevenantDoc, id: string, raw: string): boolean {
  try {
    const rec = record(doc, id);
    if (rec === undefined) return false;
    rec.fields.title.set(normalizeTitle(raw));
    return true;
  } catch (err) {
    console.error('Exquisite Corpse: could not save the title', err);
    return false;
  }
}

/** Calls claim() once on the Part_Artist field. A missing Creature writes nothing and never calls claim. */
export function claimPart(doc: CorpseRevenantDoc, id: string, part: Part): ClaimOutcome {
  try {
    const rec = record(doc, id);
    if (rec === undefined) return { kind: 'missing' };
    const result = rec.fields[PART_FIELDS[part].artist].claim();
    if (result.ok) return { kind: 'claimed' };
    if (result.reason === 'already-claimed') return { kind: 'already-claimed', winner: result.winner };
    return { kind: 'invalid-data' };
  } catch (err) {
    console.error('Exquisite Corpse: could not claim the part', err);
    return { kind: 'missing' };
  }
}

/** Appends one guard-accepted stroke. An invalid stroke or a missing Creature writes nothing. */
export function appendStroke(doc: CorpseRevenantDoc, id: string, part: Part, stroke: StrokeValue): boolean {
  if (!isStrokeValue(stroke)) return false;
  try {
    const rec = record(doc, id);
    if (rec === undefined) return false;
    rec.fields[PART_FIELDS[part].strokes].append(stroke);
    return true;
  } catch (err) {
    console.error('Exquisite Corpse: could not add the stroke', err);
    return false;
  }
}

/** Raises the Part's Done_Flag to true. There is no way to lower it. */
export function markDone(doc: CorpseRevenantDoc, id: string, part: Part): boolean {
  try {
    const rec = record(doc, id);
    if (rec === undefined) return false;
    rec.fields[PART_FIELDS[part].done].raise(true);
    return true;
  } catch (err) {
    console.error('Exquisite Corpse: could not mark the part done', err);
    return false;
  }
}
