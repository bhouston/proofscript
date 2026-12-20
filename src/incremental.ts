import { isDeepStrictEqual } from 'node:util';
import type { Diagnostic, Fn } from './ir.js';

// A reused entry keeps its identity. A new proof gets a new identity even
// if its public contract stayed the same, since callers may inline it.
export interface Proof {
  fn: Fn;
  dependencies: Proof[];
}

export class ProofPass {
  readonly next = new Map<string, Proof>();
  reused = 0;
  checked = 0;

  constructor(private previous?: Map<string, Proof>) {}

  async prove(fn: Fn, dependencies: Proof[], check: () => Promise<Diagnostic | undefined>) {
    const key = JSON.stringify([fn.loc.file, fn.name]);
    const old = this.previous?.get(key);
    // Compare the complete lowered input including signed zeros, BigInts,
    // sets and the actual specifications loaded from external declarations.
    if (
      old &&
      old.dependencies.length === dependencies.length &&
      dependencies.every((proof, i) => proof === old.dependencies[i]) &&
      isDeepStrictEqual(fn, old.fn)
    ) {
      this.reused++;
      this.next.set(key, old);
      return { proof: old };
    }

    this.checked++;
    const diagnostic = await check();
    if (diagnostic !== undefined) return { diagnostic };
    const proof = { fn, dependencies };
    this.next.set(key, proof);
    return { proof };
  }
}
