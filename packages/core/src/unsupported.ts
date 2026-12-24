import ts from 'typescript';
import type { Location } from './ir.js';

// Files that hold the text of another one with contracts inserted. Their locations are those of the original.
const inserted = new WeakMap<ts.SourceFile, (offset: number) => Location>();
export function locate(source: ts.SourceFile, original: (offset: number) => Location) {
  inserted.set(source, original);
}

export function location(node: ts.Node): Location {
  const source = node.getSourceFile();
  const original = inserted.get(source);
  if (original) return original(node.getStart());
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
