#!/usr/bin/env node
import { relative } from 'node:path';
import { verify } from './verify.js';

const usage = 'Usage: proofscript check [--json] <file.ts|file.js> ...';
const [command, ...args] = process.argv.slice(2);
const json = args.includes('--json');
const paths = args.filter((arg) => arg !== '--json');
if (command === '--help' || command === '-h') {
  console.log(usage);
} else if (command !== 'check' || !paths.length || paths.some((path) => path.startsWith('-'))) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const report = await verify(paths);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      for (const name of report.verified) console.log('✓ ' + name);
      for (const d of report.diagnostics) {
        console.error(`${relative(process.cwd(), d.file)}:${d.line}:${d.column}  ${d.message}`);
        if (d.counterexample) {
          console.error(
            '  Counterexample  ' +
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
