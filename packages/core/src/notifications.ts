import ts from 'typescript';

// This is an explicit obligation on the caller, never an inference from an
// empty prototype method. A replacement callback must return normally and
// preserve every modeled object, including aliases and captured objects.
export function notificationTag(tag: ts.JSDocTag) {
  if (tag.tagName.text !== 'requires' || typeof tag.comment !== 'string') return;
  const text = tag.comment.trim();
  const name = /^preservesState\([ \t]*this\.([A-Za-z_]\w*)[ \t]*\);?$/.exec(text)?.[1];
  if (!name) return;
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  if (!/^[ \t]+/.test(raw) || !raw.trimStart().startsWith(text))
    throw new Error('Expected a single-line notification contract');
  return name;
}

function effect(method: ts.MethodDeclaration) {
  const names = ts.getJSDocTags(method).map(notificationTag).filter(Boolean);
  if (names.length > 1) throw new Error('Expected just one notification contract');
  return names[0];
}

export function notification(method: ts.MethodDeclaration, callers: Set<ts.MethodDeclaration>, receiver: string) {
  const name = effect(method);
  if (!name) return;
  if (receiver !== 'this' || [...callers].some((caller) => effect(caller) !== name))
    throw new Error('Caller must require preservesState(this.' + name + ') on the same receiver');
  if (!ts.isClassDeclaration(method.parent)) throw new Error('Expected a class notification');
  const members = method.parent.members.filter((member) => member.name?.getText() === name);
  const fn = members[0];
  if (
    members.length !== 1 ||
    !fn ||
    !ts.isMethodDeclaration(fn) ||
    fn.modifiers?.length ||
    fn.asteriskToken ||
    fn.parameters.length ||
    !fn.body ||
    fn.body.statements.length
  )
    throw new Error('Expected an empty no-argument notification placeholder');
  return name;
}

export function isNotification(method: ts.MethodDeclaration, stmt: ts.ExpressionStatement, name: string) {
  const call = stmt.expression;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false;
  const fn = call.expression;
  if (fn.expression.kind !== ts.SyntaxKind.ThisKeyword || fn.name.text !== name) return false;
  const statements = method.body!.statements;
  const last = statements.at(-1);
  if (
    fn.questionDotToken ||
    call.questionDotToken ||
    call.arguments.length ||
    stmt !== statements.at(-2) ||
    !last ||
    !ts.isReturnStatement(last) ||
    last.expression?.kind !== ts.SyntaxKind.ThisKeyword
  )
    throw new Error('Expected a no-argument notification immediately before return this');
  return true;
}
