import { expandLimits } from './numeric-limits.js';
import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';
import type { Piece } from './mutation.js';
import type { Diagnostic } from './ir.js';

// Match the entire loop AST, including control flow and index progression.
// Only the relational operator, threshold and names may vary. A line break
// after return (ASI) therefore cannot be mistaken for a returned expression.
function match(body: ts.Block, template: string, array: string) {
  const src = ts.createSourceFile('template.js', 'function scan(a)' + template, ts.ScriptTarget.ES2022, true);
  const pattern = (src.statements[0] as ts.FunctionDeclaration).body!;
  const names = new Map([['a', array]]);
  let comparison = '',
    threshold = '';
  function same(n: ts.Node, pat: ts.Node): boolean {
    if (ts.isIdentifier(pat) && pat.text === 'limit') {
      threshold = n.getText();
      return ts.isNumericLiteral(n) && /^(0|[1-9]\d*)$/.test(threshold) && Number.isSafeInteger(Number(threshold));
    }
    if (ts.isIdentifier(pat) && pat.text !== 'length' && pat.text !== 'Infinity') {
      if (!ts.isIdentifier(n)) return false;
      if (!names.has(pat.text)) {
        if ([...names.values()].includes(n.text)) return false;
        names.set(pat.text, n.text);
      }
      return names.get(pat.text) === n.text;
    }
    if (pat.kind === ts.SyntaxKind.GreaterThanToken) {
      comparison = n.getText();
      return ['<', '>', '>=', '<='].includes(comparison);
    }
    if (n.kind !== pat.kind) return false;
    if (ts.isToken(n)) return n.getText() === pat.getText();
    const nodes = n.getChildren();
    const expected = pat.getChildren();
    return nodes.length === expected.length && expected.every((child, i) => same(nodes[i], child));
  }
  if (!same(body, pattern)) throw new Error('Expected a complete dense array reduction');
  return { comparison, threshold };
}

const some = `{
  for(let i=a.length-1;i>=0;--i){
    if(a[i] > limit) return true;
  }
  return false;
}`;
function extremum(empty: string) {
  return `{
    if(a.length===0)return ${empty};
    let best=a[0];
    for(let i=1,l=a.length;i<l;++i){
      if(a[i]>best)best=a[i];
    }
    return best;
  }`;
}

// A dense ordinary array has length <= 2^32-1. Increment and decrement
// are exact and each visited index is in bounds. For existential scans
// the empty case is false. In the other case the first element seeds the
// accumulator, with the empty result explicitly checked by the template.
// Prove one generic step against the specification for arbitrary values.
// Induction gives the result for every length, including the empty array.
export function arrayReduction(
  fn: ts.FunctionDeclaration,
  tags: readonly ts.JSDocTag[],
  float64: boolean,
  error: (offset: number, message: string) => Diagnostic,
): Piece[] | Diagnostic {
  const origin = fn.getStart();
  const p = fn.parameters[0];
  if (
    !float64 ||
    !fn.name ||
    fn.asteriskToken ||
    fn.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
    fn.parameters.length !== 1 ||
    !p ||
    p.initializer ||
    p.dotDotDotToken ||
    !ts.isIdentifier(p.name) ||
    p.name.text === 'result' ||
    !fn.body ||
    !['Array<number>', 'Array<float64>'].includes(ts.getJSDocType(p)?.getText() ?? '') ||
    /[$\\]/.test(fn.getText())
  )
    return error(origin, 'Expected a float64 function with one Array<number> or Array<float64> parameter');
  const array = p.name.text;
  const contracts = tags.map((t) => {
    const text = typeof t.comment === 'string' ? t.comment.trim() : '';
    const raw = fn.getSourceFile().text.slice(t.tagName.end, t.end);
    if (!text || !/^\s+/.test(raw) || !raw.trimStart().startsWith(text)) return '';
    return t.tagName.text + ' ' + expandLimits(text);
  });
  const post = contracts.at(-1);
  const exists = post?.match(/^ensures result\s*===\s*someAtLeast\(\s*(\w+)\s*,\s*(0|[1-9]\d*)\s*\)$/);
  if (exists && jsdocNumericName(ts.getJSDocReturnType(fn)))
    return error(origin, 'Expected a boolean threshold result');
  const extreme = post?.match(/^ensures Object\.is\(\s*result\s*,\s*first(Minimum|Maximum)\(\s*(\w+)\s*\)\s*\)$/);
  let params = 'x',
    decl = ' * @param {number} x\n',
    spec: string,
    actual: string;
  try {
    if (exists && exists[1] === array && Number.isSafeInteger(Number(exists[2])) && contracts.length === 1) {
      const { comparison, threshold } = match(fn.body, some, array);
      spec = 'result === (x >= ' + exists[2] + ')';
      actual = 'x ' + comparison + ' ' + threshold;
    } else if (
      extreme &&
      extreme[2] === array &&
      contracts.length === 2 &&
      contracts[0].match(/^requires noNaN\(\s*(\w+)\s*\)$/)?.[1] === array
    ) {
      const min = extreme[1] === 'Minimum';
      const { comparison } = match(fn.body, extremum(min ? 'Infinity' : '-Infinity'), array);
      params += ', best';
      decl += ' * @param {number} best\n * @requires x === x && best === best\n';
      spec = 'Object.is(result, x ' + (min ? '<' : '>') + ' best ? x : best)';
      actual = 'x ' + comparison + ' best ? x : best';
    } else return error(origin, 'Unsupported array reduction contract');
  } catch (e) {
    return error(origin, (e as Error).message);
  }
  // The induction step has a different signature. Keep its generated name
  // unreachable from source calls and display the original label in reports.
  return [
    {
      origin,
      generatedPostOrigin: tags.at(-1)!.getStart(),
      text:
        '/**\n' +
        decl +
        ' * @ensures ' +
        spec +
        '\n */\nfunction ' +
        fn.name.text +
        '$$scan(' +
        params +
        '){return ' +
        actual +
        ';}\n',
    },
  ];
}
