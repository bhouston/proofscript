import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-queue-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const queue = readFileSync('examples/isolated/queue.js', 'utf8');
let id = 0;
function check(text: string) {
  const path = join(dir, 'queue' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('checks the invariant from creation across append, shift and clear', async () => {
  expect(await check(queue)).toEqual({
    verified: ['Queue.constructor', 'Queue.addPair', 'Queue.remove', 'Queue.clear'],
    diagnostics: [],
  });
  const bad = await check(queue.replace('this.capacity = capacity', 'this.capacity = -1'));
  expect(bad.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', line: 1 });
  expect(bad.verified).not.toContain('Queue.constructor');
});

test.each([
  ['length + 2', 'length + 1'],
  ['this.items.length + 2 <= this.capacity', 'true'],
  ['this.items.push({ value: b });', ''],
  ['push({ value: b })', 'push({ value: a })'],
  ['push({ value: a })', 'push({ other: a })'],
])('rejects broken append %s -> %s', async (before, after) => {
  const bad = await check(queue.replace(before, after));
  expect(bad.verified).not.toContain('Queue.addPair');
  expect(bad.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', counterexample: expect.any(Object) });
});

test.each([
  ['this.items.push({ value: b });', 'const ref=this.items; ref[0]=a; this.items.push({value:b});'],
  ['this.items.shift();', 'this.items.pop();'],
  ['this.items.length = 0;', 'this.items = [];'],
  ['clear() {', 'bypass() { this.capacity = -1; } clear() {'],
  ['this.items = [];', 'this.items = [1];'],
  ['this.items.push({ value: a });', 'this.items.push({ __proto__:a });'],
  ['@requires this.items.length + 2', '@requires this.items.length + 1 2'],
  ['this.items.push({ value: b });', 'this.items.push?.({value:b});'],
  ['class Queue', 'class Queue extends Other'],
])('rejects unmodeled or aliased mutations %s', async (before, after) => {
  expect((await check(queue.replace(before, after))).diagnostics.length).toBeGreaterThan(0);
});

test('checks the fork’s real push twice and rejects a reordered suffix', async () => {
  const source = readFileSync('submodules/three.js/src/core/InterleavedBuffer.js', 'utf8');
  const start = source.indexOf('addUpdateRange( start, count ) {');
  const body = source.slice(start, source.indexOf('}', source.indexOf(';', start)) + 1);
  expect(body).toContain('this.updateRanges.push');
  const paired = body.replace(
    'start, count ) {',
    'start, count ) { this.updateRanges.push({start:count,count:start});',
  );
  const fixture = `class Buffer {
    /** @param {number} start
     * @param {number} count
     * @requires writableRanges(this.updateRanges)
     * @requires this.updateRanges.length + 2 <= Uint32.MAX_VALUE
     * @ensures appended(this.updateRanges, {start:count,count:start}, {start,count})
     */
     ${paired}
  }`;
  expect((await check(fixture)).verified).toEqual(['Buffer.addUpdateRange']);
  expect(
    (await check(fixture.replace('push({start:count,count:start})', 'push({start,count})'))).diagnostics[0].message,
  ).toBe('Postcondition failed');
});

test.each([
  ['this.items, this.capacity', 'this.items, this.items', 'distinct ordinary'],
  ['@requires validCapacity(capacity)', '@requires true', 'validCapacity'],
  ['this.items = [];', 'this.init();', 'simple initializers'],
  ['@requires true', '@numeric int\n   * @requires true', 'numeric mode'],
  ['clear() {', 'remove() {', 'distinct checked'],
  ['addPair(a, b)', 'addPair(a, b = 1)', 'distinct numeric'],
  ['@ensures appended(this.items, {value:a}, {value:b})', '', 'one sequence guard'],
  ['appended(this.items, {value:a}, {value:b})', 'appended(this.items)', 'Expected appended'],
  ['this.items.length + 2', 'this.items.length + 0', 'length guard'],
  ['push({ value: a })', 'push(a)', 'record literal'],
  ['push({ value: a })', 'push({value(){return a;}})', 'unique field'],
])('rejects unsupported queue contracts and operations %s -> %s', async (before, after, reason) => {
  const report = await check(queue.replace(before, after));
  expect(report.diagnostics[0]?.message).toContain(reason);
});

test('a strict length bound permits a single push but not two', async () => {
  const guarded = queue.replace('this.items.length + 2 <= this.capacity', 'this.items.length < this.capacity');
  expect((await check(guarded)).diagnostics[0]?.message).toBe('Postcondition failed');
  const one = guarded.replace(', {value:b}', '').replace('this.items.push({ value: b });', '');
  expect((await check(one)).verified).toContain('Queue.addPair');
});

test('requires a constructor to establish the invariant', async () => {
  const report = await check(queue.slice(0, queue.indexOf('/**', 4)) + '}');
  expect(report.diagnostics[0]?.message).toContain('Missing sequence constructor');
});

test.each([
  ['@requires true', '@ensures true', 'Expected @requires'],
  ['@requires true', '@requires\n * true', 'Malformed sequence clause'],
])('requires ordered single-line clauses %s -> %s', async (before, after, reason) => {
  expect((await check(queue.replace(before, after))).diagnostics[0]?.message).toContain(reason);
});

test('rejects a string capacity', async () => {
  const capacity = queue.replace('{number} capacity', '{string} capacity');
  expect((await check(capacity)).diagnostics[0]?.message).toContain('distinct numeric parameters');
});
