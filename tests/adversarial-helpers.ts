// Shared harness for the adversarial mutation suites (issue #174). Each suite
// verifies deliberately wrong implementations, expects every one to be
// rejected, then runs the same source in Node to confirm the mutant really
// breaks the documented property.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

export const isolated: Options = { isolated: true, numericMode: 'float64' };

/** Returns a checker that writes each source to a fresh temporary file. */
export function checker(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  afterAll(() => rmSync(dir, { force: true, recursive: true }));
  let index = 0;
  return (source: string, options: Options = isolated, ext = 'js') => {
    const path = join(dir, 'case' + ++index + '.' + ext);
    writeFileSync(path, source);
    return verify([path], options);
  };
}

/** Evaluates a checked module in Node and returns the named bindings. */
// oxlint-disable-next-line typescript/no-explicit-any -- evaluated fixtures are untyped JS
export function evaluate(source: string, ...names: string[]): Record<string, any> {
  const body = source.replace(/^\s*export\s+/gm, '') + '\nreturn {' + names.join(',') + '};';
  return new Function(body)();
}

/** Reads a numeric counterexample value, or a fallback when the solver left it free. */
export function num(cex: Record<string, string> | undefined, key: string, fallback: number) {
  const value = cex?.[key];
  return value === undefined ? fallback : Number(value);
}

/**
 * Runs `run` once for every sequence of choices it makes, depth first. Each
 * `choose(n)` returns an integer in [0, n). Runs must be deterministic.
 */
export async function exhaust(run: (choose: (arity: number) => number) => unknown, limit = 100000) {
  const stack: [choice: number, arity: number][] = [];
  let runs = 0;
  do {
    let depth = 0;
    await run((arity) => {
      if (depth < stack.length) return stack[depth++]![0];
      stack.push([0, arity]);
      depth++;
      return 0;
    });
    if (++runs > limit) throw new Error('Exploration limit exceeded');
    while (stack.length && stack.at(-1)![0] + 1 >= stack.at(-1)![1]) stack.pop();
    if (stack.length) stack.at(-1)![0]++;
  } while (stack.length);
  return runs;
}
