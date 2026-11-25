// Compile-time schema checks (Req 1.2, applied to Record Fields per Req 1.9).
// Each bad-*.doc.ts fixture holds exactly one invalid Field declaration and is
// excluded from the kit tsconfig. This test compiles each fixture alone with the
// kit's compiler options and asserts that TypeScript reports an error on the
// line marked `// @expect-error-here`, which is the offending Field declaration.
// The good-schema.doc.ts control must compile cleanly, so the test cannot pass
// just because every compile fails.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const KIT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(KIT_DIR, 'test', 'fixtures');
const MARKER = '// @expect-error-here';
const COMPILE_TIMEOUT = 60_000;

function kitCompilerOptions(): ts.CompilerOptions {
  const configPath = join(KIT_DIR, 'tsconfig.json');
  const read = ts.readConfigFile(configPath, (p) => ts.sys.readFile(p));
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, KIT_DIR, undefined, configPath);
  if (parsed.errors.length > 0) {
    throw new Error(parsed.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'));
  }
  return { ...parsed.options, noEmit: true };
}

const options = kitCompilerOptions();
let previous: ts.Program | undefined;

interface Located {
  readonly file: string | undefined;
  readonly line: number | undefined;
  readonly code: number;
  readonly message: string;
}

/** Compiles one file alone and returns its error diagnostics with 0-based lines. */
function compile(file: string): Located[] {
  const program = ts.createProgram({ rootNames: [file], options, ...(previous ? { oldProgram: previous } : {}) });
  previous = program;
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map((d) => ({
      file: d.file?.fileName,
      line: d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line : undefined,
      code: d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    }));
}

/** 0-based line of the single marker comment in a fixture. */
function markedLine(file: string): number {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const hits = lines.flatMap((l, i) => (l.includes(MARKER) ? [i] : []));
  expect(hits, `${file} must contain exactly one ${MARKER} marker`).toHaveLength(1);
  return hits[0] as number;
}

function samePath(a: string | undefined, b: string): boolean {
  return a !== undefined && resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

describe('schema type checks', () => {
  it(
    'compiles the valid control schema with zero errors',
    () => {
      const diagnostics = compile(join(FIXTURES, 'good-schema.doc.ts'));
      expect(diagnostics).toEqual([]);
    },
    COMPILE_TIMEOUT,
  );

  it.each([
    ['bad-missing-policy.doc.ts', 'a root Field with no policy'],
    ['bad-unknown-policy.doc.ts', 'a collection Field with an unknown policy'],
    ['bad-two-policies.doc.ts', "a root Field whose policy is 'lww' | 'counter'"],
  ])(
    '%s reports an error at the Field declaration (%s)',
    (name) => {
      const file = join(FIXTURES, name);
      const line = markedLine(file);
      const diagnostics = compile(file);
      expect(diagnostics.length).toBeGreaterThan(0);
      const atField = diagnostics.filter((d) => samePath(d.file, file) && d.line === line);
      expect(atField, JSON.stringify(diagnostics, null, 2)).not.toEqual([]);
    },
    COMPILE_TIMEOUT,
  );
});
