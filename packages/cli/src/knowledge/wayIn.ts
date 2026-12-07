/**
 * What in the source can open a route, beyond the `navigation.navigate('X')` calls `collectNavigationEdges` reads:
 * the route's name written where a navigation may take it (a ternary handed to `resetTo`, a tab bar's `route:`, a
 * deep link's `screens:` key), and whether a route or a way to it only exists in a development build (`__DEV__`, an
 * environment check, React Native's dev menu). Case coverage leaves a screen nothing opens out of its figure, and says why.
 */
import { Node, type SourceFile, SyntaxKind, ts } from 'ts-morph';

import type { RouteMention } from './types.js';

type Build = 'dev' | 'prod' | undefined;

const PROD_WORD = /^(prod|production|release|live)$/i;
const DEV_WORD = /^(dev|develop|development|debug|local|staging|stage|qa|test|testing)$/i;
const ENV_NAME = /(^|[._])(env|environment|node_env|app_env|stage|variant|flavor|build_?type)$/i;
const DEV_FLAG = /(^|\.)(__DEV__|is_?dev(elopment)?|is_?debug|debug|dev_?mode|is_?dev_?build)$/i;

const unwrap = (node: Node): Node => (Node.isParenthesizedExpression(node) ? unwrap(node.getExpression()) : node);

const literalText = (node: Node): string | undefined =>
  Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node) ? node.getLiteralValue() : undefined;

const flip = (b: Build): Build => (b === 'dev' ? 'prod' : b === 'prod' ? 'dev' : undefined);

/** Which build a condition holds in: `dev` (`__DEV__`, `ENV !== 'prod'`), `prod`, or undefined when it is about something else. */
export const buildOf = (condition: Node): Build => {
  const node = unwrap(condition);
  if (Node.isPrefixUnaryExpression(node) && node.getOperatorToken() === SyntaxKind.ExclamationToken) return flip(buildOf(node.getOperand()));
  if (Node.isIdentifier(node) || Node.isPropertyAccessExpression(node)) return DEV_FLAG.test(node.getText()) ? 'dev' : undefined;
  if (!Node.isBinaryExpression(node)) return undefined;
  const op = node.getOperatorToken().getKind();
  if (op === SyntaxKind.AmpersandAmpersandToken) {
    const [l, r] = [buildOf(node.getLeft()), buildOf(node.getRight())];
    return l ?? r;
  }
  if (op === SyntaxKind.BarBarToken) {
    const [l, r] = [buildOf(node.getLeft()), buildOf(node.getRight())];
    return l && l === r ? l : undefined;
  }
  const equal = op === SyntaxKind.EqualsEqualsEqualsToken || op === SyntaxKind.EqualsEqualsToken;
  const unequal = op === SyntaxKind.ExclamationEqualsEqualsToken || op === SyntaxKind.ExclamationEqualsToken;
  if (!equal && !unequal) return undefined;
  const [left, right] = [unwrap(node.getLeft()), unwrap(node.getRight())];
  const word = literalText(right) ?? literalText(left);
  const name = literalText(right) !== undefined ? left : right;
  if (word === undefined || !ENV_NAME.test(name.getText().replace(/\s+/g, ''))) return undefined;
  const says: Build = PROD_WORD.test(word) ? 'prod' : DEV_WORD.test(word) ? 'dev' : undefined;
  return equal ? says : flip(says);
};

const short = (node: Node) => node.getText().replace(/\s+/g, ' ').slice(0, 80);

/**
 * The condition that keeps `node` to development builds, as `` `__DEV__` (file:line) ``: the nearest branch around it
 * (`cond && …`, `cond ? … : …`, `if (cond) …`) whose condition holds only in one. Undefined when nothing does.
 */
export const devGuard = (node: Node, file: string): string | undefined => {
  let child = node;
  for (const at of node.getAncestors()) {
    let build: Build;
    let condition: Node | undefined;
    if (Node.isBinaryExpression(at) && at.getRight() === child) {
      const op = at.getOperatorToken().getKind();
      condition = at.getLeft();
      if (op === SyntaxKind.AmpersandAmpersandToken) build = buildOf(condition);
      else if (op === SyntaxKind.BarBarToken) build = flip(buildOf(condition));
    } else if (Node.isConditionalExpression(at) && at.getCondition() !== child) {
      condition = at.getCondition();
      build = at.getWhenTrue() === child ? buildOf(condition) : flip(buildOf(condition));
    } else if (Node.isIfStatement(at) && at.getExpression() !== child) {
      condition = at.getExpression();
      build = at.getThenStatement() === child ? buildOf(condition) : flip(buildOf(condition));
    }
    if (build === 'dev' && condition) return `\`${short(condition)}\` (${file}:${condition.getStartLineNumber()})`;
    // A production-only branch is no development build's, and nothing outside it changes that.
    if (build === 'prod') return undefined;
    child = at;
  }
  return undefined;
};

/**
 * The condition a screen declaration sits under inside its navigator (`{signedIn && <Stack.Screen …>}`), any but a
 * development build's, as `` `signedIn` (file:line) ``: while it does not hold, no mounted navigator has the screen.
 */
export const registeredWhen = (node: Node, file: string): string | undefined => {
  let child = node;
  for (const at of node.getAncestors()) {
    // Past the component that renders the navigator, a condition is about something else.
    if (Node.isFunctionDeclaration(at) || Node.isArrowFunction(at) || Node.isFunctionExpression(at)) return undefined;
    let condition: Node | undefined;
    let negated = false;
    if (Node.isBinaryExpression(at) && at.getRight() === child) {
      const op = at.getOperatorToken().getKind();
      if (op === SyntaxKind.AmpersandAmpersandToken || op === SyntaxKind.BarBarToken) {
        condition = at.getLeft();
        negated = op === SyntaxKind.BarBarToken;
      }
    } else if (Node.isConditionalExpression(at) && at.getCondition() !== child) {
      condition = at.getCondition();
      negated = at.getWhenFalse() === child;
    }
    if (condition) return `\`${negated ? '!' : ''}${short(condition)}\` (${file}:${condition.getStartLineNumber()})`;
    child = at;
  }
  return undefined;
};

/** Whether a navigator element is one whose own UI opens each of its screens: a tab bar, a drawer, a pager. */
export const opensItsOwnScreens = (tag: string, source: SourceFile): boolean => {
  const navigator = tag.split('.')[0] ?? '';
  if (/tab|drawer|pager/i.test(navigator)) return true;
  const declaration = source.getVariableDeclaration(navigator);
  const init = declaration?.getInitializer();
  const callee = init && Node.isCallExpression(init) ? init.getExpression().getText() : '';
  return /tab|drawer|pager/i.test(callee);
};

// A route name read rather than opened: a comparison with the current route, a list of where not to prompt.
const READS = new Set(['includes', 'indexOf', 'lastIndexOf', 'has', 'startsWith', 'endsWith', 'test', 'match', 't', 'log', 'warn', 'error', 'info', 'debug']);
const COMPARE = new Set([
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.InKeyword,
]);

const calleeName = (call: Node): string => {
  if (!Node.isCallExpression(call)) return '';
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) ? callee.getName() : callee.getText();
};

/**
 * How a literal naming a route can open it, or undefined when it only reads the name: a type, a key, a comparison,
 * a list no call takes, the navigator's own `name=` (the declaration).
 */
const howItOpens = (literal: Node): RouteMention['how'] | undefined => {
  if (literal.getAncestors().some((a) => Node.isTypeNode(a))) return undefined;
  // Through what only passes the value on: `cond ? 'A' : 'B'`, `x ?? 'A'`, `('A' as const)`.
  let child: Node = literal;
  let at = literal.getParent();
  while (
    at &&
    (Node.isParenthesizedExpression(at) ||
      Node.isAsExpression(at) ||
      Node.isSatisfiesExpression(at) ||
      Node.isNonNullExpression(at) ||
      (Node.isConditionalExpression(at) && at.getCondition() !== child) ||
      (Node.isBinaryExpression(at) &&
        [SyntaxKind.QuestionQuestionToken, SyntaxKind.BarBarToken, SyntaxKind.AmpersandAmpersandToken].includes(at.getOperatorToken().getKind()) &&
        at.getRight() === child))
  ) {
    child = at;
    at = at.getParent();
  }
  if (!at) return undefined;
  if (Node.isBinaryExpression(at) && COMPARE.has(at.getOperatorToken().getKind())) return undefined;
  if (Node.isCaseClause(at) || Node.isElementAccessExpression(at)) return undefined;
  if (Node.isImportDeclaration(at) || Node.isExportDeclaration(at) || Node.isImportSpecifier(at) || Node.isExportSpecifier(at)) return undefined;
  if (Node.isPropertyAssignment(at)) {
    const key = at.getNameNode();
    if (key === child) {
      // A deep link's config names routes as keys: `screens: { 'A.B': 'path/:id' }` (not `{ screen: AB }`, a declaration).
      const object = at.getParent();
      const owner = object?.getParent();
      const value = at.getInitializer();
      const declares = value && Node.isObjectLiteralExpression(value) && value.getProperty('screen');
      return owner && Node.isPropertyAssignment(owner) && owner.getName() === 'screens' && !declares ? 'deepLink' : undefined;
    }
    return /^initialRouteName$/.test(at.getName()) ? 'initial' : 'navigation';
  }
  if (Node.isJsxAttribute(at)) {
    const name = at.getNameNode().getText();
    if (name === 'initialRouteName') return 'initial';
    const element = at.getParent()?.getParent();
    const tag = element && (Node.isJsxSelfClosingElement(element) || Node.isJsxOpeningElement(element)) ? element.getTagNameNode().getText() : '';
    if (name === 'name' && (tag.endsWith('.Screen') || tag === 'Screen')) return undefined;
    return 'navigation';
  }
  if (Node.isJsxExpression(at)) return howItOpens(at);
  if (Node.isArrayLiteralExpression(at)) {
    const holder = at.getParent();
    return holder && (Node.isCallExpression(holder) || Node.isNewExpression(holder)) && !READS.has(calleeName(holder)) ? 'navigation' : undefined;
  }
  if (Node.isCallExpression(at)) return READS.has(calleeName(at)) || at.getExpression() === child ? undefined : 'navigation';
  return 'navigation';
};

const insideDevMenu = (node: Node): boolean => node.getAncestors().some((a) => Node.isCallExpression(a) && calleeName(a) === 'addMenuItem');

/**
 * Each place `source` writes a route of `routes` where it can open it (see `howItOpens`), with `dev` when that place
 * only runs in a development build: React Native's dev menu (`DevSettings.addMenuItem`), or a branch only such a build takes.
 */
export const collectRouteMentions = (source: SourceFile, routes: ReadonlySet<string>, file: string): RouteMention[] => {
  const out: RouteMention[] = [];
  const seen = new Set<string>();
  // Found on the compiler's nodes and wrapped only when one names a route: wrapping every node of every file is what
  // would make a map build ten times slower.
  const starts: number[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && routes.has(node.text)) starts.push(node.getStart());
    ts.forEachChild(node, visit);
  };
  visit(source.compilerNode);
  for (const start of starts) {
    const literal = source.getDescendantAtPos(start);
    if (!literal || !(Node.isStringLiteral(literal) || Node.isNoSubstitutionTemplateLiteral(literal))) continue;
    const to = literal.getLiteralValue();
    const how = howItOpens(literal);
    if (!how) continue;
    const line = literal.getStartLineNumber();
    const menu = insideDevMenu(literal);
    const guard = menu ? undefined : devGuard(literal, file);
    const key = `${to} ${line} ${how}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ to, line, how: menu ? 'devMenu' : how, ...(guard ? { dev: guard } : {}) });
  }
  return out;
};
