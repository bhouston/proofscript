#!/usr/bin/env node
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleOpenCliRequest } from '@clidoc/core';
import { fromYargs } from '@clidoc/yargs';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { fileCommands } from 'yargs-file-commands';

const name = 'rattlescript';
const { version, description } = createRequire(import.meta.url)('../package.json');
const argv = hideBin(process.argv);
try {
  const commands = await fileCommands({ commandDirs: [join(import.meta.dirname, 'commands')] });
  const document = () => fromYargs(commands, { title: name, binary: name, version, summary: description });
  if (!(await handleOpenCliRequest(argv, document))) {
    await yargs(argv)
      .scriptName(name)
      .command(commands)
      .strict()
      .demandCommand(1)
      .help()
      .alias('help', 'h')
      .version(version)
      .exitProcess(false)
      .fail((message, error) => {
        throw error ?? new Error('Usage: rattlescript <command> --help\n' + message);
      })
      .parseAsync();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
