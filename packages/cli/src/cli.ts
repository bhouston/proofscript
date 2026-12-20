#!/usr/bin/env node
import { join } from 'node:path';
import { hideBin } from 'yargs/helpers';
import { fileCommands } from 'yargs-file-commands';
import { runCli } from './run.js';

await runCli(hideBin(process.argv), () => fileCommands({ commandDirs: [join(import.meta.dirname, 'commands')] }));
