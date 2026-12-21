/* oxlint-disable unicorn/consistent-function-scoping -- replay helpers stay next to their fixtures */
// Mutation suites for verifyAsync and verifyCleanup (#174). Each mutant is
// rejected by the model and then executed in Node under every schedule the
// documented model allows, confirming that at least one schedule really
// violates the protocol. The verified originals pass every schedule.
import { describe, expect, test } from 'vitest';
import { verifyAsync, verifyCleanup, type AsyncOptions } from '../packages/core/src/verify.js';
import { exhaust } from './adversarial-helpers.js';

/**
 * Runs the task under every entry state and suspension behavior: each
 * `await pause()` may abort the signal, flip readiness, detach the buffer
 * (unless exclusive) and fulfill or reject. Returns the observed violations.
 */
async function schedules(source: string, { buffer = 'transferable' }: AsyncOptions = {}) {
  const violations = new Set<string>();
  await exhaust(async (choose) => {
    const controller = new AbortController();
    if (choose(2)) controller.abort();
    const state = { ready: !!choose(2) };
    let storage = new ArrayBuffer(8);
    const detach = (target: ArrayBuffer) => {
      structuredClone(target, { transfer: [target] });
    };
    let held = false;
    const pauseError = new Error('pause rejected');
    const primitives = {
      pause() {
        if (choose(2)) controller.abort();
        state.ready = !!choose(2);
        if (buffer === 'transferable' && storage.byteLength > 0 && choose(2)) detach(storage);
        return choose(2) ? Promise.reject(pauseError) : Promise.resolve();
      },
      write() {
        if (controller.signal.aborted) violations.add('write after cancellation');
      },
      acquire() {
        if (held) violations.add('repeated acquisition');
        held = true;
      },
      release() {
        if (!held) violations.add('release without ownership');
        held = false;
      },
      read(target: ArrayBuffer) {
        target.slice(0); // throws TypeError on detached storage
      },
      transfer: detach,
      detach,
      assert(value: boolean) {
        if (!value) violations.add('assertion failed');
      },
    };
    if (buffer === 'detached') detach(storage);
    const task = new Function(...Object.keys(primitives), 'return (' + source + ')')(...Object.values(primitives));
    try {
      await task(controller.signal, state, storage);
    } catch (error) {
      if (error !== pauseError) violations.add(error instanceof TypeError ? 'detached buffer' : String(error));
    }
    if (held) violations.add('resource leak');
  });
  return [...violations];
}

describe('verifyAsync', () => {
  const task = (body: string) => 'async function task(signal,state,buffer){' + body + '}';
  const original = task(
    'if(signal.aborted)return; const ready=state.ready; if(!ready)return; acquire();' +
      'try{ await pause(); if(signal.aborted)return; assert(ready); if(buffer.detached)return; read(buffer); write(); }' +
      'finally{ release(); }',
  );

  test('the original verifies and every schedule is safe at runtime', async () => {
    expect(verifyAsync(original).status).toBe('verified');
    expect(await schedules(original)).toEqual([]);
  });

  const guard = 'if(signal.aborted)return;';
  test.each([
    ['missing resume guard', original.replace('await pause(); if(signal.aborted)return;', 'await pause();')],
    [
      'stale abort snapshot',
      task('const stop=signal.aborted; if(stop)return; await pause(); if(stop)return; write();'),
    ],
    ['inverted guard', task('if(!signal.aborted)return; write();')],
    ['guard only after first await', task(guard + 'await pause();' + guard + 'await pause(); write();')],
    ['missing finally', task(guard + 'acquire(); await pause(); ' + guard + 'write(); release();')],
    ['double release', original.replace('release();', 'release(); release();')],
    [
      'acquire inside try',
      task('try{ await pause(); acquire(); if(signal.aborted)return; write(); } finally{ release(); }'),
    ],
    ['acquire twice', task('acquire(); try{ await pause(); acquire(); } finally{ release(); }')],
    ['missing detach check', original.replace('if(buffer.detached)return;', '')],
    ['read after transfer', task('transfer(buffer); read(buffer);')],
    ['slice after transfer method', task('buffer.transfer(); buffer.slice(0);')],
    ['read across await', task('read(buffer); await pause(); read(buffer);')],
    ['live readiness after await', task('if(!state.ready)return; await pause(); assert(state.ready);')],
    ['negated snapshot', task('const ready=state.ready; if(ready)return; await pause(); assert(ready);')],
    ['release in try only', task(guard + 'acquire(); try{ await pause(); release(); } finally{ }')],
  ])('rejects %s and a runtime schedule violates the protocol', async (_, source) => {
    const report = verifyAsync(source);
    expect(report.status, JSON.stringify(report.diagnostics)).toBe('failed');
    expect(await schedules(source)).not.toEqual([]);
  });

  test('an already detached input is rejected and throws at runtime', async () => {
    const source = task('read(buffer);');
    expect(verifyAsync(source, { buffer: 'detached' }).status).toBe('failed');
    expect(await schedules(source, { buffer: 'detached' })).toEqual(['detached buffer']);
    expect(verifyAsync(source, { buffer: 'exclusive' }).status).toBe('verified');
    expect(await schedules(source, { buffer: 'exclusive' })).toEqual([]);
  });
});

/**
 * Runs a cleanup body under every guard value and every combination of use()
 * failures. Returns the protocol violations observed in Node.
 */
async function paths(body: string, propagate = true) {
  const violations = new Set<string>();
  await exhaust((choose) => {
    let resource = 'empty';
    let promised: unknown;
    const primitives: Record<string, () => void> = {
      acquire() {
        if (resource !== 'empty') violations.add('repeated acquisition');
        resource = 'owned';
      },
      release() {
        if (resource !== 'owned') violations.add('release without ownership');
        resource = 'released';
      },
      use() {
        if (resource !== 'owned') violations.add('use without ownership');
        if (choose(2)) {
          const error = new Error('use failed');
          promised ??= error;
          throw error;
        }
      },
    };
    // Every other free identifier is a guard whose value is chosen at each read.
    const scope = new Proxy(primitives, {
      has: (_, key) => typeof key === 'string',
      get: (target, key) => (key === Symbol.unscopables ? undefined : (target[key as string] ?? !!choose(2))),
    });
    let thrown: unknown;
    try {
      new Function('scope', 'with (scope) { ' + body + '\n}')(scope);
    } catch (error) {
      thrown = error;
    }
    if (resource !== 'released') violations.add('missing release');
    if (propagate && promised !== undefined && thrown !== promised) violations.add('masked use exception');
  });
  return [...violations];
}

describe('verifyCleanup', () => {
  const original = 'acquire(); try { if (early) return; use(); } finally { release(); }';

  test('the original verifies and every path is safe at runtime', async () => {
    expect(verifyCleanup(original).verified).toBe(true);
    expect(await paths(original)).toEqual([]);
  });

  test.each([
    ['no finally', 'acquire(); if (early) return; use(); release();'],
    ['caught and swallowed', 'acquire(); try { use(); } catch { release(); return; } release();'],
    ['double release', 'acquire(); try { use(); release(); } finally { release(); }'],
    ['release before acquire', 'try { if (early) return; acquire(); use(); } finally { release(); }'],
    ['conditional release', 'acquire(); try { use(); } finally { if (early) release(); }'],
    ['rethrows another error', 'acquire(); try { use(); } catch (error) { throw "other"; } finally { release(); }'],
    ['use after release', 'acquire(); try { use(); } finally { release(); use(); }'],
    ['finalizer throws', 'acquire(); try { use(); } finally { release(); throw "x"; }'],
    [
      'retry masks the first failure',
      'acquire(); try { try { use(); } catch (error) { use(); throw error; } } finally { release(); }',
    ],
    ['conditional acquire', 'if (ready) acquire(); release();'],
    ['never acquires', 'use();'],
    ['acquire twice', 'acquire(); acquire(); try { use(); } finally { release(); }'],
    ['finalizer returns', 'acquire(); try { use(); } finally { release(); return; }'],
  ])('rejects %s and a runtime path violates the protocol', async (_, body) => {
    const result = verifyCleanup(body);
    expect(result.verified, result.diagnostics.join()).toBe(false);
    expect(result.diagnostics.join()).not.toMatch(/Unsupported|Invalid|budget/);
    expect(await paths(body)).not.toEqual([]);
  });

  test('a swallowed failure is accepted only without propagation, and is safe then', async () => {
    const body = 'acquire(); try { use(); } catch { release(); return; } release();';
    expect(verifyCleanup(body, { propagate: false }).verified).toBe(true);
    expect(await paths(body, false)).toEqual([]);
  });
});

// Seeded random programs: whenever a model accepts a program, no runtime
// schedule may violate its protocol. Rejections may be conservative.
function random(seed: number) {
  return (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) % n) as number;
  };
}

test('randomly generated async tasks accepted by verifyAsync are safe at runtime', async () => {
  const pick = random(174);
  let accepted = 0;
  for (let program = 0; program < 400; program++) {
    let pauses = 0;
    const block = (depth: number): string => {
      const atoms = [
        'if(signal.aborted)return;',
        'if(!state.ready)return;',
        'if(buffer.detached)return;',
        'acquire();',
        'release();',
        'write();',
        'read(buffer);',
        'transfer(buffer);',
        'await pause();',
      ];
      let out = '';
      for (let i = 1 + pick(4); i > 0; i--) {
        const kind = depth ? pick(atoms.length + 2) : pick(atoms.length);
        if (kind === atoms.length) out += 'if(signal.aborted){' + block(depth - 1) + '}else{' + block(depth - 1) + '}';
        else if (kind > atoms.length) out += 'try{' + block(depth - 1) + '}finally{' + block(depth - 1) + '}';
        else if (atoms[kind] !== 'await pause();' || pauses++ < 2) out += atoms[kind];
      }
      return out;
    };
    const source = 'async function task(signal,state,buffer){' + block(2) + '}';
    if (verifyAsync(source).status !== 'verified') continue;
    accepted++;
    expect(await schedules(source), source).toEqual([]);
  }
  expect(accepted).toBeGreaterThan(50);
});

test('randomly generated cleanup bodies accepted by verifyCleanup are safe at runtime', async () => {
  const pick = random(1740);
  let accepted = 0;
  for (let program = 0; program < 2000; program++) {
    const block = (depth: number, inCatch: boolean): string => {
      const atoms = ['acquire();', 'release();', 'use();', 'if (g) return;', 'return;', 'throw "x";'];
      if (inCatch) atoms.push('throw error;');
      let out = '';
      for (let i = 1 + pick(3); i > 0; i--) {
        const kind = depth ? pick(atoms.length + 4) : pick(atoms.length);
        const inner = () => block(depth - 1, inCatch);
        if (kind < atoms.length) out += atoms[kind];
        else if (kind === atoms.length) out += 'if (g) {' + inner() + '} else {' + inner() + '}';
        else if (kind === atoms.length + 1) out += 'try {' + inner() + '} finally {' + inner() + '}';
        else if (kind === atoms.length + 2)
          out += 'try {' + inner() + '} catch (error) {' + block(depth - 1, true) + '}';
        else out += 'try {' + inner() + '} catch {' + inner() + '}';
      }
      return out;
    };
    const body = 'acquire();' + block(2, false);
    const propagate = !!pick(2);
    if (!verifyCleanup(body, { propagate }).verified) continue;
    accepted++;
    expect(await paths(body, propagate), body).toEqual([]);
  }
  expect(accepted).toBeGreaterThan(50);
});
