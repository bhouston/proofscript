import { lowerMethod, type LoweredMethod } from './method-lowering.js';
import type { MethodSources } from './method-source.js';
import { checkNumericBindings, jsdocNumericName, lostType } from './jsdoc-numeric.js';
import { sequenceClass, sequenceMethod } from './sequence.js';
import { checkPermissions, type Permissions, FieldUsage, type MethodFields } from './field-access.js';
import { arrayReduction } from './array-reductions.js';
import { boundedIntegers } from './bounded-integers.js';
import { guardedArraySource } from './array-stability.js';
import { rangeListSource } from './range-list.js';
import { accessorParameters } from './accessors.js';
import { stringDefault, isStringType, literalUnion } from './string-tokens.js';
import ts from 'typescript';
import { stridedStore } from './strided-store.js';
import { bufferSource } from './buffers.js';
import {
  rejectNumericProjection,
  Methods,
  scalarDefault,
  hasMethodCall,
  stable,
  namedType,
  type ClassRef,
} from './methods.js';
import { contractCalls, mayWrite, moduleWrites } from './module-writes.js';
import { mutationSource, type Piece } from './mutation.js';
import { failed, type Diagnostic, type ProofDiagnostic } from './ir.js';
import { constArrow, type CheckedFunction } from './module-scope.js';
import type { Parsed } from './syntax.js';
import { findJsx, jsxUnsupported, Unsupported } from './unsupported.js';
import { errorChecks } from './error-budget.js';

type ErrorAt = (offset: number, message: string) => Diagnostic;

// In isolated mode a method is checked as a pure function of the numeric
// fields it reads. Encode paths with $ so even nested reads retain their
// exact source width. Only simple paths are accepted.
function readsCell(node: ts.Node): boolean {
  return ts.isElementAccessExpression(node) || !!ts.forEachChild(node, readsCell);
}

// An assignment to a property, such as `this.count += step`, needs the mutation
// model. The pure projection only reads fields.
function writesField(node: ts.Node): boolean {
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
    ts.isPropertyAccessExpression(node.left)
  )
    return true;
  return !!ts.forEachChild(node, writesField);
}

function isStridedLayout(tag: ts.JSDocTag) {
  return (
    tag.tagName.text === 'requires' && typeof tag.comment === 'string' && tag.comment.startsWith('stridedFloat64(')
  );
}

// The container that each argument of a layout contract must be.
const layouts = new Map<string, readonly ('Array' | 'Float64Array' | 'typed')[]>([
  ['float64View', ['Float64Array']],
  ['disjointFloat64', ['Float64Array', 'Float64Array']],
  ['stridedFloat64', ['Float64Array']],
  ['sharedFloat64', ['Float64Array', 'Float64Array']],
  ['unchangedRange', ['Float64Array']],
  ['typedView', ['typed']],
  ['denseArray', ['Array']],
  ['writableRanges', ['Array']],
]);

// Specialised projections read fields by their spelling. Every path in the
// contracts and the body must therefore name plain data. Buffer methods may
// also read a getter in the body, which they resolve to a declared view.
function checkPaths(
  method: ts.FunctionLikeDeclaration,
  owner: ClassRef,
  tags: readonly ts.JSDocTag[],
  methods: Methods,
  getters = false,
) {
  type Path = { root: string; type?: ClassRef; keys: string[] };
  const paths = new Map<string, Path>([['this', { root: 'this', type: owner, keys: [] }]]);
  // A layout contract states that these paths hold a container, whose length is data.
  const views = new Set<string>();
  const spell = (path: Path) => [path.root, ...path.keys].join('.');
  for (const param of method.parameters)
    paths.set(param.name.getText(), {
      root: param.name.getText(),
      type: namedType(ts.getJSDocType(param)),
      keys: [],
    });
  function resolve(node: ts.Expression): Path | undefined {
    if (ts.isParenthesizedExpression(node)) return resolve(node.expression);
    if (!ts.isPropertyAccessExpression(node)) return paths.get(node.getText());
    const base = resolve(node.expression);
    return base && { ...base, keys: [...base.keys, node.name.text] };
  }
  function visit(node: ts.Node, strict: boolean): void {
    if (strict && ts.isCallExpression(node))
      for (const [i, expected] of (layouts.get(node.expression.getText()) ?? []).entries()) {
        const path = node.arguments[i] && resolve(node.arguments[i]);
        const key = path?.keys.at(-1);
        if (path) views.add(spell(path));
        if (path && key) methods.checkContainer(methods.holder(path.type, path.keys.slice(0, -1)), key, expected);
      }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const path = resolve(node.initializer);
      if (path && ts.isIdentifier(node.name)) paths.set(node.name.text, path);
    }
    const path = ts.isPropertyAccessExpression(node) ? resolve(node) : undefined;
    if (path) {
      const called = ts.isCallExpression(node.parent) && node.parent.expression === node;
      // The projections give these methods their standard meaning.
      const name = path.keys.at(-1)!;
      if (
        called &&
        ['push', 'shift', 'slice', 'subarray'].includes(name) &&
        mayWrite(moduleWrites(owner.file).properties, name)
      )
        throw new Error('The array method ' + name + ' may be replaced in this file');
      const keys = called ? path.keys.slice(0, -1) : path.keys;
      const sized = keys.at(-1) === 'length' && views.has(spell({ ...path, keys: keys.slice(0, -1) }));
      methods.plain(path.type, keys, strict, sized);
    } else ts.forEachChild(node, (child) => visit(child, strict));
  }
  for (const tag of tags)
    if (typeof tag.comment === 'string')
      visit(ts.createSourceFile('contract.js', tag.comment, ts.ScriptTarget.ES2022, true), true);
  if (method.body) visit(method.body, !getters);
}

function methodSource(
  method: ts.MethodDeclaration,
  owner: string,
  tags: readonly ts.JSDocTag[],
  error: ErrorAt,
  methods: Methods,
  float64: boolean,
  usage?: MethodFields,
) {
  const source = method.getSourceFile();
  const body = method.body!;
  const start = tags[0]!.parent.getStart();
  const raw = source.text.slice(start, body.end);
  if (!ts.isIdentifier(method.name) || method.modifiers?.length || method.asteriskToken || /[$\\]/.test(raw + owner))
    return error(method.getStart(), 'Expected a simple instance method without $ or escapes');
  const name = owner + '$' + method.name.text;
  const plain = (getters = false) => checkPaths(method, { file: source, name: owner }, tags, methods, getters);
  if (ts.getJSDocTags(method).some((tag) => tag.tagName.text === 'numeric'))
    return error(method.getStart(), 'Use the numeric mode option for isolated methods');
  if (tags.some(isStridedLayout)) {
    if (!float64) return error(method.getStart(), 'Strided stores require float64 mode');
    if (ts.getJSDocTags(method).some((tag) => tag.tagName.text === 'preserves'))
      return error(method.getStart(), 'Strided stores do not support @preserves');
    rejectNumericProjection(method, { allowParams: true, allowFloat64: true });
    if (jsdocNumericName(ts.getJSDocReturnType(method)))
      return error(method.getStart(), 'Expected the receiver as the strided store result');
    plain();
    return stridedStore(method, name, tags, usage);
  }
  if (
    tags.some(
      (t) =>
        t.tagName.text === 'requires' && typeof t.comment === 'string' && /^(denseArray|typedView)\(/.test(t.comment),
    )
  ) {
    rejectNumericProjection(method);
    plain();
    return guardedArraySource(method, name, tags, methods);
  }
  const tokens = methods.stringFields({ file: source, name: owner }) ?? new Set<string>();
  // A literal union or inherited field joins the token model only in a method
  // that names it, so the other methods of its class keep their projection.
  const hasTokens = (type: ClassRef) =>
    [...(methods.stringFields(type) ?? [])].some(
      (field) =>
        raw.includes(field) || (methods.ownString(type, field) && !literalUnion(methods.fieldTypeNode(type, field))),
    );
  // A declared string result is an opaque token, as are string fields and parameters.
  let useTokens = hasTokens({ file: source, name: owner }) || isStringType(ts.getJSDocReturnType(method));
  let invariant = methods.invariants({ file: source, name: owner }).length > 0;
  const objects = new Set(['this']);
  const params = new Map<string, string>();
  let readonlyArray = false;
  for (const param of method.parameters) {
    const type = ts.getJSDocType(param);
    // Method contracts describe parameter values after defaults have been applied.
    const init = param.initializer;
    if (
      init &&
      !scalarDefault(param) &&
      !stringDefault(param, tokens) &&
      !(
        readsCell(body) &&
        ((type?.kind === ts.SyntaxKind.NumberKeyword && init.getText() === '0') ||
          (type?.getText() === 'Array<number>' && ts.isArrayLiteralExpression(init) && !init.elements.length))
      )
    )
      return error(init.getStart(), 'Unsupported method parameter default');
    if (!ts.isIdentifier(param.name) || param.dotDotDotToken || !type)
      return error(param.getStart(), 'Expected a required parameter with a JSDoc type');
    const id = param.name.text;
    const types = ts.isUnionTypeNode(type) ? type.types : [type];
    if (params.has(id) || objects.has(id)) return error(param.getStart(), 'Duplicate method parameter');
    const numeric = jsdocNumericName(type);
    if (numeric) params.set(id, numeric);
    else if (
      ts.isTypeOperatorNode(type) &&
      type.operator === ts.SyntaxKind.ReadonlyKeyword &&
      ts.isArrayTypeNode(type.type)
    ) {
      readonlyArray = true;
      params.set(id, type.getText());
    } else if (types.some((t) => jsdocNumericName(t))) return error(param.getStart(), 'Unsupported numeric union');
    else if (types.every((t) => ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName))) {
      objects.add(id);
      for (const member of types) {
        const ref = namedType(member);
        if (ref && methods.invariants(ref).length) {
          if (types.length > 1) return error(param.getStart(), 'Ambiguous type invariant on union parameter');
          invariant = true;
        }
        if (ref && hasTokens(ref)) {
          if (types.length > 1) return error(param.getStart(), 'Ambiguous string fields on a union parameter');
          useTokens = true;
        }
      }
    } else if (isStringType(type)) {
      useTokens = true;
      params.set(id, 'bigint');
    } else if (['number', 'boolean', 'bigint'].includes(type.getText())) params.set(id, type.getText());
    else return error(param.getStart(), 'Unsupported isolated method parameter type');
  }
  if (invariant || ts.getJSDocTags(method).some((t) => t.tagName.text === 'preserves'))
    return mutationSource(method, name, tags, objects, params, error, methods, usage);
  if (
    method.parameters.some((p) => ts.getJSDocType(p)?.getText() === 'Float64Array') ||
    tags.some(
      (t) =>
        t.tagName.text === 'requires' &&
        typeof t.comment === 'string' &&
        /^(disjointFloat64|float64View)\(/.test(t.comment),
    )
  ) {
    if (!float64) return error(method.getStart(), 'Float64Array contracts require float64 mode');
    rejectNumericProjection(method, { allowParams: true, allowFloat64: true });
    plain(true);
    return bufferSource(method, name, tags, params, error, methods, tokens);
  }
  if (
    tags.some(
      (t) => t.tagName.text === 'requires' && typeof t.comment === 'string' && t.comment.startsWith('writableRanges('),
    )
  ) {
    rejectNumericProjection(method, { allowParams: true, allowFloat64: true });
    if (jsdocNumericName(ts.getJSDocReturnType(method)))
      return error(method.getStart(), 'Range lists require void results');
    if (!float64) return error(method.getStart(), 'Range lists require float64 mode');
    plain();
    if (
      tags.some(
        (t) => t.tagName.text === 'ensures' && typeof t.comment === 'string' && /^appended\s*\(/.test(t.comment),
      )
    ) {
      const field =
        typeof tags[0]?.comment === 'string' &&
        /^writableRanges\(\s*this\.([A-Za-z_]\w*)\s*\)$/.exec(tags[0].comment.trim())?.[1];
      if (!field || tokens.has(field)) return error(method.getStart(), 'Expected a writable sequence');
      return sequenceMethod(method, name, tags.slice(1), 'this.' + field);
    }
    return rangeListSource(method, name, tags, params, tokens);
  }
  const last = body.statements.at(-1);
  if (
    useTokens ||
    ts.getJSDocReturnType(method)?.kind === ts.SyntaxKind.VoidKeyword ||
    tags.some(
      (t) =>
        t.tagName.text === 'snapshot' ||
        (t.tagName.text === 'ensures' &&
          typeof t.comment === 'string' &&
          errorChecks.some((check) => new RegExp('\\b' + check + '\\s*\\(').test(String(t.comment)))),
    ) ||
    body.statements.some(ts.isSwitchStatement) ||
    (!readonlyArray && readsCell(body)) ||
    hasMethodCall(body) ||
    writesField(body) ||
    tags.some((t) => typeof t.comment === 'string' && /\bold\s*\(/.test(t.comment)) ||
    (last && ts.isReturnStatement(last) && last.expression?.kind === ts.SyntaxKind.ThisKeyword) ||
    // A getter that returns a declared reference field returns an object.
    (last &&
      ts.isReturnStatement(last) &&
      last.expression &&
      ts.isPropertyAccessExpression(last.expression) &&
      last.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      !!methods.referenceField({ file: source, name: owner }, last.expression.name.text))
  )
    return mutationSource(method, name, tags, objects, params, error, methods, usage);
  const accesses = usage && new FieldUsage();
  const chars = raw.split('');
  // Textual projection reads every field as a number. A field declared
  // nullable or answered by a getter needs the typed model instead.
  const scalars = new Map(params);
  let nullable = false;
  let problem: Diagnostic | undefined;
  function visit(node: ts.Node, base: number) {
    if (ts.isPropertyAccessExpression(node)) {
      let root: ts.Expression = node;
      while (ts.isPropertyAccessExpression(root)) root = root.expression;
      if (objects.has(root.getText())) {
        const path = node.getText();
        if (!/^\w+(?:\.\w+)+$/.test(path)) {
          problem = error(base + node.getStart(), 'Expected a simple numeric field path');
          return;
        }
        if (accesses && base === 0) {
          const [first, ...keys] = path.split('.');
          let parent = first!;
          for (const key of keys) {
            accesses.add(parent, key, 'read');
            parent += '.' + key;
          }
        }
        const field = path.replaceAll('.', '$');
        const [head, ...keys] = path.split('.');
        const declared = method.parameters.find((p) => p.name.getText() === head);
        const type = declared && ts.getJSDocType(declared);
        let ref = head === 'this' ? { file: source, name: owner } : namedType(type);
        let union = type && ts.isUnionTypeNode(type) ? type.types.map(namedType) : [];
        let holder: ClassRef | undefined;
        let holders: (ClassRef | undefined)[] = [];
        let numeric: string | undefined;
        for (const [i, key] of keys.entries()) {
          if (numeric) throw new Error('Cannot read a field on a scalar');
          // The typed model expands a getter, or explains why it cannot.
          if (methods.accessor(ref, key) || union.some((member) => methods.accessor(member, key))) nullable = true;
          for (const owner of holders) methods.through(owner, keys[i - 1]!, key);
          if (i === keys.length - 1) for (const member of union) methods.checkNumber(member, key);
          holders = union.length ? union : [ref];
          union = union.map((member) => {
            const next = member && methods.field(member, key);
            return typeof next === 'string' ? undefined : next;
          });
          holder = ref;
          if (ref && methods.nullable(ref, key)) nullable = true;
          const member = ref && methods.field(ref, key);
          if (typeof member === 'string') numeric = member;
          else ref = member;
        }
        // An object or any other declared type is not a number.
        const last = path.split('.').at(-1)!;
        if (!nullable && !numeric) {
          if (ref) nullable = true;
          else methods.checkNumber(holder, last);
        }
        params.set(field, numeric ?? 'number');
        const offset = base + node.getStart() - start;
        chars.splice(offset, field.length, ...field);
        return;
      }
    }
    if ((ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword) && objects.has(node.getText()))
      problem = error(base + node.getStart(), 'Object inputs may only be used in numeric field reads');
    ts.forEachChild(node, (child) => visit(child, base));
  }
  visit(body, 0);
  for (const tag of tags) {
    const text = source.text.slice(tag.tagName.end, tag.end);
    const expr = ts.createSourceFile('contract.js', text, ts.ScriptTarget.ES2022, true);
    visit(expr, tag.tagName.end);
  }
  if (nullable) return mutationSource(method, name, tags, objects, scalars, error, methods, usage);
  if (problem) return problem;
  if (usage) accesses?.save(usage, name);
  const type = ts.getJSDocReturnType(method);
  if (type && !jsdocNumericName(type) && !['number', 'boolean', 'bigint'].includes(type.getText()))
    return error(type.getStart(), 'Expected a scalar method result');
  const header = ['/**', ...Array.from(params, ([id, t]) => ' * @param {' + t + '} ' + id)];
  if (type) header.push(' * @return {' + (jsdocNumericName(type) ?? type.getText()) + '}');
  const slice = (from: number, to: number) => chars.slice(from - start, to - start).join('');
  return [
    { origin: start, text: header.join('\n') + '\n' },
    ...tags.map((tag) => ({ origin: tag.getStart(), text: slice(tag.getStart(), tag.end) + '\n' })),
    { origin: method.getStart(), text: '*/\nfunction ' + name + '(' + [...params.keys()].join(',') + ') ' },
    { origin: body.getStart(), text: slice(body.getStart(), body.end) + '\n' },
  ];
}

function closedNumericExpression(node: ts.Expression): boolean {
  if (ts.isNumericLiteral(node) || node.getText() === 'Math.PI') return true;
  if (ts.isParenthesizedExpression(node)) return closedNumericExpression(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
    return closedNumericExpression(node.operand);
  return (
    ts.isBinaryExpression(node) &&
    ['+', '-', '*', '/'].includes(node.operatorToken.getText()) &&
    closedNumericExpression(node.left) &&
    closedNumericExpression(node.right)
  );
}

// A class without a constructor or base class creates its fields from their
// initializers alone. Check that these values establish each invariant.
function construction(cls: ts.ClassDeclaration, tags: ts.JSDocTag[]): Piece[] {
  const name = cls.name!.text + '$constructor';
  const fields = new Map<string, ts.PropertyDeclaration>();
  for (const member of cls.members)
    if (
      ts.isPropertyDeclaration(member) &&
      ts.isIdentifier(member.name) &&
      !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static)
    )
      fields.set(member.name.text, member);
  const used = new Set<string>();
  const parts: Piece[] = [];
  for (const tag of tags) {
    const text = String(tag.comment);
    const expr = ts.createSourceFile('invariant.js', text, ts.ScriptTarget.ES2022, true);
    const chars = text.split('');
    let problem: string | undefined;
    function visit(node: ts.Node) {
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const access = node.parent;
        const field = ts.isPropertyAccessExpression(access) && fields.get(access.name.text);
        if (!field || !field.initializer || !closedNumericExpression(field.initializer)) {
          problem = 'Expected numeric field initializers that establish the class invariant';
          return;
        }
        used.add(access.name.text);
        chars.splice(access.getStart(), 5, ...'this$');
        return;
      }
      ts.forEachChild(node, visit);
    }
    visit(expr);
    if (problem || /[$\\]/.test(text)) throw new Error(problem ?? 'Reserved $ or escape in class invariant');
    parts.push({ origin: tag.getStart(), construction: true, text: 'post$$assert(' + chars.join('') + ');\n' });
  }
  const locals = [...used].map((field) => {
    const declaration = fields.get(field)!;
    const type = jsdocNumericName(ts.getJSDocType(declaration));
    return {
      origin: declaration.getStart(),
      text:
        (type ? '/** @type {' + type + '} */ ' : '') +
        'const this$' +
        field +
        ' = ' +
        declaration.initializer!.getText() +
        ';\n',
    };
  });
  return [
    { origin: tags[0]!.getStart(), text: '/**\n * @requires true\n */\nfunction ' + name + '() {\n' },
    ...locals,
    ...parts,
    { origin: tags[0]!.getStart(), text: 'return true;\n}\n' },
  ];
}

// Copy only closed numeric initializers, including those of imported consts.
// A single return has no local declarations, and a parameter with the same
// name takes precedence.
function constants(fn: CheckedFunction, methods: Methods): Piece[] {
  const body = fn.body;
  if (
    !body ||
    (ts.isBlock(body) && (body.statements.length !== 1 || !ts.isReturnStatement(body.statements[0]!))) ||
    fn.parameters.some((p) => !ts.isIdentifier(p.name))
  )
    return [];
  const names = new Map<string, ts.Identifier>();
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node))
      names.set(node.text, node);
    ts.forEachChild(node, visit);
  }
  visit(body);
  for (const param of fn.parameters) names.delete(param.name.getText());
  const parts: Piece[] = [];
  for (const stmt of fn.getSourceFile().statements) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const d of stmt.declarationList.declarations) {
      if (
        !ts.isIdentifier(d.name) ||
        !names.has(d.name.text) ||
        !d.initializer ||
        !closedNumericExpression(d.initializer) ||
        /[$\\]/.test(d.getText())
      )
        continue;
      parts.push({ origin: d.getStart(), text: 'const ' + d.getText() + ';\n' });
    }
  }
  for (const [name, id] of names) {
    const value = methods.numericImport(id);
    if (value !== undefined) parts.push({ origin: id.getStart(), text: 'const ' + name + ' = ' + value + ';\n' });
  }
  return parts;
}

// The checker gives `xs.every(...)` its standard meaning. A file that writes a
// property of that name may have replaced it on a built-in prototype. A key
// known only at run time is not counted: `counts[key] = 1` is ordinary code.
// `own` has the members of imported namespaces, which no code can replace.
export function standardCalls(
  node: ts.Node,
  written: ReadonlySet<string>,
  own?: { has(node: ts.PropertyAccessExpression): boolean },
): void {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    !['Math', 'Number', 'Object'].includes(node.expression.expression.getText()) &&
    written.has(node.expression.name.text) &&
    !own?.has(node.expression)
  )
    throw new Error('The method ' + node.expression.name.text + ' may be replaced in this file');
  ts.forEachChild(node, (child) => standardCalls(child, written, own));
}

// Generated names contain $, so no source text may spell one, directly or
// with an escape. The `${` that opens a template substitution is punctuation.
function reserved(fn: ts.Statement): boolean {
  const start = fn.getStart();
  const chars = fn.getText().split('');
  function visit(node: ts.Node) {
    if (node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle)
      chars[node.end - 2 - start] = '';
    ts.forEachChild(node, visit);
  }
  visit(fn);
  return /[$\\]/.test(chars.join(''));
}

// A shadowed numeric type is reported where a projection reads it, which
// includes paths without a handler of their own.
export function isolate(
  source: ts.SourceFile,
  unbound: Set<number>,
  error: ErrorAt,
  annotate: (input: string) => Parsed | Diagnostic | undefined,
  float64 = false,
  usage?: MethodFields,
  classesOnly = false,
  packTypes: ReadonlySet<string> = new Set(),
  untrusted: ReadonlySet<string> = new Set(),
  methodSources?: MethodSources,
): Parsed | Diagnostic {
  try {
    return project(source, unbound, error, annotate, float64, usage, classesOnly, packTypes, untrusted, methodSources);
  } catch (e) {
    return error(0, (e as Error).message);
  }
}

// A .cjs file states its exports and imports in code that the projection leaves out.
function commonJs(node: ts.Node): ts.Node | undefined {
  if (
    ts.isIdentifier(node) &&
    ['require', 'module', 'exports'].includes(node.text) &&
    !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
  )
    return node;
  return ts.forEachChild(node, commonJs);
}

function project(
  source: ts.SourceFile,
  unbound: Set<number>,
  error: ErrorAt,
  annotate: (input: string) => Parsed | Diagnostic | undefined,
  float64: boolean,
  usage: MethodFields | undefined,
  classesOnly: boolean,
  packTypes: ReadonlySet<string>,
  untrusted: ReadonlySet<string>,
  methodSources: MethodSources | undefined,
): Parsed | Diagnostic {
  const methods = new Methods([source]);
  try {
    moduleWrites(source);
  } catch (e) {
    return error(0, (e as Error).message);
  }
  // The ordinary checker reports these in a class-only pass.
  const form = !classesOnly && source.fileName.endsWith('.cjs') && commonJs(source);
  if (form) return error(form.getStart(), 'CommonJS require and module.exports are unsupported');
  for (const statement of source.statements)
    for (const node of ts.isClassDeclaration(statement) ? statement.members : classesOnly ? [] : [statement]) {
      const jsx = ts.getJSDocTags(node).some((tag) => unbound.has(tag.getStart())) && findJsx(node);
      if (jsx) return error(jsx.getStart(), jsxUnsupported);
    }
  const pieces: Piece[] = [];
  const lowered: LoweredMethod[] = [];
  // An attempt can read files that the rewriters would not, so it has its own.
  const direct = new Methods([source]);
  function lowerDirectly(cls: ts.Identifier, method: ts.MethodDeclaration | ts.AccessorDeclaration) {
    if (!methodSources) return;
    try {
      const kind = ts.isGetAccessorDeclaration(method) ? 'get$' : ts.isSetAccessorDeclaration(method) ? 'set$' : '';
      const result = lowerMethod(source, cls.text + '.' + kind + method.name.getText(), methodSources, direct, usage);
      const read = new Set([source, ...direct.sources()]);
      for (const file of read) checkNumericBindings(file.fileName, file.text, read, packTypes);
      return result;
    } catch (e) {
      // Anything else is a bug.
      if (e instanceof Unsupported || (e as Error).constructor === Error) return;
      throw e;
    }
  }
  // Some projections turn postconditions into assertions. Retain the source
  // tags so reporting counts clauses, even for methods with several exits.
  const isolatedTags = new Map<string, ts.JSDocTag[]>();
  function contracts(node: ts.Node) {
    const tags = ts.getJSDocTags(node).filter((tag) => unbound.has(tag.getStart()));
    const name = ts.isVariableStatement(node) ? constArrow(node)?.name : ts.isFunctionDeclaration(node) && node.name;
    if (name) isolatedTags.set(name.text, tags);
    if (ts.isClassDeclaration(node.parent) && node.parent.name && ts.isClassElement(node)) {
      const prefix = ts.isGetAccessorDeclaration(node) ? 'get$' : ts.isSetAccessorDeclaration(node) ? 'set$' : '';
      isolatedTags.set(node.parent.name.text + '$' + prefix + (node.name?.getText() ?? 'constructor'), tags);
    }
    for (const tag of tags) {
      if (!ts.isMethodDeclaration(node) && ['reads', 'writes', 'preserves'].includes(tag.tagName.text)) continue;
      unbound.delete(tag.getStart());
    }
    return tags;
  }
  for (const statement of source.statements) {
    const arrow = constArrow(statement)?.fn;
    const cls = ts.isClassDeclaration(statement) ? statement : undefined;
    const name = constArrow(statement)?.name ?? (ts.isFunctionDeclaration(statement) ? statement.name : cls?.name);
    if (name && untrusted.has(name.text)) {
      for (const node of [statement, ...(cls?.members ?? [])]) contracts(node);
      continue;
    }
    if (arrow || ts.isFunctionDeclaration(statement)) {
      const tags = contracts(statement);
      // The ordinary checker owns top-level functions in a class-only pass.
      if (!tags.length || classesOnly) continue;
      try {
        // A const arrow cannot be reassigned or redeclared.
        if (ts.isFunctionDeclaration(statement)) stable(statement);
        standardCalls(statement, moduleWrites(source).properties);
      } catch (e) {
        return error(statement.getStart(), (e as Error).message);
      }
      const lost = lostType(arrow ?? (statement as ts.FunctionDeclaration));
      if (lost) return error(lost.node.getStart(), lost.message);
      if (
        tags.some(
          (t) => typeof t.comment === 'string' && /\b(?:someAtLeast|firstMinimum|firstMaximum)\s*\(/.test(t.comment),
        )
      ) {
        if (!ts.isFunctionDeclaration(statement))
          return error(statement.getStart(), 'Array scan contracts require a function declaration');
        try {
          rejectNumericProjection(statement, { allowParams: true, allowFloat64: float64 });
        } catch (e) {
          return error(statement.getStart(), (e as Error).message);
        }
        const parts = arrayReduction(statement, tags, float64, error);
        if (!Array.isArray(parts)) return parts;
        pieces.push(...parts);
        continue;
      }
      if (ts.getJSDocTags(statement).some((tag) => tag.tagName.text === 'snapshot'))
        return error(statement.getStart(), 'Snapshots require an instance method');
      if (reserved(statement)) return error(statement.getStart(), 'Reserved $ or escape in isolated function');
      if (tags.some((t) => typeof t.comment === 'string' && t.comment.startsWith('uintRange('))) {
        if (!float64) return error(statement.getStart(), 'uintRange requires float64 mode');
        if (!ts.isFunctionDeclaration(statement))
          return error(statement.getStart(), 'uintRange requires a function declaration');
        try {
          pieces.push(...boundedIntegers(statement, tags, methods));
        } catch (e) {
          return error(statement.getStart(), (e as Error).message);
        }
        continue;
      }
      const origin = statement.getFullStart();
      let bindings: Piece[];
      try {
        bindings = constants(arrow ?? (statement as ts.FunctionDeclaration), methods);
      } catch (e) {
        return error(statement.getStart(), (e as Error).message);
      }
      if (!bindings.length) pieces.push({ origin, text: statement.getFullText() + '\n' });
      else if (arrow && !ts.isBlock(arrow.body)) {
        const { body } = arrow;
        const split = body.getStart();
        pieces.push(
          { origin, text: source.text.slice(origin, split) },
          { origin: split, text: '{\n' },
          ...bindings,
          { origin: split, text: 'return ' },
          { origin: split, text: source.text.slice(split, body.end) },
          { origin: body.end, text: ';}\n' },
          { origin: body.end, text: source.text.slice(body.end, statement.end) + '\n' },
        );
      } else {
        const split = (arrow ?? (statement as ts.FunctionDeclaration)).body!.getStart() + 1;
        pieces.push({ origin, text: source.text.slice(origin, split) + '\n' }, ...bindings, {
          origin: split,
          text: source.text.slice(split, statement.end) + '\n',
        });
      }
    }
    if (!ts.isClassDeclaration(statement) || !statement.name) continue;
    const classTags = contracts(statement);
    if (classTags.length || statement.members.some((m) => ts.getJSDocTags(m).some((t) => unbound.has(t.getStart())))) {
      try {
        stable(statement);
      } catch (e) {
        return error(statement.getStart(), (e as Error).message);
      }
    }
    if (
      classTags.length &&
      !classTags.every(
        (t) =>
          t.tagName.text === 'invariant' && typeof t.comment === 'string' && !t.comment.startsWith('boundedSequence('),
      )
    ) {
      try {
        rejectNumericProjection(statement);
        const parts = sequenceClass(statement, classTags, contracts);
        const owner = { file: source, name: statement.name.text };
        for (const member of statement.members)
          if (ts.isMethodDeclaration(member)) {
            methods.checkMember(statement, member);
            checkPaths(member, owner, [...classTags, ...ts.getJSDocTags(member)], methods);
          }
        pieces.push(...parts);
      } catch (e) {
        return error(statement.getStart(), (e as Error).message);
      }
      continue;
    }
    // With --isolated, existing instances are assumed to satisfy invariants.
    const invariants = classesOnly ? methods.invariants({ file: source, name: statement.name.text }) : [];
    if (invariants.length && !statement.heritageClauses && !statement.members.some(ts.isConstructorDeclaration)) {
      try {
        pieces.push(...construction(statement, invariants));
      } catch (e) {
        return error(invariants[0]!.getStart(), (e as Error).message);
      }
      isolatedTags.set(statement.name.text + '$constructor', invariants);
    }
    for (const method of statement.members) {
      if (ts.isGetAccessorDeclaration(method) || ts.isSetAccessorDeclaration(method)) {
        const tags = contracts(method);
        if (!tags.length) continue;
        try {
          if (statement.name.text.includes('$') || ts.getJSDocTags(method).some((t) => t.tagName.text === 'numeric'))
            throw new Error('Expected a plain accessor without a numeric mode override');
          const direct = float64 && lowerDirectly(statement.name, method);
          if (direct) {
            lowered.push(direct);
            continue;
          }
          const name =
            statement.name.text + (ts.isGetAccessorDeclaration(method) ? '$get$' : '$set$') + method.name.getText();
          const owner = { file: source, name: statement.name.text };
          const parts = mutationSource(
            method,
            name,
            tags,
            new Set(['this']),
            accessorParameters(method, methods, (key) => methods.field(owner, key) === 'boolean'),
            error,
            methods,
            usage,
          );
          if (!Array.isArray(parts)) return parts;
          methods.checkMember(statement, method);
          pieces.push(...parts);
        } catch (e) {
          return error(method.getStart(), (e as Error).message);
        }
        continue;
      }
      if (!ts.isMethodDeclaration(method) || !method.body) continue;
      const tags = contracts(method);
      if (!tags.length) continue;
      try {
        methods.checkMember(statement, method);
        const permissions: Permissions = {};
        const clauses = tags.filter((tag) => {
          const kind = tag.tagName.text;
          if (
            kind === 'requires' &&
            typeof tag.comment === 'string' &&
            /^(preservesState|writesOnly)\(/.test(tag.comment)
          )
            permissions.notification = tag.comment;
          if (kind !== 'reads' && kind !== 'writes' && kind !== 'preserves') return true;
          if (permissions[kind] || typeof tag.comment !== 'string') throw new Error('Expected one ' + kind + ' list');
          const paths = tag.comment.trim() === 'none' ? [] : tag.comment.split(',').map((p) => p.trim());
          if (paths.some((p) => !/^\w+(?:\.\w+)+$/.test(p))) throw new Error('Expected field paths in ' + kind);
          permissions[kind] = paths;
          return false;
        });
        if (!clauses.length) throw new Error('Field permissions require a method contract');
        // Fall back to the rewriters only if the method has something unsupported, never on a failed proof.
        const lowerable = clauses.length === tags.length;
        const direct = float64 && lowerable && lowerDirectly(statement.name, method);
        if (direct) {
          if (usage && permissions.notification) checkPermissions(usage, direct.functions[0]!.name, permissions);
          lowered.push(direct);
          continue;
        }
        if (clauses.some(isStridedLayout))
          permissions.ranges = clauses.map((t) => '@' + t.tagName.text + ' ' + t.comment);
        const summary = usage ?? new Map();
        const parts = methodSource(method, statement.name.text, clauses, error, methods, float64, summary);
        if (Array.isArray(parts) && Object.keys(permissions).length)
          checkPermissions(summary, statement.name.text + '$' + method.name.getText(), permissions);
        if (!Array.isArray(parts)) {
          // The rewriters have no assignment such as `this.mask |= bit`. These operators accept every number,
          // so only here does a check of safe integers read a plain number as any number.
          const words = !float64 && lowerable && lowerDirectly(statement.name, method);
          if (!words || !words.words) return parts;
          lowered.push(words);
          continue;
        }
        pieces.push(...parts);
      } catch (err) {
        return error(method.getStart(), (err as Error).message);
      }
    }
  }
  for (const offset of unbound)
    if (!classesOnly || source.statements.some((s) => ts.isClassDeclaration(s) && s.pos <= offset && offset < s.end))
      return error(offset, 'Expected a contract on a function or instance method');
  if (pieces.some((piece) => piece.postcondition || piece.precondition || piece.construction))
    pieces.push({ origin: 0, text: "\nimport { assert as post$$assert } from '@rattlescript/core';\n" });
  const imports = errorChecks.filter((check) =>
    pieces.some((piece) => piece.postcondition && piece.text.includes('post$$' + check)),
  );
  if (imports.length)
    pieces.push({
      origin: 0,
      text:
        '\nimport { ' +
        imports.map((check) => check + ' as post$$' + check).join(', ') +
        " } from '@rattlescript/core';\n",
    });
  const input = pieces.map((p) => p.text).join('');
  const parsed: ReturnType<typeof annotate> =
    pieces.length || !lowered.length ? annotate(input) : { text: '', bind() {}, original: (d) => d };
  if (!parsed) return error(0, 'Expected a JSDoc contract in isolated mode');
  const projected = ts.createSourceFile(source.fileName, input, ts.ScriptTarget.ES2022);
  // The projection holds only checked functions, so an import is out of scope.
  const imported = new Set(
    source.statements
      .filter(ts.isImportDeclaration)
      .flatMap(({ importClause }) => importClause?.getText().match(/\w+/g) ?? []),
  );
  function original(d: ProofDiagnostic): ProofDiagnostic {
    let offset = projected.getPositionOfLineAndCharacter(d.line - 1, d.column - 1);
    for (const piece of pieces) {
      if (offset < piece.text.length) {
        const mapped = { ...d, ...error(Math.min(source.end, piece.origin + offset), d.message) };
        if (piece.abstract) mapped.abstract = true;
        if (piece.generatedPostOrigin !== undefined && d.kind === 'postcondition')
          Object.assign(mapped, error(piece.generatedPostOrigin, d.message));
        const reword = (text: string) =>
          d.kind === 'assertion' ? d.message.replace(failed.assertion, text) : d.message;
        if (piece.precondition)
          Object.assign(mapped, error(piece.origin, reword('Precondition failed calling ' + piece.precondition)));
        if (piece.postcondition) {
          Object.assign(mapped, error(piece.origin, reword(failed.postcondition)));
          if (d.kind === 'assertion') mapped.kind = 'postcondition';
        }
        if (piece.construction && d.kind === 'assertion')
          Object.assign(mapped, error(piece.origin, 'Field initializers do not establish the class invariant'));
        if (d.counterexample)
          mapped.counterexample = Object.fromEntries(
            Object.entries(d.counterexample).map(([k, v]) => [
              k.startsWith('$') ? k : k.replaceAll('$', '.'),
              piece.stringInputs?.has(k) ? JSON.stringify(piece.literals?.[Number(v)] ?? 'token' + v) : v,
            ]),
          );
        if (d.irrelevant) mapped.irrelevant = d.irrelevant.map((k) => (k.startsWith('$') ? k : k.replaceAll('$', '.')));
        return mapped;
      }
      offset -= piece.text.length;
    }
    return d;
  }
  if ('message' in parsed) return original(parsed);
  checkNumericBindings(source.fileName, parsed.text, [source, ...methods.sources()], packTypes);
  const read = new Map([...methods.sources(), ...(lowered.length ? direct.sources() : [])].map((f) => [f.fileName, f]));
  const dependencyCalls = [...read.values()].flatMap((file) => contractCalls(file, true).map(({ name }) => name));
  return {
    ...parsed,
    methods: lowered,
    isolatedTags,
    imported,
    dependencyCalls,
    original: (d) => original(parsed.original(d)),
  };
}
