import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Requirement 1.5: Exquisite Corpse reaches CRDT behaviour only through
// @revenant/kit. It never imports Yjs, y-indexeddb, y-websocket, y-protocols
// or @y/* directly, and of the kit's subpaths only the Spirit Meter stylesheet
// (and the chaos harness, in tests) is allowed. The scan covers the whole app
// folder (src/, scripts/, e2e/ and config files) except node_modules/ and dist/.

const appDir = fileURLToPath(new URL('..', import.meta.url));
const SKIPPED_DIRS = new Set(['node_modules', 'dist']);

// Same specifier regex as apps/lantern/src/import-surface.test.ts.
const SPECIFIER =
  /(?:\bimport\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?|\bexport\s+(?:type\s+)?[^'"`;]*?\s+from\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : listFiles(full);
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [full] : [];
  });
}

function importSpecifiers(source: string): string[] {
  return [...source.matchAll(SPECIFIER)].map((match) => match[1] ?? '');
}

function isTestFile(path: string): boolean {
  return /\.test\.tsx?$/.test(path);
}

function forbiddenReason(specifier: string, inTestFile: boolean): string | null {
  if (/^(?:yjs|y-indexeddb|y-websocket|y-protocols)(?:\/|$)/.test(specifier)) {
    return 'imports a CRDT library directly';
  }
  if (specifier.startsWith('@y/')) return 'imports an @y/* package directly';
  if (specifier.startsWith('@revenant/kit/')) {
    const subpath = specifier.slice('@revenant/kit'.length);
    if (subpath === '/spirit-meter.css') return null;
    if (subpath === '/chaos' && inTestFile) return null;
    return `imports kit subpath ${subpath}`;
  }
  return null;
}

describe('import surface', () => {
  it('flags forbidden specifiers and allows the kit surface', () => {
    expect(forbiddenReason('yjs', false)).not.toBeNull();
    expect(forbiddenReason('y-indexeddb', false)).not.toBeNull();
    expect(forbiddenReason('y-websocket', false)).not.toBeNull();
    expect(forbiddenReason('y-protocols/sync', false)).not.toBeNull();
    expect(forbiddenReason('@y/websocket-server', false)).not.toBeNull();
    expect(forbiddenReason('@revenant/kit/src/policies', false)).not.toBeNull();
    expect(forbiddenReason('@revenant/kit/chaos', false)).not.toBeNull();
    expect(forbiddenReason('@revenant/kit/chaos', true)).toBeNull();
    expect(forbiddenReason('@revenant/kit/spirit-meter.css', false)).toBeNull();
    expect(forbiddenReason('@revenant/kit', false)).toBeNull();
    expect(forbiddenReason('perfect-freehand', false)).toBeNull();
    expect(forbiddenReason('react', false)).toBeNull();
    expect(forbiddenReason('yjs-helpers', false)).toBeNull();
  });

  it('extracts static, type, re-export and dynamic specifiers', () => {
    const source = [
      "import * as Y from 'yjs';",
      "import type { Doc } from \"y-indexeddb\";",
      "export { x } from '@revenant/kit/chaos';",
      "import '@revenant/kit/spirit-meter.css';",
      "const m = await import('@y/websocket-server');",
    ].join('\n');
    expect(importSpecifiers(source)).toEqual([
      'yjs',
      'y-indexeddb',
      '@revenant/kit/chaos',
      '@revenant/kit/spirit-meter.css',
      '@y/websocket-server',
    ]);
  });

  it('no source file under apps/exquisite-corpse imports outside the kit surface', () => {
    const files = listFiles(appDir);
    expect(files.some((file) => file.endsWith('vite.config.ts'))).toBe(true);
    expect(files.some((file) => file.includes(`${join('e2e', 'env.ts')}`))).toBe(true);
    const violations = files.flatMap((file) => {
      // This file names forbidden specifiers as test data, not as imports.
      if (file === fileURLToPath(import.meta.url)) return [];
      const source = readFileSync(file, 'utf8');
      return importSpecifiers(source).flatMap((specifier) => {
        const reason = forbiddenReason(specifier, isTestFile(file));
        return reason === null ? [] : [`${relative(appDir, file)}: '${specifier}' ${reason}`];
      });
    });
    expect(violations).toEqual([]);
  });
});
