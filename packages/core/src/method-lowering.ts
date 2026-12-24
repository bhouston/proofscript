// Describes a method and its callees to lowerBody of frontend.ts, and lowers the forms that use objects:
// `this`, fields, references and method calls. The design is in docs/design/object-ir.md. A method with
// anything unsupported here is checked by the rewriters of isolated.ts.
import ts from 'typescript';
import { componentSwitch } from './component-switch.js';
import { arraySort, declared as declaredSort, numericDefaults, parameterSort, primitive } from './declared-sorts.js';
import { FieldUsage, type MethodFields } from './field-access.js';
import { lowerBody } from './frontend.js';
import { declaredName, fieldsRead, isArray, isCollection } from './ir.js';
import type { Expr, Fn, HeapField, Param, Sort, Stmt } from './ir.js';
import { standardCalls } from './isolated.js';
import { invariantMethod } from './jsdoc.js';
import { jsdocNumericName, rejectLostType } from './jsdoc-numeric.js';
import type { Scope } from './loop-inference.js';
import {
  lengthField,
  sequenceClause,
  newArray,
  sequenceEffect,
  sequenceFact,
  sequencePaths,
} from './lower-sequences.js';
import { element, viewFact, viewLength, viewPaths, type Views } from './lower-views.js';
import { convert, marker, type Lowering, type Mode, type ObjectForms } from './lowering.js';
import type { MethodSources } from './method-source.js';
import {
  type ClassRef,
  hasMethodCall,
  isNumberArray,
  isStaticMember,
  Methods,
  namedType,
  scalarDefault,
  stable,
} from './methods.js';
import { mayWrite, moduleWrites } from './module-writes.js';
import { isNotification, notification } from './notifications.js';
import { numericRefinement, numericSort } from './numeric-refinement.js';
import { Scratch } from './scratch.js';
import { binary, compoundOperator, type ObjectType, type Typed, wordOperators } from './scalar.js';
import { fail, location } from './unsupported.js';

type Declared = ObjectType & {
  sort: Sort;
  /** Set for a type such as uint8 or float64, but not for number. */
  numeric?: true;
  refinement?: string;
  nullable?: boolean;
  /** Set if the class has invariants. */
  class?: string;
};

const number: Declared = { sort: 'float64' };

/** A method with a contract. Its callees follow it in `functions`, and calls run their bodies. */
export interface LoweredMethod {
  declaration: Member | ts.ConstructorDeclaration;
  functions: Fn[];
  returnsVoid: boolean;
  /** Whether integer literals are integers, because a numeric type is in use. */
  mixed: boolean;
  /** Whether the method, its contract or a callee uses a 32-bit operator. */
  words: boolean;
}

/** Lower `Class.method` or `Class.constructor`. Throws if anything in the method or its callees is unsupported. */
export function lowerMethod(
  source: ts.SourceFile,
  name: string,
  sources: MethodSources,
  methods = new Methods([source]),
  usage?: MethodFields,
): LoweredMethod {
  // Whether the method uses a numeric type shows only while it is lowered.
  const found = { numeric: false, loop: false };
  let lowered: ReturnType<typeof lowerWith> | undefined;
  try {
    lowered = lowerWith(source, name, false, sources, methods, found);
  } catch (e) {
    // A counter that starts at 0 is an integer only if numeric types are in use.
    if (!found.numeric && !found.loop) throw e;
    found.numeric = true;
  }
  if (!lowered || found.numeric) lowered = lowerWith(source, name, true, sources, methods, found);
  const { accesses, ...method } = lowered;
  if (usage) accesses.save(usage, method.functions[0]!.name);
  return { ...method, mixed: found.numeric };
}

/**
 * A field that a body reads or writes, by the path from a parameter. The path is unknown for some locals. An element
 * has the path of its `view` too.
 */
type Access = { root?: string; key: string; kind: 'read' | 'write'; view?: string };
/** The path of an object in its constructor, for the caller. */
const fresh = '#new';
/** What an assignment writes. The id names its temporaries. */
type Place = { object: Expr; key: string; index?: Expr; declared: Declared; id: number };
/** What the contract of a method says that a field holds. */
type Stated = 'sequence' | 'capacity' | 'view' | 'integer' | 'flag' | 'owner';

const isView = (type: ts.TypeNode | undefined) => type?.getText() === 'Float64Array';
/** A type that says nothing about the value but that it is a number. */
const isPlain = (declared?: Declared) => declared?.sort === 'float64' && !declared.refinement;

const isAccess = (node: ts.Node): node is ts.AccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

const some = (node: ts.Node, test: (node: ts.Node) => boolean): boolean =>
  test(node) || !!ts.forEachChild(node, (child) => some(child, test));

const isWord = (node: ts.Node) =>
  ts.isBinaryExpression(node)
    ? wordOperators.includes(compoundOperator(node.operatorToken.kind) ?? node.operatorToken.getText())
    : ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.TildeToken;

type Member = ts.MethodDeclaration | ts.AccessorDeclaration;
/** A method or an accessor, or a constructor or a function with one return that a method calls. */
type Callable = Member | ts.ConstructorDeclaration | ts.FunctionDeclaration;

/** Whether the method is declared void, or has no result type and returns no value. */
function isVoid(method: Callable): boolean {
  const type = ts.getJSDocReturnType(method);
  if (type) return type.kind === ts.SyntaxKind.VoidKeyword;
  return !some(method.body!, (node) => ts.isReturnStatement(node) && !!node.expression);
}

const scalars = new Set([
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.StringKeyword,
  ts.SyntaxKind.BigIntKeyword,
]);
const collections = new Set(['Map', 'Set', 'ReadonlyMap', 'ReadonlySet']);

/**
 * Whether the sort of a type and its numeric domain say all there is to know about it. A literal union says
 * more, and nobody reports a value outside it.
 */
function plain(node: ts.TypeNode): boolean {
  if (ts.isTypeOperatorNode(node)) return ts.isArrayTypeNode(node.type) && plain(node.type);
  if (ts.isArrayTypeNode(node)) return plain(node.elementType);
  if (scalars.has(node.kind) || jsdocNumericName(node)) return true;
  if (!ts.isTypeReferenceNode(node) || !collections.has(node.typeName.getText())) return false;
  return !!node.typeArguments?.every(plain);
}

/** The test and the annotations of a loop run, and the contract of a method does not. */
const inLoop = (node: ts.Node) => !!ts.findAncestor(node, (parent) => ts.isIterationStatement(parent, false));

/** The statement in the file that has the contracts as code. Both files have the same statements in the same places. */
function withContracts<T extends ts.ClassDeclaration | ts.FunctionDeclaration>(sources: MethodSources, statement: T) {
  const file = statement.getSourceFile();
  const { source, checker } = sources.read(file);
  return { file, checker, copy: source.statements[file.statements.indexOf(statement)] as T };
}

/** The method in the file that has the contracts as code. */
function withContract(sources: MethodSources, method: Callable) {
  const statement = ts.isFunctionDeclaration(method) ? method : (method.parent as ts.ClassDeclaration);
  const { file, checker, copy } = withContracts(sources, statement);
  const source = copy.getSourceFile();
  const declaration = ts.isClassDeclaration(copy)
    ? (copy.members[(statement as ts.ClassDeclaration).members.indexOf(method as Member)] as Callable)
    : copy;
  // Such as a local that is declared twice.
  const { bindDiagnostics } = source as ts.SourceFile & { bindDiagnostics: readonly ts.Diagnostic[] };
  if (bindDiagnostics.some(({ start = 0 }) => declaration.pos <= start && start < declaration.end))
    fail(method, 'Expected valid declarations');
  return { declaration, checker, file };
}

function lowerWith(
  source: ts.SourceFile,
  name: string,
  mixed: boolean,
  sources: MethodSources,
  methods: Methods,
  found: { numeric: boolean; loop: boolean },
) {
  const accessed = new Map<Fn, Access[]>();
  const heap: HeapField[] = [];
  const lowered = new Map<
    Callable,
    { fn: Fn; type: ClassRef; copy: Callable; file: ts.SourceFile; views: Views; result?: Declared }
  >();
  /** Every class in use that has invariants, by its name in the clauses. */
  const invariant = new Map<ts.ClassDeclaration, { name: string; known?: true }>();
  const invariants: NonNullable<Fn['invariants']> = [];
  const globals: NonNullable<Fn['globals']> = [];
  const scratch = new Scratch();
  /** The callees that need not be the standard methods with their names. */
  const own = new Set<ts.Node>();
  // The width of an array is known for the array that a path leads to at entry.
  let storesReference = false;
  let readsCell: ts.Node | undefined;
  let storesCell: ts.Node | undefined;
  let resizes: ts.Node | undefined;

  /** The type of a JSDoc annotation, or undefined if it is neither a scalar nor an object of a known class. */
  function declaredType(node: ts.TypeNode | undefined): Declared | undefined {
    if (!node) return;
    if (ts.isParenthesizedTypeNode(node)) return declaredType(node.type);
    const refinement = jsdocNumericName(node);
    if (refinement) {
      found.numeric = true;
      // The sort says all there is to know about some of these types.
      const domain = numericRefinement(refinement, '', location(node), false);
      return { sort: numericSort(refinement)!, numeric: true, ...(domain && { refinement }) };
    }
    if (node.kind === ts.SyntaxKind.NumberKeyword) return number;
    if (node.kind === ts.SyntaxKind.BooleanKeyword) return { sort: 'boolean' };
    if (isNumberArray(node)) return { sort: 'object', array: true };
    if (ts.isUnionTypeNode(node)) {
      const isNull = (t: ts.TypeNode) => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword;
      const rest = node.types.filter((t) => !isNull(t));
      const only = rest.length === 1 && node.types.length === 2 ? declaredType(rest[0]) : undefined;
      return only?.sort === 'object' ? { ...only, nullable: true } : undefined;
    }
    const type = namedType(node);
    if (isView(node) && !methods.classDeclaration(type!)) return { sort: 'object', view: true };
    // Any other name can stand for a number, or for a class with accessors.
    if (!type || type.element || type.generic || !methods.classDeclaration(type)) return;
    const invariantClass = classOf(type, node);
    return { sort: 'object', type, ...(invariantClass && { class: invariantClass }) };
  }

  /** Lower the invariants of a class. Returns its name in them, or undefined if it has none. */
  function classOf(type: ClassRef, node: ts.Node): string | undefined {
    if (!methods.invariants(type).length) return;
    const cls = methods.resolve(type);
    const found = invariant.get(cls);
    // Each object would lead to another one.
    if (found && !found.known) fail(node, 'An invariant that leads to an object of its own class is unsupported');
    if (found) return found.name;
    let id = type.name;
    while ([...invariant.values()].some((other) => other.name === id)) id += "'";
    const entry: { name: string; known?: true } = { name: id };
    invariant.set(cls, entry);
    const { copy, checker, file } = withContracts(sources, cls);
    const declaration = copy.members.at(-1) as ts.MethodDeclaration;
    const { requires } = lowerCallable(type, declaration, true, { declaration, checker, file });
    invariants.push(...requires.map((expr) => ({ class: id, expr })));
    entry.known = true;
    return id;
  }

  /** What the invariants of a class say about sequences. */
  function classSequences(type: ClassRef) {
    if (!methods.invariants(type).some(({ comment }) => sequenceClause.test(String(comment)))) return;
    const { copy, checker } = withContracts(sources, methods.resolve(type));
    return sequencePaths((copy.members.at(-1) as ts.MethodDeclaration).body!, checker);
  }

  function field(name: string, declared: Declared, node: ts.Node) {
    const { sort, refinement, nullable, class: type } = declared;
    const known = heap.find((other) => other.name === name);
    if (!known)
      heap.push({
        name,
        sort,
        ...(refinement && { refinement }),
        ...(nullable && { nullable }),
        ...(type && { class: type }),
      });
    else if (
      known.sort !== sort ||
      known.refinement !== refinement ||
      !!known.nullable !== !!nullable ||
      known.class !== type
    )
      fail(node, 'Conflicting declared types for the field ' + name);
  }

  /** `stated` is what a contract says that the field holds. */
  function data(object: Typed, key: string, node: ts.Node, stated?: Stated): Declared {
    const { type: cls, array, view, field: from } = object.object ?? {};
    if (view) {
      if (key !== 'length') fail(node, 'Expected the length or an element of a Float64Array');
      return viewLength;
    }
    if (array) {
      if (key !== 'length') fail(node, 'Expected the length or an element of an array');
      return lengthField;
    }
    const layouts: Partial<Record<Stated, Declared>> = {
      view: { sort: 'object', view: true },
      flag: { sort: 'boolean' },
      owner: { sort: 'object', field: { owner: cls, key } },
      integer: { sort: 'number' },
    };
    if (from) {
      methods.through(from.owner, from.key, key);
      methods.accessor(undefined, key);
      return (stated && layouts[stated]) ?? number;
    }
    if (!cls) return fail(node, 'Expected an object');
    if (methods.accessor(cls, key)) fail(node, 'An accessor cannot be written or listed as a field');
    // An accessor has no caller whose proof could show that another object has the field.
    if (ts.isAccessor(root) && object.object!.path !== 'this' && !methods.dataField(cls, key))
      fail(node, 'Expected a class without a base class that declares ' + key);
    const annotation = methods.fieldTypeNode(cls, key);
    const sequence = stated === 'sequence' && (!annotation || methods.arrayField(cls, key));
    const capacity = stated === 'capacity' && (!annotation || annotation.kind === ts.SyntaxKind.NumberKeyword);
    const written: Declared | undefined = annotation
      ? declaredType(annotation)
      : methods.arrayField(cls, key)
        ? { sort: 'object', array: true }
        : number;
    // The type can also be one that the class does not know, such as TypedArray.
    if (stated === 'view' && annotation && written && !written.view)
      fail(node, 'Expected Float64Array fields, but the type of ' + key + ' is ' + annotation.getText());
    const declared: Declared | undefined = sequence
      ? { sort: 'object', array: true, sequence: true }
      : capacity || (stated === 'integer' && isPlain(written))
        ? { sort: 'number' }
        : stated === 'view' || (!annotation && (stated === 'flag' || stated === 'owner'))
          ? layouts[stated]
          : written;
    if (!declared || methods.stringFields(cls)?.has(key)) return fail(node, 'Unsupported type of the field ' + key);
    if (declared === number || capacity) methods.checkNumber(cls, key);
    if (declared.array) methods.checkContainer(cls, key, 'Array');
    if (declared.view) methods.checkContainer(cls, key, 'Float64Array');
    return declared;
  }

  /** The value as one of the declared type. */
  function assigned(
    value: Typed,
    declared: Pick<Declared, 'sort' | 'type' | 'array' | 'view' | 'nullable'>,
    node: ts.Node,
  ) {
    if (declared.sort !== 'object') return convert(value, declared.sort, node);
    const { type, array, sequence, view } = value.object ?? {};
    const numbers = (array && !sequence && declared.array) || (view && declared.view);
    const same = type && declared.type ? methods.sameType(type, declared.type) : numbers;
    if (value.expr.kind === 'null' ? !declared.nullable : !same) fail(node, 'Expected the declared class');
    return value.expr;
  }

  function lowerCallable(
    type: ClassRef,
    method: Callable,
    expanded: boolean,
    code?: ReturnType<typeof withContract>,
    caller?: Views,
  ): Fn {
    const known = lowered.get(method);
    if (known) return known.fn;
    const isMethod = !ts.isFunctionDeclaration(method);
    const constructs = ts.isConstructorDeclaration(method);
    const receiverClass = code || !isMethod ? undefined : classOf(type, method);
    // The placeholder of a callback that keeps every field. Each caller has the same requirement.
    const placeholder = ts.isMethodDeclaration(method) && !code ? notification(method, new Set(), 'this') : undefined;
    if (placeholder?.field) fail(method, 'A notification that writes a field is unsupported here');
    const { declaration, checker, file } = code ?? withContract(sources, method);
    const policy = numericDefaults(declaration, checker, true, mixed);
    const views = viewPaths(
      declaration.body!,
      checker,
      method.parameters.some((param) => isView(ts.getJSDocType(param))),
      caller,
    );
    const layout = views.views.size > 0 || method.parameters.some((param) => isView(ts.getJSDocType(param)));
    for (const { tagName } of ts.getJSDocTags(method))
      if (['invariant', 'preserves', 'numeric', ...(layout ? [] : ['reads', 'writes'])].includes(tagName.text))
        fail(method, '@' + tagName.text + ' is unsupported here');
    found.numeric ||= layout;
    const returned = constructs ? undefined : ts.getJSDocReturnType(declaration);
    const returnsVoid = !constructs && isVoid(method);
    const arrayResult = arraySort(returned, checker, policy);
    // Without a type, only a number can be returned.
    const last = method.body!.statements.at(-1);
    const value = last && ts.isReturnStatement(last) ? last.expression : undefined;
    const implied =
      layout && (!returned || returned.getText() === 'TypedArray') && value
        ? value.kind === ts.SyntaxKind.ThisKeyword
          ? ({ sort: 'object', type } as const)
          : // The method returns the second view.
            views.inputs.size > 0 && ({ sort: 'object', view: true } as const)
        : undefined;
    const result: Declared | undefined = constructs
      ? { sort: 'object', type }
      : implied || (returned || returnsVoid ? declaredType(ts.getJSDocReturnType(method)) : number);
    const unsupported = result?.nullable || !(result || returnsVoid || plain(ts.getJSDocReturnType(method)!));
    if (!returnsVoid && unsupported) return fail(method, 'Expected a supported @return type');
    // ponytail: the engine does not carry a branch of the body into a snapshot, so the terms stay different and
    // the solver runs out of memory on hard arithmetic. Lift this once equal branches compare arm by arm.
    const conditional = (node: ts.Node) =>
      ts.isCallExpression(node) && marker(checker, node) === 'snapshot' && some(node, ts.isConditionalExpression);
    // The rewriters do not know the layout of a Float64Array.
    if (!expanded && !layout && some(declaration.body!, conditional))
      fail(method, 'Conditional snapshots are unsupported here');
    const typedLocal = (node: ts.Node) =>
      ts.isVariableDeclaration(node) && !!ts.getJSDocType(node) && !plain(ts.getJSDocType(node)!);
    if (some(method.body!, typedLocal)) fail(method, 'Expected plain types of locals');
    const params: Param[] = isMethod
      ? [{ name: 'this', sort: 'object', ...(receiverClass && { class: receiverClass }) }]
      : [];
    const objects = new Map<string, ObjectType>();
    for (const [i, param] of method.parameters.entries()) {
      const annotation = ts.getJSDocType(param);
      const declared = declaredType(annotation);
      if (!annotation || declared?.nullable || !(declared || plain(annotation)))
        fail(param, 'Expected a parameter with a supported JSDoc type');
      if (param.initializer && !scalarDefault(param) && !(declared?.array && isEmptyArray(param.initializer)))
        fail(param, 'Unsupported parameter default');
      const name = param.name.getText();
      if (declared?.sort === 'object')
        objects.set(name, { type: declared.type, array: declared.array, view: declared.view, path: name });
      params.push({
        name,
        // Every argument is there, so `[x]` in a tag does not add undefined to its type.
        sort:
          views.integers.has(name) && isPlain(declared)
            ? 'number'
            : (declared?.sort ?? parameterSort(declaration.parameters[i]!, checker, policy)),
        ...(declared?.class && { class: declared.class }),
      });
    }
    // An array is a sequence of integer length, and its index is an integer.
    const hasArrays = !!arrayResult || params.some(({ sort }) => isArray(sort) || isCollection(sort));
    found.numeric ||= policy.mixed || hasArrays;

    // Each checked method has its own fields, so it needs its own copy of a callee.
    let id = expanded
      ? type.name + (isMethod ? '.' + (method.name?.getText() ?? 'constructor') : '')
      : name.replace('.', '$');
    // Two files can declare classes of one name.
    while ([...lowered.values()].some(({ fn }) => declaredName(fn.name) === id)) id += "'";
    // Another file can have a class of the same name.
    if (expanded) id += ' (' + name + ' in ' + source.fileName + ')';
    const fn: Fn = {
      name: id,
      loc: location(declaration),
      params,
      sort: arrayResult
        ? 'number'
        : returnsVoid
          ? 'boolean'
          : result?.sort === 'object'
            ? 'object'
            : returned
              ? declaredSort(primitive(checker.getTypeFromTypeNode(returned), returned), returned, checker, policy)
              : 'float64',
      ...(arrayResult && { arrayResult }),
      requires: [],
      ensures: [],
      body: [],
      heap,
      invariants,
      globals,
      ...(expanded && { expanded }),
      ...(constructs && { constructs }),
    };
    lowered.set(method, { fn, type, copy: declaration, file, views, result });
    const accesses: Access[] = [];
    accessed.set(fn, accesses);
    /** What `this` is: the receiver, or in a getter that is expanded the object that is read. */
    let self: Typed = {
      sort: 'object',
      expr: { kind: 'var', name: 'this', loc: location(declaration) },
      object: { type, path: 'this' },
    };
    let inGetter = false;
    const widths = arrayLengths(declaration, checker);
    const sequences = sequencePaths(declaration.body!, checker);
    let temporaries = 0;

    /** The operand of `old(...)` or of a snapshot. */
    function entryValue(node: ts.CallExpression, mode: Mode) {
      const { expression: callee } = node;
      const old = mode.post && ts.isIdentifier(callee) && callee.text === 'old' && !checker.getSymbolAtLocation(callee);
      if ((old || (mode.inContract && marker(checker, node) === 'snapshot')) && node.arguments.length === 1)
        return node.arguments[0]!;
    }

    function refers(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): boolean {
      const inner = (child: ts.Expression) => refers(lowering, child, scope, mode);
      if (ts.isParenthesizedExpression(node) || isAccess(node)) return inner(node.expression);
      if (ts.isIdentifier(node)) return scope.get(lowering.irName(node)) === 'object' || !!global(node, mode);
      if (ts.isNewExpression(node)) return !!made(node);
      if (!ts.isCallExpression(node)) return node.kind === ts.SyntaxKind.ThisKeyword;
      const entry = entryValue(node, mode);
      return entry ? inner(entry) : ts.isPropertyAccessExpression(node.expression) && inner(node.expression.expression);
    }

    /** The object, name and type of a field or an array element. */
    function place(
      lowering: Lowering,
      node: ts.AccessExpression,
      scope: Scope,
      mode: Mode,
      kind: Access['kind'] = 'read',
    ): Omit<Place, 'id' | 'object'> & { object: Typed } {
      if (node.questionDotToken) fail(node, 'Optional access is unsupported here');
      if (mode.quantified || mode.inCallback) fail(node, 'Fields are unsupported in a quantifier or a callback');
      const object = lowering.expression(node.expression, scope, mode);
      const path = object.object?.path;
      if (ts.isPropertyAccessExpression(node)) {
        const key = node.name.text;
        const type = object.object?.type;
        const own = type && classSequences(type);
        const states = (kind: 'arrays' | 'capacities') =>
          sequences[kind].has(path + '.' + key) || own?.[kind].has('this.' + key);
        const layouts = { view: views.views, integer: views.integers, flag: views.flags, owner: views.owners };
        const stated = states('arrays')
          ? 'sequence'
          : states('capacities')
            ? 'capacity'
            : (Object.keys(layouts) as (keyof typeof layouts)[]).find((kind) => layouts[kind].has(path + '.' + key));
        const declared = data(object, key, node, stated);
        // The capacity and the length are integers.
        if (stated) found.numeric = true;
        field(key, declared, node);
        if (!mode.inContract || inLoop(node)) accesses.push({ root: path, key, kind });
        return { object, key, declared };
      }
      if (object.object?.sequence) fail(node, 'The elements of an array of records are unsupported');
      if (object.object?.view) {
        // Each object of the class would need the elements of the others to stay the same.
        if (code) fail(node, 'The elements of a Float64Array are unsupported in an invariant');
        const index = lowering.expected(node.argumentExpression, scope, mode, 'number');
        if (kind === 'write' && path && views.inputs.has(path)) fail(node, 'Cannot write the input Float64Array');
        // A permission names the field that holds the view.
        const [, owner, field] = /^(.+)\.(\w+)$/.exec(path ?? '') ?? [];
        if (!mode.inContract || inLoop(node)) accesses.push({ root: owner, key: field ?? '#cells', kind, view: path });
        return { object, key: element(slot(node)), index, declared: number };
      }
      const index = constantIndex(node.argumentExpression);
      const width = object.object?.array && path ? widths.get(path) : undefined;
      if (width === undefined || index === undefined || +index >= width)
        return fail(node, 'Expected a constant index below a length that a precondition states');
      readsCell = node;
      if (kind === 'write') storesCell = node;
      field(index, number, node);
      if (!mode.inContract || inLoop(node)) accesses.push({ key: index, kind });
      return { object, key: index, declared: number };
    }

    /** The hidden fields of a sequence. */
    const slot = (node: ts.Node) => (key: string, declared: Omit<HeapField, 'name'>) => field(key, declared, node);

    /** A push, a shift or an assignment to the length of a sequence, or undefined if the target is something else. */
    function resize(
      lowering: Lowering,
      { expression: array, name: { text: name } }: ts.PropertyAccessExpression,
      args: readonly ts.Expression[],
      scope: Scope,
    ): Stmt[] | undefined {
      const target = lowering.expression(array, scope, {});
      if (!target.object?.sequence) return;
      if (name !== 'length' && mayWrite(moduleWrites(file).properties, name))
        fail(array, 'The array method ' + name + ' may be replaced in this file');
      resizes = array;
      accesses.push({ root: target.object.path, key: 'length', kind: 'write' });
      return sequenceEffect(lowering, array.parent as ts.Expression, target, name, args, scope, slot(array));
    }

    /** The value of `2`, or of `offset` or `offset + 2` where a precondition states the value of the parameter. */
    function constantIndex(node: ts.Expression): string | undefined {
      if (ts.isNumericLiteral(node)) return /^\d+$/.test(node.text) ? node.text : undefined;
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const [a, b] = [constantIndex(node.left), constantIndex(node.right)];
        return a && b && String(+a + +b);
      }
      const binding = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (binding && ts.isParameter(binding)) return widths.get(node.getText())?.toString();
    }

    /** The value of a property that has a getter, which is a single return of an expression over fields. */
    function expandGetter(lowering: Lowering, node: ts.AccessExpression, scope: Scope, mode: Mode): Typed | undefined {
      if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return;
      const object = lowering.expression(node.expression, scope, mode);
      const getter = object.object?.type && methods.accessor(object.object.type, node.name.text);
      if (!getter) return;
      methods.checkMember(getter.parent as ts.ClassDeclaration, getter);
      // The copy maps the position of a failed check to the source. Its contract comes before the return.
      const line = withContract(sources, getter).declaration.body?.statements.at(-1);
      const single = getter.body?.statements.length === 1;
      const value = single && line && ts.isReturnStatement(line) ? line.expression : undefined;
      // The checker of this file does not know the names of another one.
      const named = (n: ts.Node) =>
        ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n);
      // A read through null throws, so the getter must read a field on every path.
      const reads = (n: ts.Node): boolean =>
        n.kind === ts.SyntaxKind.ThisKeyword ||
        (ts.isConditionalExpression(n) ||
        (ts.isBinaryExpression(n) && /^(&&|\|\||\?\?)$/.test(n.operatorToken.getText()))
          ? reads(n.getChildAt(0))
          : !!ts.forEachChild(n, reads));
      const required = ts.getJSDocTags(getter).some(({ tagName }) => ['requires', 'numeric'].includes(tagName.text));
      if (inGetter || required || !value || some(value, named) || !reads(value) || hasMethodCall(node.expression))
        fail(node, 'Unsupported getter ' + node.name.text);
      const outer = self;
      self = object;
      inGetter = true;
      try {
        return lowering.expression(value, new Map(), mode);
      } finally {
        self = outer;
        inGetter = false;
      }
    }

    /** Whether `x === undefined` or `x !== undefined` holds. Every argument is there, and every local has a value. */
    function compareUndefined(lowering: Lowering, node: ts.Expression, scope: Scope): boolean | undefined {
      if (ts.isParenthesizedExpression(node)) return compareUndefined(lowering, node.expression, scope);
      if (!ts.isBinaryExpression(node) || !ts.isIdentifier(node.left) || !ts.isIdentifier(node.right)) return;
      const { left, operatorToken, right } = node;
      if (right.text !== 'undefined' || checker.getSymbolAtLocation(right)?.declarations?.length) return;
      if (!scope.has(lowering.irName(left))) return;
      if (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) return false;
      if (operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) return true;
    }

    /** Whether the callee is a function of the file or of a module that it imports. */
    function isHelper({ expression: callee }: ts.CallExpression): boolean {
      const binding = ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee)?.declarations?.[0];
      return !!binding && (ts.isFunctionDeclaration(binding) || ts.isImportSpecifier(binding));
    }

    /** The object of a module constant with `@scratch` or `@fixed`. */
    function global(node: ts.Identifier, mode: Mode): Typed | undefined {
      const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (
        !binding ||
        !ts.isVariableDeclaration(binding) ||
        binding.parent.parent.parent !== declaration.getSourceFile()
      )
        return;
      const found = scratch.declared(file, node.text, methods);
      if (!found) return;
      if (mode.inContract && !inLoop(node)) fail(node, 'A scratch object is unsupported in a contract');
      const loc = location(node);
      const name = '#' + found.root;
      const value: Typed = { sort: 'object', expr: { kind: 'var', name, loc }, object: { type: found.type } };
      if (globals.some((other) => other.name === name)) return value;
      const fields = [...scratch.fixedFields(found.root)].map(([key, text]): [string, Expr] => {
        const declared = data(value, key, node);
        if (declared.sort !== 'float64' || declared.refinement) fail(node, 'Expected numbers in a @fixed object');
        field(key, declared, node);
        return [key, { kind: 'literal', value: Number(text), floating: true, loc }];
      });
      globals.push({ name, fields });
      return value;
    }

    /** The class of `new C(...)` or `new this.constructor(...)`. */
    function made({ expression: callee }: ts.NewExpression): ClassRef | undefined {
      if (callee.getText() === 'this.constructor') return self.object!.type;
      const binding = ts.isIdentifier(callee) && checker.getSymbolAtLocation(callee)?.declarations?.[0];
      if (
        binding &&
        (ts.isImportSpecifier(binding) || (ts.isClassDeclaration(binding) && ts.isSourceFile(binding.parent)))
      )
        return { file, name: callee.getText() };
    }

    /** The callee is a method of an object, a class, or a function with a single return. */
    function call(
      lowering: Lowering,
      node: ts.CallExpression | ts.NewExpression,
      scope: Scope,
      mode: Mode,
      isStatement = false,
    ): Typed {
      const callee = node.expression as ts.PropertyAccessExpression | ts.Identifier;
      const name = callee.getText();
      if (
        (ts.isPropertyAccessExpression(callee) && callee.questionDotToken) ||
        (ts.isCallExpression(node) && node.questionDotToken) ||
        node.typeArguments
      )
        fail(node, 'Unsupported call of ' + name);
      if (mode.inContract || mode.inAssertion || mode.quantified || mode.inCallback)
        fail(node, 'Unsupported call of ' + name + ' outside executable code');
      // The engine evaluates the fallback of a Map read in the state of the read.
      for (let at: ts.Node = node; !ts.isStatement(at); at = at.parent)
        if (ts.isBinaryExpression(at.parent) && at.parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
          fail(node, 'Method calls in the operand of ?? are unsupported here');
      const created = ts.isNewExpression(node) ? made(node) : undefined;
      const receiver: Typed | undefined = created
        ? { sort: 'object', expr: { kind: 'new', loc: location(node) }, object: { type: created, path: fresh } }
        : ts.isIdentifier(callee)
          ? undefined
          : lowering.expression(callee.expression, scope, mode);
      const cls = receiver ? receiver.object?.type : { file, name };
      if (!cls) return fail(node, 'Expected an object with a known class');
      const target = created
        ? methods.creator(created, !ts.isIdentifier(callee))
        : ts.isIdentifier(callee)
          ? methods.helper(cls).fn
          : methods.method(cls, callee.name.text, true);
      if (target === root) fail(node, 'Recursive method call');
      const before = lowered.get(target);
      // Each class can declare the fields of an inherited method in its own way.
      if (before && ts.isMethodDeclaration(target) && !methods.sameType(before.type, cls))
        fail(node, 'Calls of ' + name + ' on objects of two classes are unsupported');
      if (ts.isMethodDeclaration(target)) notification(target, new Set([method]), receiver!.object!.path ?? '');
      const body = lowerCallable(cls, target, true, undefined, receiver?.object?.path === 'this' ? views : undefined);
      if (!isStatement && !created && isVoid(target)) fail(node, 'A void method has no value');
      const args = target.parameters.map(({ initializer }, i) => {
        const arg = node.arguments?.[i];
        const omitted = !arg || (ts.isIdentifier(arg) && arg.text === 'undefined' && !scope.has(lowering.irName(arg)));
        return (omitted ? initializer : arg) ?? fail(node, 'Expected every argument of ' + name);
      });
      if ((node.arguments?.length ?? 0) > args.length) fail(node, 'Unexpected argument of ' + name);
      own.add(callee);
      const formals = body.params.slice(Number(!!receiver));
      const paths = new Map([['this', receiver?.object?.path]]);
      const actuals = args.map((arg, i) => {
        const { name, sort } = formals[i]!;
        // A default has no names, or the body of the method does not lower.
        const value = lowering.expression(arg, scope, mode);
        paths.set(name, value.object?.path);
        const type = declaredType(ts.getJSDocType(target.parameters[i]!));
        return assigned(value, { ...type, sort: sort as Sort }, arg);
      });
      // A callee that calls itself has this list, and the engine rejects it.
      const moved = (path?: string) => {
        const [param, ...rest] = path?.split('.') ?? [];
        const from = param && paths.get(param);
        return from && [from, ...rest].join('.');
      };
      const inside = accessed.get(body)!.map((access) => {
        return { ...access, root: moved(access.root), view: moved(access.view) };
      });
      accesses.push(...inside);
      // A precondition that a field holds a view is a type, which nothing proves.
      for (const view of lowered.get(target)!.views.views) {
        const path = moved(view);
        const declared = !view.includes('.') || isView(methods.fieldTypeNode(cls, view.replace('this.', '')));
        if (!declared && !(path && views.views.has(path)))
          fail(node, 'Expected float64View(' + path + ') in the contract of the caller');
      }
      if (inside.some(({ kind, view }) => kind === 'write' && view && views.inputs.has(view)))
        fail(node, 'Cannot write the input Float64Array');
      const { type: returns, array, view } = lowered.get(target)!.result ?? {};
      return {
        sort: body.sort,
        expr: {
          kind: 'call',
          loc: location(node),
          name: body.name,
          args: [...(receiver ? [receiver.expr] : []), ...actuals],
        },
        ...(body.sort === 'object' && { object: { type: returns, array, view } }),
      };
    }

    function expression(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
      const loc = location(node);
      if (isMethod && node.kind === ts.SyntaxKind.ThisKeyword) return { ...self, expr: { ...self.expr, loc } };
      const shared = ts.isIdentifier(node) && !scope.has(lowering.irName(node)) && global(node, mode);
      if (shared) return shared;
      if (node.kind === ts.SyntaxKind.NullKeyword) return { sort: 'object', expr: { kind: 'null', loc } };
      const missing = compareUndefined(lowering, node, scope);
      if (missing !== undefined) return { sort: 'boolean', expr: { kind: 'literal', value: missing, loc } };
      const fact =
        ts.isCallExpression(node) &&
        (sequenceFact(lowering, node, scope, mode, slot(node)) ?? viewFact(lowering, node, scope, mode, slot(node)));
      if (fact) return fact;
      const entry = ts.isCallExpression(node) && entryValue(node, mode);
      if (entry) return lowering.expression(entry, scope, { ...mode, post: true, entry: true });
      if (ts.isCallExpression(node) || ts.isNewExpression(node))
        return (!lowering.proofContext(mode) && ts.isCallExpression(node) && isHelper(node)) ||
          refers(lowering, node, scope, mode)
          ? call(lowering, node, scope, mode)
          : undefined;
      if (!isAccess(node) || !refers(lowering, node, scope, mode)) return;
      const value = expandGetter(lowering, node, scope, mode);
      if (value) return value;
      const { object, key, index, declared } = place(lowering, node, scope, mode);
      const { sort, type, array, sequence, view, field: owner } = declared;
      const path = object.object?.path && object.object.path + '.' + key;
      return {
        sort,
        expr: {
          kind: 'field',
          loc,
          object: object.expr,
          field: key,
          ...(index && { index }),
          ...(mode.entry && { entry: true }),
        },
        ...(sort === 'object' && { object: { type, array, sequence, view, field: owner, path } }),
      };
    }

    function store(lowering: Lowering, node: ts.BinaryExpression, scope: Scope): Stmt[] | undefined {
      const { left } = node;
      let { right } = node;
      const op = compoundOperator(node.operatorToken.kind);
      if (!op && node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
      if (!refers(lowering, left, scope, {})) return;
      if (!op && ts.isPropertyAccessExpression(left)) {
        const resized = left.name.text === 'length' && resize(lowering, left, [right], scope);
        if (resized) return resized;
      }
      // `a.x = b.x = value` finds both objects, evaluates the value and writes from right to left.
      const targets = [left];
      while (!op && ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        targets.push(right.left);
        right = right.right;
      }
      const loc = location(right);
      // The assignment lowers its target twice.
      if (op && hasMethodCall(left)) fail(left, 'Unsupported call in the target of ' + node.operatorToken.getText());
      const value = () => {
        if (!op) return lowering.expression(right, scope, {});
        const old = lowering.expression(left, scope, {});
        return binary(node, loc, op, left, old, right, lowering.expression(right, scope, {}), true, policy.mixed, fail);
      };
      if (ts.isIdentifier(left)) {
        const binding = checker.getSymbolAtLocation(left)?.valueDeclaration;
        if (!binding || !ts.isVariableDeclaration(binding) || !(binding.parent.flags & ts.NodeFlags.Let))
          return fail(left, 'Expected a let local');
        const name = lowering.irName(left);
        const { type, array, view } = forms.known.get(name)!;
        // The new array need not be the one whose width is known.
        if (array) fail(left, 'Expected a const for an array');
        if (targets.length > 1) fail(node, 'Expected only fields in a chained assignment');
        return [{ kind: 'assign', name, expr: assigned(value(), { sort: 'object', type, view }, right), loc }];
      }
      const places = targets.map((target) => {
        if (!isAccess(target) || !refers(lowering, target, scope, {})) return fail(target, 'Expected a field');
        const { object, key, index, declared } = place(lowering, target, scope, {}, 'write');
        if ((object.object?.array || object.object?.view) && key === 'length') fail(target, 'Expected a field');
        // The writes before it could change the index.
        if (index && targets.length > 1) fail(node, 'Expected only fields in a chained assignment');
        return { object: object.expr, key, index, declared, id: temporaries++ };
      });
      return assign(places, value, right);
    }

    /** Write a value to the places from right to left. */
    function assign(places: Place[], value: () => Typed, right: ts.Expression): Stmt[] {
      const loc = location(right);
      const name = (id: number | string, kind: string): Expr => ({ kind: 'var', name: kind + id, loc });
      const [first] = places;
      storesReference ||= places.some(({ declared }) => declared.sort === 'object');
      if (places.some(({ declared }) => declared.array)) {
        if (places.length > 1 || !isEmptyArray(right)) fail(right, 'Expected [] as the new value of an array field');
        const { object, key: field, id } = first!;
        const array = name(id, '#array');
        return [...newArray('#array' + id, loc, slot(right)), { kind: 'write', object, field, value: array, loc }];
      }
      let stored = value();
      if (places.length === 1 && !first!.declared.refinement)
        return [
          {
            kind: 'write',
            object: first!.object,
            field: first!.key,
            ...(first!.index && { index: first!.index }),
            value: assigned(stored, first!.declared, right),
            loc,
          },
        ];
      const statements = places.map(({ object, id }): Stmt => ({
        kind: 'const',
        name: '#owner' + id,
        expr: object,
        loc,
      }));
      if (places.length > 1) {
        const shared = '#value' + temporaries++;
        statements.push({ kind: 'const', name: shared, expr: stored.expr, loc });
        stored = { ...stored, expr: { kind: 'var', name: shared, loc } };
      }
      for (const { key, declared, id } of places.toReversed()) {
        statements.push({ kind: 'const', name: '#stored' + id, expr: assigned(stored, declared, right), loc });
        const domain = declared.refinement && numericRefinement(declared.refinement, '#stored' + id, loc, false);
        if (domain) statements.push({ kind: 'assert', expr: domain, refinement: declared.refinement!, loc });
        statements.push({ kind: 'write', object: name(id, '#owner'), field: key, value: name(id, '#stored'), loc });
      }
      return statements;
    }

    /** The fields that a class declares with a value. Parameters are not in scope there. */
    function initializers(lowering: Lowering): Stmt[] {
      return (declaration.parent as ts.ClassDeclaration).members.flatMap((member, i, members) => {
        if (!ts.isPropertyDeclaration(member) || isStaticMember(member)) return [];
        const { name, initializer } = member;
        if (!ts.isIdentifier(name) || members.some((m, j) => j < i && m.name?.getText() === name.text))
          return fail(member, 'Expected a field with a name of its own');
        if (!initializer) return [];
        const declared = data(self, name.text, member);
        field(name.text, declared, member);
        accesses.push({ root: 'this', key: name.text, kind: 'write' });
        const place = { object: self.expr, key: name.text, declared, id: temporaries++ };
        return assign([place], () => lowering.expression(initializer, new Map(), {}), initializer);
      });
    }

    function statement(lowering: Lowering, node: ts.Statement, scope: Scope): Stmt[] | undefined {
      const loc = location(node);
      if (ts.isIterationStatement(node, false)) {
        const first = ts.isBlock(node.statement) ? node.statement.statements[0] : undefined;
        const annotation = first && ts.isExpressionStatement(first) ? first.expression : undefined;
        if (!annotation || !ts.isCallExpression(annotation) || marker(checker, annotation) !== 'invariant') {
          // ponytail: the rewriters can unroll a loop without a Float64Array. Unroll every loop here once they are gone.
          if (!layout || !ts.isForStatement(node) || some(node.statement, ts.isBreakOrContinueStatement))
            fail(node, 'Expected a loop with an invariant');
          return;
        }
        found.loop = true;
        return;
      }
      if (constructs && ts.isReturnStatement(node) && !node.expression)
        return [{ kind: 'return', expr: self.expr, loc }];
      if (ts.isReturnStatement(node) && node.expression && result?.sort === 'object')
        return [{ kind: 'return', expr: assigned(lowering.expression(node.expression, scope, {}), result, node), loc }];
      if (ts.isIfStatement(node)) {
        // The default of a parameter that is there.
        const test = compareUndefined(lowering, node.expression, scope);
        // A precondition rules out this branch, so its statements need no meaning. No path may reach it.
        if (layout && !node.elseStatement && views.flags.has(node.expression.getText())) {
          const flag = lowering.expected(node.expression, scope, {}, 'boolean');
          const never: Stmt = { kind: 'assert', expr: { kind: 'literal', value: false, loc }, loc };
          return [{ kind: 'if', test: flag, yes: [never], else: [], loc }];
        }
        const taken = test ? node.thenStatement : node.elseStatement;
        if (test === undefined) return;
        return taken ? lowering.statement(taken, scope) : [];
      }
      if (ts.isSwitchStatement(node) && ts.isMethodDeclaration(method) && componentSwitch(method)) {
        const selector = lowering.expression(node.expression, scope, {});
        return node.caseBlock.clauses.reduceRight<Stmt[]>((rest, clause) => {
          // The default throws, so no call may reach it.
          if (ts.isDefaultClause(clause))
            return [{ kind: 'assert', expr: { kind: 'literal', value: false, loc: location(clause) }, loc }];
          const label = lowering.expression(clause.expression, scope, {});
          const { expr: test } = binary(
            node,
            loc,
            '===',
            node.expression,
            selector,
            clause.expression,
            label,
            true,
            policy.mixed,
            fail,
          );
          const body = clause.statements.filter((s) => !ts.isBreakStatement(s));
          return [{ kind: 'if', test, yes: body.flatMap((s) => lowering.statement(s, scope)), else: rest, loc }];
        }, []);
      }
      if (!ts.isExpressionStatement(node)) return;
      const effect = node.expression;
      if (ts.isBinaryExpression(effect)) return store(lowering, effect, scope);
      if (!ts.isCallExpression(effect) || !refers(lowering, effect, scope, {})) return;
      const callee = effect.expression as ts.PropertyAccessExpression;
      const optional = effect.questionDotToken || callee.questionDotToken;
      const resized =
        !optional && !hasMethodCall(callee.expression) && resize(lowering, callee, effect.arguments, scope);
      if (resized) return resized;
      if (placeholder && isNotification((node.parent as ts.Block).statements, node, placeholder.name)) {
        // The application can replace it, and the contract says what the replacement keeps.
        own.add(effect.expression);
        return [];
      }
      const { expr } = call(lowering, effect, scope, {}, true);
      return [{ kind: 'const', name: '#call' + temporaries++, expr, loc }];
    }

    const forms: ObjectForms = {
      known: objects,
      ...(result?.sort === 'object' && { result: { type: result.type, array: result.array, view: result.view } }),
      unrolls: layout,
      refers,
      expression,
      statement,
      ...(constructs && { initializers }),
    };
    lowerBody(
      { declaration, policy, returnsVoid, preconditions: 0, methods: forms, fn, objects: new Map() },
      {
        signatures: new Map(),
        checker,
        libs: sources.libs(),
        constants: new Set(),
        functions: new Map(),
        predicates: new Map(),
        projected: false,
      },
    );
    if (constructs) fn.body.push({ kind: 'return', expr: self.expr, loc: location(declaration) });
    if (!expanded && !constructs && !ts.getJSDocTags(method).some((tag) => tag.tagName.text === 'ensures'))
      fail(method, 'Expected a method postcondition');
    // The two files must agree on the numeric types.
    for (const [i, param] of method.parameters.entries()) {
      const refinement = declaredType(ts.getJSDocType(param))?.refinement;
      if (refinement && params[i + Number(isMethod)]!.refinement !== refinement)
        fail(param, 'Expected the declared numeric type');
    }
    if (result?.refinement && !fn.ensures.some(({ refinement }) => refinement === result.refinement))
      fail(method, 'Expected the declared numeric type');
    return fn;
  }

  const [className, methodName] = name.split('.') as [string, string];
  const cls = source.statements.find(
    (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === className,
  );
  if (!cls) throw new Error('No class ' + className);
  stable(cls);
  const type = { file: source, name: className };
  const [, kind, key] = /^([gs]et)\$(\w+)$/.exec(methodName) ?? [];
  const accessor = cls.members.find(
    (m): m is ts.AccessorDeclaration =>
      (kind === 'get' ? ts.isGetAccessorDeclaration(m) : ts.isSetAccessorDeclaration(m)) && m.name?.getText() === key,
  );
  if (accessor?.modifiers?.length) fail(accessor, 'Expected an instance accessor');
  if (accessor) methods.checkMember(cls, accessor);
  const root =
    accessor ?? (methodName === 'constructor' ? methods.creator(type, false) : methods.method(type, methodName));
  if (ts.isConstructorDeclaration(root)) rejectLostType(root);
  const checked = lowerCallable(type, root, false);
  if (storesReference && readsCell)
    fail(readsCell, 'Array elements in a method that stores a reference are unsupported');
  const all = [...lowered.values()];
  const written = new Set(all.flatMap(({ file }) => [...moduleWrites(file).properties]));
  for (const { copy } of all) standardCalls(copy, written, own);
  const bodies = all.filter(({ copy }) => copy.name?.getText() !== invariantMethod);
  const usesObjects = bodies.some(
    ({ fn, copy }) =>
      globals.length ||
      fn.sort === 'object' ||
      fn.params.some(({ name, sort }) => sort === 'object' && name !== 'this') ||
      some(copy.body!, ({ kind }) => kind === ts.SyntaxKind.ThisKeyword || kind === ts.SyntaxKind.NullKeyword),
  );
  if (!usesObjects) {
    // The method is an ordinary function.
    delete checked.heap;
    delete checked.invariants;
    delete checked.globals;
    checked.params = checked.params.filter(({ sort }) => sort !== 'object');
  } else if ((storesCell || resizes) && bodies.some(({ fn }) => fn.params.some(({ sort }) => isArray(sort))))
    // A readonly array can be the array of a field.
    fail((storesCell ?? resizes)!, 'A write to an array is unsupported in a method with a readonly array');
  if (resizes && readsCell)
    fail(resizes, 'Array elements in a method that changes the length of an array are unsupported');
  const used = accessed.get(checked)!;
  if (found.loop) {
    // At the end the engine knows the parameters and the objects that were read from fields as they were at
    // entry, but not every object that an iteration reached. So a loop cannot break an invariant of those.
    const stored = new Set(used.flatMap(({ key, kind }) => (kind === 'write' ? key : [])));
    // A hidden field of an array changes only together with its length.
    const visible = (key: string) => (key.startsWith('#') ? 'length' : key);
    const relevant = new Set(invariants.flatMap(({ expr }) => fieldsRead(expr).map(visible)));
    const fixed = (path?: string) => path?.split('.').every((key, i) => !i || !stored.has(key));
    if (used.some(({ root: path, key, kind }) => kind === 'write' && relevant.has(key) && !fixed(path)))
      fail(root, 'A write that can break the invariant of another object is unsupported in a method with a loop');
  }
  const accesses = new FieldUsage();
  for (const { root: path, key, kind } of used)
    // Nobody else has the object yet. A path from it can lead to another one.
    if (path === fresh) continue;
    else if (path && !path.startsWith(fresh)) accesses.add(path, key, kind);
    else accesses.unsupported();
  return {
    declaration: root,
    functions: bodies.map(({ fn }) => fn),
    returnsVoid: ts.isConstructorDeclaration(root) || isVoid(root),
    words: all.some(({ copy }) => some(copy.body!, isWord)),
    accesses,
  };
}

const isEmptyArray = (node: ts.Expression) => ts.isArrayLiteralExpression(node) && !node.elements.length;

/** Whether the statements assign to the name. */
const assigns = (body: ts.Node, name: string) =>
  some(
    body,
    (node) =>
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        node.left.getText() === name) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && node.operand.getText() === name),
  );

/**
 * The lengths that the preconditions state, by the path of the array, as in `this.elements.length === 16`, and
 * the values that they state of parameters, as in `offset === 0`.
 */
function arrayLengths({ body }: Callable, checker: ts.TypeChecker) {
  const widths = new Map<string, number>();
  for (const node of body!.statements) {
    const call = ts.isExpressionStatement(node) ? node.expression : undefined;
    if (!call || !ts.isCallExpression(call) || marker(checker, call) !== 'requires') break;
    const clause = call.arguments[0];
    if (!clause || !ts.isBinaryExpression(clause) || !ts.isNumericLiteral(clause.right)) continue;
    const { left, operatorToken, right } = clause;
    if (operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) continue;
    if (ts.isIdentifier(left) && /^\d+$/.test(clause.right.text) && !assigns(body!, left.text))
      widths.set(left.text, Number(clause.right.text));
    if (ts.isPropertyAccessExpression(left) && left.name.text === 'length')
      widths.set(left.expression.getText(), Number(right.text));
  }
  return widths;
}
