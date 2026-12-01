// React hooks over a RevenantDoc, built on useSyncExternalStore
// (design.md, "Spirit Meter"; Req 7.3-7.7). The store helpers are exported so
// their snapshot rules can be tested without a renderer.

import { useMemo, useSyncExternalStore } from 'react';
import type { SchemaInput } from './define-doc';
import type { FieldValues } from './doc-engine';
import type { RevenantDoc } from './open-doc';
import type { SyncStatus } from './sync-status';

export interface ExternalStore<T> {
  subscribe(onChange: () => void): () => void;
  getSnapshot(): T;
}

/**
 * The sync status hub already returns the same frozen object until the status
 * changes, so `getSnapshot` can read it directly.
 */
export function syncStatusStore<S extends SchemaInput>(doc: RevenantDoc<S>): ExternalStore<Readonly<SyncStatus>> {
  return {
    subscribe: (onChange) => doc.onSyncStatus(() => onChange()),
    getSnapshot: () => doc.syncStatus(),
  };
}

/**
 * `doc.values()` builds a new object on every call, so this store caches the
 * last snapshot and replaces it only when the doc reports a change. When the
 * first listener attaches, the cache is refreshed once, so an edit made between
 * the first render and the subscription is not missed (React re-checks the
 * snapshot after subscribing and re-renders if it changed).
 */
export function docValuesStore<S extends SchemaInput>(doc: RevenantDoc<S>): ExternalStore<FieldValues<S>> {
  let snapshot = doc.values();
  let listeners = 0;
  return {
    subscribe(onChange) {
      if (listeners === 0) snapshot = doc.values();
      listeners += 1;
      const off = doc.subscribe((values) => {
        snapshot = values;
        onChange();
      });
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners -= 1;
        off();
      };
    },
    getSnapshot: () => snapshot,
  };
}

/** Current sync status of `doc`; re-renders when it changes. */
export function useSyncStatus<S extends SchemaInput>(doc: RevenantDoc<S>): Readonly<SyncStatus> {
  const store = useMemo(() => syncStatusStore(doc), [doc]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Current field values of `doc`; re-renders after every change to the document. */
export function useDocValues<S extends SchemaInput>(doc: RevenantDoc<S>): FieldValues<S> {
  const store = useMemo(() => docValuesStore(doc), [doc]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
