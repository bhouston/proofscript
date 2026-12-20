import { implicationEdits, singleExpression } from './contract-expression.js';
import ts from 'typescript';
import { isolate } from './isolated.js';
import type { Diagnostic } from './ir.js';
import type { Parsed } from './syntax.js';

const markers = new Set(['requires', 'ensures', 'decreases']);
const prefix = '__proofscript_js_';

export function annotate(
  file: string,
  input: string,
  isolated = false,
  float64 = false,
): Parsed | Diagnostic | undefined {
  if (!isolated && !/@(?:requires|ensures|decreases)\b/.test(input)) return;
  const source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  function diagnostic(offset: number, message: string): Diagnostic {
    const pos = source.getLineAndCharacterOfPosition(offset);
    return { file, line: pos.line + 1, column: pos.character + 1, message };
  }

  if (isolated) {
    // Reject malformed input before the projection can drop parser recovery nodes.
    const { parseDiagnostics } = source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
    const issue = parseDiagnostics[0];
    if (issue) return diagnostic(issue.start ?? 0, ts.flattenDiagnosticMessageText(issue.messageText, '\n'));
  }
  // Account for every marker, including detached JSDoc or tags on unsupported
  // declarations. TypeScript may otherwise leave such comments unattached.
  const unbound = new Set<number>();
  // Walk parsed tokens so that regex literals and template substitutions
  // cannot put a standalone scanner out of sync with later comments.
  function comment(start: number, end: number, kind: ts.CommentKind) {
    if (kind !== ts.SyntaxKind.MultiLineCommentTrivia || !input.startsWith('/**', start)) return;
    const pattern = isolated ? /@(?:requires|ensures|decreases|snapshot)\b/g : /@(?:requires|ensures|decreases)\b/g;
    for (const match of input.slice(start, end).matchAll(pattern)) unbound.add(start + match.index);
  }
  function inspect(node: ts.Node): Diagnostic | undefined {
    if (ts.isJSDoc(node)) return;
    if (ts.isIdentifier(node) && node.text.startsWith(prefix))
      return diagnostic(node.getFullStart(), 'Reserved JSDoc helper identifier');
    if (ts.isToken(node)) {
      ts.forEachLeadingCommentRange(input, node.getFullStart(), comment);
      ts.forEachTrailingCommentRange(input, node.end, comment);
      return;
    }
    for (const child of node.getChildren(source)) {
      const problem = inspect(child);
      if (problem) return problem;
    }
  }
  const issue = inspect(source);
  if (issue) return issue;
  if (isolated) return isolate(source, unbound, diagnostic, (text) => annotate(file, text), float64);
  if (!unbound.size) return;
  const spans: {
    start: number;
    end: number;
    tag: number;
    expression: number;
    origin: number;
    length: number;
    edits: ReturnType<typeof implicationEdits>;
  }[] = [];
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
      const edits = implicationEdits(expr);
      let from = 0;
      for (const edit of edits) {
        text += expr.slice(from, edit.start) + edit.text;
        from = edit.end;
      }
      text += expr.slice(from) + ');';
      spans.push({
        start,
        end: text.length,
        tag: tag.getStart(),
        expression,
        origin: tag.tagName.end + leading.length,
        length: text.length - expression - 2,
        edits,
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
          let delta = offset - span.expression;
          if (delta >= span.length) {
            origin = span.tag;
            break;
          }
          for (const edit of span.edits) {
            if (delta < edit.start) break;
            if (delta < edit.start + edit.text.length) {
              delta = edit.start;
              break;
            }
            delta += edit.end - edit.start - edit.text.length;
          }
          origin = delta >= 0 ? span.origin + delta : span.tag;
          break;
        }
        origin -= span.end - span.start;
      }
      return { ...d, ...diagnostic(origin, d.message) };
    },
  };
}
