import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { annotate } from '../packages/core/src/jsdoc.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-isolated-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Reduced from getLengthFromType in three.js NodeUtils.js.
test.each([
  ['return message.length === 0 ? 0 : -1;', 9, { verified: ['getLengthFromType'], diagnostics: [] }],
  ['return message.length === 0 ? 0 : -1;', 12, { verified: [], diagnostics: [{ message: 'Postcondition failed' }] }],
  [
    'throw new Error( message );',
    9,
    { verified: [], diagnostics: [{ message: expect.stringContaining('Unsupported statement: ThrowStatement') }] },
  ],
])(
  'checks a template substitution in an isolated function ending in %s for length %i',
  async (end, length, expected) => {
    const path = join(dir, `lengths${length}${end.length}.js`);
    writeFileSync(
      path,
      `/**
 * @param {string} type
 * @returns {number}
 * @ensures type !== 'mat3' || result === ${length}
 */
function getLengthFromType( type ) {
  if ( type === 'vec2' ) return 2;
  if ( type === 'mat3' ) return 9;
  const message = \`TSL: Unsupported type: \${ type }, \${ type.length }\`;
  ${end}
}`,
    );
    expect(await verify([path], { isolated: true })).toMatchObject(expected);
  },
  60_000,
);

test.each([
  ['static get(){return 0}', 'Expected a simple instance method without $ or escapes'],
  ['get(x){return 0}', 'Expected a required parameter with a JSDoc type'],
  ['get(){return this .x}', 'Expected a simple numeric field path'],
  ['get(){return this === null}', 'Object inputs may only be used in numeric field reads'],
  ['get(){return 0} get(){return 1}', 'Duplicate or potentially shadowed method in isolated class'],
])('rejects ambiguous or unsupported isolated method %s', (method, message) => {
  expect(annotate('example.js', 'class A {\n/** @ensures true */\n' + method + '\n}', true)).toMatchObject({
    line: 3,
    message,
  });
});

test.each([
  ['@numeric float64', 'get(){return 0}', 'Use the numeric mode option for isolated methods'],
  ['@numeric float64', 'get x(){return 0}', 'Expected a plain accessor without a numeric mode override'],
  ['@returns {string}', 'get(){return 0}', 'Expected a result of the declared type string'],
  ['@param {number} x', 'get(x=Math.random()){return x}', 'Unsupported method parameter default'],
  ['@param {number} x @param {number} y', 'get(x=y,y=1){return x}', 'Unsupported method parameter default'],
  ['@param {number} x', 'get(x=x){return x}', 'Unsupported method parameter default'],
  ['@param {number} x @param {number} y', 'get(x,y=x++){return y}', 'Unsupported method parameter default'],
  ['@param {number} x @param {number} y', 'get(x,y=this.next(x)){return y}', 'Unsupported method parameter default'],
  ['@param {boolean} x @param {number} y', 'get(x,y=x*2){return y}', 'Unsupported method parameter default'],
  ['@param {number} x', 'get(x,x){return x}', 'Duplicate method parameter'],
  ['@param {number[]} x', 'get(x){return 0}', 'Unsupported isolated method parameter type'],
  ['@param {Float64Array} x', 'get(x){return 0}', 'Float64Array contracts require float64 mode'],
  ['@requires stridedFloat64(x)', 'get(){return 0}', 'Strided stores require float64 mode'],
  ['@requires writableRanges(this.list)', 'get(){return 0}', 'Range lists require float64 mode'],
  ['@reads this', 'get(){return 0}', 'Expected field paths in reads'],
  ['@reads none @reads none', 'get(){return 0}', 'Expected one reads list'],
])('checks isolated method tags: %s on %s', (tag, method, message) => {
  const source = `class A {
    /** ${tag}
     * @ensures true
     */
    ${method}
  }`;
  expect(annotate('example.js', source, true)).toMatchObject({ file: 'example.js', message });
});

test.each([
  ['const Math = {};', 'Shadowed intrinsics are unsupported in isolated mode'],
  ['function f(){}', 'Expected a JSDoc contract in isolated mode'],
  ['/** @ensures true */ function f$(){return 1}', 'Reserved $ or escape in isolated function'],
  ['/** @ensures true */ function f(){return `a${ y$ }b${ 1 }`}', 'Reserved $ or escape in isolated function'],
  ['/** @ensures true */ function f(){return `${ 1 }${ `${ y$ }` }`}', 'Reserved $ or escape in isolated function'],
  ['/** @ensures true */ function f(){return `$${ 1 }`}', 'Reserved $ or escape in isolated function'],
  ['/** @ensures true */ function f(){return `${ 1 }$`}', 'Reserved $ or escape in isolated function'],
  ['/** @ensures true */ function f(){return `\\u0024{ 1 }`}', 'Reserved $ or escape in isolated function'],
  ['/** @ensures true */ function f(){return `${ 1 }\\n`}', 'Reserved $ or escape in isolated function'],
  [
    '/** @ensures true */ function f(){const \\u0061 = 1; return `${ a }`}',
    'Reserved $ or escape in isolated function',
  ],
  ['/** @requires uintRange(x) */ function f(x){return x}', 'uintRange requires float64 mode'],
  ['/** @snapshot before */ function f(){return 0}', 'Snapshots require an instance method'],
  ['/** @reads none */ function f(){return 0}', 'Expected a contract on a function or instance method'],
  ['class A {\n/** @writes none */ get(){return 0}}', 'Field permissions require a method contract'],
])('fails closed when isolation cannot safely project %s', (source, message) => {
  expect(annotate('example.js', source, true)).toMatchObject({ file: 'example.js', message });
});

test.each([
  ['@param {uint8|Other} x', 'x', 'Unsupported numeric union'],
  ['@requires stridedFloat64(this.data) @returns {float64}', 'x', 'Expected the receiver as the strided store result'],
  ['@returns {float64}', 'this.x | 0', 'Unsupported numeric result in specialized projection'],
  ['@requires writableRanges(other.list) @ensures appended(this.list)', '0', 'Expected a writable sequence'],
])('prevents specialized projections from dropping constraints: %s', (tag, expr, message) => {
  const source = `class A {
    /** ${tag}
     * @ensures true
     */
    get(${tag.includes('@param') ? 'x' : ''}){return ${expr}}
  }`;
  expect(annotate('example.js', source, true, true)).toMatchObject({ message });
});

test.each([
  ['/** @invariant this.x >= 0 */ class B {}', 'Ambiguous type invariant on union parameter'],
  ['class B {\n/** @type {string} */ label; }', 'Ambiguous string fields on a union parameter'],
])('rejects a union with incompatible receiver assumptions: %s', (declaration, message) => {
  const source = `${declaration}
  class A {
    /** @param {B|C} arg
     * @ensures true
     */
    get(arg){return arg.x}
  }`;
  expect(annotate('example.js', source, true, true)).toMatchObject({ message });
});

test('rejects field paths continuing through a numeric scalar', () => {
  const source = `class A {
    /** @type {int} */ x;
    /** @ensures true */
    get(){return this.x.y}
  }`;
  expect(annotate('example.js', source, true, true)).toMatchObject({ message: 'Cannot read a field on a scalar' });
});

test('projects only referenced closed numeric expressions', () => {
  const source = `const factor=(1+2)*3, unused=4, unsafe=compute();
  /** @ensures result === 9 */
  function get(){return factor}`;
  const parsed = annotate('example.js', source, true);
  expect(parsed).toMatchObject({ text: expect.stringContaining('const factor=(1+2)*3;') });
  expect(parsed).toMatchObject({ text: expect.not.stringMatching(/unused|compute/) });
});

test.each(["'magnitude'", "['magnitude']", '[key]', 'magn\\u0069tude', "get 'magnitude'"])(
  'rejects a method overwritten by %s',
  (key) => {
    const source = `class Box {
    /** @ensures result === 1 */
    magnitude() { return 1; }
    ${key}() { return -1; }
  }`;
    expect(annotate('box.js', source, true, true)).toMatchObject({
      message: 'Duplicate or potentially shadowed method in isolated class',
    });
  },
);
