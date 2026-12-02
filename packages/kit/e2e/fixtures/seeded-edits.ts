// Seeded Local_Change sequences over the all-policies schema, for the
// close-and-reopen round trip (Req 4.5). One `createPrng(seed)` (the chaos
// harness PRNG) picks every edit, so a failing seed replays. The edit choice
// follows the chaos harness's operation mix: record creation, then edits on
// root fields and record fields of every policy. The harness keeps its
// chooser inside `runChaos`, so the few lines are repeated here.
import type { DocDefinition, PolicyName } from '../../src/define-doc';
import type { RevenantDoc } from '../../src/open-doc';
import { allPolicies } from '../../test/fixtures/all-policies.doc';
import { createPrng, type Prng } from '../../test/prng';

type SchemaOf<D> = D extends DocDefinition<infer S> ? S : never;
export type AllPoliciesDoc = RevenantDoc<SchemaOf<typeof allPolicies>>;

const POLICIES: readonly PolicyName[] = ['lww', 'counter', 'max', 'set', 'text', 'log', 'claim'];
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

function readPath(values: unknown, path: string): unknown {
  const parts = path.split('/');
  const root = values as Record<string, unknown>;
  if (parts.length === 1) return root[path];
  const [c = '', id = '', f = ''] = parts;
  return (root[c] as Record<string, Record<string, unknown>> | undefined)?.[id]?.[f];
}

function chooseOp(prng: Prng, doc: AllPoliciesDoc, policy: PolicyName, path: string): [string, unknown[]] {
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
      return [prng.chance(0.6) ? 'add' : 'remove', [prng.pick(['a', 'b', 'c', 'd'])]];
    case 'text': {
      const cur = readPath(doc.values(), path);
      const len = typeof cur === 'string' ? cur.length : 0;
      if (len === 0 || prng.chance(0.6)) return ['insert', [prng.int(0, len), prng.pick(['ab', 'x', 'yz', 'q'])]];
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
}

/**
 * Applies `count` seeded Local_Changes to `doc` and returns the policies that
 * were edited (so a spec can check every Field type was covered).
 */
export function applySeededEdits(doc: AllPoliciesDoc, seed: number, count: number): PolicyName[] {
  const prng = createPrng(seed);
  const edited = new Set<PolicyName>();
  // Record ids come from crypto.randomUUID, so records are picked by creation
  // order, never by id order: the same seed makes the same choices.
  const ids: string[] = [];
  for (let n = 0; n < count; n++) {
    if (ids.length === 0 ? prng.chance(0.3) : prng.chance(0.08)) {
      ids.push(doc.collection('items').create().id);
      continue;
    }
    const policy = prng.pick(POLICIES);
    const path =
      ids.length === 0 || prng.chance(0.4)
        ? ROOT_FIELD[policy]
        : `items/${prng.pick(ids)}/${prng.pick(RECORD_FIELDS[policy])}`;
    const [op, args] = chooseOp(prng, doc, policy, path);
    doc.write(path, op, ...args);
    edited.add(policy);
  }
  return POLICIES.filter((p) => edited.has(p));
}

export { allPolicies };
