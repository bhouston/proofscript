import ts from 'typescript';
import { contractClass } from './methods.js';

// The isolated method checker reads JavaScript with JSDoc types. Rewrite the
// contract classes of a TypeScript module into that form: move each type
// annotation into JSDoc and drop TypeScript-only modifiers. Everything else in
// the module is omitted, so methods can only use these classes. `origin` maps an
// offset in the generated text back to the TypeScript source.
const type = (node: ts.TypeNode) => node.getText().replace(/\s+/g, ' ');

export function classesAsJavaScript(
  source: ts.SourceFile,
): { text: string; origin: (offset: number) => number } | { unsupported: ts.Node } {
  const classes = source.statements.filter(contractClass);
  // An optional field or parameter may be undefined, unlike its JSDoc type, and
  // a parameter property declares a field that JavaScript would not.
  for (const cls of classes)
    for (const member of cls.members) {
      const optional = [member, ...(ts.isFunctionLike(member) ? member.parameters : [])].find(
        (node) =>
          ((ts.isPropertyDeclaration(node) || ts.isParameter(node)) && node.questionToken) ||
          ts.isParameterPropertyDeclaration(node, member),
      );
      if (optional) return { unsupported: optional };
    }
  // Sorted edits on the original text: replace [start, end) with text.
  const edits: { start: number; end: number; text: string }[] = [];
  const remove = (node: ts.Node, from = node.getStart()) => edits.push({ start: from, end: node.end, text: '' });
  // Add tags to the last JSDoc block, or create one before the declaration.
  function document(node: ts.Node, tags: string[]) {
    const doc = ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc).at(-1);
    const lines = tags.map((t) => ' * ' + t + '\n').join('');
    if (doc) edits.push({ start: doc.end - 2, end: doc.end - 2, text: '\n' + lines + ' ' });
    else edits.push({ start: node.getStart(), end: node.getStart(), text: '/**\n' + lines + ' */\n' });
  }
  const typeOnly = new Set([
    ts.SyntaxKind.PublicKeyword,
    ts.SyntaxKind.PrivateKeyword,
    ts.SyntaxKind.ProtectedKeyword,
    ts.SyntaxKind.ReadonlyKeyword,
    ts.SyntaxKind.OverrideKeyword,
    ts.SyntaxKind.AbstractKeyword,
  ]);
  function modifiers(node: ts.Node) {
    for (const m of ts.getModifiers(node as ts.HasModifiers) ?? [])
      if (typeOnly.has(m.kind)) edits.push({ start: m.getStart(), end: m.end, text: '' });
  }
  for (const cls of classes) {
    for (const clause of cls.heritageClauses ?? [])
      if (clause.token === ts.SyntaxKind.ImplementsKeyword) remove(clause);
    modifiers(cls);
    for (const member of cls.members) {
      modifiers(member);
      if (ts.isPropertyDeclaration(member)) {
        // An optional field may be undefined. Keep `?` so the projection fails to parse.
        if (member.exclamationToken) remove(member.exclamationToken);
        if (member.type) {
          document(member, ['@type {' + type(member.type) + '}']);
          remove(member.type, member.type.getFullStart() - 1);
        }
        continue;
      }
      if (!ts.isMethodDeclaration(member) && !ts.isConstructorDeclaration(member) && !ts.isAccessor(member)) continue;
      const tags: string[] = [];
      for (const param of member.parameters) {
        if (!param.type) continue;
        tags.push('@param {' + type(param.type) + '} ' + param.name.getText());
        remove(param.type, param.type.getFullStart() - 1);
      }
      if (member.type) {
        tags.push('@returns {' + type(member.type) + '}');
        remove(member.type, member.type.getFullStart() - 1);
      }
      document(member, tags);
    }
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  // Copied text maps offset by offset; inserted text maps to where it was inserted.
  const segments: { from: number; origin: number; span: number }[] = [];
  let text = '';
  for (const cls of classes) {
    let cursor = cls.getFullStart();
    const append = (chunk: string, origin: number, copied: boolean) => {
      segments.push({ from: text.length, origin, span: copied ? chunk.length : 0 });
      text += chunk;
    };
    for (const edit of edits) {
      if (edit.start < cursor || edit.end > cls.end) continue;
      append(source.text.slice(cursor, edit.start), cursor, true);
      append(edit.text, edit.start, false);
      cursor = edit.end;
    }
    append(source.text.slice(cursor, cls.end) + '\n', cursor, true);
  }
  return {
    text,
    origin(offset: number) {
      const segment = segments.findLast((s) => s.from <= offset)!;
      return segment.origin + Math.min(offset - segment.from, segment.span);
    },
  };
}
