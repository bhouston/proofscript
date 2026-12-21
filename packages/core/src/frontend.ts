import { numericSort, numericRefinement } from './numeric-refinement.js';
import { knownNumericType, numericAnnotationName } from './jsdoc-numeric.js';
import { errorChecks } from './error-budget.js';
import { leaves, recordDeclaration, recordFields, recordShape, recordValues } from './records.js';
import { contextField, contextValue, genericStep } from './callback-context.js';
import { trigArity } from './float64.js';
import { contractClass, inert } from './methods.js';
import {
  scalar,
  numeric,
  binary as scalarBinary,
  compoundOperator,
  convert as convertScalar,
  toText,
  type Typed,
} from './scalar.js';
import { isNative, isLemma, proofOnly, refinement } from './syntax.js';
import { parseRegex } from './regex.js';
import { dirname, resolve } from 'node:path';
import { collectionParts, isArray, isCollection, type CollectionSort } from './ir.js';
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
import { contractPack, type Libraries } from './library.js';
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

function location(node: ts.Node): Location {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart());
  return { file: source.fileName, line: line + 1, column: character + 1 };
}

class Unsupported extends Error {
  constructor(
    readonly node: ts.Node,
    message: string,
  ) {
    super(message);
  }
}

function fail(node: ts.Node, message: string): never {
  throw new Unsupported(node, message);
}

function primitive(type: ts.Type, node: ts.Node): Sort {
  if (type.isUnion()) {
    const sorts = new Set(type.types.map((t) => primitive(t, node)));
    if (sorts.size === 1) return [...sorts][0]!;
  }
  if (type.flags & ts.TypeFlags.BigIntLike) return 'bigint';
  if (type.flags & ts.TypeFlags.NumberLike) return 'number';
  if (type.flags & ts.TypeFlags.BooleanLike) return 'boolean';
  if (type.flags & ts.TypeFlags.StringLike) return 'string';
  const name = type.aliasSymbol?.name ?? type.getSymbol()?.name;
  let found = name && !name.startsWith('__') ? ', found ' + name : '';
  if (name === 'Map' || name === 'Set' || name === 'ReadonlyMap' || name === 'ReadonlySet')
    found = ts.isParameter(node)
      ? ', found ' + name + '. Write ReadonlyMap<K, V> or ReadonlySet<K> directly, without an alias'
      : ', found ' + name + '. Map and Set results are unsupported';
  else if (name === 'Array' || name === 'ReadonlyArray')
    found = ts.isFunctionDeclaration(node)
      ? ', found an array. Declare array results as readonly number[]'
      : ts.isParameter(node)
        ? name === 'Array'
          ? ', found a mutable array. Use readonly number[] or readonly bigint[]'
          : ', found an array. Array parameters need numeric, boolean or string elements'
        : ', found an array';
  return fail(node, 'Expected bigint, number, boolean or string' + found);
}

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

// Top-level constants and parameter defaults. Every operand is a literal,
// an earlier constant or a global Math or Number member, so evaluation is
// closed, has no effects and cannot throw. Uses inline the initializer, so
// each function interprets it in its own numeric mode with the usual checks.
type Constants = Set<ts.Declaration>;
function closed(node: ts.Expression, checker: ts.TypeChecker, constants: Constants): boolean {
  const global = (id: ts.Expression) =>
    ts.isIdentifier(id) && !!checker.getSymbolAtLocation(id)?.valueDeclaration?.getSourceFile().hasNoDefaultLib;
  const recurse = (child: ts.Expression) => closed(child, checker, constants);
  if (
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  )
    return true;
  if (ts.isParenthesizedExpression(node)) return recurse(node.expression);
  if (ts.isPrefixUnaryExpression(node))
    return (
      (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.ExclamationToken) &&
      recurse(node.operand)
    );
  if (ts.isConditionalExpression(node))
    return recurse(node.condition) && recurse(node.whenTrue) && recurse(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    // bigint division and remainder by zero throw.
    if (
      (op === ts.SyntaxKind.SlashToken || op === ts.SyntaxKind.PercentToken) &&
      checker.getTypeAtLocation(node.left).flags & ts.TypeFlags.BigIntLike
    )
      return false;
    return (
      op !== ts.SyntaxKind.CommaToken &&
      (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) &&
      op !== ts.SyntaxKind.InKeyword &&
      op !== ts.SyntaxKind.InstanceOfKeyword &&
      recurse(node.left) &&
      recurse(node.right)
    );
  }
  if (ts.isIdentifier(node)) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return (
      !!declaration &&
      (constants.has(declaration) || ((node.text === 'NaN' || node.text === 'Infinity') && global(node)))
    );
  }
  if (ts.isPropertyAccessExpression(node))
    return !node.questionDotToken && ['Math', 'Number'].includes(node.expression.getText()) && global(node.expression);
  if (ts.isCallExpression(node))
    return (
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      node.expression.expression.getText() === 'Math' &&
      global(node.expression.expression) &&
      // Deterministic functions only: inlining repeats the call at every use.
      ['abs', 'sign', 'min', 'max', 'floor', 'ceil', 'round', 'trunc', 'fround', 'imul', 'clz32', 'sqrt'].includes(
        node.expression.name.text,
      ) &&
      node.arguments.every(recurse)
    );
  return false;
}

type CheckedFunction = ts.FunctionDeclaration | ts.ArrowFunction;

// Creating a named const arrow does not execute its body or default parameters.
// Even arrows outside the checked subset can therefore be skipped individually.
function inertArrowBinding(
  d: ts.Node,
): d is ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.ArrowFunction } {
  return (
    ts.isVariableDeclaration(d) &&
    ts.isVariableDeclarationList(d.parent) &&
    (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
    ts.isIdentifier(d.name) &&
    !!d.initializer &&
    ts.isArrowFunction(d.initializer)
  );
}

// Keep native proof declarations and JavaScript JSDoc contracts on their
// existing paths. The TypeScript arrow itself supplies the signature.
function arrowBinding(
  d: ts.Node,
): d is ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.ArrowFunction } {
  return inertArrowBinding(d) && !d.type && !isNative(d.getSourceFile()) && d.getSourceFile().fileName.endsWith('.ts');
}

function functionBinding(fn: CheckedFunction) {
  return ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent) ? fn.parent : fn;
}

function* declarations(file: ts.SourceFile) {
  for (const node of file.statements) {
    if (!ts.isVariableStatement(node)) yield node;
    else for (const d of node.declarationList.declarations) if (inertArrowBinding(d)) yield d;
  }
}

function constant(
  node: ts.VariableStatement,
  checker: ts.TypeChecker,
  constants: Constants,
  attempt: (action: () => void) => void,
) {
  // Mutable bindings are not modeled, but their initializers still run at
  // module load. Admit only inert initializers; reads and writes in functions
  // remain unsupported and the bindings must not enter the constants set.
  if ((node.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Let) {
    for (const d of node.declarationList.declarations)
      attempt(() => {
        if (!ts.isIdentifier(d.name) || (d.initializer && !closed(d.initializer, checker, constants)))
          fail(d, 'Top-level let bindings need an initializer without effects or exceptions');
      });
    return;
  }
  if (
    (node.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword)
  )
    fail(node, 'Only top-level const declarations are supported');
  for (const d of node.declarationList.declarations)
    attempt(() => {
      if (inertArrowBinding(d)) return;
      const type = d.type ?? ts.getJSDocType(d);
      if (
        !ts.isIdentifier(d.name) ||
        !d.initializer ||
        (type &&
          ![
            ts.SyntaxKind.NumberKeyword,
            ts.SyntaxKind.BigIntKeyword,
            ts.SyntaxKind.BooleanKeyword,
            ts.SyntaxKind.StringKeyword,
          ].includes(type.kind)) ||
        !closed(d.initializer, checker, constants)
      )
        fail(
          d,
          'Top-level constants need a closed initializer of literals, operators, earlier constants and Math or Number members',
        );
      constants.add(d);
    });
}

type Numeric = 'number' | 'float64' | 'float32';
interface Policy {
  mixed: boolean;
  floating: boolean;
  defaultSort: Numeric;
}
function annotationSort(type: ts.TypeNode | undefined, checker: ts.TypeChecker): Numeric | undefined {
  return numericSort(numericAnnotationName(type, checker));
}

function numericDefaults(
  node: CheckedFunction,
  checker: ts.TypeChecker,
  legacyFloat: boolean,
  forceMixed: boolean,
): Policy {
  const tags = ts.getJSDocTags(node).filter((t) => t.tagName.text === 'numeric');
  const mode = tags[0]?.comment;
  if (tags.length && (tags.length !== 1 || (mode !== 'int' && mode !== 'float64')))
    fail(tags[0], 'Expected @numeric int or @numeric float64');
  function annotated(n: ts.Node): boolean {
    return (
      ((ts.isTypeReferenceNode(n) || ts.isImportTypeNode(n)) && !!annotationSort(n, checker)) ||
      (ts.isVariableDeclaration(n) && !!annotationSort(ts.getJSDocType(n), checker)) ||
      !!ts.forEachChild(n, annotated)
    );
  }
  const mixed =
    forceMixed ||
    !!tags.length ||
    annotated(node) ||
    node.parameters.some((param) => {
      const t = ts.getJSDocType(param);
      return t && annotated(t);
    }) ||
    !!annotationSort(ts.getJSDocReturnType(node), checker);
  const floating = mixed || legacyFloat;
  return { mixed, floating, defaultSort: floating && mode !== 'int' ? 'float64' : 'number' };
}

function declared(base: Sort, type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): Sort {
  if (base !== 'number') return base;
  if (!type) return policy.defaultSort;
  const sort = annotationSort(type, checker);
  if (sort) return sort;
  // TS erases aliases and can collapse unions of numeric types to number.
  // Do not silently drop a proof obligation in these unsupported forms.
  const visited = new Set<ts.Node>();
  function checkNested(node: ts.Node): void {
    if (visited.has(node)) return;
    visited.add(node);
    if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) {
      if (annotationSort(node, checker)) fail(node, 'Use a numeric annotation directly, without aliases or unions');
      if (ts.isTypeReferenceNode(node)) {
        const binding = checker.getSymbolAtLocation(node.typeName)?.declarations?.[0];
        if (binding && ts.isJSDocTypedefTag(binding) && binding.typeExpression) checkNested(binding.typeExpression);
      }
    }
    ts.forEachChild(node, checkNested);
  }
  checkNested(type);
  return policy.defaultSort;
}

function arraySort(
  annotation: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  mutable = false,
): ArraySort | undefined {
  const array =
    annotation &&
    (ts.isTypeOperatorNode(annotation) && annotation.operator === ts.SyntaxKind.ReadonlyKeyword
      ? annotation.type
      : mutable
        ? annotation
        : undefined);
  if (array && ts.isArrayTypeNode(array)) {
    const element = array.elementType;
    if (element.kind === ts.SyntaxKind.BigIntKeyword) return 'bigint[]';
    if (!mutable && element.kind === ts.SyntaxKind.StringKeyword) return 'string[]';
    if (!mutable && element.kind === ts.SyntaxKind.BooleanKeyword) return 'boolean[]';
    if (element.kind === ts.SyntaxKind.NumberKeyword || annotationSort(element, checker)) {
      const sort = declared('number', element, checker, policy);
      if (sort === 'float32') return 'float32[]';
      return sort === 'number' ? 'number[]' : 'float64[]';
    }
  }
}

// `Map<K, V>`, `Set<K>` and their readonly forms with scalar type arguments.
// Keys compare by SameValueZero, so object keys (compared by identity) are rejected.
function collectionSort(
  name: ts.Node,
  args: readonly ts.TypeNode[] | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): { sort: CollectionSort; readonly: boolean } | undefined {
  const text = ts.isIdentifier(name) ? name.text : '';
  const map = text === 'Map' || text === 'ReadonlyMap';
  const binding = checker.getSymbolAtLocation(name)?.declarations?.[0];
  if ((!map && text !== 'Set' && text !== 'ReadonlySet') || !binding?.getSourceFile().hasNoDefaultLib) return;
  if (args?.length !== (map ? 2 : 1))
    fail(
      name,
      `Annotate the ${map ? 'key and value types' : 'element type'}, for example ${map ? 'Map<string, number>' : 'Set<string>'}`,
    );
  const [key, value] = args.map((a) => {
    let base: Sort;
    try {
      base = primitive(checker.getTypeFromTypeNode(a), a);
    } catch {
      return fail(
        a,
        'Map and Set keys and values must be bigint, number, boolean or string. Object keys are unsupported',
      );
    }
    return declared(base, a, checker, policy);
  });
  return { sort: map ? `Map<${key!},${value!}>` : `Set<${key!}>`, readonly: text.startsWith('Readonly') };
}

function annotatedCollection(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy) {
  return type && ts.isTypeReferenceNode(type)
    ? collectionSort(type.typeName, type.typeArguments, checker, policy)
    : undefined;
}

function parameterSort(param: ts.ParameterDeclaration, checker: ts.TypeChecker, policy: Policy): Param['sort'] {
  const annotation = param.type ?? ts.getJSDocType(param);
  const collection = annotatedCollection(annotation, checker, policy);
  if (collection) {
    if (!collection.readonly)
      fail(
        param,
        'Declare Map and Set parameters as ReadonlyMap or ReadonlySet. The caller may hold another reference',
      );
    return collection.sort;
  }
  return (
    arraySort(annotation, checker, policy) ??
    declared(
      primitive(
        // A JSDoc optional parameter with a default is never undefined in the body.
        param.initializer
          ? checker.getNonNullableType(checker.getTypeAtLocation(param))
          : checker.getTypeAtLocation(param),
        param,
      ),
      annotation,
      checker,
      policy,
    )
  );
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

type Scope = Map<string, Param['sort']>;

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

// Only propose facts about simple integer guards. The engine checks them
// exactly like user clauses, even if the body changes the bound or counter.
function inferLoop(test: Expr, scope: Scope, body: Stmt[]) {
  let guard = test;
  while (guard.kind === 'binary' && guard.op === '&&') guard = guard.left;
  if (guard.kind !== 'binary' || guard.op !== '<') return;
  const { right, loc } = guard;
  const offset =
    guard.left.kind === 'binary' &&
    guard.left.op === '+' &&
    guard.left.right.kind === 'literal' &&
    (typeof guard.left.right.value === 'number' || typeof guard.left.right.value === 'bigint') &&
    guard.left.right.value >= 0
      ? guard.left
      : undefined;
  const left = offset ? offset.left : guard.left;
  if (left.kind !== 'var') return;
  const sort = scope.get(left.name);
  if (sort !== 'number' && sort !== 'bigint') return;
  const text =
    right.kind === 'string' && right.method === 'length' && right.args[0]?.kind === 'var'
      ? right.args[0].name
      : undefined;
  if (right.kind !== 'length' && right.kind !== 'var' && right.kind !== 'literal' && !text) return;
  const bound =
    right.kind === 'literal'
      ? String(right.value) + (sort === 'bigint' ? 'n' : '')
      : right.kind === 'length'
        ? right.name + '.length'
        : text
          ? text + '.length'
          : right.kind === 'var'
            ? right.name
            : '';
  const zero: Expr = { kind: 'literal', value: sort === 'bigint' ? 0n : 0, loc };
  function binary(op: string, a: Expr, b: Expr): Expr {
    return { kind: 'binary', op, left: a, right: b, loc };
  }
  const literal = (x: bigint): Expr => ({ kind: 'literal', value: sort === 'bigint' ? x : Number(x), loc });
  const show = (x: bigint) => String(x) + (sort === 'bigint' ? 'n' : '');
  // A final increment is a candidate, never an assumption. All writes,
  // including those hidden in nested control flow, still need induction.
  const last = body.at(-1);
  const update = last?.kind === 'assign' && last.name === left.name ? last.expr : undefined;
  const step =
    update?.kind === 'binary' &&
    update.op === '+' &&
    update.left.kind === 'var' &&
    update.left.name === left.name &&
    update.right.kind === 'literal' &&
    (typeof update.right.value === 'number' || typeof update.right.value === 'bigint') &&
    update.right.value > 0
      ? BigInt(update.right.value)
      : 1n;
  const lookahead = offset?.right.kind === 'literal' ? BigInt(offset.right.value) : 0n;
  const slack = step - 1n - lookahead;
  // Subtract from the index to avoid overflowing a large bound.
  const upper = slack > 0n ? binary('-', left, literal(slack)) : left;
  let invariant = binary('&&', binary('<=', zero, left), binary('<=', upper, right));
  let bounds =
    show(0n) + ' <= ' + left.name + ' && ' + left.name + (slack > 0n ? ' - ' + show(slack) : '') + ' <= ' + bound;
  if (step > 1n) {
    invariant = binary('&&', invariant, binary('===', binary('%', left, literal(step)), zero));
    bounds += ' && ' + left.name + ' % ' + show(step) + ' === ' + show(0n);
  }
  return {
    index: left.name,
    sort,
    limit: right,
    invariant,
    bounds,
    decreases: binary('-', right, left),
    distance: bound + ' - ' + left.name,
  };
}

// Houdini-style candidate invariants for a loop without explicit ones. These
// are guesses: the engine drops each candidate it cannot prove inductive
// (refuted or inconclusive) and rechecks the survivors like user clauses.
const maxCandidates = 24;
function guess(index: string, sort: 'number' | 'bigint', limit: Expr, scope: Scope, body: Stmt[], fn: Fn): Expr[] {
  const { loc } = limit;
  const num = (value: number, s: Sort | undefined = sort): Expr => ({
    kind: 'literal',
    value: s === 'bigint' ? BigInt(value) : value,
    loc,
  });
  const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const ref = (name: string): Expr => ({ kind: 'var', name, loc });
  const i = ref(index);
  const modified = new Set<string>();
  const unsigned = new Set<string>();
  const masks = new Map<string, Set<number>>();
  const bounded: { name: string; lower?: number; upper?: number }[] = [];
  const visit = (items: Stmt[]) => {
    for (const item of items) {
      if (item.kind === 'assign' && item.name !== index && scope.has(item.name)) modified.add(item.name);
      if (
        item.kind === 'assign' &&
        item.expr.kind === 'binary' &&
        item.expr.op === '>>>' &&
        item.expr.right.kind === 'literal' &&
        item.expr.right.value === 0
      )
        unsigned.add(item.name);
      if (
        item.kind === 'assign' &&
        scope.get(item.name) === 'number' &&
        item.expr.kind === 'binary' &&
        item.expr.op === '&' &&
        item.expr.right.kind === 'literal' &&
        typeof item.expr.right.value === 'number'
      ) {
        const found = masks.get(item.name) ?? new Set<number>();
        found.add(item.expr.right.value);
        masks.set(item.name, found);
      }
      if (item.kind === 'assign' && scope.get(item.name) === 'number') {
        const value = item.expr;
        if (
          value.kind === 'binary' &&
          value.op === '%' &&
          value.right.kind === 'literal' &&
          typeof value.right.value === 'number' &&
          Number.isSafeInteger(value.right.value) &&
          value.right.value > 0
        ) {
          bounded.push({ name: item.name, lower: 1 - value.right.value, upper: value.right.value - 1 });
        }
        if (value.kind === 'math' && (value.method === 'min' || value.method === 'max')) {
          for (const arg of value.args) {
            const literal = arg.kind === 'unary' && arg.op === '-' ? arg.operand : arg;
            if (literal.kind !== 'literal' || typeof literal.value !== 'number' || !Number.isSafeInteger(literal.value))
              continue;
            const bound = literal === arg ? literal.value : -literal.value;
            bounded.push(
              value.method === 'min' ? { name: item.name, upper: bound } : { name: item.name, lower: bound },
            );
          }
        }
      }
      if (item.kind === 'while') visit(item.body);
      if (item.kind === 'if') {
        visit(item.yes);
        visit(item.else);
      }
    }
  };
  visit(body);
  const out: Expr[] = [];
  const seen = new Set<string>();
  const add = (e: Expr) => {
    const k = key(e);
    if (out.length >= maxCandidates || seen.has(k)) return;
    seen.add(k);
    out.push(e);
  };
  // Weaken each postcondition conjunct and its quantified parts: the visited
  // prefix replaces the whole array and a modified local replaces the result.
  const parts: { result: string; expr: Expr }[] = [];
  const quantified = (e: Expr): Expr[] =>
    e.kind === 'quantifier' || e.kind === 'iterate' ? [e] : children(e).flatMap(quantified);
  for (const post of fn.ensures) {
    const conjuncts = (e: Expr): Expr[] =>
      e.kind === 'binary' && e.op === '&&' ? [...conjuncts(e.left), ...conjuncts(e.right)] : [e];
    for (const c of conjuncts(post.expr))
      for (const e of [c, ...quantified(c)]) parts.push({ result: post.result, expr: e });
  }
  // The index itself is a common result, as in a search that returns it.
  const results = [...modified, index].filter((v) => scope.get(v) === fn.sort);
  let fresh = 0;
  for (const { result, expr } of parts) {
    for (const v of [undefined, ...results]) {
      let changed = false;
      const weak = rewrite(expr, (e) => {
        if (e.kind === 'var' && e.name === result && v) return ((changed = true), ref(v));
        if (key(e) === key(limit) || (limit.kind === 'length' && e.kind === 'length' && e.name === limit.name))
          return ((changed = true), i);
        // xs.every/some over the scanned array becomes forall/exists over the prefix.
        if (
          e.kind === 'iterate' &&
          (e.method === 'every' || e.method === 'some') &&
          limit.kind === 'length' &&
          e.name === limit.name
        ) {
          const j = '#candidate' + fresh++;
          const at = (name: string) => (x: Expr) =>
            x.kind === 'var' && x.name === name
              ? ({ kind: 'index', name: e.name, index: ref(j), loc } as Expr)
              : undefined;
          let inner = rewrite(e.body, at(e.element));
          if (e.position)
            inner = rewrite(inner, (x) => (x.kind === 'var' && x.name === e.position ? ref(j) : undefined));
          changed = true;
          return {
            kind: 'quantifier',
            op: e.method === 'every' ? 'forall' : 'exists',
            name: j,
            lower: num(0, 'number'),
            upper: i,
            body: inner,
            loc,
          };
        }
        return undefined;
      });
      if (!changed || mentions(weak, result)) continue;
      add(weak);
      // An early return can leave the opposite fact about the visited prefix.
      if (weak.kind === 'quantifier') add({ kind: 'unary', op: '!', operand: weak, loc });
    }
  }
  // Bounds on counters and accumulators, scaled by constants from the contract.
  const constants = new Set<number>([1]);
  const collect = (e: Expr) => {
    if (e.kind === 'literal' && (typeof e.value === 'number' || typeof e.value === 'bigint')) {
      const value = Math.abs(Number(e.value));
      if (Number.isInteger(value) && value > 1 && value <= 2 ** 20 && constants.size < 4) constants.add(value);
    }
    children(e).forEach(collect);
  };
  fn.requires.forEach(collect);
  fn.ensures.forEach((post) => collect(post.expr));
  // One template at a time across all locals, so a cap still covers each local.
  const integers = [...modified].filter((v) => scope.get(v) === 'number' || scope.get(v) === 'bigint');
  // A zero-fill shift by zero yields a uint32. These are only candidates:
  // Houdini must prove them at entry and after every possible write.
  for (const v of integers) if (unsigned.has(v)) add(bin('<=', ref(v), num(2 ** 32 - 1, 'number')));
  for (const v of integers) for (const mask of masks.get(v) ?? []) add(bin('<=', ref(v), num(mask, 'number')));
  for (const { name, lower, upper } of bounded) {
    if (lower !== undefined) add(bin('<=', num(lower, 'number'), ref(name)));
    if (upper !== undefined) add(bin('<=', ref(name), num(upper, 'number')));
  }
  const booleans = [...modified].filter((v) => scope.get(v) === 'boolean');
  const templates: ((v: string, s: Sort) => Expr | undefined)[] = [
    (v, s) => bin('<=', num(0, s), ref(v)),
    ...[...constants].map((k) => (v: string, s: Sort) => {
      if (s !== sort) return undefined;
      return bin('<=', ref(v), k === 1 ? i : bin('*', num(k), i));
    }),
    ...[...constants].map((k) => (v: string, s: Sort) => {
      if (s !== sort) return undefined;
      return bin('<=', { kind: 'unary', op: '-', operand: k === 1 ? i : bin('*', num(k), i), loc }, ref(v));
    }),
    (v, s) => bin('===', ref(v), num(-1, s)),
  ];
  for (const v of booleans) add(ref(v));
  for (const v of booleans) add({ kind: 'unary', op: '!', operand: ref(v), loc });
  for (const template of templates)
    for (const v of integers) {
      const e = template(v, scope.get(v) as Sort);
      if (e) add(e);
    }
  return out;
}

function key(e: Expr) {
  return JSON.stringify(e, (k, v) => (k === 'loc' ? undefined : typeof v === 'bigint' ? v + 'n' : v));
}

function isExpr(value: unknown): value is Expr {
  return !!value && typeof value === 'object' && 'kind' in value && 'loc' in value;
}

export function children(e: Expr): Expr[] {
  const direct = Object.values(e).flatMap((v) => (Array.isArray(v) ? v.filter(isExpr) : isExpr(v) ? [v] : []));
  return e.kind === 'binding' && e.check ? [...direct, e.check.expr] : direct;
}

// Rebuild an expression bottom-up, replacing each node for which `f` returns a value.
export function rewrite(e: Expr, f: (e: Expr) => Expr | undefined): Expr {
  const copy: Record<string, unknown> = { ...e };
  for (const [k, v] of Object.entries(e)) {
    if (Array.isArray(v)) copy[k] = v.map((x) => (isExpr(x) ? rewrite(x, f) : x));
    else if (isExpr(v)) copy[k] = rewrite(v, f);
  }
  if (e.kind === 'binding' && e.check) copy.check = { ...e.check, expr: rewrite(e.check.expr, f) };
  // Substitute the result in a callback before turning every/some into a prefix quantifier.
  const rebuilt = copy as Expr;
  return f(rebuilt) ?? rebuilt;
}

function mentions(e: Expr, name: string): boolean {
  return (e.kind === 'var' && e.name === name) || children(e).some((c) => mentions(c, name));
}

export interface Signature {
  policy: Policy;
  returnsVoid: boolean;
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
  signatures: Map<string, Signature>,
  checker: ts.TypeChecker,
  generic: boolean,
) {
  const candidate = ts.isIdentifier(arg) && signatures.get(arg.text);
  if (
    !candidate ||
    candidate.declaration.getSourceFile() !== arg.getSourceFile() ||
    checker.getSymbolAtLocation(arg)?.valueDeclaration !== functionBinding(candidate.declaration)
  )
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
) {
  const { declaration, fn, objects, returnsVoid, policy } = signature;
  const { mixed, floating: float64 } = policy;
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
  function proofContext() {
    return !loopTest && (inContract || inAssertion || fn.spec || fn.lemma);
  }
  // A block-scoped local that shadows an outer binding gets a fresh IR name.
  // Its scope drops the hidden outer name, so a lookup by spelling fails
  // instead of reading the outer variable.
  const renames = new Map<ts.Symbol, string>();
  let renamed = 0;
  function irName(id: ts.Identifier, binding = checker.getSymbolAtLocation(id)) {
    return (binding && renames.get(binding)) ?? id.text;
  }

  // A scalar refinement is a named predicate. Translate it into ordinary
  // obligations so calls, local writes and returns all use the same solver.
  function obligation(type: ts.TypeNode | undefined, name: string, at: ts.Node) {
    const array =
      type &&
      ts.isTypeOperatorNode(type) &&
      type.operator === ts.SyntaxKind.ReadonlyKeyword &&
      ts.isArrayTypeNode(type.type)
        ? type.type
        : undefined;
    const numericType = numericAnnotationName(array ? array.elementType : type, checker);
    if (numericType) {
      const expr = numericRefinement(numericType, name, location(at), !!array);
      if (expr) return { expr, refinement: array ? numericType + '[]' : numericType };
    }
    if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
    const predicate = refinement(declaration.getSourceFile(), type.typeName.text);
    if (!predicate) return;
    if (fn.spec) fail(type, 'Specifications must use unrefined primitive types');
    const loc = location(at);
    const target = signatures.get(predicate)?.fn.params[0]?.sort;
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
    if (
      call.questionDotToken ||
      !ts.isPropertyAccessExpression(access) ||
      access.questionDotToken ||
      !ts.isIdentifier(access.expression)
    )
      return;
    const receiver = access.expression.text;
    const global = receiver === 'Math' ? 'Math' : receiver === 'Number' ? 'NumberConstructor' : undefined;
    const object = objects.get(receiver);
    const spec = (object ?? (global && libs.get(global)))?.external.get(access.name.text);
    if (!spec) return;
    if (!object && !checker.getSymbolAtLocation(access.expression)?.valueDeclaration?.getSourceFile().hasNoDefaultLib)
      fail(call, 'Expected the global ' + receiver + ' object');
    if (!mixed && spec.float64 !== float64)
      fail(call, spec.name + ' requires ' + (spec.float64 ? 'float64' : 'safe-integer') + ' mode');
    if (inContract || inAssertion || quantified || fn.spec || fn.lemma)
      fail(call, 'External methods are only supported in executable code');
    if (call.typeArguments || call.arguments.length !== spec.params.length)
      fail(call, 'Invalid argument count for ' + spec.name);
    const args = call.arguments.map((arg, i) => expected(arg, scope, spec.params[i]!.sort));
    return { kind: 'external', loc: location(call), receiver, spec, args };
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
      !signatures.has('String')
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
          const shadowName = d.name.text;
          const outer = scope.get(shadowName);
          if (
            isArray(outer) ||
            isCollection(outer) ||
            objects.has(shadowName) ||
            scope.has('#record:' + shadowName) ||
            fn.records?.some((entry) => entry.name === shadowName)
          )
            return fail(d, 'Array callback locals cannot shadow an outer array, collection or record');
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
    const [element, position] = arrow.parameters.map((p) => {
      const id = parameterName(p).text;
      if (scope.has(id) || objects.has(id)) fail(p, 'Callback parameters cannot shadow a binding');
      return id;
    });
    const inner = new Map(scope).set(element!, elementSort(sort));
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
    const [acc, element, position] = arrow.parameters.map((p) => {
      const id = parameterName(p).text;
      if (scope.has(id) || objects.has(id)) fail(p, 'Callback parameters cannot shadow a binding');
      return id;
    });
    const state = new Map(scope).set(acc!, init.sort);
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
    if (ts.isIdentifier(node)) {
      const sort = scope.get(node.text);
      if (!isArray(sort)) return;
      if (mutable.has(node.text) && !returning)
        fail(node, 'A mutable local array cannot be aliased. Return it or read it with .length and indexing');
      result = { sort, expr: { kind: 'array', loc, name: node.text } };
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
      const name = node.expression.expression.text;
      const method = node.expression.name.text;
      const sort = scope.get(name);
      if (!isArray(sort) || objects.has(name)) return;
      const mapped = iterate(
        node,
        scope,
        name,
        sort,
        method,
        method === 'map' && target ? elementSort(target) : undefined,
      );
      result = { sort: mapped.sort!, expr: mapped.expr };
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const sort = signatures.get(node.expression.text)?.fn.arrayResult;
      if (!sort) return;
      arrayCall = true;
      result = { sort, expr: expression(node, scope).expr };
    } else return;
    if (target && result.sort !== target) fail(original, 'Expected readonly ' + target);
    return result;
  }

  function expression(node: ts.Expression, scope: Scope, lemmaStatement = false, bind?: string): Typed {
    const loc = location(node);
    const wantArray = arrayCall;
    arrayCall = false;
    let inner: ts.Expression = node;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (
      ts.isNonNullExpression(inner) ||
      (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      const call = ts.isNonNullExpression(inner) ? inner.expression : inner.left;
      const read = collectionRead(call, scope, ts.isNonNullExpression(inner) ? null! : inner.right);
      if (read) return read;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      // Under strict null checks a left operand of a non-nullable primitive
      // type is the value. The right operand never runs.
      const type = checker.getTypeAtLocation(node.left);
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || checker.getNonNullableType(type) !== type)
        fail(node, 'Nullish coalescing needs a left operand whose type excludes null and undefined');
      return expression(node.left, scope);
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
      if (objects.has(node.text)) fail(node, 'Whole library objects cannot be used as values');
      const binding = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const callbackLocal = binding && callbackLocals.get(binding);
      if (callbackLocal) return callbackLocal;
      if (binding && callbackDeclared.has(binding)) fail(node, 'Callback local used before its declaration');
      if (binding && ghosts.has(binding) && !proofContext()) fail(node, 'Ghost values cannot affect executable code');
      const value = binding?.valueDeclaration;
      if (value && constants.has(value)) return expression((value as ts.VariableDeclaration).initializer!, new Map());
      if (
        float64 &&
        (node.text === 'NaN' || node.text === 'Infinity') &&
        binding?.valueDeclaration?.getSourceFile().hasNoDefaultLib
      )
        return {
          sort: 'float64',
          expr: { kind: 'literal', loc, floating: true, value: node.text === 'NaN' ? NaN : Infinity },
        };
      const name = irName(node, binding);
      const sort = scope.get(name);
      if (!sort) return fail(node, `Unknown or unsupported variable '${node.text}'`);
      if (isArray(sort)) fail(node, 'Arrays support only .length and indexed reads');
      if (isCollection(sort))
        fail(node, 'Use a Map or Set only through size, has, get and its update methods. It cannot be aliased');
      return { sort, expr: { loc, kind: 'var', name } };
    }
    if (
      (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression)
    ) {
      const name = node.expression.text;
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
          expr: { kind: 'var', name: name + '.' + field.name, loc, ...(field.payload && { guard: name + '.ok' }) },
        };
      }
      if (name === 'Number' && ts.isPropertyAccessExpression(node)) {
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
      const object = objects.get(name);
      if (object) {
        if (ts.isElementAccessExpression(node) && object.elements) {
          const offset = expected(node.argumentExpression, scope, 'number');
          return {
            sort: 'number',
            expr: { kind: 'read', loc, name, offset, method: 'indexed read', spec: { ...object.elements, width: 1 } },
          };
        }
        if (!ts.isPropertyAccessExpression(node) || !object.fields.has(node.name.text))
          fail(node, 'Expected a declared library field');
        return {
          sort: object.fields.get(node.name.text)!.sort,
          expr: { loc, kind: 'var', name: name + '.' + node.name.text },
        };
      }
      const sort = scope.get(name);
      if (name === 'Number' && !sort && ts.isPropertyAccessExpression(node))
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
    if (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      ts.isIdentifier(node.expression.expression)
    ) {
      const receiver = node.expression.expression;
      const name = receiver.text;
      const method = node.expression.name.text;
      const receiverSort = scope.get(name);
      if (isCollection(receiverSort)) return collectionRead(node, scope)!;
      if (isArray(receiverSort) && !objects.has(name)) {
        if (method === 'map' || method === 'filter')
          fail(node, 'Bind a ' + method + ' result directly to a const or return it');
        if (method === 'reduce') return reduce(node, scope, name, receiverSort);
        const { expr } = iterate(node, scope, name, receiverSort, method);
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
          // Rounding the binary64 quotient of two safe integers is exact for
          // floor, ceil and trunc. Round needs an exact quotient, so the
          // divisor must be a power of two. See integerQuotient in engine.ts.
          const left = expression(division.left, scope);
          const right = expression(division.right, scope);
          const divisor = Number(ts.isNumericLiteral(division.right) ? division.right.text : NaN);
          if (
            left.sort === 'number' &&
            right.sort === 'number' &&
            (method !== 'round' || (Number.isSafeInteger(divisor) && divisor > 0 && (divisor & (divisor - 1)) === 0))
          ) {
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
      const spec = objects.get(name)?.methods.get(method);
      if (!spec) {
        const type = checker.getTypeAtLocation(receiver).getSymbol()?.name ?? name;
        const pack = libs.has(type) ? undefined : contractPack(type, method);
        fail(node, `Unsupported library method ${type}.${method}` + (pack ? `. Try --contracts ${pack}` : ''));
      }
      if (!spec.encoding && (inContract || inAssertion || fn.spec))
        fail(node, 'Unmodeled library reads inside contracts are unsupported');
      if (node.arguments.length !== 1 && !(spec.littleEndian && node.arguments.length === 2))
        fail(node, 'Invalid argument count for ' + method);
      const offset = expected(node.arguments[0]!, scope, 'number');
      const littleEndian = node.arguments[1] && expected(node.arguments[1], scope, 'boolean');
      return { sort: 'number', expr: { loc, kind: 'read', name, method, offset, littleEndian, spec } };
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && !node.questionDotToken) {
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
        if (scope.has(param.text) || objects.has(param.text)) fail(param, 'Quantifier cannot shadow a binding');
        if (primitive(checker.getTypeAtLocation(param), param) !== 'number')
          fail(param, 'Expected a numeric quantifier index');
        const saved = quantified;
        quantified = true;
        const start = expected(lo, scope, 'number');
        const upper = expected(hi, scope, 'number');
        const body = expected(predicate.body, new Map(scope).set(param.text, 'number'), 'boolean');
        quantified = saved;
        return { sort: 'boolean', expr: { kind: 'quantifier', loc, op, name: param.text, lower: start, upper, body } };
      }
      const name = node.expression.text;
      if (
        fn.callback === name &&
        checker.getSymbolAtLocation(node.expression)?.valueDeclaration === declaration.parameters[0]
      ) {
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
      const target = signatures.get(name);
      if (
        !target ||
        !resolveSymbol(node.expression, checker)?.declarations?.includes(functionBinding(target.declaration))
      )
        return fail(node, 'Only direct calls to verified functions are supported');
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
      const callback = target.fn.callback ? checkCallback(node.arguments[0], signatures, checker, generic) : undefined;
      if (generic) {
        const context = node.arguments[2];
        const value = callback?.field ? contextValue(context, callback.field) : context;
        if (!value) fail(context, 'Expected a fresh record literal for the callback context');
        // The step was proved for every context. Erasure is safe only for
        // arguments with no calls, checks, side effects or partial arithmetic.
        if (!ts.isBigIntLiteral(value) && !(ts.isIdentifier(value) && scope.get(value.text) === 'bigint'))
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
          if (!ts.isIdentifier(arg) || scope.get(arg.text) !== sort) fail(arg, `Expected a ${sort} binding`);
          return [{ loc: location(arg), kind: 'var', name: arg.text }];
        }
        if (isArray(sort)) {
          if (!ts.isIdentifier(arg) || scope.get(arg.text) !== sort)
            fail(arg, `Expected a readonly ${sort} parameter identifier`);
          // A specification or lemma reads the current state and keeps no reference.
          if (mutable.has(arg.text) && !target.fn.spec && !target.fn.lemma)
            fail(arg, 'A mutable local array cannot be passed to a function. Pass a copy made with map');
          return [{ loc: location(arg), kind: 'var', name: arg.text }];
        }
        return [expected(arg, scope, sort)];
      });
      if (target.fn.fields && !bind) fail(node, 'Bind a record call directly to a const');
      return {
        sort: target.fn.sort,
        expr: { loc, kind: 'call', name, args, ...(target.fn.fields && { bind }), ...(callback && { callback }) },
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

  function declare(name: ts.Identifier, scope: Scope) {
    if (
      scope.has(name.text) ||
      scope.has('#shadowed:' + name.text) ||
      scope.has('#record:' + name.text) ||
      objects.has(name.text) ||
      fn.records?.some((r) => r.name === name.text)
    )
      fail(name, 'Shadowing is unsupported');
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
    const array = ts.isIdentifier(source) ? scope.get(source.text) : undefined;
    if (!isArray(array) || !ts.isIdentifier(source))
      fail(
        node.expression,
        'for...of is only supported over a readonly array parameter or const array local. Strings, Maps, Sets and other iterables are unsupported',
      );
    const name = source.text;
    for (const id of index ? [index, element] : [element]) declare(id, scope);
    if (index?.text === element.text) fail(element, 'Shadowing is unsupported');
    const k = index?.text ?? element.text + '#index';
    const kLoc = index ? location(index) : loc;
    const at = location(element);
    const counter: Expr = { loc: kLoc, kind: 'var', name: k };
    const inner = new Map(scope);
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
      name: element.text,
      expr: { loc: at, kind: 'index', name, index: counter },
    };
    const head = (body: Scope) => {
      body.set(element.text, elementSort(array));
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
      if (
        ts.isIdentifier(call.expression) &&
        !call.questionDotToken &&
        signatures.get(call.expression.text)?.fn.lemma
      ) {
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
      let name = d.name.text;
      const symbol = checker.getSymbolAtLocation(d.name);
      const shadows = scope.has(name) || scope.has('#shadowed:' + name);
      if (shadows) {
        // Only a let or const in a nested block can shadow. Arrays and records
        // are tracked by spelling, so only scalar locals are renamed.
        if (
          scope.has('#record:' + name) ||
          objects.has(name) ||
          isArray(scope.get(name)) ||
          (symbol && mutated.has(symbol))
        )
          fail(d.name, 'Shadowing is supported only for scalar locals');
        scope.delete(name);
        scope.set('#shadowed:' + name, 'boolean');
        name += '#' + ++renamed;
        renames.set(symbol!, name);
      } else declare(d.name, scope);
      if (symbol && mutated.has(symbol)) return local(d, scope);
      const collection = !ghost && newCollection(d, scope);
      if (collection) return collection;
      const array =
        !ghost && arrayValue(d.initializer, scope, arraySort(d.type ?? ts.getJSDocType(d), checker, policy));
      if (array) {
        if (shadows) fail(d.name, 'Shadowing is supported only for scalar locals');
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
        if (shadows) fail(d.name, 'Shadowing is supported only for scalar locals');
        scope.set('#record:' + name, 'boolean');
        bindRecord(d.name, signatures.get(initial.expr.name)!.fn.fields!);
        return [{ loc: location(d), kind: 'const', name, expr: initial.expr } as Stmt];
      }
      const annotation = d.type ?? ts.getJSDocType(d);
      const sort = annotation
        ? declared(primitive(checker.getTypeAtLocation(d), d), annotation, checker, policy)
        : initial.sort;
      const expr = convert(initial, sort, d);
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
  function newCollection(d: ts.VariableDeclaration, scope: Scope): Stmt[] | undefined {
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
    const name = (d.name as ts.Identifier).text;
    scope.set(name, collection.sort);
    collections.add(name);
    const kind = d.parent.flags & ts.NodeFlags.Let ? 'let' : 'const';
    return [{ loc: location(d), kind, name, expr: { kind: 'collection', loc: location(init), sort: collection.sort } }];
  }

  // `m.set(k, v)`, `s.add(k)`, `x.delete(k)` and `x.clear()` statements on a local Map or Set.
  function collectionUpdate(call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return;
    const name = callee.expression.text;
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
    const sort = ts.isIdentifier(receiver) ? scope.get(receiver.text) : undefined;
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(callee) || !isCollection(sort)) return;
    const name = (receiver as ts.Identifier).text;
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
  function local(d: ts.VariableDeclaration, scope: Scope): Stmt[] {
    const name = (d.name as ts.Identifier).text;
    const init = d.initializer!;
    if (!ts.isArrayLiteralExpression(init))
      fail(d, 'Only an array literal assigned to a local can be mutated with push or index assignment');
    const values = init.elements.map((e) => {
      if (ts.isSpreadElement(e) || ts.isOmittedExpression(e)) fail(e, 'Expected a dense array literal without spreads');
      return expression(e, scope);
    });
    const annotation = d.type ?? ts.getJSDocType(d);
    const sort =
      (annotation && arraySort(annotation, checker, policy, true)) ??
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
    if (ts.isIdentifier(receiver) && objects.has(receiver.text)) return;
    if (callee.name.text !== 'push') {
      if (ts.isIdentifier(receiver) && isArray(scope.get(receiver.text)))
        fail(call, 'Unsupported array method ' + callee.name.text + '. Only push can change a local array');
      return;
    }
    if (!ts.isIdentifier(receiver) || !mutable.has(receiver.text) || call.questionDotToken || callee.questionDotToken)
      return fail(call, aliasing('push'));
    const sort = scope.get(receiver.text) as ArraySort;
    const values = call.arguments.map((arg) => {
      if (ts.isSpreadElement(arg)) fail(arg, 'Spread arguments to push are unsupported');
      return expected(arg, scope, elementSort(sort));
    });
    const loc = location(call);
    return [{ loc, kind: 'assign', name: receiver.text, expr: { kind: 'push', loc, name: receiver.text, values } }];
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
      if (!ts.isIdentifier(receiver) || !mutable.has(receiver.text)) fail(left, aliasing('Index assignment'));
      if (assignment?.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
        fail(update, 'Only r[i] = e is supported on a local array. Write r[i] = r[i] + e instead');
      const sort = scope.get(receiver.text) as ArraySort;
      const index = expected(left.argumentExpression, scope, 'number');
      const value = expected(assignment.right, scope, elementSort(sort));
      return [
        { loc, kind: 'assign', name: receiver.text, expr: { kind: 'store', loc, name: receiver.text, index, value } },
      ];
    }
    if (!ts.isIdentifier(left)) fail(left, 'Assignment only supported for let locals and parameters');
    const symbol = checker.getSymbolAtLocation(left);
    const binding = symbol?.valueDeclaration;
    const name = irName(left, symbol);
    const sort = scope.get(name);
    if (mutable.has(left.text)) fail(left, 'A mutable local array cannot be reassigned. Use push or r[i] = e');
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
      const suggestion = /\.[cm]?jsx?$/.test(binding.getSourceFile().fileName)
        ? `annotate ${left.text} as float64`
        : `use let ${left.text}: float64 = ${binding.initializer.getText()}`;
      expr = {
        ...expr,
        message: `Conversion to int requires a safe integer. ${left.text} was inferred as int from its initializer; ${suggestion} if it should hold floating-point values`,
      };
    }
    return write({ loc, kind: 'assign', name, expr }, binding.type ?? ts.getJSDocType(binding), name, node);
  }

  for (const input of fn.params) {
    if (!input.refinement || input.range) continue;
    const requirement = numericRefinement(input.refinement, input.name, fn.loc, false);
    if (requirement) fn.requires.push(requirement);
  }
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
      fn.body.push({
        loc: location(parameter.initializer),
        kind: 'const',
        name: '#default:' + i,
        expr: expected(
          parameter.initializer,
          new Map(),
          fn.params.find((p) => p.name === parameter.name.getText())!.sort as Sort,
        ),
      });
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
          const result = parameterName(param).text;
          if (fn.fields) bindRecord(parameterName(param), fn.fields);
          if (params.has(result) || objects.has(result)) fail(param, 'Result cannot shadow a parameter');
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
              fn.lemma || fn.fields ? params : new Map(params).set(result, fn.arrayResult ?? fn.sort),
              'boolean',
            ),
          });
        }
        continue;
      }
    }
    inContract = false;
    fn.body.push(...statement(node, locals));
  }
  // The engine checks direct induction for lemmas and executable functions alike.
  if (fn.lemma && !fn.ensures.length) fail(declaration, 'Lemmas require a guarantee');
  if (returnsVoid) fn.body.push(complete(fn.loc));
}

function resolveSymbol(name: ts.Identifier, checker: ts.TypeChecker) {
  const symbol = checker.getSymbolAtLocation(name);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

function checkImport(node: ts.ImportDeclaration, sources: ts.SourceFile[], checker: ts.TypeChecker) {
  const clause = node.importClause;
  if (
    !ts.isStringLiteral(node.moduleSpecifier) ||
    !clause ||
    clause.name ||
    !clause.namedBindings ||
    !ts.isNamedImports(clause.namedBindings)
  )
    fail(node, 'Only named value imports are supported');
  const path = node.moduleSpecifier.text;
  const contracts = path === '@rattlescript/core';
  if (!contracts && !path.startsWith('./') && !path.startsWith('../'))
    fail(node, 'Only @rattlescript/core and relative imports are supported');
  if (!contracts) {
    const source = node.getSourceFile();
    const requested = resolve(dirname(source.fileName), path);
    const target = checker.getSymbolAtLocation(node.moduleSpecifier)?.declarations?.find(ts.isSourceFile);
    // TypeScript can prefer foo.ts even when an explicit ./foo.js exists.
    // Only accept extension substitution when the JS is still to be built.
    const resolved = target && resolve(target.fileName);
    const tsBuild =
      source.fileName.endsWith('.ts') &&
      requested.endsWith('.js') &&
      !ts.sys.fileExists(requested) &&
      resolved === requested.slice(0, -3) + '.ts';
    if (isNative(source)) {
      if (!target || !isNative(target) || resolved !== requested + '.ts' || !clause.namedBindings.elements.length)
        fail(node, 'Expected a named native proof import');
    } else if ((target && isNative(target)) || !resolved || (!tsBuild && resolved !== requested))
      fail(node, 'Ambiguous relative import. Use the exact implementation path');
  }
  for (const specifier of clause.namedBindings.elements) {
    if (clause.isTypeOnly || specifier.isTypeOnly) {
      const imported = (specifier.propertyName ?? specifier.name).text;
      if (contracts && (knownNumericType(imported) || imported === 'IncreasingBigInt' || imported === 'GrowingStep'))
        continue;
      // A record type declared in a supplied module carries no runtime code.
      const declaration = resolveSymbol(specifier.name, checker)?.declarations?.[0];
      if (
        !contracts &&
        declaration &&
        sources.includes(declaration.getSourceFile()) &&
        recordDeclaration(declaration, checker)
      )
        continue;
      fail(specifier, 'Type imports are unsupported, except readonly record types from a supplied module');
    }
    if (contracts) continue;
    if (specifier.propertyName) fail(specifier, 'Relative imports cannot use aliases');
    const declaration = resolveSymbol(specifier.name, checker)?.valueDeclaration;
    if (
      !declaration ||
      (!ts.isFunctionDeclaration(declaration) && !inertArrowBinding(declaration)) ||
      !sources.includes(declaration.getSourceFile())
    )
      fail(specifier, 'Import must resolve to a supplied function declaration');
    if (isNative(node.getSourceFile()) && !proofOnly(declaration))
      fail(specifier, 'Native imports require a specification or lemma');
  }
}

// Collect signatures first so that calls can refer to later declarations.
export function lower(
  source: ts.SourceFile | ts.SourceFile[],
  checker: ts.TypeChecker,
  libs: Libraries = new Map(),
  float64 = false,
  forceMixed = false,
): {
  functions: Fn[];
  diagnostics: Diagnostic[];
  signatures: Map<string, Signature>;
  unsupported: Set<string>;
  fatal: boolean;
} {
  const signatures = new Map<string, Signature>();
  const diagnostics: Diagnostic[] = [];
  // A failure inside one function only removes that function. Its callers
  // then fail as unverified callees. Anything else makes the module unusable.
  const unsupported = new Set<string>();
  let fatal = false;
  let owner: string | undefined;
  function attempt(action: () => void) {
    owner = undefined;
    try {
      action();
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      diagnostics.push({ ...location(e.node), message: e.message });
      if (owner === undefined) fatal = true;
      else if (owner) unsupported.add(owner);
    }
  }

  const aliases: ts.TypeAliasDeclaration[] = [];
  let classes = false;
  const sources = Array.isArray(source) ? source : [source];
  // Constants first, so a default can name one declared later in the file.
  // An invalid constant could throw when the module loads, so it is fatal.
  const constants: Constants = new Set();
  for (const file of sources)
    for (const node of file.statements)
      if (ts.isVariableStatement(node)) attempt(() => constant(node, checker, constants, attempt));
  for (const file of sources)
    for (const item of declarations(file))
      attempt(() => {
        const node = ts.isVariableDeclaration(item) ? item.initializer : item;
        if (inertArrowBinding(item)) {
          owner = item.name.text;
          if (!arrowBinding(item)) fail(item, 'Unsupported top-level arrow declaration');
        } else if (ts.isFunctionDeclaration(node) && node.name) owner = node.name.text;
        if (ts.isTypeAliasDeclaration(node) && refinement(file, node.name.text)) {
          aliases.push(node);
          return;
        }
        if (ts.isImportDeclaration(node)) return checkImport(node, sources, checker);
        // The isolated method checker verifies these classes in a separate pass.
        if (contractClass(node) && /(?<!\.rts)\.[jt]s$/.test(file.fileName)) {
          classes = true;
          return;
        }
        if (recordDeclaration(node, checker)) return;
        if (inert(node)) owner = '';
        if (
          (!ts.isFunctionDeclaration(node) && !ts.isArrowFunction(node)) ||
          (ts.isFunctionDeclaration(node) && !node.name) ||
          !node.body ||
          node.asteriskToken ||
          node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword && m.kind !== ts.SyntaxKind.DefaultKeyword)
        ) {
          return fail(
            node,
            ts.isClassDeclaration(node)
              ? file.fileName.endsWith('.rts.ts')
                ? 'Unsupported top-level class in a .rts file. Declare classes in a .ts or .js file'
                : 'Unsupported top-level class. Add JSDoc contracts to its methods to check them'
              : 'Unsupported top-level statement. Expected a named synchronous function, named import or const',
          );
        }
        const name = ts.isVariableDeclaration(item) ? item.name.text : node.name!.text;
        if (signatures.has(name)) fail(node, 'Duplicate function');
        owner = name;
        const objects: Libraries = new Map();
        const records: Shape = [];
        const params: Param[] = [];
        let callback: string | undefined;
        const callbackContext = ts.isFunctionDeclaration(node) ? genericStep(node, checker) : undefined;
        if (node.typeParameters && !callbackContext) fail(node, 'Expected a generic step with one opaque context');
        const numericPolicy = numericDefaults(node, checker, float64, forceMixed);
        const names = new Set<string>();
        for (const param of node.parameters) {
          const id = parameterName(param, true).text;
          if (param.initializer) {
            if (
              proofOnly(node) ||
              callbackContext ||
              node.parameters.some((p) => increasingCallback(p.type, checker, !!callbackContext))
            )
              fail(param, 'Defaults are supported only on parameters of first-order executable functions');
            if (!closed(param.initializer, checker, constants))
              fail(
                param.initializer,
                'Parameter defaults must be closed constant expressions without parameters or calls',
              );
          }
          if (names.has(id)) fail(param, 'Duplicate parameter');
          names.add(id);
          const type = param.type ?? ts.getJSDocType(param);
          if (callbackContext && param === node.parameters[2]) continue;
          if (increasingCallback(param.type, checker, !!callbackContext)) {
            if (ts.isArrowFunction(node) || node.modifiers?.length || proofOnly(node) || param !== node.parameters[0])
              fail(
                param,
                (callbackContext ? 'GrowingStep' : 'IncreasingBigInt') +
                  ' must be the first parameter of a private executable function',
              );
            callback = id;
            continue;
          }
          const library =
            type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments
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
            for (const [field, info] of library.fields) {
              if (info.sort !== 'number' && !numericPolicy.mixed)
                fail(param, 'Floating library fields require mixed mode');
              params.push({ name: id + '.' + field, ...info });
            }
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
        const fields = recordFields(node.type, numericPolicy.defaultSort, fail);
        if (fields && proofOnly(node)) fail(node, 'Record results require an executable function');
        const arrayResult = arraySort(node.type ?? ts.getJSDocReturnType(node), checker, numericPolicy);
        if (arrayResult && (proofOnly(node) || callback))
          fail(node, 'Array results require an executable first-order function');
        if (arrayResult && float64 && !numericPolicy.mixed) fail(node, 'Array results are unsupported in float64 mode');
        const sort = arrayResult
          ? 'number'
          : returnsVoid || fields
            ? 'boolean'
            : declared(primitive(result, node), node.type ?? ts.getJSDocReturnType(node), checker, numericPolicy);
        signatures.set(name, {
          declaration: node,
          policy: numericPolicy,
          returnsVoid,
          preconditions: 0,
          objects,
          fn: {
            ...(fields && { fields }),
            ...(records.length && { records }),
            ...(arrayResult && { arrayResult }),
            ...(callback && { callback }),
            ...(callbackContext && { callbackContext }),
            lemma,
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
      });
  for (const alias of aliases)
    attempt(() => {
      const file = alias.getSourceFile();
      const name = alias.name.text;
      if (libs.has(name)) fail(alias, 'Refinement conflicts with a library type');
      const pred = signatures.get(refinement(file, name)!)?.fn;
      if (
        !pred?.spec ||
        pred.params.length !== 1 ||
        pred.sort !== 'boolean' ||
        (pred.params[0].sort !== alias.type.getText() &&
          !(alias.type.getText() === 'number' && pred.params[0].sort === 'float64'))
      )
        fail(alias, 'Expected a unary boolean specification on ' + alias.type.getText());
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
  for (const entry of signatures.values())
    attempt(() => {
      owner = entry.fn.name;
      lowerBody(entry, signatures, checker, libs, constants);
    });
  if (sources[0] && !signatures.size && !diagnostics.length && !classes)
    diagnostics.push({ ...location(sources[0]), message: 'No functions to verify' });
  return {
    signatures,
    functions: fatal ? [] : [...signatures.values()].map((s) => s.fn).filter((fn) => !unsupported.has(fn.name)),
    diagnostics,
    unsupported,
    fatal,
  };
}
