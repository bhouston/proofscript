import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, suggestProperties, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-inputs-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

test('rejects invalid options before attempting to read sources', async () => {
  await expect(verify([])).rejects.toThrow('Provide at least one source file');
  // @ts-expect-error JavaScript callers can pass unknown modes.
  await expect(verify(['input.js'], { numericMode: 'decimal' })).rejects.toThrow('Invalid numeric mode');
  await expect(verify(['input.ts'], { isolated: true })).rejects.toThrow(
    'Isolated verification requires JavaScript inputs',
  );
  await expect(suggestProperties('input.ts')).rejects.toThrow('Property suggestions require JavaScript');
});

test('rejects non-native builds and case-insensitive output collisions', async () => {
  await expect(compile(['input.js'])).rejects.toThrow('Build expects .rts source files');
  await expect(compile(['a/Input.rts', 'b/input.rts'])).rejects.toThrow('Duplicate output file names');
});

test('distinguishes missing packs from syntax errors in declarations', async () => {
  const source = join(dir, 'input.ts');
  const pack = join(dir, 'bad.d.ts');
  writeFileSync(source, 'export function one(){return 1}');
  await expect(verify([source], { contracts: [pack] })).rejects.toThrow('Cannot read contract pack ' + pack);
  writeFileSync(pack, 'interface Invalid {');
  await expect(verify([source], { contracts: [pack] })).rejects.toThrow(pack + " TS1005 '}' expected");
});

test('deduplicates input paths and reports errors against each root', async () => {
  const declaration = join(dir, 'interface.d.ts');
  const missing = join(dir, 'missing.ts');
  const suppressed = join(dir, 'suppressed.ts');
  writeFileSync(declaration, 'declare const answer:number');
  writeFileSync(suppressed, '// @ts-nocheck\nconst value: number=false;');
  const report = await verify([declaration, missing, suppressed, missing]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(3);
  expect(report.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ file: declaration, message: 'Expected a .ts or .js implementation file' }),
      expect.objectContaining({ file: missing, message: 'Cannot read input file' }),
      expect.objectContaining({ file: suppressed, message: 'TypeScript diagnostic suppressions are unsupported' }),
    ]),
  );
});
