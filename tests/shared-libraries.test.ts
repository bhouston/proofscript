import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';

// Checks in one process share the parsed files of TypeScript's library and of the bundled packs.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-shared-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const save = (name: string, text: string) => {
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
};
const root = save(
  'root.ts',
  `/** @requires x >= 0
 * @ensures result >= 0 */
export function root(x: number): number { return Math.sqrt(x); }
`,
);
const good = { verified: ['root'], diagnostics: [] };

test('a check does not change the library for the next one', async () => {
  expect(await verify([root])).toEqual(good);
  const changes = [
    save('merged.ts', 'export {};\ndeclare global { interface Math { sqrt(x: number): string } }\n'),
    save('script.d.ts', 'interface Number { extra: number }\ninterface Math { sqrt(x: number): string }\n'),
  ];
  for (const change of changes) {
    const report = await verify([root, change]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics).not.toEqual([]);
    expect(await verify([root])).toEqual(good);
  }
});

test('each check gets the library and packs that it selects', async () => {
  const width = save(
    'width.ts',
    `/** @ensures result >= 0 */
export function width(image: ImageData): number { return image.width; }
`,
  );
  const dom: Options = { compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } };
  for (let round = 0; round < 2; round++) {
    expect(await verify([width], dom)).toEqual({ verified: ['width'], diagnostics: [] });
    const without = await verify([width]);
    expect(without.verified).toEqual([]);
    expect(without.diagnostics[0]!.message).toMatch(/^TS2304 Cannot find name 'ImageData'/);
    // No proof can use a pack that this check does not approve.
    expect((await verify([root], { approvedContracts: [] })).verified).toEqual([]);
  }
});

test('contracts of a project stay in its own check', async () => {
  const pack = save(
    'pack.d.ts',
    'interface Gauge {\n  /** @requires x >= 0\n   * @ensures result >= x */\n  read(x: int): int;\n}\n',
  );
  const use = save(
    'use.ts',
    `import type { int } from '@rattlescript/core';
/** @requires x >= 0
 * @ensures result >= 0 */
export function use(gauge: Gauge, x: int): int { return gauge.read(x); }
`,
  );
  const first = await verifyWithAssumptions([use, pack]);
  expect(first).toMatchObject({ verified: ['use'], diagnostics: [] });
  writeFileSync(pack, 'interface Gauge {\n  /** @requires x >= 0 */\n  read(x: int): int;\n}\n');
  expect((await verify([use, pack])).verified).toEqual([]);
  expect((await verify([use])).verified).toEqual([]);
});
