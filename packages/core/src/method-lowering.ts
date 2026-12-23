// Lowers a method and its callees from the syntax tree to the IR, without
// source text in between. The design is in docs/design/object-ir.md. A method
// with anything unsupported here is checked by the rewriters of isolated.ts.
import ts from 'typescript';
import { methodFile } from './extensions.js';
import { FieldUsage, type MethodFields } from './field-access.js';
import { declaredName } from './ir.js';
import type { Expr, Fn, HeapField, Param, Sort, Stmt } from './ir.js';
import { jsdocNumericName } from './jsdoc-numeric.js';
import { type ClassRef, hasMethodCall, isNumberArray, Methods, namedType, stable } from './methods.js';
import { moduleWrites } from './module-writes.js';
import { numericRefinement, numericSort } from './numeric-refinement.js';
import { binary, compoundOperator, convert, scalar, type Typed } from './scalar.js';
import { fail, location as sourceLocation } from './unsupported.js';

function location(node: ts.Node) {
  const loc = sourceLocation(node);
  return { ...loc, file: methodFile(loc.file) };
}

/** A lowered expression. An object has a class, or is an array of numbers. */
type Value = Typed & { type?: ClassRef; array?: true; path?: string };
type Declared = {
  sort: Sort;
  type?: ClassRef;
  array?: true;
  /** Set for a type such as uint8 or float64, but not for number. */
  numeric?: true;
  refinement?: string;
  nullable?: boolean;
};
/** `value` stands for the name in an expression. `assignable` marks a `let` local. */
type Binding = { value: Value; assignable?: boolean };
type Scope = Map<string, Binding>;

const compareUndefined: Record<string, boolean | undefined> = { '===': false, '!==': true };

const number: Declared = { sort: 'float64' };

/** The type of a JSDoc annotation, or undefined if it is unsupported here. */
function declaredType(node: ts.TypeNode | undefined): Declared | undefined {
  if (!node) return;
  if (ts.isParenthesizedTypeNode(node)) return declaredType(node.type);
  const refinement = jsdocNumericName(node);
  // The sort says all there is to know about some of these types.
  if (refinement)
    return {
      sort: numericSort(refinement)!,
      numeric: true,
      ...(numericRefinement(refinement, '', location(node), false) && { refinement }),
    };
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
  if (type && !type.element && !type.generic) return { sort: 'object', type };
}

/** A method with a contract. Its callees follow it in `functions`, and calls run their bodies. */
export interface LoweredMethod {
  declaration: ts.MethodDeclaration;
  functions: Fn[];
  returnsVoid: boolean;
  /** Whether integer literals are integers, because a numeric type is in use. */
  mixed: boolean;
}

/** Lower `Class.method`. Throws if anything in the method or its callees is unsupported. */
export function lowerMethod(
  source: ts.SourceFile,
  name: string,
  methods = new Methods([source]),
  usage?: MethodFields,
  /** The types of the loaded contract packs. Without it, every pack counts as approved. */
  packs?: ReadonlySet<string>,
): LoweredMethod {
  const plain = lowerWith(source, name, false, methods, packs);
  const {
    numeric: mixed,
    accesses,
    ...lowered
  } = plain.numeric ? lowerWith(source, name, true, methods, packs) : plain;
  if (usage) accesses.save(usage, lowered.functions[0]!.name);
  return { ...lowered, mixed };
}

/** A field that a body reads or writes, by the path from a parameter. The path is unknown for some locals. */
type Access = { root?: string; key: string; kind: 'read' | 'write' };

function lowerWith(source: ts.SourceFile, name: string, mixed: boolean, methods: Methods, packs?: ReadonlySet<string>) {
  moduleWrites(source);
  const accessed = new Map<Fn, Access[]>();
  const heap: HeapField[] = [];
  const lowered = new Map<ts.MethodDeclaration, Fn>();
  // The width of an array is known for the array that a path leads to at entry.
  let storesReference = false;
  let readsCell: ts.Node | undefined;

  let numeric = false;

  function field(name: string, declared: Declared, node: ts.Node) {
    const { sort, refinement, nullable } = declared;
    numeric ||= !!declared.numeric;
    const known = heap.find((other) => other.name === name);
    if (!known) heap.push({ name, sort, ...(refinement && { refinement }), ...(nullable && { nullable }) });
    else if (known.sort !== sort || known.refinement !== refinement || !!known.nullable !== !!nullable)
      fail(node, 'Conflicting declared types for the field ' + name);
  }

  function lowerCallable(type: ClassRef, method: ts.MethodDeclaration, expanded: boolean): Fn {
    const known = lowered.get(method);
    if (known) return known;
    const loc = location(method);
    const returned = ts.getJSDocReturnType(method);
    const returnsVoid = returned?.kind === ts.SyntaxKind.VoidKeyword;
    const result: Declared | undefined = returnsVoid ? { sort: 'boolean' } : declaredType(returned);
    if (!result || result.nullable) fail(method, 'Expected a supported @return type');
    const params: Param[] = [{ name: 'this', sort: 'object' }];
    numeric ||= !!result.numeric;
    // Each checked method has its own fields, so it needs its own copy of a callee.
    let id = expanded ? type.name + '.' + method.name.getText() : name.replace('.', '$');
    // Two files can declare classes of one name.
    while ([...lowered.values()].some((other) => declaredName(other.name) === id)) id += "'";
    // Another file can have a class of the same name.
    if (expanded) id += ' (' + name + ' in ' + source.fileName + ')';
    const fn: Fn = {
      name: id,
      loc,
      params,
      sort: result.sort,
      requires: [],
      ensures: [],
      body: [],
      heap,
      ...(expanded && { expanded }),
    };
    lowered.set(method, fn);
    const accesses: Access[] = [];
    accessed.set(fn, accesses);
    const receiver = { type, path: 'this', sort: 'object' as const, expr: { kind: 'var' as const, name: 'this', loc } };
    const scope: Scope = new Map([['this', { value: receiver }]]);
    // Two bindings of one name in nested scopes would share an IR name.
    const names = new Set(['this', 'result', 'undefined', 'Math', 'Object', 'Number', 'NaN', 'Infinity', 'old']);
    const widths = new Map<string, number>();
    let temporaries = 0;

    function declare(id: ts.BindingName, declared: Declared, env: Scope, assignable = false, path?: string) {
      if (!ts.isIdentifier(id) || names.has(id.text)) return fail(id, 'Expected a name that nothing else here has');
      names.add(id.text);
      const { sort, type: cls, array } = declared;
      const expr: Expr = { kind: 'var', name: id.text, loc: location(id) };
      env.set(id.text, { value: { expr, sort, type: cls, array, path }, assignable });
      return id.text;
    }

    for (const param of method.parameters) {
      const declared = declaredType(ts.getJSDocType(param));
      if (!declared || declared.nullable || param.initializer || param.dotDotDotToken || param.questionToken)
        return fail(param, 'Expected a required parameter with a supported JSDoc type');
      const { sort, refinement, type: cls } = declared;
      if (cls && methods.invariants(cls).length) fail(param, 'Class invariants are unsupported here');
      numeric ||= !!declared.numeric;
      const id = declare(param.name, declared, scope, false, param.name.getText());
      params.push({ name: id, sort, ...(refinement && { refinement }) });
      const domain = refinement && numericRefinement(refinement, id, location(param), false);
      if (domain) fn.requires.push(domain);
    }

    function data(object: Value, key: string, node: ts.Node): Declared {
      if (object.array) {
        if (key !== 'length') fail(node, 'Expected the length or an element of an array');
        return { sort: 'number', refinement: 'uint32' };
      }
      const cls = object.type;
      if (!cls) return fail(node, 'Expected an object');
      // Any field of an unknown class could be an accessor.
      if (!methods.classDeclaration(cls)) return fail(node, 'Expected an object with a known class');
      if (methods.accessor(cls, key)) fail(node, 'Accessors are unsupported here');
      const annotation = methods.fieldTypeNode(cls, key);
      const declared = annotation
        ? declaredType(annotation)
        : methods.arrayField(cls, key)
          ? { sort: 'object' as const, array: true as const }
          : number;
      if (!declared || methods.stringFields(cls)?.has(key)) return fail(node, 'Unsupported type of the field ' + key);
      if (declared === number) methods.checkNumber(cls, key);
      if (declared.array) methods.checkContainer(cls, key, 'Array');
      if (declared.type && methods.invariants(declared.type).length)
        fail(node, 'Class invariants are unsupported here');
      return declared;
    }

    /** The object, name and type of a field or an array element. */
    function place(node: ts.Expression, env: Scope, entry: boolean, kind: Access['kind'] = 'read') {
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.name)) {
        const object = expression(node.expression, env, entry);
        const declared = data(object, node.name.text, node);
        field(node.name.text, declared, node);
        if (!inContract) accesses.push({ root: object.path, key: node.name.text, kind });
        return { object, key: node.name.text, declared };
      }
      if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
        const object = expression(node.expression, env, entry);
        const index = node.argumentExpression;
        const width = object.array && object.path ? widths.get(object.path) : undefined;
        if (width === undefined || !ts.isNumericLiteral(index) || !/^\d+$/.test(index.text) || +index.text >= width)
          return fail(node, 'Expected a literal index below a length that a precondition states');
        readsCell = node;
        field(index.text, number, node);
        if (!inContract) accesses.push({ key: index.text, kind });
        return { object, key: index.text, declared: number };
      }
    }

    function expression(node: ts.Expression, env: Scope, entry: boolean): Value {
      const loc = location(node);
      if (ts.isParenthesizedExpression(node)) return expression(node.expression, env, entry);
      if (node.kind === ts.SyntaxKind.NullKeyword) return { sort: 'object', expr: { kind: 'null', loc } };
      if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword) {
        const binding = env.get(node.getText());
        if (binding) return { ...binding.value, expr: { ...binding.value.expr, loc } };
        if (node.getText() === 'NaN' || node.getText() === 'Infinity')
          return { sort: 'float64', expr: { kind: 'literal', loc, floating: true, value: Number(node.getText()) } };
        return fail(node, 'Unknown name ' + node.getText());
      }
      if (node.getText() === 'Math.PI')
        return { sort: 'float64', expr: { kind: 'literal', loc, floating: true, value: Math.PI } };
      const read = place(node, env, entry);
      if (read) {
        const { object, key, declared } = read;
        const { sort, type: cls, array } = declared;
        const path = object.path && object.path + '.' + key;
        return {
          sort,
          type: cls,
          array,
          path,
          expr: { kind: 'field', loc, object: object.expr, field: key, ...(entry && { entry }) },
        };
      }
      if (ts.isCallExpression(node)) return call(node, env, entry);
      // Every argument is there, so a parameter has a value of its declared type.
      if (ts.isBinaryExpression(node) && node.right.getText() === 'undefined' && ts.isIdentifier(node.left)) {
        const missing = compareUndefined[node.operatorToken.getText()];
        if (missing !== undefined && env.has(node.left.text))
          return { sort: 'boolean', expr: { kind: 'literal', value: missing, loc } };
      }
      const operands: Value[] = [];
      const value = scalar(
        node,
        loc,
        true,
        mixed,
        (child) => {
          const operand = expression(child, env, entry);
          operands.push(operand);
          return operand;
        },
        fail,
      );
      if (!value) return fail(node, 'Unsupported expression: ' + ts.SyntaxKind[node.kind]);
      const { expr } = value;
      if (operands.some((v) => v.sort === 'object') && !(expr.kind === 'binary' && /^[!=]==$/.test(expr.op)))
        fail(node, 'Objects support only === and !==');
      return value;
    }

    function call(node: ts.CallExpression, env: Scope, entry: boolean): Value {
      const callee = node.expression;
      const loc = location(node);
      if (node.questionDotToken || node.typeArguments || node.arguments.some(ts.isSpreadElement))
        return fail(node, 'Unsupported call');
      const args = () => node.arguments.map((arg) => convert(expression(arg, env, entry), 'float64', arg, fail));
      const name = callee.getText();
      if (name === 'old' && inContract === 'ensures' && node.arguments.length === 1)
        return expression(node.arguments[0]!, env, true);
      if (name === 'Object.is' && node.arguments.length === 2) {
        const [left, right] = args();
        return { sort: 'boolean', expr: { kind: 'binary', op: 'is', loc, left: left!, right: right! } };
      }
      const [, scope, method] = /^(Math|Number)\.(\w+)$/.exec(name) ?? [];
      if (scope) {
        if (packs && !packs.has(scope === 'Math' ? 'Math' : 'NumberConstructor'))
          fail(node, 'Expected an approved contract pack for ' + name);
        // The pack gives an executable call a precondition, which only the lowering of functions checks.
        if (packs && method === 'sqrt' && !inContract) fail(node, 'Math.sqrt is unsupported here');
        const unary = scope === 'Math' ? ['abs', 'sqrt', 'floor', 'ceil'] : ['isNaN', 'isFinite', 'isInteger'];
        const variadic = scope === 'Math' && ['min', 'max'].includes(method!) && node.arguments.length > 0;
        if (!variadic && !(unary.includes(method!) && node.arguments.length === 1)) fail(node, 'Unsupported ' + name);
        const sort = scope === 'Math' ? 'float64' : 'boolean';
        // The results are binary64 here, where the lowering of functions keeps integers and exact quotients.
        const values = node.arguments.map((arg) => expression(arg, env, entry));
        if (scope === 'Math' && ((mixed && /floor|ceil/.test(method!)) || values.every((v) => v.sort === 'number')))
          fail(node, name + ' of integers is unsupported here');
        const operands = values.map((value, i) => convert(value, 'float64', node.arguments[i]!, fail));
        return { sort, expr: { kind: 'math', loc, method: method!, args: operands } };
      }
      if (inContract || !ts.isPropertyAccessExpression(callee) || callee.questionDotToken)
        return fail(node, 'Unsupported call of ' + name);
      // A write in only one operand or branch of an expression needs a merge of its own.
      for (let at: ts.Node = node; !ts.isStatement(at); at = at.parent)
        if (
          ts.isConditionalExpression(at.parent) ||
          (ts.isBinaryExpression(at.parent) && ['&&', '||', '??'].includes(at.parent.operatorToken.getText()))
        )
          fail(node, 'Conditional method calls are unsupported here');
      const receiver = expression(callee.expression, env, entry);
      if (!receiver.type) return fail(node, 'Expected an object with a known class');
      const target = methods.method(receiver.type, callee.name.getText());
      if (target === root) fail(node, 'Recursive method call');
      if (methods.invariants(receiver.type).length) fail(node, 'Class invariants are unsupported here');
      const lowered = lowerCallable(receiver.type, target, true);
      if (node.arguments.length !== target.parameters.length) fail(node, 'Expected every argument of ' + name);
      const paths = new Map([['this', receiver.path]]);
      const actuals = node.arguments.map((arg, i) => {
        const param = target.parameters[i]!;
        const value = expression(arg, env, entry);
        paths.set(param.name.getText(), value.path);
        return assigned(value, declaredType(ts.getJSDocType(param))!, arg);
      });
      for (const { root: path, ...access } of accessed.get(lowered)!) {
        const [param, ...rest] = path?.split('.') ?? [];
        const from = param && paths.get(param);
        accesses.push({ ...access, root: from && [from, ...rest].join('.') });
      }
      const result = declaredType(ts.getJSDocReturnType(target));
      return {
        sort: lowered.sort,
        type: result?.type,
        array: result?.array,
        expr: { kind: 'call', loc, name: lowered.name, args: [receiver.expr, ...actuals] },
      };
    }

    /** The value as one of the declared type. */
    function assigned(value: Value, declared: Declared, node: ts.Expression): Expr {
      if (declared.sort !== 'object') return convert(value, declared.sort, node, fail);
      const nothing = value.expr.kind === 'null';
      const same =
        value.type && declared.type ? methods.sameType(value.type, declared.type) : value.array && declared.array;
      if (nothing ? !declared.nullable : value.sort !== 'object' || !same) fail(node, 'Expected the declared class');
      return value.expr;
    }

    function store(left: ts.Expression, value: (old: () => Value) => Value, node: ts.Expression, env: Scope): Stmt[] {
      const loc = location(node);
      if (ts.isIdentifier(left)) {
        const binding = env.get(left.text);
        if (!binding?.assignable) return fail(left, 'Expected a let local');
        const { sort, type: cls, array } = binding.value;
        const expr = assigned(
          value(() => expression(left, env, false)),
          { sort, type: cls, array },
          node,
        );
        // The new array need not be the one whose width is known.
        if (array) fail(left, 'Expected a const for an array');
        return [{ kind: 'assign', name: left.text, expr, loc }];
      }
      const target = place(left, env, false, 'write');
      if (!target || target.object.array === (target.key === 'length')) return fail(left, 'Expected a field');
      const { object, key, declared } = target;
      if (declared.array) fail(left, 'Array fields cannot be replaced');
      if (declared.sort === 'object') storesReference = true;
      const expr = assigned(
        value(() => expression(left, env, false)),
        declared,
        node,
      );
      const written: Stmt = { kind: 'write', object: object.expr, field: key, value: expr, loc };
      const [owner, temporary] = ['#owner' + temporaries, '#stored' + temporaries++];
      const domain = declared.refinement && numericRefinement(declared.refinement, temporary, loc, false);
      if (!domain) return [written];
      return [
        { kind: 'const', name: owner, expr: object.expr, loc },
        { kind: 'const', name: temporary, expr, loc },
        { kind: 'assert', expr: domain, refinement: declared.refinement!, loc },
        { ...written, object: { kind: 'var', name: owner, loc }, value: { kind: 'var', name: temporary, loc } },
      ];
    }

    function statement(node: ts.Statement, env: Scope): Stmt[] {
      const loc = location(node);
      if (ts.isReturnStatement(node)) {
        if (returnsVoid || !node.expression) {
          if (!returnsVoid || node.expression) fail(node, 'The returned value does not match the @return type');
          return [{ kind: 'return', expr: { kind: 'literal', value: true, loc }, loc }];
        }
        return [
          { kind: 'return', expr: assigned(expression(node.expression, env, false), result!, node.expression), loc },
        ];
      }
      if (ts.isBlock(node)) {
        const inner = new Map(env);
        const body = node.statements.flatMap((s) => statement(s, inner));
        return [{ kind: 'if', test: { kind: 'literal', value: true, loc }, yes: body, else: [], loc }];
      }
      if (ts.isIfStatement(node)) {
        const test = convert(expression(node.expression, env, false), 'boolean', node.expression, fail);
        // The default of a parameter that is there.
        if (test.kind === 'literal' && test.value === false)
          return node.elseStatement ? statement(node.elseStatement, new Map(env)) : [];
        const yes = statement(node.thenStatement, new Map(env));
        return [
          { kind: 'if', test, yes, else: node.elseStatement ? statement(node.elseStatement, new Map(env)) : [], loc },
        ];
      }
      if (ts.isVariableStatement(node)) {
        const flags = node.declarationList.flags & ts.NodeFlags.BlockScoped;
        if (flags !== ts.NodeFlags.Const && flags !== ts.NodeFlags.Let) fail(node, 'Expected let or const');
        return node.declarationList.declarations.map((d): Stmt => {
          if (!d.initializer || ts.getJSDocType(d)) return fail(d, 'Expected an initialized local without a @type');
          const value = expression(d.initializer, env, false);
          if (value.expr.kind === 'null') fail(d, 'Expected an object of a known class');
          const assignable = flags === ts.NodeFlags.Let;
          const id = declare(d.name, value, env, assignable, assignable ? undefined : value.path);
          return { kind: assignable ? 'let' : 'const', name: id, expr: value.expr, loc: location(d) };
        });
      }
      if (!ts.isExpressionStatement(node)) return fail(node, 'Unsupported statement: ' + ts.SyntaxKind[node.kind]);
      const effect = node.expression;
      if (ts.isCallExpression(effect))
        return [{ kind: 'const', name: '#call' + temporaries++, expr: call(effect, env, false).expr, loc }];
      if (ts.isBinaryExpression(effect)) {
        const { left, right } = effect;
        const op = compoundOperator(effect.operatorToken.kind);
        // The assignment lowers its target twice.
        if (op && hasMethodCall(left))
          fail(left, 'Unsupported call in the target of ' + effect.operatorToken.getText());
        if (op)
          return store(
            left,
            (old) => binary(effect, loc, op, left, old(), right, expression(right, env, false), true, mixed, fail),
            right,
            env,
          );
        if (effect.operatorToken.kind === ts.SyntaxKind.EqualsToken)
          return store(left, () => expression(right, env, false), right, env);
      }
      return fail(node, 'Unsupported statement: ' + effect.getText());
    }

    let inContract: 'requires' | 'ensures' | undefined;
    const clauses: { kind: string; node: ts.Expression }[] = [];
    for (const tag of ts.getJSDocTags(method)) {
      const kind = tag.tagName.text;
      if (['invariant', 'reads', 'writes', 'preserves', 'numeric'].includes(kind))
        fail(method, '@' + kind + ' is unsupported here');
      if (kind === 'requires' || (!expanded && (kind === 'ensures' || kind === 'snapshot')))
        clauses.push({ kind, node: contract(tag) });
    }
    for (const { kind, node } of clauses) {
      if (kind !== 'requires' || !ts.isBinaryExpression(node)) continue;
      const { left, right } = node;
      if (node.operatorToken.getText() !== '===' || !ts.isNumericLiteral(right)) continue;
      if (ts.isPropertyAccessExpression(left) && left.name.text === 'length')
        widths.set(left.expression.getText(), Number(right.text));
    }
    inContract = 'requires';
    for (const { kind, node } of clauses)
      if (kind === 'requires') fn.requires.push(convert(expression(node, scope, false), 'boolean', node, fail));
    inContract = undefined;
    const locals = new Map(scope);
    fn.body.push(...method.body!.statements.flatMap((node) => statement(node, locals)));
    if (returnsVoid) fn.body.push({ kind: 'return', expr: { kind: 'literal', value: true, loc }, loc });
    inContract = 'ensures';
    const outcome = 'result';
    const post = new Map(scope);
    const snapshots: Stmt[] = [];
    for (const { kind, node } of clauses) {
      if (kind !== 'snapshot') continue;
      if (!ts.isBinaryExpression(node) || !ts.isIdentifier(node.left) || node.operatorToken.getText() !== '=')
        return fail(node, 'Expected name = expression');
      if (names.has(node.left.text)) fail(node.left, 'Expected a name that nothing else here has');
      const value = expression(node.right, post, true);
      const { text } = node.left;
      names.add(text);
      const loc = location(node.left);
      snapshots.push({ kind: 'const', name: text, expr: value.expr, loc });
      post.set(text, { value: { ...value, expr: { kind: 'var', name: text, loc } } });
    }
    const { sort, type: cls, array } = result;
    if (!returnsVoid)
      post.set(outcome, { value: { sort, type: cls, array, expr: { kind: 'var', name: outcome, loc } } });
    for (const { kind, node } of clauses)
      if (kind === 'ensures')
        fn.ensures.push({ result: outcome, expr: convert(expression(node, post, false), 'boolean', node, fail) });
    if (!expanded && !fn.ensures.length) fail(method, 'Expected a method postcondition');
    const domain = result.refinement && numericRefinement(result.refinement, outcome, loc, false);
    if (domain) fn.ensures.push({ result: outcome, expr: domain, refinement: result.refinement });
    fn.body.unshift(...snapshots);
    return fn;
  }

  const [className, methodName] = name.split('.') as [string, string];
  const cls = source.statements.find(
    (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === className,
  );
  if (!cls) throw new Error('No class ' + className);
  stable(cls);
  const type = { file: source, name: className };
  if (methods.invariants(type).length) fail(cls, 'Class invariants are unsupported here');
  const root = methods.method(type, methodName);
  const checked = lowerCallable(type, root, false);
  if (storesReference && readsCell)
    fail(readsCell, 'Array elements in a method that stores a reference are unsupported');
  const accesses = new FieldUsage();
  for (const { root: path, key, kind } of accessed.get(checked)!)
    if (path) accesses.add(path, key, kind);
    else accesses.unsupported();
  return {
    declaration: root,
    functions: [...lowered.values()],
    returnsVoid: ts.getJSDocReturnType(root)?.kind === ts.SyntaxKind.VoidKeyword,
    numeric,
    accesses,
  };
}

// Parse a clause at its own position in the file, so that nodes have true locations.
function contract(tag: ts.JSDocTag): ts.Expression {
  const { text, fileName } = tag.getSourceFile();
  const value = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
  const start = value ? text.indexOf(value, tag.tagName.end) : -1;
  if (start < 0 || start + value.length > tag.end || /[$\\]/.test(value))
    return fail(tag, 'Expected a clause on one line');
  const padded = text.slice(0, start - 1).replaceAll(/[^\n]/g, ' ') + '(' + value + ')';
  const parsed = ts.createSourceFile(fileName, padded, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const { parseDiagnostics } = parsed as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
  const [only] = parsed.statements;
  if (parseDiagnostics.length || parsed.statements.length !== 1 || !ts.isExpressionStatement(only!))
    return fail(tag, 'Expected one expression');
  const { expression } = only;
  return ts.isParenthesizedExpression(expression) ? expression.expression : fail(tag, 'Expected one expression');
}
