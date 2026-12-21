import { writeFileSync } from 'node:fs';
import { defineCommand } from 'yargs-file-commands';
import { sourceOptions, verificationOptions, printReport } from '../cli-shared.js';
import {
  verify,
  verifyWithAssumptions,
  verifyWithEvidence,
  reviewContracts,
  verifyWithTests,
} from '@rattlescript/core';

export const command = defineCommand({
  command: 'check <files..>',
  describe: 'Verify JavaScript, TypeScript and RattleScript contracts',
  builder: (parser) =>
    sourceOptions(parser, 'One or more .js, .ts or .rts files').options({
      isolated: { type: 'boolean', describe: 'Check only annotated JavaScript functions and instance methods' },
      'trace-solver': { type: 'boolean', describe: 'Write solver attempts as JSON lines on stderr' },
      json: { type: 'boolean', describe: 'Print the report as JSON' },
      evidence: {
        type: 'boolean',
        conflicts: ['assumptions', 'review', 'gen-tests'],
        describe: 'Include per-goal results and proof inputs in JSON',
      },
      assumptions: {
        type: 'boolean',
        conflicts: ['review', 'gen-tests'],
        describe: 'Include proof inputs and trusted declarations in JSON',
      },
      review: {
        type: 'boolean',
        conflicts: 'gen-tests',
        describe: 'Check alternative return values against verified contracts',
      },
      'gen-tests': {
        type: 'string',
        requiresArg: true,
        describe: 'Save concrete postcondition failures to a new .mjs Node test file',
      },
    } as const),
  async handler(args) {
    const { options, summaries } = verificationOptions(args);
    options.isolated = args.isolated;
    if (args.traceSolver)
      options.onQuery = (timing) => console.error(JSON.stringify({ argv: process.argv.slice(2), ...timing }));
    const { files, genTests, json } = args;
    if (genTests !== undefined) {
      if (!genTests.endsWith('.mjs') || genTests.startsWith('-')) throw new Error('Expected a .mjs test path');
      const { tests, ...report } = await verifyWithTests(files, genTests, options);
      if (typeof tests === 'string') writeFileSync(genTests, tests, { flag: 'wx' });
      if (!json) console.error(tests ? 'Wrote ' + genTests : 'No replayable postcondition failures');
      printReport({ ...report, summaries }, json);
      return;
    }
    const run = args.evidence
      ? verifyWithEvidence
      : args.assumptions
        ? verifyWithAssumptions
        : args.review
          ? reviewContracts
          : verify;
    printReport({ ...(await run(files, options)), summaries }, args.evidence || args.assumptions || json);
  },
});
