import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface Range {
  min: number;
  max: number;
}
export interface ReadMethod extends Range {
  width: number;
}
export interface Library {
  fields: Map<string, Range>;
  methods: Map<string, ReadMethod>;
}
export type Libraries = Map<string, Library>;

export function contractPath(name: string) {
  if (name === 'dom' || name === 'node')
    return fileURLToPath(new URL('../contracts/' + name + '/index.d.ts', import.meta.url));
  if (!name.endsWith('.d.ts')) throw new Error('Expected dom, node or a .d.ts path');
  return resolve(name);
}

// A deliberately small, data-only vocabulary. Invalid definitions must never
// turn into assumptions by silently dropping unknown or misspelled tags.
export function loadLibraries(sources: ts.SourceFile[]): Libraries {
  const libs: Libraries = new Map();
  for (const source of sources) {
    function reject(node: ts.Node, reason: string): never {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      throw new Error(source.fileName + ':' + line + ' ' + reason);
    }
    for (const node of source.statements) {
      if (
        !ts.isInterfaceDeclaration(node) ||
        node.typeParameters ||
        node.heritageClauses ||
        node.modifiers ||
        !node.members.length
      )
        reject(node, 'Expected an ambient interface with members');
      const name = node.name.text;
      if (libs.has(name)) reject(node, 'Duplicate interface ' + name);
      const lib: Library = { fields: new Map(), methods: new Map() };
      libs.set(name, lib);
      for (const member of node.members) {
        if (
          (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) ||
          !ts.isIdentifier(member.name) ||
          member.type?.kind !== ts.SyntaxKind.NumberKeyword ||
          member.questionToken
        )
          reject(member, 'Expected a required numeric field or read method');
        const key = member.name.text;
        if (lib.fields.has(key) || lib.methods.has(key)) reject(member, 'Duplicate member ' + key);
        const tags = ts.getJSDocTags(member);
        const range = tags.find((tag) => tag.tagName.text === 'range')?.comment;
        const pair = typeof range === 'string' && /^(-?\d+)\s+(-?\d+)$/.exec(range.trim());
        if (!pair) reject(member, 'Expected @range min max');
        const min = Number(pair[1]),
          max = Number(pair[2]);
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max)
          reject(member, 'Invalid safe integer range');
        if (ts.isPropertySignature(member)) {
          if (tags.length !== 1 || !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword))
            reject(member, 'Expected readonly property with only @range');
          lib.fields.set(key, { min, max });
        } else {
          const param = member.parameters[0];
          const reads = tags.find((tag) => tag.tagName.text === 'reads')?.comment;
          const width = Number(reads);
          if (
            tags.length !== 2 ||
            typeof reads !== 'string' ||
            !/^\d+$/.test(reads.trim()) ||
            !Number.isSafeInteger(width) ||
            width < 1 ||
            member.typeParameters ||
            member.parameters.length !== 1 ||
            !ts.isIdentifier(param.name) ||
            param.name.text === 'this' ||
            param.type?.kind !== ts.SyntaxKind.NumberKeyword ||
            param.questionToken ||
            param.dotDotDotToken ||
            param.initializer
          )
            reject(member, 'Expected @reads width and a single required numeric offset');
          lib.methods.set(key, { width, min, max });
        }
      }
      if (lib.methods.size && (!lib.fields.has('length') || lib.fields.get('length')!.min < 0))
        reject(node, 'Read methods require a nonnegative length field');
    }
    if (!source.statements.length) reject(source, 'Empty contract pack');
  }
  return libs;
}
