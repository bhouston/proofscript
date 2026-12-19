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

/** Verify each file as an independent module, without executing the input. */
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
  for (const file of files) {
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
    const { functions, diagnostics } = lower(source, checker);
    if (diagnostics.length) {
      report.diagnostics.push(...diagnostics);
      continue;
    }
    if (!functions.length) {
      reject('No functions to verify');
      continue;
    }
    const checked = await solve(functions);
    report.verified.push(...checked.verified);
    report.diagnostics.push(...checked.diagnostics);
  }
  return report;
}
