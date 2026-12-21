import { relative } from 'node:path';
import type { Argv } from 'yargs';
import type { ContractSummary, Options, Report, ReviewCase } from '@rattlescript/core';

export function sourceOptions(parser: Argv, describe: string) {
  return parser.positional('files', { type: 'string', array: true, demandOption: true, describe }).options({
    float64: {
      type: 'boolean',
      conflicts: 'mixed',
      describe: 'Use float64 mode with the ES pack (the isolated default)',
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

export function printReport(report: Report & { review?: ReviewCase[]; summaries?: ContractSummary[] }, json = false) {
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
        `${relative(process.cwd(), d.file)}:${d.line}:${d.column}  ${d.message}${d.clause ? ' [' + d.clause + ']' : ''}`,
      );
      if (d.counterexample) {
        console.error(
          (d.abstract ? '  Solver model (may be abstract)  ' : '  Counterexample  ') +
            Object.entries(d.counterexample)
              .map(([key, value]) => key + ' = ' + value)
              .join(', '),
        );
      }
    }
    console.log(
      `${report.verified.length} verified, ${report.diagnostics.length} diagnostics` +
        (report.unchecked ? `, ${report.unchecked} not checked` : ''),
    );
  }
  if (report.diagnostics.length) process.exitCode = 1;
}
