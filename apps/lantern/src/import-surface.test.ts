import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Requirement 1.6: Lantern reaches CRDT behaviour only through @revenant/kit.
// It never imports Yjs, y-indexeddb, y-websocket or @y/* directly, and of the
// kit's subpaths only the Spirit Meter stylesheet (and the chaos harness, in
// tests) is allowed.

const srcDir = fileURLToPath(new URL('.', import.meta.url));

const SPECIFIER =
  /(?:\bimport\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?|\bexport\s+(?:type\s+)?[^'"`;]*?\s+from\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full);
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
  if (/^(?:yjs|y-indexeddb|y-websocket)(?:\/|$)/.test(specifier)) {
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
    expect(forbiddenReason('@y/websocket-server', false)).not.toBeNull();
    expect(forbiddenReason('@revenant/kit/src/policies', false)).not.toBeNull();
    expect(forbiddenReason('@revenant/kit/chaos', false)).not.toBeNull();
    expect(forbiddenReason('@revenant/kit/chaos', true)).toBeNull();
    expect(forbiddenReason('@revenant/kit/spirit-meter.css', false)).toBeNull();
    expect(forbiddenReason('@revenant/kit', false)).toBeNull();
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

  it('no file under apps/lantern/src imports outside the kit surface', () => {
    const files = listFiles(srcDir);
    expect(files.length).toBeGreaterThan(0);
    const violations = files.flatMap((file) => {
      // This file names forbidden specifiers as test data, not as imports.
      if (file === fileURLToPath(import.meta.url)) return [];
      const source = readFileSync(file, 'utf8');
      return importSpecifiers(source).flatMap((specifier) => {
        const reason = forbiddenReason(specifier, isTestFile(file));
        return reason === null ? [] : [`${relative(srcDir, file)}: '${specifier}' ${reason}`];
      });
    });
    expect(violations).toEqual([]);
  });
});
