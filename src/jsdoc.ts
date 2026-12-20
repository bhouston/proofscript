import ts from 'typescript';
import type { Diagnostic } from './ir.js';
import type { Parsed } from './syntax.js';

const markers = new Set(['requires', 'ensures', 'decreases']);
const prefix = '__proofscript_js_';

// The generated statement must have exactly one expression. Reject text that
// could terminate the wrapper, introduce comments or inject another statement.
// The ordinary frontend subsequently checks operators, calls and types.
function singleExpression(text: string): boolean {
  if (!text || /[;{}"'\x60\\@\r\n\u2028\u2029]|\/[/*]|\*\//u.test(text)) return false;
  const stack: string[] = [];
  for (const character of text) {
    if (character === '(') stack.push(')');
    if (character === '[') stack.push(']');
    if ((character === ')' || character === ']') && character !== stack.pop()) return false;
  }
  return !stack.length;
}

export function annotate(file: string, input: string): Parsed | Diagnostic | undefined {
  if (!/@(?:requires|ensures|decreases)\b/.test(input)) return;
  const source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  function diagnostic(offset: number, message: string): Diagnostic {
    const pos = source.getLineAndCharacterOfPosition(offset);
    return { file, line: pos.line + 1, column: pos.character + 1, message };
  }

  // Account for every marker, including detached JSDoc or tags on unsupported
  // declarations. TypeScript may otherwise leave such comments unattached.
  const unbound = new Set<number>();
  const scanner = ts.createScanner(ts.ScriptTarget.ES2022, false, ts.LanguageVariant.Standard, input);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token === ts.SyntaxKind.Identifier && scanner.getTokenValue().startsWith(prefix))
      return diagnostic(scanner.getTokenPos(), 'Reserved JSDoc helper identifier');
    if (token !== ts.SyntaxKind.MultiLineCommentTrivia || !scanner.getTokenText().startsWith('/**')) continue;
    for (const match of scanner.getTokenText().matchAll(/@(?:requires|ensures|decreases)\b/g))
      unbound.add(scanner.getTokenPos() + match.index);
  }
  if (!unbound.size) return;
  const spans: { start: number; end: number; tag: number; expression: number; origin: number; length: number }[] = [];
  let cursor = 0;
  let text = '';
  for (const fn of source.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !fn.body) continue;
    for (const tag of ts.getJSDocTags(fn)) {
      const kind = tag.tagName.text;
      if (!markers.has(kind)) continue;
      unbound.delete(tag.getStart());
      const raw = input.slice(tag.tagName.end, tag.end);
      const value = typeof tag.comment === 'string' ? tag.comment.trim() : '';
      const expr = value.replace(/;$/, '').trimEnd();
      const leading = /^[ \t]+/.exec(raw)?.[0];
      if (!leading || !raw.startsWith(value, leading.length) || !singleExpression(expr))
        return diagnostic(tag.getStart(), 'Expected a single-line expression after @' + kind);

      const brace = fn.body.getStart() + 1;
      text += input.slice(cursor, brace);
      cursor = brace;
      const start = text.length;
      text += prefix + kind + '(';
      if (kind === 'ensures') text += '/** @param {ReturnType<typeof ' + fn.name.text + '>} result */ (result) => ';
      const expression = text.length;
      text += expr + ');';
      spans.push({
        start,
        end: text.length,
        tag: tag.getStart(),
        expression,
        origin: tag.tagName.end + leading.length,
        length: expr.length,
      });
    }
  }
  for (const offset of unbound)
    return diagnostic(offset, 'Expected a contract tag on a top-level function declaration');
  text += input.slice(cursor);
  const end = text.length;
  text +=
    '\nimport { ' + [...markers].map((name) => name + ' as ' + prefix + name).join(', ') + " } from 'proofscript';\n";
  let generated: ts.SourceFile | undefined;
  return {
    text,
    bind(ast) {
      generated = ast;
    },
    original(d) {
      generated ??= ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS);
      const offset = Math.min(end, generated.getPositionOfLineAndCharacter(d.line - 1, d.column - 1));
      let origin = offset;
      for (const span of spans) {
        if (offset < span.start) break;
        if (offset < span.end) {
          const delta = offset - span.expression;
          origin = delta >= 0 && delta < span.length ? span.origin + delta : span.tag;
          break;
        }
        origin -= span.end - span.start;
      }
      return { ...d, ...diagnostic(origin, d.message) };
    },
  };
}
