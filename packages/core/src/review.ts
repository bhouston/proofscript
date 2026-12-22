import { isArray, type Diagnostic, type Expr, type Fn } from './ir.js';

/** One candidate replacement considered by {@link reviewContracts}. */
export interface ReviewCase {
  /** Source file containing the reviewed function. */
  file: string;
  /** Function under review. */
  name: string;
  /** Candidate expression used instead of the original return value. */
  replacement: string;
  /** An allowed expression can differ while satisfying the contract. An equivalent one always agrees. A rejected one violates the contract. Inconclusive means the check could not decide. */
  status: 'allowed' | 'rejected' | 'equivalent' | 'inconclusive';
  /** Explanation of a rejected or inconclusive result. */
  reason?: string;
  /** Model showing how an allowed replacement differs from the implementation. */
  counterexample?: Record<string, string>;
  /** True when the difference may depend on an abstract solver state. */
  abstract?: boolean;
}

function* candidates(fn: Fn): Generator<[string, Expr]> {
  const { sort, loc } = fn;
  const floating = sort === 'float64' || sort === 'float32';
  const values =
    sort === 'boolean' ? [false, true] : sort === 'bigint' ? [0n, 1n] : sort === 'string' ? ['', 'a'] : [0, 1];
  for (const value of values) {
    const shown = typeof value === 'string' ? JSON.stringify(value) : String(value) + (sort === 'bigint' ? 'n' : '');
    yield [shown, { kind: 'literal', loc, value, floating }];
  }
  for (const { name, sort: input } of fn.params) {
    if (input === sort) yield [name, { kind: 'var', loc, name }];
    if (sort === 'number' && isArray(input)) yield [name + '.length', { kind: 'length', loc, name }];
  }
}

// Recheck each alternative independently. Never use the changed function as
// a premise for a caller, or a loop's abstract exit state as a concrete input.
export async function reviewFunction(
  fn: Fn,
  check: (variant: Fn) => Promise<Diagnostic | undefined>,
): Promise<ReviewCase[]> {
  if (fn.fields || fn.arrayResult || fn.spec || fn.lemma || !fn.ensures.length || fn.decreases) return [];
  const results: ReviewCase[] = [];
  for (const [replacement, expr] of candidates(fn)) {
    const base = { file: fn.loc.file, name: fn.name, replacement };
    const failure = await check({ ...fn, body: [{ kind: 'return', loc: fn.loc, expr }] });
    if (failure) {
      results.push({ ...base, status: failure.counterexample ? 'rejected' : 'inconclusive', reason: failure.message });
      continue;
    }

    // Exclude replacements already equal to the original result. Use a
    // private binding so it cannot capture any source parameter.
    const result = '#original';
    const loc = fn.loc;
    const op = fn.sort === 'float64' || fn.sort === 'float32' ? 'is' : '===';
    const equal: Expr = { kind: 'binary', loc, op, left: { kind: 'var', name: result, loc }, right: expr };
    const difference = await check({ ...fn, ensures: [{ result, expr: equal }] });
    if (!difference) results.push({ ...base, status: 'equivalent' });
    else if (difference.counterexample && difference.message.startsWith('Postcondition failed')) {
      const { counterexample, abstract } = difference;
      results.push({ ...base, status: 'allowed', counterexample, abstract });
    } else results.push({ ...base, status: 'inconclusive', reason: difference.message });
  }
  return results;
}
