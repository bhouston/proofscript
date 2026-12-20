import { relative } from 'node:path';
import type { Argv } from 'yargs';
import type { Options, Report, ReviewCase } from '@rattlescript/core';

export function sourceOptions(parser: Argv, describe: string) {
  return parser.positional('files', { type: 'string', array: true, demandOption: true, describe }).options({
    float64: {
      type: 'boolean',
      conflicts: 'mixed',
      describe: 'Treat numbers as IEEE 754 doubles instead of safe integers',
    },
    mixed: { type: 'boolean', describe: 'Use mixed integer and floating-point arithmetic' },
    contracts: { type: 'string', requiresArg: true, describe: 'Load comma-separated contract packs, e.g. es,dom,node' },
    'approved-contracts': {
      type: 'string',
      requiresArg: true,
      describe: 'Allow only these comma-separated packs, including implicit es, or none',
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

export function verificationOptions(args: Awaited<ReturnType<typeof sourceOptions>['argv']>): Options {
  return {
    numericMode: args.mixed ? 'mixed' : args.float64 ? 'float64' : 'safe-integer',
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
}

export function printReport(report: Report & { review?: ReviewCase[] }, json = false) {
  const { review } = report;
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const name of report.verified) console.log('✓ ' + name);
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
    console.log(`${report.verified.length} verified, ${report.diagnostics.length} diagnostics`);
  }
  if (report.diagnostics.length) process.exitCode = 1;
}
