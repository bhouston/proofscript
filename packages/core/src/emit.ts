import { isLemma, proofOnly } from './syntax.js';
import ts from 'typescript';

export const markers = new Set([
  'IncreasingBigInt',
  'GrowingStep',
  'int',
  'float64',
  'float32',
  'requires',
  'ensures',
  'assert',
  'invariant',
  'decreases',
  'forall',
  'exists',
]);

/** Emit a verified standalone module. The checker must own the original AST. */
export function emit(source: ts.SourceFile, checker: ts.TypeChecker): { javascript: string; declarations: string } {
  // Collect local import symbols before visiting bodies. The normalizer appends
  // its import, and a spelling alone cannot distinguish an alias or shadow.
  const imports = new Set<ts.ImportDeclaration>();
  const bindings = new Set<ts.Symbol>();
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node)) continue;
    const names = node.importClause?.namedBindings;
    if (!ts.isStringLiteral(node.moduleSpecifier) || !names || !ts.isNamedImports(names) || node.importClause?.name) {
      throw new Error('Only named contract imports can be erased');
    }
    for (const spec of names.elements) {
      const binding = checker.getSymbolAtLocation(spec.name);
      if (
        !binding ||
        (node.moduleSpecifier.text === '@rattlescript/core'
          ? !markers.has((spec.propertyName ?? spec.name).text)
          : !checker.getAliasedSymbol(binding).declarations?.some(proofOnly))
      )
        throw new Error('Unrecognized contract import');
      bindings.add(binding);
    }
    imports.add(node);
  }

  const erase: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const visit: ts.Visitor = (node) => {
      if (
        ts.isTypeReferenceNode(node) &&
        ts.isIdentifier(node.typeName) &&
        ['int', 'float32', 'float64'].includes(node.typeName.text)
      ) {
        const binding = checker.getSymbolAtLocation(node.typeName);
        if (binding && bindings.has(binding)) return context.factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
      }
      if ((ts.isVariableStatement(node) || ts.isFunctionDeclaration(node)) && proofOnly(node)) return undefined;
      if (ts.isImportDeclaration(node) && imports.has(node)) return undefined;
      if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
        const binding = checker.getSymbolAtLocation(node.expression.expression);
        if (binding && (bindings.has(binding) || (binding.valueDeclaration && isLemma(binding.valueDeclaration)))) {
          // An unbraced branch needs a statement even when its only effect
          // was an assertion. Keep the branch and its condition intact.
          return ts.isBlock(node.parent) ? undefined : context.factory.createBlock([]);
        }
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (file) => ts.visitEachChild(file, visit, context);
  };
  const transformed = ts.transform(source, [erase]);
  let text: string;
  try {
    text = ts
      .createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
      .printFile(transformed.transformed[0]);
  } finally {
    transformed.dispose();
  }

  const options: ts.TranspileOptions = {
    fileName: 'module.ts',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleDetection: ts.ModuleDetectionKind.Force,
      newLine: ts.NewLineKind.LineFeed,
    },
    reportDiagnostics: true,
  };
  const js = ts.transpileModule(text, options);
  const dts = ts.transpileDeclaration(text, options);
  for (const output of [js, dts]) {
    const error = output.diagnostics?.find((d) => d.category === ts.DiagnosticCategory.Error);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  return { javascript: js.outputText, declarations: dts.outputText };
}
