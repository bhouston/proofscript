import ts from 'typescript';

// A fresh literal with one bigint data property is enough to instantiate
// the generic step without introducing a heap or identity into the solver.
export function contextField(type?: ts.TypeNode) {
  if (!type || !ts.isTypeLiteralNode(type) || type.members.length !== 1) return;
  const field = type.members[0];
  if (
    !ts.isPropertySignature(field) ||
    field.questionToken ||
    field.type?.kind !== ts.SyntaxKind.BigIntKeyword ||
    !field.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
    !ts.isIdentifier(field.name) ||
    field.name.text === '__proto__'
  )
    return;
  return field.name.text;
}

export function contextValue(arg: ts.Expression, field: string) {
  if (!ts.isObjectLiteralExpression(arg) || arg.properties.length !== 1) return;
  const prop = arg.properties[0];
  if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === field) return prop.initializer;
}

// The opaque context never reaches scalar lowering. A receiver can forward
// it unchanged to the step but cannot inspect, replace, or return it.
export function genericStep(node: ts.FunctionDeclaration, checker: ts.TypeChecker) {
  if (node.typeParameters?.length !== 1 || node.parameters.length !== 3) return;
  const [type] = node.typeParameters;
  const [step, value, context] = node.parameters;
  function isType(t?: ts.TypeNode) {
    return (
      t &&
      ts.isTypeReferenceNode(t) &&
      ts.isIdentifier(t.typeName) &&
      checker.getSymbolAtLocation(t.typeName)?.declarations?.[0] === type
    );
  }
  if (
    type.constraint ||
    type.default ||
    type.modifiers?.length ||
    value.type?.kind !== ts.SyntaxKind.BigIntKeyword ||
    !step.type ||
    !ts.isTypeReferenceNode(step.type) ||
    step.type.typeArguments?.length !== 1 ||
    !isType(step.type.typeArguments[0]) ||
    !isType(context.type) ||
    !ts.isIdentifier(context.name)
  )
    return;
  return context.name.text;
}
