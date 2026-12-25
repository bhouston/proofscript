import ts from 'typescript';
import { arrayOf, nullable, sortParts } from './ir.js';
import type { ArraySort, CollectionSort, Nullable, Param, Scalar, Sort } from './ir.js';
import { generatedType, knownNumericType, numericAnnotationName } from './jsdoc-numeric.js';
import { resolveSymbol, type CheckedFunction } from './module-scope.js';
import { numericSort } from './numeric-refinement.js';
import { dateHint, fail } from './unsupported.js';

const written = (node: ts.Node) =>
  (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)
    ? (node.type ?? ts.getJSDocReturnType(node))
    : ts.isParameter(node) || ts.isVariableDeclaration(node)
      ? (node.type ?? ts.getJSDocType(node))
      : undefined) ?? node;

/** Which of null and undefined a type admits. A type that says nothing admits both. */
export function nilOf(type: ts.Type) {
  const has = (flags: ts.TypeFlags) =>
    (type.isUnion() ? type.types : [type]).some((t) => t.flags & (flags | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  // A value of type void is undefined, and TypeScript accepts undefined for one.
  return { null: has(ts.TypeFlags.Null), undefined: has(ts.TypeFlags.Undefined | ts.TypeFlags.Void) };
}

// TypeScript accepts any number for a numeric enum, and an enum for a union of its values.
function refuseEnum(type: ts.Type, node: ts.Node) {
  const { Enum, EnumLiteral, NumberLiteral } = ts.TypeFlags;
  for (const { flags } of type.isUnion() ? type.types : [type])
    if (flags & Enum || (flags & EnumLiteral && flags & NumberLiteral))
      fail(
        written(node),
        'Numeric enums are unsupported, because TypeScript accepts any number for one. Declare a union of the values, such as 0 | 1',
      );
}

/** Which of null and undefined the type of a field or an element names beside a value. A numeric enum is rejected. */
export function nilIn(type: ts.TypeNode, checker: ts.TypeChecker) {
  const given = checker.getTypeFromTypeNode(type);
  refuseEnum(given, type);
  return given.isUnion() ? nilOf(given) : { null: false, undefined: false };
}

/** Reject a type that can be null or undefined. */
function refuseNil(type: ts.TypeNode, checker: ts.TypeChecker, what: string) {
  const nil = nilIn(type, checker);
  if (nil.null || nil.undefined) fail(type, `${what} cannot be ${nil.null ? 'null' : 'undefined'}`);
}

/** The sort of a scalar type. `nil` names the null or undefined beside it, which the caller has removed. */
export function primitive(type: ts.Type, node: ts.Node, nil?: string): Sort {
  refuseEnum(type, node);
  if (type.isUnion()) {
    const nothing = type.types.find((t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void));
    if (nothing)
      fail(
        written(node),
        `A type with ${nothing.flags & ts.TypeFlags.Null ? 'null' : 'undefined'} is unsupported here. Only the parameters, results and locals of top-level functions can have one`,
      );
    const sorts = new Set(type.types.map((t) => primitive(t, node, nil)));
    if (sorts.size === 1) return [...sorts][0]!;
  }
  if (type.flags & ts.TypeFlags.BigIntLike) return 'bigint';
  if (type.flags & ts.TypeFlags.NumberLike) return 'number';
  if (type.flags & ts.TypeFlags.BooleanLike) return 'boolean';
  if (type.flags & ts.TypeFlags.StringLike) return 'string';
  const name = type.aliasSymbol?.name ?? type.getSymbol()?.name;
  if (name === 'Date') fail(node, dateHint);
  let found = name && !name.startsWith('__') ? ', found ' + name : '';
  if (name === 'Map' || name === 'Set' || name === 'ReadonlyMap' || name === 'ReadonlySet')
    found = ts.isParameter(node)
      ? ', found ' + name + '. Write ReadonlyMap<K, V> or ReadonlySet<K> directly, without an alias'
      : ', found ' + name + '. Map and Set results are unsupported';
  else if (name === 'Array' || name === 'ReadonlyArray')
    found = ts.isFunctionDeclaration(node)
      ? ', found an array. Declare array results as readonly number[]'
      : ts.isParameter(node)
        ? ', found an array. Array parameters need numeric, boolean or string elements, in a type such as number[]'
        : ', found an array';
  return fail(written(node), 'Expected bigint, number, boolean or string' + (nil ? ' beside ' + nil : '') + found);
}

/** Whether a declaration is an alias of a scalar type, such as `type Kind = 'a' | 'b'`. It runs no code. */
export function scalarAlias(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isTypeAliasDeclaration(node)) return false;
  try {
    return !!primitive(checker.getNonNullableType(checker.getTypeAtLocation(node)), node);
  } catch {
    return false;
  }
}

/**
 * Reject a cast in a comment or a type predicate that claims more than the solver checks, such as `n is 0 | 1`.
 * A package function could rely on it. The solver proves the claim that a value is not null or undefined.
 */
export function checkClaims(node: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  const { Number, String, BigInt, BooleanLiteral, Null, Undefined } = ts.TypeFlags;
  const unproved = 'The checker cannot prove that the value has this type';
  const plain = (type: ts.Type) => {
    const types = type.isUnion() ? type.types : [type];
    const booleans = types.filter((t) => t.flags & BooleanLiteral);
    return (
      booleans.length !== 1 &&
      types.every((t) => t.flags & (Number | String | BigInt | Null | Undefined) || booleans.includes(t))
    );
  };
  const visit = (child: ts.Node) => {
    if (ts.isFunctionLike(child)) {
      // TypeScript infers a predicate only from a body that proves it.
      const result = child.type ?? ts.getJSDocReturnType(child) ?? ts.getJSDocType(child);
      const signature = result && checker.getSignatureFromDeclaration(child);
      const claimed = signature && checker.getTypePredicateOfSignature(signature)?.type;
      if (claimed && !plain(claimed)) fail(result, unproved + '. Return a boolean instead');
    }
    if (ts.isParenthesizedExpression(child) && ts.getJSDocTypeTag(child)) {
      const type = checker.getTypeAtLocation(child);
      const known =
        !(type.flags & ts.TypeFlags.Any) &&
        checker.isTypeAssignableTo(checker.getTypeAtLocation(child.expression), type);
      if (!known && !plain(type)) fail(child, unproved + '. Test the value instead, as in n === 0 || n === 1');
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
}

type Numeric = 'number' | 'float64' | 'float32';

export interface Policy {
  mixed: boolean;
  floating: boolean;
  defaultSort: Numeric;
  /** Set for a method, where no element, key or value can be null or undefined. */
  method?: boolean;
}

function annotationSort(type: ts.TypeNode | undefined, checker: ts.TypeChecker): Numeric | undefined {
  return numericSort(numericAnnotationName(type, checker));
}

/** The annotation of the value in a type such as `int | null`, `?int` or `int=`, so that its numeric name is found. */
export function scalarAnnotation(type: ts.TypeNode | undefined): ts.TypeNode | undefined {
  if (!type) return;
  if (ts.isParenthesizedTypeNode(type) || ts.isJSDocNullableType(type) || ts.isJSDocOptionalType(type))
    return scalarAnnotation(type.type);
  if (!ts.isUnionTypeNode(type)) return type;
  const values = type.types.filter(
    (t) =>
      t.kind !== ts.SyntaxKind.UndefinedKeyword &&
      t.kind !== ts.SyntaxKind.VoidKeyword &&
      !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword),
  );
  return values.length === 1 ? scalarAnnotation(values[0]) : type;
}

/** The sort of a scalar type that can also admit null or undefined. */
export function scalarSort(
  type: ts.Type,
  node: ts.Node,
  annotation: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Sort {
  const value = checker.getNonNullableType(type);
  if (value === type) return declared(primitive(type, node), annotation, checker, policy);
  const nil = nilOf(type);
  const names = [nil.null && 'null', nil.undefined && 'undefined'].filter(Boolean).join(' and ');
  return nullable(declared(primitive(value, node, names), scalarAnnotation(annotation), checker, policy), nil);
}

export function numericDefaults(
  node: CheckedFunction | ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration,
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
      (ts.isVariableDeclaration(n) && !!annotationSort(scalarAnnotation(ts.getJSDocType(n)), checker)) ||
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
    !!annotationSort(scalarAnnotation(ts.getJSDocReturnType(node)), checker);
  const floating = mixed || legacyFloat;
  return { mixed, floating, defaultSort: floating && mode !== 'int' ? 'float64' : 'number' };
}

export function declared(base: Sort, type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy): Sort {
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
      const type = ts.isTypeReferenceNode(node) ? node.typeName : node.qualifier;
      // A constant or function can share the name of the alias.
      for (const binding of (type && resolveSymbol(type, checker)?.declarations) ?? []) {
        if (generatedType(binding))
          fail(node, 'The module does not export this type. Import numeric types from @rattlescript/core');
        if (ts.isJSDocTypedefTag(binding) && binding.typeExpression) checkNested(binding.typeExpression);
        if (!ts.isTypeAliasDeclaration(binding)) continue;
        // A numeric type that another module passes on, as in `m.int`.
        if (
          knownNumericType(binding.name.text) &&
          /[\\/]annotations(?:\.d)?\.ts$/.test(binding.getSourceFile().fileName)
        )
          fail(node, 'Use a numeric annotation directly, without aliases or unions');
        checkNested(binding.type);
      }
    }
    // `Pixel['alpha']` and `typeof limit` have the type that a declaration elsewhere gives them.
    if (ts.isIndexedAccessTypeNode(node)) {
      const object = checker.getTypeFromTypeNode(node.objectType);
      const index = checker.getTypeFromTypeNode(node.indexType);
      for (const key of index.isUnion() ? index.types : [index]) {
        const member =
          key.isStringLiteral() || key.isNumberLiteral() ? object.getProperty(String(key.value)) : undefined;
        // A key that names no member reads an index signature or an element, which any member could stand for.
        const members = member ? [member] : object.getProperties();
        members.flatMap((m) => m.declarations ?? []).forEach(checkDeclaration);
        if (!member)
          checker.getIndexInfosOfType(object).forEach((i) => i.declaration && checkDeclaration(i.declaration));
      }
    }
    if (ts.isTypeQueryNode(node)) resolveSymbol(node.exprName, checker)?.declarations?.forEach(checkDeclaration);
    ts.forEachChild(node, checkNested);
  }
  function checkDeclaration(node: ts.Declaration) {
    if (node.getSourceFile().hasNoDefaultLib) return;
    if (ts.isJSDocPropertyLikeTag(node)) return node.typeExpression && checkNested(node.typeExpression);
    const { type, initializer } = node as ts.VariableDeclaration;
    for (const given of [type, ts.getJSDocType(node), ts.getJSDocReturnType(node)]) if (given) checkNested(given);
    if (ts.isFunctionLike(node)) node.parameters.forEach(checkDeclaration);
    // Without a type, the declaration has that of its value, such as `5 as uint8`.
    else if (!type && initializer) checkNested(initializer);
  }
  checkNested(type);
  return policy.defaultSort;
}

/** The element type of `T[]` or `Array<T>`. */
export function arrayElement(type: ts.TypeNode, checker: ts.TypeChecker): ts.TypeNode | undefined {
  if (ts.isArrayTypeNode(type)) return type.elementType;
  if (!ts.isTypeReferenceNode(type) || type.typeName.getText() !== 'Array') return;
  const binding = checker.getSymbolAtLocation(type.typeName)?.declarations?.[0];
  return binding?.getSourceFile().hasNoDefaultLib ? type.typeArguments?.[0] : undefined;
}

// `plain` also admits a type without readonly, for a local that the body can
// change or a parameter that checkArrayReads limits to reads.
export function arraySort(
  annotation: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  plain?: 'local' | 'parameter',
): ArraySort | undefined {
  const array =
    annotation &&
    (ts.isTypeOperatorNode(annotation) && annotation.operator === ts.SyntaxKind.ReadonlyKeyword
      ? annotation.type
      : plain
        ? annotation
        : undefined);
  const element = array && arrayElement(array, checker);
  if (element) {
    if (policy.method) refuseNil(element, checker, 'Array elements in a method');
    const nil = nilIn(element, checker);
    const missing = nil.null || nil.undefined;
    const value = missing ? scalarAnnotation(element)! : element;
    const of = (base: Scalar) => arrayOf(nullable(base, nil) as Scalar | Nullable);
    if (value.kind === ts.SyntaxKind.BigIntKeyword) return of('bigint');
    if (plain !== 'local' && value.kind === ts.SyntaxKind.StringKeyword) return of('string');
    if (plain !== 'local' && value.kind === ts.SyntaxKind.BooleanKeyword) return of('boolean');
    if (value.kind === ts.SyntaxKind.NumberKeyword || annotationSort(value, checker))
      return of(declared('number', value, checker, policy) as Scalar);
    if (missing)
      fail(
        element,
        plain === 'local'
          ? 'A local array that changes needs elements of a numeric or bigint type, which null or undefined can join'
          : 'Array elements that can be null or undefined need the type directly, as in (number | null)[]',
      );
  }
}

// `Map<K, V>`, `Set<K>` and their readonly forms with scalar type arguments.
// Keys compare by SameValueZero, so object keys (compared by identity) are rejected.
export function collectionSort(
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
  const [key, value] = args.map((a, i) => {
    if (!i) refuseNil(a, checker, 'Map and Set keys');
    else if (policy.method) refuseNil(a, checker, 'Map values in a method');
    const type = checker.getTypeFromTypeNode(a);
    const nil = nilIn(a, checker);
    let base: Sort;
    try {
      base = primitive(checker.getNonNullableType(type), a);
    } catch {
      return fail(
        a,
        'Map and Set keys and values must be bigint, number, boolean or string. Object keys are unsupported',
      );
    }
    return nullable(declared(base, scalarAnnotation(a), checker, policy), nil);
  });
  return { sort: map ? `Map<${key!},${value!}>` : `Set<${key!}>`, readonly: text.startsWith('Readonly') };
}

export function annotatedCollection(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy) {
  return type && ts.isTypeReferenceNode(type)
    ? collectionSort(type.typeName, type.typeArguments, checker, policy)
    : undefined;
}

export function parameterSort(
  param: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  policy: Policy,
  /** Whether the parameter can be null or undefined. */
  nil = false,
): Param['sort'] {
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
  const array = arraySort(annotation, checker, policy, 'parameter');
  if (nil && !array) {
    const sort = scalarSort(checker.getTypeAtLocation(param), param, annotation, checker, policy);
    if (!param.initializer) return sort;
    // The default replaces undefined.
    const parts = sortParts(sort);
    return nullable(parts.base, { ...parts, undefined: false });
  }
  return (
    array ??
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
