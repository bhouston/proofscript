import ts from 'typescript';

const names = new Set([
  'int',
  'float32',
  'float64',
  'uint8',
  'uint32',
  'NonNegativeInteger',
  'FiniteNumber',
  'NormalizedFloat',
]);

const numericWord = new RegExp('\\b(?:' + [...names].join('|') + ')\\b', 'g');

function numericBindings(source: ts.SourceFile) {
  const bound = new Set<string>();
  function add(name: ts.Identifier | undefined) {
    if (name && names.has(name.text)) bound.add(name.text);
  }
  function imports(clause: ts.ImportClause | undefined) {
    add(clause?.name);
    const bindings = clause?.namedBindings;
    if (!bindings) return;
    if (ts.isNamespaceImport(bindings)) add(bindings.name);
    else for (const member of bindings.elements) add(member.name);
  }
  for (const statement of [...source.statements, source.endOfFileToken]) {
    if (ts.isImportDeclaration(statement)) imports(statement.importClause);
    if (ts.isClassDeclaration(statement)) add(statement.name);
    // getJSDocTags only inspects the closest comment. A typedef can
    // also live in its own comment above the function's documentation.
    for (const child of statement.getChildren(source)) {
      if (!ts.isJSDoc(child)) continue;
      for (const tag of child.tags ?? []) {
        if (ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) add(tag.name);
        if (ts.isJSDocImportTag(tag)) imports(tag.importClause);
      }
    }
  }
  return bound;
}

// An isolated projection drops imports, classes and typedefs. Reject a
// conflict before a user-defined type can be mistaken for a numeric type.
export function checkNumericBindings(source: ts.SourceFile): void {
  if (!source.text.match(numericWord)) return;
  for (const name of numericBindings(source))
    throw new Error('Shadowed numeric type ' + name + ' is unsupported in isolated mode');
}

// Module-local types keep ordinary TS files and their diagnostics untouched.
// Append rather than prepend so that original source locations remain valid.
const generated = new WeakMap<ts.SourceFile, number>();
export function withNumericTypes(source: ts.SourceFile): ts.SourceFile {
  const needed = new Set(source.text.match(numericWord));
  if (!needed.size) return source;
  for (const name of numericBindings(source)) needed.delete(name);
  if (!needed.size) return source;
  const text = source.text + [...needed].map((name) => '\n/** @typedef {number} ' + name + ' */').join('');
  const result = ts.createSourceFile(source.fileName, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  generated.set(result, source.text.length);
  return result;
}

export function knownNumericType(name: string) {
  return names.has(name) ? name : undefined;
}

export function packType(type: ts.TypeNode | undefined) {
  if (type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments)
    return knownNumericType(type.typeName.text);
}

// Isolated projections work from syntax before the checker is available.
export function jsdocNumericName(type: ts.TypeNode | undefined): string | undefined {
  if (!type) return;
  if (ts.isTypeReferenceNode(type)) return packType(type);
  if (
    ts.isImportTypeNode(type) &&
    ts.isLiteralTypeNode(type.argument) &&
    ts.isStringLiteral(type.argument.literal) &&
    type.argument.literal.text === '@rattlescript/core' &&
    type.qualifier &&
    ts.isIdentifier(type.qualifier) &&
    !type.typeArguments &&
    !type.isTypeOf
  )
    return knownNumericType(type.qualifier.text);
}

export function numericAnnotationName(type: ts.TypeNode | undefined, checker: ts.TypeChecker): string | undefined {
  if (!type || ts.isImportTypeNode(type)) return jsdocNumericName(type);
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
  const binding = checker.getSymbolAtLocation(type.typeName)?.declarations?.[0];
  if (!binding) return;
  if (ts.isJSDocTypedefTag(binding)) {
    const start = generated.get(binding.getSourceFile());
    if (start !== undefined && binding.pos >= start) return jsdocNumericName(type);
    return;
  }
  if (!ts.isImportSpecifier(binding)) return;
  const module = binding.parent.parent.parent.moduleSpecifier;
  if (ts.isStringLiteral(module) && module.text === '@rattlescript/core')
    return knownNumericType((binding.propertyName ?? binding.name).text);
}
