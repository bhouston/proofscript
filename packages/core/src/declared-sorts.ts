import ts from 'typescript';
import type { ArraySort, CollectionSort, Param, Sort } from './ir.js';
import { generatedType, knownNumericType, numericAnnotationName } from './jsdoc-numeric.js';
import { resolveSymbol, type CheckedFunction } from './module-scope.js';
import { numericSort } from './numeric-refinement.js';
import { dateHint, fail } from './unsupported.js';

export function primitive(type: ts.Type, node: ts.Node): Sort {
  if (type.isUnion()) {
    const sorts = new Set(type.types.map((t) => primitive(t, node)));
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
  return fail(node, 'Expected bigint, number, boolean or string' + found);
}

/** Whether a declaration is an alias of a scalar type, such as `type Kind = 'a' | 'b'`. It runs no code. */
export function scalarAlias(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isTypeAliasDeclaration(node)) return false;
  try {
    return !!primitive(checker.getTypeAtLocation(node), node);
  } catch {
    return false;
  }
}

type Numeric = 'number' | 'float64' | 'float32';

export interface Policy {
  mixed: boolean;
  floating: boolean;
  defaultSort: Numeric;
}

function annotationSort(type: ts.TypeNode | undefined, checker: ts.TypeChecker): Numeric | undefined {
  return numericSort(numericAnnotationName(type, checker));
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
    ts.forEachChild(node, checkNested);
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
    if (element.kind === ts.SyntaxKind.BigIntKeyword) return 'bigint[]';
    if (plain !== 'local' && element.kind === ts.SyntaxKind.StringKeyword) return 'string[]';
    if (plain !== 'local' && element.kind === ts.SyntaxKind.BooleanKeyword) return 'boolean[]';
    if (element.kind === ts.SyntaxKind.NumberKeyword || annotationSort(element, checker)) {
      const sort = declared('number', element, checker, policy);
      if (sort === 'float32') return 'float32[]';
      return sort === 'number' ? 'number[]' : 'float64[]';
    }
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

export function annotatedCollection(type: ts.TypeNode | undefined, checker: ts.TypeChecker, policy: Policy) {
  return type && ts.isTypeReferenceNode(type)
    ? collectionSort(type.typeName, type.typeArguments, checker, policy)
    : undefined;
}

export function parameterSort(param: ts.ParameterDeclaration, checker: ts.TypeChecker, policy: Policy): Param['sort'] {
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
    arraySort(annotation, checker, policy, 'parameter') ??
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
