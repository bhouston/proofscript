import { checkArrayReads } from './array-reads.js';
import { numericRefinement } from './numeric-refinement.js';
import { lostType, numericAnnotationName } from './jsdoc-numeric.js';
import { errorChecks } from './error-budget.js';
import { leaves, recordDeclaration, recordFields, recordShape, recordValues } from './records.js';
import { contextField, contextValue, genericStep } from './callback-context.js';
import { trigArity } from './float64.js';
import { standardCalls } from './isolated.js';
import { contractClass, hasContractTag, inert } from './methods.js';
import { moduleWrites } from './module-writes.js';
import {
  scalar,
  numeric,
  binary as scalarBinary,
  compoundOperator,
  convert as convertScalar,
  toText,
  type Typed,
} from './scalar.js';
import { guess, inferLoop, type Scope } from './loop-inference.js';
import { fail, findJsx, inferredInteger, jsxUnsupported, location, Unsupported } from './unsupported.js';
import {
  arrowBinding,
  checkModule,
  closed,
  constant,
  declarations,
  functionBinding,
  functionNames,
  importedValue,
  importUse,
  inertArrowBinding,
  namedConstant,
  resolveSymbol,
  typeImport,
  type CheckedFunction,
  type Constants,
  moduleSpecifier,
} from './module-scope.js';
import {
  annotatedCollection,
  arraySort,
  collectionSort,
  declared,
  numericDefaults,
  parameterSort,
  primitive,
  scalarAlias,
  type Policy,
} from './declared-sorts.js';
import { isLemma, isNative, proofOnly, refinement } from './syntax.js';
import { javascriptFile, relativePath } from './extensions.js';
import { parseRegex } from './regex.js';
import { collectionParts, declaredName, isArray, isCollection } from './ir.js';
import type {
  ArrayMethod,
  ArraySort,
  Diagnostic,
  Expr,
  ExternalCall,
  Fn,
  Location,
  Param,
  Shape,
  Sort,
  Stmt,
  StringMethod,
} from './ir.js';
import type { TrustedDeclaration } from './assumptions.js';
import { platformFile, type Libraries, type Library } from './library.js';
import { importProblem, type LibraryImport, type LibraryImports, type LibraryUse } from './library-imports.js';
import { literalDeclaration, topLevel, type Untrusted } from './untrusted.js';
import ts from 'typescript';

// Recognize the local binding (including import aliases), never the spelling
// of a call. A shadowing parameter called "requires" is not a contract.
function marker(checker: ts.TypeChecker, call: ts.CallExpression) {
  if (!ts.isIdentifier(call.expression)) return;
  const binding = checker.getSymbolAtLocation(call.expression)?.declarations?.[0];
  if (!binding || !ts.isImportSpecifier(binding) || binding.isTypeOnly) return;
  const clause = binding.parent.parent;
  const source = clause.parent.moduleSpecifier;
  if (clause.isTypeOnly || !ts.isStringLiteral(source) || source.text !== '@rattlescript/core') return;
  return (binding.propertyName ?? binding.name).text;
}

const contracted = (node: ts.Node, checker: ts.TypeChecker): boolean =>
  (ts.isCallExpression(node) && !!marker(checker, node)) ||
  !!ts.forEachChild(node, (child) => contracted(child, checker));

function increasingCallback(type: ts.TypeNode | undefined, checker: ts.TypeChecker, generic: boolean) {
  if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return false;
  const binding = checker.getSymbolAtLocation(type.typeName)?.declarations?.[0];
  if (!binding || !ts.isImportSpecifier(binding)) return false;
  const clause = binding.parent.parent;
  const source = clause.parent.moduleSpecifier;
  return (
    (clause.isTypeOnly || binding.isTypeOnly) &&
    ts.isStringLiteral(source) &&
    source.text === '@rattlescript/core' &&
    (binding.propertyName ?? binding.name).text === (generic ? 'GrowingStep' : 'IncreasingBigInt')
  );
}

function parameterName(param: ts.ParameterDeclaration, defaults = false) {
  if (param.questionToken && !param.initializer && defaults)
    fail(param, 'Optional parameters without a default are unsupported. Give the parameter a constant default');
  if (
    !ts.isIdentifier(param.name) ||
    param.dotDotDotToken ||
    param.questionToken ||
    (param.initializer && !defaults) ||
    param.modifiers?.length ||
    param.name.text === 'this'
  ) {
    return fail(param, 'Only simple required parameters are supported');
  }
  return param.name;
}

function aliasing(operation: string) {
  return (
    operation +
    ' is supported only on a local array initialized with an array literal in this function. Parameters and other bindings may be aliased'
  );
}

function elementSort(sort: ArraySort): Sort {
  return sort.slice(0, -2) as Sort;
}

// Supported String.prototype methods and the sorts of their arguments. The
// trailing argument of the two-argument search and slice methods is optional.
const stringMethods: Partial<Record<StringMethod, { args: Sort[]; required: number; result: Sort }>> = {
  charAt: { args: ['number'], required: 1, result: 'string' },
  charCodeAt: { args: ['number'], required: 1, result: 'number' },
  indexOf: { args: ['string', 'number'], required: 1, result: 'number' },
  includes: { args: ['string', 'number'], required: 1, result: 'boolean' },
  startsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  endsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  slice: { args: ['number', 'number'], required: 1, result: 'string' },
  substring: { args: ['number', 'number'], required: 1, result: 'string' },
  replace: { args: ['string', 'string'], required: 2, result: 'string' },
};

function stringType(type: ts.Type): boolean {
  return type.isUnion() ? type.types.every(stringType) : !!(type.flags & ts.TypeFlags.StringLike);
}

// Signatures are keyed by the name that functionNames gives each function.
export interface Signature {
  policy: Policy;
  returnsVoid: boolean;
  // Set for a function of a package. Its declaration has a contract and no code.
  trusted?: TrustedDeclaration;
  preconditions: number;
  declaration: CheckedFunction;
  fn: Fn;
  // Library parameters retain their original names here, even though the
  // solver sees only the individual scalar fields.
  objects: Libraries;
}

// A void entry point has a single internal completion value. It is
// never visible to the source program or emitted into JavaScript.
function complete(loc: Location): Stmt {
  return { kind: 'return', loc, expr: { kind: 'literal', loc, value: true } };
}

function convert(value: Typed, sort: Sort, node: ts.Node): Expr {
  return convertScalar(value, sort, node, fail);
}

// Admit a small syntactic subset whose runtime behaviour cannot depend on
// captures, exceptions, calls or writes. The solver still has to prove growth.
function checkCallback(
  arg: ts.Expression,
  candidate: Signature | undefined,
  checker: ts.TypeChecker,
  generic: boolean,
) {
  if (!candidate || candidate.declaration.getSourceFile() !== arg.getSourceFile())
    fail(arg, 'Expected a named callback declared in this module');
  const { declaration, fn } = candidate;
  const [input, context] = declaration.parameters;
  const field = contextField(context?.type);
  if (
    fn.spec ||
    fn.lemma ||
    declaration.parameters.length !== (generic ? 2 : 1) ||
    (generic && context?.type?.kind !== ts.SyntaxKind.BigIntKeyword && !field) ||
    input.type?.kind !== ts.SyntaxKind.BigIntKeyword ||
    fn.sort !== 'bigint' ||
    candidate.objects.size
  )
    fail(
      arg,
      generic ? 'Expected a bigint step with a bigint or readonly record context' : 'Expected a unary bigint callback',
    );
  const body = declaration.body!;
  const statements = ts.isBlock(body) ? body.statements : [];
  for (const stmt of statements.slice(0, -1)) {
    if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
      const kind = marker(checker, stmt.expression);
      if (kind === 'requires') fail(arg, 'Callback obligation failed: preconditions are unsupported');
      if (kind === 'ensures') continue;
    }
    fail(arg, 'Unsupported callback body: expected a single pure arithmetic return');
  }
  function arithmetic(node: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(node)) return arithmetic(node.expression);
    if (ts.isIdentifier(node)) {
      const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
      return binding === input || (!!context && !field && binding === context);
    }
    if (
      field &&
      ts.isPropertyAccessExpression(node) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression) &&
      checker.getSymbolAtLocation(node.expression)?.valueDeclaration === context
    )
      return node.name.text === field;
    if (ts.isBigIntLiteral(node)) return true;
    if (ts.isPrefixUnaryExpression(node)) return node.operator === ts.SyntaxKind.MinusToken && arithmetic(node.operand);
    return (
      ts.isBinaryExpression(node) &&
      ['+', '-', '*'].includes(node.operatorToken.getText()) &&
      arithmetic(node.left) &&
      arithmetic(node.right)
    );
  }
  const last = statements.at(-1);
  const result = ts.isBlock(body) ? last && ts.isReturnStatement(last) && last.expression : body;
  if (!result || !arithmetic(result)) fail(arg, 'Unsupported callback body: expected a single pure arithmetic return');
  const loc = location(arg);
  fn.growthObligation ??= loc;
  return { name: fn.name, loc, field };
}

function lowerBody(
  signature: Signature,
  signatures: Map<string, Signature>,
  checker: ts.TypeChecker,
  libs: Libraries,
  constants: Constants,
  functions: Map<ts.Declaration, string>,
  predicates: Map<ts.Declaration, string>,
  projected: boolean,
) {
  const { declaration, fn, objects, returnsVoid, policy } = signature;
  const { mixed, floating: float64 } = policy;
  checkArrayReads(declaration, checker, functions);
  const params: Scope = new Map(fn.params.map((p) => [p.name, p.sort]));
  let inContract = true;
  let inAssertion = false;
  let loopTest = false;
  // The update of each enclosing loop, innermost last, replayed before a continue.
  const tails: Stmt[][] = [];
  let quantified = false;
  // Inside an inline array callback. Only pure expressions are admitted.
  let inCallback = false;
  let callbackLocals = new Map<ts.Symbol, Typed>();
  let callbackDeclared = new Set<ts.Symbol>();
  const identifiers = new Set<string>();
  (function collectIdentifiers(node: ts.Node) {
    if (ts.isIdentifier(node)) identifiers.add(node.text);
    ts.forEachChild(node, collectIdentifiers);
  })(declaration);
  // Constants whose initializer divides two safe integers, with the divisor.
  const quotients = new Map<ts.Symbol, Expr>();
  function noteQuotient(name: ts.Identifier, { expr }: Typed) {
    // Division converts each safe-integer operand to binary64.
    if (expr.kind !== 'binary' || expr.op !== '/') return;
    const { left, right } = expr;
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol && left.kind === 'convert' && right.kind === 'convert') quotients.set(symbol, right.operand);
  }
  let callbackBinding = 0;
  function freshCallbackBinding() {
    let name: string;
    do name = '__rts_callback_' + ++callbackBinding;
    while (identifiers.has(name));
    identifiers.add(name);
    return name;
  }
  // Set by arrayValue for the one call that may produce an array result.
  let arrayCall = false;
  const ghosts = new Set<ts.Symbol>();
  // Locals written by `x.push(...)` or `x[i] = e`. Such a local must be a
  // fresh literal that never escapes, so its state can live in the environment.
  const mutated = new Set<ts.Symbol>();
  const mutable = new Set<string>();
  const collections = new Set<string>();
  (function scan(node: ts.Node) {
    const target =
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'push'
        ? node.expression.expression
        : ts.isBinaryExpression(node) &&
            node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
            ts.isElementAccessExpression(node.left)
          ? node.left.expression
          : undefined;
    const binding = target && ts.isIdentifier(target) && checker.getSymbolAtLocation(target);
    if (binding) mutated.add(binding);
    ts.forEachChild(node, scan);
  })(declaration);
  // The library fields that the function or a method contract mentions.
  const fieldsRead = new Set<string>();
  // Record values cannot escape. Only a direct field read on a known binding
  // can use one, including in the result parameter of a postcondition.
  const records = new Map<ts.Symbol, NonNullable<Fn['fields']>>();
  function bindRecord(id: ts.Identifier, fields: NonNullable<Fn['fields']>) {
    const binding = checker.getSymbolAtLocation(id);
    if (!binding) fail(id, 'Unbound record');
    records.set(binding, fields);
  }
  // Record parameters are never values. A field path names one scalar input.
  const recordParams = new Map<ts.Symbol, Shape[number]>();
  for (const entry of fn.records ?? []) {
    const param = declaration.parameters.find((p) => p.name.getText() === entry.name)!;
    recordParams.set(checker.getSymbolAtLocation(param.name)!, entry);
  }
  function recordPath(node: ts.Expression): Shape[number] | undefined {
    if (ts.isIdentifier(node)) {
      const binding = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      return binding && recordParams.get(binding);
    }
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
    const parent = recordPath(node.expression);
    if (!parent) return;
    // TypeScript has already checked the field names. A string leaf is read by text().
    if (node.questionDotToken || !ts.isPropertyAccessExpression(node) || typeof parent.sort === 'string')
      return fail(node, 'Read record fields by name, as in p.x');
    const field = parent.sort.find((f) => f.name === node.name.text)!;
    return { name: parent.name + '.' + field.name, sort: field.sort };
  }
  // A library object is never a value. A path such as `event.target` names its fields, which become
  // inputs when the path is first used, because types such as Node contain themselves.
  function objectPath(node: ts.Expression): string | undefined {
    // Every read through the path checks that it is not null.
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return objectPath(node.expression);
    if (ts.isIdentifier(node)) {
      const name = irName(node);
      return objects.has(name) ? name : undefined;
    }
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
    const owner = objectPath(node.expression);
    if (!owner) return;
    const { fields, objects: nested } = objects.get(owner)!;
    const field = nested.get(node.name.text);
    if (!field) return fields.has(node.name.text) ? undefined : fail(node, 'Expected a declared library field');
    const name = owner + '.' + node.name.text;
    if (!objects.has(name)) {
      const library = libs.get(field.type)!;
      objects.set(name, library);
      const inputs = libraryInputs(name, library, mixed, node);
      fn.params.push(...inputs);
      if (field.nullable) fn.params.push({ name: name + ' !== null', sort: 'boolean' });
      guards.set(name, [...guardOf(owner), ...(field.nullable ? [name + ' !== null'] : [])]);
      refine(inputs);
    }
    return name;
  }
  // The flags that must hold before a field of an object can be read.
  const guards = new Map<string, string[]>();
  function guardOf(path: string) {
    const flags = guards.get(path) ?? [];
    for (const flag of flags) fieldsRead.add(flag);
    return flags;
  }
  // A field with a scalar type, as the path of its object and its name. A const can name one that can be null.
  function fieldPath(node: ts.Expression): [owner: string, key: string] | undefined {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return fieldPath(node.expression);
    if (ts.isIdentifier(node)) {
      const name = irName(node);
      const dot = name.lastIndexOf('.');
      return dot > 0 && !objects.has(name) ? [name.slice(0, dot), name.slice(dot + 1)] : undefined;
    }
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
    const owner = objectPath(node.expression);
    return owner && objects.get(owner)!.fields.has(node.name.text) ? [owner, node.name.text] : undefined;
  }
  function input(loc: Location, name: string, guard: string[]): Expr {
    for (const key of [name, ...guard]) fieldsRead.add(key);
    return { loc, kind: 'var', name, ...(guard.length && { guard }) };
  }
  function fieldValue(loc: Location, [owner, key]: [string, string]): Typed {
    const { sort, nullable } = objects.get(owner)!.fields.get(key)!;
    const name = owner + '.' + key;
    return { sort, expr: input(loc, name, [...guardOf(owner), ...(nullable ? [name + ' !== null'] : [])]) };
  }
  // Whether an object or a field is there, for one that can be null.
  function presence(node: ts.Expression): Expr | undefined {
    const object = objectPath(node);
    const field = object ? undefined : fieldPath(node);
    if (object) {
      const flags = guardOf(object);
      return flags.at(-1) === object + ' !== null'
        ? input(location(node), flags.at(-1)!, flags.slice(0, -1))
        : undefined;
    }
    if (field && objects.get(field[0])!.fields.get(field[1])!.nullable)
      return input(location(node), field.join('.') + ' !== null', guardOf(field[0]));
  }
  function whole(node: ts.Expression): never {
    const hint = presence(node) ? '. Compare this one with null' : '';
    return fail(node, 'Whole library objects cannot be used as values' + hint);
  }
  // Assume the numeric type of each input.
  function refine(inputs: Param[]) {
    for (const input of inputs) {
      if (!input.refinement || input.range) continue;
      const requirement = numericRefinement(input.refinement, input.name, fn.loc, false);
      if (requirement) fn.requires.push(requirement);
    }
  }
  function proofContext() {
    return !loopTest && (inContract || inAssertion || fn.spec || fn.lemma);
  }
  // Scopes are keyed by IR name. `introduce` is the only way a source binding gets
  // one, and `irName` the only way to look one up, so a name always means the
  // binding TypeScript resolved. Globals, module bindings and locals that are
  // not declared yet have no IR name and are never found in a scope.
  // A binding that shadows an outer one gets a fresh name. The entry `#name` of a
  // scope says that `name` is taken there.
  // A const that names a library object has the path of the object as its IR name.
  const names = new Map<ts.Symbol, string>();
  let renamed = 0;
  function introduce(id: ts.Identifier, scope: Scope, allowed = false, path?: string) {
    let name = id.text;
    // Projections move code between scopes by text, so a shadowed name there could mean another binding.
    if (projected && !allowed && scope.has('#' + name)) fail(id, 'Shadowing is unsupported in isolated mode');
    while (scope.has('#' + name)) name = id.text + '#' + ++renamed;
    scope.set('#' + name, 'boolean');
    // These describe a binding of the same name in a scope that has ended.
    mutable.delete(name);
    collections.delete(name);
    names.set(checker.getSymbolAtLocation(id)!, path ?? name);
    return name;
  }
  function irName(id: ts.Identifier) {
    const binding = ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);
    return (binding && names.get(binding)) ?? '#unbound:' + id.text;
  }
  for (const parameter of declaration.parameters) introduce(parameterName(parameter, true), params);
  // The function that a name means. A name that is not a checked function has none.
  function signatureOf(node: ts.Node | undefined) {
    const name =
      node &&
      (ts.isIdentifier(node)
        ? declaredFunction(resolveSymbol(node, checker), functions)
        : functions.get(node as ts.PropertyAccessExpression));
    return name ? signatures.get(name) : undefined;
  }

  // A scalar refinement is a named predicate. Translate it into ordinary
  // obligations so calls, local writes and returns all use the same solver.
  function obligation(type: ts.TypeNode | undefined, name: string, at: ts.Node) {
    const inner =
      type && ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword ? type.type : type;
    const array = inner && ts.isArrayTypeNode(inner) ? inner : undefined;
    const numericType = numericAnnotationName(array ? array.elementType : type, checker);
    if (numericType) {
      const expr = numericRefinement(numericType, name, location(at), !!array);
      if (expr) return { expr, refinement: array ? numericType + '[]' : numericType };
    }
    if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
    const alias = resolveSymbol(type.typeName, checker)?.declarations?.[0];
    if (!alias || !ts.isTypeAliasDeclaration(alias) || !refinement(alias.getSourceFile(), alias.name.text)) return;
    if (fn.spec) fail(type, 'Specifications must use unrefined primitive types');
    const loc = location(at);
    const predicate = predicates.get(alias);
    const target = predicate && signatures.get(predicate)?.fn.params[0]?.sort;
    if (!target || isArray(target) || isCollection(target)) fail(type, 'Invalid refinement parameter');
    const actual = declared(primitive(checker.getTypeAtLocation(type), type), type, checker, policy);
    const input = convert({ sort: actual, expr: { kind: 'var', name, loc } }, target, type);
    const expr: Expr = { kind: 'call', name: predicate, args: [input], loc };
    return { expr, refinement: type.typeName.text };
  }
  function write(stmt: Stmt, type: ts.TypeNode | undefined, name: string, at: ts.Node): Stmt[] {
    const check = obligation(type, name, at);
    return check ? [stmt, { kind: 'assert', loc: location(at), ...check }] : [stmt];
  }

  function expected(node: ts.Expression, scope: Scope, sort: Sort): Expr {
    return convert(expression(node, scope), sort, node);
  }

  function external(call: ts.CallExpression, scope: Scope): ExternalCall | undefined {
    const access = call.expression;
    if (call.questionDotToken || !ts.isPropertyAccessExpression(access) || access.questionDotToken) return;
    const path = objectPath(access.expression);
    const object = path ? objects.get(path) : undefined;
    const receiver = path ?? access.expression.getText();
    const global = receiver === 'Math' ? 'Math' : receiver === 'Number' ? 'NumberConstructor' : undefined;
    const spec = (object ?? (global && libs.get(global)))?.external.get(access.name.text);
    if (!spec) return;
    if (!object && !checker.getSymbolAtLocation(access.expression)?.valueDeclaration?.getSourceFile().hasNoDefaultLib)
      fail(call, 'Expected the global ' + receiver + ' object');
    if (!mixed && spec.float64 !== float64)
      fail(call, spec.name + ' requires ' + (spec.float64 ? 'float64' : 'safe-integer') + ' mode');
    if (inContract || inAssertion || quantified || fn.spec || fn.lemma)
      fail(call, 'External methods are only supported in executable code');
    const required = spec.params.filter((p) => !p.optional).length;
    if (call.typeArguments || call.arguments.length < required || call.arguments.length > spec.params.length)
      fail(call, 'Invalid argument count for ' + spec.name);
    for (const key of [...spec.fields].map((field) => receiver + '.' + field)) fieldsRead.add(key);
    const args = call.arguments.map((arg, i) => expected(arg, scope, spec.params[i]!.sort));
    return { kind: 'external', loc: location(call), receiver, spec, args, ...(path && { guard: guardOf(path) }) };
  }

  // Integer results of string operations keep the numeric sort of the mode.
  function integer(expr: Expr): Typed {
    if (!float64 || mixed) return { sort: 'number', expr };
    return { sort: 'float64', expr: { kind: 'convert', target: 'float64', operand: expr, loc: expr.loc } };
  }

  function text(node: ts.Expression, scope: Scope): Typed | undefined {
    const loc = location(node);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      return { sort: 'string', expr: { kind: 'literal', loc, value: node.text } };
    if (ts.isTemplateExpression(node)) {
      let expr: Expr = { kind: 'literal', loc, value: node.head.text };
      for (const span of node.templateSpans) {
        const part = toText(expression(span.expression, scope), span.expression, fail);
        expr = { kind: 'binary', op: '+', loc, left: expr, right: part };
        expr = { kind: 'binary', op: '+', loc, left: expr, right: { kind: 'literal', loc, value: span.literal.text } };
      }
      return { sort: 'string', expr };
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'String' &&
      !signatureOf(node.expression)
    ) {
      const [arg] = node.arguments;
      if (
        !checker.getSymbolAtLocation(node.expression)?.valueDeclaration?.getSourceFile().hasNoDefaultLib ||
        node.questionDotToken ||
        node.typeArguments ||
        node.arguments.length !== 1 ||
        ts.isSpreadElement(arg!)
      )
        fail(node, 'Expected String(x) with the global String and one argument');
      return { sort: 'string', expr: toText(expression(arg!, scope), arg!, fail) };
    }
    const access =
      ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
        ? node
        : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          ? node.expression
          : undefined;
    if (!access) return;
    const call = access === node ? undefined : (node as ts.CallExpression);
    if (ts.isRegularExpressionLiteral(access.expression)) {
      if (
        !call ||
        !ts.isPropertyAccessExpression(access) ||
        access.name.text !== 'test' ||
        access.questionDotToken ||
        call.questionDotToken ||
        call.typeArguments ||
        call.arguments.length !== 1
      )
        fail(node, 'Only regex.test(s) with a regular expression literal and a string argument is supported');
      const regex = access.expression.text;
      try {
        parseRegex(regex);
      } catch (error) {
        fail(access.expression, (error as Error).message);
      }
      const args = [expected(call.arguments[0]!, scope, 'string')];
      return { sort: 'boolean', expr: { kind: 'string', loc, method: 'test', regex, args } };
    }
    if (call && ts.isPropertyAccessExpression(access) && access.name.text === 'toString' && !call.arguments.length)
      if (!stringType(checker.getTypeAtLocation(access.expression)))
        fail(node, 'toString() is unsupported. Use String(x)');
    if (!stringType(checker.getTypeAtLocation(access.expression))) {
      // Report the unsupported method in `s.split(',')[0]`, not the outer access.
      const inner = access.expression;
      if (
        ts.isCallExpression(inner) &&
        ts.isPropertyAccessExpression(inner.expression) &&
        stringType(checker.getTypeAtLocation(inner.expression.expression))
      )
        expression(inner, scope);
      return;
    }
    if (access.questionDotToken || call?.questionDotToken) fail(node, 'Optional chaining on strings is unsupported');
    if (ts.isElementAccessExpression(access)) {
      const args = [expected(access.expression, scope, 'string'), expected(access.argumentExpression, scope, 'number')];
      return { sort: 'string', expr: { kind: 'string', loc, method: 'index', args } };
    }
    const name = access.name.text;
    if (!call) {
      if (name !== 'length') fail(node, `String property ${name} is unsupported`);
      return integer({ kind: 'string', loc, method: 'length', args: [expected(access.expression, scope, 'string')] });
    }
    const shape = Object.hasOwn(stringMethods, name) ? stringMethods[name as StringMethod] : undefined;
    if (!shape) return fail(node, `String method ${name} is unsupported`);
    if (call.typeArguments || call.arguments.length < shape.required || call.arguments.length > shape.args.length)
      fail(node, `Invalid argument count for String method ${name}`);
    if (name === 'replace') {
      // A `$` in the replacement selects a GetSubstitution pattern, which is not modeled.
      const replacement = call.arguments[1]!;
      if (
        !(ts.isStringLiteral(replacement) || ts.isNoSubstitutionTemplateLiteral(replacement)) ||
        replacement.text.includes('$')
      )
        fail(replacement, 'String method replace needs a string literal replacement without $');
    }
    const receiver = expected(access.expression, scope, 'string');
    const args = call.arguments.map((arg, i) => expected(arg, scope, shape.args[i]!));
    const expr: Expr = { kind: 'string', loc, method: name as StringMethod, args: [receiver, ...args] };
    return shape.result === 'number' ? integer(expr) : { sort: shape.result, expr };
  }

  function arrayOf(sort: Sort, node: ts.Node): ArraySort {
    if (sort === 'boolean' || sort === 'string') return fail(node, 'Array elements must be bigint or numeric');
    return (sort + '[]') as ArraySort;
  }

  // Lower a pure callback block to a conditional expression. Sequencing the
  // initializer separately retains its checks even if the binding is unused.
  function callbackBody(body: ts.ConciseBody, scope: Scope, callbackStatements?: readonly ts.Statement[]): Typed {
    if (!ts.isBlock(body)) return expression(body, scope);
    // Branch lowering duplicates continuations, so bound the expression tree.
    let complexity = 0;
    function count(node: ts.Node) {
      if (ts.isIfStatement(node)) complexity++;
      ts.forEachChild(node, count);
    }
    for (const callbackStatement of callbackStatements ?? body.statements) count(callbackStatement);
    if (complexity > 8) fail(body, 'Array callback has too many branches');
    const initial = callbackLocals;
    const declaredBefore = callbackDeclared;
    callbackDeclared = new Set(declaredBefore);
    function collectLocals(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        const symbol = checker.getSymbolAtLocation(node.name);
        if (symbol) callbackDeclared.add(symbol);
      }
      ts.forEachChild(node, collectLocals);
    }
    for (const callbackStatement of callbackStatements ?? body.statements) collectLocals(callbackStatement);
    function lowerCallback(items: readonly ts.Statement[], locals: Map<ts.Symbol, Typed>): Typed {
      const [first, ...rest] = items;
      if (!first) return fail(body, 'Array callback must return a value on every path');
      callbackLocals = locals;
      if (ts.isReturnStatement(first) && first.expression) return expression(first.expression, scope);
      if (ts.isBlock(first)) return lowerCallback([...first.statements, ...rest], locals);
      if (ts.isIfStatement(first)) {
        const test = expected(first.expression, scope, 'boolean');
        const yes = lowerCallback([first.thenStatement, ...rest], new Map(locals));
        const no = lowerCallback(first.elseStatement ? [first.elseStatement, ...rest] : rest, new Map(locals));
        const sort = yes.sort === no.sort ? yes.sort : numeric(yes.sort) && numeric(no.sort) ? 'float64' : undefined;
        if (!sort) return fail(first, `Expected ${yes.sort}, got ${no.sort}`);
        return {
          sort,
          expr: {
            kind: 'conditional',
            loc: location(first),
            test,
            yes: convert(yes, sort, first),
            else: convert(no, sort, first),
          },
        };
      }
      if (
        ts.isVariableStatement(first) &&
        (first.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const
      ) {
        const bindings = first.declarationList.declarations;
        function bind(index: number, env: Map<ts.Symbol, Typed>): Typed {
          if (index === bindings.length) return lowerCallback(rest, env);
          const d = bindings[index]!;
          if (!ts.isIdentifier(d.name) || !d.initializer)
            return fail(d, 'Array callback locals need a simple const initializer');
          const outer = scope.get(d.name.text);
          if (projected && scope.has('#' + d.name.text) && (!outer || isArray(outer) || isCollection(outer)))
            return fail(d, 'Shadowing is supported only for scalar locals in isolated mode');
          callbackLocals = env;
          let value = expression(d.initializer, scope);
          const annotation = d.type ?? ts.getJSDocType(d);
          if (annotation) {
            if (
              !numericAnnotationName(annotation, checker) &&
              ![
                ts.SyntaxKind.NumberKeyword,
                ts.SyntaxKind.BigIntKeyword,
                ts.SyntaxKind.BooleanKeyword,
                ts.SyntaxKind.StringKeyword,
              ].includes(annotation.kind)
            )
              return fail(annotation, 'Array callback locals support only primitive or built-in numeric annotations');
            const sort = declared(primitive(checker.getTypeAtLocation(d), d), annotation, checker, policy);
            value = { sort, expr: convert(value, sort, d) };
          }
          const symbol = checker.getSymbolAtLocation(d.name);
          if (!symbol) return fail(d, 'Unbound array callback local');
          noteQuotient(d.name, value);
          const name = freshCallbackBinding();
          const check = obligation(annotation, name, d);
          const next = new Map(env).set(symbol, { sort: value.sort, expr: { kind: 'var', loc: location(d), name } });
          const result = bind(index + 1, next);
          const loc = location(d);
          return {
            sort: result.sort,
            expr: { kind: 'binding', loc, name, value: value.expr, body: result.expr, ...(check && { check }) },
          };
        }
        return bind(0, locals);
      }
      if (ts.isExpressionStatement(first))
        return fail(first, 'Unsupported statement or write in array callback: ' + first.expression.getText());
      return fail(first, 'Array callbacks support only const declarations, if statements and returns');
    }
    try {
      return lowerCallback(callbackStatements ?? body.statements, new Map(initial));
    } finally {
      callbackLocals = initial;
      callbackDeclared = declaredBefore;
    }
  }

  // Lower an inline pure arrow over a readonly dense array. The body is a
  // single expression evaluated for every index, so its obligations are
  // checked for all elements, including ones after a short-circuit.
  function iterate(
    node: ts.CallExpression,
    scope: Scope,
    name: string,
    sort: ArraySort,
    method: string,
    target?: Sort,
  ) {
    const loc = location(node);
    if (method === 'find')
      fail(node, 'Array find is unsupported because its result can be undefined. Use findIndex and an indexed read');
    if (method === 'reduceRight') fail(node, 'Array reduceRight is unsupported. Use reduce');
    if (method === 'push')
      fail(node, mutable.has(name) ? 'Call push only as a statement; its result is unsupported' : aliasing('push'));
    if (!['every', 'some', 'findIndex', 'map', 'filter'].includes(method))
      fail(node, 'Unsupported array method ' + method + '. Expected every, some, findIndex, map, filter or reduce');
    const arrow = node.arguments[0];
    if (
      node.typeArguments ||
      node.arguments.length !== 1 ||
      !arrow ||
      !ts.isArrowFunction(arrow) ||
      arrow.modifiers?.length ||
      arrow.typeParameters ||
      arrow.parameters.length < 1 ||
      arrow.parameters.length > 2
    )
      return fail(
        node,
        'Expected ' + method + '((x) => e) or ' + method + '((x, i) => e) with one inline arrow and no thisArg',
      );
    const body = arrow.body;
    const inner = new Map(scope);
    const [element, position] = arrow.parameters.map((p) => introduce(parameterName(p), inner));
    inner.set(element!, elementSort(sort));
    if (position) inner.set(position, 'number');
    const saved = [quantified, inCallback];
    quantified = inCallback = true;
    let value: Typed;
    try {
      const wanted = method === 'map' ? target : 'boolean';
      value = callbackBody(body, inner);
      if (wanted) value = { sort: wanted, expr: convert(value, wanted, body) };
    } finally {
      [quantified, inCallback] = saved;
    }
    const result = method === 'map' ? arrayOf(value.sort, body) : method === 'filter' ? sort : undefined;
    const expr: Expr = {
      kind: 'iterate',
      loc,
      method: method as ArrayMethod,
      name,
      element: element!,
      ...(position && { position }),
      body: value.expr,
      ...(result && { sort: result }),
    };
    return { sort: result, expr };
  }

  // A declaration that makes an integer literal an ordinary number. Under
  // `@numeric int`, only float64 has that meaning.
  function numericDeclaration(keyword: 'let' | 'const', name: string, value: ts.Expression) {
    const type = policy.defaultSort === 'float64' ? 'number' : 'float64';
    return javascriptFile.test(value.getSourceFile().fileName)
      ? `/** @type {${type}} */ ${keyword} ${name} = ${value.getText()}; on its own line`
      : `${keyword} ${name}: ${type} = ${value.getText()}`;
  }

  // A left fold with an explicit initial value. The callback may start with
  // invariant(...) clauses over the accumulator, the index and captured values.
  // They describe the state before visiting each index, and at the end.
  function reduce(node: ts.CallExpression, scope: Scope, name: string, sort: ArraySort): Typed {
    const loc = location(node);
    const [arrow, initial] = node.arguments;
    if (node.arguments.length !== 2 || !initial)
      return fail(node, 'Expected reduce((acc, x) => e, init) with an explicit initial value');
    if (
      node.typeArguments ||
      !arrow ||
      !ts.isArrowFunction(arrow) ||
      arrow.modifiers?.length ||
      arrow.typeParameters ||
      arrow.parameters.length < 2 ||
      arrow.parameters.length > 3
    )
      return fail(node, 'Expected reduce((acc, x) => e, init) or reduce((acc, x, i) => e, init) with an inline arrow');
    const init = expression(initial, scope);
    const state = new Map(scope);
    const [acc, element, position] = arrow.parameters.map((p) => introduce(parameterName(p), state));
    state.set(acc!, init.sort);
    if (position) state.set(position, 'number');
    const invariants: Expr[] = [];
    let statements: readonly ts.Statement[] | undefined;
    if (ts.isBlock(arrow.body)) {
      let count = 0;
      for (const annotation of arrow.body.statements) {
        const call =
          ts.isExpressionStatement(annotation) && ts.isCallExpression(annotation.expression)
            ? annotation.expression
            : undefined;
        if (!call || marker(checker, call) !== 'invariant') break;
        if (call.questionDotToken || call.arguments.length !== 1)
          return fail(annotation, 'Expected invariant with one argument');
        const saved = [inContract, quantified, inCallback];
        inContract = quantified = inCallback = true;
        try {
          invariants.push(expected(call.arguments[0]!, state, 'boolean'));
        } finally {
          [inContract, quantified, inCallback] = saved;
        }
        count++;
      }
      statements = arrow.body.statements.slice(count);
    }
    const saved = [quantified, inCallback];
    quantified = inCallback = true;
    let next: Expr;
    try {
      next = convert(
        callbackBody(arrow.body, new Map(state).set(element!, elementSort(sort)), statements),
        init.sort,
        arrow.body,
      );
      if (next.kind === 'convert' && next.target === 'number' && ts.isNumericLiteral(initial))
        next = {
          ...next,
          message: `Conversion to int requires a safe integer. ${arrow.parameters[0]!.name.getText()} ${inferredInteger} because reduce starts at ${initial.getText()}. To let it hold any number, write ${numericDeclaration('const', 'start', initial)} and pass start to reduce`,
        };
    } finally {
      [quantified, inCallback] = saved;
    }
    return {
      sort: init.sort,
      expr: {
        kind: 'reduce',
        loc,
        name,
        acc: acc!,
        element: element!,
        ...(position && { position }),
        init: init.expr,
        body: next,
        invariants,
      },
    };
  }

  // Array-valued expressions: a binding, a dense literal, map, or a call to a
  // function with an array result. Returns undefined for anything else.
  function arrayValue(
    original: ts.Expression,
    scope: Scope,
    target?: ArraySort,
    returning = false,
  ): { sort: ArraySort; expr: Expr } | undefined {
    let node = original;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    const loc = location(node);
    let result: { sort: ArraySort; expr: Expr } | undefined;
    const callee = ts.isCallExpression(node) ? signatureOf(node.expression) : undefined;
    if (callee) {
      const sort = callee.fn.arrayResult;
      if (!sort) return;
      arrayCall = true;
      result = { sort, expr: expression(node, scope).expr };
    } else if (ts.isIdentifier(node)) {
      const name = irName(node);
      const sort = scope.get(name);
      if (!isArray(sort)) return;
      if (mutable.has(name) && !returning)
        fail(node, 'A mutable local array cannot be aliased. Return it or read it with .length and indexing');
      result = { sort, expr: { kind: 'array', loc, name } };
    } else if (ts.isArrayLiteralExpression(node)) {
      const values = node.elements.map((e) => {
        if (ts.isSpreadElement(e) || ts.isOmittedExpression(e))
          fail(e, 'Expected a dense array literal without spreads');
        return expression(e, scope);
      });
      const sort = target ?? (values[0] ? arrayOf(values[0].sort, node) : undefined);
      if (!sort) return fail(node, 'Annotate the element type of an empty array literal');
      const converted = values.map((v, i) => convert(v, elementSort(sort), node.elements[i]!));
      result = { sort, expr: { kind: 'elements', loc, sort, values: converted } };
    } else if (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      ts.isIdentifier(node.expression.expression) &&
      (node.expression.name.text === 'map' || node.expression.name.text === 'filter')
    ) {
      const name = irName(node.expression.expression);
      const method = node.expression.name.text;
      const sort = scope.get(name);
      if (!isArray(sort)) return;
      const mapped = iterate(
        node,
        scope,
        name,
        sort,
        method,
        method === 'map' && target ? elementSort(target) : undefined,
      );
      result = { sort: mapped.sort!, expr: mapped.expr };
    } else return;
    if (target && result.sort !== target) fail(original, 'Expected readonly ' + target);
    return result;
  }

  function expression(node: ts.Expression, scope: Scope, lemmaStatement = false, bind?: string): Typed {
    const loc = location(node);
    const wantArray = arrayCall;
    arrayCall = false;
    const named = namedConstant(node, checker, constants);
    if (named) return expression(named.initializer!, new Map());
    let inner: ts.Expression = node;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (
      ts.isNonNullExpression(inner) ||
      (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      const call = ts.isNonNullExpression(inner) ? inner.expression : inner.left;
      const read = collectionRead(call, scope, ts.isNonNullExpression(inner) ? null! : inner.right);
      if (read) return read;
      const field = fieldPath(call);
      const test = field && presence(call);
      if (field && test) {
        const value = fieldValue(loc, field);
        if (ts.isNonNullExpression(inner)) return value;
        const other = expected(inner.right, scope, value.sort);
        return { sort: value.sort, expr: { kind: 'conditional', test, yes: value.expr, else: other, loc } };
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      // Under strict null checks a left operand of a non-nullable primitive
      // type is the value. The right operand never runs.
      const type = checker.getTypeAtLocation(node.left);
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || checker.getNonNullableType(type) !== type)
        fail(node, 'Nullish coalescing needs a left operand whose type excludes null and undefined');
      return expression(node.left, scope);
    }
    if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) {
      const nil = (side: ts.Expression) => side.kind === ts.SyntaxKind.NullKeyword;
      const present = nil(node.right) ? presence(node.left) : nil(node.left) ? presence(node.right) : undefined;
      if (present)
        return {
          sort: 'boolean',
          expr: node.operatorToken.getText()[0] === '!' ? present : { kind: 'unary', op: '!', operand: present, loc },
        };
    }
    const simple = scalar(node, loc, float64, mixed, (child) => expression(child, scope), fail);
    if (simple) return simple;
    const string = text(node, scope);
    if (string) return string;
    if (
      float64 &&
      ts.isPropertyAccessExpression(node) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Math' &&
      node.name.text === 'PI'
    ) {
      if (!checker.getSymbolAtLocation(node.expression)?.valueDeclaration?.getSourceFile().hasNoDefaultLib)
        fail(node, 'Expected the global Math object');
      return { sort: 'float64', expr: { loc, kind: 'literal', floating: true, value: Math.PI } };
    }
    const path = recordPath(node);
    if (path) {
      if (typeof path.sort !== 'string')
        fail(node, 'Pass a record directly to a verified function or read its fields by name');
      return { sort: path.sort, expr: { loc, kind: 'var', name: path.name } };
    }
    if (ts.isIdentifier(node)) {
      if (objectPath(node)) whole(node);
      const named = fieldPath(node);
      if (named) return fieldValue(loc, named);
      const binding = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const callbackLocal = binding && callbackLocals.get(binding);
      if (callbackLocal) return callbackLocal;
      if (binding && callbackDeclared.has(binding)) fail(node, 'Callback local used before its declaration');
      if (binding && ghosts.has(binding) && !proofContext()) fail(node, 'Ghost values cannot affect executable code');
      if (
        float64 &&
        (node.text === 'NaN' || node.text === 'Infinity') &&
        binding?.valueDeclaration?.getSourceFile().hasNoDefaultLib
      )
        return {
          sort: 'float64',
          expr: { kind: 'literal', loc, floating: true, value: node.text === 'NaN' ? NaN : Infinity },
        };
      const name = irName(node);
      const sort = scope.get(name);
      if (!sort) return fail(node, `Unknown or unsupported variable '${node.text}'`);
      if (isArray(sort)) fail(node, 'Arrays support only .length and indexed reads');
      if (isCollection(sort))
        fail(node, 'Use a Map or Set only through size, has, get and its update methods. It cannot be aliased');
      return { sort, expr: { loc, kind: 'var', name } };
    }
    const accessed =
      (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) && !node.questionDotToken
        ? objectPath(node.expression)
        : undefined;
    if (accessed) {
      const object = objects.get(accessed)!;
      if (ts.isElementAccessExpression(node) && object.elements) {
        const offset = expected(node.argumentExpression, scope, 'number');
        return {
          sort: 'number',
          expr: {
            kind: 'read',
            loc,
            name: accessed,
            offset,
            method: 'indexed read',
            spec: { ...object.elements, width: 1 },
            guard: guardOf(accessed),
          },
        };
      }
      const key = ts.isPropertyAccessExpression(node) ? node.name.text : '';
      if (object.objects.has(key)) whole(node);
      if (!object.fields.has(key)) return fail(node, 'Expected a declared library field');
      return fieldValue(loc, [accessed, key]);
    }
    if (
      (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression)
    ) {
      const name = irName(node.expression);
      const spelling = node.expression.text;
      if (isCollection(scope.get(name))) {
        if (ts.isPropertyAccessExpression(node) && node.name.text === 'size')
          return { sort: 'number', expr: { kind: 'size', loc, name } };
        fail(node, 'A Map or Set supports only size, has, get, set, add, delete and clear');
      }
      const fields = records.get(checker.getSymbolAtLocation(node.expression)!);
      if (fields && ts.isPropertyAccessExpression(node)) {
        const field = fields.find((f) => f.name === node.name.text);
        if (!field) return fail(node, 'Unknown record field');
        return {
          sort: field.sort,
          expr: { kind: 'var', name: name + '.' + field.name, loc, ...(field.payload && { guard: [name + '.ok'] }) },
        };
      }
      if (spelling === 'Number' && ts.isPropertyAccessExpression(node)) {
        const key = node.name.text;
        const hasIntrinsic = libs.get('NumberConstructor')?.intrinsics?.has(key);
        if (
          (float64 &&
            (key === 'MAX_VALUE' ||
              key === 'MIN_VALUE' ||
              key === 'EPSILON' ||
              key === 'NaN' ||
              key === 'POSITIVE_INFINITY' ||
              key === 'NEGATIVE_INFINITY')) ||
          // Exact in every mode, so no contract pack is needed.
          key === 'MIN_SAFE_INTEGER' ||
          key === 'MAX_SAFE_INTEGER'
        ) {
          const binding = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
          if (!binding || !binding.getSourceFile().hasNoDefaultLib) fail(node, 'Expected the global Number object');
          const floating = float64 && (!mixed || !Number.isSafeInteger(Number[key]));
          return {
            sort: floating ? 'float64' : 'number',
            expr: {
              kind: 'literal',
              loc,
              floating,
              value: Number[key],
              intrinsic: hasIntrinsic ? 'NumberConstructor.' + key : undefined,
            },
          };
        }
      }
      const sort = scope.get(name);
      if (spelling === 'Number' && !sort && ts.isPropertyAccessExpression(node))
        fail(node, `Number.${node.name.text} is unsupported in this mode. Try --float64`);
      if (!isArray(sort)) fail(node, 'Expected a readonly array parameter');
      if (ts.isPropertyAccessExpression(node)) {
        if (node.name.text !== 'length') fail(node, 'Unsupported array property');
        return { sort: 'number', expr: { loc, kind: 'length', name } };
      }
      const index = expected(node.argumentExpression, scope, 'number');
      return {
        sort: elementSort(sort),
        expr: { loc, kind: 'index', name, index },
      };
    }
    // `m.f(x)` for a namespace import is a call of `f`, whatever the two names are.
    const member = ts.isCallExpression(node) && functions.has(node.expression as ts.PropertyAccessExpression);
    if (
      !member &&
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      (ts.isIdentifier(node.expression.expression) || objectPath(node.expression.expression))
    ) {
      const receiver = node.expression.expression;
      const name = receiver.getText();
      const bound = objectPath(receiver) ?? irName(receiver as ts.Identifier);
      const method = node.expression.name.text;
      const receiverSort = scope.get(bound);
      if (isCollection(receiverSort)) return collectionRead(node, scope)!;
      if (isArray(receiverSort)) {
        if (method === 'map' || method === 'filter')
          fail(node, 'Bind a ' + method + ' result directly to a const or return it');
        if (method === 'reduce') return reduce(node, scope, bound, receiverSort);
        const { expr } = iterate(node, scope, bound, receiverSort, method);
        return { sort: (expr as { method: string }).method === 'findIndex' ? 'number' : 'boolean', expr };
      }
      // Specifications can refer to deterministic results. Executable calls still
      // go through the ES pack's domain obligation.
      if (float64 && proofContext() && name === 'Math' && (method === 'sqrt' || trigArity(method))) {
        if (!checker.getSymbolAtLocation(receiver)?.valueDeclaration?.getSourceFile().hasNoDefaultLib)
          fail(node, 'Expected the global Math object');
        if (node.arguments.length !== (trigArity(method) || 1)) fail(node, 'Incorrect arity for Math.' + method);
        const args = node.arguments.map((arg) => expected(arg, scope, 'float64'));
        return { sort: 'float64', expr: { kind: 'math', loc, method, args } };
      }
      if (float64 && name === 'Object' && method === 'is') {
        if (!checker.getSymbolAtLocation(receiver)?.valueDeclaration?.getSourceFile().hasNoDefaultLib)
          fail(node, 'Expected the global Object object');
        if (node.arguments.length !== 2) fail(node, 'Expected two operands for Object.is');
        const [left, right] = node.arguments.map((arg) => expected(arg, scope, 'float64'));
        return { sort: 'boolean', expr: { kind: 'binary', op: 'is', loc, left, right } };
      }
      if (
        name === 'Number' &&
        method.startsWith('is') &&
        (libs.get('NumberConstructor')?.intrinsics?.has(method) ||
          (mixed && ['isNaN', 'isFinite', 'isInteger', 'isSafeInteger'].includes(method)))
      ) {
        const binding = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
        if (!binding || !binding.getSourceFile().hasNoDefaultLib) fail(node, 'Expected the global Number object');
        if (node.arguments.length !== 1) fail(node, 'Expected one argument to Number.' + method);
        const args = [expression(node.arguments[0]!, scope).expr];
        return { sort: 'boolean', expr: { kind: 'math', loc, method, args } };
      }
      let quotient = node.arguments[0];
      while (quotient && ts.isParenthesizedExpression(quotient)) quotient = quotient.expression;
      const rounding = ['floor', 'ceil', 'trunc', 'round'].includes(method);
      const division =
        rounding &&
        node.arguments.length === 1 &&
        ts.isBinaryExpression(quotient) &&
        quotient.operatorToken.kind === ts.SyntaxKind.SlashToken
          ? quotient
          : undefined;
      const local = rounding && quotient && ts.isIdentifier(quotient) && checker.getSymbolAtLocation(quotient);
      // Math.round needs an exact quotient, so the divisor must be a power of two.
      const exact = (divisor: Expr) => {
        const value = divisor.kind === 'literal' ? Number(divisor.value) : NaN;
        return method !== 'round' || (value >= 1 && 2 ** Math.round(Math.log2(value)) === value);
      };
      if (
        name === 'Math' &&
        (libs.get('Math')?.intrinsics?.has(method) ||
          division ||
          // Exactly modeled in every mode, including -0 and NaN for binary64.
          ['abs', 'sign', 'min', 'max'].includes(method) ||
          (mixed && ['fround', 'round', 'trunc', 'floor', 'ceil'].includes(method)))
      ) {
        const binding = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
        if (!binding || !binding.getSourceFile().hasNoDefaultLib) fail(node, 'Expected the global Math object');

        const variadic = method === 'min' || method === 'max';
        const arity = method === 'imul' ? 2 : 1;
        if (variadic ? node.arguments.length < 1 : node.arguments.length !== arity)
          fail(node, 'Invalid argument count for Math.' + method);
        if (division) {
          // Rounding the binary64 quotient of two safe integers is exact.
          // See integerQuotient in engine.ts.
          const left = expression(division.left, scope);
          const right = expression(division.right, scope);
          if (left.sort === 'number' && right.sort === 'number' && exact(right.expr)) {
            const args: Expr[] = [
              { kind: 'binary', loc: location(division), op: '/', left: left.expr, right: right.expr },
            ];
            return { sort: 'number', expr: { kind: 'math', loc, method, args, quotient: true } };
          }
          const value = scalarBinary(
            division,
            location(division),
            '/',
            division.left,
            left,
            division.right,
            right,
            float64,
            mixed,
            fail,
          );
          return {
            sort: 'float64',
            expr: { kind: 'math', loc, method, args: [convertScalar(value, 'float64', division, fail)] },
          };
        }
        const operands = node.arguments.map((arg) => expression(arg, scope));
        const divisor = local && quotients.get(local);
        if (divisor && exact(divisor))
          return { sort: 'number', expr: { kind: 'math', loc, method, args: [operands[0]!.expr], quotient: true } };
        const floating =
          method === 'fround' || operands.some((value) => value.sort === 'float64' || value.sort === 'float32');
        if (floating && !['abs', 'sign', 'min', 'max', 'fround', 'round', 'trunc', 'floor', 'ceil'].includes(method))
          fail(node, 'Unsupported float64 Math.' + method);
        const args = operands.map((value, i) => convert(value, floating ? 'float64' : 'number', node.arguments[i]));
        return {
          sort: method === 'fround' ? 'float32' : floating ? 'float64' : 'number',
          expr: { kind: 'math', loc, method, args },
        };
      }
      const call = external(node, scope);
      if (call) {
        if (call.spec.sort === 'void') return fail(node, 'Void method requires a standalone statement');
        return { sort: call.spec.sort, expr: call };
      }
      const spec = objects.get(bound)?.methods.get(method);
      if (!spec) {
        const type = checker.getTypeAtLocation(receiver).getSymbol()?.name ?? name;
        fail(node, `Unsupported library method ${type}.${method}`);
      }
      if (!spec.encoding && (inContract || inAssertion || fn.spec))
        fail(node, 'Unmodeled library reads inside contracts are unsupported');
      if (node.arguments.length !== 1 && !(spec.littleEndian && node.arguments.length === 2))
        fail(node, 'Invalid argument count for ' + method);
      const offset = expected(node.arguments[0]!, scope, 'number');
      const littleEndian = node.arguments[1] && expected(node.arguments[1], scope, 'boolean');
      return {
        sort: 'number',
        expr: { loc, kind: 'read', name: bound, method, offset, littleEndian, spec, guard: guardOf(bound) },
      };
    }
    if (ts.isCallExpression(node) && (member || ts.isIdentifier(node.expression)) && !node.questionDotToken) {
      const op = marker(checker, node);
      if (op && errorChecks.includes(op)) {
        if (!float64 || !proofContext()) fail(node, 'Expected a binary64 proof context');
        const budget = node.arguments.at(-1);
        if (
          node.arguments.length !== (op === 'withinMidpoint' ? 4 : 3) ||
          !budget ||
          !ts.isNumericLiteral(budget) ||
          !Number.isFinite(Number(budget.text)) ||
          (op === 'withinUlps' && !Number.isSafeInteger(Number(budget.text)))
        )
          fail(node, 'Expected explicit nonnegative finite literal tolerance (safe integer for ULP)');
        const args = node.arguments.map((arg) => expected(arg, scope, 'float64'));
        return { sort: 'boolean', expr: { kind: 'math', loc, method: op, args } };
      }
      if (op === 'forall' || op === 'exists') {
        if (float64 && !mixed) fail(node, 'Quantifiers need integer bounds and are unsupported in float64 mode');
        if (!proofContext()) fail(node, 'Quantifiers are proof-only');
        const [lo, hi, predicate] = node.arguments;
        if (
          node.arguments.length !== 3 ||
          !ts.isArrowFunction(predicate) ||
          predicate.parameters.length !== 1 ||
          predicate.modifiers?.length ||
          predicate.typeParameters ||
          ts.isBlock(predicate.body)
        )
          return fail(node, 'Expected a bounded quantifier with a one-parameter expression predicate');
        const param = parameterName(predicate.parameters[0]);
        if (primitive(checker.getTypeAtLocation(param), param) !== 'number')
          fail(param, 'Expected a numeric quantifier index');
        const range = new Map(scope);
        const index = introduce(param, range);
        const saved = quantified;
        quantified = true;
        const start = expected(lo, scope, 'number');
        const upper = expected(hi, scope, 'number');
        const body = expected(predicate.body, range.set(index, 'number'), 'boolean');
        quantified = saved;
        return { sort: 'boolean', expr: { kind: 'quantifier', loc, op, name: index, lower: start, upper, body } };
      }
      if (fn.callback && checker.getSymbolAtLocation(node.expression)?.valueDeclaration === declaration.parameters[0]) {
        if (fn.callbackContext) {
          const context = node.arguments[1];
          if (
            !context ||
            !ts.isIdentifier(context) ||
            checker.getSymbolAtLocation(context)?.valueDeclaration !== declaration.parameters[2]
          )
            fail(node, 'Forward the unchanged callback context');
        }
        if (proofContext() || loopTest || node.arguments.length !== (fn.callbackContext ? 2 : 1))
          fail(node, 'Expected one bigint callback argument in executable code');
        return {
          sort: 'bigint',
          expr: { kind: 'increase', loc, operand: expected(node.arguments[0], scope, 'bigint') },
        };
      }
      const target = signatureOf(node.expression);
      if (!target) return fail(node, 'Only direct calls to verified functions are supported');
      if (target.fn.lemma) {
        if (!lemmaStatement) fail(node, 'Call a lemma only as a standalone proof statement');
      } else if (target.returnsVoid) fail(node, 'Void functions cannot be used as values');
      else if (target.fn.spec) {
        if (!proofContext()) fail(node, 'Specification functions are proof-only');
        if (
          fn.spec &&
          target.declaration.getSourceFile() === declaration.getSourceFile() &&
          target.declaration.getStart() >= declaration.getStart()
        )
          fail(node, 'Specifications can only reference earlier specifications');
      } else if (inCallback) fail(node, 'Array callbacks can only call specification functions in contracts');
      else if (inContract || quantified || fn.spec || fn.lemma) fail(node, 'Calls inside contracts are unsupported');
      if (target.fn.arrayResult && !wantArray) fail(node, 'Bind an array result directly to a const or return it');
      if (target.objects.size) fail(node, 'Calls to functions with library object parameters are unsupported');
      const generic = !!target.fn.callbackContext;
      const offset = target.fn.callback ? 1 : 0;
      // Record parameters are flattened into one input per field.
      const inputs = [...new Set(target.fn.params.map((p) => p.name.split('.')[0]!))];
      // Omitted trailing arguments take their constant defaults.
      const defaults = inputs.map(
        (input) => target.declaration.parameters.find((p) => p.name.getText() === input)?.initializer,
      );
      const given = node.arguments.length - offset - Number(generic);
      if (
        given > inputs.length ||
        (given < inputs.length && (offset || generic || defaults.slice(given).some((d) => !d)))
      )
        fail(node, 'Wrong argument count');
      const callback = target.fn.callback
        ? checkCallback(node.arguments[0], signatureOf(node.arguments[0]), checker, generic)
        : undefined;
      if (generic) {
        const context = node.arguments[2];
        const value = callback?.field ? contextValue(context, callback.field) : context;
        if (!value) fail(context, 'Expected a fresh record literal for the callback context');
        // The step was proved for every context. Erasure is safe only for
        // arguments with no calls, checks, side effects or partial arithmetic.
        if (!ts.isBigIntLiteral(value) && !(ts.isIdentifier(value) && scope.get(irName(value)) === 'bigint'))
          fail(value, 'Expected a bigint literal or binding for the callback context');
        expected(value, scope, 'bigint');
      }
      const args = inputs.flatMap((input, i): Expr[] => {
        const arg = node.arguments[offset + i];
        const shape = target.fn.records?.find((r) => r.name === input);
        if (shape) return recordArgument(arg!, shape.sort as Shape, scope);
        // Defaults are closed scalars, so a record input is never omitted.
        const sort = target.fn.params.find((p) => p.name === input)!.sort;
        if (!arg) return [expected(defaults[i]!, new Map(), sort as Sort)];
        if (isCollection(sort)) {
          if (!ts.isIdentifier(arg) || scope.get(irName(arg)) !== sort) fail(arg, `Expected a ${sort} binding`);
          return [{ loc: location(arg), kind: 'var', name: irName(arg) }];
        }
        if (isArray(sort)) {
          if (!ts.isIdentifier(arg) || scope.get(irName(arg)) !== sort)
            fail(arg, `Expected the name of a ${sort} array`);
          // The callee reads the current state. Only an array result could keep a reference to it.
          if (mutable.has(irName(arg)) && target.fn.arrayResult)
            fail(
              arg,
              'A mutable local array cannot be passed to a function that returns an array. Pass a copy made with map',
            );
          return [{ loc: location(arg), kind: 'var', name: irName(arg) }];
        }
        return [expected(arg, scope, sort)];
      });
      if (target.fn.fields && !bind) fail(node, 'Bind a record call directly to a const');
      return {
        sort: target.fn.sort,
        expr: {
          loc,
          kind: 'call',
          name: target.fn.name,
          args,
          ...(target.fn.fields && { bind }),
          ...(callback && { callback }),
        },
      };
    }
    return fail(node, `Unsupported expression: ${ts.SyntaxKind[node.kind]}`);
  }

  // A record argument is a record parameter (or nested field) with at least the
  // expected fields, or a fresh literal with exactly those fields. Literal
  // values are lowered in source order, then arranged in parameter order.
  function recordArgument(arg: ts.Expression, shape: Shape, scope: Scope): Expr[] {
    const loc = location(arg);
    // TypeScript has checked the shape, but int, float64 and float32 are all number there.
    const project = (source: Shape[number], want: Shape): Expr[] =>
      want.flatMap(({ name, sort }) => {
        const field = (source.sort as Shape).find((f) => f.name === name)!;
        const path = { name: source.name + '.' + name, sort: field.sort };
        if (typeof sort !== 'string') return project(path, sort);
        if (field.sort !== sort) fail(arg, 'Record argument needs field ' + name + ' of type ' + sort);
        return [{ loc, kind: 'var', name: path.name } as Expr];
      });
    const source = recordPath(arg);
    if (source) return project(source, shape);
    if (!ts.isObjectLiteralExpression(arg)) return fail(arg, 'Expected a record parameter or a fresh record literal');
    const values = new Map<string, Expr[]>();
    for (const p of arg.properties) {
      if ((!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) || !ts.isIdentifier(p.name))
        fail(p, 'Expected a named data field');
      const name = p.name.text;
      const field = shape.find((f) => f.name === name)!;
      const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
      values.set(
        name,
        typeof field.sort === 'string'
          ? [expected(value, scope, field.sort)]
          : recordArgument(value, field.sort, scope),
      );
    }
    return shape.flatMap(({ name }) => values.get(name)!);
  }

  function branch(node: ts.Statement, scope: Scope): Stmt[] {
    const inner = new Map(scope);
    return ts.isBlock(node) ? node.statements.flatMap((s) => statement(s, inner)) : statement(node, inner);
  }

  function measure(arg: ts.Expression, scope: Scope): Expr {
    const value = expression(arg, scope);
    if (value.sort === 'float64' || value.sort === 'float32')
      fail(arg, 'Use a bigint termination measure in float64 mode');
    if (value.sort === 'boolean') fail(arg, 'Expected numeric decreases measure');
    return value.expr;
  }

  function condition(node: ts.Expression, scope: Scope): Expr {
    inContract = true;
    loopTest = true;
    const test = expected(node, scope, 'boolean');
    loopTest = false;
    inContract = false;
    return test;
  }

  // Every loop form lowers to the same checked while. `head` runs after the
  // annotations (so invariants cannot see it) and `tail` after the body.
  // A for...of counter is hidden, so its bounds are always added.
  function loop(
    node: ts.IterationStatement,
    scope: Scope,
    test: Expr,
    head: (inner: Scope) => Stmt[] = () => [],
    tail: Stmt[] = [],
    counter = false,
  ): Stmt {
    const statements = ts.isBlock(node.statement) ? node.statement.statements : [node.statement];
    const invariants: Expr[] = [];
    let decreases: Expr | undefined;
    inContract = true;
    for (const annotation of statements) {
      if (!ts.isExpressionStatement(annotation) || !ts.isCallExpression(annotation.expression)) break;
      const call = annotation.expression;
      const kind = marker(checker, call);
      if (kind !== 'invariant' && kind !== 'decreases') break;
      if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one loop annotation argument');
      const arg = call.arguments[0]!;
      if (kind === 'decreases') {
        decreases = measure(arg, scope);
        break;
      }
      invariants.push(expected(arg, scope, 'boolean'));
    }
    const annotations = invariants.length + (decreases ? 1 : 0);
    const first = statements[annotations];
    if (
      decreases &&
      first &&
      ts.isExpressionStatement(first) &&
      ts.isCallExpression(first.expression) &&
      marker(checker, first.expression) === 'invariant'
    )
      fail(first, 'Unsupported loop. Put invariants before decreases');
    inContract = false;
    const inner = new Map(scope);
    tails.push(tail);
    const body = [...head(inner), ...statements.slice(annotations).flatMap((s) => statement(s, inner)), ...tail];
    tails.pop();
    const inferred: { invariant?: string; decreases?: string } = {};
    let candidates: Expr[] | undefined;
    if (!invariants.length || !decreases || counter) {
      const candidate = inferLoop(test, scope, body);
      if (!candidate) fail(node, 'Unsupported loop. Start the body with invariant(...) followed by decreases(...)');
      if (!invariants.length) {
        inferred.invariant = candidate.bounds;
        candidates = guess(candidate.index, candidate.sort, candidate.limit, scope, body, fn);
      }
      if (!invariants.length || counter) invariants.push(candidate.invariant);
      if (!decreases) {
        decreases = candidate.decreases;
        inferred.decreases = candidate.distance;
      }
    }
    return {
      kind: 'while',
      loc: location(node),
      test,
      invariants,
      decreases,
      inferred,
      body,
      ...(candidates?.length && { candidates }),
    };
  }

  // `for (const x of xs)` over a readonly array parameter or const array local reads `xs[k]` for a
  // counter k from 0 to xs.length. `for (const [i, x] of xs.entries())` names k.
  function forOf(node: ts.ForOfStatement, scope: Scope): Stmt[] {
    const loc = location(node);
    const list = node.initializer;
    if (
      node.awaitModifier ||
      !ts.isVariableDeclarationList(list) ||
      (list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
      list.declarations.length !== 1
    )
      fail(node, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
    const binding = list.declarations[0]!.name;
    let source = node.expression;
    let index: ts.Identifier | undefined;
    let element: ts.Identifier;
    if (ts.isArrayBindingPattern(binding)) {
      const [i, x] = binding.elements;
      if (
        binding.elements.length !== 2 ||
        !i ||
        !x ||
        !ts.isBindingElement(i) ||
        !ts.isBindingElement(x) ||
        i.dotDotDotToken ||
        x.dotDotDotToken ||
        i.initializer ||
        x.initializer ||
        !ts.isIdentifier(i.name) ||
        !ts.isIdentifier(x.name) ||
        !ts.isCallExpression(source) ||
        source.arguments.length ||
        source.questionDotToken ||
        !ts.isPropertyAccessExpression(source.expression) ||
        source.expression.questionDotToken ||
        source.expression.name.text !== 'entries'
      )
        fail(binding, 'Expected for (const [i, x] of xs.entries()) over a readonly array');
      index = i.name;
      element = x.name;
      source = source.expression.expression;
    } else if (ts.isIdentifier(binding)) element = binding;
    else fail(binding, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
    const array = ts.isIdentifier(source) ? scope.get(irName(source)) : undefined;
    if (!isArray(array) || !ts.isIdentifier(source))
      fail(
        node.expression,
        'for...of is only supported over a readonly array parameter or const array local. Strings, Maps, Sets and other iterables are unsupported',
      );
    const name = irName(source);
    const inner = new Map(scope);
    const first = index && introduce(index, inner);
    const item = introduce(element, inner);
    const k = first ?? item + '#index';
    const kLoc = index ? location(index) : loc;
    const at = location(element);
    const counter: Expr = { loc: kLoc, kind: 'var', name: k };
    inner.set(k, 'number');
    const test: Expr = {
      loc: location(node.expression),
      kind: 'binary',
      op: '<',
      left: counter,
      right: { loc: location(source), kind: 'length', name },
    };
    const next: Stmt = {
      loc: kLoc,
      kind: 'assign',
      name: k,
      expr: { loc: kLoc, kind: 'binary', op: '+', left: counter, right: { loc: kLoc, kind: 'literal', value: 1 } },
    };
    const read: Stmt = {
      loc: at,
      kind: 'const',
      name: item,
      expr: { loc: at, kind: 'index', name, index: counter },
    };
    const head = (body: Scope) => {
      body.set(item, elementSort(array));
      return [read];
    };
    return [
      { loc: kLoc, kind: 'let', name: k, expr: { loc: kLoc, kind: 'literal', value: 0 } },
      loop(node, inner, test, head, [next], true),
    ];
  }

  // `for (let i = a; test; update) body` is `let i = a; while (test) { body; update }`,
  // and `continue` is `update; continue`. Without closures the per-iteration binding is unobservable.
  function forLoop(node: ts.ForStatement, scope: Scope): Stmt[] {
    const inner = new Map(scope);
    const init = node.initializer;
    if (init && (!ts.isVariableDeclarationList(init) || (init.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let))
      fail(init, 'Expected a let declaration in the for initializer');
    if (!node.condition) fail(node, 'Unsupported for loop without a condition');
    const start = init ? variables(init, inner, false) : [];
    const test = condition(node.condition, inner);
    const update = node.incrementor ? assign(node.incrementor, node.incrementor, inner) : [];
    if (!update) fail(node.incrementor!, 'Expected an update such as i++, i--, i += c or i -= c');
    return [...start, loop(node, inner, test, undefined, update)];
  }

  function returned(value: ts.Expression, scope: Scope, loc: Location): Stmt {
    if (fn.arrayResult) {
      const array = arrayValue(value, scope, fn.arrayResult, true);
      if (!array) fail(value, 'Expected an array binding, a dense literal, map or an array-returning call');
      return { loc, kind: 'return', expr: array.expr };
    }
    if (fn.fields) {
      const fields = recordValues(value, fn.fields, (e, sort) => expected(e, scope, sort), fail);
      return { loc, kind: 'return', expr: { kind: 'literal', loc, value: true }, fields };
    }
    return { loc, kind: 'return', expr: expected(value, scope, fn.sort) };
  }

  function statement(node: ts.Statement, scope: Scope): Stmt[] {
    const loc = location(node);
    if (ts.isWhileStatement(node)) return [loop(node, scope, condition(node.expression, scope))];
    if (ts.isForStatement(node)) return forLoop(node, scope);
    if (ts.isForOfStatement(node)) return forOf(node, scope);
    if (ts.isLabeledStatement(node)) fail(node, 'Labeled statements, break and continue are unsupported');
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      const jump = ts.isBreakStatement(node) ? 'break' : 'continue';
      const tail = tails.at(-1);
      if (!tail) fail(node, `Unsupported ${jump} outside a loop`);
      return jump === 'break' ? [{ loc, kind: jump }] : [...tail, { loc, kind: jump }];
    }
    if (ts.isForInStatement(node))
      fail(node, 'for...in is unsupported. Use for...of over a readonly array or a counted for loop');
    if (ts.isReturnStatement(node)) {
      if (returnsVoid && !node.expression) return [complete(loc)];
      if (returnsVoid || !node.expression) fail(node, 'Return value does not match the function return type');
      return [returned(node.expression, scope, loc)];
    }
    // A plain block runs once. Its own scope keeps shadowing locals apart.
    if (ts.isBlock(node))
      return [{ loc, kind: 'if', test: { loc, kind: 'literal', value: true }, yes: branch(node, scope), else: [] }];
    if (ts.isIfStatement(node)) {
      return [
        {
          loc,
          kind: 'if',
          test: expected(node.expression, scope, 'boolean'),
          yes: branch(node.thenStatement, scope),
          else: node.elseStatement ? branch(node.elseStatement, scope) : [],
        },
      ];
    }
    if (ts.isVariableStatement(node)) {
      const ghost = proofOnly(node);
      if (ghost && (!ts.isBlock(node.parent) || node.declarationList.declarations.length !== 1))
        fail(node, 'Expected a single ghost const inside a block');
      return variables(node.declarationList, scope, ghost);
    }
    const update = ts.isExpressionStatement(node) ? node.expression : undefined;
    const assigned = update && assign(update, node, scope);
    if (assigned) return assigned;
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      if (!call.questionDotToken && signatureOf(call.expression)?.fn.lemma) {
        inContract = true;
        const { expr } = expression(call, scope, true);
        inContract = false;
        return [{ kind: 'lemma', expr, loc }];
      }
      const updated = collectionUpdate(call, scope);
      if (updated) return updated;
      const pushed = push(call, scope);
      if (pushed) return pushed;
      const method = external(call, scope);
      if (method) return [method];
      if (!call.questionDotToken && marker(checker, call) === 'assert' && call.arguments.length === 1) {
        inAssertion = true;
        const expr = expected(call.arguments[0]!, scope, 'boolean');
        inAssertion = false;
        return [{ loc, kind: 'assert', expr }];
      }
    }
    return fail(node, `Unsupported statement: ${ts.SyntaxKind[node.kind]}. Put requires, ensures and decreases first.`);
  }

  function variables(list: ts.VariableDeclarationList, scope: Scope, ghost: boolean): Stmt[] {
    const flags = list.flags & ts.NodeFlags.BlockScoped;
    if (flags !== ts.NodeFlags.Const && flags !== ts.NodeFlags.Let)
      fail(list, 'Only let and const declarations are supported');
    return list.declarations.flatMap((d) => {
      if (!ts.isIdentifier(d.name) || !d.initializer) return fail(d, 'Expected local with initializer');
      // A const can name a library object. Reads through it use the same inputs.
      if (!ghost && flags === ts.NodeFlags.Const) {
        const object = objectPath(d.initializer);
        const field = object || d.type || ts.getJSDocType(d) ? undefined : fieldPath(d.initializer);
        const path = object ?? (field && presence(d.initializer) && field.join('.'));
        if (path) {
          introduce(d.name, scope, false, path);
          // The path itself can be null, but not the objects before it.
          const guard = guardOf(path.slice(0, path.lastIndexOf('.')));
          const checked = guard.length && input(location(d), guard.at(-1)!, guard);
          return checked ? [{ loc: location(d), kind: 'const', name: '#checked', expr: checked }] : [];
        }
      }
      const shadowed = scope.has('#' + d.name.text);
      const outer = scope.get(d.name.text);
      const scalarOnly = (isScalar: boolean) => {
        if (projected && shadowed && !isScalar)
          fail(d.name, 'Shadowing is supported only for scalar locals in isolated mode');
      };
      scalarOnly(!!outer && !isArray(outer) && !isCollection(outer));
      const name = introduce(d.name, scope, true);
      const symbol = checker.getSymbolAtLocation(d.name);
      if (symbol && mutated.has(symbol)) {
        scalarOnly(false);
        return local(d, name, scope);
      }
      const collection = !ghost && newCollection(d, name, scope);
      if (collection) {
        scalarOnly(false);
        return collection;
      }
      const array =
        !ghost && arrayValue(d.initializer, scope, arraySort(d.type ?? ts.getJSDocType(d), checker, policy));
      if (array) {
        scalarOnly(false);
        if (flags !== ts.NodeFlags.Const) fail(d, 'Array locals must be const');
        scope.set(name, array.sort);
        return [{ loc: location(d), kind: 'const', name, expr: array.expr } as Stmt];
      }
      if (ghost) inContract = true;
      const initial = expression(
        d.initializer,
        scope,
        false,
        !ghost && !d.type && flags === ts.NodeFlags.Const ? name : undefined,
      );
      if (initial.expr.kind === 'call' && initial.expr.bind) {
        scalarOnly(false);
        bindRecord(d.name, signatures.get(initial.expr.name)!.fn.fields!);
        return [{ loc: location(d), kind: 'const', name, expr: initial.expr } as Stmt];
      }
      const annotation = d.type ?? ts.getJSDocType(d);
      const sort = annotation
        ? declared(primitive(checker.getTypeAtLocation(d), d), annotation, checker, policy)
        : initial.sort;
      const expr = convert(initial, sort, d);
      if (flags === ts.NodeFlags.Const) noteQuotient(d.name, { sort, expr });
      if (ghost) {
        inContract = false;
        const binding = checker.getSymbolAtLocation(d.name);
        if (!binding) fail(d, 'Unbound ghost local');
        ghosts.add(binding);
      }
      scope.set(name, sort);
      return write(
        { loc: location(d), kind: flags === ts.NodeFlags.Let ? 'let' : 'const', name, expr },
        annotation,
        name,
        d,
      );
    });
  }

  // `const m = new Map<K, V>()` or `new Set<K>()`: an empty local that only this function can see.
  function newCollection(d: ts.VariableDeclaration, name: string, scope: Scope): Stmt[] | undefined {
    const init = d.initializer!;
    if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression)) return;
    const constructor = init.expression.text;
    const global = checker.getSymbolAtLocation(init.expression)?.declarations?.[0]?.getSourceFile().hasNoDefaultLib;
    if ((constructor !== 'Map' && constructor !== 'Set') || !global) return;
    const declaredType = annotatedCollection(d.type ?? ts.getJSDocType(d), checker, policy);
    const collection =
      init.typeArguments || !declaredType
        ? collectionSort(init.expression, init.typeArguments, checker, policy)!
        : declaredType;
    if (declaredType && declaredType.sort !== collection.sort) fail(d, 'Mismatched Map or Set type arguments');
    if (init.arguments?.length) fail(init, 'Create an empty Map or Set and add entries with set or add');
    scope.set(name, collection.sort);
    collections.add(name);
    const kind = d.parent.flags & ts.NodeFlags.Let ? 'let' : 'const';
    return [{ loc: location(d), kind, name, expr: { kind: 'collection', loc: location(init), sort: collection.sort } }];
  }

  // `m.set(k, v)`, `s.add(k)`, `x.delete(k)` and `x.clear()` statements on a local Map or Set.
  function collectionUpdate(call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return;
    const name = irName(callee.expression);
    const sort = scope.get(name);
    if (!isCollection(sort)) return;
    const method = callee.name.text;
    const { key, value } = collectionParts(sort);
    const arity = { set: 2, add: 1, delete: 1, clear: 0 }[method];
    // Reports iteration and other unsupported methods with a specific message.
    if (arity === undefined) collectionRead(call, scope);
    // TypeScript rejects mutation of a readonly parameter, so only locals remain.
    if (arity === undefined || !collections.has(name) || (method === 'set' && !value) || (method === 'add' && value))
      return;
    if (call.questionDotToken || callee.questionDotToken || call.arguments.length !== arity)
      fail(call, `Expected ${name}.${method}(${['key', 'value'].slice(0, arity).join(', ')})`);
    const [k, v] = call.arguments;
    const loc = location(call);
    const expr: Expr = {
      kind: 'update',
      loc,
      name,
      method: method as 'set',
      ...(k && { key: expected(k, scope, key) }),
      ...(v && { value: expected(v, scope, value!) }),
    };
    return [{ loc, kind: 'assign', name, expr }];
  }

  // A Map or Set read: `m.has(k)`, `m.get(k)!` or `m.get(k) ?? fallback`.
  function collectionRead(node: ts.Expression, scope: Scope, fallback?: ts.Expression): Typed | undefined {
    const callee = ts.isCallExpression(node) ? node.expression : node;
    const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
    const sort = ts.isIdentifier(receiver) ? scope.get(irName(receiver)) : undefined;
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(callee) || !isCollection(sort)) return;
    const name = irName(receiver as ts.Identifier);
    const method = callee.name.text;
    const { key, value } = collectionParts(sort);
    const loc = location(node);
    if (method !== 'has' && (method !== 'get' || !value))
      fail(
        node,
        ['forEach', 'keys', 'values', 'entries'].includes(method)
          ? 'Iterating a Map or Set is unsupported because insertion order is not modeled'
          : ['set', 'add', 'delete', 'clear'].includes(method)
            ? `Call ${method} only as a statement`
            : 'Unsupported Map or Set method ' + method,
      );
    if (node.questionDotToken || callee.questionDotToken || node.arguments.length !== 1)
      fail(node, `Expected ${name}.${method}(key)`);
    const k = expected(node.arguments[0]!, scope, key);
    if (method === 'has') return { sort: 'boolean', expr: { kind: 'has', loc, name, key: k } };
    if (fallback === undefined)
      fail(
        node,
        `${name}.get(key) can be undefined. Write ${name}.get(key)! where ${name}.has(key) holds, or ${name}.get(key) ?? fallback`,
      );
    const expr: Expr = {
      kind: 'get',
      loc,
      name,
      key: k,
      ...(fallback && { fallback: expected(fallback, scope, value!) }),
    };
    return { sort: value!, expr };
  }

  // `const r: number[] = []` or `let r = [a, b]` that the body later mutates.
  function local(d: ts.VariableDeclaration, name: string, scope: Scope): Stmt[] {
    const init = d.initializer!;
    if (!ts.isArrayLiteralExpression(init))
      fail(d, 'Only an array literal assigned to a local can be mutated with push or index assignment');
    const values = init.elements.map((e) => {
      if (ts.isSpreadElement(e) || ts.isOmittedExpression(e)) fail(e, 'Expected a dense array literal without spreads');
      return expression(e, scope);
    });
    const annotation = d.type ?? ts.getJSDocType(d);
    const sort =
      (annotation && arraySort(annotation, checker, policy, 'local')) ??
      (values[0] ? arrayOf(values[0].sort, init) : annotation ? undefined : fn.arrayResult);
    if (!sort) return fail(d, 'Annotate the element type of a mutable array local, for example number[]');
    const converted = values.map((v, i) => convert(v, elementSort(sort), init.elements[i]!));
    scope.set(name, sort);
    mutable.add(name);
    const kind = d.parent.flags & ts.NodeFlags.Let ? 'let' : 'const';
    return [
      {
        loc: location(d),
        kind,
        name,
        expr: { kind: 'fresh', loc: location(init), sort, values: converted },
      },
    ];
  }

  // `r.push(a, b)` on a mutable local lowers to an assignment of its next state.
  function push(call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee)) return;
    const receiver = callee.expression;
    const name = ts.isIdentifier(receiver) ? irName(receiver) : '';
    if (objects.has(name)) return;
    if (callee.name.text !== 'push') {
      if (isArray(scope.get(name)))
        fail(call, 'Unsupported array method ' + callee.name.text + '. Only push can change a local array');
      return;
    }
    if (!mutable.has(name) || call.questionDotToken || callee.questionDotToken) return fail(call, aliasing('push'));
    const sort = scope.get(name) as ArraySort;
    const values = call.arguments.map((arg) => {
      if (ts.isSpreadElement(arg)) fail(arg, 'Spread arguments to push are unsupported');
      return expected(arg, scope, elementSort(sort));
    });
    const loc = location(call);
    return [{ loc, kind: 'assign', name, expr: { kind: 'push', loc, name, values } }];
  }

  // Returns undefined when `update` is not an assignment, ++ or -- expression.
  function assign(update: ts.Expression, node: ts.Node, scope: Scope): Stmt[] | undefined {
    const loc = location(node);
    const assignment =
      ts.isBinaryExpression(update) &&
      (update.operatorToken.kind === ts.SyntaxKind.EqualsToken || compoundOperator(update.operatorToken.kind))
        ? update
        : undefined;
    // `x++`, `++x`, `x--` and `--x` as whole statements desugar to `x = x ± 1`.
    const step =
      (ts.isPostfixUnaryExpression(update) || ts.isPrefixUnaryExpression(update)) && compoundOperator(update.operator)
        ? update
        : undefined;
    if (!assignment && !step) return;
    const left = assignment ? assignment.left : step!.operand;
    if (ts.isElementAccessExpression(left)) {
      const receiver = left.expression;
      const name = ts.isIdentifier(receiver) ? irName(receiver) : '';
      if (!mutable.has(name)) fail(left, aliasing('Index assignment'));
      if (assignment?.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
        fail(update, 'Only r[i] = e is supported on a local array. Write r[i] = r[i] + e instead');
      const sort = scope.get(name) as ArraySort;
      const index = expected(left.argumentExpression, scope, 'number');
      const value = expected(assignment.right, scope, elementSort(sort));
      return [{ loc, kind: 'assign', name, expr: { kind: 'store', loc, name, index, value } }];
    }
    if (!ts.isIdentifier(left)) fail(left, 'Assignment only supported for let locals and parameters');
    const binding = checker.getSymbolAtLocation(left)?.valueDeclaration;
    const name = irName(left);
    const sort = scope.get(name);
    if (mutable.has(name)) fail(left, 'A mutable local array cannot be reassigned. Use push or r[i] = e');
    if (isCollection(sort)) fail(left, 'A Map or Set cannot be reassigned. Use its update methods');
    if (
      !sort ||
      isArray(sort) ||
      !binding ||
      // Postconditions read parameters at entry, so reassigning one is a plain local update.
      (!(ts.isParameter(binding) && binding.parent === declaration && !left.text.includes('$')) &&
        (!ts.isVariableDeclaration(binding) ||
          !ts.isVariableDeclarationList(binding.parent) ||
          !(binding.parent.flags & ts.NodeFlags.Let)))
    )
      fail(left, 'Assignment only supported for let locals and parameters');
    let expr: Expr;
    if (assignment?.operatorToken.kind === ts.SyntaxKind.EqualsToken) expr = expected(assignment.right, scope, sort);
    else {
      // Exactly the lowering of `x = x op e`, so every obligation of the long form applies.
      const op = compoundOperator(assignment ? assignment.operatorToken.kind : step!.operator)!;
      const one: Typed =
        sort === 'bigint'
          ? { sort, expr: { loc, kind: 'literal', value: 1n } }
          : {
              sort: float64 && !mixed ? 'float64' : 'number',
              expr: { loc, kind: 'literal', value: 1, floating: float64 && !mixed },
            };
      const right = assignment ? assignment.right : left;
      const value = scalarBinary(
        update!,
        loc,
        op,
        left,
        expression(left, scope),
        right,
        assignment ? expression(right, scope) : one,
        float64,
        mixed,
        fail,
      );
      expr = convert(value, sort, update);
    }
    if (
      expr.kind === 'convert' &&
      expr.target === 'number' &&
      ts.isVariableDeclaration(binding) &&
      !binding.type &&
      !ts.getJSDocType(binding) &&
      binding.initializer &&
      ts.isNumericLiteral(binding.initializer)
    ) {
      const line = numericDeclaration('let', left.text, binding.initializer);
      expr = {
        ...expr,
        message: `Conversion to int requires a safe integer. ${left.text} ${inferredInteger} because it starts at ${binding.initializer.getText()}. To let it hold any number, write ${line}`,
      };
    }
    return write({ loc, kind: 'assign', name, expr }, binding.type ?? ts.getJSDocType(binding), name, node);
  }

  refine(fn.params);
  for (const parameter of declaration.parameters) {
    const name = parameterName(parameter, true).text;
    const required = obligation(parameter.type ?? ts.getJSDocType(parameter), name, parameter);
    if (required) {
      fn.requires.push(required.expr);
      const input = fn.params.find((p) => p.name === name);
      if (input) input.refinement = required.refinement;
    }
  }
  const resultName = '#return';
  const guarantee = obligation(
    declaration.type ?? ts.getJSDocReturnType(declaration),
    resultName,
    declaration.type ?? declaration,
  );
  if (guarantee) fn.ensures.push({ result: resultName, ...guarantee });
  for (const { name, refinement: type } of fn.fields ?? []) {
    const expr = type && numericRefinement(type, resultName + '.' + name, location(declaration.type!), false);
    if (expr) fn.ensures.push({ result: resultName, expr, refinement: type });
  }
  const implementation = declaration.body!;
  if (fn.spec) {
    if (!ts.isBlock(implementation)) fail(implementation, 'Expected a specification block');
    const body = implementation.statements;
    if (
      declaration.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
      objects.size ||
      body.length !== 1 ||
      !ts.isReturnStatement(body[0]) ||
      !body[0].expression
    )
      return fail(declaration, 'A specification must contain one return expression and use scalar or array parameters');
    fn.body.push(...statement(body[0], params));
    return;
  }
  // A default runs only when the argument is omitted. Evaluate it once at
  // entry so its checks hold even when no verified caller omits it.
  for (const [i, parameter] of declaration.parameters.entries())
    if (parameter.initializer)
      fn.body.push(
        ...write(
          {
            loc: location(parameter.initializer),
            kind: 'const',
            name: '#default:' + i,
            expr: expected(
              parameter.initializer,
              new Map(),
              fn.params.find((p) => p.name === parameter.name.getText())!.sort as Sort,
            ),
          },
          parameter.type ?? ts.getJSDocType(parameter),
          '#default:' + i,
          parameter.initializer,
        ),
      );
  const locals = new Map(params);
  if (!ts.isBlock(implementation)) {
    inContract = false;
    if (returnsVoid) fail(implementation, 'Return value does not match the function return type');
    fn.body.push(returned(implementation, locals, location(implementation)));
    return;
  }
  for (const node of implementation.statements) {
    if (inContract && ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      const kind = marker(checker, call);
      if (kind === 'requires' || kind === 'ensures' || kind === 'decreases') {
        if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one contract argument');
        const arg = call.arguments[0]!;
        if (kind === 'requires') {
          signature.preconditions++;
          fn.requires.push(expected(arg, params, 'boolean'));
        } else if (kind === 'decreases') {
          if (fn.decreases) fail(call, 'Only one decreases measure per function is supported');
          fn.decreases = measure(arg, params);
        } else {
          if (returnsVoid && !fn.lemma) fail(call, 'Void functions have no result for ensures');
          if (
            !ts.isArrowFunction(arg) ||
            arg.parameters.length !== 1 ||
            arg.modifiers?.length ||
            arg.typeParameters ||
            ts.isBlock(arg.body)
          ) {
            fail(arg, 'Expected a synchronous one-parameter arrow with an expression body');
          }
          const param = arg.parameters[0]!;
          // A JSDoc or .rts clause declares its result out of sight, so it must not hide a parameter.
          const generated = call.expression.getText().startsWith('__rattlescript_');
          if (generated && params.has('#' + parameterName(param).text)) fail(param, 'Result cannot shadow a parameter');
          const inner = new Map(params);
          const result = introduce(parameterName(param), inner);
          if (fn.fields) bindRecord(parameterName(param), fn.fields);
          const resultType = checker.getTypeAtLocation(param);
          // An unannotated callback can infer unknown. Its value here always
          // has the return sort of the function being verified.
          if (
            !fn.lemma &&
            !fn.fields &&
            !fn.arrayResult &&
            !(resultType.flags & ts.TypeFlags.Unknown) &&
            primitive(resultType, param) !== (numeric(fn.sort) ? 'number' : fn.sort)
          )
            fail(param, 'Result type does not match function return type');
          fn.ensures.push({
            result,
            expr: expected(
              arg.body,
              fn.lemma || fn.fields ? inner : inner.set(result, fn.arrayResult ?? fn.sort),
              'boolean',
            ),
          });
        }
        continue;
      }
    }
    inContract = false;
    // The rest of the body only checks the types in the tags.
    if (fn.trusted) break;
    fn.body.push(...statement(node, locals));
  }
  // The engine checks direct induction for lemmas and executable functions alike.
  if (fn.lemma && !fn.ensures.length) fail(declaration, 'Lemmas require a guarantee');
  if (returnsVoid) fn.body.push(complete(fn.loc));
  // Leave out the strings and booleans that nothing mentions. Every string input brings its length
  // limit into each query, which no linear certificate covers.
  fn.params = fn.params.filter(
    ({ name, sort }) =>
      (sort !== 'string' && sort !== 'boolean') || fieldsRead.has(name) || !objects.has(name.split('.')[0]!),
  );
}

// Every field with a scalar type is an input of the function.
function libraryInputs(name: string, library: Library, mixed: boolean, at: ts.Node): Param[] {
  return [...library.fields].flatMap(([field, { nullable, ...info }]) => {
    if (info.sort.startsWith('float') && !mixed) fail(at, 'Floating library fields require mixed mode');
    const path = name + '.' + field;
    return [{ name: path, ...info }, ...(nullable ? [{ name: path + ' !== null', sort: 'boolean' as const }] : [])];
  });
}

const float64Policy: Policy = { mixed: false, floating: true, defaultSort: 'float64' };

// Collect signatures first so that calls can refer to later declarations.
// A declaration that is neither in a contract pack nor in the standard library or @types/node.
function foreign(node: ts.Declaration, libs: Libraries) {
  const source = node.getSourceFile();
  return !platformFile(source) && ![...libs.values()].some((lib) => lib.file === source.fileName);
}

function declaredFunction(symbol: ts.Symbol | undefined, functions: Map<ts.Declaration, string>) {
  const found = symbol?.declarations?.flatMap((d) => functions.get(d) ?? []);
  // Scripts share one scope, so a name can have a function in each. Which one runs depends on their order.
  return found?.length === 1 ? found[0] : undefined;
}

export function lower(
  source: ts.SourceFile | ts.SourceFile[],
  checker: ts.TypeChecker,
  libs: Libraries = new Map(),
  float64 = false,
  // 'arrays' is the isolated default. Array indices and lengths are integers,
  // so a top-level function with a readonly array needs mixed mode. Projected
  // methods, whose names contain $, keep float64 mode.
  forceMixed: boolean | 'arrays' = false,
  allNames = functionNames(Array.isArray(source) ? source : [source]),
  // The sources are projections of isolated mode.
  projected = false,
  library?: LibraryImports,
  // Statements that no proof may rely on.
  untrusted: Untrusted = new Map(),
): {
  functions: Fn[];
  diagnostics: Diagnostic[];
  signatures: Map<string, Signature>;
  unsupported: Set<string>;
  fatal: boolean;
  /** Components without a contract. */
  skipped: number;
} {
  const signatures = new Map<string, Signature>();
  const diagnostics: Diagnostic[] = [];
  // A failure inside one function only removes that function. Its callers
  // then fail as unverified callees. Anything else makes the module unusable.
  const unsupported = new Set<string>();
  let fatal = false;
  let owner: string | undefined;
  function attempt(action: () => void, external?: LibraryImport) {
    owner = undefined;
    try {
      action();
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      // The author of the project can act on the import, not on the library.
      diagnostics.push(
        external
          ? { ...location(external.use.node), message: importProblem(external.use, e.message, e.node) }
          : { ...location(e.node), message: e.message },
      );
      if (owner === undefined) fatal = true;
      else if (owner) unsupported.add(owner);
    }
  }

  const aliases: ts.TypeAliasDeclaration[] = [];
  let classes = false;
  const components: ts.Node[] = [];
  const sources = Array.isArray(source) ? source : [source];
  // This directive marks the default library, which is how globals are recognized.
  for (const file of sources)
    if (file.hasNoDefaultLib) attempt(() => fail(file, 'The no-default-lib reference is unsupported'));
  // Constants first, so a default can name one declared later in the file.
  // An invalid constant could throw when the module loads, so it is fatal.
  const constants: Constants = new Set();
  for (const file of sources)
    for (const node of file.statements)
      if (ts.isVariableStatement(node)) {
        const before = diagnostics.length;
        attempt(() => constant(node, checker, constants, attempt));
        // With a wrong type, an operator could throw when the module loads.
        const distrust = untrusted.get(node);
        const unsafe = distrust && node.declarationList.declarations.find((d) => !literalDeclaration(d));
        if (unsafe && diagnostics.length === before) {
          diagnostics.push(distrust(unsafe.name.getText()));
          fatal = true;
        }
      }
  // Imported functions, collected from the sources and then read like their functions.
  const externals = new Map<ts.Node, LibraryImport>();
  // A package function has a name of its own, whatever the project calls its functions.
  const names = new Map(allNames);
  const files = new Set(sources);
  // Every import that a function or a record uses must lead to a checked declaration or to one of a package.
  function checkImports(node: ts.Node): void {
    ts.forEachChild(node, checkImports);
    const use = ts.isIdentifier(node) && importUse(node, sources, checker);
    if (!use) return;
    if (use.module?.text === '@rattlescript/core')
      fail(node, 'Import the names of @rattlescript/core directly, not through another file');
    const type = ts.isPartOfTypeNode(use.node);
    // A constant can share the name of a type.
    let declaration = type
      ? use.symbol?.declarations?.find((d) => d !== use.symbol!.valueDeclaration)
      : use.symbol?.valueDeclaration;
    if (use.module && library) {
      if (use.name === '*' && use.node === node)
        fail(node, 'A namespace import can only be used to name its exports, as in m.f()');
      const from = use as LibraryUse;
      try {
        if (type) declaration = library.declaration(from);
        else {
          const found = library.contract(from);
          const { trusted } = found;
          declaration = found.declaration;
          if (!externals.has(declaration)) {
            while ([...externals.values()].some((e) => e.trusted.name === trusted.name)) trusted.name += "'";
            externals.set(declaration, found);
            names.set(declaration, trusted.name);
            files.add(declaration.getSourceFile());
          }
        }
      } catch (e) {
        fail(use.node, (e as Error).message);
      }
    }
    if (type) {
      if (!declaration || (!recordDeclaration(declaration, checker) && !scalarAlias(declaration, checker)))
        fail(node, typeImport);
      return;
    }
    const name = declaration && names.get(declaration);
    if (!name)
      return declaration && constants.has(declaration)
        ? undefined
        : fail(use.node, importedValue(use.node.getText(), declaration));
    if (use.node !== node) names.set(use.node as ts.PropertyAccessExpression, name);
  }
  const used = (file: ts.SourceFile) =>
    sources.includes(file)
      ? declarations(file)
      : [...externals.values()].map((e) => e.declaration).filter((d) => d.getSourceFile() === file);
  for (const file of files)
    for (const item of used(file)) {
      const external = externals.get(item);
      attempt(() => {
        const node = ts.isVariableDeclaration(item) ? item.initializer : item;
        if (inertArrowBinding(item) || (ts.isFunctionDeclaration(node) && node.name))
          owner = names.get(functionBinding(node as CheckedFunction));
        const component =
          ts.isFunctionDeclaration(node) ||
          ts.isArrowFunction(node) ||
          (ts.isClassDeclaration(node) && !contractClass(node));
        const jsx = component && findJsx(node);
        if (jsx) {
          if (contracted(node, checker) || (ts.isClassDeclaration(node) && hasContractTag(node)))
            fail(jsx, jsxUnsupported);
          components.push(node);
          return;
        }
        const distrust = untrusted.get(topLevel(node));
        // An import from a package has no effect but the names it brings.
        const relative = ts.isImportDeclaration(node) && relativePath(moduleSpecifier(node)?.text ?? '');
        if (
          distrust &&
          (owner !== undefined || relative || ts.isExportDeclaration(node) || ts.isExportAssignment(node))
        ) {
          const name = ts.isVariableDeclaration(item) ? item.name : ts.isFunctionDeclaration(node) && node.name;
          // Each overload is a declaration of the same function.
          if (owner === undefined || !unsupported.has(owner))
            diagnostics.push(distrust(name ? name.getText() : 'this statement'));
          if (owner === undefined) fatal = true;
          else unsupported.add(owner);
          return;
        }
        // `export default f` only names a declaration or an import of this file. A global could be a getter.
        if (
          ts.isExportAssignment(node) &&
          !node.isExportEquals &&
          !isNative(file) &&
          ts.isIdentifier(node.expression) &&
          checker.getSymbolAtLocation(node.expression)?.declarations?.some((d) => d.getSourceFile() === file)
        )
          return;
        if (inertArrowBinding(item) && !arrowBinding(item)) fail(item, 'Unsupported top-level arrow declaration');
        if (ts.isTypeAliasDeclaration(node) && refinement(file, node.name.text)) {
          aliases.push(node);
          return;
        }
        if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && !isNative(file))) {
          // Without a module it only lists exports of this file.
          if (node.moduleSpecifier) checkModule(node, sources, checker, library);
          return;
        }
        // The isolated method checker verifies these classes in a separate pass.
        if (contractClass(node) && !isNative(file)) {
          classes = true;
          return;
        }
        if (inert(node)) owner = '';
        if (recordDeclaration(node, checker) || scalarAlias(node, checker)) return checkImports(node);
        if (
          (!ts.isFunctionDeclaration(node) && !ts.isArrowFunction(node)) ||
          (ts.isFunctionDeclaration(node) && !node.name) ||
          !node.body ||
          node.asteriskToken ||
          (!external &&
            node.modifiers?.some(
              (m) => m.kind !== ts.SyntaxKind.ExportKeyword && m.kind !== ts.SyntaxKind.DefaultKeyword,
            ))
        ) {
          return fail(
            node,
            ts.isClassDeclaration(node)
              ? isNative(file)
                ? 'Unsupported top-level class in a .rts file. Declare classes in a .ts or .js file'
                : 'Unsupported top-level class. Add JSDoc contracts to its methods to check them'
              : 'Unsupported top-level statement. Expected a named synchronous function, named import or const',
          );
        }
        const name = names.get(functionBinding(node))!;
        if (signatures.has(name)) fail(node, 'Duplicate function');
        owner = name;
        const objects: Libraries = new Map();
        const records: Shape = [];
        const params: Param[] = [];
        let callback: string | undefined;
        const callbackContext = ts.isFunctionDeclaration(node) ? genericStep(node, checker) : undefined;
        if (node.typeParameters && !callbackContext) fail(node, 'Expected a generic step with one opaque context');
        const array = (type: ts.TypeNode | undefined, plain?: 'parameter') =>
          !!arraySort(type, checker, float64Policy, plain);
        const numericPolicy = numericDefaults(
          node,
          checker,
          float64,
          // A library cannot know the mode of this run, so its plain number is any number.
          external
            ? true
            : forceMixed === 'arrays'
              ? !declaredName(name).includes('$') &&
                (node.parameters.some((p) => array(p.type ?? ts.getJSDocType(p), 'parameter')) ||
                  array(node.type ?? ts.getJSDocReturnType(node)))
              : forceMixed,
        );
        const taken = new Set<string>();
        for (const param of node.parameters) {
          const id = parameterName(param, true).text;
          if (param.initializer) {
            if (
              proofOnly(node) ||
              callbackContext ||
              node.parameters.some((p) => increasingCallback(p.type, checker, !!callbackContext))
            )
              fail(param, 'Defaults are supported only on parameters of first-order executable functions');
            if (!closed(param.initializer, checker, constants, true))
              fail(
                param.initializer,
                'Parameter defaults must be closed constant expressions without parameters or calls',
              );
          }
          if (taken.has(id)) fail(param, 'Duplicate parameter');
          taken.add(id);
          const type = param.type ?? ts.getJSDocType(param);
          if (callbackContext && param === node.parameters[2]) continue;
          if (increasingCallback(param.type, checker, !!callbackContext)) {
            if (
              external ||
              ts.isArrowFunction(node) ||
              node.modifiers?.length ||
              proofOnly(node) ||
              param !== node.parameters[0]
            )
              fail(
                param,
                (callbackContext ? 'GrowingStep' : 'IncreasingBigInt') +
                  ' must be the first parameter of a private executable function',
              );
            callback = id;
            continue;
          }
          // A pack describes its own type and the standard library's, not one of
          // the same name that the project declares, even in a `.d.ts` file.
          const library =
            type &&
            ts.isTypeReferenceNode(type) &&
            ts.isIdentifier(type.typeName) &&
            !type.typeArguments &&
            !checker.getSymbolAtLocation(type.typeName)?.declarations?.some((d) => foreign(d, libs))
              ? libs.get(type.typeName.text)
              : undefined;
          if (float64 && !numericPolicy.mixed && library)
            fail(param, 'Library object parameters are unsupported in float64 mode');
          if (library?.intrinsics) fail(param, 'Static intrinsic objects cannot be parameters');
          const shape = library ? undefined : recordShape(type, checker, numericPolicy.defaultSort, fail);
          if (shape) {
            records.push({ name: id, sort: shape });
            params.push(...leaves(id, shape));
          } else if (library) {
            objects.set(id, library);
            params.push(...libraryInputs(id, library, numericPolicy.mixed, param));
          } else {
            const sort = parameterSort(param, checker, numericPolicy);
            if (float64 && !numericPolicy.mixed && isArray(sort))
              fail(param, 'Array parameters are unsupported in float64 mode');
            params.push({ name: id, sort });
          }
        }
        if (callbackContext && !callback) fail(node, 'Expected a GrowingStep callback');
        const signature = checker.getSignatureFromDeclaration(node);
        if (!signature) return fail(node, 'Missing function signature');
        const result = checker.getReturnTypeOfSignature(signature);
        const returnsVoid = (result.flags & ts.TypeFlags.Void) !== 0;
        const lemma = isLemma(node);
        if (
          lemma &&
          (node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
            objects.size ||
            node.type?.kind !== ts.SyntaxKind.VoidKeyword)
        )
          fail(node, 'Expected a lemma with scalar or array parameters and a void return type');
        if (returnsVoid && proofOnly(node) && !lemma) fail(node, 'Specifications require a scalar result');
        const fields = recordFields(node.type, checker, numericPolicy.defaultSort, fail);
        if (fields && proofOnly(node)) fail(node, 'Record results require an executable function');
        const arrayResult = arraySort(node.type ?? ts.getJSDocReturnType(node), checker, numericPolicy);
        if (arrayResult && (proofOnly(node) || callback))
          fail(node, 'Array results require an executable first-order function');
        if (arrayResult && float64 && !numericPolicy.mixed) fail(node, 'Array results are unsupported in float64 mode');
        // TypeScript accepts any object here, but only inline type syntax declares record fields.
        const returnTag = !node.type && !arrayResult && ts.getJSDocReturnTag(node);
        if (returnTag && result.getProperties().length && result.symbol?.flags & ts.SymbolFlags.TypeLiteral)
          fail(
            returnTag,
            'JSDoc functions cannot return an object yet. TypeScript functions can: in a .ts file, declare the return type with readonly fields',
          );
        const sort = arrayResult
          ? 'number'
          : returnsVoid || fields
            ? 'boolean'
            : declared(primitive(result, node), node.type ?? ts.getJSDocReturnType(node), checker, numericPolicy);
        signatures.set(name, {
          declaration: node,
          policy: numericPolicy,
          returnsVoid,
          ...(external && { trusted: external.trusted }),
          preconditions: 0,
          objects,
          fn: {
            ...(fields && { fields }),
            ...(records.length && { records }),
            ...(arrayResult && { arrayResult }),
            ...(callback && { callback }),
            ...(callbackContext && { callbackContext }),
            lemma,
            ...(external && { trusted: true }),
            spec: proofOnly(node) && !lemma,
            loc: location(node),
            name,
            params,
            sort,
            requires: [],
            ensures: [],
            body: [],
          },
        });
        if (!external) checkImports(node);
      }, external);
    }
  // The predicate of each refinement, found where the refinement is declared.
  const predicates = new Map<ts.Declaration, string>();
  for (const alias of aliases)
    attempt(() => {
      const file = alias.getSourceFile();
      const name = alias.name.text;
      const word = refinement(file, name);
      const symbol = checker
        .getSymbolsInScope(alias, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
        .find((s) => s.name === word);
      const found = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const id = declaredFunction(found, names);
      const pred = id ? signatures.get(id)?.fn : undefined;
      if (
        !pred?.spec ||
        pred.params.length !== 1 ||
        pred.sort !== 'boolean' ||
        (pred.params[0].sort !== alias.type.getText() &&
          !(alias.type.getText() === 'number' && pred.params[0].sort === 'float64'))
      )
        fail(alias, 'Expected a unary boolean specification on ' + alias.type.getText());
      predicates.set(alias, pred.name);
      function checkUse(node: ts.Node) {
        if (
          ts.isTypeReferenceNode(node) &&
          ts.isIdentifier(node.typeName) &&
          node.typeName.text === name &&
          !ts.isParameter(node.parent) &&
          !ts.isFunctionDeclaration(node.parent) &&
          !ts.isVariableDeclaration(node.parent)
        )
          fail(node, 'Use a refinement directly on a parameter, return or local');
        ts.forEachChild(node, checkUse);
      }
      checkUse(file);
    });
  // The rest of the file is lowered, so only a component can replace a built-in method unseen.
  const replaced = new Set<string>();
  for (const node of components)
    attempt(() => {
      try {
        for (const name of moduleWrites(node.getSourceFile()).properties) replaced.add(name);
      } catch (e) {
        fail(node, (e as Error).message);
      }
    });
  for (const entry of signatures.values()) {
    // An import that the function uses was already rejected.
    if (unsupported.has(entry.fn.name)) continue;
    attempt(() => {
      owner = entry.fn.name;
      try {
        if (replaced.size) standardCalls(entry.declaration, replaced, names);
      } catch (e) {
        fail(entry.declaration, (e as Error).message);
      }
      // In TypeScript code the type annotations decide, not the JSDoc types.
      const lost = javascriptFile.test(entry.declaration.getSourceFile().fileName) && lostType(entry.declaration);
      if (lost) fail(lost.node, lost.message);
      lowerBody(entry, signatures, checker, libs, constants, names, predicates, projected);
    }, externals.get(entry.declaration));
  }
  if (sources[0] && !signatures.size && !diagnostics.length && !classes)
    diagnostics.push({ ...location(sources[0]), message: 'No functions to verify' });
  return {
    signatures,
    functions: fatal ? [] : [...signatures.values()].map((s) => s.fn).filter((fn) => !unsupported.has(fn.name)),
    diagnostics,
    unsupported,
    fatal,
    skipped: components.length,
  };
}
