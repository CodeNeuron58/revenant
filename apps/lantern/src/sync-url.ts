// Sync_Url resolution (Req 2.7-2.8). openDoc throws TypeError on a serverUrl
// that is not a ws:/wss: URL, so Lantern checks VITE_SYNC_URL first, with the
// same check openDoc uses: `new URL(raw)` parses and its protocol is ws: or wss:.

export interface SyncUrlResolution {
  /** Present only for a valid ws:/wss: URL. Never an empty string. */
  readonly serverUrl?: string;
  /** True when a value was configured but is not a valid ws:/wss: URL. */
  readonly warn: boolean;
}

export function resolveSyncUrl(raw: string | undefined): SyncUrlResolution {
  if (raw === undefined || raw === '') return { warn: false };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { warn: true };
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return { warn: true };
  return { serverUrl: raw, warn: false };
}
