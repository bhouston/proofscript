import ts from 'typescript';
import type { Location } from './ir.js';

export function location(node: ts.Node): Location {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart());
  return { file: source.fileName, line: line + 1, column: character + 1 };
}

export class Unsupported extends Error {
  constructor(
    readonly node: ts.Node,
    message: string,
  ) {
    super(message);
  }
}

export const dateHint = 'Date is unsupported. Use a timestamp number instead, such as date.getTime()';
// The engine recognizes this phrase and adds no invariant hint to it.
export const inferredInteger = 'was inferred as an integer';

export const jsxUnsupported =
  'JSX is unsupported in a function with a contract. Move the calculation to its own function';

/** The first JSX expression in a function or class. */
export function findJsx(node: ts.Node): ts.Node | undefined {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)
    ? node
    : ts.forEachChild(node, findJsx);
}

export function fail(node: ts.Node, message: string): never {
  throw new Unsupported(node, message);
}
