// Opens the corpse-gallery Corpse_Doc from the device's local copy
// (design.md, "src/corpse-session.ts"; Req 2.1-2.4, 8.1-8.4).
//
// - VITE_SYNC_URL is checked with resolveSyncUrl before open, so openDoc never
//   receives a value that would throw. An invalid value logs one warning and
//   the doc opens with no serverUrl (no socket at all).
// - The seed is applied in an onReady callback registered right after open.
//   Applying it again is idempotent.
import { openDoc, type OpenOptions } from '@revenant/kit';
import { corpseDoc, type CorpseDoc } from './corpse.doc';
import type { CorpseRevenantDoc } from './creature-model';
import { SEED_UPDATE } from './seed';
import { resolveSyncUrl } from './sync-url';

// One definition, in creature-model.ts; re-exported here.
export type { CorpseRevenantDoc, CorpseSchema } from './creature-model';

export const CORPSE_ROOM_ID = 'corpse-gallery';
/** Same value as CORPSE_ROOM_ID (the name the task instructions use). */
export const ROOM_ID = CORPSE_ROOM_ID;

export interface CorpseSessionDeps {
  /** The raw Sync_Url. Default `import.meta.env.VITE_SYNC_URL`. */
  readonly syncUrl?: string | undefined;
  /** Default the kit's `openDoc`. */
  readonly open?: (def: CorpseDoc, opts: OpenOptions) => CorpseRevenantDoc;
}

/**
 * Applies the Seed_Update through the doc's Update_Channel. A failure is
 * logged once with console.error and never rethrown, so the screen stays
 * usable. Returns whether the update was applied.
 */
export function applySeed(doc: Pick<CorpseRevenantDoc, 'channel'>): boolean {
  try {
    doc.channel.applyUpdate(SEED_UPDATE);
    return true;
  } catch (err) {
    console.error('Exquisite Corpse: applying the seed gallery failed', err);
    return false;
  }
}

/** Opens the Corpse_Doc once per call and registers the seed for onReady. */
export function openCorpseSession(deps: CorpseSessionDeps = {}): CorpseRevenantDoc {
  const raw = 'syncUrl' in deps ? deps.syncUrl : import.meta.env.VITE_SYNC_URL;
  const open = deps.open ?? openDoc;
  const { serverUrl, warn } = resolveSyncUrl(raw);
  if (warn) console.warn('Exquisite Corpse: VITE_SYNC_URL is not a ws: or wss: URL; syncing over the network is off');
  const opts: OpenOptions = serverUrl === undefined ? { roomId: CORPSE_ROOM_ID } : { roomId: CORPSE_ROOM_ID, serverUrl };
  const doc = open(corpseDoc, opts);
  doc.onReady(() => applySeed(doc));
  return doc;
}

let shared: CorpseRevenantDoc | null = null;

/** The page's one Corpse_Doc, opened on first use. */
export function corpseSession(): CorpseRevenantDoc {
  shared ??= openCorpseSession();
  return shared;
}
