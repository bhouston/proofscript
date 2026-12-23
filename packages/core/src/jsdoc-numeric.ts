import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** Editor types that declare the numeric names globally. */
export const globalTypes = fileURLToPath(new URL('../jsdoc.d.ts', import.meta.url));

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

const bindings = new WeakMap<ts.SourceFile, Set<string>>();
// Every type name the module binds.
function boundTypes(source: ts.SourceFile) {
  const cached = bindings.get(source);
  if (cached) return cached;
  const bound = new Set<string>();
  bindings.set(source, bound);
  function add(name: ts.Identifier | undefined) {
    if (name) bound.add(name.text);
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

function shadowed(name: string) {
  return new Error(
    'Shadowed ' + (names.has(name) ? 'numeric' : 'library') + ' type ' + name + ' is unsupported in isolated mode',
  );
}

// An isolated projection drops imports, classes and typedefs. Reject one that
// uses a name they bind before a user-defined type can be mistaken for a
// numeric type or for a type that a contract pack describes. The projection
// must already hold its contract clauses as code, since comments are ignored
// apart from their JSDoc types.
export function checkNumericBindings(
  file: string,
  projection: string,
  sources: Iterable<ts.SourceFile>,
  packTypes: ReadonlySet<string> = new Set(),
): void {
  const bound = new Set<string>();
  for (const source of sources)
    for (const name of boundTypes(source)) if (names.has(name) || packTypes.has(name)) bound.add(name);
  if (!bound.size) return;
  const parse = (text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const docs: string[] = [];
  function comment(pos: number, end: number) {
    if (projection.startsWith('/**', pos)) docs.push(projection.slice(pos, end));
  }
  function visit(node: ts.Node, prose: boolean) {
    if (ts.isJSDoc(node)) prose = true;
    else if (ts.isTypeNode(node)) prose = false;
    // Numeric names exist only as types. A pack can also declare a value, such
    // as a constructor, so every identifier with the name of a pack type counts.
    if (
      ts.isIdentifier(node) &&
      bound.has(node.text) &&
      (packTypes.has(node.text) ? !prose : ts.isTypeReferenceNode(node.parent))
    )
      throw shadowed(node.text);
    for (const child of node.getChildren()) visit(child, prose);
  }
  function collect(node: ts.Node) {
    if (ts.isJSDoc(node)) return;
    if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(projection, node.pos, comment);
      ts.forEachTrailingCommentRange(projection, node.end, comment);
    }
    for (const child of node.getChildren()) collect(child);
  }
  const code = parse(projection);
  visit(code, false);
  // TypeScript leaves JSDoc on the same line as the preceding token unattached.
  // Parsed on their own, all the comments attach to the end of the file.
  collect(code);
  visit(parse(docs.join('\n')), true);
}

// Module-local types keep ordinary TS files and their diagnostics untouched.
// Append rather than prepend so that original source locations remain valid.
const generated = new WeakMap<ts.SourceFile, number>();
export function withNumericTypes(
  source: ts.SourceFile,
  options: ts.ScriptTarget | ts.CreateSourceFileOptions = ts.ScriptTarget.ES2022,
): ts.SourceFile {
  const needed = new Set(source.text.match(numericWord));
  if (!needed.size) return source;
  for (const name of boundTypes(source)) needed.delete(name);
  if (!needed.size) return source;
  const text = source.text + [...needed].map((name) => '\n/** @typedef {number} ' + name + ' */').join('');
  const result = ts.createSourceFile(source.fileName, text, options, true, ts.ScriptKind.JS);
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
  if (ts.isTypeReferenceNode(type)) {
    const name = packType(type);
    if (name && boundTypes(type.getSourceFile()).has(name)) throw shadowed(name);
    return name;
  }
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
    if (start !== undefined && binding.pos >= start) return packType(type);
    return;
  }
  // The editor types of this package declare the same names globally.
  if (ts.isTypeAliasDeclaration(binding) && resolve(binding.getSourceFile().fileName) === globalTypes)
    return packType(type);
  if (!ts.isImportSpecifier(binding)) return;
  const module = binding.parent.parent.parent.moduleSpecifier;
  if (ts.isStringLiteral(module) && module.text === '@rattlescript/core')
    return knownNumericType((binding.propertyName ?? binding.name).text);
}
