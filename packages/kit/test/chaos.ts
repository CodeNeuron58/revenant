// Chaos harness (Req 9.1-9.3; design "Chaos harness"). Shared by the kit
// property tests, revenant-mcp and Night Watch through `@revenant/kit/chaos`.
//
// Wiring: every Replica is a real Revenant_Doc from `openDocInternal` over the
// `all-policies` fixture, with a MemoryLocalStore, so the real open sequence,
// UnsentTracker, SyncSession and WebSocket transport run. The transport gets a
// fake WebSocket constructor that bridges to one SimServer (one room) through
// delivery queues the harness drains. There is no peer-to-peer hub: every
// Replica syncs through the SimServer only.
//
// Determinism (Req 9.3): one `createPrng(seed)` drives every choice:
// operation, Replica, field, values, delivery order, faults, time steps and
// the `uuid` given to the docs (record ids, claim ids, log ids, set tags).
// Device_Ids are fixed (`device-<i>`). The Yjs client id of each doc is pinned
// to `i + 1` right after open, before any edit, because Yjs would otherwise
// draw a random one, and client ids decide concurrent text order and `lww`
// tie-breaks. The kit reads `ydoc.clientID` on every write, so pinning it
// there is enough. Sync runs synchronously after the open: nothing on the
// sync path awaits.
//
// Clock: one shared fake timer queue drives `now` (engine, tracker, session)
// and every timer (session backoff, handshake timeout, heartbeat, transport
// open timeout, storage health). It starts at CLOCK_START and only moves when
// the harness advances it: 0-2 ms before each operation (so claims tie on
// `at`), and on "time" steps (1-3000 ms, or 10-40 s one time in ten so
// heartbeats and timeouts fire).
//
// Delivery: per Replica, the current socket has a client -> server queue and
// a server -> client queue (filled from the SimConnection outbox), plus an
// optional pending "open" event. Each delivery step picks one of these heads
// with the PRNG. Rule: frames stay FIFO within one direction of one
// connection, as on a real WebSocket; reordering happens only across
// directions, connections and Replicas. A delivery counts as a reorder when an
// older frame (by enqueue sequence) was waiting elsewhere.
//
// Faults (`ChaosResult.faults` keys):
// - `partitions`: partition events. Each cuts a PRNG-chosen group of connected
//   Replicas off the server: the socket closes (reported to the transport as a
//   close), the server connection closes, and both queues are dropped. Sockets
//   made while cut never open; the transport's open timeout fails them.
// - `reorders`: deliveries made while an older frame waited elsewhere.
// - `duplicates`: frames delivered twice in a row (seeded, 10%) in either
//   direction. The session and the server must tolerate it.
// - `reconnects`: sockets opened after a Replica's first one.
// Heal steps uncut one Replica; its session reconnects through its backoff.
//
// Operations: random valid local edits over the policies in `options.policies`
// (default all seven), on root fields and on records of `items`, plus record
// creation (defaults only, so no policy field is edited) and transact groups
// of 2-3 edits. An oracle records counter increments, max raises and every
// successful claim.
//
// Final phase: heal every partition, then drain queues in PRNG order (no
// duplicates) and advance the clock to the next timer whenever nothing is
// queued, until every Replica is online with empty queues (capped at
// FINAL_STEP_CAP steps). Then check: identical `values()` and `conflicts()`,
// counter = default + sum of increments, max = greatest of default and raises,
// claim winner and Conflict_Record against `compareClaims` over the oracle's
// claims, the record id set, Unsent_Count 0, no SimServer errors, no kit error
// events. After `closeDoc` on every doc, no timer may be left.
//
// Trace: one short string per step: `op r<i> <policy> <path> <op> <json args>`,
// `op r<i> create items/<id>`, `tx r<i> begin|end`, `open r<i>`,
// `deliver up|down r<i>[ dup]`, `time +<ms>`, `partition r<i>,...`,
// `heal r<i>`, then one `final ...` summary line. About 5 lines per operation.

import type { PolicyName } from '../src/define-doc';
import { MemoryLocalStore } from '../src/memory-local-store';
import { closeDoc, DEVICE_ID_KEY, docInternals, openDocInternal, type DeviceIdStorage } from '../src/open-doc';
import { compareClaims, type Claimant, type ClaimResult } from '../src/policies';
import type { SessionTimers } from '../src/sync/sync-session';
import type { WsLike } from '../src/sync/ws-transport';
import { allPolicies } from './fixtures/all-policies.doc';
import { createPrng, type Prng } from './prng';
import { createSimServer, type SimConnection } from './sim-server';

/** The seven Merge_Policies, in schema order. */
export const CHAOS_POLICIES: readonly PolicyName[] = Object.freeze([
  'lww',
  'counter',
  'max',
  'set',
  'text',
  'log',
  'claim',
]);

export interface ChaosOptions {
  /** Safe integer. */
  readonly seed: number;
  /** 2 to 8. */
  readonly replicas: number;
  /** 1 to 500 local operations. */
  readonly operations: number;
  /** Non-empty subset of the seven policies; only these are edited. Default: all seven. */
  readonly policies?: readonly PolicyName[];
}

export interface ChaosFaults {
  readonly partitions: number;
  readonly reorders: number;
  readonly duplicates: number;
  readonly reconnects: number;
}

/** One trace line (format in the header comment). */
export type ChaosStep = string;

export interface ChaosResult {
  readonly seed: number;
  readonly replicas: number;
  readonly operations: number;
  /** The edited policies, in schema order. */
  readonly policies: readonly PolicyName[];
  readonly passed: boolean;
  /** Readable failed checks, e.g. `counter items/<id>/quantity: replica 2 = 7, expected 9`. */
  readonly failures: readonly string[];
  readonly faults: ChaosFaults;
  readonly trace: readonly ChaosStep[];
}

/**
 * Internal, for the harness's own tests only. Never set by revenant-mcp or
 * Night Watch.
 */
export interface ChaosTestHooks {
  /** In the final phase, queue an undecodable frame to the server and to Replica 0, so the run must fail. */
  readonly injectInvalidFrame?: boolean;
}

const CLOCK_START = 1_700_000_000_000;
const FINAL_STEP_CAP = 200_000;
const DUPLICATE_P = 0.1;
/** Value diffs reported per Replica before the rest are summarised. */
const DIFF_LIMIT = 5;

const ROOT_FIELD: Readonly<Record<PolicyName, string>> = {
  lww: 'title',
  counter: 'headcount',
  max: 'alertLevel',
  set: 'zones',
  text: 'notes',
  log: 'events',
  claim: 'lead',
};
const RECORD_FIELDS: Readonly<Record<PolicyName, readonly string[]>> = {
  lww: ['label'],
  counter: ['quantity'],
  max: ['urgency', 'done'],
  set: ['tags'],
  text: ['notes'],
  log: ['deliveries'],
  claim: ['courier'],
};
const SET_MEMBERS = ['a', 'b', 'c', 'd'] as const;
const WORDS = ['ab', 'x', 'yz', 'q'] as const;

// ---------------------------------------------------------------------------
// Options

function validate(opts: ChaosOptions): readonly PolicyName[] {
  if (typeof opts !== 'object' || opts === null) throw new TypeError('runChaos: options must be an object');
  const { seed, replicas, operations, policies } = opts;
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed)) {
    throw new TypeError(`runChaos: seed must be a safe integer, got ${String(seed)}`);
  }
  if (typeof replicas !== 'number' || !Number.isInteger(replicas)) {
    throw new TypeError(`runChaos: replicas must be an integer, got ${String(replicas)}`);
  }
  if (replicas < 2 || replicas > 8) throw new RangeError(`runChaos: replicas must be 2 to 8, got ${replicas}`);
  if (typeof operations !== 'number' || !Number.isInteger(operations)) {
    throw new TypeError(`runChaos: operations must be an integer, got ${String(operations)}`);
  }
  if (operations < 1 || operations > 500) {
    throw new RangeError(`runChaos: operations must be 1 to 500, got ${operations}`);
  }
  if (policies === undefined) return CHAOS_POLICIES;
  if (!Array.isArray(policies)) throw new TypeError('runChaos: policies must be an array');
  if (policies.length === 0) throw new RangeError('runChaos: policies must not be empty');
  for (const p of policies as readonly unknown[]) {
    if (typeof p !== 'string' || !(CHAOS_POLICIES as readonly string[]).includes(p)) {
      throw new RangeError(`runChaos: unknown policy ${String(p)}`);
    }
  }
  // Schema order, duplicates removed: the same set always gives the same run.
  return Object.freeze(CHAOS_POLICIES.filter((p) => policies.includes(p)));
}

// ---------------------------------------------------------------------------
// Clock

function createClock(start: number) {
  let t = start;
  let seq = 0;
  const tasks = new Map<number, { at: number; cb: () => void }>();
  const timers: SessionTimers = {
    setTimeout(cb, ms) {
      seq += 1;
      tasks.set(seq, { at: t + Math.max(0, ms), cb });
      return seq;
    },
    clearTimeout(h) {
      tasks.delete(h as number);
    },
  };
  /** Runs due tasks in due-time order (ties by creation), then sets the time to `end`. */
  const runUntil = (end: number): void => {
    for (;;) {
      let next: [number, { at: number; cb: () => void }] | undefined;
      for (const e of tasks) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at)) next = e;
      if (next === undefined) break;
      tasks.delete(next[0]);
      t = Math.max(t, next[1].at);
      next[1].cb();
    }
    t = end;
  };
  return {
    timers,
    now: () => t,
    pending: () => tasks.size,
    advance(ms: number): void {
      runUntil(t + ms);
    },
    /** Advances to the earliest pending task and runs it. Returns the ms advanced, or null when none is pending. */
    advanceToNext(): number | null {
      let at: number | null = null;
      for (const task of tasks.values()) if (at === null || task.at < at) at = task.at;
      if (at === null) return null;
      const delta = Math.max(0, at - t);
      runUntil(t + delta);
      return delta;
    },
  };
}

// ---------------------------------------------------------------------------
// Values

/** Canonical string of a value from `values()` / `conflicts()`: object keys sorted, Sets in iteration order. */
function canon(v: unknown): string {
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

/** `path -> canon(value)` for every root field and every record field. */
function flatten(values: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const root = values as Record<string, unknown>;
  for (const key of Object.keys(root).sort()) {
    if (key === 'items') {
      const records = root[key] as Record<string, Record<string, unknown>>;
      for (const id of Object.keys(records).sort()) {
        const record = records[id] as Record<string, unknown>;
        for (const f of Object.keys(record).sort()) out.set(`items/${id}/${f}`, canon(record[f]));
      }
    } else {
      out.set(key, canon(root[key]));
    }
  }
  return out;
}

function readPath(values: unknown, path: string): unknown {
  const parts = path.split('/');
  const root = values as Record<string, unknown>;
  if (parts.length === 1) return root[path];
  const [c = '', id = '', f = ''] = parts;
  const record = (root[c] as Record<string, Record<string, unknown>> | undefined)?.[id];
  return record?.[f];
}

function show(v: unknown): string {
  return typeof v === 'string' ? JSON.stringify(v) : canon(v);
}

function uuidFrom(prng: Prng): () => string {
  const h8 = (n: number): string => n.toString(16).padStart(8, '0');
  return () => {
    const a = h8(prng.next());
    const b = h8(prng.next());
    const c = h8(prng.next());
    const d = h8(prng.next());
    return `${a}-${b.slice(0, 4)}-${b.slice(4)}-${c.slice(0, 4)}-${c.slice(4)}${d}`;
  };
}

// ---------------------------------------------------------------------------
// Network

const WS_CONNECTING = 0;
const WS_OPEN = 1;
const WS_CLOSED = 3;

interface Frame {
  readonly seq: number;
  readonly bytes: Uint8Array;
}

interface Link {
  readonly index: number;
  ws: FakeSocket | null;
  /** Enqueue sequence of the pending "open" event, or null when none can happen. */
  openSeq: number | null;
  conn: SimConnection | null;
  up: Frame[];
  down: Frame[];
  cut: boolean;
  opens: number;
}

interface NetHooks {
  constructed(link: Link, ws: FakeSocket): void;
  sent(link: Link, ws: FakeSocket, data: Uint8Array): void;
  clientClosed(link: Link, ws: FakeSocket): void;
}

class FakeSocket implements WsLike {
  binaryType = 'blob';
  readyState = WS_CONNECTING;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;

  constructor(
    private readonly net: NetHooks,
    private readonly link: Link,
  ) {
    net.constructed(link, this);
  }

  send(data: Uint8Array): void {
    this.net.sent(this.link, this, data);
  }

  close(): void {
    this.net.clientClosed(this.link, this);
  }
}

type Candidate = { readonly link: Link; readonly kind: 'open' | 'up' | 'down'; readonly seq: number };

// ---------------------------------------------------------------------------
// Run

/** Runs one chaos scenario. Rejects only for invalid options (TypeError / RangeError). */
export function runChaos(options: ChaosOptions): Promise<ChaosResult> {
  return runChaosInternal(options, {});
}

/** `runChaos` with test-only hooks. Internal: for `chaos.test.ts` only. */
export async function runChaosInternal(options: ChaosOptions, hooks: ChaosTestHooks): Promise<ChaosResult> {
  const policies = validate(options);
  const { seed, replicas: replicaCount, operations } = options;

  const prng = createPrng(seed);
  const uuid = uuidFrom(prng);
  const clock = createClock(CLOCK_START);
  const server = createSimServer();
  const trace: ChaosStep[] = [];
  const failures: string[] = [];
  const kitErrors: string[] = [];
  const faults = { partitions: 0, reorders: 0, duplicates: 0, reconnects: 0 };
  let nextSeq = 1;

  // --- network ------------------------------------------------------------

  const teardown = (link: Link): void => {
    link.ws = null;
    link.openSeq = null;
    link.conn?.close();
    link.conn = null;
    link.up = [];
    link.down = [];
  };

  const net: NetHooks = {
    constructed(link, ws) {
      link.ws = ws;
      link.openSeq = link.cut ? null : nextSeq++;
    },
    sent(link, ws, data) {
      if (link.ws !== ws || ws.readyState !== WS_OPEN) return;
      link.up.push({ seq: nextSeq++, bytes: data.slice() });
    },
    clientClosed(link, ws) {
      ws.readyState = WS_CLOSED;
      if (link.ws === ws) teardown(link);
    },
  };

  const links: Link[] = [];
  const pullServer = (): void => {
    for (const link of links) {
      if (link.conn === null) continue;
      for (const bytes of link.conn.take()) link.down.push({ seq: nextSeq++, bytes });
    }
  };

  const candidates = (): Candidate[] => {
    const out: Candidate[] = [];
    for (const link of links) {
      if (link.cut) continue;
      if (link.openSeq !== null) out.push({ link, kind: 'open', seq: link.openSeq });
      const up = link.up[0];
      if (up !== undefined) out.push({ link, kind: 'up', seq: up.seq });
      const down = link.down[0];
      if (down !== undefined) out.push({ link, kind: 'down', seq: down.seq });
    }
    return out;
  };

  /** Delivers one queue head chosen by the PRNG. Returns false when nothing is queued. */
  const deliverOne = (allowDuplicates: boolean): boolean => {
    pullServer();
    const list = candidates();
    if (list.length === 0) return false;
    const c = prng.pick(list);
    if (list.some((x) => x.seq < c.seq)) faults.reorders += 1;
    const link = c.link;
    const ws = link.ws;
    if (ws === null) return true; // unreachable: every candidate has a socket
    if (c.kind === 'open') {
      link.openSeq = null;
      ws.readyState = WS_OPEN;
      link.conn = server.connect();
      link.opens += 1;
      if (link.opens > 1) faults.reconnects += 1;
      trace.push(`open r${link.index}`);
      pullServer();
      ws.onopen?.({});
      return true;
    }
    const dup = allowDuplicates && prng.chance(DUPLICATE_P);
    if (dup) faults.duplicates += 1;
    trace.push(`deliver ${c.kind} r${link.index}${dup ? ' dup' : ''}`);
    if (c.kind === 'up') {
      const frame = link.up.shift();
      const conn = link.conn;
      if (frame !== undefined && conn !== null) {
        conn.receive(frame.bytes);
        if (dup) conn.receive(frame.bytes);
      }
    } else {
      const frame = link.down.shift();
      if (frame !== undefined) {
        ws.onmessage?.({ data: frame.bytes.slice() });
        if (dup && link.ws === ws) ws.onmessage?.({ data: frame.bytes.slice() });
      }
    }
    pullServer();
    return true;
  };

  const cut = (link: Link): void => {
    if (link.cut) return;
    link.cut = true;
    const ws = link.ws;
    if (ws === null) return;
    ws.readyState = WS_CLOSED;
    teardown(link);
    ws.onclose?.({});
  };

  const heal = (link: Link): void => {
    link.cut = false;
    if (link.ws !== null && link.ws.readyState === WS_CONNECTING && link.openSeq === null) link.openSeq = nextSeq++;
  };

  // --- replicas ------------------------------------------------------------

  const openReplica = (i: number, link: Link) => {
    const saved = new Map<string, string>([[DEVICE_ID_KEY, `device-${i}`]]);
    const deviceIdStorage: DeviceIdStorage = {
      getItem: (k) => saved.get(k) ?? null,
      setItem: (k, v) => void saved.set(k, v),
    };
    const WebSocket = class extends FakeSocket {
      constructor(_url: string) {
        super(net, link);
      }
    };
    return openDocInternal(
      allPolicies,
      { roomId: 'chaos', serverUrl: 'wss://chaos.invalid' },
      {
        store: new MemoryLocalStore(),
        timers: clock.timers,
        now: clock.now,
        uuid,
        WebSocket,
        networkEvents: null,
        deviceIdStorage,
        visibility: null,
      },
    );
  };
  type ChaosDoc = ReturnType<typeof openReplica>;

  const docs: ChaosDoc[] = [];
  for (let i = 0; i < replicaCount; i++) {
    const link: Link = { index: i, ws: null, openSeq: null, conn: null, up: [], down: [], cut: false, opens: 0 };
    links.push(link);
    const doc = openReplica(i, link);
    // Pinned before any edit (header comment).
    docInternals(doc).engine.ydoc.clientID = i + 1;
    doc.onError((e) => {
      const detail = e.kind === 'rejected-remote-update' ? e.reason : e.path;
      kitErrors.push(`replica ${i} reported ${e.kind}: ${detail}`);
    });
    docs.push(doc);
  }

  // --- oracle ----------------------------------------------------------------

  const counters = new Map<string, number>([['headcount', 0]]);
  const maxes = new Map<string, number | boolean>([['alertLevel', 0]]);
  const claims = new Map<string, Claimant[]>([['lead', []]]);
  const recordIds = new Set<string>();

  const raiseOracle = (path: string, v: number | boolean): void => {
    const cur = maxes.get(path);
    if (cur === undefined || Number(v) > Number(cur)) maxes.set(path, v);
  };

  // --- operations ------------------------------------------------------------

  const create = (i: number): void => {
    const doc = docs[i] as ChaosDoc;
    const { id } = doc.collection('items').create();
    recordIds.add(id);
    counters.set(`items/${id}/quantity`, 0);
    maxes.set(`items/${id}/urgency`, 0);
    maxes.set(`items/${id}/done`, false);
    claims.set(`items/${id}/courier`, []);
    trace.push(`op r${i} create items/${id}`);
  };

  const chooseOp = (doc: ChaosDoc, policy: PolicyName, path: string): [string, unknown[]] => {
    switch (policy) {
      case 'lww':
        return ['set', [`v${prng.int(0, 99)}`]];
      case 'counter': {
        const n = prng.int(1, 9);
        return ['increment', [prng.chance(0.25) ? -n : n]];
      }
      case 'max':
        return ['raise', [path.endsWith('/done') ? prng.chance(0.5) : prng.int(0, 20)]];
      case 'set':
        return [prng.chance(0.6) ? 'add' : 'remove', [prng.pick(SET_MEMBERS)]];
      case 'text': {
        const cur = readPath(doc.values(), path);
        const len = typeof cur === 'string' ? cur.length : 0;
        if (len === 0 || prng.chance(0.6)) return ['insert', [prng.int(0, len), prng.pick(WORDS)]];
        if (prng.chance(0.8)) {
          const index = prng.int(0, len - 1);
          return ['delete', [index, prng.int(1, Math.min(3, len - index))]];
        }
        return ['replace', [`r${prng.int(0, 9)}`]];
      }
      case 'log':
        return [
          'append',
          [path === 'events' ? { kind: `k${prng.int(0, 9)}` } : { qty: prng.int(1, 5), note: `n${prng.int(0, 9)}` }],
        ];
      case 'claim':
        return ['claim', []];
    }
  };

  /** One edit (or a record creation) on Replica `i`. */
  const edit = (i: number): void => {
    const doc = docs[i] as ChaosDoc;
    const ids = doc.collection('items').ids();
    if (ids.length === 0 ? prng.chance(0.3) : prng.chance(0.08)) {
      create(i);
      return;
    }
    const policy = prng.pick(policies);
    const path =
      ids.length === 0 || prng.chance(0.4)
        ? ROOT_FIELD[policy]
        : `items/${prng.pick(ids)}/${prng.pick(RECORD_FIELDS[policy])}`;
    const [op, args] = chooseOp(doc, policy, path);
    let result: ClaimResult | undefined;
    try {
      result = doc.write(path, op, ...args);
    } catch (err) {
      failures.push(`op r${i} ${policy} ${path} ${op} threw: ${err instanceof Error ? err.message : String(err)}`);
      trace.push(`op r${i} ${policy} ${path} ${op} ${JSON.stringify(args)} threw`);
      return;
    }
    if (policy === 'counter') counters.set(path, (counters.get(path) ?? 0) + (args[0] as number));
    if (policy === 'max') raiseOracle(path, args[0] as number | boolean);
    let suffix = '';
    if (policy === 'claim') {
      if (result?.ok === true) {
        claims.get(path)?.push(result.claimant);
        suffix = ` ok@${result.claimant.at}`;
      } else {
        suffix = ` ${result?.ok === false ? result.reason : 'none'}`;
      }
    }
    trace.push(`op r${i} ${policy} ${path} ${op} ${JSON.stringify(args)}${suffix}`);
  };

  const timeStep = (): void => {
    const ms = prng.chance(0.1) ? prng.int(10_000, 40_000) : prng.int(1, 3_000);
    trace.push(`time +${ms}`);
    clock.advance(ms);
  };

  const networkStep = (): void => {
    const roll = prng.int(0, 99);
    if (roll < 70) {
      deliverOne(true);
    } else if (roll < 85) {
      timeStep();
    } else if (roll < 92) {
      const uncut = links.filter((l) => !l.cut);
      if (uncut.length === 0) return;
      const group = prng.shuffle(uncut).slice(0, prng.int(1, uncut.length));
      group.sort((a, b) => a.index - b.index);
      faults.partitions += 1;
      trace.push(`partition ${group.map((l) => `r${l.index}`).join(',')}`);
      for (const l of group) cut(l);
    } else {
      const cutLinks = links.filter((l) => l.cut);
      if (cutLinks.length === 0) return;
      const l = prng.pick(cutLinks);
      trace.push(`heal r${l.index}`);
      heal(l);
    }
  };

  const quiescent = (): boolean =>
    links.every(
      (l) =>
        !l.cut &&
        l.ws !== null &&
        l.ws.readyState === WS_OPEN &&
        l.openSeq === null &&
        l.up.length === 0 &&
        l.down.length === 0 &&
        (l.conn?.pendingCount() ?? 0) === 0,
    ) && docs.every((d) => d.syncStatus().connection === 'online');

  try {
    // Open: every doc loads, then its session constructs the first socket.
    await Promise.all(docs.map((d) => d.ready));

    // --- main phase ---------------------------------------------------------
    for (let n = 0; n < operations; n++) {
      clock.advance(prng.int(0, 2));
      const i = prng.int(0, replicaCount - 1);
      if (prng.chance(0.1)) {
        const size = prng.int(2, 3);
        const doc = docs[i] as ChaosDoc;
        trace.push(`tx r${i} begin`);
        doc.transact(() => {
          for (let k = 0; k < size; k++) edit(i);
        });
        trace.push(`tx r${i} end`);
      } else {
        edit(i);
      }
      const steps = prng.int(0, 3);
      for (let s = 0; s < steps; s++) networkStep();
    }

    // --- final phase --------------------------------------------------------
    for (const l of links) if (l.cut) heal(l);
    let steps = 0;
    let delivered = 0;
    let advancedMs = 0;
    let injected = !(hooks.injectInvalidFrame ?? false);
    let settled = false;
    while (steps < FINAL_STEP_CAP) {
      steps += 1;
      if (deliverOne(false)) {
        delivered += 1;
        continue;
      }
      if (quiescent()) {
        if (!injected) {
          // Truncated sync step 2: undecodable on both sides.
          injected = true;
          const link = links[0] as Link;
          link.up.push({ seq: nextSeq++, bytes: new Uint8Array([0, 1]) });
          link.down.push({ seq: nextSeq++, bytes: new Uint8Array([0, 1]) });
          continue;
        }
        settled = true;
        break;
      }
      const delta = clock.advanceToNext();
      if (delta === null) break;
      advancedMs += delta;
    }
    trace.push(`final steps=${steps} delivered=${delivered} advanced=${advancedMs}ms settled=${settled}`);
    if (!settled) failures.push(`final phase did not settle after ${steps} steps (${advancedMs} ms simulated)`);

    // --- checks -------------------------------------------------------------
    const values = docs.map((d) => d.values());
    const flat = values.map(flatten);
    const base = flat[0] as Map<string, string>;
    for (let r = 1; r < docs.length; r++) {
      const other = flat[r] as Map<string, string>;
      const paths = [...new Set([...base.keys(), ...other.keys()])].sort();
      const diffs = paths.filter((p) => base.get(p) !== other.get(p));
      for (const p of diffs.slice(0, DIFF_LIMIT)) {
        failures.push(`values ${p}: replica ${r} = ${other.get(p) ?? 'missing'}, replica 0 = ${base.get(p) ?? 'missing'}`);
      }
      if (diffs.length > DIFF_LIMIT) failures.push(`values: replica ${r} differs from replica 0 in ${diffs.length - DIFF_LIMIT} more paths`);
    }

    const conflicts = docs.map((d) => docInternals(d).engine.conflicts());
    const baseConflicts = canon(conflicts[0]);
    for (let r = 1; r < docs.length; r++) {
      if (canon(conflicts[r]) !== baseConflicts) failures.push(`conflicts(): replica ${r} differs from replica 0`);
    }

    const ids0 = Object.keys((values[0] as unknown as Record<string, Record<string, unknown>>)['items'] ?? {}).sort();
    const expectedIds = [...recordIds].sort();
    if (canon(ids0) !== canon(expectedIds)) {
      failures.push(`items: replica 0 holds ${ids0.length} records, expected ${expectedIds.length}`);
    }

    docs.forEach((_, r) => {
      const v = values[r];
      for (const [path, expected] of counters) {
        const actual = readPath(v, path);
        if (actual !== expected) failures.push(`counter ${path}: replica ${r} = ${show(actual)}, expected ${expected}`);
      }
      for (const [path, expected] of maxes) {
        const actual = readPath(v, path);
        if (actual !== expected) failures.push(`max ${path}: replica ${r} = ${show(actual)}, expected ${show(expected)}`);
      }
      const actualConflicts = new Map((conflicts[r] ?? []).map((c) => [c.field, c]));
      let expectedConflictCount = 0;
      for (const [path, list] of claims) {
        const sorted = [...list].sort(compareClaims);
        const winner = sorted[0] ?? null;
        const conflict = winner !== null && sorted.length >= 2 ? { field: path, winner, claimants: sorted } : null;
        if (conflict !== null) expectedConflictCount += 1;
        const actual = readPath(v, path) as { winner?: unknown; conflict?: unknown } | undefined;
        if (canon(actual?.winner) !== canon(winner)) {
          failures.push(`claim ${path}: replica ${r} winner = ${show(actual?.winner)}, expected ${show(winner)}`);
        }
        if (canon(actual?.conflict) !== canon(conflict)) {
          failures.push(`claim ${path}: replica ${r} conflict = ${show(actual?.conflict)}, expected ${show(conflict)}`);
        }
        if (canon(actualConflicts.get(path) ?? null) !== canon(conflict)) {
          failures.push(`conflicts() ${path}: replica ${r} does not list the expected Conflict_Record`);
        }
      }
      if (actualConflicts.size !== expectedConflictCount) {
        failures.push(`conflicts(): replica ${r} lists ${actualConflicts.size} records, expected ${expectedConflictCount}`);
      }
      const unsent = (docs[r] as ChaosDoc).syncStatus().unsentCount;
      if (unsent !== 0) failures.push(`unsentCount: replica ${r} = ${unsent}, expected 0`);
    });

    if (server.errorCount() !== 0) failures.push(`server dropped ${server.errorCount()} invalid messages`);
    failures.push(...kitErrors);
  } catch (err) {
    failures.push(`harness error: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await Promise.all(docs.map((d) => closeDoc(d)));
    server.destroy();
  }
  if (clock.pending() !== 0) failures.push(`${clock.pending()} timers left after closeDoc`);

  return Object.freeze({
    seed,
    replicas: replicaCount,
    operations,
    policies,
    passed: failures.length === 0,
    failures: Object.freeze(failures),
    faults: Object.freeze({ ...faults }),
    trace: Object.freeze(trace),
  });
}
