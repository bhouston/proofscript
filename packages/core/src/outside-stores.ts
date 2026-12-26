import ts from 'typescript';
import { changed, changers, fieldChanges, type FieldChange } from './field-types.js';
import { hasContractTag } from './contract-expression.js';
import { classInvariants, contractClass, isStaticMember } from './methods.js';
import { isAccess, memberKey, reflected, wrapper } from './module-writes.js';
import { resolveSymbol } from './module-scope.js';
import { mayDerive } from './patches.js';
import { bindingOf } from './scopes.js';
import { topLevel } from './untrusted.js';

/** A field that an invariant reads. The owner is undefined if TypeScript does not know the type of the object. */
type Read = { owner?: ts.Type | undefined; key: string };

const mutators = new Set([
  ...changers,
  'pop',
  'shift',
  'sort',
  'reverse',
  'copyWithin',
  'set',
  'add',
  'delete',
  'clear',
]);

const keyOf = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined;

/** Whether a change can be one of a field. The type of a calculated key can list its names. */
export function changes({ key, node }: FieldChange, name: string, checker: ts.TypeChecker) {
  if (key !== undefined || !ts.isElementAccessExpression(node)) return key === name;
  const given = checker.getTypeAtLocation(node.argumentExpression);
  const type = checker.getBaseConstraintOfType(given) ?? given;
  const types = type.isUnion() ? type.types : [type];
  // The key of `K extends keyof T` can be any name.
  if (type !== given && types.some(({ flags }) => flags & ts.TypeFlags.String)) return true;
  return types.some((t) => t.isStringLiteral() && t.value === name);
}

const functionOf = (node: ts.Node) => ts.findAncestor(node.parent, (n) => ts.isFunctionLike(n) || ts.isSourceFile(n));

/**
 * The stores in code outside the classes with contracts. With `contractsOnly` nothing else reports such code, so a store
 * that can break what a checked method assumes about an object has to stop that method.
 */
export function outsideStores(files: ts.SourceFile[], checker: ts.TypeChecker) {
  /** Whether code is in a method that is checked: one with a contract, or any of a class with an invariant. */
  const checkedMember = (node: ts.Node) => {
    const cls = topLevel(node);
    const member = contractClass(cls) && ts.findAncestor(node, (n) => n.parent === cls);
    if (!member || !ts.isClassElement(member) || isStaticMember(member)) return false;
    const all = classInvariants(cls).length > 0;
    // The check of the constructor covers the first value of a field, but no function in it.
    return ts.isPropertyDeclaration(member) ? all && node === member : all || hasContractTag(member);
  };
  const known = (type: ts.Type) => !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  const classOf = (type: ts.Type) => type.getSymbol()?.declarations?.find(ts.isClassLike);
  const related = (a: ts.ClassLikeDeclaration, b: ts.ClassLikeDeclaration) =>
    a === b || mayDerive(a, b, checker) || mayDerive(b, a, checker);
  const typeOf = (node: ts.Node) => {
    const type = checker.getTypeAtLocation(node);
    return checker.getBaseConstraintOfType(type) ?? type;
  };
  const fits = (a: ts.Type, b: ts.Type) => checker.isTypeAssignableTo(a, b) || checker.isTypeAssignableTo(b, a);

  /** Whether an object of one type may be the object of the other. TypeScript compares objects by shape. */
  function maySame(type: ts.Type, owner: ts.Type | undefined): boolean {
    if (!owner || !known(owner) || !known(type)) return true;
    if (type.isUnionOrIntersection()) return type.types.some((t) => maySame(t, owner));
    if (owner.isUnionOrIntersection()) return owner.types.some((t) => maySame(type, t));
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.NonPrimitive)) return true;
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const [a, b] = [classOf(type), classOf(owner)];
    return (a && b && related(a, b)) || !!a?.typeParameters || !!b?.typeParameters || fits(type, owner);
  }

  let stores: FieldChange[] | undefined;
  let calls: ts.CallExpression[] | undefined;
  const allChanges = () => (stores ??= files.flatMap(fieldChanges).filter(({ node }) => !checkedMember(node)));
  /** The calls of `Object.assign`, `Reflect.set` and similar functions. */
  const reflections = () => {
    if (calls) return calls;
    const found: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && reflected(node) && !checkedMember(node)) found.push(node);
      ts.forEachChild(node, visit);
    };
    files.forEach(visit);
    return (calls = found);
  };

  /** A place that can give the field of an object of the type another value. */
  function storeOf({ owner, key }: Read, ignored: (change: FieldChange) => boolean = () => false): ts.Node | undefined {
    const direct = allChanges().find(
      (change) => changes(change, key, checker) && maySame(typeOf(change.object), owner) && !ignored(change),
    );
    if (direct) return direct.node;
    return reflections().find((call) => {
      const [object, ...rest] = call.arguments;
      if (!object || !maySame(typeOf(rest[2] && reflected(call) === 'set' ? rest[2] : object), owner)) return false;
      const name = reflected(call);
      const has = (value: ts.Expression) => {
        const type = typeOf(value);
        return !known(type) || type.isUnion() || !!checker.getPropertyOfType(type, key);
      };
      if (name === 'assign' || name === 'defineProperties') return rest.some(has);
      if (name !== 'set' && name !== 'defineProperty' && name !== 'deleteProperty') return false;
      return !!rest[0] && (!ts.isStringLiteralLike(rest[0]) || rest[0].text === key);
    });
  }

  /** Whether a variable holds an array that the function makes itself and gives to no other code before it returns. */
  function fresh(node: ts.Expression) {
    const name = ts.isIdentifier(node) && bindingOf(node);
    const declaration = name && name.parent;
    if (!name || !declaration || !ts.isVariableDeclaration(declaration)) return false;
    const { initializer } = declaration;
    if (!initializer || !(ts.isArrayLiteralExpression(initializer) || ts.isNewExpression(initializer))) return false;
    const own = functionOf(name);
    const kept = (use: ts.Node): boolean => {
      if (ts.isIdentifier(use) && use !== name && use.text === name.text && bindingOf(use) === name) {
        const { parent } = use;
        const member = isAccess(parent) && parent.expression === use;
        if (!member && !(ts.isReturnStatement(parent) && !!own && !ts.isSourceFile(own))) return false;
        if (functionOf(use) !== own) return false;
      }
      return !ts.forEachChild(use, (child) => !kept(child) || undefined);
    };
    return !!own && kept(own);
  }

  let elements: { object: ts.Expression; node: ts.Node }[] | undefined;
  /** A place that changes an array, a `Map` or a `Set` of the type. Any code can hold the one in a field. */
  function changeIn(container: ts.Type) {
    if (!elements) {
      const found: { object: ts.Expression; node: ts.Node }[] = [];
      const visit = (node: ts.Node): void => {
        ts.forEachChild(node, visit);
        if (!isAccess(node)) return;
        let use: ts.Node = node;
        while (wrapper(use.parent)) use = use.parent;
        const { parent } = use;
        const call = ts.isCallExpression(parent) && parent.expression === use;
        const key = keyOf(node);
        const changesIt = call ? !!key && mutators.has(key) : key === 'length' || key === undefined;
        const index = ts.isElementAccessExpression(node) && checker.getTypeAtLocation(node.argumentExpression);
        // The key of an object, not the index of an array.
        if (index && index.flags & ts.TypeFlags.StringLike) return;
        if (changesIt && (call || changed(node)) && !checkedMember(node) && !fresh(node.expression))
          found.push({ object: node.expression, node });
      };
      files.forEach(visit);
      elements = found;
    }
    return elements.find(({ object }) => maySame(typeOf(object), container))?.node;
  }

  /** The fields and containers that the invariants of a class read, also through getters and functions. */
  function readsOf(cls: ts.ClassDeclaration) {
    const reads: Read[] = [];
    const containers: ts.Type[] = [];
    const seen = new Set<ts.Node>();
    const add = (given: ts.Type | undefined, key: string): ts.Type | undefined => {
      const owner = given && known(given) ? checker.getNonNullableType(given) : undefined;
      reads.push({ owner, key });
      const member = owner && checker.getPropertyOfType(checker.getApparentType(owner), key);
      member?.declarations?.forEach(run);
      if (!member) return;
      const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(member, cls));
      const element = type.getNumberIndexType();
      if (known(type) && !(type.flags & ts.TypeFlags.StringLike) && (element || isCollection(type))) {
        containers.push(type);
        // A clause such as `boundedSequence(this.items, n)` reads the fields of the elements.
        if (element && known(element) && element.flags & ts.TypeFlags.Object)
          for (const p of element.getProperties()) reads.push({ owner: element, key: p.name });
      }
      return type;
    };
    /** Reads the body of a getter, a method or a function. */
    function run(declaration: ts.Node) {
      const fn = ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
      if (!fn || seen.has(fn) || !ts.isFunctionLike(fn) || !('body' in fn) || !fn.body) return;
      seen.add(fn);
      const visit = (node: ts.Node): void => {
        if (isAccess(node)) {
          const key = keyOf(node);
          if (key !== undefined) add(typeOf(node.expression), key);
        }
        if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
          const key = memberKey((node.propertyName ?? node.name) as ts.PropertyName);
          if (key !== undefined) add(typeOf(node.parent), key);
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
          resolveSymbol(node.expression, checker)?.declarations?.forEach(run);
        ts.forEachChild(node, visit);
      };
      visit(fn.body);
    }
    const self = checker.getTypeAtLocation(cls);
    /** The type of an expression in a clause, which is text of its own. */
    const read = (node: ts.Node): ts.Type | undefined => {
      if (node.kind === ts.SyntaxKind.ThisKeyword) return self;
      if (wrapper(node)) return read(node.expression);
      if (isAccess(node)) {
        const owner = read(node.expression);
        const key = keyOf(node);
        if (key !== undefined) return add(owner, key);
        read((node as ts.ElementAccessExpression).argumentExpression);
        return owner?.getNumberIndexType();
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const { text } = node.expression;
        const symbol = checker
          .getSymbolsInScope(cls, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
          .find((s) => s.name === text);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        target?.declarations?.forEach(run);
      }
      ts.forEachChild(node, (child) => void read(child));
      return undefined;
    };
    for (const { comment } of classInvariants(cls))
      read(
        ts.createSourceFile(
          'invariant.ts',
          `(${ts.getTextOfJSDocComment(comment) ?? ''})`,
          ts.ScriptTarget.Latest,
          true,
        ),
      );
    return { reads, containers };
  }

  /**
   * Whether a store gives a new object of a class its first value. An object gets into the reach of an invariant only
   * through a store in another field that it reads.
   */
  function initial({ node }: FieldChange, cls: ts.ClassDeclaration) {
    const own = ts.findAncestor(node, ts.isClassLike);
    if (!own || own.heritageClauses || related(own, cls)) return false;
    if (ts.isPropertyDeclaration(node)) return true;
    const maker = functionOf(node);
    if (!maker || !ts.isConstructorDeclaration(maker) || maker.parent !== own) return false;
    if (!isAccess(node) || node.expression.kind !== ts.SyntaxKind.ThisKeyword) return false;
    // No other code gets the object before the constructor ends.
    const keeps = (part: ts.Node): boolean =>
      part.kind === ts.SyntaxKind.ThisKeyword
        ? isAccess(part.parent) &&
          !(ts.isCallExpression(part.parent.parent) && part.parent.parent.expression === part.parent)
        : !ts.forEachChild(part, (child) => !keeps(child) || undefined);
    return own.members.every((m) => (m === maker || ts.isPropertyDeclaration(m) ? keeps(m) : true));
  }

  type Broken = { node: ts.Node; key?: string } | undefined;
  const broken = new Map<ts.ClassDeclaration, Broken>();
  return {
    /** A store in a field of a class from outside the classes with contracts. */
    storeFrom: (cls: ts.ClassDeclaration, key: string, ignored: (change: FieldChange) => boolean) =>
      storeOf(
        { owner: checker.getTypeAtLocation(cls), key },
        (change) => contractClass(topLevel(change.node)) || ignored(change),
      ),
    /** A place that can break an invariant of the class, and the field that it changes. */
    breaks(cls: ts.ClassDeclaration): Broken {
      if (!broken.has(cls)) broken.set(cls, this.find(cls));
      return broken.get(cls);
    },
    find(cls: ts.ClassDeclaration): Broken {
      const { reads, containers } = readsOf(cls);
      for (const read of reads) {
        const node = storeOf(read, (change) => initial(change, cls));
        if (node) return { node, key: read.key };
      }
      for (const container of containers) {
        const node = changeIn(container);
        if (node) return { node };
      }
    },
  };
}

const isCollection = (type: ts.Type) => ['Map', 'Set'].includes(type.getSymbol()?.name ?? '');
