import ts from 'typescript';
import { expect, test } from 'vitest';
import { replayFeasibility, witnesses, type Witness } from '../scripts/replay-feasibility.js';

function declaration(requirement: string, type = 'number') {
  const file = ts.createSourceFile(
    'probe.js',
    `/**
 * @param {${type}} width
 * @requires ${requirement}
 */
function validEncodingWidth(width) {return width !== 3;}`,
    ts.ScriptTarget.ES2022,
    true,
  );
  const fn = file.statements[0];
  if (!ts.isFunctionDeclaration(fn)) throw Error('Expected function');
  return fn;
}

test('the same serialized assignment must satisfy all preconditions with original parameter sorts', () => {
  const fn = declaration('width >= 1 && width <= 4\n * @requires width !== 2');
  const witness: Witness = JSON.parse(JSON.stringify(witnesses.validEncodingWidth));
  replayFeasibility(fn, witness);
  for (const bad of [
    {},
    { width: '1', other: '1' },
    { width: 1 },
    { width: '1n' },
    { width: '2' },
    { width: '-1' },
    { width: '5' },
    { width: '9007199254740992' },
  ]) {
    expect(() => replayFeasibility(fn, bad)).toThrow();
  }
  expect(() => replayFeasibility(declaration('width >= 2'), witness)).toThrow('Witness violates');
  expect(() => replayFeasibility(declaration('width >= 1n', 'bigint'), witness)).toThrow('Wrong sort');
});

test('replay compares bigint exactly and validates even unreachable arms', () => {
  const witness = { width: '9007199254740993n' };
  replayFeasibility(declaration('width > 9007199254740992n || width === 0n', 'bigint'), witness);
  expect(() => replayFeasibility(declaration('width === 9007199254740992n', 'bigint'), witness)).toThrow(
    'Witness violates',
  );
  for (const extra of ['width + 1n > 0n', 'width > 0', 'other === 1n', 'width > unknown', 'width > 01n', 'true', '']) {
    expect(() => replayFeasibility(declaration('width > 0n || ' + extra, 'bigint'), witness)).toThrow();
  }
});
