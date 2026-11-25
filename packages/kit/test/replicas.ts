// Test helper: N raw Y.Docs whose own updates are recorded and can be
// delivered to any replica in any order, with duplicates. Policy property
// tests and the chaos harness reuse it.

import * as Y from 'yjs';
import { makeWriterKey, type WriteCtx } from '../src/policies';

/** Transaction origin of updates applied by `deliver`. Those are not recorded again. */
export const DELIVERED: unique symbol = Symbol('replicas:delivered');

/** One update a replica produced itself. `seq` is its index in `Replicas.log`. */
export interface RecordedUpdate {
  readonly seq: number;
  readonly from: number;
  readonly update: Uint8Array;
}

export interface Replicas {
  readonly docs: readonly Y.Doc[];
  /** Every update the replicas produced themselves, in emission order. Delivered updates are not recorded. */
  readonly log: readonly RecordedUpdate[];
  /** A deterministic write context for replica `i` (Device_Id `device-<i>`, counting clock and uuids). */
  ctx(i: number): WriteCtx;
  /** Applies `log[seq]` to replica `to` for each `seq` in `order`, in that order. Repeats deliver duplicates. */
  deliver(to: number, order: readonly number[]): void;
  /** Delivers every update in `log` to every replica, in `orderFor(to)` (default: log order). */
  deliverAll(orderFor?: (to: number) => readonly number[]): void;
  destroy(): void;
}

export interface ReplicaOptions {
  /** Yjs client ids, one per replica. Default `1..n`, so concurrent-write winners are reproducible. */
  readonly clientIds?: readonly number[];
}

export function createReplicas(n: number, options: ReplicaOptions = {}): Replicas {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`createReplicas: n must be a positive integer, got ${n}`);
  const clientIds = options.clientIds ?? Array.from({ length: n }, (_, i) => i + 1);
  if (clientIds.length !== n || new Set(clientIds).size !== n) {
    throw new RangeError('createReplicas: clientIds must list n distinct ids');
  }

  const log: RecordedUpdate[] = [];
  const docs = clientIds.map((clientId, i) => {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== DELIVERED) log.push({ seq: log.length, from: i, update });
    });
    return doc;
  });

  const ctxs = docs.map((doc, i): WriteCtx => {
    let clock = 0;
    let ids = 0;
    const deviceId = `device-${i}`;
    return {
      deviceId,
      clientId: doc.clientID,
      writerKey: makeWriterKey(deviceId, doc.clientID),
      now: () => ++clock,
      uuid: () => `${deviceId}-uuid-${++ids}`,
    };
  });

  const docAt = (i: number): Y.Doc => {
    const doc = docs[i];
    if (doc === undefined) throw new RangeError(`No replica ${i}`);
    return doc;
  };

  const deliver = (to: number, order: readonly number[]): void => {
    const doc = docAt(to);
    for (const seq of order) {
      const entry = log[seq];
      if (entry === undefined) throw new RangeError(`No recorded update ${seq}`);
      Y.applyUpdate(doc, entry.update, DELIVERED);
    }
  };

  return {
    docs,
    log,
    ctx(i) {
      docAt(i);
      return ctxs[i] as WriteCtx;
    },
    deliver,
    deliverAll(orderFor) {
      const all = log.map((u) => u.seq);
      docs.forEach((_, to) => deliver(to, orderFor ? orderFor(to) : all));
    },
    destroy() {
      for (const doc of docs) doc.destroy();
    },
  };
}
