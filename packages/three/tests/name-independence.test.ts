import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { suggestProperties, verify } from '../../core/src/verify.js';
import { threeSuggesters } from '../src/suggesters.js';

const box = `class Vector3 {
  /** @param {Vector3} v
   * @return {Vector3}
   * @ensures result === this
   * @ensures Object.is(this.x, old(v.x))
   * @ensures Object.is(this.y, old(v.y))
   * @ensures Object.is(this.z, old(v.z)) */
  copy(v){ this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  /** @param {Array<number>} array
   * @param {number} offset
   * @return {Array<number>} */
  toArray(array, offset){ array[offset] = this.x; return array; }
}
class Box3 {
  /** @param {Vector3} target
   * @return {Vector3} */
  getCenter(target){ return target.addVectors(this.min, this.max); }
}`;
// Alpha-renamed copy: classes, methods, fields and parameters.
const renames: [string, string][] = Object.entries({
  Vector3: 'Triple',
  Box3: 'Crate',
  copy: 'assign',
  toArray: 'dump',
  getCenter: 'midpoint',
  v: 'src',
  array: 'buf',
  offset: 'at',
  target: 'out',
  min: 'lo',
  max: 'hi',
  x: 'p',
  y: 'q',
  z: 'r',
});
const rename = (text: string) =>
  renames.reduce((s, [from, to]) => s.replaceAll(new RegExp(`\\b${from}\\b`, 'g'), to), text);
const strip = (s: { file: string }) => ({ ...s, file: '' });

test('core suggestions and verification do not depend on Three.js names', async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'rattlescript-names-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const original = join(dir, 'box.js');
  const renamed = join(dir, 'crate.js');
  writeFileSync(original, box);
  writeFileSync(renamed, rename(box));

  const core = (await suggestProperties(original)).map(strip);
  expect(core).toHaveLength(1);
  expect(core.map((s) => JSON.parse(rename(JSON.stringify(s))))).toEqual((await suggestProperties(renamed)).map(strip));

  const options = { isolated: true, numericMode: 'float64' } as const;
  const verified = (await verify([original], options)).verified;
  expect(verified).toContain('Vector3.copy');
  expect(verified.map(rename)).toEqual((await verify([renamed], options)).verified);

  // The Three.js rules still recognize the original names only.
  const three = await suggestProperties(original, { suggesters: threeSuggesters });
  expect(three.map((s) => [s.name, s.status])).toEqual([
    ...['x', 'y', 'z'].map(() => ['Vector3.copy', 'proved']),
    ...['span', 'round trip'].map(() => ['Vector3.toArray', 'unsupported']),
    ...['x', 'y', 'z'].map(() => ['Box3.getCenter', expect.any(String)]),
  ]);
  expect((await suggestProperties(renamed, { suggesters: threeSuggesters })).map(strip)).toEqual(
    (await suggestProperties(renamed)).map(strip),
  );
});
