import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { lower } from './frontend.js';
import { solve } from './engine.js';
import type { Diagnostic, Report } from './ir.js';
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

/** Check source without executing it or loading the project's build configuration. */
export async function verify(paths: string[]): Promise<Report> {
  const report: Report = { verified: [], diagnostics: [] };
  const files = [...new Set(paths.map((path) => resolve(path)))];
  if (!files.length) throw new Error('Provide at least one TypeScript or JavaScript file');
  const contracts = fileURLToPath(new URL('./index', import.meta.url));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { proofscript: [contracts] },
    strict: true,
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    lib: ['lib.es2022.d.ts'],
    moduleDetection: ts.ModuleDetectionKind.Force,
  });
  const checker = program.getTypeChecker();
  for (const group of groups(program, files)) {
    const sources: ts.SourceFile[] = [];
    for (const file of group) {
      const source = program.getSourceFile(file);
      const reject = (message: string) => report.diagnostics.push({ file, line: 1, column: 1, message });
      if (!source || !ts.sys.fileExists(file)) {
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
      const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      if (errors.length) {
        report.diagnostics.push(...errors.map(diagnostic));
        continue;
      }
      sources.push(source);
    }
    if (sources.length !== group.length) continue;
    const { functions, diagnostics } = lower(sources, checker);
    if (diagnostics.length) {
      report.diagnostics.push(...diagnostics);
      continue;
    }
    const checked = await solve(functions);
    report.verified.push(...checked.verified);
    report.diagnostics.push(...checked.diagnostics);
  }
  return report;
}
