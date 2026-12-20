import { expect, test } from 'vitest';
import { inventory, compare } from '../scripts/three-coverage.js';
const text = `class Box {
 constructor(){}
 /** @ensures result === 1 */
 get width(){return 1}
 set width(x){}
 /** @ensures true */
 probe(){}
 static create(){}
}`;
const file = 'math/Box.js';
const proofs = ['Box.get.width', 'Box.probe'].map((name) => ({ file, name }));
test('keeps accessors distinct and ignores trivial probes and excluded forms', () => {
  const rows = inventory(file, text, proofs, []);
  expect(rows.map((r) => r.status)).toEqual([
    'EXCLUDED',
    'VERIFIED',
    'MISSING_CONTRACT',
    'MISSING_CONTRACT',
    'EXCLUDED',
  ]);
  expect(compare(['other.js#Box.get.width'], rows)).toEqual({
    unlocked: [file + '#Box.get.width'],
    regressed: ['other.js#Box.get.width'],
  });
  expect(compare([file + '#Box.get.width'], inventory(file, '\n' + text, proofs, []))).toEqual({
    unlocked: [],
    regressed: [],
  });
});
test('maps diagnostics to the affected declaration and retains secondary blockers', () => {
  const errors = [
    'Unsupported library method',
    'Unsupported expression',
    'Unsupported receiver',
    'Unsupported loop. Start the body with invariant(...)',
    'Inconclusive solver result',
  ].map((message) => ({ file, line: 4, column: 1, message }));
  const rows = inventory(file, text, proofs, errors);
  expect(rows[1]).toMatchObject({
    status: 'UNSUPPORTED_LIBRARY_CALL',
    secondary: ['UNSUPPORTED_SYNTAX', 'UNSUPPORTED_OBJECT_MODEL', 'MISSING_INVARIANT', 'SOLVER_TIMEOUT'],
  });
  expect(rows[2].secondary).toEqual([]);
  expect(inventory(file, text, [], [{ ...errors[0], counterexample: { x: '1' } }])[1].status).toBe('COUNTEREXAMPLE');
  expect(inventory(file, text, [], [])[1].status).toBe('UNCHECKED');
});
