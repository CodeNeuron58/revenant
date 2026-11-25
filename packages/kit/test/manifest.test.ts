// Manifest guard. Enforces rules that no other check covers:
// - Req 5.11: the kit uses its own sync client, so no y-websocket or y-protocols.
// - Req 9.10: no IndexedDB emulation (fake-indexeddb). The ws package is never
//   added either: Node code uses the built-in global WebSocket.
// - Req 8.3: apps depend on @revenant/kit and never on the CRDT, storage or
//   WebSocket libraries directly.
// - tech steering: exact versions, so no range starts with ^ or ~.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type DepMap = Record<string, string>;

interface Manifest {
  name?: string;
  dependencies?: DepMap;
  devDependencies?: DepMap;
  peerDependencies?: DepMap;
  optionalDependencies?: DepMap;
}

const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

const KIT_FORBIDDEN = ['y-websocket', 'y-protocols', 'fake-indexeddb', 'ws'];
const APP_FORBIDDEN = ['yjs', 'y-indexeddb', 'y-websocket'];

// Resolve from this file, not the cwd: tests run from the root and from the package.
const testDir = dirname(fileURLToPath(import.meta.url));
const kitDir = resolve(testDir, '..');
const repoRoot = resolve(kitDir, '..', '..');

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
}

/** Names of the kit's forbidden packages found in dependencies or devDependencies. */
function kitForbiddenDeps(manifest: Manifest): string[] {
  const found: string[] = [];
  for (const field of ['dependencies', 'devDependencies'] as const) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (KIT_FORBIDDEN.includes(name)) found.push(`${field}.${name}`);
    }
  }
  return found;
}

/** Every dependency entry, in any dependency field, whose range starts with ^ or ~. */
function loosePins(manifest: Manifest): string[] {
  const found: string[] = [];
  for (const field of DEP_FIELDS) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      const trimmed = range.trim();
      if (trimmed.startsWith('^') || trimmed.startsWith('~')) {
        found.push(`${field}.${name}@${range}`);
      }
    }
  }
  return found;
}

/** Problems with one app manifest: missing @revenant/kit or a direct CRDT/storage/WebSocket dependency. */
function appManifestProblems(manifest: Manifest): string[] {
  const problems: string[] = [];
  if (!manifest.dependencies || !('@revenant/kit' in manifest.dependencies)) {
    problems.push('missing dependencies.@revenant/kit');
  }
  for (const field of DEP_FIELDS) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (APP_FORBIDDEN.includes(name) || name.startsWith('@y/')) {
        problems.push(`forbidden ${field}.${name}`);
      }
    }
  }
  return problems;
}

/** Paths of every apps/<name>/package.json that exists. Empty when apps/ is absent. */
function appManifestPaths(): string[] {
  const appsDir = join(repoRoot, 'apps');
  if (!existsSync(appsDir)) return [];
  return readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(appsDir, entry.name, 'package.json'))
    .filter((path) => existsSync(path));
}

describe('manifest guard', () => {
  const kitManifest = readManifest(join(kitDir, 'package.json'));
  const rootManifest = readManifest(join(repoRoot, 'package.json'));

  it('reads the real kit and root manifests', () => {
    expect(kitManifest.name).toBe('@revenant/kit');
    expect(rootManifest.name).toBe('revenant');
  });

  it('kit lists no y-websocket, y-protocols, fake-indexeddb or ws', () => {
    expect(kitForbiddenDeps(kitManifest)).toEqual([]);
  });

  it('kit and root manifests pin every version exactly (no ^ or ~)', () => {
    expect(loosePins(kitManifest)).toEqual([]);
    expect(loosePins(rootManifest)).toEqual([]);
  });

  it('every app depends on @revenant/kit and on no CRDT, storage or WebSocket library', () => {
    const problems: Record<string, string[]> = {};
    for (const path of appManifestPaths()) {
      const found = appManifestProblems(readManifest(path));
      if (found.length > 0) problems[path] = found;
    }
    expect(problems).toEqual({});
  });
});

// The guard must catch what it claims to catch, so the checks run against
// manifests that break each rule.
describe('manifest guard checks', () => {
  it('flags each forbidden kit package in dependencies and devDependencies', () => {
    expect(
      kitForbiddenDeps({
        dependencies: { 'y-websocket': '3.0.0', yjs: '13.6.33' },
        devDependencies: { 'y-protocols': '1.0.6', 'fake-indexeddb': '6.0.0', ws: '8.18.0' },
      }),
    ).toEqual([
      'dependencies.y-websocket',
      'devDependencies.y-protocols',
      'devDependencies.fake-indexeddb',
      'devDependencies.ws',
    ]);
  });

  it('flags ^ and ~ ranges in every dependency field and accepts exact and bounded ranges', () => {
    expect(
      loosePins({
        dependencies: { a: '^1.0.0', b: '1.0.0' },
        devDependencies: { c: '~2.0.0' },
        peerDependencies: { react: '>=19.0.0 <20.0.0', d: '^3.0.0' },
        optionalDependencies: { e: '~4.0.0' },
      }),
    ).toEqual([
      'dependencies.a@^1.0.0',
      'devDependencies.c@~2.0.0',
      'peerDependencies.d@^3.0.0',
      'optionalDependencies.e@~4.0.0',
    ]);
  });

  it('flags an app without @revenant/kit or with a direct sync library', () => {
    expect(appManifestProblems({ dependencies: { '@revenant/kit': 'workspace:*' } })).toEqual([]);
    expect(
      appManifestProblems({
        dependencies: { yjs: '13.6.33' },
        devDependencies: { 'y-indexeddb': '9.0.12', '@y/websocket-server': '0.1.1' },
        peerDependencies: { 'y-websocket': '3.0.0' },
      }),
    ).toEqual([
      'missing dependencies.@revenant/kit',
      'forbidden dependencies.yjs',
      'forbidden devDependencies.y-indexeddb',
      'forbidden devDependencies.@y/websocket-server',
      'forbidden peerDependencies.y-websocket',
    ]);
  });
});
