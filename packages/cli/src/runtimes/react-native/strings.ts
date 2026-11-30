import type { StringEntry } from '../api.js';

type Ts = typeof import('ts-morph').ts;

/**
 * A JS/TS file read as string tables: top-level object literals whose leaves are all strings, nested in objects and
 * arrays or not (`items: ['a', 'b']` is `items.0`, `items.1`), and nothing else that runs (imports, types and exports
 * of those objects are fine). Undefined for any other file, so a module that computes anything is never mistaken for
 * one; `{ why }` for a file of such objects with a leaf that is not a string, so the caller can say why it counts whole.
 */
export const readStringTable = async (source: string, file: string): Promise<StringEntry[] | { why: string } | undefined> => {
  // The compiler is loaded only when a changed file might be a table.
  if (!source.includes('{')) return undefined;
  const { ts } = await import('ts-morph');
  const kind = /\.[cm]?tsx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?jsx?$/.test(file) ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, kind);
  const entries: StringEntry[] = [];
  let tables = 0;
  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) continue;
    if (ts.isExportDeclaration(statement)) {
      // `export { en }` names a table; `export * from` re-exports a module, which is code.
      if (statement.moduleSpecifier && !statement.isTypeOnly) return undefined;
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      const value = unwrap(ts, statement.expression);
      if (ts.isIdentifier(value)) continue;
      if (!ts.isObjectLiteralExpression(value)) return undefined;
      const why = flatten(ts, value, 'default', [], entries);
      if (why) return { why };
      tables++;
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        const value = d.initializer && unwrap(ts, d.initializer);
        if (!value || !ts.isIdentifier(d.name) || !ts.isObjectLiteralExpression(value)) return undefined;
        const why = flatten(ts, value, d.name.text, [], entries);
        if (why) return { why };
        tables++;
      }
      continue;
    }
    return undefined;
  }
  return tables && entries.length ? entries : undefined;
};

/** `x as const`, `x satisfies T`, `<T>x` and `(x)` are x. */
const unwrap = (ts: Ts, node: import('ts-morph').ts.Expression): import('ts-morph').ts.Expression => {
  let n = node;
  while (ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n) || ts.isParenthesizedExpression(n)) n = n.expression;
  return n;
};

type Node = import('ts-morph').ts.Expression;

/** Why a value of a table is not one (`tips.count is a number`), or nothing when every leaf in it is a string. */
const leaf = (ts: Ts, node: Node, table: string, key: string[], out: StringEntry[]): string | undefined => {
  const value = unwrap(ts, node);
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
    out.push({ table, key, value: value.text });
    return undefined;
  }
  if (ts.isObjectLiteralExpression(value)) return flatten(ts, value, table, key, out);
  // A list of tips or steps reads as its strings by position (trial run 32: one array made the whole file code).
  if (ts.isArrayLiteralExpression(value)) {
    for (const [i, item] of value.elements.entries()) {
      if (ts.isSpreadElement(item) || ts.isOmittedExpression(item)) return `${[table, ...key].join('.')} spreads or skips an item`;
      const why = leaf(ts, item, table, [...key, String(i)], out);
      if (why) return why;
    }
    return undefined;
  }
  const what = ts.isTemplateExpression(value) ? 'a template with a placeholder' : ts.isNumericLiteral(value) ? 'a number' : 'not a string';
  return `${[table, ...key].join('.')} is ${what}`;
};

const flatten = (ts: Ts, obj: import('ts-morph').ts.ObjectLiteralExpression, table: string, prefix: string[], out: StringEntry[]): string | undefined => {
  for (const p of obj.properties) {
    // Another table spread in is read where it is written, when it changes.
    if (ts.isSpreadAssignment(p)) continue;
    if (!ts.isPropertyAssignment(p)) return `${[table, ...prefix].join('.')} has a method or shorthand`;
    const name = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name) ? p.name.text : undefined;
    if (name === undefined) return `${[table, ...prefix].join('.')} has a computed key`;
    const why = leaf(ts, p.initializer, table, [...prefix, name], out);
    if (why) return why;
  }
  return undefined;
};
