#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { relative, join } from 'node:path';
import {
  compile,
  verifyWithAssumptions,
  verifyWithEvidence,
  reviewContracts,
  verify as verifySources,
  verifyWithTests,
  type Options,
} from './verify.js';

const usage =
  'Usage: proofscript check [--assumptions|--evidence|--review] [--isolated] [--json] [--float64|--mixed] [--contracts names] [--approved-contracts names|none] [--require-certificates] [--inline-calls] <file.pts|file.ts|file.js> ...\n       proofscript build [--checked-exports] [--outDir dir] [--float64|--mixed] [--contracts names] [--approved-contracts names|none] [--require-certificates] [--inline-calls] <file.pts> ...';
const [command, ...args] = process.argv.slice(2);
const build = command === 'build';
const checkedExports = build && args.includes('--checked-exports');
if (checkedExports) args.splice(args.indexOf('--checked-exports'), 1);
const testIndex = args.indexOf('--gen-tests');
const testFile = testIndex < 0 ? undefined : args.splice(testIndex, 2)[1];
const reviewIndex = args.indexOf('--review');
if (reviewIndex >= 0) args.splice(reviewIndex, 1);
const verify = testFile
  ? (paths: string[], options: Options) => verifyWithTests(paths, testFile, options)
  : reviewIndex >= 0
    ? reviewContracts
    : verifySources;
const option = build ? args.indexOf('--outDir') : -1;
const dir = option < 0 ? 'build' : args.splice(option, 2)[1];
const contractIndex = args.indexOf('--contracts');
const packs = contractIndex < 0 ? [] : args.splice(contractIndex, 2)[1]?.split(',');
const approvedIndex = args.indexOf('--approved-contracts');
const approvedValue = approvedIndex < 0 ? undefined : args.splice(approvedIndex, 2)[1];
const approvedContracts = approvedValue === 'none' ? [] : approvedValue?.split(',');
const inlineIndex = args.indexOf('--inline-calls');
if (inlineIndex >= 0) args.splice(inlineIndex, 1);
const audit = args.includes('--assumptions');
const evidence = args.includes('--evidence');
const json = evidence || audit || args.includes('--json');
const numericMode = args.includes('--mixed') ? 'mixed' : args.includes('--float64') ? 'float64' : 'safe-integer';
const paths = args.filter(
  (arg) =>
    arg !== '--evidence' &&
    arg !== '--require-certificates' &&
    arg !== '--assumptions' &&
    arg !== '--isolated' &&
    arg !== '--json' &&
    arg !== '--float64' &&
    arg !== '--mixed',
);
if (command === '--help' || command === '-h') {
  console.log(usage);
  console.log('  check --assumptions  Include proof inputs and trusted declarations in JSON');
  console.log('  check --evidence  Include per-goal results and proof inputs in JSON');
  console.log('  --approved-contracts names|none  Restrict loaded packs, including implicit es');
  console.log('  --require-certificates  Require checked linear certificates for unsat proofs');
  console.log('  check --review  Check alternative return values against verified contracts');
  console.log('  check --gen-tests file.test.mjs  Save concrete postcondition failures as Node tests');
} else if (
  (args.includes('--float64') && args.includes('--mixed')) ||
  (!build && command !== 'check') ||
  (reviewIndex >= 0 && (build || testIndex >= 0)) ||
  (testIndex >= 0 && (build || !testFile?.endsWith('.mjs') || testFile.startsWith('-'))) ||
  !dir ||
  dir.startsWith('--') ||
  !packs ||
  packs.includes('') ||
  (approvedIndex >= 0 && (!approvedValue || approvedValue.startsWith('-') || approvedContracts?.includes(''))) ||
  (audit && evidence) ||
  ((audit || evidence) && (testIndex >= 0 || reviewIndex >= 0)) ||
  (build && json) ||
  !paths.length ||
  paths.some((path) => path.startsWith('-'))
) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const options: Options = {
      numericMode,
      isolated: args.includes('--isolated'),
      contracts: packs,
      approvedContracts,
      requireCertificates: args.includes('--require-certificates'),
      inlineCalls: inlineIndex >= 0,
    };
    const report = build
      ? await compile(paths, { ...options, checkedExports })
      : evidence
        ? await verifyWithEvidence(paths, options)
        : audit
          ? await verifyWithAssumptions(paths, options)
          : await verify(paths, options);
    if ('outputs' in report && Array.isArray(report.outputs) && report.outputs.length) {
      mkdirSync(dir, { recursive: true });
      for (const output of report.outputs) {
        for (const scan of output.arrayScans ?? []) console.log('Checked export scans ' + scan);
        writeFileSync(join(dir, output.name + '.js'), output.javascript);
        writeFileSync(join(dir, output.name + '.d.ts'), output.declarations);
      }
    }
    if (testFile && 'tests' in report) {
      const { tests } = report;
      if (typeof tests === 'string') writeFileSync(testFile, tests, { flag: 'wx' });
      if (!json) console.error(tests ? 'Wrote ' + testFile : 'No replayable postcondition failures');
    }
    const generation = 'generation' in report ? report.generation : undefined;
    const review = 'review' in report && Array.isArray(report.review) ? report.review : undefined;
    if (json) {
      console.log(
        JSON.stringify(
          {
            verified: report.verified,
            diagnostics: report.diagnostics,
            review,
            generation,
            evidence: 'evidence' in report ? report.evidence : undefined,
            assumptions: 'assumptions' in report ? report.assumptions : undefined,
          },
          null,
          2,
        ),
      );
    } else {
      for (const name of report.verified) console.log('✓ ' + name);
      if (review) {
        for (const item of review) {
          if (item.status === 'allowed' || item.status === 'inconclusive') {
            const detail =
              item.reason ?? (item.abstract ? 'difference may be abstract' : 'differs from implementation');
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
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
