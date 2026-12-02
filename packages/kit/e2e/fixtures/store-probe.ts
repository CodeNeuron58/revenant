// Reads what the kit wrote to IndexedDB, through separate connections, so a
// spec can check the stored data without trusting the kit's own load path.
// - Room data: y-indexeddb keeps each room in a database named after the
//   Room_Id, object store `updates`. The probe merges every stored update and
//   decodes it with a throwaway DocEngine (no store, no network).
// - Kit meta DB (`revenant-kit`): the Device_Id and the pending rows.
// A probe never creates a database: if the open needs an upgrade (the
// database does not exist yet), the upgrade is aborted and the probe reports
// "nothing stored".
import * as Y from 'yjs';
import type { DocDefinition, SchemaInput } from '../../src/define-doc';
import { DocEngine, type FieldValues } from '../../src/doc-engine';
import { KIT_META_DB_NAME, openKitMetaDb } from '../../src/kit-meta-db';
import type { UnsentRow } from '../../src/unsent-tracker';

/** Opens an existing database, or resolves `null` when it does not exist. */
function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    let aborted = false;
    request.onupgradeneeded = () => {
      aborted = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      if (aborted) resolve(null);
      else reject(request.error);
    };
  });
}

function getAll(db: IDBDatabase, store: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    if (!db.objectStoreNames.contains(store)) {
      resolve([]);
      return;
    }
    const req = db.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result as unknown[]);
    req.onerror = () => reject(req.error);
  });
}

function getOne(db: IDBDatabase, store: string, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!db.objectStoreNames.contains(store)) {
      resolve(undefined);
      return;
    }
    const req = db.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Every update y-indexeddb holds for `roomId`, in stored order. Empty when nothing is stored. */
export async function readStoredUpdates(roomId: string): Promise<Uint8Array[]> {
  const db = await openExisting(roomId);
  if (db === null) return [];
  try {
    const rows = await getAll(db, 'updates');
    return rows.filter((r): r is Uint8Array => r instanceof Uint8Array);
  } finally {
    db.close();
  }
}

/** Field values decoded from the stored updates of `roomId`, with `def`'s schema. */
export async function readStoredValues<S extends SchemaInput>(
  def: DocDefinition<S>,
  roomId: string,
): Promise<FieldValues<S>> {
  const updates = await readStoredUpdates(roomId);
  const engine = new DocEngine(def, { deviceId: 'store-probe', uuid: () => crypto.randomUUID() });
  try {
    if (updates.length > 0) Y.applyUpdate(engine.ydoc, Y.mergeUpdates(updates));
    return engine.values();
  } finally {
    engine.destroy();
  }
}

/** Total byte size of the stored updates of `roomId`. */
export async function storedBytes(roomId: string): Promise<number> {
  const updates = await readStoredUpdates(roomId);
  return updates.reduce((n, u) => n + u.byteLength, 0);
}

/** The Device_Id in the kit meta DB, or `null`. */
export async function readMetaDeviceId(): Promise<string | null> {
  const db = await openExisting(KIT_META_DB_NAME);
  if (db === null) return null;
  try {
    const id = await getOne(db, 'device', 'deviceId');
    return typeof id === 'string' ? id : null;
  } finally {
    db.close();
  }
}

/** The pending rows stored for `roomId` in the kit meta DB. */
export async function readPendingRows(roomId: string): Promise<UnsentRow[]> {
  const meta = await openKitMetaDb(indexedDB);
  try {
    return await meta.readPendingRows(roomId);
  } finally {
    meta.close();
  }
}

/** Canonical string of a `values()` result: object keys sorted, Sets in iteration order. */
export function canon(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (v instanceof Set) return `Set[${[...(v as Set<unknown>)].map(canon).join(',')}]`;
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
    .join(',')}}`;
}

export const storeProbe = {
  readStoredUpdates,
  readStoredValues,
  storedBytes,
  readMetaDeviceId,
  readPendingRows,
  canon,
};
export type StoreProbe = typeof storeProbe;
