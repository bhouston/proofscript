import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import type { Argv } from 'yargs';
import type { ContractSummary, Options, Report, ReviewCase, Diagnostic } from '@rattlescript/core';

export function sourceOptions(parser: Argv, describe: string) {
  return parser.positional('files', { type: 'string', array: true, demandOption: true, describe }).options({
    float64: {
      type: 'boolean',
      conflicts: 'mixed',
      describe: 'Use float64 mode with the ES pack (the isolated default without array parameters)',
    },
    mixed: { type: 'boolean', describe: 'Use binary64 numbers with integer support (the module default)' },
    'safe-integer': {
      type: 'boolean',
      conflicts: ['mixed', 'float64'],
      describe: 'Use legacy safe-integer semantics for unannotated functions',
    },
    contracts: { type: 'string', requiresArg: true, describe: 'Load comma-separated contract packs, e.g. es,dom,node' },
    'approved-contracts': {
      type: 'string',
      requiresArg: true,
      describe: 'Allow only these comma-separated packs, including implicit es, or none',
    },
    'require-postconditions': {
      type: 'boolean',
      describe: 'Require an explicit ensures clause other than true on each value-returning function',
    },
    'require-certificates': {
      type: 'boolean',
      describe: 'Require checked linear certificates for unsatisfiability proofs',
    },
    'inline-calls': {
      type: 'boolean',
      describe: 'Expand direct calls to verified functions without a decreases clause',
    },
    'fail-fast': {
      type: 'boolean',
      describe: 'Stop checking a module at its first unsupported function instead of checking the rest',
    },
  } as const);
}

function packs(value: string) {
  const names = value.split(',');
  if (names.some((name) => !name || name.startsWith('-'))) throw new Error('Expected comma-separated contract names');
  return names;
}

export function verificationOptions(args: Awaited<ReturnType<typeof sourceOptions>['argv']>) {
  const summaries: ContractSummary[] = [];
  const options: Options = {
    requirePostconditions: args.requirePostconditions,
    onSummary: (summary) => summaries.push(summary),
    numericMode: args.safeInteger ? 'safe-integer' : args.mixed ? 'mixed' : args.float64 ? 'float64' : undefined,
    contracts: args.contracts === undefined ? [] : packs(args.contracts),
    approvedContracts:
      args.approvedContracts === undefined
        ? undefined
        : args.approvedContracts === 'none'
          ? []
          : packs(args.approvedContracts),
    requireCertificates: args.requireCertificates,
    inlineCalls: args.inlineCalls,
    failFast: args.failFast,
  };
  return { options, summaries };
}

const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's');

const model = (d: Diagnostic) =>
  (d.abstract ? 'Solver model (may be abstract)  ' : 'Counterexample  ') +
  Object.entries(d.counterexample!)
    .map(([key, value]) => key + ' = ' + value)
    .join(', ');

const style = (format: 'dim' | 'red', value: string) => styleText(format, value, { stream: process.stderr });

/** Quote the source line with a caret, or return nothing when it cannot be read. */
function codeFrame({ file, line, column }: Diagnostic) {
  let source: string | undefined;
  try {
    source = readFileSync(file, 'utf8').split(/\r\n|[\n\r\u2028\u2029]/)[line - 1];
  } catch {
    return;
  }
  if (!source?.trim()) return;
  // Show a window of a long line, without passing control characters to the terminal.
  const start = source.length > 160 ? Math.max(0, column - 80) : 0;
  const text = source.slice(start, start + 160).replace(/[^\P{Cc}\t]/gu, ' ');
  const indent = text.slice(0, column - 1 - start).replace(/[^\t]/g, ' ');
  const gutter = String(line);
  return (
    `${style('dim', `  ${gutter} |`)} ${text}\n` +
    `${style('dim', `  ${' '.repeat(gutter.length)} |`)} ${indent}${style('red', '^')}`
  );
}

const escapeData = (value: string) => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (value: string) => escapeData(value).replaceAll(':', '%3A').replaceAll(',', '%2C');

function annotation(d: Diagnostic) {
  // GitHub resolves paths from the repository root, which may not be the working directory.
  const file = relative(process.env.GITHUB_WORKSPACE || process.cwd(), resolve(d.file)).replaceAll('\\', '/');
  const message = d.message + (d.clause ? ` [${d.clause}]` : '') + (d.counterexample ? '\n' + model(d) : '');
  return `::error file=${escapeProperty(file)},line=${d.line},col=${d.column}::${escapeData(message)}`;
}

export function printReport(
  report: Report & { review?: ReviewCase[]; summaries?: ContractSummary[] },
  json = false,
  github = false,
) {
  const { review } = report;
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const [i, name] of report.verified.entries()) {
      console.log('✓ ' + name);
      const summary = report.summaries?.[i];
      if (!summary) continue;
      const { preconditions, postconditions, trivialPostconditions, returnRefinements } = summary;
      const trivial = trivialPostconditions ? ' (' + trivialPostconditions + ' literal true)' : '';
      console.log(
        '  ' +
          [
            count(preconditions, 'precondition'),
            count(postconditions, 'postcondition') + trivial,
            count(returnRefinements, 'return refinement'),
            'built-in checks passed',
            'number defaults to ' + summary.defaultNumber,
          ].join(', '),
      );
      if (summary.requiresPostcondition && postconditions === trivialPostconditions)
        console.log('  No functional guarantee from explicit postconditions');
    }
    if (review) {
      for (const item of review) {
        if (item.status === 'allowed' || item.status === 'inconclusive') {
          const detail = item.reason ?? (item.abstract ? 'difference may be abstract' : 'differs from implementation');
          console.log(`  ${item.name}: return ${item.replacement} — ${item.status} (${detail})`);
        }
      }
      console.log(`${review.length} alternative returns checked`);
    }
    for (const d of report.diagnostics) {
      console.error(
        `${relative(process.cwd(), d.file) || '.'}:${d.line}:${d.column}  ${d.message}${d.clause ? ' [' + d.clause + ']' : ''}`,
      );
      const frame = codeFrame(d);
      if (frame) console.error(frame);
      if (d.counterexample) console.error('  ' + model(d));
      if (github) console.log(annotation(d));
    }
    console.log(
      `${report.verified.length} verified, ${report.diagnostics.length} diagnostics` +
        (report.unchecked ? `, ${report.unchecked} not checked` : ''),
    );
  }
  if (report.diagnostics.length) process.exitCode = 1;
}
