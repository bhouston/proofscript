import ts from 'typescript';
import { expandLimits, limitEdits } from './numeric-limits.js';

// `Int32.MAX_VALUE` and similar limits are replaced by name in a clause, so a
// value with one of these names would be read as the limit.
export const limitName = /^(?:(?:Int|Uint)(?:8|16|32|64)|Float(?:16|32|64))$/;
export const confusedLimit = (name: string) =>
  `The name ${name} would be confused with the contract limits ${name}.MIN_VALUE and ${name}.MAX_VALUE`;

// The generated statement must have exactly one expression. Reject text that
// could terminate the wrapper, introduce comments or inject another statement.
// The ordinary frontend subsequently checks operators, calls and types.
export function singleExpression(text: string): boolean {
  if (!text || /[;{}"'\x60\\@\r\n\u2028\u2029]|\/[/*]|\*\//u.test(text)) return false;
  const stack: string[] = [];
  for (const character of text) {
    if (character === '(') stack.push(')');
    if (character === '[') stack.push(']');
    if ((character === ')' || character === ']') && character !== stack.pop()) return false;
  }
  return !stack.length;
}

export const expressionExpected = (tag: string) =>
  `Expected one expression on one line after @${tag}. Put notes above the tags` +
  (tag === 'decreases' ? '' : `, and split a long condition into several @${tag} tags`);

// A complete literal is inert text, unless it could end the comment or start
// another tag. Blank the others, so that their contents are not read as syntax.
// The braces of an object literal are a pair like any other. Those of a block stay.
function blankLiterals(text: string): string {
  const source = ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  let output = text;
  const replace = (node: ts.Node, blank: string) => {
    output = output.slice(0, node.getStart() - 1) + blank + output.slice(node.end - 1);
  };
  (function visit(node: ts.Node) {
    if (
      (ts.isStringLiteral(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateLiteralToken(node)) &&
      !/[@\r\n\u2028\u2029]|\*\//u.test(node.getText())
    )
      replace(node, '0'.repeat(node.end - node.getStart()));
    if (ts.isObjectLiteralExpression(node)) {
      replace(node.getFirstToken()!, '(');
      replace(node.getLastToken()!, ')');
    }
    ts.forEachChild(node, visit);
  })(source);
  return output;
}

/** Whether `text` can follow a contract tag. */
export function tagExpression(text: string): boolean {
  return singleExpression(blankLiterals(text)) && parsesAsExpression(text);
}

// Prose after an expression, such as `x > 0 must be positive` or `x > 0, always`,
// would otherwise surface as several TypeScript errors in the generated call.
export function parsesAsExpression(text: string): boolean {
  const source = ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022);
  if ((source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length) return false;
  // singleExpression has balanced the delimiters, so the outer parentheses match.
  const { expression } = (source.statements[0] as ts.ExpressionStatement).expression as ts.ParenthesizedExpression;
  return !ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.CommaToken;
}

/** The text of a contract tag, or '' unless the source has exactly that text after the tag name. */
export function clauseText(tag: ts.JSDocTag): string {
  const text = typeof tag.comment === 'string' ? tag.comment.trim() : '';
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  return /^\s/.test(raw) && raw.trimStart().startsWith(text) ? text : '';
}

/**
 * Parse the one expression of a contract tag for an isolated rewriter, with
 * numeric limits expanded. Throws `malformed` unless the text is one expression
 * without `$`, and `invalid` when it does not parse. Pass `strings` only if the
 * caller never pastes the text of a string literal into the generated source.
 */
export function clauseExpression(
  tag: ts.JSDocTag,
  malformed: string,
  invalid = malformed,
  strings = false,
): ts.ParenthesizedExpression {
  const text = clauseText(tag).replace(/;$/, '');
  // A complete one-line string literal is inert text.
  const inert = strings ? text.replaceAll(/"[^"\\\r\n@*]*"|'[^'\\\r\n@*]*'/g, '0') : text;
  if (!singleExpression(inert) || text.includes('$')) throw new Error(malformed);
  const file = ts.createSourceFile('contract.js', '(' + expandLimits(text) + ')', ts.ScriptTarget.ES2022, true);
  const [line] = file.statements;
  if (
    (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length ||
    file.statements.length !== 1 ||
    !line ||
    !ts.isExpressionStatement(line) ||
    !ts.isParenthesizedExpression(line.expression)
  )
    throw new Error(invalid);
  return line.expression;
}

// Implication is syntax inside a proof clause. Lower it before type checking so
// a guard narrows the consequent just as it does in an ordinary disjunction.
// Process call nodes, not text matches, to handle nested calls and commas.
function implicationEdits(text: string, base: number) {
  const edits: { start: number; end: number; text: string }[] = [];
  if (!text.includes('implies')) return edits;
  const source = ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true);
  if ((source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length) return edits;
  function replace(node: ts.Node, replacement: string) {
    edits.push({ start: base + node.getStart() - 1, end: base + node.end - 1, text: replacement });
  }
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'implies' &&
      !node.questionDotToken &&
      !node.typeArguments &&
      node.arguments.length === 2 &&
      !node.arguments.hasTrailingComma &&
      !node.arguments.some(ts.isSpreadElement)
    ) {
      // implies(a,b) becomes (!(a)||(b)). Keep the actual negation for NaN.
      const comma = node
        .getChildren()
        .find((child) => child.kind === ts.SyntaxKind.SyntaxList)!
        .getChildren()[1]!;
      replace(node.expression, '(!');
      visit(node.arguments[0]);
      replace(comma, ')||(');
      visit(node.arguments[1]);
      replace(node.getLastToken()!, '))');
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return edits;
}

// Both rewrites refer to the original expression. Numeric limits replace
// property accesses while implications replace only delimiters and the callee.
export function contractEdits(text: string, base = 0, declaresImplies = false) {
  const edits = limitEdits(text, base);
  if (!declaresImplies) edits.push(...implicationEdits(text, base));
  return edits.toSorted((a, b) => a.start - b.start);
}
