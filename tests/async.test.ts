import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { verifyAsync, type AsyncOptions } from '../packages/core/src/verify.js';

function check(body: string, options?: AsyncOptions) {
  return verifyAsync('async function task(signal,state,buffer){' + body + '}', options);
}
const guard = 'if (signal.aborted) return;';
const suspendCode = 'await pause();';
const guarded = guard + suspendCode + guard + 'write();';

test('an awaited operation can fulfill after cancellation, or reject independently', () => {
  const result = check(guarded);
  expect(result.status).toBe('verified');
  expect(result.outcomes.toSorted()).toEqual(['cancelled', 'completed', 'rejected']);
  const stale = check(guard + suspendCode + 'write();');
  expect(stale.status).toBe('failed');
  expect(stale.diagnostics).toMatchObject([
    {
      message: 'Write after cancellation',
      trace: [expect.stringContaining('entry aborted=false'), expect.stringContaining('resume aborted=true')],
    },
  ]);
  expect(check(guarded + suspendCode + 'write();').status).toBe('failed');
  expect(check('if(!signal.aborted){write();}else{return;}').status).toBe('verified');
});

test('keeps boolean snapshots and monotone abort, invalidates mutable state', () => {
  const before = 'const ready=state.ready; if(!ready)return;';
  expect(check(before + suspendCode + 'assert(ready);').status).toBe('verified');
  expect(check(before + suspendCode + 'assert(state.ready);').status).toBe('failed');
  expect(check('if (!signal.aborted) return;' + suspendCode + 'assert(signal.aborted);').status).toBe('verified');
  const stale = 'const cancelled=signal.aborted;' + suspendCode + 'if (!cancelled) write();';
  expect(check(stale).status).toBe('failed');
  expect(check(before + suspendCode + 'if(state.ready)assert((state.ready));').status).toBe('verified');
});

test('finally releases on cancellation, completion and rejection', () => {
  const safe = 'acquire();try{' + guarded + '}finally{release();}';
  expect(check(safe).status).toBe('verified');
  const leaks = check(guard + 'acquire();' + suspendCode + guard + 'write();release();');
  expect(leaks.diagnostics.map((d) => d.message).toSorted()).toEqual([
    'Resource leak on cancelled',
    'Resource leak on rejected',
  ]);
  expect(check('release();').status).toBe('failed');
  expect(check('acquire();acquire();release();').status).toBe('failed');
  expect(check('try{' + suspendCode + '}finally{return;}').outcomes.toSorted()).toEqual(['cancelled', 'completed']);
});

test('transfer invalidates the source and only exclusive ownership survives suspension unconditionally', () => {
  expect(check('transfer(buffer);read(buffer);').diagnostics[0]?.message).toContain('detached');
  expect(check('detach(buffer);' + suspendCode + 'read(buffer);').status).toBe('failed');
  expect(check('read(buffer);', { buffer: 'detached' }).status).toBe('failed');
  expect(check('read(buffer);' + suspendCode + 'read(buffer);').status).toBe('failed');
  expect(check(suspendCode + 'if(!buffer.detached)read(buffer);').status).toBe('verified');
  expect(check(suspendCode + 'read(buffer);', { buffer: 'exclusive' }).status).toBe('verified');
  expect(check('buffer.transfer();buffer.slice(0);').status).toBe('failed');
  expect(check('buffer.slice(0);buffer.transfer();').status).toBe('verified');
  expect(check('buffer.slice(1);').status).toBe('unsupported');
  const original = new ArrayBuffer(8);
  const target = structuredClone(original, { transfer: [original] });
  expect(target.byteLength).toBe(8);
  expect(() => new Uint8Array(original)).toThrow(TypeError);
});
test('rejects unsupported operations even on unreachable paths', () => {
  for (const code of [
    'return; Atomics.load(buffer,0);',
    'new SharedArrayBuffer(8);',
    'await unknown();',
    'acquire(0);',
    'unknown();',
    'if(state.unknown) return;',
    'let x = state.ready;',
    'const write = state.ready;',
    'return false;',
    'try { write(); } catch(e){}',
  ])
    expect(check(code).status, code).toBe('unsupported');
  expect(check('read(buffer);', { buffer: 'shared' }).status).toBe('unsupported');
  expect(verifyAsync('async function run(state){}').status).toBe('unsupported');
  expect(verifyAsync('async function run(signal,signal){}').status).toBe('unsupported');
  expect(verifyAsync('function run(signal){}').status).toBe('unsupported');
  expect(check(suspendCode.repeat(9)).status).toBe('unsupported');
});

test('abort deterministically between await and publication, including resource cleanup', async () => {
  const controller = new AbortController();
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const events: string[] = [];
  const acquire = () => events.push('acquire');
  const release = () => events.push('release');
  const write = () => events.push('write');
  const pause = () => gate;
  async function publish(signal: AbortSignal) {
    if (signal.aborted) return;
    acquire();
    try {
      await pause();
      if (signal.aborted) return;
      write();
    } finally {
      release();
    }
  }
  expect(verifyAsync(publish.toString()).status).toBe('verified');
  const pending = publish(controller.signal);
  expect(events).toEqual(['acquire']);
  controller.abort();
  resume();
  await pending;
  expect(events).toEqual(['acquire', 'release']);
});

const load = (name: string) => import(pathToFileURL('submodules/three.js/src/loaders/' + name + '.js').href);

test('the pinned ImageBitmapLoader publishes an in-flight decode after fetch abort', async () => {
  const { ImageBitmapLoader } = await load('ImageBitmapLoader');
  const { Cache } = await load('Cache');
  let decoded!: (bitmap: object) => void;
  let started!: () => void;
  const decoding = new Promise<void>((resolve) => {
    started = resolve;
  });
  const bitmap = {};
  let signal!: AbortSignal;
  const url = 'fixture.png',
    key = 'image-bitmap:' + url;
  const previous = Cache.enabled;
  try {
    Cache.enabled = true;
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
      signal = options.signal!;
      return { blob: async () => new Blob() };
    });
    vi.stubGlobal(
      'createImageBitmap',
      () =>
        new Promise<object>((resolve) => {
          decoded = resolve;
          started();
        }),
    );
    const loader = new ImageBitmapLoader();
    const pending = loader.loadAsync(url);
    await decoding;
    expect(signal.aborted).toBe(false);
    loader.abort();
    expect(signal.aborted).toBe(true);
    decoded(bitmap);
    expect(await pending).toBe(bitmap);
    expect(Cache.get(key)).toBe(bitmap);
  } finally {
    vi.unstubAllGlobals();
    Cache.remove(key);
    Cache.enabled = previous;
  }
});

test.each([
  'if (signal?.aborted) return;',
  'const {aborted}=signal;',
  'const ready:boolean=state.ready;',
  '(write)();',
])('declines unsupported async syntax %s before exploring outcomes', (body) => {
  expect(check(body)).toMatchObject({ status: 'unsupported', outcomes: [] });
});
