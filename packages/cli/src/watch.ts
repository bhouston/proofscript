import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createVerificationSession, type ContractSummary, type Options } from '@rattlescript/core';
import { printReport } from './cli-shared.js';

const missing = 'missing';

function stamp(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat?.isFile() ? [stat.ino, stat.size, stat.mtimeMs].join(' ') : missing;
}

// Stamp the inputs and everything they import by relative path. Paths that do
// not exist yet are kept, so creating a missing import also triggers a check.
function inputs(roots: string[]) {
  const stamps = new Map<string, string>();
  function visit(path: string) {
    if (stamps.has(path)) return;
    // Stamp before reading, so an edit in between is seen as a later change.
    const value = stamp(path);
    stamps.set(path, value);
    if (value === missing) return;
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return;
    }
    for (const [, specifier] of text.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(path), specifier!);
      visit(target);
      const base = target.replace(/\.js$/, '');
      if (!base.endsWith('.rts'))
        for (const suffix of ['.ts', '.d.ts', '.js', '/index.ts', '/index.d.ts', '/index.js']) visit(base + suffix);
    }
  }
  for (const root of roots) visit(resolve(root));
  return stamps;
}

const changed = (stamps: Map<string, string>) => [...stamps].some(([path, value]) => stamp(path) !== value);

/** Check now and after every edit, one run at a time. Only `signal` ends the loop, by rejecting. */
export async function watch(
  files: string[],
  options: Options,
  summaries: ContractSummary[],
  signal?: AbortSignal,
): Promise<never> {
  const session = createVerificationSession();
  const roots = [...files, ...(options.contracts ?? []).filter((name) => name.endsWith('.d.ts'))];
  for (let first = true; ; first = false) {
    let stamps = inputs(roots);
    summaries.length = 0;
    process.exitCode = 0;
    try {
      const report = await session.verify(files, options);
      printReport({ ...report, summaries });
      console.log(`${report.checked} checked, ${report.reused} reused`);
    } catch (error) {
      // Rejected options fail the same way on every run, so report them once and exit.
      if (first) throw error;
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 2;
    }
    console.log('Watching for changes. Press Ctrl-C to stop.');
    // ponytail: stat polling survives editors that replace files and cannot miss
    // an edit made during a run. Switch to fs.watch if idle cost matters.
    while (!changed(stamps)) await sleep(200, undefined, { signal });
    // Wait until a burst of writes settles.
    do {
      stamps = inputs(roots);
      await sleep(100, undefined, { signal });
    } while (changed(stamps));
    console.log('\nChange detected, checking again.');
  }
}
