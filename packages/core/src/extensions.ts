// Every test of a file extension. A file of another kind is not a source file.
export const declarationFile = /\.d\.[cm]?ts$/;
export const typescriptFile = /(?<!\.d)\.[cm]?ts$/;
export const javascriptFile = /\.[cm]?js$/;
export const implementationFile = (path: string) => typescriptFile.test(path) || javascriptFile.test(path);

/** The JavaScript file that TypeScript writes for a source file. */
export const compiledPath = (path: string) => path.replace(typescriptFile, (extension) => extension.replace('t', 'j'));

export const extensionOf = (path: string) => /\.\w+$/.exec(path)?.[0];
