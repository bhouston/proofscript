import type ts from 'typescript';
import type { Typed } from './scalar.js';

/**
 * What surrounds an expression, which decides what the expression may contain. A nested expression
 * gets a new value, so it cannot change what the expressions after it may contain.
 */
export interface Mode {
  /** In a contract, a loop annotation, a loop test, a ghost or the arguments of a lemma. Nothing with an effect may run. */
  readonly inContract?: boolean;
  /** In `assert(...)`. Unlike a contract, it can call a verified function. */
  readonly inAssertion?: boolean;
  /** In the test of a loop. It is as pure as a contract, but it runs, so nothing proof-only is allowed. */
  readonly loopTest?: boolean;
  /** Evaluated for every index of a range or an array. */
  readonly quantified?: boolean;
  /** In an inline array callback. Only pure expressions are admitted. */
  readonly inCallback?: boolean;
  /** The values of the callback locals declared so far. */
  readonly callbackLocals?: ReadonlyMap<ts.Symbol, Typed>;
  /** Every callback local, including those that are not declared yet. */
  readonly callbackDeclared?: ReadonlySet<ts.Symbol>;
}

export const executable: Mode = {};
export const contract: Mode = { inContract: true };
export const assertion: Mode = { inAssertion: true };
export const loopTest: Mode = { inContract: true, loopTest: true };

/** What the statement or expression directly around an expression does with its value. */
export interface Use {
  /** A standalone statement, which may call a lemma. */
  lemma?: boolean;
  /** The const that a record result is bound to. */
  bind?: string;
  /** An array result is bound to a const or returned. */
  array?: boolean;
}
