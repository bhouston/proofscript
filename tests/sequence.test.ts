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
