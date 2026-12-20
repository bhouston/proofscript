import ts from 'typescript';
import type { Piece } from './mutation.js';
import { rejectNumericProjection, type Methods } from './methods.js';

// Each guarded read becomes a solver obligation over the current length
// version. A fresh scalar replaces each potentially invalidated fact. This
// deliberately forgets values rather than trusting bodyless callback calls.
interface View {
  storage: string;
  typed: boolean;
  length: string;
  cells: Map<number, string>;
}
type Scope = Map<string, View>;

function literal(node: ts.Expression) {
  if (!ts.isNumericLiteral(node) || !Number.isSafeInteger(Number(node.text)) || Number(node.text) > 4294967294)
    throw new Error('Expected an array index literal');
  return Number(node.text);
}

export function guardedArraySource(
  method: ts.MethodDeclaration,
  name: string,
  tags: readonly ts.JSDocTag[],
  methods: Methods,
): Piece[] {
  if (method.parameters.length || !ts.isClassDeclaration(method.parent))
    throw new Error('Expected a no-argument guarded scan');
  const owner = { name: name.split('$')[0], file: method.getSourceFile() };
  const roots: Scope = new Map();
  const disjoint = new Set<string>();
  const callbacks = new Set<string>();
  const views: View[] = [];
  const parameters: string[] = [];
  const clauses: string[] = [];
  const obligations: Piece[] = [];
  let reads = 0,
    calls = 0;
  let post: string | undefined;
  function fresh(length = false) {
    const id = (length ? 'length$' : 'cell$') + parameters.length;
    parameters.push(id);
    if (length) clauses.push(id + ' >= 0');
    return id;
  }
  function add(storage: string, typed: boolean, length = fresh(true)) {
    const view = { storage, typed, length, cells: new Map<number, string>() };
    views.push(view);
    return view;
  }
  for (const tag of tags) {
    if (typeof tag.comment !== 'string') throw new Error('Expected an array clause');
    const text = tag.comment.trim();
    if (tag.tagName.text === 'ensures' && !post && /^(validArrayReads\(\)|result\s*===\s*\d+)$/.test(text)) {
      post = text;
      continue;
    }
    if (tag.tagName.text !== 'requires') throw new Error('Unsupported guarded scan clause');
    const one = /^(denseArray|typedView|unknownEffects)\(\s*(this\.\w+)\s*\)$/.exec(text);
    const pair = /^disjointStorage\(\s*(this\.\w+)\s*,\s*(this\.\w+)\s*\)$/.exec(text);
    if (one && !roots.has(one[2]) && !callbacks.has(one[2])) {
      if (one[1] === 'unknownEffects') callbacks.add(one[2]);
      else roots.set(one[2], add(one[2], one[1] === 'typedView'));
    } else if (pair && pair[1] !== pair[2] && roots.has(pair[1]) && roots.has(pair[2])) {
      disjoint.add(pair[1] + ':' + pair[2]);
      disjoint.add(pair[2] + ':' + pair[1]);
    } else throw new Error('Expected an array identity or disjoint storage clause');
  }
  if (!post) throw new Error('Expected a guarded scan postcondition');
  const boundsOnly = post === 'validArrayReads()';
  if (!boundsOnly && !Number.isSafeInteger(Number(post.split('===')[1])))
    throw new Error('Expected a safe integer result');
  function invalidate(target?: View, index?: number) {
    for (const view of views) {
      if (target) {
        if (target.typed !== view.typed || disjoint.has(target.storage + ':' + view.storage)) continue;
        if (target.storage !== view.storage && (target.storage.startsWith('copy') || view.storage.startsWith('copy')))
          continue;
      }
      // Array writes cannot shrink a dense array. Replacement can still
      // invalidate its cell. Distinct typed roots can overlap at any offset.
      if (index === undefined) view.length = fresh(true);
      if (index !== undefined && target?.storage === view.storage) view.cells.delete(index);
      else view.cells.clear();
    }
  }
  function ref(node: ts.Expression, scope: Scope) {
    const view = scope.get(node.getText());
    if (!view) throw new Error('Expected a known array reference');
    return view;
  }
  function access(node: ts.ElementAccessExpression, scope: Scope, path: string, writing = false) {
    if (node.questionDotToken) throw new Error('Optional array access unsupported');
    const view = ref(node.expression, scope);
    const index = literal(node.argumentExpression);
    obligations.push({
      origin: node.getStart(),
      postcondition: true,
      abstract: true,
      text: 'post$$assert(!(' + path + ') || ' + view.length + ' > ' + index + ');\n',
    });
    if (writing) {
      invalidate(view, index);
      return '';
    }
    reads++;
    if (!view.cells.has(index)) view.cells.set(index, fresh());
    return view.cells.get(index)!;
  }
  // Guards must end in a return. Restore incoming facts for the path that
  // bypasses the arm, rather than merging a changed length with a stale one.
  function walk(body: readonly ts.Statement[], scope: Scope, path: string, helper: boolean): void {
    for (const stmt of body) {
      if (ts.isIfStatement(stmt) && !helper && !stmt.elseStatement && ts.isBlock(stmt.thenStatement)) {
        const test = stmt.expression;
        if (!ts.isBinaryExpression(test)) throw new Error('Expected an array guard');
        const n = literal(test.right);
        let condition: string;
        if (
          ts.isPropertyAccessExpression(test.left) &&
          test.left.name.text === 'length' &&
          !test.left.questionDotToken &&
          test.operatorToken.kind === ts.SyntaxKind.GreaterThanToken
        )
          condition = ref(test.left.expression, scope).length + ' > ' + n;
        else if (
          ts.isElementAccessExpression(test.left) &&
          test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
        )
          condition = access(test.left, scope, path) + ' === ' + n;
        else throw new Error('Unsupported array guard');
        const snapshot = views.map((v) => ({ ...v, cells: new Map(v.cells) }));
        walk(stmt.thenStatement.statements, new Map(scope), '(' + path + ') && (' + condition + ')', false);
        views.length = snapshot.length;
        snapshot.forEach((v, i) => Object.assign(views[i], v));
        path = '(' + path + ') && !(' + condition + ')';
        continue;
      }
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
        for (const d of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || scope.has(d.name.text))
            throw new Error('Expected a fresh array alias');
          const init = d.initializer;
          if (
            ts.isCallExpression(init) &&
            ts.isPropertyAccessExpression(init.expression) &&
            !init.questionDotToken &&
            !init.expression.questionDotToken &&
            !init.arguments.length
          ) {
            const base = ref(init.expression.expression, scope);
            const op = init.expression.name.text;
            if (op === 'slice') scope.set(d.name.text, add('copy' + views.length, base.typed, base.length));
            else if (op === 'subarray' && base.typed) scope.set(d.name.text, add(base.storage, true, base.length));
            else throw new Error('Unsupported array view operation');
          } else scope.set(d.name.text, ref(init, scope));
        }
        continue;
      }
      if (ts.isReturnStatement(stmt) && !helper && stmt.expression) {
        const val = ts.isElementAccessExpression(stmt.expression)
          ? access(stmt.expression, scope, path)
          : String(literal(stmt.expression));
        if (!boundsOnly)
          obligations.push({
            origin: stmt.getStart(),
            postcondition: true,
            abstract: true,
            text: 'post$$assert(!(' + path + ') || ' + post!.replace('result', val) + ');\n',
          });
        return;
      }
      if (!ts.isExpressionStatement(stmt)) throw new Error('Unsupported guarded scan statement');
      const e = stmt.expression;
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (ts.isElementAccessExpression(e.left)) {
          literal(e.right);
          access(e.left, scope, path, true);
          continue;
        }
        if (
          ts.isPropertyAccessExpression(e.left) &&
          e.left.name.text === 'length' &&
          !e.left.questionDotToken &&
          literal(e.right) === 0
        ) {
          const target = ref(e.left.expression, scope);
          if (target.typed) throw new Error('Cannot assign typed view length');
          invalidate(target);
          continue;
        }
      }
      if (
        ts.isCallExpression(e) &&
        ts.isPropertyAccessExpression(e.expression) &&
        !e.questionDotToken &&
        !e.expression.questionDotToken &&
        e.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        if (++calls > 64) throw new Error('Recursive or excessive array helper expansion');
        const args = e.arguments.map((arg) => ref(arg, scope));
        if (callbacks.has(e.expression.getText())) {
          invalidate();
          continue;
        }
        if (roots.has(e.expression.getText())) throw new Error('Cannot call array storage');
        const target = methods.method(owner, e.expression.name.text);
        rejectNumericProjection(target);
        if (
          target.parameters.length !== args.length ||
          ts.getJSDocTags(target).some((t) => t.tagName.text === 'requires')
        )
          throw new Error('Expected unconditional array helper');
        const frame = new Map(roots);
        target.parameters.forEach((p, i) => {
          if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || frame.has(p.name.text))
            throw new Error('Expected array helper parameters');
          frame.set(p.name.text, args[i]);
        });
        walk(target.body!.statements, frame, path, true);
        continue;
      }
      throw new Error('Unsupported array effect');
    }
    if (!helper) throw new Error('Each scan path must return');
  }
  walk(method.body!.statements, new Map(roots), 'true', false);
  if (!reads) throw new Error('Expected at least one indexed read');
  const header = [
    '/**',
    ...parameters.map((p) => ' * @param {number} ' + p),
    ...clauses.map((c) => ' * @requires ' + c),
    ' */',
  ];
  return [
    { origin: method.getStart(), text: header.join('\n') + '\nfunction ' + name + '(' + parameters.join(',') + '){\n' },
    ...obligations,
    { origin: method.body!.end - 1, text: '}\n' },
  ];
}
