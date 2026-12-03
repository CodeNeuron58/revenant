// Opens the camp-7 Camp_Doc from the device's local copy (Req 2.1, 2.3, 2.6-2.8).
//
// - VITE_SYNC_URL is checked with resolveSyncUrl before openDoc, so openDoc
//   never receives a value that would throw. An invalid value logs one warning
//   and the doc opens with no serverUrl (no socket at all).
// - The seed is applied in an onReady callback registered right after openDoc.
//   It runs before the kit starts the sync session, so the seed is shared like
//   any other local update. Applying it again is idempotent.
import { openDoc, type DocDefinition, type OpenOptions, type RevenantDoc } from '@revenant/kit';
import { campDoc, type CampDoc } from './camp.doc';
import { SEED_UPDATE } from './seed';
import { resolveSyncUrl } from './sync-url';

export const CAMP_ROOM_ID = 'camp-7';

export type CampSchema = CampDoc extends DocDefinition<infer S> ? S : never;
export type CampRevenantDoc = RevenantDoc<CampSchema>;
export type OpenCampDoc = (def: CampDoc, opts: OpenOptions) => CampRevenantDoc;

export interface CampSessionDeps {
  /** The raw Sync_Url. Default `import.meta.env.VITE_SYNC_URL`. */
  readonly syncUrl?: string | undefined;
  /** Default the kit's `openDoc`. */
  readonly open?: OpenCampDoc;
}

/**
 * Applies the Seed_Update through the doc's Update_Channel. A failure is
 * logged with console.error and never rethrown, so the board stays usable.
 * Returns whether the update was applied.
 */
export function applySeed(doc: Pick<CampRevenantDoc, 'channel'>): boolean {
  try {
    doc.channel.applyUpdate(SEED_UPDATE);
    return true;
  } catch (err) {
    console.error('Lantern: applying the demo seed failed', err);
    return false;
  }
}

/** Opens the Camp_Doc once per call and registers the seed for onReady. */
export function openCampSession(deps: CampSessionDeps = {}): CampRevenantDoc {
  const raw = 'syncUrl' in deps ? deps.syncUrl : import.meta.env.VITE_SYNC_URL;
  const open = deps.open ?? openDoc;
  const { serverUrl, warn } = resolveSyncUrl(raw);
  if (warn) console.warn(`Lantern: VITE_SYNC_URL is not a ws: or wss: URL; syncing over the network is off`);
  const opts: OpenOptions = serverUrl === undefined ? { roomId: CAMP_ROOM_ID } : { roomId: CAMP_ROOM_ID, serverUrl };
  const doc = open(campDoc, opts);
  doc.onReady(() => {
    applySeed(doc);
  });
  return doc;
}

let shared: CampRevenantDoc | null = null;

/** The page's one Camp_Doc, opened on first use. */
export function campSession(): CampRevenantDoc {
  shared ??= openCampSession();
  return shared;
}
