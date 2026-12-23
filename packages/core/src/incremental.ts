import { isDeepStrictEqual } from 'node:util';
import type { Fn, ProofDiagnostic } from './ir.js';

// A reused entry keeps its identity. A new proof gets a new identity even
// if its public contract stayed the same, since callers may inline it.
export interface Proof {
  members: Fn[];
  dependencies: Proof[];
}

export class ProofPass {
  readonly next = new Map<string, Proof>();
  reused = 0;
  checked = 0;
  declarations: string[] = [];

  constructor(private previous?: Map<string, Proof>) {}

  async prove(members: Fn[], dependencies: Proof[], check: () => Promise<ProofDiagnostic | undefined>) {
    const key = JSON.stringify(members.map((fn) => [fn.loc.file, fn.name]));
    const old = this.previous?.get(key);
    // A library contract is compared like a proof, but it is not one.
    const count = members[0]!.trusted ? 0 : members.length;
    // Compare the complete lowered input including signed zeros, BigInts,
    // sets and the actual specifications loaded from external declarations.
    if (
      old &&
      old.dependencies.length === dependencies.length &&
      dependencies.every((proof, i) => proof === old.dependencies[i]) &&
      isDeepStrictEqual(members, old.members)
    ) {
      this.reused += count;
      this.next.set(key, old);
      return { proof: old };
    }

    this.checked += count;
    const diagnostic = await check();
    if (diagnostic !== undefined) return { diagnostic };
    const proof = { members, dependencies };
    this.next.set(key, proof);
    return { proof };
  }
}
