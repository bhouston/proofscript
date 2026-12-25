import { errorChecks } from './error-budget.js';
import { basename } from 'node:path';
import ts from 'typescript';
import {
  declaredName,
  isArray,
  isCollection,
  isNullable,
  sortParts,
  sourceNames,
  type Diagnostic,
  type Expr,
  type Fn,
  type Location,
  type Shape,
} from './ir.js';
import type { Parsed } from './syntax.js';

function scalar(name: string, sort: string): string {
  if (isNullable(sort)) {
    const { base, ...nil } = sortParts(sort);
    const missing = (['null', 'undefined'] as const).filter((value) => nil[value]);
    return [...missing.map((value) => `${name} === ${value}`), `(${scalar(name, base!)})`].join(' || ');
  }
  switch (sort) {
    case 'number':
      return `globalThis.Number.isSafeInteger(${name})`;
    case 'float64':
      return `typeof ${name} === "number"`;
    case 'float32':
      return `typeof ${name} === "number" && globalThis.Object.is(globalThis.Math.fround(${name}), ${name})`;
    default:
      return `typeof ${name} === "${sort}"`;
  }
}

// Emit only the executable fragment. In particular, a verified specification
// call cannot be retained because its definition is erased from the module.
function predicate(e: Expr): string | undefined {
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
  switch (e.kind) {
    case 'literal':
      if (e.value === -Infinity) return '(-globalThis.Infinity)';
      if (typeof e.value === 'number' && !Number.isFinite(e.value)) return `globalThis.${e.value}`;
      if (Object.is(e.value, -0)) return '(-0)';
      if (typeof e.value === 'string') return JSON.stringify(e.value);
      return String(e.value) + (typeof e.value === 'bigint' ? 'n' : '');
    case 'var':
      return sourceNames(e.name);
    case 'length':
      return sourceNames(e.name) + '.length';
    case 'index': {
      const i = predicate(e.index);
      return i && `${sourceNames(e.name)}[${i}]`;
    }
    case 'convert':
      return predicate(e.operand);
    case 'unary': {
      const value = predicate(e.operand);
      return value && `(${e.op}(${value}))`;
    }
    case 'binary': {
      const a = predicate(e.left);
      const b = predicate(e.right);
      if (!a || !b) return;
      return e.op === 'is' ? `globalThis.Object.is(${a}, ${b})` : `(${a} ${e.op} ${b})`;
    }
    case 'conditional': {
      const a = predicate(e.test);
      const b = predicate(e.yes);
      const c = predicate(e.else);
      return a && b && c && `(${a} ? ${b} : ${c})`;
    }
    case 'binding': {
      const value = predicate(e.value);
      const body = predicate(e.body);
      return value && body && `((${e.name}) => ${body})(${value})`;
    }
    case 'string': {
      const [receiver, ...args] = e.args.map(predicate);
      if (!receiver || args.includes(undefined)) return;
      if (e.method === 'String') return `globalThis.String(${receiver})`;
      if (e.method === 'length') return `${receiver}.length`;
      if (e.method === 'index') return `${receiver}[${args[0]}]`;
      if (e.regex) return `${e.regex}.test(${receiver})`;
      return `${receiver}.${e.method}(${args.join(', ')})`;
    }
    case 'iterate': {
      // Call the intrinsic, never a method an argument could override.
      const body = predicate(e.body);
      if (!body || e.method === 'map') return;
      const params = e.position ? `${e.element}, ${e.position}` : e.element;
      // The clause nests its scopes in the same way, so each name can shadow again.
      return sourceNames(`globalThis.Array.prototype.${e.method}.call(${e.name}, (${params}) => `) + `${body})`;
    }
    case 'math': {
      if (errorChecks.includes(e.method)) return;
      const args = e.args.map(predicate);
      if (args.includes(undefined)) return;
      const owner = e.method.startsWith('is') ? 'Number' : 'Math';
      return `globalThis.${owner}.${e.method}(${args.join(', ')})`;
    }
  }
}

// Insert guards only in the JavaScript output. Leave the proof AST and
// declaration emitter untouched, and preserve names and default exports.
export function guardExports(javascript: string, functions: Fn[], parsed: Parsed) {
  const source = ts.createSourceFile('output.js', javascript, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const diagnostics: Diagnostic[] = [];
  const scans: string[] = [];
  let output = '';
  let cursor = 0;
  for (const node of source.statements) {
    if (
      !ts.isFunctionDeclaration(node) ||
      !node.name ||
      !node.body ||
      !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export)
    )
      continue;
    const fn = functions.find((f) => declaredName(f.name) === node.name!.text)!;
    const error = (loc: Location, message: string) => parsed.original({ ...loc, message });
    const failure = (loc: Location, message: string) => {
      const d = error(loc, message);
      return `throw new globalThis.TypeError(${JSON.stringify(`${basename(d.file)}:${d.line}:${d.column} ${node.name!.text} ${message}`)});`;
    };
    if (
      functions.some((f) => declaredName(f.name) === 'globalThis') ||
      node.parameters.some((p) => p.name.getText() === 'globalThis') ||
      node.body.statements.some(
        (s) =>
          ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText() === 'globalThis'),
      )
    ) {
      diagnostics.push(error(fn.loc, 'Checked exports cannot shadow globalThis'));
      continue;
    }
    const inputs = [...new Set(fn.params.map((p) => p.name.split('.')[0]!))];
    if (
      fn.params.some(
        (p) =>
          (p.range ?? isCollection(p.sort)) ||
          (p.name.includes('.') && !fn.records?.some((r) => p.name.startsWith(r.name + '.'))),
      ) ||
      node.parameters.length !== inputs.length ||
      inputs.some((name, i) => name !== node.parameters[i].name.getText())
    ) {
      diagnostics.push(error(fn.loc, 'Checked exports require scalar or readonly array parameters'));
      continue;
    }
    const offset = node.body.getStart() + 1;
    const checks: string[] = [];
    // A record argument must be an object whose fields are own data
    // properties. Accessors are rejected before any field is read.
    const record = (path: string, shape: Shape) => {
      const fail = failure(fn.loc, 'invalid argument ' + path);
      checks.push(`if (typeof ${path} !== "object" || ${path} === null) ${fail}`);
      for (const { name, sort } of shape) {
        const cell = `globalThis.Object.getOwnPropertyDescriptor(${path}, ${JSON.stringify(name)})`;
        const value = path + '.' + name;
        checks.push(
          `if (!${cell} || !globalThis.Object.hasOwn(${cell}, "value")) ${failure(fn.loc, 'invalid argument ' + value)}`,
        );
        if (typeof sort === 'string')
          checks.push(`if (!(${scalar(value, sort)})) ${failure(fn.loc, 'invalid argument ' + value)}`);
        else record(value, sort);
      }
    };
    for (const shape of fn.records ?? []) record(shape.name, shape.sort as Shape);
    for (const p of fn.params) {
      if (p.name.includes('.')) continue;
      const fail = failure(fn.loc, 'invalid argument ' + p.name);
      if (isArray(p.sort)) {
        scans.push(node.name.text + '.' + p.name);
        const check = scalar('__rattlescript_cell.value', p.sort.slice(0, -2));
        checks.push(
          `if (!globalThis.Array.isArray(${p.name})) ${fail}`,
          `for (let __rattlescript_i = 0; __rattlescript_i < ${p.name}.length; __rattlescript_i++) {
        const __rattlescript_cell = globalThis.Object.getOwnPropertyDescriptor(${p.name}, __rattlescript_i);
        if (!__rattlescript_cell || !globalThis.Object.hasOwn(__rattlescript_cell, "value") || !(${check})) ${fail}
    }`,
        );
      } else checks.push(`if (!(${scalar(p.name, p.sort)})) ${fail}`);
    }
    for (const req of fn.requires) {
      const expr = predicate(req);
      if (!expr) diagnostics.push(error(req.loc, 'Unsupported precondition in checked export ' + fn.name));
      else checks.push(`if (!(${expr})) ${failure(req.loc, 'precondition failed')}`);
    }
    output += javascript.slice(cursor, offset);
    if (checks.length) output += '\n    ' + checks.join('\n    ');
    cursor = offset;
  }
  return { javascript: output + javascript.slice(cursor), diagnostics, scans };
}
