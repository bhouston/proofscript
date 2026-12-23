import type { Solver } from 'z3-solver';

// Z3 counts the steps it takes. The same run takes the same steps whatever the
// speed or load of the machine. Checking other files first in the same process
// renumbers terms and can change a count by some tens of percent, so leave at
// least that much headroom. The limits were calibrated for z3-solver 5.5.0 on the test suite,
// `pnpm check:core` and `pnpm check:three`, where the largest proof takes about
// 7.7 million steps. Recalibrate them from
// `rts check --trace-solver` when upgrading it.
export const resourceLimits = {
  /** The main query, unless Options.queryResourceLimit replaces it. */
  query: 15_000_000,
  /** The last retry, which can still prove the goal. */
  retry: 5_000_000,
  /** A retry that can only find a counterexample. */
  restricted: 1_000_000,
  /** The feasibility check at unit inputs. */
  sample: 1_000_000,
  /** The check that treats every predicate as an independent Boolean. */
  boolean: 100_000,
  /** The check that relies on unit bounds in place of rounded comparisons. */
  unit: 1_000_000,
  /** The removal of one premise group from the recorded support. */
  premise: 500_000,
  /** All premise removals for one goal. */
  support: 2_000_000,
};

// Some steps, such as bit-blasting a square root, take long without being
// counted. This only stops a solver that hangs, and depends on the machine.
export const defaultTimeoutMs = 60_000;

/** Limit each later check of this solver. Z3 starts both limits afresh for every check. */
export function limitSolver(solver: Solver, resources: number, timeoutMs = defaultTimeoutMs) {
  solver.set('rlimit', resources);
  solver.set('timeout', timeoutMs);
}

/** Steps taken so far in the solver's context, modulo 2 ** 32. */
export function resourceCount(solver: Solver): number {
  for (const entry of solver.statistics()) if (entry.key === 'rlimit count') return entry.value;
  return 0;
}
