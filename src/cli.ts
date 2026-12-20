#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { relative, join } from 'node:path';
import { compile, verify } from './verify.js';

const usage =
  'Usage: proofscript check [--json] [--float64] [--contracts names] <file.pts|file.ts|file.js> ...\n       proofscript build [--outDir dir] [--float64] [--contracts names] <file.pts> ...';
const [command, ...args] = process.argv.slice(2);
const build = command === 'build';
const option = build ? args.indexOf('--outDir') : -1;
const dir = option < 0 ? 'build' : args.splice(option, 2)[1];
const contractIndex = args.indexOf('--contracts');
const packs = contractIndex < 0 ? [] : args.splice(contractIndex, 2)[1]?.split(',');
const json = args.includes('--json');
const numericMode = args.includes('--float64') ? 'float64' : 'safe-integer';
const paths = args.filter((arg) => arg !== '--json' && arg !== '--float64');
if (command === '--help' || command === '-h') {
  console.log(usage);
} else if (
  (!build && command !== 'check') ||
  !dir ||
  !packs ||
  packs.includes('') ||
  (build && json) ||
  !paths.length ||
  paths.some((path) => path.startsWith('-'))
) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const report = build
      ? await compile(paths, { contracts: packs, numericMode })
      : await verify(paths, { contracts: packs, numericMode });
    if ('outputs' in report && Array.isArray(report.outputs) && report.outputs.length) {
      mkdirSync(dir, { recursive: true });
      for (const output of report.outputs) {
        writeFileSync(join(dir, output.name + '.js'), output.javascript);
        writeFileSync(join(dir, output.name + '.d.ts'), output.declarations);
      }
    }
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      for (const name of report.verified) console.log('✓ ' + name);
      for (const d of report.diagnostics) {
        console.error(`${relative(process.cwd(), d.file)}:${d.line}:${d.column}  ${d.message}`);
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
