import ts from 'typescript';
import { marker } from './lowering.js';
import { builtIn } from './extensions.js';
import { changed, changers } from './field-types.js';

/** A store of a field that the code has checked, with code in between that can change the field. */
export interface UndoneCheck {
  store: ts.Node;
  /** The declared type of the checked field, which may not fit where the code stores it. */
  message: string;
  /** What can change the checked field. */
  by: ts.Node;
  /** Whether the check only excludes null. */
  nullable: boolean;
}

/** The expressions that can give a value its result, also through a variable without a type. */
function sources(value: ts.Expression, checker: ts.TypeChecker, seen = new Set<ts.Node>()): ts.Expression[] {
  if (seen.has(value)) return [];
  seen.add(value);
  const inner = (...values: ts.Expression[]) => values.flatMap((x) => sources(x, checker, seen));
  // A cast is trusted.
  if (ts.isParenthesizedExpression(value) && !ts.getJSDocType(value)) return inner(value.expression);
  if (ts.isConditionalExpression(value)) return inner(value.whenTrue, value.whenFalse);
  // The left side of these gives no null.
  if (ts.isBinaryExpression(value) && ['??', '||'].includes(value.operatorToken.getText())) return inner(value.right);
  if (ts.isBinaryExpression(value)) return inner(value.left, value.right);
  const variable = ts.isIdentifier(value) && checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (variable && ts.isVariableDeclaration(variable) && variable.initializer && !ts.getJSDocType(variable))
    return inner(variable.initializer);
  return [value];
}

/** Whether a node runs code that is not written in it, other than a built-in function. */
function runsCode(node: ts.Node, checker: ts.TypeChecker) {
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || ts.isTaggedTemplateExpression(node)) return true;
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
  if (ts.isCallExpression(node) && marker(checker, node)) return false;
  const passesCode = node.arguments?.some(
    (arg) => !ts.isFunctionLike(arg) && checker.getTypeAtLocation(arg).getCallSignatures().length,
  );
  return passesCode || !builtIn(checker.getResolvedSignature(node)?.declaration);
}

/** The first node after a check of `read` and before `read` that can change the field. */
function undoing(read: ts.PropertyAccessExpression, checker: ts.TypeChecker): ts.Node | undefined {
  const name = read.getText();
  // ponytail: any use counts as a check, also if a real check follows the call. Few functions use the field, run other
  // code and then store the field, and a constant avoids it. Follow the control flow if that rejects too much.
  let used = false;
  let loop = read.pos;
  const visit = (node: ts.Node): ts.Node | undefined => {
    if (node.pos >= Math.max(loop, read.end)) return;
    // What a loop runs after the store comes before it in the next round.
    if (used && ts.isIterationStatement(node, false) && node.end >= read.end) loop = Math.max(loop, node.end);
    const inner = ts.forEachChild(node, visit);
    if (inner) return inner;
    const field = ts.isPropertyAccessExpression(node) && node.name.text === read.name.text ? node : undefined;
    if (field && field !== read && field.getText() === name) used = true;
    else if (used && node.end <= loop && ((field && field !== read && changed(field)) || runsCode(node, checker)))
      return node;
  };
  const body = ts.findAncestor(read, ts.isFunctionLike);
  return body && visit(body);
}

/** TypeScript keeps what a check says about a field, although a call that follows can change the field. */
export function undoneChecks(file: ts.SourceFile, checker: ts.TypeChecker) {
  const found: UndoneCheck[] = [];
  const store = (node: ts.Node, value: ts.Expression, target: ts.Type) => {
    for (const read of sources(value, checker)) {
      const symbol = ts.isPropertyAccessExpression(read) && checker.getSymbolAtLocation(read.name);
      if (!symbol) continue;
      const declared = checker.getTypeOfSymbol(symbol);
      if (checker.isTypeAssignableTo(declared, target)) continue;
      if (!checker.isTypeAssignableTo(checker.getTypeAtLocation(read), target)) continue;
      const by = undoing(read as ts.PropertyAccessExpression, checker);
      if (!by) continue;
      const rest = (declared.isUnion() ? declared.types : [declared]).filter(
        ({ flags }) => !(flags & ts.TypeFlags.Null),
      );
      found.push({
        store: node,
        message: `${read.getText()} has the type ${checker.typeToString(declared)}`,
        by,
        nullable: rest.every((type) => checker.isTypeAssignableTo(type, target)),
      });
    }
  };
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (ts.isBinaryExpression(node) && changed(node.left))
      store(node, node.right, checker.getTypeAtLocation(node.left));
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    if (changers.has(node.expression.name.text))
      for (const arg of node.arguments) {
        const target = checker.getContextualType(arg);
        if (target) store(node, arg, target);
      }
  };
  visit(file);
  return found;
}
