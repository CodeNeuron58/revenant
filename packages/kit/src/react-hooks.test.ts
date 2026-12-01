// Store logic behind useSyncStatus and useDocValues, tested without a renderer.
import { describe, expect, it, vi } from 'vitest';
import { goodSchema } from '../test/fixtures/good-schema.doc';
import { MemoryLocalStore } from './memory-local-store';
import { docInternals, openDocInternal } from './open-doc';
import { docValuesStore, syncStatusStore } from './react-hooks';

function open() {
  return openDocInternal(
    goodSchema,
    { roomId: 'camp-7' },
    { store: new MemoryLocalStore(), deviceIdStorage: null, visibility: null },
  );
}

describe('syncStatusStore', () => {
  it('keeps the snapshot stable until the status changes, then notifies', () => {
    const doc = open();
    const store = syncStatusStore(doc);
    const onChange = vi.fn();
    const off = store.subscribe(onChange);
    const first = store.getSnapshot();
    expect(store.getSnapshot()).toBe(first);

    docInternals(doc).hub.update({ connection: 'connecting' });
    expect(onChange).toHaveBeenCalledTimes(1);
    const second = store.getSnapshot();
    expect(second).not.toBe(first);
    expect(second.connection).toBe('connecting');
    expect(store.getSnapshot()).toBe(second);

    off();
    docInternals(doc).hub.update({ connection: 'online' });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('docValuesStore', () => {
  it('caches values between changes and replaces them after an edit', () => {
    const doc = open();
    const store = docValuesStore(doc);
    const onChange = vi.fn();
    const off = store.subscribe(onChange);
    const first = store.getSnapshot();
    expect(store.getSnapshot()).toBe(first);

    doc.fields.title.set('Camp 7');
    expect(onChange).toHaveBeenCalledTimes(1);
    const second = store.getSnapshot();
    expect(second).not.toBe(first);
    expect(second.title).toBe('Camp 7');
    expect(store.getSnapshot()).toBe(second);

    off();
    off();
    doc.fields.title.set('Camp 8');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toBe(second);
  });

  it('picks up an edit made before the first subscription', () => {
    const doc = open();
    const store = docValuesStore(doc);
    const before = store.getSnapshot();
    doc.fields.title.set('Early edit');
    const off = store.subscribe(() => {});
    expect(store.getSnapshot()).not.toBe(before);
    expect(store.getSnapshot().title).toBe('Early edit');
    off();
  });
});
