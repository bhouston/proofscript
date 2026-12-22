import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineCommand } from 'yargs-file-commands';
import { sourceOptions, verificationOptions, printReport } from '../cli-shared.js';
import { compile } from '@rattlescript/core';

export const command = defineCommand({
  command: 'build <files..>',
  describe: 'Verify RattleScript modules and emit JavaScript and TypeScript declarations',
  builder: (parser) =>
    sourceOptions(parser, 'One or more .rts files').options({
      'checked-exports': { type: 'boolean', describe: 'Generate runtime checks for exported functions' },
      outDir: { type: 'string', requiresArg: true, default: 'build', describe: 'Write .js and .d.ts files here' },
    } as const),
  async handler(args) {
    const { files, outDir, checkedExports } = args;
    if (!outDir || outDir.startsWith('--')) throw new Error('Expected an output directory');
    const { options, summaries } = verificationOptions(args);
    const report = await compile(files, { ...options, checkedExports });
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
    printReport({ ...report, summaries });
  },
});
