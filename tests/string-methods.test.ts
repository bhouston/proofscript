import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// trim, toLowerCase, toUpperCase, replaceAll, split, padStart and padEnd.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-string-methods-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(body: string) {
  const file = join(dir, `input${++id}.ts`);
  writeFileSync(file, `import { type int } from '@rattlescript/core';\n${body}`);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message), diagnostics };
}
const one = (body: string, ensures: string, requires = 'true') =>
  check(
    `/** @requires ${requires}\n * @ensures ${ensures} */\nexport function f(s: string, n: int): string { return ${body}; }`,
  );

test.each([
  ['s.trim()', 'result.length <= s.length && s.includes(result)'],
  ['s.trim()', "!result.startsWith(' ')"],
  ['s.trim()', "!result.endsWith('\\n')"],
  ['s.trim()', 'result === result.trim()'],
  ['s.trim()', "implies(s.includes('a'), result !== '')"],
  ['s.trim()', "implies(s === ' Ab ', result === 'Ab')"],
  ['s.trimStart()', 's.endsWith(result) && result === result.trimStart()'],
  ['s.trimEnd()', 's.startsWith(result) && result === result.trimEnd()'],
  ['s.toLowerCase()', "result === result.toLowerCase() && !result.includes('A')"],
  ['s.toUpperCase()', "(result === '') === (s === '') && !/[a-z]/.test(result)"],
  ['s.trim().toLowerCase()', 'result === result.trim()'],
  ['s.toLowerCase()', "implies(s === 'YES' || s === 'Yes', result === 'yes') && implies(s === 'no', result !== 'yes')"],
  ['s.toUpperCase()', 'implies(/^[ -~]*$/.test(s), result.length === s.length)'],
  ['s.toLowerCase()', 'implies(/^[A-Za-z]+$/.test(s), /^[a-z]+$/.test(result))'],
  ['s.toLowerCase()', "implies(s.includes('Admin') && /^[ -~]*$/.test(s), result.includes('admin'))"],
  ["s.replaceAll('_', '-')", "!result.includes('_') && result.length === s.length"],
  ["s.replaceAll('--', '-')", "result.length <= s.length && (s.includes('--') || result === s)"],
  ["s.split('?')[0]", "!result.includes('?') && s.startsWith(result) && (s.includes('?') || result === s)"],
  ["s.padStart(2, '0')", 'result.length === Math.max(s.length, 2) && result.endsWith(s)'],
  ['s.padEnd(n)', 'result.length === Math.max(s.length, n) && result.startsWith(s)'],
  ["s.padStart(8, '0')", 'implies(/^[0-9]*$/.test(s), /^[0-9]*$/.test(result))'],
])('proves for every string: %s, %s', async (body, ensures) => {
  expect(await one(body, ensures)).toMatchObject({ verified: ['f'], messages: [] });
});

test('proves facts about results of the same call and about a later part', async () => {
  const report = await check(`
/** @ensures result === (s.trim() === '') */
export function blank(s: string): boolean { return s.trim().length === 0; }
/** @ensures implies(a === b, result) */
export function same(a: string, b: string): boolean { return a.toLowerCase() === b.toLowerCase(); }
/** @requires s.includes('=')
 * @ensures !result.includes('=') && s.includes(result) */
export function value(s: string): string { return s.split('=')[1]; }`);
  expect(report).toMatchObject({ verified: ['blank', 'same', 'value'], messages: [] });
});

// Each contract is wrong. Node runs the method on the counterexample to confirm it.
test.each([
  ['s.trim()', 'result === s'],
  ['s.trim()', 'result.length > 0 || s.length === 0'],
  ['s.trimStart()', "!result.endsWith(' ')"],
  ['s.trimEnd()', "s === '' || result !== ''"],
  ["s.replaceAll('--', '-')", "!result.includes('--')"],
  ["s.replaceAll('&', '&amp;')", 'result === s'],
  ["s.replaceAll('a', '')", 'result.length === s.length'],
  ["s.split(',')[0]", 'result === s'],
  ["s.split('ab')[0]", "result !== ''"],
  ["s.padStart(3, '0')", 'result.length === 3'],
  ['s.padEnd(3)', 'result === s'],
  ["s.padEnd(3, 'x')", "result.endsWith('x')"],
])('rejects for %s: %s', async (body, wrong) => {
  const report = await one(body, wrong, 's.length <= 20');
  expect(report).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const { s, $result: shown } = report.diagnostics[0]!.counterexample!;
  // oxlint-disable-next-line no-new-func
  const run = new Function('s', `const result = ${body}; return [result, ${wrong}];`);
  expect(run(JSON.parse(s!))).toEqual([JSON.parse(shown!), false]);
});

test.each([
  ['s.toLowerCase()', 'result.length === s.length'],
  ['s.toUpperCase()', 'result.length <= s.length'],
  ['s.toLowerCase()', "implies(result === 'k', s === 'k' || s === 'K')"],
  ['s.toLowerCase()', 'result === s'],
])('rejects for %s: %s, which some Unicode string breaks', async (body, wrong) => {
  const report = await one(body, wrong);
  expect(report).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  // The result in the model can differ from the Unicode tables.
  expect(report.diagnostics[0]!.abstract).toBe(true);
});

const split = 'split is supported only as s.split(separator)[index]';
test.each([
  ["s.split('')[0]", split],
  ['s.split(s)[0]', split],
  ["s.split(',')[n]", split],
  ["s.split(',')[9]", split],
  ["s.split(',')[0.5]", split],
  ["s.split(',', 2)[0]", split],
  ["s.split(',')", 'TS2322'],
  ["s.split(',').length === 1 ? s : ''", split],
  ['s.split(/,/)[0]', split],
  ["s.split(',')[1]", 'split may have no part at this index (the result would be undefined)'],
  ["s.replaceAll('', '-')", 'String method replaceAll needs a nonempty string literal pattern'],
  ["s.replaceAll(s, '-')", 'String method replaceAll needs a nonempty string literal pattern'],
  ["s.replaceAll(/a/g, '-')", 'String method replaceAll needs a nonempty string literal pattern'],
  ["s.replaceAll('a', s)", 'String method replaceAll needs a string literal replacement without $'],
  ["s.replaceAll('a', '$&')", 'String method replaceAll needs a string literal replacement without $'],
  ["s.padStart(3, 'ab')", 'String method padStart needs a string literal of one code unit to pad with'],
  ["s.padEnd(3, '')", 'String method padEnd needs a string literal of one code unit to pad with'],
  ["s.padEnd(3, '😀')", 'String method padEnd needs a string literal of one code unit to pad with'],
  ['s.padEnd(3, s)', 'String method padEnd needs a string literal of one code unit to pad with'],
  ['s.padEnd(0.5)', 'Conversion to int requires a safe integer'],
  ['s.toLocaleLowerCase()', 'String method toLocaleLowerCase is unsupported'],
  ['s.normalize()', 'String method normalize is unsupported'],
])('leaves %s unsupported', async (body, message) => {
  const report = await one(body, 'true');
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('rejects methods that need assumptions in a callback', async () => {
  const report = await check(`
export function f(xs: readonly string[]): boolean { return xs.every((x) => x.trim() === x); }
/** @requires forall(0, 2, (i) => s.padEnd(i) === s) */
export function g(s: string): boolean { return true; }
/** @ensures implies(result && xs.length > 0, xs[0].split(',')[0] === xs[0]) */
export function h(xs: readonly string[]): boolean { return xs.every((x) => x.split(',')[0] === x.replaceAll(',', ',')); }`);
  expect(report.verified).toEqual(['h']);
  expect(report.messages).toEqual([
    'String method trim is unsupported in a quantifier or an array callback',
    'String method padEnd is unsupported in a quantifier or an array callback',
  ]);
});

test('guards a precondition with each method', async () => {
  const file = join(dir, 'guard.rts');
  writeFileSync(
    file,
    `export function key(s: string): string
  requires s.trim().toLowerCase() === s && s.split(',')[0] === s && s.replaceAll('a', 'b') === s && s.padEnd(2) === s;
  ensures result === s;
{ return s; }`,
  );
  const result = await compile([file], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { key } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0].javascript)
  );
  expect(key('xyz')).toBe('xyz');
  for (const s of ['xy ', 'Xyz', 'x,y', 'abc', 'x']) expect(() => key(s), s).toThrow('precondition failed');
});

// The verifier assumes these for every string. Case changes one code point at a time, except for the final sigma.
test('the facts about a change of case hold for every code point', () => {
  const edges = (s: string) => [/^\s/.test(s), /\s$/.test(s), s === ''];
  const broken: string[] = [];
  const holds = (s: string) => {
    for (const [change, letters] of [
      [(x: string) => x.toLowerCase(), /[A-Z]/],
      [(x: string) => x.toUpperCase(), /[a-z]/],
    ] as const) {
      const r = change(s);
      const ascii = Array.from(s).every((c) => c <= '\x7f');
      if (
        letters.test(r) ||
        change(r) !== r ||
        String(edges(r)) !== String(edges(s)) ||
        (ascii && (r.length !== s.length || Array.from(r).some((c) => c > '\x7f') || (!letters.test(s) && r !== s)))
      )
        broken.push(JSON.stringify(s));
    }
  };
  for (let c = 0; c <= 0x10ffff; c++) holds(String.fromCodePoint(c));
  for (const s of ['', 'ΑΣ', 'ΑΣ Σ', 'ΣΑ', 'Σ', 'aΣ.b', 'aΣ\u0301', 'Straße', 'İI', '\ud801x\udc00']) holds(s);
  expect(broken).toEqual([]);
});

// The solver must prove the value that Node gives, and must reject its negation, so that contradictory facts
// cannot pass. A cased string outside ASCII has no known value, but the real one must stay possible.
test('the model agrees with Node on random inputs', async () => {
  let state = 7;
  const next = (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
  const units = ['a', 'B', 'a', ',', ' ', '\t', '\u00a0', '\ufeff', '\u200b', '\u180e', '\u0085', '\ud83d', '\ude00'];
  const letters = ['a', 'B', 'z', 'Z', '@', '[', '`', '{', ' ', 'ß', 'İ', 'Σ', 'K'];
  const text = (from: string[], max: number) =>
    Array.from({ length: next(max + 1) }, () => from[next(from.length)]).join('');
  // The source is a UTF-8 file, so it has a lone surrogate only as an escape.
  const calls: [string, string[], number][] = [
    ['s.trim()', units, 8],
    ['s.trimStart()', units, 5],
    ['s.trimEnd()', units, 5],
    ['s.toLowerCase()', letters.slice(0, 9), 6],
    ['s.toUpperCase()', letters.slice(0, 9), 6],
    ['s.toLowerCase()', letters, 6],
    ['s.toUpperCase()', letters, 6],
    ["s.replaceAll('a', ',')", units, 5],
    ["s.replaceAll('aa', 'a')", ['a', 'b'], 5],
    ["s.replaceAll('ab', '')", ['a', 'b'], 5],
    ["s.replaceAll('\\ud83d', '-')", units, 5],
    ["s.split(',')[0]", units, 4],
    ["s.split('aa')[1]", ['a', 'b'], 5],
    ["s.split(',')[2]", [',', 'a'], 5],
    ['s.padStart(4)', units, 6],
    ["s.padEnd(3, '\\ud83d')", units, 5],
    ["s.padEnd(-1, 'x')", units, 5],
  ];
  const lines: string[] = [];
  const proved: string[] = [];
  for (const [call, from, count] of calls)
    for (let k = 0; k < count; k++) {
      const s = text(from, 5);
      // oxlint-disable-next-line no-new-func
      const value = new Function('s', `return ${call}`)(s) as string | undefined;
      const name = 'f' + lines.length;
      const add = (suffix: string, post: string) =>
        lines.push(
          `export function ${name}${suffix}(s: string): string { requires(s === ${JSON.stringify(s)}); ensures((r: string) => ${post}); return ${call}; }`,
        );
      if (value === undefined) {
        add('missing', 'true');
        continue;
      }
      add('wrong', `r !== ${JSON.stringify(value)}`);
      if (call.includes('Case') && Array.from(s).some((c) => c > '\x7f')) continue;
      add('right', `r === ${JSON.stringify(value)}`);
      proved.push(name + 'right');
    }
  const report = await check(`import { ensures, requires } from '@rattlescript/core';\n${lines.join('\n')}`);
  expect(report.verified).toEqual(proved);
  expect(new Set(report.messages.map((m) => m.replace(/^Inconclusive.*/, 'Postcondition failed')))).toEqual(
    new Set(['Postcondition failed', 'split may have no part at this index (the result would be undefined)']),
  );
}, 300_000);
