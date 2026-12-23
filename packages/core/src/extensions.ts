import { resolve } from 'node:path';

// Every test of a file extension. A file of another kind is not a source file.
export const declarationFile = /\.d\.[cm]?ts$/;
export const typescriptFile = /(?<!\.d)\.(?:[cm]?ts|tsx)$/;
export const javascriptFile = /\.(?:[cm]?js|jsx)$/;
export const implementationFile = (path: string) => typescriptFile.test(path) || javascriptFile.test(path);

/** Whether TypeScript compiles `source` to `target`. The `jsx` option chooses between .js and .jsx for a .tsx file. */
export function compilesTo(source: string, target: string) {
  const compiled = source.replace(typescriptFile, (extension) => extension.replace('t', 'j'));
  return compiled !== source && (compiled === target || compiled === target + 'x');
}

/** Whether an import names a file by its place, as in `./b`, `..` or `../a/b.js`. */
export const relativePath = (name: string) => /^\.\.?(?:\/|$)/.test(name);

/**
 * What an import path without an extension can mean. Tools differ in the extensions they know and in their order,
 * but all of them look for a file before they look in a folder of the same name.
 */
export function pathCandidates(base: string) {
  const typescript = ['.ts', '.tsx', '.mts', '.cts'];
  const others = ['.js', '.jsx', '.mjs', '.cjs', '.json', '.node', '.wasm'];
  const index = resolve(base, 'index');
  const files = [...typescript, ...others].map((extension) => base + extension);
  const sources = typescript.map((extension) => index + extension);
  const folder = others.map((extension) => index + extension);
  return {
    means: (target: string) => implementationFile(target) && [...files, ...sources, ...folder].includes(target),
    /** The first other file that a tool could load in place of `target`. */
    rival: (target: string, exists: (path: string) => boolean) =>
      [base, ...files, resolve(base, 'package.json'), ...folder, ...(files.includes(target) ? [] : sources)].find(
        (path) => path !== target && exists(path),
      ),
  };
}

export const extensionOf = (path: string) => /\.\w+$/.exec(path)?.[0];
