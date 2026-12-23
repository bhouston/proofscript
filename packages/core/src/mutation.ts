import { jsdocNumericName } from './jsdoc-numeric.js';
import { errorChecks } from './error-budget.js';
import { FieldUsage, type MethodFields } from './field-access.js';
import { expandLimits } from './numeric-limits.js';
import { nullField, absentGuard, Nullable, nullLiteral, nullableEquals } from './null-guard.js';
import type { Accessor } from './accessors.js';
import { StringToken, stringDefault, literalUnion, isStringType } from './string-tokens.js';
import { notification, notificationTag, isNotification } from './notifications.js';
import { componentSwitch } from './component-switch.js';
import ts from 'typescript';
import { expressionExpected, singleExpression } from './contract-expression.js';
import { MatrixStorage, unrollLoop } from './matrix.js';
import { ObjectArrays } from './object-arrays.js';
import { Scratch } from './scratch.js';
import { Aliases } from './alias.js';
import {
  hasMethodCall,
  isNumberArray,
  Methods,
  scalarDefault,
  overloadDefault,
  namedType,
  type ClassRef,
} from './methods.js';
import type { Diagnostic } from './ir.js';

export type Piece = {
  origin: number;
  text: string;
  postcondition?: boolean;
  abstract?: boolean;
  generatedPostOrigin?: number;
  precondition?: string;
  // An invariant checked against the field initializers of a new instance.
  construction?: boolean;
  stringInputs?: Set<string>;
  // The string literals of the method. A token equal to an index is that literal.
  literals?: string[];
};
// `array` marks an ordinary array of unknown length: only its length is modeled.
// `union` lists the possible classes of a parameter that has more than one.
type Reference = { root: string; type?: ClassRef; union?: (ClassRef | undefined)[]; width?: number; array?: true };
// A nullable field value is compared or stored where it is read. It is never
// bound to a local, passed as an argument or returned.
type Bound = string | Reference | StringToken;
type Value = Bound | Nullable;
type Scope = Map<string, Bound>;
type Phase = 'body' | 'requires' | 'ensures' | 'callee';

const notNumber = 'A nullable field is not a number: compare it with === null or === undefined';

function scalar(value: Value) {
  if (value instanceof Nullable) throw new Error(notNumber);
  if (typeof value !== 'string') throw new Error('Expected a scalar expression');
  return value;
}

// Any call other than to a built-in namespace, including contract functions.
function callsFunction(node: ts.Node): boolean {
  if (hasMethodCall(node) || (ts.isCallExpression(node) && ts.isIdentifier(node.expression))) return true;
  return !!ts.forEachChild(node, callsFunction);
}

// Evaluating the expression twice may give two values.
function changesState(node: ts.Node): boolean {
  return (
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) ||
    (ts.isCallExpression(node) && node.expression.getText() === 'Math.random') ||
    !!ts.forEachChild(node, changesState)
  );
}

const branchStatements = (node?: ts.Statement) => (!node ? [] : ts.isBlock(node) ? node.statements : [node]);

function contract(tag: ts.JSDocTag) {
  const value = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  // A complete one-line string literal is inert text. Its value is read from
  // the parsed expression below, never pasted into the generated source.
  const inert = value.replaceAll(/"[^"\\\r\n@*]*"|'[^'\\\r\n@*]*'/g, '0');
  if (!singleExpression(inert) || /\$/.test(value) || !/^[ \t]+/.test(raw) || !raw.trimStart().startsWith(value))
    throw new Error(expressionExpected(tag.tagName.text));
  const parsed = ts.createSourceFile('contract.js', '(' + expandLimits(value) + ')', ts.ScriptTarget.ES2022, true);
  const { parseDiagnostics } = parsed as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
  if (parseDiagnostics.length || parsed.statements.length !== 1 || !ts.isExpressionStatement(parsed.statements[0]!))
    throw new Error(expressionExpected(tag.tagName.text));
  return parsed.statements[0].expression;
}

// Inline straight-line methods into a single scalar procedure. Each call
// captures scalar arguments before the first write and retains object identity.
// The caller proves preconditions at the call site. No callee guarantees are
// assumed: even a contract-free helper is checked through its actual body.
export function mutationSource(
  method: ts.MethodDeclaration | Accessor,
  name: string,
  tags: readonly ts.JSDocTag[],
  objects: Set<string>,
  params: Map<string, string>,
  error: (offset: number, message: string) => Diagnostic,
  methods: Methods,
  usage?: MethodFields,
): Piece[] | Diagnostic {
  const start = method.getStart();
  const monitors: ((root: string, key: string, kind: 'read' | 'write') => void)[] = [];
  const accesses = new FieldUsage((root, key, kind) => {
    for (const monitor of monitors) monitor(root, key, kind);
  });
  const roots = new Set<string>();
  const aliases = new Aliases(roots);
  const scratch = new Scratch();
  const matrix = new MatrixStorage(method.parameters);
  const arrays = new ObjectArrays();
  const scanBounds = new Map<string, number>();
  const fields = new Set<string>();
  const tokens = new Set<string>();
  const kinds = new Set<string>();
  const absent = new Set<string>();
  const absentLocal: Reference = { root: '$$absent' };
  const stringInputs = new Set<string>();
  // Equality is the only observation, so each distinct literal is a distinct
  // token constant. An opaque token may equal any of them or none.
  const literals: string[] = [];
  function literal(text: string) {
    if (!literals.includes(text)) literals.push(text);
    // A sum has the type bigint. A bare `1n` has a literal type, and TypeScript
    // rejects comparing two different literal types.
    return '(0n + ' + literals.indexOf(text) + 'n)';
  }
  const oneOf = (id: string, domain: string[]) =>
    '(' + domain.map((text) => id + ' === ' + literal(text)).join(' || ') + ')';
  let writes = 0;
  let comparesIdentity = false;
  let guard = '';
  function obligation(label: string, check: string) {
    statements.push({
      origin,
      precondition: label,
      text: 'post$$assert(' + (guard ? '(' + guard + ') ? (' + check + ') : true' : check) + ');\n',
    });
  }
  const statements: Piece[] = [];
  const requires: Piece[] = [];
  const active = new Set<ts.MethodDeclaration>();
  let origin = start;
  let next = 0;
  let calls = 0;
  const scope: Scope = new Map();
  const input = { root: 'this', type: { file: method.getSourceFile(), name: name.split('$')[0]! } };
  scope.set('this', input);
  for (const p of method.parameters) {
    const id = p.name.getText();
    if (id === 'result') return error(start, 'Reserved result parameter');
    if (isStringType(ts.getJSDocType(p))) {
      stringInputs.add(id);
      scope.set(id, new StringToken(id));
      // A literal union parameter is one of its listed values.
      const domain = literalUnion(ts.getJSDocType(p));
      if (domain) requires.push({ origin: start, text: ' * @requires ' + oneOf(id, domain) + '\n' });
    } else {
      const type = ts.getJSDocType(p);
      const union = type && ts.isUnionTypeNode(type) ? type.types.map(namedType) : undefined;
      scope.set(id, objects.has(id) ? { root: id, type: namedType(type), union } : id);
    }
  }

  const numericFields = new Map<string, string>();
  // Fields read as numbers for want of a declaration.
  const undeclared = new Set<string>();
  // Checked last, since a more specific error may explain the same field.
  const numbers: (() => void)[] = [];
  function capture(value: Value, numeric?: string): Bound {
    if (value instanceof Nullable) throw new Error(notNumber);
    if (numeric && typeof value !== 'string') throw new Error('Expected a numeric value');
    if (typeof value !== 'string') return value;
    const id = 'local$$' + next++;
    const annotation = numeric ? '/** @type {' + numeric + '} */\n' : '';
    // A binary64 destination accepts every JavaScript number. Introducing an
    // extra conditional here obscures equalities on aliased vector updates.
    // The same holds for a boolean destination, which accepts no number.
    const expr =
      numeric && numeric !== 'float64' && numeric !== 'boolean' && guard
        ? '(' + guard + ') ? (' + value + ') : 0'
        : value;
    statements.push({ origin, text: annotation + 'const ' + id + ' = ' + expr + ';\n' });
    return id;
  }

  function reference(n: ts.Expression, env: Scope): Reference {
    const value = expression(n, env, 'body');
    if (typeof value === 'string' || value instanceof StringToken || value instanceof Nullable)
      throw new Error('Expected a named object receiver');
    return value;
  }

  // Evaluate actuals left-to-right before consulting any receiver defaults.
  function bind(
    target: ts.MethodDeclaration | ts.ConstructorDeclaration,
    receiver: Reference,
    args: readonly ts.Expression[],
    env: Scope,
  ) {
    if (args.length > target.parameters.length) throw new Error('Too many method arguments');
    const actuals = args.map((arg) =>
      arg.getText() === 'undefined' ? undefined : capture(expression(arg, env, 'body')),
    );
    // The syntactic constant is the value the callee observes at run time.
    const constants = args.map((arg) => matrix.constant(arg, env, true));
    const frame: Scope = new Map([['this', receiver]]);
    for (const [i, p] of target.parameters.entries()) {
      const id = p.name.getText(),
        type = ts.getJSDocType(p);
      if (!ts.isIdentifier(p.name) || p.dotDotDotToken || !type || frame.has(id))
        throw new Error('Expected simple typed method parameters');
      if (
        p.initializer &&
        !scalarDefault(p) &&
        !(ts.isMethodDeclaration(target) && stringDefault(p, methods.stringFields(receiver.type!) ?? new Set()))
      )
        throw new Error('Unsupported method parameter default');
      let arg = actuals[i];
      let constant = constants[i];
      if (arg === undefined) {
        const init =
          p.initializer ??
          (ts.isMethodDeclaration(target) && (type.kind === ts.SyntaxKind.NumberKeyword || jsdocNumericName(type))
            ? overloadDefault(target, id)
            : undefined);
        if (!init) throw new Error('Missing required method argument ' + id);
        arg = capture(expression(init, frame, 'body'));
        constant = matrix.constant(init, frame, true);
      }
      const numeric = jsdocNumericName(type);
      if (numeric) arg = capture(arg, numeric);
      if (typeof arg === 'string') matrix.fix(arg, constant);
      if (numeric) {
        frame.set(id, arg);
        continue;
      }
      const types = ts.isUnionTypeNode(type) ? type.types : [type];
      if (
        arg instanceof StringToken
          ? type.kind !== ts.SyntaxKind.StringKeyword
          : typeof arg === 'string'
            ? !['number', 'boolean', 'bigint'].includes(type.getText())
            : !types.every(namedType)
      )
        throw new Error('Incorrect method argument kind');
      frame.set(id, arg);
    }
    return frame;
  }

  const fresh = new Map<string, Set<string>>();
  function construct(n: ts.NewExpression, env: Scope) {
    const ctor = n.expression;
    const type =
      ts.isIdentifier(ctor) && !env.has(ctor.text)
        ? { file: n.getSourceFile(), name: ctor.text }
        : ctor.getText() === 'this.constructor'
          ? (env.get('this') as Reference).type
          : undefined;
    if (!type) throw new Error('Unresolved constructor dispatch');
    const cls = methods.resolve(type, ts.isIdentifier(ctor));
    const constructors = cls.members.filter(ts.isConstructorDeclaration);
    const target = constructors[0];
    if (
      cls.heritageClauses ||
      cls.members.some(
        (m) =>
          ts.isPropertyDeclaration(m) ||
          (m.name && !ts.isIdentifier(m.name) && m.name.getText().replaceAll(' ', '') !== '[Symbol.iterator]'),
      ) ||
      constructors.length !== 1 ||
      !target?.body ||
      ts.getJSDocTags(target).some((t) => t.tagName.text === 'requires') ||
      /[$\\]/.test(target.getText())
    )
      throw new Error('Expected a simple numeric constructor');
    const root = 'fresh$$' + next++;
    const ref = { root, type };
    const frame = bind(target, ref, n.arguments ?? [], env);
    const initialized = new Set<string>();
    fresh.set(root, initialized);
    roots.add(root);
    for (const other of roots) if (other !== root) aliases.exclude(aliases.identity(root, other));
    for (const stmt of target.body.statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression))
        throw new Error('Unsupported constructor statement');
      const { left, right, operatorToken } = stmt.expression;
      if (
        operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isPropertyAccessExpression(left) ||
        left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        !ts.isIdentifier(left.name) ||
        ['__proto__', 'constructor'].includes(left.name.text) ||
        cls.members.some((m) => m.name?.getText() === left.name.getText()) ||
        !ts.isIdentifier(right) ||
        !target.parameters.some(
          (p) =>
            p.name.getText() === right.text &&
            (ts.getJSDocType(p)?.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(ts.getJSDocType(p))),
        )
      )
        throw new Error('Expected numeric constructor field initialization');
      initialized.add(left.name.text);
      const field = methods.field(type, left.name.text);
      const value = scalar(frame.get(right.text)!);
      aliases.write(root, left.name.text, typeof field === 'string' ? scalar(capture(value, field)) : value);
      writes++;
    }
    checkInvariant(ref, 'created');
    return ref;
  }

  const domains = new Set<string>();
  const fieldDomain = (ref: Reference, key: string) => ref.type && literalUnion(methods.fieldTypeNode(ref.type, key));
  // Reference fields hold the object last stored, in program order. Stores are
  // unconditional, so a read needs no merge. A store through another name that
  // may be the same object leaves the field ambiguous.
  const stored: { root: string; key: string; value: Reference }[] = [];
  function storedReference(root: string, key: string) {
    for (const write of stored.toReversed()) {
      if (write.key !== key) continue;
      if (write.root === root) return write.value;
      roots.add(root);
      if (!fresh.has(root) && !fresh.has(write.root) && !aliases.separate(root, write.root))
        throw new Error('Ambiguous reference field ' + key + ' through a possible alias');
    }
  }
  function storeReference(self: Reference, key: string, value: Value, op: string) {
    const declared = self.type && methods.referenceField(self.type, key);
    if (!declared) throw new Error('Expected a field declared with an object @type to store a reference: ' + key);
    if (
      op !== '=' ||
      typeof value === 'string' ||
      value instanceof StringToken ||
      value instanceof Nullable ||
      value.width ||
      !value.type ||
      value.type.element ||
      scratch.owns(value.root) ||
      !methods.sameType(declared, value.type)
    )
      throw new Error('Expected a reference of the declared type ' + declared.name + ' for ' + key);
    if (guard) throw new Error('Conditional reference writes are unsupported');
    roots.add(self.root);
    stored.push({ root: self.root, key, value });
  }

  // The getter that answers a read of `key`, if the class of `ref` has one.
  function accessor(ref: Reference, key: string) {
    if (ref.array || ref.width) return;
    const types = ref.union ?? [ref.type];
    const getters = types.map((type) => methods.accessor(type, key));
    if (getters.length > 1 && getters.some(Boolean))
      throw new Error(key + ' is an accessor of one of the possible classes of ' + ref.root);
    return getters[0];
  }

  // Expand a getter in place of a stored field. The checks on its body leave
  // a pure expression over the receiver, so expanding it at every read gives
  // the value that the read gives, before or after any writes.
  const expanding = new Set<ts.GetAccessorDeclaration>();
  function expandGetter(getter: ts.GetAccessorDeclaration, ref: Reference, phase: Phase): Value {
    const name = (ref.type?.name ?? '') + '.' + getter.name.getText();
    const line = getter.body?.statements[0];
    if (
      getter.body?.statements.length !== 1 ||
      !line ||
      !ts.isReturnStatement(line) ||
      !line.expression ||
      callsFunction(line.expression) ||
      changesState(line.expression) ||
      /[$\\]/.test(getter.getText()) ||
      ts.getJSDocTags(getter).some((t) => ['requires', 'numeric'].includes(t.tagName.text))
    )
      throw new Error(
        'Getter ' + name + ' is not a single return of an expression over fields, so it cannot be expanded',
      );
    if (expanding.has(getter)) throw new Error('Getter ' + name + ' reads itself');
    methods.checkMember(getter.parent as ts.ClassDeclaration, getter);
    expanding.add(getter);
    const value = expression(line.expression, new Map([['this', ref]]), phase);
    expanding.delete(getter);
    return value;
  }

  function readField(ref: Reference, key: string, before: boolean): Value {
    if (ts.isMethodDeclaration(method) ? accessor(ref, key) : ref.root === 'this' && accessor(ref, key))
      throw new Error(
        ts.isMethodDeclaration(method)
          ? 'Accessor ' + (ref.type?.name ?? ref.root) + '.' + key + ' cannot be written or listed as a field'
          : 'Nested accessor reads and writes are unsupported',
      );
    // An accessor is an entry point without verified callees, so every step
    // of a path it reads must be plain data.
    if (!ts.isMethodDeclaration(method)) {
      const path = ref.root.replaceAll('$', '.') + '.' + key;
      if (ref.array) {
        if (key !== 'length') throw new Error('Expected only the length of array ' + ref.root.replaceAll('$', '.'));
        // The length of an ordinary array is a data property holding a uint32.
        numericFields.set(ref.root + '$length', 'uint32');
      } else if (ref.root === 'this') {
        // Checked above.
      } else if (ref.type && !ref.type.element && !ref.type.record) {
        // Another object may answer a read with its own accessor. Its class
        // must be known and must declare the field as data.
        if (!methods.dataField(ref.type, key))
          throw new Error(
            'Delegated read ' +
              path +
              ' needs ' +
              ref.type.name +
              ' to resolve to a class without a base class that declares ' +
              key +
              ' as a data field',
          );
        if (methods.field(ref.type, key) === 'boolean') throw new Error('Expected a numeric field ' + path);
      }
      // Without a fixed width only the length of an array field is known.
      if (
        ref.type &&
        !ref.type.element &&
        matrix.field(ref.root) !== key &&
        !arrays.has(ref.root + '$' + key) &&
        methods.arrayField(ref.type, key)
      )
        return { root: ref.root + '$' + key, array: true };
    }
    if (fresh.has(ref.root) && (!fresh.get(ref.root)!.has(key) || before))
      throw new Error('Expected an initialized fresh field');
    if (absent.has(key)) throw new Error('Cannot read an absent field as data');
    if (scratch.owns(ref.root)) return scratch.read(ref.root, key);
    if (ref.type?.element) {
      if (key !== 'length') throw new Error('Expected an object array length or index');
      return String(arrays.width(ref.root));
    }
    if (ref.width && key === 'length') return String(ref.width);
    if (ref.width && !/^\d+$/.test(key)) throw new Error('Unsupported matrix storage property');
    if (ref.type?.record && !ref.type.record.has(key)) throw new Error('Undeclared numeric record field ' + key);
    if (matrix.field(ref.root) === key || (ref.type && methods.numberArray(ref.type, key)))
      return matrix.storage(ref.root, key);
    // Resolve declared object members of the enclosing class lazily. This
    // keeps nested vectors distinct from their numeric coordinates.
    if (ref.type) {
      const type = methods.field(ref.type, key);
      if (typeof type === 'string') numericFields.set(ref.root + '$' + key, type);
      else if (type) {
        const current = before ? undefined : storedReference(ref.root, key);
        if (current) return current;
        const root = ref.root + '$' + key;

        const member = { root, type };
        remember(member);
        return member;
      }
    }
    const token = !!(ref.type && methods.stringFields(ref.type)?.has(key));
    // A declared nullable field is a tag, plus a number if it can hold one.
    const domain = ref.type && methods.nullable(ref.type, key);
    if (!token && !domain && !numericFields.has(ref.root + '$' + key)) {
      undeclared.add(ref.root + '$' + key);
      const [types, at] = [ref.union ?? [ref.type], origin];
      numbers.push(() => {
        origin = at;
        for (const type of types) methods.checkNumber(type, key);
      });
    }
    const kind = key + '$kind';
    if (
      (fields.has(key) && token !== tokens.has(key)) ||
      ((fields.has(key) || kinds.has(kind)) && !!domain !== kinds.has(kind))
    )
      throw new Error('Conflicting field types for ' + key);
    if (token) tokens.add(key);
    // A declared literal union holds on entry. Every write must preserve it.
    const union = token ? fieldDomain(ref, key) : undefined;
    const entry = ref.root + '$' + key;
    if (union && !domains.has(entry)) {
      domains.add(entry);
      requires.push({ origin: start, text: ' * @requires ' + oneOf(entry, union) + '\n' });
    }
    if (domain) kinds.add(kind);
    if (domain?.numeric) numericFields.set(ref.root + '$' + key, domain.numeric);
    if (!domain || domain.numeric) fields.add(key);
    roots.add(ref.root);
    for (const root of fresh.keys()) if (ref.root !== root) aliases.exclude(aliases.identity(root, ref.root));
    const read = (field: string) => (before ? ref.root + '$' + field : aliases.read(ref.root, field));
    if (domain) return new Nullable(read(kind), domain.numeric && read(key), domain);
    const value = read(key);
    return token ? new StringToken(value) : value;
  }

  function expression(n: ts.Expression, env: Scope, phase: Phase): Value {
    const expr = (x: ts.Expression): Value => expression(x, env, phase);
    const num = (x: ts.Expression) => scalar(expr(x));
    if (ts.isElementAccessExpression(n)) {
      accesses?.unsupported();
      const ref = expr(n.expression);
      if (typeof ref === 'string' || ref instanceof StringToken || ref instanceof Nullable)
        throw new Error('Expected matrix storage');
      if (ref.type?.element) {
        const arg = n.argumentExpression;
        const index = ts.isIdentifier(arg) ? env.get(arg.text) : ts.isNumericLiteral(arg) ? arg.text : undefined;
        if (typeof index !== 'string') throw new Error('Expected a known object array index');
        return arrays.read(ref.root, ref.type.element, index, !!n.questionDotToken);
      }
      return readField(ref, matrix.index(n, ref.width, env), phase === 'requires');
    }
    if (ts.isParenthesizedExpression(n)) return expr(n.expression);
    if (ts.isStringLiteralLike(n)) return new StringToken(literal(n.text));
    if (
      ts.isNumericLiteral(n) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.BigIntLiteral].includes(n.kind)
    )
      return n.getText();
    if (ts.isIdentifier(n) || n.kind === ts.SyntaxKind.ThisKeyword) {
      const value = env.get(n.getText());
      if (value === absentLocal) throw new Error('A null local is only supported in a guard');
      if (value !== undefined) return value;
      if (['Infinity', 'NaN'].includes(n.getText())) return n.getText();
      if (phase === 'body' && ts.isIdentifier(n)) {
        const constant = methods.numericImport(n);
        if (constant !== undefined) return constant;
        const ref = scratch.resolve(n, methods);
        if (ref) {
          accesses?.unsupported();
          return ref;
        }
      }
      throw new Error('Unknown method binding ' + n.getText());
    }
    if (ts.isPropertyAccessExpression(n) && !n.questionDotToken && ts.isIdentifier(n.name)) {
      if (n.expression.getText() === 'Math' && n.name.text === 'PI') return String(Math.PI);
      const base = expr(n.expression);
      if (typeof base === 'string' || base instanceof StringToken || base instanceof Nullable)
        throw new Error('Expected an object field');
      const getter = ts.isMethodDeclaration(method) && accessor(base, n.name.text);
      if (getter) return expandGetter(getter, base, phase);
      if (phase === 'body') accesses?.add(base.root, n.name.text, 'read');
      return readField(base, n.name.text, phase === 'requires');
    }
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.PlusToken && n.operand.getText() === 'Infinity')
      return 'Infinity';
    if (
      ts.isPrefixUnaryExpression(n) &&
      [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.ExclamationToken].includes(n.operator)
    )
      return '(' + ts.tokenToString(n.operator) + ' ' + num(n.operand) + ')';
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText();
      if (
        (n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
        op === ','
      )
        throw new Error('Expected a pure expression');
      // Isolated scalar fields are required numbers, even when the host
      // API also accepts objects with an omitted field.
      if (
        (op === '===' || op === '!==') &&
        n.right.getText() === 'undefined' &&
        ts.isPropertyAccessExpression(n.left) &&
        ts.isIdentifier(n.left.expression) &&
        typeof env.get(n.left.expression.text) === 'object' &&
        !(expr(n.left) instanceof Nullable)
      ) {
        num(n.left);
        return op === '!==' ? 'true' : 'false';
      }
      const call = hasMethodCall(n.right);
      const strict = op === '===' || op === '!==';
      const literal = (x: ts.Expression) => (strict ? nullLiteral(x, (id) => env.has(id)) : undefined);
      const a = literal(n.left) ?? (call ? capture(expr(n.left)) : expr(n.left));
      const previous = guard;
      const count = writes;
      const conditional = call && (op === '&&' || op === '||');
      if (conditional) guard = (previous ? previous + ' && ' : '') + (op === '||' ? '!' : '') + scalar(a);
      const b = literal(n.right) ?? expr(n.right);
      guard = previous;
      if (conditional && count !== writes) throw new Error('Conditional method writes are unsupported');
      if (a instanceof Nullable || b instanceof Nullable) {
        if (!strict) throw new Error(notNumber);
        return (op === '!==' ? '!' : '') + nullableEquals(a, b, n.getText());
      }
      if (a instanceof StringToken || b instanceof StringToken) {
        if (!(a instanceof StringToken && b instanceof StringToken && (op === '===' || op === '!==')))
          throw new Error('Strings support only strict equality with another string');
        return '(' + a.id + ' ' + op + ' ' + b.id + ')';
      }
      if (typeof a !== 'string' && typeof b !== 'string' && (op === '===' || op === '!==')) {
        if (a.root === b.root) return op === '===' ? 'true' : 'false';
        if (scratch.owns(a.root) || scratch.owns(b.root)) return op === '===' ? 'false' : 'true';
        comparesIdentity = true;
        roots.add(a.root);
        roots.add(b.root);
        return (op === '!==' ? '!' : '') + aliases.identity(a.root, b.root);
      }
      return '(' + scalar(a) + ' ' + op + ' ' + scalar(b) + ')';
    }
    if (
      phase === 'body' &&
      ts.isConditionalExpression(n) &&
      ts.findAncestor(n, ts.isMethodDeclaration) === method &&
      ts.isBinaryExpression(n.condition) &&
      n.condition.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
      n.condition.right.getText() === 'undefined' &&
      ts.isIdentifier(n.condition.left) &&
      method.parameters.some(
        (p) =>
          p.name.getText() === n.condition.getChildAt(0).getText() &&
          (ts.getJSDocType(p)?.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(ts.getJSDocType(p))),
      ) &&
      n.whenTrue.getText() === n.condition.left.text &&
      env.get(n.condition.left.text) === n.condition.left.text
    )
      return expr(n.whenTrue);
    if (phase === 'body' && ts.isNewExpression(n)) return construct(n, env);
    if (
      phase === 'body' &&
      ts.isConditionalExpression(n) &&
      (hasMethodCall(n.whenTrue) || hasMethodCall(n.whenFalse))
    ) {
      const test = scalar(capture(expr(n.condition)));
      const prior = guard;
      const select = (a: string, b: string) => scalar(capture('(' + test + ' ? ' + a + ' : ' + b + ')'));
      const [a, b] = aliases.branch(
        test,
        (take) => {
          guard = (prior ? '(' + prior + ') && ' : '') + (take ? test : '!' + test);
          const value = capture(expr(take ? n.whenTrue : n.whenFalse));
          guard = prior;
          return value;
        },
        select,
      );
      if (typeof a === 'string' && typeof b === 'string') return select(a, b);
      if (
        typeof a !== 'string' &&
        typeof b !== 'string' &&
        !(a instanceof StringToken) &&
        !(b instanceof StringToken) &&
        a.root === b.root
      )
        return a;
      throw new Error('Expected the same object identity on every return');
    }
    if (ts.isConditionalExpression(n) && !hasMethodCall(n.whenTrue) && !hasMethodCall(n.whenFalse))
      return '(' + num(n.condition) + ' ? ' + num(n.whenTrue) + ' : ' + num(n.whenFalse) + ')';
    if (ts.isCallExpression(n) && !n.questionDotToken) {
      const fn = n.expression;
      if (phase === 'ensures' && ts.isIdentifier(fn) && errorChecks.includes(fn.text) && !n.typeArguments) {
        return 'post$$' + fn.text + '(' + n.arguments.map(num).join(',') + ')';
      }
      if (
        phase !== 'body' &&
        ts.isIdentifier(fn) &&
        fn.text === 'implies' &&
        n.arguments.length === 2 &&
        !n.typeArguments &&
        !n.arguments.hasTrailingComma
      )
        return '(!(' + num(n.arguments[0]) + ') || (' + num(n.arguments[1]) + '))';
      if (phase === 'body' && ts.isIdentifier(fn) && !env.has(fn.text)) {
        const { fn: target, body } = methods.helper({ file: n.getSourceFile(), name: fn.text });
        if (++calls > 128 || target.parameters.length !== n.arguments.length) throw new Error('Invalid helper call');
        const frame: Scope = new Map();
        for (const [i, p] of target.parameters.entries()) {
          if (
            !ts.isIdentifier(p.name) ||
            p.initializer ||
            p.dotDotDotToken ||
            frame.has(p.name.text) ||
            (ts.getJSDocType(p)?.getText() !== 'number' && !jsdocNumericName(ts.getJSDocType(p)))
          )
            throw new Error('Expected simple numeric helper parameters');
          frame.set(p.name.text, capture(num(n.arguments[i]!), jsdocNumericName(ts.getJSDocType(p))));
        }
        for (const tag of ts.getJSDocTags(target))
          if (tag.tagName.text === 'requires') obligation(fn.text, scalar(expression(contract(tag), frame, 'callee')));
        const returned = scalar(expression(body, frame, 'body'));
        const numeric = jsdocNumericName(ts.getJSDocReturnType(target));
        return numeric ? capture(returned, numeric) : returned;
      }
      if (
        ts.isIdentifier(fn) &&
        fn.text === 'old' &&
        phase === 'ensures' &&
        n.arguments.length === 1 &&
        (ts.isPropertyAccessExpression(n.arguments[0]!) || ts.isElementAccessExpression(n.arguments[0]!))
      ) {
        const entry = expression(n.arguments[0]!, env, 'requires');
        if (entry instanceof StringToken || entry instanceof Nullable) return entry;
        // The entry value of a reference field is an object, compared by identity.
        if (typeof entry === 'object' && !entry.width && !entry.type?.element) return entry;
        return scalar(entry);
      }
      if (fn.getText() === 'Object.is' && n.arguments.length === 2 && !n.arguments.some(hasMethodCall)) {
        const [a, b] = n.arguments.map((x) => nullLiteral(x, (id) => env.has(id)) ?? expr(x));
        if (a instanceof Nullable || b instanceof Nullable) return nullableEquals(a, b, n.getText(), true);
        return 'Object.is(' + scalar(a!) + ',' + scalar(b!) + ')';
      }
      if (ts.isPropertyAccessExpression(fn) && !fn.questionDotToken && ts.isIdentifier(fn.name)) {
        if (['Math', 'Number', 'Object'].includes(fn.expression.getText())) {
          if (n.arguments.length > 1 && n.arguments.some(hasMethodCall))
            throw new Error('Expected simple intrinsic arguments');
          const call = fn.getText() + '(' + n.arguments.map(num).join(',') + ')';
          // Keep intrinsic domain obligations inside their execution path,
          // including calls captured by a local before the store merge.
          // Total extrema preserve their operand bounds without an extra
          // conditional. This matters when a clamp is the input of acos.
          return guard &&
            fn.expression.getText() === 'Math' &&
            !['min', 'max'].includes(fn.name.text) &&
            phase === 'body'
            ? '(' + guard + ' ? ' + call + ' : 0)'
            : call;
        }
        if (phase !== 'body') throw new Error('Method calls in contracts are unsupported');
        const receiver = reference(fn.expression, env);
        if (!receiver.type) throw new Error('Ambiguous method receiver type');
        const target = methods.method(receiver.type, fn.name.text);
        const frame = bind(target, receiver, n.arguments, env);
        if (++calls > 128 || active.has(target)) throw new Error('Recursive or excessive method expansion');
        for (const tag of ts.getJSDocTags(target)) {
          if (tag.tagName.text !== 'requires' || notificationTag(tag)) continue;
          const predicate = contract(tag);
          const field = ts.isParenthesizedExpression(predicate) && nullField(predicate.expression);
          if (field) {
            if (receiver.root !== 'this' || !absent.has(field))
              throw new Error('Missing null precondition on receiver');
            continue;
          }
          const check = scalar(expression(predicate, frame, 'callee'));
          obligation(receiver.type.name + '.' + fn.name.text, check);
        }
        return run(target, frame);
      }
    }
    throw new Error('Unsupported method expression: ' + n.getText());
  }

  function cell(left: ts.ElementAccessExpression, env: Scope) {
    const receiver = env.get('this') as Reference;
    const self = expression(left.expression, env, 'body');
    // An undeclared field without a width precondition reads as a plain number.
    if (typeof self === 'string' && ts.isPropertyAccessExpression(left.expression))
      throw new Error('Expected @requires ' + left.expression.getText() + '.length === N');
    if (typeof self === 'string' || self instanceof StringToken || self instanceof Nullable)
      throw new Error('Expected a named object receiver');
    accesses?.unsupported();
    const key = matrix.index(left, self.width, env);
    const storage = matrix.field(receiver.root) && matrix.storage(receiver.root).root;
    if (!matrix.isArray(self.root) && self.root !== storage)
      throw new Error('Only receiver matrix and numeric output array writes are supported');
    return { self, key };
  }

  // A field path names an entry object, independent of which formal or
  // local aliases it later. Check protected locations at the write itself,
  // even if the old value is restored before the method returns.
  function permissions(m: ts.MethodDeclaration, args: Scope) {
    const allowed = new Map<string, Set<string>>();
    const protectedFields: { root: string; key: string }[] = [];
    for (const tag of ts.getJSDocTags(m)) {
      const kind = tag.tagName.text;
      if (!['reads', 'writes', 'preserves'].includes(kind)) continue;
      if (allowed.has(kind) || typeof tag.comment !== 'string') throw new Error('Expected one ' + kind + ' list');
      const paths = new Set<string>();
      allowed.set(kind, paths);
      if (tag.comment.trim() === 'none') continue;
      for (const entry of tag.comment.split(',')) {
        const path = entry.trim();
        if (!/^\w+(?:\.\w+)+$/.test(path)) throw new Error('Expected a permission path');
        const [base, ...parts] = path.split('.');
        let obj: Value | undefined = args.get(base);
        const key = parts.pop()!;
        for (const part of parts) {
          if (!obj || typeof obj === 'string' || obj instanceof StringToken || obj instanceof Nullable)
            throw new Error('Expected a typed permission path');
          obj = readField(obj, part, false);
        }
        if (!obj || typeof obj === 'string' || obj instanceof StringToken || obj instanceof Nullable)
          throw new Error('Expected an object permission root');
        paths.add(obj.root + '$' + key);
        if (kind === 'preserves') {
          scalar(readField(obj, key, false));
          protectedFields.push({ root: obj.root, key });
        }
      }
    }
    return (root: string, key: string, kind: 'read' | 'write') => {
      const permitted = allowed.get(kind + 's');
      if (permitted && !permitted.has(root + '$' + key))
        throw new Error(
          'Undeclared ' + kind + ' of ' + root.replaceAll('$', '.') + '.' + key + ' in ' + m.name.getText(),
        );
      if (kind !== 'write') return;
      for (const live of protectedFields) {
        if (live.key !== key) continue;
        roots.add(root);
        obligation(
          'preservation of ' + live.root.replaceAll('$', '.') + '.' + key,
          '!' + aliases.identity(root, live.root),
        );
      }
    };
  }

  const live = new Map<string, Reference>();
  function remember(ref: Reference) {
    if (!ref.type || live.has(ref.root) || fresh.has(ref.root) || !methods.invariants(ref.type).length) return;
    if (live.size >= 32) throw new Error('Recursive or excessive type invariant expansion');
    live.set(ref.root, ref);
    checkInvariant(ref, 'entry');
  }
  function checkInvariant(ref: Reference, phase: 'entry' | 'created' | 'call' | 'exit') {
    if (!ref.type) return;
    for (const tag of methods.invariants(ref.type)) {
      const env: Scope = new Map([['this', ref]]);
      const check = scalar(expression(contract(tag), env, phase === 'entry' ? 'requires' : 'callee'));
      if (phase === 'entry') requires.push({ origin: start, text: ' * @requires ' + check + '\n' });
      else obligation(ref.type.name + ' invariant at ' + phase, check);
    }
  }
  function run(m: ts.MethodDeclaration, args: Scope): Value {
    const argumentsWithState = [...args.values()].filter(
      (v): v is Reference => typeof v !== 'string' && !(v instanceof StringToken),
    );
    if (m !== method) for (const arg of argumentsWithState) checkInvariant(arg, 'call');
    monitors.push(permissions(m, args));
    const out = inline(m, args);
    if (
      !accesses.complete &&
      ts.getJSDocTags(m).some((tag) => ['preserves', 'reads', 'writes'].includes(tag.tagName.text))
    )
      throw new Error('Field permissions require a complete effect summary');
    monitors.pop();
    if (m !== method) for (const arg of argumentsWithState) checkInvariant(arg, 'exit');
    const numeric = jsdocNumericName(ts.getJSDocReturnType(m));
    return numeric ? capture(out, numeric) : out;
  }

  function inline(m: ts.MethodDeclaration, args: Scope): Value {
    const notify = notification(m, active, (args.get('this') as Reference).root);
    if (usage) {
      const deps = (usage.dependencies ??= new Map());
      const effects = deps.get(name) ?? [];
      for (const tag of ts.getJSDocTags(m))
        if (['reads', 'writes', 'preserves'].includes(tag.tagName.text) || notificationTag(tag))
          effects.push(tag.getText());
      if (effects.length) deps.set(name, effects);
    }
    active.add(m);
    const env = new Map(args);
    const body = m.body!.statements;
    const selection = componentSwitch(m);
    if (selection) {
      const self = env.get('this') as Reference;
      if (scratch.owns(self.root)) throw new Error('Scratch switches are unsupported');
      const index = scalar(env.get(selection.index)!);
      const matches = selection.arms.map((arm) => '(' + index + ' === ' + arm.label + ')');
      if (m === method) origin = body[0]!.getStart();
      obligation('switch (unreachable default)', matches.join(' || '));
      let selected = '0';
      for (const [i, arm] of selection.arms.entries()) {
        accesses?.add(self.root, arm.field, selection.read ? 'read' : 'write');
        const previous = scalar(readField(self, arm.field, false));
        if (arm.value !== undefined) {
          const value = scalar(env.get(arm.value)!);
          aliases.write(
            self.root,
            arm.field,
            scalar(
              capture(matches[i] + ' ? ' + value + ' : ' + previous, numericFields.get(self.root + '$' + arm.field)),
            ),
          );
          writes++;
        } else selected = '(' + matches[i] + ' ? ' + previous + ' : ' + selected + ')';
      }
      active.delete(m);
      return selection.read ? selected : self;
    }
    const value = sequence(m, env, body, notify);
    active.delete(m);
    return value;
  }

  function sequence(
    m: ts.MethodDeclaration | Accessor,
    env: Scope,
    body: readonly ts.Statement[],
    notify: ReturnType<typeof notification>,
    fragment = false,
    temporaries = new Map<string, string | undefined>(),
  ): Value {
    const last = body.at(-1);
    const exit = last && ts.isReturnStatement(last) ? last.expression : undefined;
    if (!fragment && !exit) throw new Error('Expected a final method return');
    const callerGuard = guard;
    const absentLocals = new Set<string>();
    const entryReceiver = (env.get('this') as Reference).root === 'this';
    const initialWrites = writes;
    let rejected: string | undefined;
    for (const stmt of fragment ? body : body.slice(0, -1)) {
      if (m === method) origin = stmt.getStart();
      // A leading rejection gate short-circuits the remainder of a
      // read-only predicate, including its method preconditions.
      if (
        !fragment &&
        stmt === body[0] &&
        ts.isIfStatement(stmt) &&
        !stmt.elseStatement &&
        ts.isReturnStatement(stmt.thenStatement) &&
        stmt.thenStatement.expression?.kind === ts.SyntaxKind.FalseKeyword
      ) {
        rejected = scalar(capture(expression(stmt.expression, env, 'body')));
        guard = (callerGuard ? '(' + callerGuard + ') && ' : '') + '!' + rejected;
        continue;
      }
      if (ts.isForStatement(stmt)) {
        if (rejected) throw new Error('Unsupported search after early return');
        const loop = unrollLoop(stmt, (target) => {
          if (
            !ts.isPropertyAccessExpression(target) ||
            target.expression.kind !== ts.SyntaxKind.ThisKeyword ||
            target.questionDotToken
          )
            throw new Error('Expected a fixed loop bound or bounded receiver field');
          const limit = scalar(expression(target, env, 'body'));
          const count = scanBounds.get(limit);
          if (count === undefined) throw new Error('Expected an explicit upper bound for ' + target.getText());
          return { count, limit };
        });
        const { index, count } = loop;
        if (env.has(index) || temporaries.has(index)) throw new Error('Expected a fresh loop counter');
        if (loop.call) {
          for (let i = 0; i < count; i++) expression(loop.call, new Map(env).set(index, String(i)), 'body');
          continue;
        }
        if (loop.copy) {
          for (let i = 0; i < count; i++) {
            const iteration = new Map(env).set(index, String(i));
            const { self, key } = cell(loop.copy.left, iteration);
            scalar(readField(self, key, false));
            const value = scalar(expression(loop.copy.right, iteration, 'body'));
            aliases.write(self.root, key, scalar(capture(value)));
            writes++;
          }
          continue;
        }
        if (
          fragment ||
          stmt !== body.at(-2) ||
          exit?.kind !== (loop.some ? ts.SyntaxKind.FalseKeyword : ts.SyntaxKind.TrueKeyword)
        )
          throw new Error('Expected a final search loop followed by the opposite Boolean');
        const { locals, predicate } = loop;
        const prior = guard;
        const loopWrites = writes;
        let passed = 'true';
        for (let i = 0; i < count; i++) {
          // Calls in a later iteration are reachable only if all previous
          // tests passed. Keep earlier predicates in scalar snapshots.
          const enabled = loop.limit ? '(' + i + ' < ' + loop.limit + ')' : 'true';
          guard = (prior ? '(' + prior + ') && ' : '') + passed + ' && ' + enabled;
          const iteration = new Map(env).set(index, String(i));
          for (const local of locals) {
            if (
              !ts.isIdentifier(local.name) ||
              !local.initializer ||
              iteration.has(local.name.text) ||
              temporaries.has(local.name.text)
            )
              throw new Error('Expected a fresh initialized loop constant');
            iteration.set(
              local.name.text,
              capture(expression(local.initializer, iteration, 'body'), jsdocNumericName(ts.getJSDocType(local))),
            );
          }
          const failed = scalar(expression(predicate, iteration, 'body'));
          if (writes !== loopWrites) throw new Error('Loop body must be read-only');
          passed = scalar(capture(passed + ' && !(' + enabled + ' && (' + failed + '))'));
        }
        guard = prior;
        return loop.some ? '!' + passed : passed;
      }
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Let) {
        for (const d of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || env.has(d.name.text) || temporaries.has(d.name.text))
            throw new Error('Expected a fresh temporary');
          if (d.initializer)
            env.set(d.name.text, capture(expression(d.initializer, env, 'body'), jsdocNumericName(ts.getJSDocType(d))));
          temporaries.set(d.name.text, jsdocNumericName(ts.getJSDocType(d)));
        }
        continue;
      }
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
        for (const d of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || env.has(d.name.text) || temporaries.has(d.name.text))
            throw new Error('Expected a fresh initialized const');
          const init = d.initializer;
          if (
            entryReceiver &&
            ts.isPropertyAccessExpression(init) &&
            !init.questionDotToken &&
            init.expression.kind === ts.SyntaxKind.ThisKeyword &&
            ts.isIdentifier(init.name) &&
            absent.has(init.name.text)
          ) {
            absentLocals.add(d.name.text);
            env.set(d.name.text, absentLocal);
            continue;
          }
          env.set(d.name.text, capture(expression(d.initializer, env, 'body'), jsdocNumericName(ts.getJSDocType(d))));
        }
        continue;
      }
      // A required numeric argument cannot be undefined. Accept only a
      // leading defaulting guard, before any reassignment or local binding.
      if (
        !fragment &&
        stmt === body[0] &&
        ts.isIfStatement(stmt) &&
        !stmt.elseStatement &&
        ts.isBinaryExpression(stmt.expression) &&
        stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        stmt.expression.right.getText() === 'undefined' &&
        m.parameters.some(
          (p) =>
            p.name.getText() === stmt.expression.getChildAt(0).getText() &&
            (ts.getJSDocType(p)?.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(ts.getJSDocType(p))),
        )
      )
        continue;
      if (ts.isIfStatement(stmt)) {
        if (entryReceiver && absentGuard(stmt, absent, absentLocals)) {
          if (stmt.elseStatement && temporaries.size)
            throw new Error('Cannot merge mutable locals across a null guard');
          if (stmt.elseStatement) sequence(m, new Map(env), branchStatements(stmt.elseStatement), notify, true);
          continue;
        }
        if (rejected || [...temporaries.keys()].some((id) => !env.has(id)))
          throw new Error('Unsupported control flow across an uninitialized temporary or rejection gate');
        const yes = branchStatements(stmt.thenStatement);
        let no = branchStatements(stmt.elseStatement);
        const returns = yes.length > 0 && ts.isReturnStatement(yes[yes.length - 1]!);
        if (returns && !stmt.elseStatement && !fragment) no = body.slice(body.indexOf(stmt) + 1);
        const noReturns = no.length > 0 && ts.isReturnStatement(no[no.length - 1]!);
        if (returns !== noReturns || (returns && fragment)) throw new Error('Expected matching branch exits');
        const value = scalar(expression(stmt.expression, env, 'body'));
        const test = /^!alias\$[\w$]+$/.test(value) ? value : scalar(capture(value));
        const prior = guard;
        const select = (a: string, b: string) => scalar(capture('(' + test + ' ? ' + a + ' : ' + b + ')'));
        const yesScope = new Map(env),
          noScope = new Map(env);
        const [a, b] = aliases.branch(
          test,
          (take) => {
            guard = (prior ? '(' + prior + ') && ' : '') + (take ? test : '!(' + test + ')');
            const out = sequence(m, take ? yesScope : noScope, take ? yes : no, notify, !returns, new Map(temporaries));
            guard = prior;
            return out;
          },
          select,
        );
        if (returns) {
          if (typeof a === 'string' && typeof b === 'string') return select(a, b);
          if (a instanceof StringToken && b instanceof StringToken) return new StringToken(select(a.id, b.id));
          if (a instanceof StringToken || b instanceof StringToken)
            throw new Error('Expected a string on every return');
          if (a instanceof Nullable || b instanceof Nullable) throw new Error(notNumber);
          if (typeof a !== 'string' && typeof b !== 'string' && a.root === b.root) return a;
          throw new Error('Expected the same object identity on every return');
        }
        for (const id of temporaries.keys()) {
          const left = scalar(yesScope.get(id)!),
            right = scalar(noScope.get(id)!);
          if (left !== right) env.set(id, select(left, right));
        }
        continue;
      }
      if (!ts.isExpressionStatement(stmt)) throw new Error('Expected a straight-line method body');
      if (ts.isCallExpression(stmt.expression)) {
        if (notify && ts.isMethodDeclaration(m) && isNotification(m, stmt, notify.name)) {
          if (notify.field) {
            // An installed replacement can produce any numeric value. Write
            // through the alias store so snapshots and all paths see it.
            scalar(readField(input, notify.field, false));
            const callbackValue = 'callback$$' + next++;
            params.set(callbackValue, 'number');
            accesses?.add('this', notify.field, 'write');
            const numeric = numericFields.get('this$' + notify.field);
            aliases.write('this', notify.field, numeric ? scalar(capture(callbackValue, numeric)) : callbackValue);
            writes++;
          }
          continue;
        }
        expression(stmt.expression, env, 'body');
        continue;
      }
      // A statement-form `this.count++` discards its value: it is `this.count += 1`.
      // Only accessors use it so far. Methods keep rejecting it.
      const step = stmt.expression;
      const assign = ts.isBinaryExpression(step) ? step : undefined;
      const update =
        !ts.isMethodDeclaration(m) &&
        (ts.isPostfixUnaryExpression(step) || ts.isPrefixUnaryExpression(step)) &&
        (step.operator === ts.SyntaxKind.PlusPlusToken || step.operator === ts.SyntaxKind.MinusMinusToken)
          ? step
          : undefined;
      const left = assign?.left ?? update?.operand;
      if (!left) throw new Error('Expected a field assignment');
      const right = assign?.right;
      const op = assign?.operatorToken.getText() ?? (update!.operator === ts.SyntaxKind.PlusPlusToken ? '+=' : '-=');
      // Capture one RHS once and store it right-to-left through stable
      // receiver members. Only direct numeric fields of typed members.
      if (
        op === '=' &&
        ts.isPropertyAccessExpression(left) &&
        ts.isPropertyAccessExpression(left.expression) &&
        (left.expression.expression.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(left.expression.expression))
      ) {
        let node: ts.Expression = stmt.expression;
        const targets: { root: string; key: string }[] = [];
        while (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const dest = node.left;
          if (
            !ts.isPropertyAccessExpression(dest) ||
            dest.questionDotToken ||
            !ts.isIdentifier(dest.name) ||
            !ts.isPropertyAccessExpression(dest.expression) ||
            (dest.expression.expression.kind !== ts.SyntaxKind.ThisKeyword &&
              !ts.isIdentifier(dest.expression.expression))
          )
            throw new Error('Expected nested receiver fields');
          const base = reference(dest.expression, env);
          if (!base.type || base.type.element) throw new Error('Expected a typed receiver member');
          scalar(readField(base, dest.name.text, false));
          accesses?.add(base.root, dest.name.text, 'write');
          targets.push({ root: base.root, key: dest.name.text });
          node = node.right;
        }
        const value = scalar(capture(scalar(expression(node, env, 'body'))));
        for (const target of targets.toReversed()) {
          const numeric = numericFields.get(target.root + '$' + target.key);
          aliases.write(target.root, target.key, numeric ? scalar(capture(value, numeric)) : value);
        }
        writes += targets.length;
        continue;
      }
      if (right && ts.isIdentifier(left) && temporaries.has(left.text) && op === '=') {
        env.set(left.text, capture(expression(right, env, 'body'), temporaries.get(left.text)));
        continue;
      }
      if (!['=', '+=', '-=', '*=', '/='].includes(op)) throw new Error('Unsupported assignment operator');
      const receiver = env.get('this') as Reference;
      let self = receiver,
        key: string;
      if (ts.isElementAccessExpression(left)) {
        ({ self, key } = cell(left, env));
      } else if (
        ts.isPropertyAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        !left.questionDotToken &&
        ts.isIdentifier(left.name)
      )
        key = left.name.text;
      else if (
        ts.isPropertyAccessExpression(left) &&
        ts.isIdentifier(left.expression) &&
        !left.questionDotToken &&
        ts.isIdentifier(left.name) &&
        ts.getJSDocTags(method).some((t) => t.tagName.text === 'preserves' || t.tagName.text === 'writes')
      ) {
        self = reference(left.expression, env);
        key = left.name.text;
        if (!self.type || self.type.element || scratch.owns(self.root) || ['__proto__', 'constructor'].includes(key))
          throw new Error('Expected a typed numeric output field');
      } else throw new Error('Expected a direct numeric assignment to this.field');
      // Compound assignments read their left operand before evaluating
      // the right operand. Reads already refer to immutable snapshots.
      if (self.root === 'this' && absent.has(key) && op === '=' && right?.kind === ts.SyntaxKind.NullKeyword) {
        accesses?.add(self.root, key, 'write');
        writes++;
        continue;
      }
      accesses?.add(self.root, key, 'write');
      if (op !== '=') accesses?.add(self.root, key, 'read');
      const temporary = scratch.owns(self.root);
      if (temporary && accessor(self, key)) throw new Error('Cannot write accessor ' + key + ' of a scratch object');
      const field = temporary && op === '=' ? '' : readField(self, key, false);
      const cleared = right && nullLiteral(right, (id) => env.has(id));
      if (field instanceof Nullable) {
        // The tag and the number are separate locations of one field.
        const domain = field.domain!;
        if (op !== '=') scalar(field);
        if (cleared) {
          if (!(cleared.kind === '0n' ? domain.null : domain.undefined))
            throw new Error(left.getText() + ' is not declared to hold ' + right.getText() + ': add it to the @type');
        } else if (!domain.numeric)
          throw new Error('Expected null or undefined for the nullable object field ' + left.getText());
        else aliases.write(self.root, key, scalar(capture(scalar(expression(right!, env, 'body')), domain.numeric)));
        aliases.write(self.root, key + '$kind', cleared?.kind ?? '2n');
        writes++;
        continue;
      }
      if (cleared)
        throw new Error(
          'Cannot assign ' +
            right.getText() +
            ' to ' +
            left.getText() +
            ': undeclared fields are numbers. Declare a nullable field with a type such as @type {number|null}',
        );
      const nextValue = right ? expression(right, env, 'body') : '1';
      if (field instanceof StringToken) {
        if (op !== '=' || !(nextValue instanceof StringToken)) throw new Error('Expected a string assignment');
        const stored = scalar(capture(nextValue.id));
        const domain = fieldDomain(self, key);
        if (domain)
          obligation('the declared values of ' + self.root.replaceAll('$', '.') + '.' + key, oneOf(stored, domain));
        aliases.write(self.root, key, stored);
        writes++;
        continue;
      }
      if (!temporary && [field, nextValue].some((v) => typeof v !== 'string' && !(v instanceof StringToken))) {
        storeReference(self, key, nextValue, op);
        writes++;
        continue;
      }
      const previous = scalar(field);
      if (nextValue instanceof StringToken)
        throw new Error(
          'Expected a numeric value for ' +
            left.getText() +
            '. Undeclared fields are numbers: declare a string field with @type {string}',
        );
      const value = scalar(nextValue);
      const rhs = op === '=' ? value : previous + ' ' + op[0] + ' (' + value + ')';
      if (temporary) {
        scratch.write(self.root, key, scalar(capture(rhs)), guard);
        continue;
      }
      aliases.write(self.root, key, scalar(capture(rhs, numericFields.get(self.root + '$' + key))));
      writes++;
    }
    if (fragment) return env.get('this')!;
    if (m === method) origin = last!.getStart();
    const result = expression(exit!, env, 'body');
    if (rejected) {
      guard = callerGuard;
      if (writes !== initialWrites) throw new Error('Early return requires a read-only method');
      return '(!' + rejected + ' && (' + scalar(result) + '))';
    }
    return result;
  }

  try {
    for (const obj of scope.values()) if (typeof obj !== 'string' && !(obj instanceof StringToken)) remember(obj);
    const isStorage = (owner: string, field: string) => {
      const ref = scope.get(owner);
      if (typeof ref !== 'object' || ref instanceof StringToken) return false;
      // Storage is any field not declared as something other than Array<number>.
      const type = ref.type && methods.fieldTypeNode(ref.type, field);
      if (type && !isNumberArray(type)) return false;
      methods.checkContainer(ref.type, field, 'Array');
      return true;
    };
    // Resolve widths first so that cell constraints can precede shape declarations.
    const predicates = new Map<ts.JSDocTag, ts.Expression>();
    for (const tag of tags) {
      origin = tag.getStart();
      if (tag.tagName.text === 'requires') {
        if (notificationTag(tag)) continue;
        const predicate = contract(tag);
        const field = ts.isParenthesizedExpression(predicate) && nullField(predicate.expression);
        if (field) {
          if (
            !ts.isMethodDeclaration(method) ||
            !ts.isClassDeclaration(method.parent) ||
            methods.stringFields(input.type)?.has(field) ||
            methods.field(input.type, field) ||
            methods.accessor(input.type, field)
          )
            throw new Error('Expected an ordinary untyped null field');
          accesses?.unsupported();
          absent.add(field);
          continue;
        }
        if (!matrix.declare(predicate, objects, isStorage)) arrays.declare(predicate, objects);
        predicates.set(tag, predicate);
      } else if (tag.tagName.text !== 'ensures' && tag.tagName.text !== 'snapshot')
        throw new Error('Unsupported method contract');
    }
    for (const id of objects) if (matrix.isArray(id)) scope.set(id, matrix.storage(id));
    for (const [tag, predicate] of predicates) {
      origin = tag.getStart();
      const check = scalar(expression(predicate, scope, 'requires'));
      let clause = predicate;
      while (ts.isParenthesizedExpression(clause)) clause = clause.expression;
      if (
        ts.isBinaryExpression(clause) &&
        clause.operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken &&
        ts.isPropertyAccessExpression(clause.left) &&
        ts.isNumericLiteral(clause.right)
      )
        scanBounds.set(scalar(expression(clause.left, scope, 'requires')), Number(clause.right.text));
      if (/^!alias\$[\w$]+$/.test(check)) aliases.exclude(check.slice(1));
      requires.push({ origin, text: ' * @requires ' + check + '\n' });
    }
    // Snapshots only name scalar entry expressions. They are not available
    // to executable code, and they do not introduce assumptions.
    const postScope = new Map(scope);
    for (const tag of tags) {
      if (tag.tagName.text !== 'snapshot') continue;
      origin = tag.getStart();
      const parsed = contract(tag);
      const def = ts.isParenthesizedExpression(parsed) ? parsed.expression : parsed;
      if (
        !ts.isBinaryExpression(def) ||
        def.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isIdentifier(def.left) ||
        postScope.has(def.left.text) ||
        /^(result|old|Math|Object|Number|NaN|Infinity|undefined)$/.test(def.left.text)
      )
        throw new Error('Expected a fresh snapshot name and scalar expression');
      const entry = expression(def.right, postScope, 'requires');
      postScope.set(def.left.text, entry instanceof StringToken ? entry : capture(scalar(entry)));
    }
    const voidEntry =
      ts.isMethodDeclaration(method) && ts.getJSDocReturnType(method)?.kind === ts.SyntaxKind.VoidKeyword;
    if (
      voidEntry &&
      !method.body!.statements.every(
        (s) =>
          ts.isExpressionStatement(s) &&
          ts.isBinaryExpression(s.expression) &&
          s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken,
      )
    )
      throw new Error('Void entry points require straight-line assignments');
    if (voidEntry && ts.isMethodDeclaration(method)) monitors.push(permissions(method, scope));
    const result = capture(
      ts.isMethodDeclaration(method) && !voidEntry
        ? run(method, scope)
        : sequence(
            method,
            new Map(scope),
            method.body!.statements,
            undefined,
            voidEntry || ts.isSetAccessorDeclaration(method),
          ),
      ts.isGetAccessorDeclaration(method) ? jsdocNumericName(ts.getJSDocReturnType(method)) : undefined,
    );
    // A string result needs a string result type, and a declared union must hold.
    const declared = ts.isSetAccessorDeclaration(method) ? undefined : ts.getJSDocReturnType(method);
    if (result instanceof StringToken ? declared && !isStringType(declared) : isStringType(declared))
      throw new Error('Expected a result of the declared type ' + declared!.getText());
    if (result instanceof StringToken) {
      const domain = literalUnion(declared);
      if (domain) obligation('the declared result type', oneOf(result.id, domain));
    } else {
      if (typeof result !== 'string' && scratch.owns(result.root)) throw new Error('Cannot return a scratch object');
      // A read-only method may return an object held in a field, never an input.
      if (
        !writes &&
        typeof result !== 'string' &&
        (objects.has(result.root) || result.width || result.array || result.type?.element)
      )
        throw new Error('Read-only methods must return a scalar or a field reference');
    }
    if (!voidEntry && !ts.isSetAccessorDeclaration(method)) postScope.set('result', result);
    for (const tag of tags) {
      if (tag.tagName.text !== 'ensures') continue;
      origin = tag.getStart();
      statements.push({
        origin,
        postcondition: true,
        text: 'post$$assert(' + scalar(expression(contract(tag), postScope, 'ensures')) + ');\n',
      });
    }
    for (const ref of live.values()) checkInvariant(ref, 'exit');
    for (const tag of tags) {
      const key = notificationTag(tag);
      if (key && fields.has(key.name)) throw new Error('Notification cannot also be a numeric field');
    }
    for (const check of numbers) check();
  } catch (e) {
    return error(origin, (e as Error).message);
  }
  if (!statements.some((p) => p.postcondition)) return error(start, 'Expected a method postcondition');
  const booleans = new Set<string>();
  for (const [id, type] of numericFields) if (type === 'boolean') booleans.add(id.slice(id.lastIndexOf('$') + 1));
  for (const obj of roots)
    for (const field of fields) {
      const id = obj + '$' + field;
      if (tokens.has(field)) stringInputs.add(id);
      // An object whose field is never read matters only as an alias of one
      // whose field is, so it takes the same type.
      const unread = booleans.has(field) && !undeclared.has(id) ? 'boolean' : 'number';
      params.set(id, tokens.has(field) ? 'bigint' : (numericFields.get(id) ?? unread));
    }
  for (const obj of roots) for (const kind of kinds) params.set(obj + '$' + kind, 'bigint');
  if (usage) accesses?.save(usage, name);
  if (stringInputs.size)
    for (const piece of statements) {
      piece.stringInputs = stringInputs;
      piece.literals = literals;
    }
  // A read-only scan without identity comparisons admits every input as
  // distinct. Avoid cubic alias constraints for long arrays of objects.
  const assumptions: string[] = [];
  if (writes || comparesIdentity) {
    for (const root of fresh.keys())
      for (const other of roots) if (root !== other) assumptions.push('!' + aliases.identity(root, other));
    for (const id of aliases.params()) params.set(id, 'boolean');
    // Like string tokens, aliased booleans agree by strict equality.
    const exact = new Set([...tokens, ...booleans, ...kinds]);
    assumptions.push(...aliases.constraints([...fields, ...kinds], exact), ...matrix.constraints(roots, aliases));
  }
  const header = [
    '/**',
    ...Array.from(params, ([id, t]) => ' * @param {' + t + '} ' + id),
    ...assumptions.map((a) => ' * @requires ' + a),
  ];
  if (!assumptions.length && !requires.length) header.push(' * @requires true');
  return [
    { origin: start, text: header.join('\n') + '\n' },
    ...requires,
    { origin: start, text: ' */\nfunction ' + name + '(' + [...params.keys()].join(',') + ') {\n' },
    ...statements,
    { origin: method.body!.end - 1, text: '}\n' },
  ];
}
