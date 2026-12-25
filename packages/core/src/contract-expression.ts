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

export const quantifiers = ['forall', 'exists'];

export const expressionExpected = (tag: string, lines = 'on one line ') =>
  `Expected one expression ${lines}after @${tag}. Put notes above the tags` +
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

/** The tags of a comment before a loop, in the order of their calls in its body. */
export const loopMarkers = ['invariant', 'decreases'];

const inBlock = (node: ts.Node) => !!node.parent && ts.isBlock(node.parent);

/** A comment in a function body: assertions before a statement, or the invariants and the measure of a loop. */
export interface BodyComment {
  node: ts.Node;
  tags: ts.JSDocTag[];
  /** Absent for assertions. */
  loop?: ts.IterationStatement;
}

/**
 * The comments that state something in the body of a function, method or variable with an arrow function, in source
 * order. Those in a function inside that body are left out, because nothing checks it.
 */
export function bodyComments(host: ts.Node): BodyComment[] {
  const fn = ts.isVariableStatement(host) ? host.declarationList.declarations[0]?.initializer : host;
  const body = fn && ts.isFunctionLike(fn) && (fn as ts.FunctionLikeDeclaration).body;
  const found: BodyComment[] = [];
  function visit(node: ts.Node) {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    const loop = ts.isIterationStatement(node, false) && node;
    if (loop || inBlock(node)) {
      const tags = ts.getJSDocTags(node);
      const assertions = inBlock(node) ? tags.filter(({ tagName }) => tagName.text === 'assert') : [];
      if (assertions.length) found.push({ node, tags: assertions });
      const clauses = tags.filter(({ tagName }) => loopMarkers.includes(tagName.text));
      if (loop && clauses.length) found.push({ node, tags: clauses, loop });
    }
    ts.forEachChild(node, visit);
  }
  if (body) visit(body);
  return found;
}

/** The tags of {@link bodyComments}. */
export const bodyTags = (host: ts.Node) => bodyComments(host).flatMap(({ tags }) => tags);

/**
 * The text after the name of a tag in a function body. Each line break is blank, with the star after it,
 * so an expression can have several lines and every offset stays the same.
 */
export const bodyClause = (tag: ts.JSDocTag) =>
  tag
    .getSourceFile()
    .text.slice(tag.tagName.end, tag.end)
    .replaceAll(/\r?\n[ \t]*\*?/g, (line) => ' '.repeat(line.length));

/** The first problem in a comment before a loop or a statement. The tags of a misplaced comment stay unbound. */
export function bodyProblem(node: ts.Node): { tag: ts.JSDocTag; message: string } | undefined {
  const loop = ts.isIterationStatement(node, false);
  let measured = false;
  for (const tag of loop || inBlock(node) ? ts.getJSDocTags(node) : []) {
    const name = tag.tagName.text;
    if (loop && (name === 'requires' || name === 'ensures'))
      return { tag, message: `@${name} belongs to a function. Use @invariant before a loop` };
    if (name === 'assert' ? !inBlock(node) : !loop || !loopMarkers.includes(name)) continue;
    const clause = bodyClause(tag);
    if (!/^\s/.test(clause) || !tagExpression(clause.trim().replace(/;$/, '')))
      return { tag, message: expressionExpected(name, '') };
    if (name === 'decreases' && measured) return { tag, message: 'Expected one @decreases before a loop' };
    measured ||= name === 'decreases';
  }
  return ts.forEachChild(node, bodyProblem);
}

/** Whether a position is in the body of a top-level function or of a class member. */
export function inBody(source: ts.SourceFile, offset: number): boolean {
  return source.statements
    .flatMap((s): ts.Node[] =>
      ts.isClassDeclaration(s)
        ? [...s.members]
        : ts.isVariableStatement(s)
          ? s.declarationList.declarations.flatMap((d) => d.initializer ?? [])
          : [s],
    )
    .some((fn) => {
      const body = ts.isFunctionLike(fn) && (fn as ts.FunctionLikeDeclaration).body;
      return !!body && body.pos <= offset && offset < body.end;
    });
}

/** The message for a tag that belongs to nothing that is checked. Set `message` for one outside a function body. */
export function strayTag(source: ts.SourceFile, offset: number, message: string): string {
  const [name] = /^\w+/.exec(source.text.slice(offset + 1))!;
  if (name === 'assert')
    return 'Expected @assert on its own line directly before a statement in a block of a checked function';
  if (!inBody(source, offset)) return message;
  return loopMarkers.includes(name)
    ? `Expected @${name} on its own line directly before a loop of a checked function`
    : `@${name} has no meaning inside a function body`;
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

/** Name the quantifiers by an import that no code can use, where `forall` in code could be the program's own. */
export function quantifierEdits(text: string, prefix: string) {
  const edits: { start: number; end: number; text: string }[] = [];
  (function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && quantifiers.includes(node.expression.text))
      edits.push({
        start: node.expression.getStart() - 1,
        end: node.expression.end - 1,
        text: prefix + node.expression.text,
      });
    ts.forEachChild(node, visit);
  })(ts.createSourceFile('predicate.ts', '(' + text + ')', ts.ScriptTarget.ES2022, true));
  return edits;
}

// Both rewrites refer to the original expression. Numeric limits replace
// property accesses while implications replace only delimiters and the callee.
export function contractEdits(text: string, base = 0, declaresImplies = false) {
  const edits = limitEdits(text, base);
  if (!declaresImplies) edits.push(...implicationEdits(text, base));
  return edits.toSorted((a, b) => a.start - b.start);
}
