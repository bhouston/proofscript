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

export const extensionOf = (path: string) => /\.\w+$/.exec(path)?.[0];
