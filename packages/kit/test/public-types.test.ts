// Public types guard: the only enforcement of Req 8.2, plus the export list
// (Req 8.1) and the compile-time write checks (Req 1.5, 1.6).
//
// 1. Emits declarations for src/index.ts in memory (removeComments, so comments
//    never count) and fails on any emit or declaration diagnostic.
// 2. Loads the emitted .d.ts files into a second, in-memory program and walks
//    every declaration reachable from the entry: each exported symbol, then
//    every symbol named inside a reached declaration, transitively. A reached
//    symbol declared in yjs / y-indexeddb / y-websocket (or their lib0 / y-protocols
//    internals), a module specifier naming one of them, or a `Y.` qualified name
//    fails the test. The walk is per declaration, not per file: the package's
//    `types` point at the source, so internal declarations that share a file
//    with public ones (DocEngine beside the handle types) are not public, but
//    they become public the moment a public declaration names them.
// 3. Compiles a small App snippet against the entry and asserts the wrong
//    value type and the `set` on a `counter` field are type errors.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const KIT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(KIT_DIR, 'src');
const ENTRY = join(SRC_DIR, 'index.ts');
/** Virtual output folder. Nothing is ever written there. */
const OUT_DIR = join(KIT_DIR, '.public-types-dts');
const ENTRY_DTS = join(OUT_DIR, 'index.d.ts');
const SNIPPET = join(KIT_DIR, 'test', '.public-types-snippet.ts');
const COMPILE_TIMEOUT = 120_000;

/** Every name @revenant/kit exports, runtime and type-only (design.md, "Public API"). */
const EXPECTED_EXPORTS = [
  // runtime
  'CounterRangeError',
  'InvalidStateSummaryError',
  'InvalidUpdateError',
  'PolicyOperationError',
  'SchemaError',
  'SpiritMeter',
  'UnknownFieldError',
  'closeDoc',
  'defineDoc',
  'f',
  'openDoc',
  'useDocValues',
  'useSyncStatus',
  // types
  'ClaimHandle',
  'ClaimResult',
  'Claimant',
  'CollectionHandle',
  'ConflictRecord',
  'ConnectionState',
  'CounterHandle',
  'DocDefinition',
  'FieldHandles',
  'FieldSpec',
  'FieldValues',
  'JsonValue',
  'KitErrorEvent',
  'LogEntry',
  'LogHandle',
  'LwwHandle',
  'MaxHandle',
  'MaxValue',
  'OpenOptions',
  'PolicyName',
  'RecordHandle',
  'RecordValues',
  'RevenantDoc',
  'SchemaInput',
  'SetHandle',
  'SetMember',
  'StorageFailure',
  'SyncStatus',
  'TextHandle',
  'UpdateChannel',
].sort();

const FORBIDDEN_LIBS = '(?:yjs|y-indexeddb|y-websocket|@y/websocket-server|y-protocols|lib0)';
/** A declaration file that belongs to one of the sync libraries. */
const FORBIDDEN_PATH = new RegExp(`[\\\\/]node_modules[\\\\/]${FORBIDDEN_LIBS.replace('/', '[\\\\/]')}[\\\\/]`);
/** A module specifier naming a sync library, e.g. `from 'yjs'` or `import("y-indexeddb")`. */
const FORBIDDEN_SPECIFIER = new RegExp(`['"]${FORBIDDEN_LIBS}(?:/[^'"]*)?['"]`);
/** A `Y.` qualified name. The look-behind skips `My.` and `x.Y.`. */
const Y_QUALIFIED = /(?<![\w$.])Y\.[A-Za-z_$]/;

function key(file: string): string {
  return resolve(file).toLowerCase();
}

function kitOptions(): ts.CompilerOptions {
  const configPath = join(KIT_DIR, 'tsconfig.json');
  const read = ts.readConfigFile(configPath, (p) => ts.sys.readFile(p));
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, KIT_DIR, undefined, configPath);
  if (parsed.errors.length > 0) {
    throw new Error(parsed.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'));
  }
  return parsed.options;
}

function describeDiagnostic(d: ts.Diagnostic): string {
  const where =
    d.file && d.start !== undefined
      ? `${d.file.fileName}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} `
      : '';
  return `${where}TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
}

/** A compiler host that serves `files` from memory and everything else from disk. */
function memoryHost(options: ts.CompilerOptions, files: ReadonlyMap<string, string>): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  const dirs = new Set<string>();
  for (const f of files.keys()) {
    for (let d = dirname(f); d !== dirname(d); d = dirname(d)) dirs.add(d);
  }
  const directoryExists = host.directoryExists?.bind(host);
  host.directoryExists = (d) => dirs.has(key(d)) || (directoryExists?.(d) ?? ts.sys.directoryExists(d));
  host.fileExists = (f) => files.has(key(f)) || fileExists.call(host, f);
  host.readFile = (f) => files.get(key(f)) ?? readFile.call(host, f);
  host.getSourceFile = (f, lang, onError, shouldCreate) => {
    const text = files.get(key(f));
    return text !== undefined
      ? ts.createSourceFile(f, text, lang, true)
      : getSourceFile.call(host, f, lang, onError, shouldCreate);
  };
  host.writeFile = () => {
    throw new Error('public-types guard must not write files');
  };
  return host;
}

interface Emitted {
  readonly files: Map<string, string>;
  readonly diagnostics: string[];
}

/** Emits the entry's declarations into memory. */
function emitDeclarations(): Emitted {
  const options: ts.CompilerOptions = {
    ...kitOptions(),
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    removeComments: true,
    rootDir: SRC_DIR,
    outDir: OUT_DIR,
  };
  const host = ts.createCompilerHost(options);
  const files = new Map<string, string>();
  const program = ts.createProgram({ rootNames: [ENTRY], options, host });
  const result = program.emit(
    undefined,
    (fileName, text) => {
      files.set(key(fileName), text);
    },
    undefined,
    true,
  );
  const diagnostics = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics]
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map(describeDiagnostic);
  return { files, diagnostics };
}

interface Walk {
  readonly exports: string[];
  /** Names of every reached declaration, for the sanity check. */
  readonly reachedNames: Set<string>;
  readonly violations: string[];
}

function declName(node: ts.Node): string | undefined {
  const name = (node as { name?: ts.Node }).name;
  return name !== undefined && ts.isIdentifier(name) ? name.text : undefined;
}

/** Walks every declaration reachable from the emitted entry. */
function walkPublicDeclarations(emitted: ReadonlyMap<string, string>): Walk {
  const options: ts.CompilerOptions = { ...kitOptions(), noEmit: true };
  const program = ts.createProgram({ rootNames: [ENTRY_DTS], options, host: memoryHost(options, emitted) });
  const checker = program.getTypeChecker();
  const entry = program.getSourceFile(ENTRY_DTS);
  if (entry === undefined) throw new Error(`no emitted entry at ${ENTRY_DTS}`);
  const moduleSymbol = checker.getSymbolAtLocation(entry);
  if (moduleSymbol === undefined) throw new Error('emitted entry is not a module');
  const exports = checker.getExportsOfModule(moduleSymbol).map((s) => s.name).sort();

  const visited = new Set<ts.Node>([entry]);
  const queue: ts.Node[] = [entry];
  const reachedNames = new Set<string>();
  const violations: string[] = [];
  const location = (n: ts.Node): string => {
    const sf = n.getSourceFile();
    return `${sf.fileName}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  };

  const reach = (decl: ts.Declaration, from: ts.Node): void => {
    const file = decl.getSourceFile().fileName;
    if (FORBIDDEN_PATH.test(file)) {
      violations.push(`${location(from)} names '${from.getText()}', declared in ${file}`);
      return;
    }
    if (!emitted.has(key(file)) || ts.isSourceFile(decl) || visited.has(decl)) return;
    visited.add(decl);
    queue.push(decl);
  };

  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) {
      let symbol = checker.getSymbolAtLocation(n);
      if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) {
        symbol = checker.getAliasedSymbol(symbol);
        // An alias that resolves nowhere would hide whatever it names.
        if ((symbol.declarations ?? []).length === 0) violations.push(`${location(n)} '${n.text}' does not resolve`);
      }
      for (const decl of symbol?.declarations ?? []) reach(decl, n);
    }
    ts.forEachChild(n, visit);
  };

  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    const name = declName(node);
    if (name !== undefined) reachedNames.add(name);
    const text = ts.isSourceFile(node) ? node.text : node.getText();
    if (FORBIDDEN_SPECIFIER.test(text)) violations.push(`${location(node)} names a sync library module`);
    if (Y_QUALIFIED.test(text)) violations.push(`${location(node)} uses a Y. qualified name`);
    visit(node);
  }
  return { exports, reachedNames, violations };
}

const SNIPPET_HEAD = [
  "import { defineDoc, f, openDoc } from '../src/index';",
  "const schema = defineDoc({ name: 'guard', fields: { title: f.lww(''), qty: f.counter(0) } });",
  "const doc = openDoc(schema, { roomId: 'guard-room' });",
  "doc.fields.title.set('fine');",
  'doc.fields.qty.increment(1);',
];
/** The two lines that must not compile, with the error each must give. */
const BAD_LINES = [
  { code: 'doc.fields.title.set(42);', ts: 2345 }, // number is not assignable to string (Req 1.5)
  { code: 'doc.fields.qty.set(1);', ts: 2339 }, // a counter handle has no `set` (Req 1.6)
];

let previousSnippet: ts.Program | undefined;

/** Compiles the snippet; returns its errors with 0-based lines. */
function compileSnippet(withExpectError: boolean): { line: number | undefined; code: number; text: string }[] {
  const lines = [...SNIPPET_HEAD];
  for (const bad of BAD_LINES) {
    if (withExpectError) lines.push('// @ts-expect-error');
    lines.push(bad.code);
  }
  lines.push('export {};');
  const options: ts.CompilerOptions = { ...kitOptions(), noEmit: true };
  const program = ts.createProgram({
    rootNames: [SNIPPET],
    options,
    host: memoryHost(options, new Map([[key(SNIPPET), lines.join('\n')]])),
    ...(previousSnippet ? { oldProgram: previousSnippet } : {}),
  });
  previousSnippet = program;
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map((d) => ({
      line: d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line : undefined,
      code: d.code,
      text: describeDiagnostic(d),
    }));
}

describe('public types guard', () => {
  let emitted: Emitted | undefined;
  const getEmitted = (): Emitted => (emitted ??= emitDeclarations());

  it(
    'emits the entry point declarations with no diagnostics',
    () => {
      const { files, diagnostics } = getEmitted();
      expect(diagnostics).toEqual([]);
      expect(files.has(key(ENTRY_DTS))).toBe(true);
    },
    COMPILE_TIMEOUT,
  );

  it(
    'exports exactly the public API and reaches no CRDT, storage or WebSocket type (Req 8.1, 8.2)',
    () => {
      const walk = walkPublicDeclarations(getEmitted().files);
      expect(walk.exports).toEqual(EXPECTED_EXPORTS);
      expect(walk.violations).toEqual([]);
      // The walk must actually follow re-exports and references, or it passes vacuously.
      for (const name of ['RevenantDoc', 'CollectionHandle', 'FieldHandles', 'HandleFor', 'UpdateChannel', 'SyncStatus']) {
        expect([...walk.reachedNames], name).toContain(name);
      }
    },
    COMPILE_TIMEOUT,
  );

  it(
    'rejects a wrong value type and `set` on a counter field at compile time (Req 1.5, 1.6)',
    () => {
      const errors = compileSnippet(false);
      const first = SNIPPET_HEAD.length;
      expect(
        errors.map((e) => ({ line: e.line, code: e.code })),
        errors.map((e) => e.text).join('\n'),
      ).toEqual(BAD_LINES.map((bad, i) => ({ line: first + i, code: bad.ts })));
      // With @ts-expect-error on each bad line: no errors, so no unused directive either.
      expect(compileSnippet(true).map((e) => e.text)).toEqual([]);
    },
    COMPILE_TIMEOUT,
  );
});
