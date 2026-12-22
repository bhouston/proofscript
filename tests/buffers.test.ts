import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-buffers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string) {
  const path = join(dir, 'buffer' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
const shape = `@requires disjointFloat64( this.input, this.output )
    * @requires this.input.length === 4
    * @requires this.output.length === 2
    * @requires this.stride === 2`;
const fixture = `
class Samples {
  /** @param {number} index
    * ${shape}
    * @requires index === 1
    * @ensures result === this.output
    * @ensures Object.is(result[0],this.input[2])
    * @ensures Object.is(result[1],this.input[3])
    */
  copy(index){
    const input=this.input, output=this.output, stride=this.stride, offset=index*stride;
    for(let i=0;i!==stride;++i){
      output[i]=input[offset+i];
    }
    return output;
  }
}`;
test('unrolls a bounded copy and detects reversed source order', async () => {
  expect(await check(fixture)).toEqual({ verified: ['Samples.copy'], diagnostics: [] });
  expect((await check(fixture.replace('offset+i', '3-i'))).diagnostics[0]?.message).toBe('Postcondition failed');
});
test.each([
  ['index === 1', 'index === 2', 'in-bounds'],
  ['index === 1', 'index > 0', 'in-bounds'],
  ['this.output.length === 2', 'this.output.length === 1', 'in-bounds'],
  ['this.stride === 2', 'this.stride === 0', 'stride'],
  ['++i', '--i', 'stride'],
  ['output[i]=', 'input[i]=', 'Cannot write'],
  ['return output', 'return input', 'output Float64Array'],
  ['this.output.length === 2', 'this.output.length > 0', 'explicit buffer width'],
  ['this.input, this.output', 'this.input, this.input', 'disjoint'],
])('rejects invalid shape or loop %s -> %s', async (from, to, message) => {
  const report = await check(fixture.replace(from, to));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(message);
});
test('checks inherited parameter obligations before expanding the copy', async () => {
  const source =
    fixture +
    `
 class Reader extends Samples {
   /** ${shape}
    * @ensures Object.is(result[0],this.input[2])
    */
   read() {return this.copy(1);}
 }`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('this.copy(1)', 'this.copy(1 - 1)'))).diagnostics[0]?.message).toContain(
    'Precondition failed calling copy',
  );
});

test('buffer snapshots capture entry expressions and remain unavailable in executable code', async () => {
  const named = fixture.replace(
    '* @ensures result ===',
    '* @snapshot x = this.input[2]\n    * @snapshot y = x + 1\n    * @ensures Object.is(result[0]+1,y)\n    * @ensures result ===',
  );
  expect((await check(named)).diagnostics).toEqual([]);
  expect((await check(named.replace('input[offset+i]', 'x'))).diagnostics[0]?.message).toContain(
    'Unknown buffer binding',
  );
  expect((await check(named.replace('snapshot x', 'snapshot index'))).verified).toEqual([]);
});
test('requires binary64 mode and rejects shadowed intrinsics and generated field names', async () => {
  const path = join(dir, 'unsafe.js');
  writeFileSync(path, fixture);
  for (const numericMode of ['safe-integer', 'mixed'] as const)
    expect((await verify([path], { isolated: true, numericMode })).diagnostics[0]?.message).toContain(
      'require float64 mode',
    );
  expect((await check('const Object = {};\n' + fixture)).diagnostics[0]?.message).toContain('Shadowed intrinsics');
  expect((await check(fixture.replaceAll('this.input', 'this.in$put'))).verified).toEqual([]);
});

const inPlace = `class Samples {
  /**
   * @param {Float64Array} data
   * @param {number} start
   * @param {number} stride
   * @requires data.length === 4
   * @requires start === 2
   * @requires stride === 2
   * @ensures Object.is(data[0],old(data[0]))
   * @ensures Object.is(data[1],old(data[1]))
   * @ensures Object.is(data[2],old(data[0]))
   * @ensures Object.is(data[3],old(data[1]))
   */
  copy(data,start,stride) {
    for(let i=0;i!==stride;++i){
      const j = start + i;
      data[j] = data[i];
    }
  }
}`;

test('verifies every cell of an in-place copy and catches overlap across iterations', async () => {
  expect(await check(inPlace)).toEqual({ verified: ['Samples.copy'], diagnostics: [] });
  const overlap = inPlace
    .replace('start === 2', 'start === 1')
    .replace('data[1],old(data[1])', 'data[1],old(data[0])')
    .replace('data[2],old(data[0])', 'data[2],old(data[1])')
    .replace('data[3],old(data[1])', 'data[3],old(data[3])');
  expect((await check(overlap)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  ['start === 2', 'start === 3'],
  ['data.length === 4', 'data.length <= 4'],
  ['data[j] = data[i]', 'data[j] = old(data[i])'],
  ['old(data[0])', 'old(data[4])'],
  ['old(data[0])', 'result[0]'],
  ['const j', 'let j'],
  ['start + i', 'data[0] + i'],
  ['const j', 'const i'],
  ['Float64Array', 'Float32Array'],
])('rejects unsupported in-place mutation %s -> %s', async (from, to) => {
  expect((await check(inPlace.replace(from, to))).verified).toEqual([]);
});

const vertex = `class Vertex {
  /** @type {string} */
  label;
  /** @param {number} i
   * @param {number} x
   * @requires float64View(this.data)
   * @requires this.data.length === 4
   * @requires this.stride === 2
   * @requires this.normalized === false
   * @requires i === 1
   * @ensures result === this
   * @ensures Object.is(this.data[2],x)
   * @ensures Object.is(this.data[3],old(this.data[3]))
   */
  set(i,x) {
    i *= this.stride;
    if(this.normalized) x=this.normalize(x);
    this.data[i]=x;
    return this;
  }
}`;

test('proves a single-view write, receiver identity and preservation of the neighboring cell', async () => {
  expect(await check(vertex)).toEqual({ verified: ['Vertex.set'], diagnostics: [] });
  // The disabled flag may be declared as a boolean, but never as a number.
  const declared = (type: string) => vertex.replace('label;', 'label;\n  /** @type {' + type + '} */\n  normalized;');
  expect(await check(declared('boolean'))).toEqual({ verified: ['Vertex.set'], diagnostics: [] });
  expect((await check(declared('float64'))).diagnostics[0]?.message).toBe('A buffer or flag cannot be a numeric field');
  for (const change of ['this.data[i+1]=x;', 'this.data[i]=x; this.data[i+1]=x;'])
    expect((await check(vertex.replace('this.data[i]=x;', change))).diagnostics[0]?.message).toBe(
      'Postcondition failed',
    );
});

test('single-view reads capture the cell at the point of the read', async () => {
  const read = vertex
    .replace('result === this', 'Object.is(result,old(this.data[2]))')
    .replace('this.data[i]=x;', 'let y=this.data[i]; this.data[i]=x;')
    .replace('return this;', 'return y;');
  expect((await check(read)).diagnostics).toEqual([]);
  expect((await check(read.replace('return y;', 'return this.data[i];'))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
});

test.each([
  ['@requires this.normalized === false', ''],
  ['if(this.normalized)', 'if(this.other)'],
  ['this.data[i]=x;', 'this.data[i+2]=x;'],
  ['i *= this.stride;', 'i *= x;'],
  ['result === this', 'result.length === 0'],
  ['return this;', 'return this.data;'],
  ['this.normalized === false', 'this.stride === false'],
  ['@requires i === 1', '@requires this.label === 2\n   * @requires i === 1'],
])('rejects unsafe single-view expressions %s -> %s', async (from, to) => {
  expect((await check(vertex.replace(from, to))).verified).toEqual([]);
});

test('old indices use the input parameter before offset multiplication', async () => {
  const read = vertex
    .replace('result === this', 'Object.is(result,old(this.data[i]))')
    .replace('i *= this.stride;', 'const first=this.data[i]; i *= this.stride;')
    .replace('return this;', 'return first;');
  expect((await check(read)).diagnostics).toEqual([]);
  expect((await check(read.replace('this.data[i]; i *=', 'this.data[2]; i *='))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
  expect((await check(vertex.replace('result === this', 'result[0] === 0'))).verified).toEqual([]);
});

const interleaved = `class Interleaved {
  constructor(array, stride) { this.array = array; this.stride = stride; }
}
class Attribute {
  constructor(data) {
    /** @type {Interleaved} */
    this.data = data;
  }
  get array(){return this.data.array;}
  /** @param {number} index
   * @param {number} x
   * @requires float64View(this.data.array)
   * @requires this.data.array.length === 6
   * @requires this.data.stride === 3
   * @requires this.offset === 1
   * @requires index === 1
   * @ensures Object.is(result,old(this.data.array[4]))
   * @ensures Object.is(this.data.array[3],old(this.data.array[3]))
   * @ensures Object.is(this.data.array[4],x)
   * @ensures Object.is(this.data.array[5],old(this.data.array[5]))
   */
  replace(index,x){
    index = index * this.data.stride + this.offset;
    const previous=this.array[index];
    this.data.array[index]=x;
    return previous;
  }
}`;
test('tracks one nested view through a forwarding getter and fixed index reassignment', async () => {
  expect(await check(interleaved)).toEqual({ verified: ['Attribute.replace'], diagnostics: [] });
  for (const wrong of ['index * this.data.stride', 'index * this.data.stride + 2']) {
    const result = await check(interleaved.replace('index * this.data.stride + this.offset', wrong));
    expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
  }
});
test.each([
  ['return this.data.array;', 'return this.other.array;'],
  ['return this.data.array;', 'this.x=1;return this.data.array;'],
  ['return this.data.array;', 'return this.data.array.slice();'],
  ['get array()', 'static get array()'],
  ['get array()', 'get ["other"]()'],
  ['get array()', 'get ["array"](){return this.other;} get array()'],
  ['@requires this.offset === 1', '@requires this.data === 1'],
  ['@requires this.offset === 1', '@requires this.data === false'],
  ['this.data.stride === 3', 'this.other.stride === 3'],
  [' + this.offset;', ' + x;'],
  ['this.data.array[index]=x', 'this.data.array[index+2]=x'],
  ['this.data.array.length === 6', 'this.array.length === 6'],
])('rejects invalid interleaved storage %s -> %s', async (from, to) => {
  expect((await check(interleaved.replace(from, to))).verified).toEqual([]);
});

test('checks fixed integer offsets without changing Float64Array value arithmetic', async () => {
  const source = vertex
    .replace('{number} i', '{NonNegativeInteger} i')
    .replace('{number} x', '{float64} x')
    .replace('label;', 'label;\n  /** @type {float64} */\n  stride;');
  expect((await check(source)).diagnostics).toEqual([]);
  for (const mutation of [
    source.replace('i === 1', 'i === 0.5'),
    source.replace('i *= this.stride;', 'i = 0 - 1; i = 2;'),
    source.replace('{float64} x', '{uint8} x'),
    source.replace('stride;', 'normalized;'),
    source.replace('stride;', 'data;'),
    source.replace('{float64} */', '{float32} */'),
  ])
    expect((await check(mutation)).verified).toEqual([]);
});

test('checks explicit numeric return values and rejects returning the view or a boolean', async () => {
  const source = vertex
    .replace('{number} i', '{int} i')
    .replace('@ensures result === this', '@returns {float64}')
    .replace('return this;', 'return this.data[i];');
  expect((await check(source)).diagnostics).toEqual([]);
  for (const bad of ['this', 'this.data', 'i === 2']) {
    expect((await check(source.replace('return this.data[i];', 'return ' + bad + ';'))).verified).toEqual([]);
  }
});

test('checks fixed integer domains at inherited buffer calls', async () => {
  const source =
    fixture.replace('{number} index', '{NonNegativeInteger} index') +
    `class Reader extends Samples {
      /** ${shape}
       * @ensures Object.is(result[0],this.input[2])
       */
      read() {return this.copy(1);}
    }`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('copy(1)', 'copy(0.5)'))).diagnostics[0].message).toContain(
    'fixed NonNegativeInteger',
  );
});

test('tracks view identity and conditional numeric expressions across disabled blocks', async () => {
  const source = vertex
    .replace('x=this.normalize(x);', '{ x=this.normalize(x); }')
    .replace('this.data[i]=x;', 'this.data[(i)] = !Number.isFinite(x) ? -x : x;')
    .replace(
      'Object.is(this.data[2],x)',
      'result !== this.data && Object.is(this.data[2],Number.isFinite(x) ? x : -x)',
    );
  expect(await check(source)).toEqual({ verified: ['Vertex.set'], diagnostics: [] });
});

test.each([
  ['result === this', 'result ===', 'Invalid buffer contract'],
  ['result === this', 'result === this; this.data', 'buffer contract expression'],
  ['result === this', 'result + this', 'numeric operand'],
  ['result === this', 'this.data[1] % 2 === 0', 'Unsupported buffer operator'],
  ['result === this', 'this.data.size === 4', 'Unsupported buffer expression'],
  ['this.data[i]=x;', 'this.data[i]+=x;', 'cell assignment or fixed offset'],
  ['this.data[i]=x;', 'const i=x;', 'fresh const'],
  ['return this;', 'return;', 'buffer return'],
  [
    'this.data.length === 4',
    'this.data.length === 4\n * @requires this.data.length === 3',
    'Conflicting buffer lengths',
  ],
  ['float64View(this.data)', 'float64View(x)', 'Float64Array fields'],
  ['float64View(this.data)', 'float64View(this.data)\n * @requires x.prop === 1', 'Unsupported buffer expression'],
])('rejects invalid single-view contracts or operations %s -> %s', async (before, after, reason) => {
  const report = await check(vertex.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test.each([
  ['data.length === 4', 'data.length === 4\n * @requires data.length === 2', 'Conflicting buffer lengths'],
  ['let i=0', 'let i=1', 'fresh unit-stride counter'],
  ['data[j] = data[i]', 'data[j] += data[i]', 'one indexed assignment'],
])('rejects inconsistent loop or parameter definitions %s -> %s', async (before, after, reason) => {
  const report = await check(inPlace.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain(reason);
});

const inherited =
  fixture +
  `
class Reader extends Samples {
 /** ${shape}
 * @ensures Object.is(result[0],this.input[2])
 */
 read(){return this.copy(1);}
}`;
test.each([
  ['extends Samples', '', 'named base class'],
  ['this.copy(1)', 'this.read()', 'inherited method'],
  ['this.copy(1)', 'this.copy(1,2)', 'helper arity'],
  ['copy(index)', 'copy(index=1)', 'numeric buffer parameters'],
  [
    '/** ' + shape,
    '/** ' + shape.replace('this.input, this.output', 'this.output, this.input'),
    'Missing inherited buffer shape',
  ],
])('rejects an incompatible inherited buffer helper %s -> %s', async (before, after, reason) => {
  const report = await check(inherited.replace(before, after));
  expect(report.verified).not.toContain('Reader.read');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(reason);
});

test('rejects a call to a scalar helper instead of a view copy', async () => {
  const source = inherited.replace(
    fixture,
    `class Samples {
 /** @param {number} index
  * @returns {float64}
  */
 copy(index){return index;}
 }`,
  );
  expect((await check(source)).diagnostics[0]?.message).toContain('buffer helper returning a view');
});

test.each([
  ['{number} x', '{Vertex} x', 'numeric buffer parameters'],
  ['@ensures result === this', '@ensures', 'buffer contract expression'],
])('rejects unsupported parameter and postcondition forms %s -> %s', async (before, after, reason) => {
  const report = await check(vertex.replace(before, after));
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test('a shape precondition alone cannot certify a buffer update', async () => {
  const source = vertex.replace(/\s*\* @ensures [^\n]+/g, '');
  expect((await check(source)).diagnostics[0]?.message).toContain('buffer postcondition');
});

test('a getter with side effects cannot forward a nested view', async () => {
  const source = interleaved.replace('return this.data.array;', 'this.touch();');
  expect((await check(source)).diagnostics[0]?.message).toContain('Missing receiver field contract');
  // Without a declared class, the storage could itself be an Attribute.
  expect((await check(interleaved.replace('/** @type {Interleaved} */', ''))).diagnostics[0]?.message).toContain(
    'array is an accessor of Attribute',
  );
});
