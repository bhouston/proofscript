import { readFileSync } from 'node:fs';
import { inspectProperties, type PropertySuggester } from './properties.js';
export type { PropertyProposal, PropertySuggester, PropertySuggesterInput, PropertySuggestion } from './properties.js';
export { writeSpanSuggester } from './properties.js';
import { isDeepStrictEqual } from 'node:util';
import type { MethodFields } from './field-access.js';
import {
  declarationIndex,
  collectAssumptions,
  numericAssumptions,
  type Assumptions,
  type NumericAssumptions,
} from './assumptions.js';
import { ProofTape, type LinearProof } from './certificates.js';
export type { LinearProof, LinearProofStep, LinearProofGoal } from './certificates.js';
import { ProofPass } from './incremental.js';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import {
  ambientContracts,
  approvals,
  contractFiles,
  libraryMembers,
  loadLibraries,
  PackError,
  packForChecker,
  platformFile,
  unreadContracts,
} from './library.js';
import { aliasProblem, checkerOptions, platformPacks, redeclarations, resolveImports } from './project.js';
import { annotateDeclarations, libraryImports } from './library-imports.js';
import { declarationFile, implementationFile, javascriptFile, relativePath, typescriptFile } from './extensions.js';
import { lower, type Signature } from './frontend.js';
import type { Parsed } from './syntax.js';
import { nativeSources } from './proof-imports.js';
import { globalTypes, withNumericTypes } from './jsdoc-numeric.js';
import { annotate, ignoredTag } from './jsdoc.js';
import { guardExports } from './guards.js';
import { Inexpressible } from './contract-docs.js';
import { emit } from './emit.js';
import { methodReplay } from './method-replay.js';
import { regressionCase, replayPath } from './regression.js';
import { solve, type GoalEvidence, type ProofGoal } from './engine.js';
import { contractClass, hasContractTag } from './methods.js';
import { confusedLimit, limitName } from './contract-expression.js';
import { contractCalls, globalValues, ownCall } from './module-writes.js';
import { classesAsJavaScript } from './ts-classes.js';
import {
  noReplacement,
  fileSuppression,
  uncheckedFile,
  untrustedNames,
  untrustedStatements,
  type Untrusted,
} from './untrusted.js';
import type { ReviewCase } from './review.js';
import { declaredName, type Diagnostic, type Fn, type Location, type ProofDiagnostic, type Report } from './ir.js';
import { functionNames, moduleSpecifier } from './module-scope.js';
export type { GoalEvidence } from './engine.js';
export { verifyAsync, type AsyncOutcome, type AsyncReport, type AsyncOptions } from './async.js';
/** Proof inputs and successful solver queries for one verified function. */
export type Evidence = Assumptions & {
  /** Queries in verification order. Several paths can lead to the same source position. */
  goals: GoalEvidence[];
};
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
    message:
      error.code === 2304 && error.file?.text.startsWith('old', error.start)
        ? 'old() is available only in @ensures of class methods'
        : 'TS' + error.code + ' ' + ts.flattenDiagnosticMessageText(error.messageText, '\n'),
  };
}

// Count declarations in a rejected group, including arrows that lowering does
// not support. Nested functions and class methods have their own check paths.
function topLevelFunctions(source: ts.SourceFile): number {
  let count = 0;
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && node.body) count++;
    else if (ts.isVariableStatement(node))
      count += node.declarationList.declarations.filter(
        (d) => d.initializer && ts.isArrowFunction(d.initializer),
      ).length;
  }
  return count;
}

// Group roots sharing a relative dependency. Every implementation in the
// group is checked exactly once, including imports omitted from the CLI.
function groups(program: ts.Program, files: string[], aliased: (target: ts.SourceFile) => boolean): string[][] {
  const checker = program.getTypeChecker();
  const edges = new Map<string, Set<string>>();
  function visit(file: string) {
    file = resolve(file);
    if (edges.has(file)) return;
    const links = new Set<string>();
    edges.set(file, links);
    for (const node of program.getSourceFile(file)?.statements ?? []) {
      const specifier = moduleSpecifier(node);
      const target = specifier && checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
      if (!target) continue;
      if (!relativePath(specifier.text) && !aliased(target)) continue;
      const dependency = resolve(target.fileName);
      links.add(dependency);
      visit(dependency);
      edges.get(dependency)!.add(file);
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

/** One attempt to resolve a proof query, reported through Options.onQuery. */
export interface QueryTiming extends Location {
  /** Function under analysis. */
  functionName: string;
  /** Query number shared by attempts for the same goal. */
  goal: number;
  /** Whether the query tests feasibility or a proof obligation. */
  category: 'feasibility' | 'obligation';
  /** Description of the condition being checked. */
  message: string;
  /** Procedure used for this attempt. */
  strategy: 'boolean' | 'sample' | 'solver' | 'retry' | 'simplify';
  /** Deterministic limit in Z3 resource units. */
  resourceLimit: number;
  /** Z3 resource units used. Includes the work of other checks running in this process. */
  resources: number;
  /** Wall-clock limit in milliseconds, a backstop for a solver that hangs. */
  timeoutMs: number;
  /** Elapsed time in milliseconds. */
  elapsedMs: number;
  /** Result of this attempt, which may be followed by another strategy. */
  outcome: string;
}

/** Source clauses for a successful check. Counts are independent of solver queries and return paths. */
export interface ContractSummary extends Location, NumericAssumptions {
  /** Display name, qualified for isolated methods. */
  name: string;
  /** Explicit requires clauses, excluding parameter refinements. */
  preconditions: number;
  /** Explicit ensures clauses, including literal true. */
  postconditions: number;
  /** How many postconditions consist of literal true. */
  trivialPostconditions: number;
  /** Return type predicates checked separately from explicit clauses. */
  returnRefinements: number;
  /** Applicable built-in obligations passed. */
  safetyChecksPassed: true;
  /** Whether the strict policy applies to this declaration. */
  requiresPostcondition: boolean;
}

function contractSummary(signature: Signature, parsed: Parsed | undefined, name: string): ContractSummary {
  const { fn, returnsVoid } = signature;
  const loc = parsed?.original({ ...fn.loc, message: '' }) ?? fn.loc;
  const explicit = fn.ensures.filter((post) => !post.refinement);
  const tags = parsed?.isolatedTags?.get(fn.name.replace(/\$\$(?:uint|scan)$/, ''));
  // A construction check guarantees the class invariants.
  const guarantees = tags?.filter((t) => t.tagName.text === 'ensures' || t.tagName.text === 'invariant');
  return {
    file: loc.file,
    line: loc.line,
    column: loc.column,
    name,
    ...numericAssumptions(signature.policy),
    preconditions: tags?.filter((t) => t.tagName.text === 'requires').length ?? signature.preconditions,
    postconditions: guarantees?.length ?? explicit.length,
    trivialPostconditions: guarantees
      ? guarantees.filter((t) =>
          /^\s*(?:[\w$]+\s*:\s*)?(?:\(\s*)*true(?:\s*\))*\s*;?\s*$/.test(ts.getTextOfJSDocComment(t.comment) ?? ''),
        ).length
      : explicit.filter((post) => post.expr.kind === 'literal' && post.expr.value === true).length,
    returnRefinements: fn.ensures.length - explicit.length,
    safetyChecksPassed: true,
    requiresPostcondition: !fn.spec && !fn.lemma && !returnsVoid,
  };
}

/** Settings shared by verification and compilation. All options are optional. */
export interface Options {
  /**
   * Limit per main solver query in Z3 resource units. Defaults to 8000000, or 12000000 in isolated mode. It counts
   * solver steps, not time, so the same run in a new process always stops at the same point. Earlier checks in the
   * process and other Z3 versions can change the count.
   */
  queryResourceLimit?: number;
  /**
   * Wall-clock limit per solver attempt in milliseconds. Defaults to 60000. This is a backstop for a solver that
   * hangs. A low value makes the result depend on the machine, so use `queryResourceLimit` to limit work.
   */
  queryTimeoutMs?: number;
  /** Optional solver attempt telemetry, including unsuccessful probes. */
  onQuery?: (timing: QueryTiming) => void;
  /** Receive clause counts for each verified declaration, including reused proofs. */
  onSummary?: (summary: ContractSummary) => void;
  /** Require an explicit ensures clause other than literal true on every executable value-returning function. */
  requirePostconditions?: boolean;
  /** Require checked linear certificates for all unsatisfiability proofs. */
  requireCertificates?: boolean;
  /**
   * Options that choose declarations and resolve imports, as for `ts.createProgram`. {@link loadProject} reads them
   * from a tsconfig.json. `lib` and `types` also choose the bundled contracts. Checking is always strict.
   */
  compilerOptions?: ts.CompilerOptions;
  /** Trust only these contracts: `es`, `dom`, `node`, the name of a package or the path of a .d.ts file. An empty list trusts none. */
  approvedContracts?: string[];
  /**
   * Plain `number` defaults to binary64. Ordinary modules use `mixed` by default. Isolated checks use `float64`,
   * except for top-level functions with readonly array parameters or results, which use `mixed`.
   */
  numericMode?: 'safe-integer' | 'float64' | 'mixed';
  /** Expand direct calls to verified functions without a decreases measure. */
  inlineCalls?: boolean;
  /** Verify only JSDoc annotated JavaScript functions and instance methods. */
  isolated?: boolean;
  /**
   * Stop checking a module group at the first unsupported function or declaration.
   * By default other functions are still checked; the report fails either way.
   */
  failFast?: boolean;
}

/**
 * Check source files without executing them or reading project build settings.
 *
 * @param paths - One or more JavaScript, TypeScript or .rts paths, relative to the working directory or absolute.
 * @param config - Numeric policy, contract packs and verification scope.
 * @returns Verified names and diagnostics. Inspect `diagnostics` even when the promise resolves.
 * @throws Error for invalid configuration, including an empty file list.
 * @example
 * ```ts
 * import { verify } from '@rattlescript/core';
 *
 * const report = await verify(['examples/discount.js']);
 * for (const issue of report.diagnostics) {
 *   console.error(issue.file, issue.line, issue.message);
 * }
 * ```
 */
export async function verify(paths: string[], config: Options = {}): Promise<Report> {
  const { verified, diagnostics, unchecked } = await analyze(paths, false, config);
  return { verified, diagnostics, ...(unchecked && { unchecked }) };
}

/** Result of {@link verifyWithAssumptions}. */
export interface AssumptionReport extends Report {
  /** Proof inputs for each successfully verified function. */
  assumptions: Assumptions[];
}

/**
 * List the inputs to each successful proof, including transitive dependencies.
 *
 * @param paths - Source files accepted by {@link verify}.
 * @param config - Verification settings.
 * @returns The verification report and an `assumptions` array. Trusted declarations
 * describe what the verifier assumed about external code, not a check of that code.
 */
export async function verifyWithAssumptions(paths: string[], config: Options = {}): Promise<AssumptionReport> {
  const assumptions: Assumptions[] = [];
  const { verified, diagnostics, unchecked } = await analyze(paths, false, config, { assumptions });
  return { verified, diagnostics, ...(unchecked && { unchecked }), assumptions };
}

/** Result of {@link verifyWithEvidence}. */
export interface EvidenceReport extends Report {
  /** Successful proofs with their inputs and ordered goals. */
  evidence: Evidence[];
}

/**
 * Inspect individual proof obligations and the assumptions used to discharge them.
 *
 * @param paths - Source files accepted by {@link verify}.
 * @param config - Set `requireCertificates` to require independent checks of unsatisfiable linear queries.
 * @returns The verification report and an `evidence` array for successful functions.
 * Each entry contains the proof inputs and ordered {@link GoalEvidence} records.
 * @example
 * ```ts
 * import { verifyWithEvidence } from '@rattlescript/core';
 *
 * const report = await verifyWithEvidence(['examples/discount.js']);
 * for (const proof of report.evidence) {
 *   console.log(proof.name, proof.goals.map(goal => goal.method));
 * }
 * ```
 */
export async function verifyWithEvidence(paths: string[], config: Options = {}): Promise<EvidenceReport> {
  const evidence: Evidence[] = [];
  const { verified, diagnostics, unchecked } = await analyze(paths, false, config, { evidence });
  return { verified, diagnostics, ...(unchecked && { unchecked }), evidence };
}

/** Verification results with optional replay evidence. */
export interface LinearProofReport extends Report {
  /** Complete recording, absent when verification fails. */
  proof?: LinearProof;
}

/** Record exact integer weights for each branch. Publish only complete proofs. */
export async function generateLinearProof(paths: string[], config: Options = {}): Promise<LinearProofReport> {
  const tape = new ProofTape();
  const { verified, diagnostics, unchecked } = await analyze(
    paths,
    false,
    { ...config, requireCertificates: true },
    { tape },
  );
  return {
    verified,
    diagnostics,
    ...(unchecked && { unchecked }),
    proof: diagnostics.length ? undefined : tape.recording,
  };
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
  const { verified, diagnostics, unchecked } = await analyze(
    paths,
    false,
    { ...config, requireCertificates: true },
    { tape },
  );
  if (diagnostics.length) return { verified: [], diagnostics, ...(unchecked && { unchecked }) };
  if (tape.remaining) return invalid('Stale proof contains unused steps');
  return { verified, diagnostics, ...(unchecked && { unchecked }) };
}

/** Result of checking a project with {@link createVerificationSession}. */
export interface SessionReport extends Report {
  /** Number of functions submitted for fresh verification. */
  checked: number;
  /** Number of successful proofs carried over from the previous call. */
  reused: number;
  /** Declaration files that the check read, without those of the platform. */
  declarations: string[];
}

/**
 * Create an in-memory verifier for repeated checks of one project.
 *
 * @returns A session whose `verify` method tracks how many functions were checked
 * or reused from the previous completed call. Pass all root files on every call.
 * @example
 * ```ts
 * import { createVerificationSession } from '@rattlescript/core';
 *
 * const session = createVerificationSession();
 * const files = ['examples/discount.js'];
 * await session.verify(files);
 * const { checked, reused } = await session.verify(files);
 * ```
 */
export function createVerificationSession() {
  let previous: { options: Options; proofs: ProofPass['next'] } | undefined;
  return {
    /**
     * Check the current sources and retain successful proofs for the next call.
     * @param paths - Complete set of project roots.
     * @param config - Changing verification settings invalidates cached proofs.
     * @returns A report with counts of freshly checked and reused proofs.
     */
    async verify(paths: string[], config: Options = {}): Promise<SessionReport> {
      // Capture the settings before the first await, including the pack list.
      const options: Options = {
        queryResourceLimit: config.queryResourceLimit,
        queryTimeoutMs: config.queryTimeoutMs,
        numericMode: config.numericMode,
        isolated: config.isolated,
        inlineCalls: config.inlineCalls,
        requireCertificates: config.requireCertificates,
        failFast: config.failFast,
        requirePostconditions: config.requirePostconditions,
        compilerOptions: { ...config.compilerOptions },
        approvedContracts: config.approvedContracts?.slice(),
      };
      const pass = new ProofPass(
        previous && isDeepStrictEqual(options, previous.options) ? previous.proofs : undefined,
      );
      const { verified, diagnostics, unchecked } = await analyze(
        paths,
        false,
        { ...options, onQuery: config.onQuery, onSummary: config.onSummary },
        { pass },
      );
      previous = { options, proofs: pass.next };
      const { reused, checked, declarations } = pass;
      return { verified, diagnostics, ...(unchecked && { unchecked }), reused, checked, declarations };
    },
  };
}

/** Result of {@link reviewContracts}. */
export interface ReviewReport extends Report {
  /** One outcome per candidate replacement tried. */
  review: ReviewCase[];
}

/**
 * Look for alternative return values that satisfy the same guarantees.
 *
 * @param paths - Source files accepted by {@link verify}.
 * @param config - Verification settings.
 * @returns The verification report and a `review` array of {@link ReviewCase} results.
 * An allowed replacement can reveal a missing guarantee. The candidate set is finite.
 */
export async function reviewContracts(paths: string[], config: Options = {}): Promise<ReviewReport> {
  const review: ReviewCase[] = [];
  const { verified, diagnostics, unchecked } = await analyze(paths, false, config, { review });
  return { verified, diagnostics, ...(unchecked && { unchecked }), review };
}

/** Result of {@link verifyWithTests}. */
export interface TestGenerationReport extends Report {
  /** Source of a Node test module, or undefined when no diagnostic can be replayed. */
  tests: string | undefined;
  /** Counts and explanations for the diagnostics considered for replay. */
  generation: {
    /** Number of generated test cases. */
    generated: number;
    /** Number of diagnostics without a generated test. */
    skipped: number;
    /** One entry for each skipped diagnostic. */
    reasons: {
      /** Zero-based index in the diagnostics array. */
      diagnostic: number;
      /** Reason code, such as `abstract-model` or `native-module`. */
      reason: string;
    }[];
  };
}

/**
 * Turn replayable postcondition failures into source code for Node’s test runner.
 *
 * @param paths - Source files to verify.
 * @param testFile - Intended path of the generated module, used to compute relative imports.
 * @param config - Verification settings.
 * @returns The report, a `tests` string when cases are available, and `generation`
 * counts and skip reasons. Each reason references a zero-based diagnostic index.
 * This function neither writes files nor runs the generated tests.
 */
export async function verifyWithTests(
  paths: string[],
  testFile: string,
  config: Options = {},
): Promise<TestGenerationReport> {
  const cases: string[] = [];
  const reasons: { diagnostic: number; reason: string }[] = [];
  const { verified, diagnostics, unchecked } = await analyze(paths, false, config, {
    tests: { file: testFile, cases, reasons },
  });
  const tests = cases.length
    ? "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\n" + cases.join('\n')
    : undefined;
  return {
    verified,
    diagnostics,
    ...(unchecked && { unchecked }),
    tests,
    generation: { generated: cases.length, skipped: reasons.length, reasons },
  };
}

/** One native module emitted by {@link compile}. */
export type Output = {
  /** Source basename without the .rts extension. */
  name: string;
  /** Executable ES module source. */
  javascript: string;
  /** TypeScript declaration file contents. */
  declarations: string;
  /** Checked exports that scan a complete array, in function.parameter form. */
  arrayScans?: string[];
};

/** Verification options for building native modules. */
export interface CompileOptions extends Options {
  /** Emit runtime checks for exported arguments and preconditions. Defaults to false. */
  checkedExports?: boolean;
}

/** Result of compiling all requested modules together. */
export interface CompileReport extends Report {
  /** One output per requested module, or an empty array on failure. */
  outputs: Output[];
}

/**
 * Verify native modules and compile the requested roots in memory.
 *
 * @param paths - One or more .rts files with distinct output basenames.
 * @param config - Verification settings and optional runtime argument checks.
 * @returns The verification report and compiled outputs. Any diagnostic leaves the output list empty.
 * @throws Error for invalid configuration, non-native inputs or colliding output names.
 * @example
 * ```ts
 * import { compile } from '@rattlescript/core';
 *
 * const report = await compile(['examples/native/discount.rts'], { checkedExports: true });
 * for (const output of report.outputs) {
 *   console.log(output.name, output.javascript, output.declarations);
 * }
 * ```
 */
export async function compile(paths: string[], config: CompileOptions = {}): Promise<CompileReport> {
  const sources = paths.filter((file) => !declarationFile.test(file));
  if (sources.some((file) => !file.endsWith('.rts'))) throw new Error('Build expects .rts source files');
  if (new Set(sources.map((path) => basename(path).toLowerCase())).size !== sources.length)
    throw new Error('Duplicate output file names');
  return analyze(paths, true, config);
}

/** Options for {@link suggestProperties}. */
export interface SuggestPropertiesOptions {
  /**
   * Rules that propose candidate contracts for each top-level function and class method.
   * Defaults to `[writeSpanSuggester]`. A supplied list replaces the default, so include
   * `writeSpanSuggester` to keep it.
   */
  suggesters?: readonly PropertySuggester[];
}

/**
 * Review JSDoc candidates independently under the existing binary64 contract.
 *
 * @example
 * ```ts
 * import { suggestProperties, writeSpanSuggester, type PropertySuggester } from '@rattlescript/core';
 *
 * const nonnegative: PropertySuggester = ({ name, params, numeric }) =>
 *   name === 'abs' && numeric && params.length === 1
 *     ? [{ property: 'Number.isNaN(result) || result >= 0', domain: 'Every binary64 input' }]
 *     : [];
 * const suggestions = await suggestProperties('math.js', { suggesters: [nonnegative, writeSpanSuggester] });
 * ```
 */
export async function suggestProperties(path: string, options: SuggestPropertiesOptions = {}) {
  const file = resolve(path);
  if (!javascriptFile.test(file)) throw new Error('Property suggestions require JavaScript');
  return inspectProperties(
    file,
    readFileSync(file, 'utf8'),
    (source) => analyze([file], false, { isolated: true, numericMode: 'float64' }, { source, kinds: true }),
    options.suggesters,
  );
}

async function analyze(
  paths: string[],
  build: boolean,
  config: CompileOptions,
  {
    tape,
    source: proposal,
    kinds,
    tests,
    pass,
    review,
    assumptions,
    evidence,
  }: {
    tape?: ProofTape;
    source?: string;
    // Keep the kind of each solver failure in the report.
    kinds?: boolean;
    evidence?: Evidence[];
    assumptions?: Assumptions[];
    tests?: { file: string; cases: string[]; reasons: { diagnostic: number; reason: string }[] };
    pass?: ProofPass;
    review?: ReviewCase[];
  } = {},
  // Set for the pass that checks the classes of an ordinary run with the
  // isolated method checker. It maps generated .js paths to rewritten TypeScript classes.
  classes?: Map<string, { text: string }>,
  // The global values of that run, whose declaration files this pass leaves out.
  outer?: readonly ts.Identifier[],
  // The classes of each file that no proof may rely on.
  distrusted?: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<CompileReport> {
  for (const name of ['queryResourceLimit', 'queryTimeoutMs'] as const) {
    const limit = config[name];
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 2147483647))
      throw new Error('Expected ' + name + ' in the range 1 to 2147483647');
  }
  const mode = config.numericMode ?? (config.isolated ? 'float64' : 'mixed');
  if (mode !== 'safe-integer' && mode !== 'float64' && mode !== 'mixed') throw new Error('Invalid numeric mode');
  const float64 = mode === 'float64';
  const report: Report = { verified: [], diagnostics: [] };
  const inputs = [...new Set(paths.map((path) => resolve(path)))];
  const roots = inputs.filter((path) => !declarationFile.test(path));
  const ambient = inputs.filter((path) => declarationFile.test(path));
  if (config.isolated && (build || roots.some((file) => !javascriptFile.test(file))))
    throw new Error('Isolated verification requires JavaScript inputs');
  if (!roots.length) throw new Error('Provide at least one source file');
  const { files, native } = nativeSources(roots, report.diagnostics);
  const options = checkerOptions(config.compilerOptions, config.isolated);
  const approved = config.approvedContracts && approvals(config.approvedContracts);
  const bundled = platformPacks(config.compilerOptions).flatMap(contractFiles);
  // The contracts of project declaration files, by path.
  const projectPacks = new Map<string, ts.SourceFile>();
  const projectDeclarations = new Set(ambient.flatMap(contractFiles));
  const globals = [...(outer ?? [])];
  // Functions that contracts call by name. Native clauses read only `implies` that way.
  const calls = new Set(native.size ? ['implies'] : []);
  const readDeclarations = (path: string) => {
    const text = ts.sys.readFile(path);
    const source = text ? ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true) : undefined;
    const unread = source && unreadContracts(source);
    if (unread)
      report.diagnostics.push({
        file: path,
        line: source.getLineAndCharacterOfPosition(unread.getStart()).line + 1,
        column: 1,
        message:
          'Nothing reads the contracts in this block. Write them on a global interface or on a function of an ambient module',
      });
    if (text === undefined && ambient.includes(path))
      report.diagnostics.push({ file: path, line: 1, column: 1, message: 'Cannot read input file' });
    // An isolated program leaves these files out.
    if (source && config.isolated) globals.push(...globalValues(source));
    return source && ambientContracts(source);
  };
  for (const path of projectDeclarations) {
    const pack = readDeclarations(path);
    if (pack) projectPacks.set(path, pack);
  }
  // An unapproved pack is not loaded, so no proof can depend on it.
  const trusted = (path: string) => !approved || approved.has(path);
  const definitions = [...bundled.filter(trusted), ...projectPacks.keys()];
  // Types described by a pack, which an isolated projection must not confuse
  // with a type of the same name in the checked file.
  let packNames: Set<string> | undefined;
  const packTypes = () =>
    (packNames ??= new Set(
      definitions.flatMap((path) =>
        ts
          .createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.ES2022)
          .statements.flatMap((s) =>
            'name' in s && ts.isIdentifier(s.name as ts.Node) ? [(s.name as ts.Identifier).text] : [],
          ),
      ),
    ));
  const host = ts.createCompilerHost(options, true);
  resolveImports(host, options, native);
  host.fileExists = (path) => {
    const file = resolve(path);
    return native.has(file) || !!classes?.has(file) || ts.sys.fileExists(file);
  };
  const read = host.getSourceFile.bind(host);
  // TypeScript's own library, read before the packs because they add to it.
  const libraryFiles = new Map<string, ts.SourceFile | undefined>();
  let declared: ReturnType<typeof libraryMembers> | undefined;
  const readLibrary = (name: string) => {
    const path = resolve(host.getDefaultLibLocation!(), name);
    if (!libraryFiles.has(path)) libraryFiles.set(path, read(path, ts.ScriptTarget.ES2022));
    return libraryFiles.get(path);
  };
  const originals = new Map<string, string>();
  const targets = new Map<Diagnostic, Fn[]>();
  const usage = (assumptions || evidence || pass) && config.isolated ? new Map<string, MethodFields>() : undefined;
  const packSources = new Map<string, ts.SourceFile>();
  // Project classes from the original source before inserting function contracts.
  const classFiles = new Map<string, ts.SourceFile>();
  const annotations = new Map<string, Parsed>();
  const annotationErrors = new Map<string, Diagnostic>();
  // Hidden type errors, by their position in the original file.
  const suppressions = new Map<string, Diagnostic[]>();
  const rejectedSources = new Map<string, ts.SourceFile>();
  const parsedSource = (file: string) => native.get(resolve(file)) ?? annotations.get(resolve(file));
  host.getSourceFile = (path, version, ...args) => {
    // Syntax does not depend on the target of the project.
    const format = { ...(version as ts.CreateSourceFileOptions), languageVersion: ts.ScriptTarget.ES2022 };
    // TypeScript normalizes Windows paths to forward slashes. The roots and
    // virtual-source maps use node:path, so use one spelling at this boundary.
    path = resolve(path);
    if (libraryFiles.has(path)) return libraryFiles.get(path);
    let parsed = native.get(path);
    if (!parsed) {
      const generated = classes?.get(path)?.text;
      const original =
        generated === undefined
          ? read(path, format, ...args)
          : ts.createSourceFile(path, generated, format, true, ts.ScriptKind.JS);
      if (original && definitions.includes(path)) {
        if (projectPacks.has(path)) return annotateDeclarations(packForChecker(original), format);
        packSources.set(path, original);
        return packForChecker(original, (declared ??= libraryMembers(options, readLibrary)));
      }
      if (!config.isolated && original && implementationFile(path) && original.statements.some(contractClass))
        classFiles.set(path, original);
      if (original?.isDeclarationFile && !platformFile(original)) return annotateDeclarations(original, format);
      if (!original || original.isDeclarationFile || !implementationFile(path)) return original;
      if (config.isolated && !javascriptFile.test(path)) return original;
      if (tests && config.isolated) originals.set(path, original.text);
      for (const { name } of contractCalls(original, !!config.isolated)) calls.add(name);
      const fields: MethodFields | undefined = usage && new Map();
      // An isolated program has no other code of the file, so read the comments here.
      const untrusted = config.isolated && !distrusted ? untrustedNames(original) : undefined;
      let annotated = annotate(
        path,
        proposal !== undefined && path === roots[0] ? proposal : original.text,
        classes ? 'classes' : config.isolated,
        float64,
        fields,
        packTypes(),
        false,
        distrusted?.get(path) ?? (untrusted && new Set(untrusted.keys())),
      );
      if (untrusted?.size) {
        const checked = [...untrusted.values()].filter(({ node }) => hasContractTag(node));
        const problems = uncheckedFile(original) < 0 ? checked.map((u) => u.problem) : [fileSuppression(original)];
        if (!annotated || 'message' in annotated) annotated = problems.shift() ?? annotated;
        suppressions.set(path, problems);
      }
      if (fields && (fields.size || fields.permissions || fields.dependencies)) usage?.set(path, fields);
      if (!annotated) return javascriptFile.test(path) ? withNumericTypes(original, format) : original;
      if ('message' in annotated) {
        annotationErrors.set(path, annotated);
        if (config.isolated) {
          rejectedSources.set(path, original);
          return ts.createSourceFile(path, '', format, true);
        }
        return javascriptFile.test(path) ? withNumericTypes(original, format) : original;
      }
      for (const name of annotated.dependencyCalls ?? []) calls.add(name);
      annotations.set(path, annotated);
      parsed = annotated;
    }
    // A comment copied into a projection must not hide an error there.
    const text = config.isolated ? parsed.text.replace(/@ts-(?=ignore|nocheck|expect-error)/g, '@ts_') : parsed.text;
    const ast = ts.createSourceFile(path, text, format, true);
    const source = javascriptFile.test(path) ? withNumericTypes(ast, format) : ast;
    parsed.bind(source);
    return source;
  };
  const program = ts.createProgram(
    // A missing file has its own message below.
    [...files, ...definitions, ...(config.isolated ? [] : ambient)].filter(host.fileExists),
    options,
    host,
  );
  // Bind declarations before reading JSDoc contract tags.
  const checker = program.getTypeChecker();
  if (!config.isolated)
    globals.push(
      ...program
        .getSourceFiles()
        .filter((file) => !platformFile(file))
        .flatMap(globalValues),
    );
  const taken = globals.filter(({ text }) => limitName.test(text) || calls.has(text));
  const overloads = new Set<ts.Declaration>();
  const problems = [...redeclarations(program, bundled, projectPacks.size > 0, overloads), ...taken].map(
    (node): Diagnostic => {
      const file = node.getSourceFile();
      const { line, character } = file.getLineAndCharacterOfPosition(node.getStart());
      const message = ts.isSourceFile(node)
        ? 'The no-default-lib reference is unsupported'
        : ts.isIdentifier(node)
          ? (limitName.test(node.text) ? confusedLimit : ownCall)(node.text)
          : noReplacement;
      return { file: file.fileName, line: line + 1, column: character + 1, message };
    },
  );
  if (!problems.length)
    for (const error of [
      ...program.getOptionsDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...ambient
        .flatMap((path) => program.getSourceFile(path) ?? [])
        .flatMap((source) => program.getSyntacticDiagnostics(source)),
    ])
      problems.push({
        ...diagnostic(error),
        ...(!error.file && options.configFilePath && { file: options.configFilePath as string }),
      });
  const untrusted: Untrusted = config.isolated ? new Map() : untrustedStatements(program, overloads);
  // An augmentation changes the types of other files, so every proof may depend on it.
  for (const [node, distrust] of untrusted)
    if (
      ts.isModuleDeclaration(node) &&
      (ts.isStringLiteral(node.name) || node.flags & ts.NodeFlags.GlobalAugmentation) &&
      !node.getSourceFile().isDeclarationFile
    )
      problems.push(distrust(node.name.getText()));
  // The types that every check relies on are wrong, so nothing can be checked.
  if (problems.length) return { ...report, diagnostics: [...report.diagnostics, ...problems], outputs: [] };
  const declarations = definitions.flatMap((path) => packSources.get(path) ?? []);
  const libs = loadLibraries(declarations);
  for (const [path, pack] of projectPacks) {
    const reject = (line: number, message: string) => report.diagnostics.push({ file: path, line, column: 1, message });
    if (!trusted(path)) {
      reject(1, 'Unapproved contract pack');
      continue;
    }
    try {
      for (const [name, lib] of loadLibraries([pack], libs)) libs.set(name, lib);
      declarations.push(pack);
    } catch (e) {
      if (!(e instanceof PackError)) throw e;
      reject(e.line, e.reason);
    }
  }
  // A file that only a reference comment or `types` names is not part of the project.
  const external = (source: ts.SourceFile) =>
    program.isSourceFileFromExternalLibrary(source) || /[\\/]node_modules[\\/]/.test(source.fileName);
  for (const source of classes ? [] : program.getSourceFiles()) {
    const path = resolve(source.fileName);
    if (!source.isDeclarationFile || platformFile(source) || external(source)) continue;
    if (path === globalTypes || bundled.includes(path) || projectDeclarations.has(path)) continue;
    if (readDeclarations(path))
      report.diagnostics.push({
        file: path,
        line: 1,
        column: 1,
        message: 'This file has contracts but is not part of the check. Name it, or include it in tsconfig.json',
      });
  }
  if (pass && !classes)
    pass.declarations = program
      .getSourceFiles()
      .filter(
        (source) => source.isDeclarationFile && !platformFile(source) && !bundled.includes(resolve(source.fileName)),
      )
      .map((source) => source.fileName);
  const trustedIndex = (assumptions || evidence) && declarationIndex(declarations);
  const implementation = (source: ts.SourceFile) =>
    !source.isDeclarationFile &&
    !program.isSourceFileFromExternalLibrary(source) &&
    !/[\\/]annotations\.ts$/.test(source.fileName);
  const compiled = new Map<string, { functions: Fn[]; signatures: Map<string, Signature> }>();
  const checkedGroups = groups(program, files, implementation);
  const names = functionNames(
    checkedGroups.flat().flatMap((file) => program.getSourceFile(file) ?? []),
    // The path of the file that the user wrote.
    (file) => (native.has(resolve(file)) || classes?.has(resolve(file)) ? file.replace(/\.[jt]s$/, '') : file),
  );
  const library = libraryImports(program, options, host, checkedGroups.flat(), approved);
  for (const group of checkedGroups) {
    const skipped = () => {
      const count = group.reduce((sum, file) => {
        const source = rejectedSources.get(file) ?? program.getSourceFile(file);
        return sum + (source ? topLevelFunctions(source) : 0);
      }, 0);
      if (count) report.unchecked = (report.unchecked ?? 0) + count;
    };
    const sources: ts.SourceFile[] = [];
    for (const file of group) {
      const source = program.getSourceFile(file);
      const reject = (message: string) => report.diagnostics.push({ file, line: 1, column: 1, message });
      if (!source || (!native.has(file) && !classes?.has(file) && !ts.sys.fileExists(file))) {
        reject(
          ts.sys.directoryExists(file)
            ? `This is a directory. Pass files instead, for example ${join(relative(process.cwd(), file), '*.js')}`
            : 'Cannot read input file',
        );
        continue;
      }
      if (!implementationFile(file) || source.isDeclarationFile) {
        reject('Expected a TypeScript or JavaScript implementation file');
        continue;
      }
      if (uncheckedFile(source) >= 0) {
        report.diagnostics.push(fileSuppression(source));
        continue;
      }
      const ambiguous = source.statements.flatMap((node) => {
        const specifier = moduleSpecifier(node);
        if (!specifier) return [];
        const target = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
        if (relativePath(specifier.text) || !target || !implementation(target)) return [];
        const message = aliasProblem(specifier, source, target.fileName, options, host);
        const { line, character } = source.getLineAndCharacterOfPosition(specifier.getStart());
        return message ? [{ file, line: line + 1, column: character + 1, message }] : [];
      });
      if (ambiguous.length) {
        report.diagnostics.push(...ambiguous);
        continue;
      }
      if (native.has(file)) {
        const rts = file.slice(0, -3);
        const text = ts.sys.readFile(rts) ?? '';
        const tag = /@(?:requires|ensures|decreases|invariant)\b/;
        const ignored = [...text.matchAll(/\/\*\*[\s\S]*?\*\//g)].find((m) => tag.test(m[0]));
        if (ignored) {
          const before = text.slice(0, ignored.index + ignored[0].search(tag));
          report.diagnostics.push({
            file: rts,
            line: before.split('\n').length,
            column: before.length - before.lastIndexOf('\n'),
            message:
              'JSDoc contract tags are not checked in .rts files. Write requires, ensures and decreases clauses before the body',
          });
          continue;
        }
        const dropped = ignoredTag(source);
        if (dropped) {
          const { line, character } = source.getLineAndCharacterOfPosition(dropped.offset);
          report.diagnostics.push({ file, line: line + 1, column: character + 1, message: dropped.message });
          continue;
        }
      }
      const annotationError = annotationErrors.get(file);
      if (annotationError) report.diagnostics.push(annotationError);
      const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      report.diagnostics.push(...errors.map(diagnostic));
      if (annotationError || errors.length) continue;
      sources.push(source);
    }
    if (sources.length !== group.length) {
      skipped();
      continue;
    }
    const {
      functions,
      diagnostics,
      signatures,
      unsupported,
      skipped: components,
    } = lower(
      sources,
      checker,
      libs,
      float64,
      mode === 'mixed' || (config.isolated && config.numericMode === undefined ? 'arrays' : false),
      names,
      config.isolated,
      library,
      untrusted,
    );
    report.diagnostics.push(...diagnostics);
    if (diagnostics.length && (config.failFast || !functions.length)) {
      skipped();
      continue;
    }
    if (components) report.unchecked = (report.unchecked ?? 0) + components;
    if (pass && usage)
      for (const fn of functions) {
        const effects = usage.get(resolve(fn.loc.file));
        if (effects)
          fn.effectKey = JSON.stringify([
            effects.get(declaredName(fn.name)),
            effects.permissions?.get(declaredName(fn.name)),
            effects.dependencies?.get(declaredName(fn.name)),
          ]);
      }
    const goals = evidence && new Map<string, ProofGoal[]>();
    const display = (name: string) => {
      if (!config.isolated) return name;
      const method = declaredName(name);
      return method.replace(/\$\$(?:uint|scan)$/, '').replaceAll('$', '.') + name.slice(method.length);
    };
    const summarize = (fn: Fn) =>
      contractSummary(signatures.get(fn.name)!, parsedSource(fn.loc.file), display(fn.name));
    const policy = (fn: Fn) => {
      const summary = summarize(fn);
      if (summary.requiresPostcondition && summary.postconditions === summary.trivialPostconditions)
        return 'Expected an explicit postcondition other than true for ' + summary.name;
    };
    const checked = await solve(functions, config, {
      pass,
      review,
      evidence: goals,
      tape,
      policy: config.requirePostconditions ? policy : undefined,
      unsupported,
    });
    if (build)
      for (const file of group)
        compiled.set(file, { functions: functions.filter((fn) => resolve(fn.loc.file) === file), signatures });
    report.verified.push(...checked.verified.map(display));
    for (const name of checked.verified) config.onSummary?.(summarize(signatures.get(name)!.fn));
    if (trustedIndex) {
      for (const item of collectAssumptions(
        checked.verified,
        signatures,
        libs,
        trustedIndex,
        !!config.isolated,
        usage,
      )) {
        const parsed = parsedSource(item.file);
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
          goals: goals!.get(item.name)!.map(({ kind, ...goal }) => {
            const source = parsedSource(goal.file);
            if (!source) return goal;
            const { file, line, column, clause } = source.original({ ...goal, kind, message: goal.violation });
            return { ...goal, file, line, column, ...(clause && { clause }) };
          }),
        });
      }
    }
    report.diagnostics.push(...checked.diagnostics);
    if (tests) for (const d of checked.diagnostics) targets.set(d, functions);
  }
  report.diagnostics = report.diagnostics.map((d, index) => {
    const file = isAbsolute(d.file) ? resolve(d.file) : d.file;
    const mapped: ProofDiagnostic = parsedSource(file)?.original({ ...d, file }) ?? { ...d, file };
    const { kind } = mapped;
    if (!kinds) delete mapped.kind;
    if (!tests) return mapped;
    const skip = (reason: string) => tests.reasons.push({ diagnostic: index, reason });
    const functions = targets.get(d);
    if (native.has(file)) skip('native-module');
    else if (!functions || kind !== 'postcondition' || !mapped.counterexample) skip('not-postcondition');
    else if (mapped.abstract) skip('abstract-model');
    else if (config.isolated) {
      // Mutation checks are assertions in the projection. Replay needs the
      // original method, mapped property names and the failing JSDoc tag.
      const specifier = replayPath(tests.file, d.file);
      const code = specifier && methodReplay(originals.get(file)!, mapped, specifier, tests.cases.length);
      if (code) tests.cases.push(code);
      else skip('unsupported-isolated-method');
    } else {
      const replay = regressionCase(tests.file, program.getSourceFile(d.file)!, functions, d, tests.cases.length);
      if (replay.reason !== undefined) skip(replay.reason);
      else tests.cases.push(replay.code);
    }
    return mapped;
  });
  for (const d of [...suppressions.values()].flat()) {
    tests?.reasons.push({ diagnostic: report.diagnostics.length, reason: 'not-postcondition' });
    report.diagnostics.push(d);
  }
  if (review) {
    for (const item of review) {
      if (native.has(resolve(item.file))) item.file = resolve(item.file).slice(0, -3);
    }
  }
  // Classes with contracts run through the isolated method checker. The
  // ordinary pass skips them, so their methods are reported only here.
  const generated = new Map<string, { text: string; origin: (offset: number) => number; file: string }>();
  const classRoots: string[] = [];
  const leftOut = new Map<string, Set<string>>();
  for (const [file, source] of classFiles) {
    const names = new Set<string>();
    const checked = program.getSourceFile(file)!;
    for (const node of checked.statements) {
      const distrust = ts.isClassDeclaration(node) && node.name && untrusted.get(node);
      if (!distrust) continue;
      names.add(node.name!.text);
      if (contractClass(node) && uncheckedFile(checked) < 0) report.diagnostics.push(distrust(node.name!.text));
    }
    if (source.statements.filter(contractClass).every((cls) => names.has(cls.name?.text ?? ''))) continue;
    leftOut.set(typescriptFile.test(file) ? file + '.js' : file, names);
    if (!typescriptFile.test(file)) {
      classRoots.push(file);
      continue;
    }
    if (classFiles.has(file + '.js')) throw new Error('Reserved compiler path already exists: ' + file + '.js');
    let rewritten;
    try {
      rewritten = classesAsJavaScript(source, program.getSourceFile(file)!, checker);
    } catch (e) {
      report.diagnostics.push({ file, line: 1, column: 1, message: (e as Error).message });
      continue;
    }
    if ('unsupported' in rewritten) {
      const { line, character } = source.getLineAndCharacterOfPosition(rewritten.unsupported.getStart());
      const message = 'Optional members and parameter properties are unsupported in checked classes';
      report.diagnostics.push({ file, line: line + 1, column: character + 1, message });
      continue;
    }
    generated.set(file + '.js', { ...rewritten, file });
    classRoots.push(file + '.js');
  }
  if (classRoots.length) {
    const replay = tests && { ...tests, reasons: [] as typeof tests.reasons };
    const before = { assumptions: assumptions?.length ?? 0, evidence: evidence?.length ?? 0 };
    const methods = await analyze(
      classRoots,
      false,
      { ...config, isolated: true, numericMode: config.numericMode === 'safe-integer' ? 'safe-integer' : 'float64' },
      { tape, tests: replay, pass, review, assumptions, evidence },
      generated,
      globals,
      leftOut,
    );
    // Report positions in the TypeScript source, not the generated JavaScript.
    const lines = new Map<string, ts.SourceFile>();
    const locate = <T extends Location>(loc: T): T => {
      const entry = generated.get(resolve(loc.file));
      if (!entry) return loc;
      let text = lines.get(loc.file);
      if (!text) lines.set(loc.file, (text = ts.createSourceFile(loc.file, entry.text, ts.ScriptTarget.ES2022)));
      const offset = text.getPositionOfLineAndCharacter(loc.line - 1, loc.column - 1);
      const position = classFiles.get(entry.file)!.getLineAndCharacterOfPosition(entry.origin(offset));
      return { ...loc, file: entry.file, line: position.line + 1, column: position.character + 1 };
    };
    methods.diagnostics = methods.diagnostics.map(locate);
    if (assumptions)
      assumptions.splice(before.assumptions, Infinity, ...assumptions.slice(before.assumptions).map(locate));
    if (evidence)
      evidence.splice(
        before.evidence,
        Infinity,
        ...evidence.slice(before.evidence).map((item) => ({ ...locate(item), goals: item.goals.map(locate) })),
      );
    for (const { diagnostic: index, reason } of replay?.reasons ?? [])
      tests!.reasons.push({ diagnostic: index + report.diagnostics.length, reason });
    report.verified.push(...methods.verified);
    report.diagnostics.push(...methods.diagnostics);
    if (methods.unchecked) report.unchecked = (report.unchecked ?? 0) + methods.unchecked;
  }
  // Explain a failure at a type that an unapproved pack describes.
  if (!classes)
    for (const path of bundled.filter((name) => !trusted(name))) {
      const names = [...ts.sys.readFile(path)!.matchAll(/^interface (\w+)/gm)].map(([, name]) => name);
      if (!names.length) continue;
      const described = new RegExp('\\b(?:' + names.join('|') + ')\\b');
      const line = (d: Diagnostic) => ts.sys.readFile(d.file)?.split(/\r\n|[\n\r]/)[d.line - 1] ?? '';
      if (report.diagnostics.some((d) => described.test(d.message + '\n' + line(d))))
        report.diagnostics.push({ file: path, line: 1, column: 1, message: 'Unapproved contract pack' });
    }
  const outputs: Output[] = [];
  if (build && !report.diagnostics.length) {
    for (const path of files) {
      const source = program.getSourceFile(path)!;
      const parsed = native.get(path)!;
      const { functions, signatures } = compiled.get(path)!;
      const policy = (fn: ts.FunctionDeclaration) => signatures.get(names.get(fn)!)!.policy;
      let output: Output;
      try {
        output = { name: basename(path, '.rts.ts'), ...emit(source, checker, { parsed, functions, policy }) };
      } catch (e) {
        if (!(e instanceof Inexpressible)) throw e;
        report.diagnostics.push(parsed.original({ ...e.loc, message: e.message }));
        continue;
      }
      if (config.checkedExports) {
        const result = guardExports(output.javascript, functions, parsed);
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
export { TypedStore, TypedView, type ViewFormat } from './typed-view.js';
