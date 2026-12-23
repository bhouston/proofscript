import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineCommand } from 'yargs-file-commands';
import { projectOf, sourceOptions, verificationOptions, printReport } from '../cli-shared.js';
import { compile } from '@rattlescript/core';

export const command = defineCommand({
  command: 'build [files..]',
  describe: 'Verify RattleScript modules and emit JavaScript and TypeScript declarations',
  builder: (parser) =>
    sourceOptions(parser, '.rts files. Without files, build those of the nearest tsconfig.json').options({
      'checked-exports': { type: 'boolean', describe: 'Generate runtime checks for exported functions' },
      outDir: { type: 'string', requiresArg: true, default: 'build', describe: 'Write .js and .d.ts files here' },
    } as const),
  async handler(args) {
    const { outDir, checkedExports } = args;
    if (!outDir || outDir.startsWith('--')) throw new Error('Expected an output directory');
    const { options, summaries } = verificationOptions(args);
    const { files, compilerOptions, skipped } = projectOf(args, '.rts');
    const report = await compile(files, { ...options, compilerOptions, checkedExports });
    if (report.outputs.length) {
      mkdirSync(outDir, { recursive: true });
      for (const output of report.outputs) {
        for (const scan of output.arrayScans ?? []) console.log('Checked export scans ' + scan);
        const base = join(outDir, output.name);
        writeFileSync(base + '.js', output.javascript);
        writeFileSync(base + '.d.ts', output.declarations);
        console.log(`Wrote ${base}.js and ${base}.d.ts`);
      }
    }
    printReport({ ...report, summaries, skippedFiles: skipped });
  },
});
