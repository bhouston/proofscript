import ts from 'typescript';
import { Methods, hasMethodCall, checkBindings } from './methods.js';
import { mutationSource, type Piece } from './mutation.js';
import type { Diagnostic } from './ir.js';
import type { Parsed } from './syntax.js';

type ErrorAt = (offset: number, message: string) => Diagnostic;

// In isolated mode a method is checked as a pure function of the numeric
// fields it reads. Encode paths with $ so even nested reads retain their
// exact source width. Only simple paths are accepted.
function readsCell(node: ts.Node): boolean {
  return ts.isElementAccessExpression(node) || !!ts.forEachChild(node, readsCell);
}

function methodSource(
  method: ts.MethodDeclaration,
  owner: string,
  tags: readonly ts.JSDocTag[],
  error: ErrorAt,
  methods: Methods,
) {
  const source = method.getSourceFile();
  const body = method.body!;
  const start = tags[0]!.parent.getStart();
  const raw = source.text.slice(start, body.end);
  if (!ts.isIdentifier(method.name) || method.modifiers?.length || method.asteriskToken || /[$\\]/.test(raw + owner))
    return error(method.getStart(), 'Expected a simple instance method without $ or escapes');
  const name = owner + '$' + method.name.text;
  if (ts.getJSDocTags(method).some((tag) => tag.tagName.text === 'numeric'))
    return error(method.getStart(), 'Use the numeric mode option for isolated methods');
  const objects = new Set(['this']);
  const params = new Map<string, string>();
  for (const param of method.parameters) {
    const type = ts.getJSDocType(param);
    // In cell methods the contracts describe the arguments after defaults
    // have been applied. Accept only side-effect-free zero and empty-array defaults.
    const init = param.initializer;
    if (
      init &&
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
    if (types.every((t) => ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName))) objects.add(id);
    else if (['number', 'boolean', 'bigint'].includes(type.getText())) params.set(id, type.getText());
    else return error(param.getStart(), 'Unsupported isolated method parameter type');
  }
  const last = body.statements.at(-1);
  if (
    body.statements.some(ts.isSwitchStatement) ||
    readsCell(body) ||
    hasMethodCall(body) ||
    (last && ts.isReturnStatement(last) && last.expression?.kind === ts.SyntaxKind.ThisKeyword)
  )
    return mutationSource(method, name, tags, objects, params, error, methods);
  const chars = raw.split('');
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
        const field = path.replaceAll('.', '$');
        params.set(field, 'number');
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
  if (problem) return problem;
  const type = ts.getJSDocReturnType(method);
  if (type && !['number', 'boolean', 'bigint'].includes(type.getText()))
    return error(type.getStart(), 'Expected a scalar method result');
  const header = ['/**', ...Array.from(params, ([id, t]) => ' * @param {' + t + '} ' + id)];
  if (type) header.push(' * @return {' + type.getText() + '}');
  const slice = (from: number, to: number) => chars.slice(from - start, to - start).join('');
  return [
    { origin: start, text: header.join('\n') + '\n' },
    ...tags.map((tag) => ({ origin: tag.getStart(), text: slice(tag.getStart(), tag.end) + '\n' })),
    { origin: method.getStart(), text: '*/\nfunction ' + name + '(' + [...params.keys()].join(',') + ') ' },
    { origin: body.getStart(), text: slice(body.getStart(), body.end) + '\n' },
  ];
}

export function isolate(
  source: ts.SourceFile,
  unbound: Set<number>,
  error: ErrorAt,
  annotate: (input: string) => Parsed | Diagnostic | undefined,
): Parsed | Diagnostic {
  const methods = new Methods();
  try {
    checkBindings(source);
  } catch (e) {
    return error(0, (e as Error).message);
  }
  const pieces: Piece[] = [];
  function contracts(node: ts.Node) {
    const tags = ts.getJSDocTags(node).filter((tag) => unbound.has(tag.getStart()));
    for (const tag of tags) unbound.delete(tag.getStart());
    return tags;
  }
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && contracts(statement).length) {
      if (statement.getText().includes('$') || statement.getText().includes('\\'))
        return error(statement.getStart(), 'Reserved $ or escape in isolated function');
      const origin = statement.getFullStart();
      pieces.push({ origin, text: statement.getFullText() + '\n' });
    }
    if (!ts.isClassDeclaration(statement) || !statement.name) continue;
    for (const method of statement.members) {
      if (!ts.isMethodDeclaration(method) || !method.body) continue;
      const tags = contracts(method);
      if (!tags.length) continue;
      if (statement.members.some((other) => other !== method && other.name?.getText() === method.name.getText()))
        return error(method.getStart(), 'Duplicate method in isolated class');
      const parts = methodSource(method, statement.name.text, tags, error, methods);
      if (!Array.isArray(parts)) return parts;
      pieces.push(...parts);
    }
  }
  for (const offset of unbound) return error(offset, 'Expected a contract on a function or instance method');
  if (pieces.some((piece) => piece.postcondition || piece.precondition))
    pieces.push({ origin: 0, text: "\nimport { assert as post$$assert } from 'proofscript';\n" });
  const input = pieces.map((p) => p.text).join('');
  const parsed = annotate(input);
  if (!parsed) return error(0, 'Expected a JSDoc contract in isolated mode');
  const projected = ts.createSourceFile(source.fileName, input, ts.ScriptTarget.ES2022);
  function original(d: Diagnostic) {
    let offset = projected.getPositionOfLineAndCharacter(d.line - 1, d.column - 1);
    for (const piece of pieces) {
      if (offset < piece.text.length) {
        const mapped = { ...d, ...error(Math.min(source.end, piece.origin + offset), d.message) };
        if (piece.precondition)
          Object.assign(
            mapped,
            error(
              piece.origin,
              d.message.replace('Assertion failed', 'Precondition failed calling ' + piece.precondition),
            ),
          );
        if (piece.postcondition)
          Object.assign(mapped, error(piece.origin, d.message.replace('Assertion failed', 'Postcondition failed')));
        if (d.counterexample)
          mapped.counterexample = Object.fromEntries(
            Object.entries(d.counterexample).map(([k, v]) => [k.startsWith('$') ? k : k.replaceAll('$', '.'), v]),
          );
        return mapped;
      }
      offset -= piece.text.length;
    }
    return d;
  }
  if ('message' in parsed) return original(parsed);
  return { ...parsed, original: (d) => original(parsed.original(d)) };
}
