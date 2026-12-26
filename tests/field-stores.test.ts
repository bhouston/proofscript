import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// A method without a contract can store a value of another type than the declared one. Every proof about the field
// relies on that type, so the methods that read the field are rejected.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-field-stores-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, others: Record<string, string> = {}) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  for (const [name, text] of Object.entries({ ...others, 'main.js': code })) writeFileSync(join(folder, name), text);
  const { verified, diagnostics } = await verify([join(folder, 'main.js')], { isolated: true });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

/** What a reader of the field `f` returns and guarantees, for each type of the field. */
const readers = {
  boolean: ['false', 'this.f', 'result === true || result === false'],
  number: ['0', 'this.f * 1', 'Object.is(result, this.f) || Number.isNaN(this.f)'],
  int: ['0', 'Number.isInteger(this.f)', 'result'],
  string: ["'a'", 'this.f', 'result === this.f'],
  "'on'|'off'": ["'on'", "this.f === 'on' || this.f === 'off'", 'result'],
  Point: ['new Point()', 'this.f !== null', 'result'],
  'Array<number>': ['[1]', '1 + this.f[0]', 'Object.is(result, 1 + this.f[0])\n   * @requires this.f.length === 1'],
} as const;
type Type = keyof typeof readers;
const field = (type: Type, name = 'f') => `/** @type {${type}} */\n    this.${name} = ${readers[type][0]};`;
const reader = (type: Type) => `/** @ensures ${readers[type][2]} */\n  read() { return ${readers[type][1]}; }`;
const method = (body: string) => `store(v) { ${body}; }`;
const lamp = (type: Type, members: string, declared = field(type)) => `export class Lamp {
  constructor() {
    ${declared}
    this.version = 0;
  }
  ${reader(type)}
  ${members}
}
`;
const point = 'class Point {}\n';
const base = {
  'base.js': `export class Base {\n  constructor() {\n    ${field('number', 'n')}\n    ${field('boolean')}\n  }\n}\n`,
};
const imported = "import { Point } from './point.js';\n";
const points = { 'point.js': 'export class Point {}\n' };

test.each<[Type, string]>([
  ['boolean', 'this.f++'],
  ['boolean', '--this.f'],
  ['boolean', 'this.f = v * 2'],
  ['boolean', 'this.f += 1'],
  ['boolean', 'this.f = `${v}`'],
  ['boolean', 'this.f = this.version'],
  ['boolean', 'this.f = Math.max(v, 1)'],
  ['boolean', 'const n = v - 1; this.f = n'],
  ['boolean', 'const self = this; self.f++'],
  ['boolean', '[this.f] = [1]'],
  ['boolean', '({ a: [this.f] } = { a: [1] })'],
  ['boolean', 'for (this.f of [1, 2]) ;'],
  ['boolean', 'for (this.f in v) ;'],
  ['number', "this.f = 'a' + v"],
  ['number', "this.f += 'px'"],
  ['number', 'this.f = this.f.toFixed(2)'],
  ['number', 'this.f = String(v)'],
  ['number', 'this.f = !v'],
  ['number', 'this.f = v < 1'],
  ['number', "this.f = v || v + 'a'"],
  ['number', 'this.f = [1].find((n) => n > v)'],
  ['number', 'this.f = make()'],
  ['number', "[this.f = 'a'] = v"],
  ['int', 'this.f = 0.5'],
  ['int', 'this.f = -0.5'],
  ['int', 'this.f = this.f / 2'],
  ['int', 'this.f /= 2'],
  ['int', 'const half = 0.5; this.f = half'],
  ["'on'|'off'", "this.f = 'broken'"],
  ["'on'|'off'", "this.f += 'x'"],
  ["'on'|'off'", "this.f = v ? 'on' : 'no'"],
  ['string', 'this.f = v - 1'],
  ['Point', 'this.f = null'],
  ['Point', 'this.f = undefined'],
  ['Point', 'this.f = v ? new Point() : null'],
  ['Point', 'this.f = v - 1'],
  ['Array<number>', "this.f = ['7', '8']"],
  ['Array<number>', 'this.f = [1, null]'],
  ['Array<number>', "this.f[0] = 'a'"],
  ['Array<number>', 'this.f[v] = !v'],
  ['Array<number>', "this.f.push('a')"],
  ['Array<number>', 'this.f = [1].map(String)'],
])('rejects the readers of a field of type %s after %s', async (type, body) => {
  const { verified, messages } = await check(
    point + 'function make() { return { a: 1 }; }\n' + lamp(type, method(body)),
  );
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringMatching(/^Field f is declared as .* which has another type\. Declare one/)]);
});

test.each<[Type, string, string]>([
  ['number', 'number', 'if (v !== undefined) this.f = v'],
  ['Point', '?Point', 'if (v) this.f = v'],
])('rejects a parameter that can be absent, except after a check: %s', async (type, declared, guarded) => {
  for (const head of [point, imported])
    for (const [body, valid] of [
      ['this.f = v', false],
      [guarded, true],
    ] as const) {
      const code =
        head + lamp(type, `/** @param {${declared}} ${declared === type ? '[v]' : 'v'} */\n  ${method(body)}`);
      expect((await check(code, points)).verified, code).toEqual(valid ? ['Lamp.read'] : []);
    }
});

test.each([
  ['boolean', 'number', false],
  ['int', 'float64', false],
  ['uint8', 'int', false],
  ['int', 'uint8', true],
  ["'on'|'off'", 'string', false],
  ["'on'|'off'", "'on'", true],
])('compares a field of type %s with a parameter of type %s', async (type, declared, valid) => {
  const own = type === 'uint8' ? 'int' : (type as Type);
  const code = lamp(own, `/** @param {${declared}} v */\n  ${method('this.f = v')}`).replace(
    `{${own}} */`,
    `{${type}} */`,
  );
  expect((await check(code)).verified).toEqual(valid ? ['Lamp.read'] : []);
});

test.each<[Type, string]>([
  ['boolean', "this.f = !this.f; this.f = v > 1 && !v; this.f = Boolean(v); this.f = 'a'.includes(v); this.f = v"],
  [
    'number',
    'this.f++; this.f = -this.f; this.f += v; this.f = v ?? 0; this.f = Number(v); [this.f] = [2]; ({ a: this.f } = v); for (this.f of [1]) ;',
  ],
  ['number', '[this.f, this.version] = [this.version, this.f]'],
  ['int', 'this.f++; this.f = Math.floor(v / 2); this.f = v | 0; this.f = -1; this.f = 1e3; this.f = v * 2'],
  ["'on'|'off'", "const off = 'off'; this.f = off; this.f = this.f === 'on' ? 'off' : 'on'"],
  ['string', "this.f += 1; this.f = 1 + this.f; this.f = `${v}`; this.f = ['a'].join()"],
  ['Point', 'this.f = new Point(); this.f = v'],
  [
    'Array<number>',
    'this.f = []; this.f = [v, 2]; this.f[0] = 5; this.f[v]++; this.f.push(v, 3); this.f = this.f.slice()',
  ],
])('accepts stores of the type %s: %s', async (type, body) => {
  expect(await check(point + lamp(type, method(body)))).toEqual({ verified: ['Lamp.read'], messages: [] });
});

test('finds stores in elements of an array without a declared type', async () => {
  const code = (body: string) => lamp('Array<number>', method(body), 'this.f = [1];');
  expect((await check(code('this.f = [v]; this.f[0] = 2'))).verified).toEqual(['Lamp.read']);
  expect((await check(code("this.f = ['a']"))).verified).toEqual([]);
  expect((await check(code("this.f[0] = 'a'"))).verified).toEqual([]);
});

test('compares a store with the type that a base class in another file declares', async () => {
  const code = (body: string) => `import { Base } from './base.js';
export class Lamp extends Base {
  ${reader('boolean')}
  ${method(body)}
}
`;
  expect((await check(code('this.f = !this.f'), base)).verified).toEqual(['Lamp.read']);
  for (const body of ['this.f++', 'this.f = this.n + 1', "this.f = v + 'a'", '[this.f] = [1]'])
    expect((await check(code(body), base)).verified, body).toEqual([]);
});

const constants = {
  'constants.js': "export const Once = 1;\nexport const Repeat = -1;\nexport const Name = 'a';\n",
  'one.js': 'export class One {}\nexport const Once = 1;\n/** @typedef {number} Index */\n',
};
test.each([
  ['nothing', '(One|Two)', '', false],
  ['one of the names', '(Once|Two)', "import { Once } from './constants.js';", false],
  ['a package', '(Once|Repeat)', "import { Once, Repeat } from 'three';", false],
  ['a string', '(Once|Name)', "import { Once } from './constants.js';", false],
  ['a class', '(One|Once)', "import { One } from './one.js';", false],
  ['an imported class', '(I|number)', "/** @typedef {import('./one.js').One} I */", false],
  ['a module that the file imports', '(Once|Repeat)', "import { Once } from './constants.js';", true],
  ['a comment', '(Uno|Repeat)', "/** @import { Once as Uno, Repeat } from './constants.js' */", true],
  ['constants of the file', '(Once|Repeat)', 'const Once = 1;\nconst Repeat = 2;', true],
  ['an imported alias', '(Index|number)', "/** @import { Index } from './one.js' */", true],
  ['an alias of an imported alias', '(I|number)', "/** @typedef {import('./one.js').Index} I */", true],
])('takes a name for a number only if something shows it: %s', async (_, type, head, valid) => {
  const code = `${head}
export class H {
  constructor(one) {
    /** @type {${type}} */
    this.f = one;
  }
  ${reader('number')}
}
`;
  const { verified, messages } = await check(code, constants);
  expect(verified).toEqual(valid ? ['H.read'] : []);
  if (!valid) expect(messages).toEqual([expect.stringContaining('import their names with `import` or `@import`')]);
});

test('does not store a value of an unknown class in a number', async () => {
  const code = lamp('number', `/** @param {One} v */\n  ${method('this.f = v')}`);
  expect((await check(code)).verified).toEqual([]);
});

test.each(['null', '0'])('does not rely on what TypeScript infers for the object of a store: %s', async (value) => {
  const code = `const box = { lamp: ${value} };
export function put(lamp, v) {
  box.lamp = lamp;
  /** @type {string} */
  box.lamp.f = v;
}
${lamp('number', '', 'this.f = 0;')}`;
  const { verified, messages } = await check(code);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining('because the class of box.lamp is unknown')]);
});
