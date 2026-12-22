import type { MethodFields } from './field-access.js';
import { contractEdits, expressionExpected, parsesAsExpression, singleExpression } from './contract-expression.js';
import ts from 'typescript';
import { isolate } from './isolated.js';
import type { Diagnostic } from './ir.js';
import { constArrow } from './module-scope.js';
import { confused, contractName } from './module-writes.js';
import type { Parsed } from './syntax.js';

const markers = new Set(['requires', 'ensures', 'decreases']);
const prefix = '__rattlescript_js_';

// Limit suggestions to common inflections, dropped letters and swapped pairs.
// Arbitrary edit-distance matching would also reject tags such as @required.
const misspellings = new Map([['invariants', 'invariant']]);
for (const name of [...markers, 'invariant']) {
  misspellings.set(name, name);
  for (let i = 0; i < name.length; i++) {
    misspellings.set(name.slice(0, i) + name.slice(i + 1), name);
    if (i + 1 < name.length) misspellings.set(name.slice(0, i) + name[i + 1] + name[i] + name.slice(i + 2), name);
  }
}
const possibleContract = new RegExp('@(?:' + [...misspellings.keys()].join('|') + ')\\b', 'i');

export function annotate(
  file: string,
  input: string,
  isolated: boolean | 'classes' = false,
  float64 = false,
  usage?: MethodFields,
  packTypes?: ReadonlySet<string>,
): Parsed | Diagnostic | undefined {
  if (!isolated && !possibleContract.test(input)) return;
  let source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true);
  function diagnostic(offset: number, message: string): Diagnostic {
    const pos = source.getLineAndCharacterOfPosition(offset);
    return { file, line: pos.line + 1, column: pos.character + 1, message };
  }

  // Blank only the label in a parsed tag. Keeping offsets intact lets all
  // isolated projections (including mutation assertions) share one mapping.
  const labels: { start: number; end: number; clause: string }[] = [];
  if (/@ensures[ \t]+[A-Za-z_]\w*[ \t]*:/.test(input)) {
    const chars = input.split('');
    for (const statement of source.statements) {
      for (const node of ts.isClassDeclaration(statement) ? statement.members : [statement]) {
        const names = new Set<string>();
        for (const tag of ts.getJSDocTags(node)) {
          if (tag.tagName.text !== 'ensures') continue;
          const match = /^[ \t]+([A-Za-z_]\w*)[ \t]*:/.exec(input.slice(tag.tagName.end, tag.end));
          if (!match) continue;
          // Isolated projections run the JSDoc pass again. Never let a
          // second label on the same tag become a new clause in that pass.
          if (/^[ \t]*[A-Za-z_]\w*[ \t]*:/.test(input.slice(tag.tagName.end + match[0].length, tag.end)))
            return diagnostic(tag.getStart(), 'Expected one postcondition name');
          const clause = match[1]!;
          if (names.has(clause)) return diagnostic(tag.getStart(), 'Duplicate postcondition name: ' + clause);
          names.add(clause);
          labels.push({ start: tag.getStart(), end: tag.end, clause });
          chars.fill(' ', tag.tagName.end, tag.tagName.end + match[0].length);
        }
      }
    }
    input = chars.join('');
    source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true);
  }
  function labeled(d: Diagnostic) {
    if (!labels.length) return d;
    const offset = source.getPositionOfLineAndCharacter(d.line - 1, d.column - 1);
    const label = labels.find(({ start, end }) => start <= offset && offset < end);
    return label ? { ...d, clause: label.clause } : d;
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
    const pattern = isolated
      ? /@(?:requires|ensures|decreases|invariant|snapshot|reads|writes|preserves)\b/g
      : /@(?:requires|ensures|decreases|invariant)\b/g;
    for (const match of input.slice(start, end).matchAll(pattern)) unbound.add(start + match.index);
  }
  function inspect(node: ts.Node): Diagnostic | undefined {
    if (ts.isJSDoc(node)) {
      for (const tag of node.tags ?? []) {
        const name = tag.tagName.text;
        const suggestion = misspellings.get(name.toLowerCase());
        if (!suggestion || name === suggestion) continue;
        // TypeScript also parses inline mentions in prose as JSDoc tags.
        const start = tag.getStart();
        const line = input.slice(Math.max(node.pos + 3, input.lastIndexOf('\n', start) + 1), start);
        if (/^\s*\*?\s*$/.test(line))
          return diagnostic(start, 'Unknown contract tag @' + name + '. Did you mean @' + suggestion + '?');
      }
      return;
    }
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
  if (isolated) {
    const parsed = isolate(
      source,
      unbound,
      diagnostic,
      (text) => annotate(file, text),
      float64,
      usage,
      isolated === 'classes',
      packTypes,
    );
    if ('message' in parsed) return labeled(parsed);
    return { ...parsed, original: (d) => labeled(parsed.original(d)) };
  }
  if (!unbound.size) return;
  const spans: {
    start: number;
    end: number;
    tag: number;
    expression: number;
    origin: number;
    length: number;
    edits: ReturnType<typeof contractEdits>;
  }[] = [];
  const ownImplies = contractName(source, new Set(['implies']));
  let cursor = 0;
  let text = '';
  // Generated text around a concise arrow body maps to one source position.
  function wrap(inserted: string, origin: number) {
    const start = text.length;
    text += inserted;
    spans.push({ start, end: text.length, tag: origin, expression: start, origin, length: 0, edits: [] });
  }
  for (const statement of source.statements) {
    const { name, fn } = ts.isFunctionDeclaration(statement)
      ? { name: statement.name, fn: statement }
      : (constArrow(statement) ?? {});
    if (!name || !fn?.body) continue;
    const concise = ts.isBlock(fn.body) ? undefined : fn.body;
    let wrapped = false;
    for (const tag of ts.getJSDocTags(statement)) {
      const kind = tag.tagName.text;
      if (!markers.has(kind)) continue;
      unbound.delete(tag.getStart());
      const raw = input.slice(tag.tagName.end, tag.end);
      const value = typeof tag.comment === 'string' ? tag.comment.trim() : '';
      const expr = value.replace(/;$/, '').trimEnd();
      const leading = /^[ \t]+/.exec(raw)?.[0];
      // A complete one-line string literal is inert text, unless it could end
      // the comment or start another tag.
      const literals = expr.replaceAll(/"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'/g, (m) =>
        /[@\r\n\u2028\u2029]|\*\//u.test(m) ? m : '0',
      );
      if (
        !leading ||
        !raw.startsWith(value, leading.length) ||
        !singleExpression(literals) ||
        !parsesAsExpression(expr)
      )
        return diagnostic(tag.getStart(), expressionExpected(kind));

      const brace = fn.body.getStart() + (concise ? 0 : 1);
      text += input.slice(cursor, brace);
      cursor = brace;
      if (concise && !wrapped) wrap('{', brace);
      wrapped = true;
      const start = text.length;
      text += prefix + kind + '(';
      if (kind === 'ensures') {
        const resultType = 'ReturnType<typeof ' + name.text + '>';
        text += file.endsWith('.ts')
          ? '(result: ' + resultType + ') => '
          : '/** @param {' + resultType + '} result */ (result) => ';
      }
      const expression = text.length;
      const edits = contractEdits(expr);
      if (ownImplies && /\bimplies\s*\(/.test(expr)) return diagnostic(tag.getStart(), confused(ownImplies));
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
    if (concise && wrapped) {
      wrap('return ', cursor);
      text += input.slice(cursor, concise.end);
      cursor = concise.end;
      wrap(';}', cursor);
    }
  }
  // Class contracts are checked by a separate pass with the isolated method checker.
  for (const offset of unbound)
    if (!source.statements.some((s) => ts.isClassDeclaration(s) && s.pos <= offset && offset < s.end))
      return diagnostic(offset, 'Expected a contract tag on a top-level function or const arrow function');
  if (!spans.length) return;
  text += input.slice(cursor);
  const end = text.length;
  text +=
    '\nimport { ' +
    [...markers].map((name) => name + ' as ' + prefix + name).join(', ') +
    " } from '@rattlescript/core';\n";
  let generated: ts.SourceFile | undefined;
  return {
    text,
    bind(ast) {
      generated = ast;
    },
    original(d) {
      generated ??= ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false);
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
      return labeled({ ...d, ...diagnostic(origin, d.message) });
    },
  };
}
