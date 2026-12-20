import { externalMethod, type ExternalMethod } from './external.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface Range {
  min: number;
  max: number;
}
export interface ReadMethod extends Range {
  width: number;
  encoding?: 'le' | 'be' | 'view';
  lengthField?: 'byteLength';
  littleEndian?: boolean;
}
export interface Library {
  elements?: Range;
  intrinsics?: Set<string>;
  fields: Map<string, Range>;
  methods: Map<string, ReadMethod>;
  external: Map<string, ExternalMethod>;
}
export type Libraries = Map<string, Library>;

export function contractPath(name: string) {
  if (name === 'es' || name === 'dom' || name === 'node')
    return fileURLToPath(new URL('../contracts/' + name + '/index.d.ts', import.meta.url));
  if (!name.endsWith('.d.ts')) throw new Error('Expected es, dom, node or a .d.ts path');
  return resolve(name);
}

function numericParameter(p: ts.ParameterDeclaration) {
  return (
    ts.isIdentifier(p.name) &&
    p.name.text !== 'this' &&
    p.type?.kind === ts.SyntaxKind.NumberKeyword &&
    !p.questionToken &&
    !p.dotDotDotToken &&
    !p.initializer
  );
}

function validIntrinsic(receiver: string, key: string, member: ts.MethodSignature | ts.PropertySignature) {
  if (ts.isPropertySignature(member))
    return (
      receiver === 'NumberConstructor' &&
      ['MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER'].includes(key) &&
      member.type?.kind === ts.SyntaxKind.NumberKeyword &&
      member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
    );
  if (member.typeParameters) return false;
  const args = member.parameters;
  if (receiver === 'NumberConstructor')
    return (
      ['isFinite', 'isInteger', 'isSafeInteger', 'isNaN'].includes(key) &&
      member.type?.kind === ts.SyntaxKind.BooleanKeyword &&
      args.length === 1 &&
      numericParameter(args[0])
    );
  if (member.type?.kind !== ts.SyntaxKind.NumberKeyword) return false;
  if (key === 'min' || key === 'max') {
    const rest = args[0];
    return (
      (args.length === 1 &&
        rest.dotDotDotToken &&
        rest.type &&
        ts.isArrayTypeNode(rest.type) &&
        rest.type.elementType.kind === ts.SyntaxKind.NumberKeyword) ||
      (args.length === 2 && args.every(numericParameter))
    );
  }
  return (
    ['abs', 'floor', 'ceil', 'round', 'sign', 'trunc', 'imul', 'clz32'].includes(key) &&
    args.length === (key === 'imul' ? 2 : 1) &&
    args.every(numericParameter)
  );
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
    // TypeScript can silently detach a JSDoc block, e.g. when a second
    // block intervenes. A lost precondition would make calls unsound.
    const unbound = new Set<number>();
    const scanner = ts.createScanner(ts.ScriptTarget.ES2022, false, ts.LanguageVariant.Standard, source.text);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token !== ts.SyntaxKind.MultiLineCommentTrivia || !scanner.getTokenText().startsWith('/**')) continue;
      for (const match of scanner.getTokenText().matchAll(/@(?:requires|ensures|float64)\b/g))
        unbound.add(scanner.getTokenPos() + match.index);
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
      const lib: Library = { fields: new Map(), methods: new Map(), external: new Map() };
      if (name === 'Math' || name === 'NumberConstructor') lib.intrinsics = new Set();
      const pending = new Map<string, ts.MethodSignature>();
      libs.set(name, lib);
      const tagsOnType = ts.getJSDocTags(node);
      if (tagsOnType.length) {
        const tag = tagsOnType[0];
        const bounds = typeof tag.comment === 'string' && /^(-?\d+)\s+(-?\d+)$/.exec(tag.comment.trim());
        if (tagsOnType.length !== 1 || tag.tagName.text !== 'elements' || !bounds)
          reject(node, 'Expected @elements min max');
        const min = Number(bounds[1]),
          max = Number(bounds[2]);
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max)
          reject(node, 'Invalid element range');
        lib.elements = { min, max };
      }
      let hasIndex = false;
      for (const member of node.members) {
        const tags = ts.getJSDocTags(member);
        if (ts.isIndexSignatureDeclaration(member)) {
          if (
            !lib.elements ||
            hasIndex ||
            tags.length ||
            member.parameters.length !== 1 ||
            !numericParameter(member.parameters[0]) ||
            member.type.kind !== ts.SyntaxKind.NumberKeyword ||
            !member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)
          )
            reject(member, 'Expected one readonly numeric index signature with @elements');
          hasIndex = true;
          continue;
        }
        if (
          (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) ||
          !ts.isIdentifier(member.name) ||
          member.questionToken
        )
          reject(member, 'Expected a required field or method');
        const key = member.name.text;
        if (lib.fields.has(key) || lib.methods.has(key) || pending.has(key) || lib.intrinsics?.has(key))
          reject(member, 'Duplicate member ' + key);
        if (
          ts.isMethodSignature(member) &&
          tags.some((t) => t.tagName.text === 'requires' || t.tagName.text === 'ensures')
        ) {
          for (const tag of tags) unbound.delete(tag.getStart(source));
          pending.set(key, member);
          continue;
        }
        if (lib.intrinsics) {
          if (
            tags.length !== 1 ||
            tags[0].tagName.text !== 'intrinsic' ||
            tags[0].comment ||
            !validIntrinsic(name, key, member)
          )
            reject(member, 'Invalid ' + name + ' intrinsic');
          lib.intrinsics.add(key);
          continue;
        }
        if (member.type?.kind !== ts.SyntaxKind.NumberKeyword)
          reject(member, 'Expected a numeric field or read method');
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
          const reads = tags.find((tag) => tag.tagName.text === 'reads')?.comment;
          const width = Number(reads);
          const encodingTag = tags.find((tag) => tag.tagName.text === 'encoding');
          const [offset, endian] = member.parameters;
          if (
            tags.length !== (encodingTag ? 3 : 2) ||
            typeof reads !== 'string' ||
            !/^\d+$/.test(reads.trim()) ||
            !Number.isSafeInteger(width) ||
            width < 1 ||
            width > 4 ||
            member.typeParameters ||
            !offset ||
            !numericParameter(offset) ||
            member.parameters.length > 2 ||
            (endian &&
              (name !== 'DataView' ||
                !ts.isIdentifier(endian.name) ||
                !endian.questionToken ||
                endian.type?.kind !== ts.SyntaxKind.BooleanKeyword ||
                endian.initializer ||
                endian.dotDotDotToken))
          )
            reject(member, 'Expected @reads width and a single required numeric offset');
          const spec: ReadMethod = { width, min, max };
          if (encodingTag) {
            const encoding = encodingTag.comment;
            if (encoding !== 'le' && encoding !== 'be' && encoding !== 'view')
              reject(member, 'Expected @encoding le, be or view');
            if (![1, 2, 4].includes(width)) reject(member, 'Expected @encoding width 1, 2 or 4');
            const modulus = 256 ** width;
            if (!((min === 0 && max === modulus - 1) || (min === -modulus / 2 && max === modulus / 2 - 1)))
              reject(member, 'Integer range does not match @encoding width');
            if (
              (encoding === 'view') !== (name === 'DataView') ||
              Boolean(endian) !== (encoding === 'view' && width > 1)
            )
              reject(member, 'Incompatible @encoding and byte order parameter');
            if (lib.elements && (lib.elements.min !== 0 || lib.elements.max !== 255))
              reject(member, 'Encoded reads require unsigned byte elements');
            spec.encoding = encoding;
          }
          if (name === 'DataView') spec.lengthField = 'byteLength';
          if (endian) spec.littleEndian = true;
          lib.methods.set(key, spec);
        }
      }
      // Resolve this.field after all fields have been declared.
      for (const [key, member] of pending) lib.external.set(key, externalMethod(name + '.' + key, member, lib, reject));
      if (lib.elements && (lib.fields.get('length')?.min ?? -1) < 0)
        reject(node, 'Indexed reads require a nonnegative length field');
      if (lib.methods.size) {
        const field = name === 'DataView' ? 'byteLength' : 'length';
        const range = lib.fields.get(field);
        if (!range || range.min < 0) reject(node, 'Read methods require a nonnegative ' + field + ' field');
      }
    }
    for (const offset of unbound) {
      const line = source.getLineAndCharacterOfPosition(offset).line + 1;
      throw new Error(source.fileName + ':' + line + ' Expected a contract tag on a method');
    }
    if (!source.statements.length) reject(source, 'Empty contract pack');
  }
  return libs;
}
