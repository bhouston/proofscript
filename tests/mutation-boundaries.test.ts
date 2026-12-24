import { expect, test } from 'vitest';
import { annotate } from '../packages/core/src/jsdoc.js';

// Exercise the actual isolated projection before any generated code is solved.
function project(body: string, contract = '@ensures result === this', members = '') {
  return annotate(
    'Point.js',
    `
 function identity(x){return x;}
 class Point {
 ${members}
 /** @param {number} n
  * ${contract}
  */
 move(n){${body} return this;}
 }`,
    true,
    true,
  );
}

test.each([
  [
    '@ensures this.x +',
    'Expected one expression on one line after @ensures. Put notes above the tags, and split a long condition into several @ensures tags',
  ],
  [
    '@ensures',
    'Expected one expression on one line after @ensures. Put notes above the tags, and split a long condition into several @ensures tags',
  ],
  ['@reads this', 'Expected field paths in reads'],
  ['@writes n.x\n * @ensures true', 'Expected an object permission root'],
  ['@reads n.x.y\n * @ensures true', 'Expected a typed permission path'],
  ['@reads this.x\n * @reads this.y', 'Expected one reads list'],
  ['@requires true', 'Expected a method postcondition'],
  ['@decreases n', 'Unsupported method contract'],
])('reports an invalid mutation contract %s', (contract, message) => {
  expect(project('this.x=n;', contract)).toMatchObject({ message });
});

test.each([
  ['this.x=identity(n,n);', 'Invalid helper call'],
  ['this.x=identity(n);', 'Expected simple numeric helper parameters'],
  ['this.x=Math.max(identity(n),n);', 'Expected simple intrinsic arguments'],
  ['this.x=n[0];', 'Expected matrix storage'],
  ['this.x=(n=1);', 'Expected a pure expression'],
  ['this.x=new n();', 'Unresolved constructor dispatch'],
  ['this.x=new Point();', 'Expected a class with one constructor and no base class: Point'],
  ['let n;', 'Expected a fresh temporary'],
  ['let x; if(n>0){this.x=n;}', 'Unsupported control flow across an uninitialized temporary or rejection gate'],
  ['if(n>0){return this;}else{this.x=n;}', 'Expected matching branch exits'],
  ['this.x++;', 'Expected a field assignment'],
  ['while(n>0){}', 'Expected a straight-line method body'],
])('declines unsupported mutation body %s', (body, message) => {
  expect(project(body)).toMatchObject({ message });
});

test.each([
  ['set(x){this.x=x;return this;}', 'this.set(n);', 'Expected simple typed method parameters'],
  ['/** @param {Point} x */ set(x){this.x=x.x;return this;}', 'this.set(n);', 'Incorrect method argument kind'],
  ['/** @param {uint8} x */ set(x){this.x=x;return this;}', 'this.set(this);', 'Expected a numeric value'],
  ['constructor(){this.x=0;}', 'const p=new Point();', 'Expected numeric constructor field initialization'],
  ['constructor(){this.init();}', 'const p=new Point();', 'Unsupported constructor statement'],
  ['constructor(){}', 'const p=new Point(); this.x=p.x;', 'Expected an initialized fresh field'],
])('validates the inlined declaration %s', (members, body, message) => {
  expect(project(body, undefined, members)).toMatchObject({ message });
});

test.each([
  ['if(n<0)return false; for(let i=0;i<2;i++){if(i===n)return true;}', 'Unsupported search after early return'],
  ['for(let i=0;i<n;i++){if(i===n)return true;}', 'Expected a fixed loop bound or bounded receiver field'],
  ['for(let n=0;n<2;n++){if(n===0)return true;}', 'Expected a fresh loop counter'],
  ['for(let i=0;i<2;i++){const n=i;if(n===0)return true;}', 'Expected a fresh initialized loop constant'],
  ['for(let i=0;i<2;i++){if(this.bump())return true;}', 'Loop body must be read-only'],
  ['if(n<0)return false; this.x=n;', 'Early return requires a read-only method'],
])('rejects unsupported read-only search %s', (body, message) => {
  const result = annotate(
    'Search.js',
    `
 class Search {
 bump(){this.x=1;return true;}
 /** @param {number} n
  * @preserves none
  * @ensures result === true */
 find(n){${body}return false;}
 }`,
    true,
    true,
  );
  expect(result).toMatchObject({ message });
});

test('disallows a null precondition on a getter', () => {
  expect(
    project(
      'this.x=n;',
      '@requires this.listener === null\n * @ensures result === this',
      'get listener(){return null;}',
    ),
  ).toMatchObject({ message: 'Expected an ordinary untyped null field' });
});

test('reserves result for the postcondition', () => {
  expect(
    annotate(
      'Point.js',
      `class Point{
 /** @param {number} result
  * @ensures result === this */
 move(result){this.x=result;return this;}
 }`,
      true,
      true,
    ),
  ).toMatchObject({ message: 'Reserved result parameter' });
});

test.each([
  ['this.x=this.points.size;', 'Expected an object array length or index'],
  ['this.x=this.points[n+1].x;', 'Expected a known object array index'],
  ['this.x=this.elements.size;', 'Unsupported matrix storage property'],
  ['this.min.x=this.x=n;', 'Expected nested receiver fields'],
])('validates storage references and chained assignments: %s', (body, message) => {
  const declarations = `
 constructor(){
 /** @type {Array<Point>} */
 this.points=[];
 /** @type {Point} */
 this.min=null;
 }`;
  const contract =
    '@requires this.points.length === 2\n * @requires this.elements.length === 2\n * @ensures result === this';
  expect(project(body, contract, declarations)).toMatchObject({ message });
});

test('rejects a short-circuited method with observable writes', () => {
  expect(project('const changed=n>0 || this.bump();', undefined, 'bump(){this.x=1; return true;}')).toMatchObject({
    message: 'Conditional method writes are unsupported',
  });
});

test.each(['return name;', 'if(this.x>0){return name;}return name;'])('projects opaque string returns: %s', (body) => {
  const result = annotate(
    'Point.js',
    `class Point{
 /** @param {string} name
  * @ensures result === name */
 getName(name){${body}}
 }`,
    true,
    true,
  );
  expect(result).not.toHaveProperty('message');
});

test('does not claim a complete effect summary after assuming an absent field', () => {
  const contract = '@preserves none\n * @requires this.listener === null\n * @ensures result === this';
  expect(project('this.x=n;', contract)).toMatchObject({
    message: 'Field permissions require a complete effect summary',
  });
});

test('rejects writes to prototype properties of an output parameter', () => {
  const result = annotate(
    'Point.js',
    `class Point{
 /** @param {Point} out
  * @writes out.constructor
  * @ensures result === this */
 copy(out){out.constructor=0;return this;}
 }`,
    true,
    true,
  );
  expect(result).toMatchObject({ message: 'Expected a typed numeric output field' });
});

test('rejects component switch dispatch on scratch objects', () => {
  const result = annotate(
    'Point.js',
    `
 /** @scratch */
 const tmp=new Point();
 class Point {
 /** @param {number} i */
 read(i){switch(i){case 0:return this.x;case 1:return this.y;default: throw Error();}}
 /** @ensures result === 2 */
 run(){return tmp.read(0);}
 }`,
    true,
    true,
  );
  expect(result).toMatchObject({ message: 'Scratch switches are unsupported' });
});

test('stops expansion of a recursive class invariant', () => {
  const result = annotate(
    'Node.js',
    `
 /** @invariant this.child.x >= 0 */
 class Node {
 /** @type {Node} */
 child;
 /** @ensures result === this */
 update(){this.x=1;return this;}
 }`,
    true,
    true,
  );
  expect(result).toMatchObject({ message: 'Recursive or excessive type invariant expansion' });
});
