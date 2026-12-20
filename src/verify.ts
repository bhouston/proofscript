import { readFileSync } from 'node:fs';
import { inspectProperties } from './properties.js';
export type { PropertySuggestion } from './properties.js';
import { isDeepStrictEqual } from 'node:util';
import type { MethodFields } from './field-access.js';
import { declarationIndex, collectAssumptions, type Assumptions } from './assumptions.js';
import { ProofTape } from './certificates.js';
export type { LinearProof } from './certificates.js';
import { ProofPass } from './incremental.js';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { contractPath, loadLibraries } from './library.js';
import { lower } from './frontend.js';
import type { Parsed } from './syntax.js';
import { nativeSources } from './proof-imports.js';
import { annotate } from './jsdoc.js';
import { guardExports } from './guards.js';
import { emit } from './emit.js';
import { methodReplay } from './method-replay.js';
import { regressionCase, replayPath } from './regression.js';
import { solve, type GoalEvidence } from './engine.js';
import type { ReviewCase } from './review.js';
import type { Diagnostic, Fn, Report } from './ir.js';
export type { GoalEvidence } from './engine.js';
export { verifyAsync, type AsyncOutcome, type AsyncReport, type AsyncOptions } from './async.js';
export type Evidence = Assumptions & { goals: GoalEvidence[] };
export type { Assumptions } from './assumptions.js';
export type { ReviewCase } from './review.js';
export { verifyCleanup } from './cleanup.js';
export type { Diagnostic, Report } from './ir.js';

function diagnostic(error: ts.Diagnostic): Diagnostic {
  const position = error.file?.getLineAndCharacterOfPosition(error.start ?? 0);
  return {
    file: error.file?.fileName ?? '<program>',
    line: (position?.line ?? 0) + 1,
    column: (position?.character ?? 0) + 1,
    message: 'TS' + error.code + ' ' + ts.flattenDiagnosticMessageText(error.messageText, '\n'),
  };
}

// Group roots sharing a relative dependency. Every implementation in the
// group is checked exactly once, including imports omitted from the CLI.
function groups(program: ts.Program, files: string[]): string[][] {
  const checker = program.getTypeChecker();
  const edges = new Map<string, Set<string>>();
  function visit(file: string) {
    if (edges.has(file)) return;
    const links = new Set<string>();
    edges.set(file, links);
    for (const node of program.getSourceFile(file)?.statements ?? []) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
      if (!/^\.\.?\//.test(node.moduleSpecifier.text)) continue;
      const target = checker.getSymbolAtLocation(node.moduleSpecifier)?.declarations?.find(ts.isSourceFile);
      if (!target) continue;
      links.add(target.fileName);
      visit(target.fileName);
      edges.get(target.fileName)!.add(file);
    }
  }
  for (const file of files) visit(file);
  const components: string[][] = [];
  for (const root of edges.keys()) {
    const component = new Set([root]);
    for (const file of component) {
      for (const link of edges.get(file)!) component.add(link);
      edges.delete(file);
    }
    components.push([...component]);
  }
  return components;
}

export interface QueryTiming {
  file: string;
  line: number;
  column: number;
  functionName: string;
  goal: number;
  category: 'feasibility' | 'obligation';
  message: string;
  strategy: 'boolean' | 'sample' | 'solver' | 'retry';
  timeoutMs: number;
  elapsedMs: number;
  outcome: string;
}
export interface Options {
  /** Optional solver attempt telemetry, including unsuccessful probes. */
  onQuery?: (timing: QueryTiming) => void;
  /** Require checked linear certificates for all unsatisfiability proofs. */
  requireCertificates?: boolean;
  contracts?: string[];
  /** Allow only these resolved pack paths, including implicit packs. */
  approvedContracts?: string[];
  /** Default numeric policy. Explicit numeric types enable mixed checking locally. */
  numericMode?: 'safe-integer' | 'float64' | 'mixed';
  /** Expand direct calls to verified functions without a decreases measure. */
  inlineCalls?: boolean;
  /** Verify only JSDoc annotated JavaScript functions and instance methods. */
  isolated?: boolean;
}

/** Check source without executing it or loading the project's build configuration. */
export async function verify(paths: string[], config: Options = {}): Promise<Report> {
  const { verified, diagnostics } = await analyze(paths, false, config);
  return { verified, diagnostics };
}

/** List proof inputs for each verified function, including its dependencies. */
export async function verifyWithAssumptions(paths: string[], config: Options = {}) {
  const assumptions: Assumptions[] = [];
  const { verified, diagnostics } = await analyze(paths, false, config, { assumptions });
  return { verified, diagnostics, assumptions };
}

/** Report each successful proof query with its function's transitive proof inputs. */
export async function verifyWithEvidence(paths: string[], config: Options = {}) {
  const evidence: Evidence[] = [];
  const { verified, diagnostics } = await analyze(paths, false, config, { evidence });
  return { verified, diagnostics, evidence };
}

/** Record exact integer weights for each branch. Publish only complete proofs. */
export async function generateLinearProof(paths: string[], config: Options = {}) {
  const tape = new ProofTape();
  const { verified, diagnostics } = await analyze(paths, false, { ...config, requireCertificates: true }, { tape });
  return { verified, diagnostics, proof: diagnostics.length ? undefined : tape.recording };
}

/** Rebuild the current obligations and validate each serialized step in order. */
export async function replayLinearProof(paths: string[], input: unknown, config: Options = {}): Promise<Report> {
  const invalid = (message: string): Report => ({
    verified: [],
    diagnostics: [{ file: paths[0] ?? '<proof>', line: 1, column: 1, message }],
  });
  if (
    !input ||
    typeof input !== 'object' ||
    !('format' in input) ||
    input.format !== 'rattlescript-linear-v1' ||
    !('steps' in input) ||
    !Array.isArray(input.steps)
  )
    return invalid('Unsupported linear proof format');
  const tape = new ProofTape({ format: input.format, steps: input.steps });
  const { verified, diagnostics } = await analyze(paths, false, { ...config, requireCertificates: true }, { tape });
  if (diagnostics.length) return { verified: [], diagnostics };
  if (tape.remaining) return invalid('Stale proof contains unused steps');
  return { verified, diagnostics };
}

/** Reuse successful proofs from the previous completed edit in this session. */
export function createVerificationSession() {
  let previous: { options: Options; proofs: ProofPass['next'] } | undefined;
  return {
    async verify(paths: string[], config: Options = {}) {
      // Capture the settings before the first await, including the pack list.
      const options: Options = {
        numericMode: config.numericMode,
        isolated: config.isolated,
        inlineCalls: config.inlineCalls,
        requireCertificates: config.requireCertificates,
        contracts: config.contracts?.slice(),
        approvedContracts: config.approvedContracts?.slice(),
      };
      const pass = new ProofPass(
        previous && isDeepStrictEqual(options, previous.options) ? previous.proofs : undefined,
      );
      const { verified, diagnostics } = await analyze(paths, false, { ...options, onQuery: config.onQuery }, { pass });
      previous = { options, proofs: pass.next };
      return { verified, diagnostics, reused: pass.reused, checked: pass.checked };
    },
  };
}

/** Review successful contracts without changing normal verification results. */
export async function reviewContracts(paths: string[], config: Options = {}) {
  const review: ReviewCase[] = [];
  const { verified, diagnostics } = await analyze(paths, false, config, { review });
  return { verified, diagnostics, review };
}

/** Return a node:test module relative to testFile, without writing or running it. */
export async function verifyWithTests(paths: string[], testFile: string, config: Options = {}) {
  const cases: string[] = [];
  const reasons: { diagnostic: number; reason: string }[] = [];
  const { verified, diagnostics } = await analyze(paths, false, config, { tests: { file: testFile, cases, reasons } });
  const tests = cases.length
    ? "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\n" + cases.join('\n')
    : undefined;
  return { verified, diagnostics, tests, generation: { generated: cases.length, skipped: reasons.length, reasons } };
}

export type Output = ReturnType<typeof emit> & { name: string; arrayScans?: string[] };

/** Build standalone native modules in memory. Emit nothing if any input fails. */
export async function compile(paths: string[], config: Options & { checkedExports?: boolean } = {}) {
  if (paths.some((file) => !file.endsWith('.rts'))) throw new Error('Build expects .rts source files');
  if (new Set(paths.map((path) => basename(path).toLowerCase())).size !== paths.length)
    throw new Error('Duplicate output file names');
  return analyze(paths, true, config);
}

/** Review JSDoc candidates independently under the existing binary64 contract. */
export async function suggestProperties(path: string) {
  const file = resolve(path);
  if (!file.endsWith('.js')) throw new Error('Property suggestions require JavaScript');
  return inspectProperties(file, readFileSync(file, 'utf8'), (source) =>
    analyze([file], false, { isolated: true, numericMode: 'float64' }, { source }),
  );
}

async function analyze(
  paths: string[],
  build: boolean,
  config: Options & { checkedExports?: boolean },
  {
    tape,
    source: proposal,
    tests,
    pass,
    review,
    assumptions,
    evidence,
  }: {
    tape?: ProofTape;
    source?: string;
    evidence?: Evidence[];
    assumptions?: Assumptions[];
    tests?: { file: string; cases: string[]; reasons: { diagnostic: number; reason: string }[] };
    pass?: ProofPass;
    review?: ReviewCase[];
  } = {},
): Promise<Report & { outputs: Output[] }> {
  const mode = config.numericMode ?? 'safe-integer';
  if (mode !== 'safe-integer' && mode !== 'float64' && mode !== 'mixed') throw new Error('Invalid numeric mode');
  const float64 = mode === 'float64';
  const report: Report = { verified: [], diagnostics: [] };
  const roots = [...new Set(paths.map((path) => resolve(path)))];
  if (config.isolated && (build || roots.some((file) => !file.endsWith('.js'))))
    throw new Error('Isolated verification requires JavaScript inputs');
  if (!roots.length) throw new Error('Provide at least one source file');
  const { files, native } = nativeSources(roots, report.diagnostics);
  const contracts = fileURLToPath(new URL('./index', import.meta.url));
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { rattlescript: [contracts] },
    strict: true,
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    lib: ['lib.es2022.d.ts'],
    moduleDetection: ts.ModuleDetectionKind.Force,
  };
  const host = ts.createCompilerHost(options);
  host.fileExists = (path) => native.has(path) || ts.sys.fileExists(path);
  const read = host.getSourceFile.bind(host);
  const originals = new Map<string, string>();
  const targets = new Map<Diagnostic, Fn[]>();
  const usage = (assumptions || evidence || pass) && config.isolated ? new Map<string, MethodFields>() : undefined;
  const js = new Map<string, Parsed>();
  const jsErrors = new Map<string, Diagnostic>();
  host.getSourceFile = (path, ...args) => {
    let parsed = native.get(path);
    if (!parsed) {
      const original = read(path, ...args);
      if (!original || !path.endsWith('.js')) return original;
      if (tests && config.isolated) originals.set(path, original.text);
      const fields: MethodFields | undefined = usage && new Map();
      const annotated = annotate(
        path,
        proposal !== undefined && path === roots[0] ? proposal : original.text,
        config.isolated,
        float64,
        fields,
      );
      if (fields && (fields.size || fields.permissions || fields.dependencies)) usage?.set(path, fields);
      if (!annotated) return original;
      if ('message' in annotated) {
        jsErrors.set(path, annotated);
        if (config.isolated) return ts.createSourceFile(path, '', ts.ScriptTarget.ES2022, true);
        return original;
      }
      js.set(path, annotated);
      parsed = annotated;
    }
    const source = ts.createSourceFile(path, parsed.text, ts.ScriptTarget.ES2022, true);
    parsed.bind(source);
    return source;
  };
  const packs = config.contracts ?? [];
  const definitions = [...new Set((float64 ? ['es', ...packs] : packs).map(contractPath))];
  if (config.approvedContracts !== undefined) {
    const approved = new Set(config.approvedContracts.map(contractPath));
    for (const file of definitions) {
      if (!approved.has(file))
        report.diagnostics.push({ file, line: 1, column: 1, message: 'Unapproved contract pack' });
    }
    if (report.diagnostics.length) return { ...report, outputs: [] };
  }
  const program = ts.createProgram([...files, ...definitions], options, host);
  // Bind declarations before reading JSDoc contract tags.
  const checker = program.getTypeChecker();
  const declarations = definitions.map((path) => {
    const source = program.getSourceFile(path);
    if (!source) throw new Error('Cannot read contract pack ' + path);
    const problem = program.getSyntacticDiagnostics(source)[0];
    if (problem) throw new Error(path + ' ' + diagnostic(problem).message);
    return source;
  });
  const libs = loadLibraries(declarations);
  const trustedIndex = (assumptions || evidence) && declarationIndex(declarations);
  const guarded = new Map<string, Fn[]>();
  for (const group of groups(program, files)) {
    const sources: ts.SourceFile[] = [];
    for (const file of group) {
      const source = program.getSourceFile(file);
      const reject = (message: string) => report.diagnostics.push({ file, line: 1, column: 1, message });
      if (!source || (!native.has(file) && !ts.sys.fileExists(file))) {
        reject('Cannot read input file');
        continue;
      }
      if (!/\.[jt]s$/.test(file) || source.isDeclarationFile) {
        reject('Expected a .ts or .js implementation file');
        continue;
      }
      if (/@ts-(?:ignore|nocheck|expect-error)/i.test(source.text)) {
        reject('TypeScript diagnostic suppressions are unsupported');
        continue;
      }
      const annotationError = jsErrors.get(file);
      if (annotationError) {
        report.diagnostics.push(annotationError);
        continue;
      }
      const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      if (errors.length) {
        report.diagnostics.push(...errors.map(diagnostic));
        continue;
      }
      sources.push(source);
    }
    if (sources.length !== group.length) continue;
    const { functions, diagnostics, signatures } = lower(sources, checker, libs, float64, mode === 'mixed');
    if (diagnostics.length) {
      report.diagnostics.push(...diagnostics);
      continue;
    }
    if (pass && usage)
      for (const fn of functions) {
        const effects = usage.get(fn.loc.file);
        if (effects)
          fn.effectKey = JSON.stringify([
            effects.get(fn.name),
            effects.permissions?.get(fn.name),
            effects.dependencies?.get(fn.name),
          ]);
      }
    const goals = evidence && new Map<string, GoalEvidence[]>();
    const checked = await solve(functions, config, { pass, review, evidence: goals, tape });
    if (build && config.checkedExports) for (const file of group) guarded.set(file, functions);
    const display = (name: string) =>
      config.isolated ? name.replace(/\$\$(?:uint|scan)$/, '').replaceAll('$', '.') : name;
    report.verified.push(...checked.verified.map(display));
    if (trustedIndex) {
      for (const item of collectAssumptions(
        checked.verified,
        signatures,
        libs,
        trustedIndex,
        !!config.isolated,
        usage,
      )) {
        const parsed = native.get(item.file) ?? js.get(item.file);
        const loc = parsed?.original({ ...item, message: '' }) ?? item;
        const inputs = {
          ...item,
          file: loc.file,
          line: loc.line,
          column: loc.column,
          name: display(item.name),
          callees: item.callees.map(display),
        };
        assumptions?.push(inputs);
        evidence?.push({
          ...inputs,
          goals: goals!.get(item.name)!.map((goal) => {
            const source = native.get(goal.file) ?? js.get(goal.file);
            if (!source) return goal;
            const { file, line, column, clause } = source.original({ ...goal, message: goal.violation });
            return { ...goal, file, line, column, ...(clause && { clause }) };
          }),
        });
      }
    }
    report.diagnostics.push(...checked.diagnostics);
    if (tests) for (const d of checked.diagnostics) targets.set(d, functions);
  }
  report.diagnostics = report.diagnostics.map((d, index) => {
    const mapped = (native.get(d.file) ?? js.get(d.file))?.original(d) ?? d;
    if (!tests) return mapped;
    const skip = (reason: string) => tests.reasons.push({ diagnostic: index, reason });
    const functions = targets.get(d);
    if (native.has(d.file)) skip('native-module');
    else if (!functions || mapped.message !== 'Postcondition failed') skip('not-postcondition');
    else if (mapped.abstract) skip('abstract-model');
    else if (!mapped.counterexample) skip('missing-model');
    else if (config.isolated) {
      // Mutation checks are assertions in the projection. Replay needs the
      // original method, mapped property names and the failing JSDoc tag.
      const specifier = replayPath(tests.file, d.file);
      const code = specifier && methodReplay(originals.get(d.file)!, mapped, specifier, tests.cases.length);
      if (code) tests.cases.push(code);
      else skip('unsupported-isolated-method');
    } else {
      const replay = regressionCase(tests.file, program.getSourceFile(d.file)!, functions, d, tests.cases.length);
      if (replay.reason !== undefined) skip(replay.reason);
      else tests.cases.push(replay.code);
    }
    return mapped;
  });
  if (review) {
    for (const item of review) {
      if (native.has(item.file)) item.file = item.file.slice(0, -3);
    }
  }
  const outputs: Output[] = [];
  if (build && !report.diagnostics.length) {
    for (const path of files) {
      const source = program.getSourceFile(path)!;
      const output: Output = { name: basename(path, '.rts.ts'), ...emit(source, checker) };
      const functions = guarded.get(path);
      if (functions) {
        const result = guardExports(output.javascript, functions, native.get(path)!);
        output.javascript = result.javascript;
        output.arrayScans = result.scans;
        report.diagnostics.push(...result.diagnostics);
      }
      outputs.push(output);
    }
  }
  return { ...report, outputs: report.diagnostics.length ? [] : outputs };
}

export {
  verifyBounds,
  type BoundContract,
  type BoundResult,
  type Binary64Domain,
  type Binary64Range,
  type NumericHazard,
} from './bounds.js';
export { verifyComponentStore, type ComponentLayout } from './component-store.js';
export { TypedStore, TypedView, type ViewFormat } from './typed-view.js';
