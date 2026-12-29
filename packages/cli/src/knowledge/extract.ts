/**
 * The screen graph of a React Navigation app, read from its source. Routes are
 * declared on the navigator and implemented elsewhere, so a component is
 * resolved through the type checker, not by file name. Most navigations live in
 * shared components rather than screen files, so facts are recorded per file
 * and attributed to screens later through the import graph.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Node, Project, SyntaxKind, type JsxAttribute, type SourceFile } from 'ts-morph';

import { packageName } from '../config.js';

import { expoRouterScreens, routerRoot } from './expoRouter.js';
import { conditionsOf, disabledWhen, type Names } from './gates.js';
import { collectRouteMentions, devGuard, opensItsOwnScreens, registeredWhen } from './wayIn.js';
import type { FileFacts, NavigationEdge, NavigationTrigger, ScreenGraph, ScreenNode, Selector, SourcePath } from './types.js';

// Only on a receiver that looks like the navigation object: `push` and `replace` are also Array and String methods.
const NAVIGATION_METHODS = new Set(['navigate', 'push', 'replace', 'reset', 'popTo', 'jumpTo', 'dismissTo', 'navigateDeprecated']);
// What a navigation object takes a name for without going anywhere: an event, a parent's id, a screen made ready.
const NOT_GOING = new Set(['addListener', 'removeListener', 'emit', 'getParent', 'preload', 'setOptions', 'setParams', 'dispatch']);

// Apps add their own ways to go to the object (`navigation.resetTo('Home')`): a method given a route's name goes there.
const goesSomewhere = (method: string, target: Node): boolean =>
  NAVIGATION_METHODS.has(method) || (!NOT_GOING.has(method) && Node.isStringLiteral(target) && /^[A-Z(/]/.test(target.getLiteralValue()));

const isNavigationReceiver = (text: string): boolean => /(^|\.)nav(igation)?$/i.test(text.trim());

type ExtractOptions = {
  root: string;
  navigatorGlobs?: string[];
  /** First-party source, relative to the root: by default the whole project outside node_modules. */
  sourceDir?: string;
};

export const extractScreenGraph = ({ root, navigatorGlobs, sourceDir = '' }: ExtractOptions): ScreenGraph => {
  const warnings: string[] = [];
  const project = new Project({
    tsConfigFilePath: path.join(root, 'tsconfig.json'),
    skipAddingFilesFromTsConfig: false,
  });

  const rel = (file: SourceFile | string): SourcePath => path.relative(root, typeof file === 'string' ? file : file.getFilePath());

  const sourceRoot = path.join(root, sourceDir);
  const firstParty = project
    .getSourceFiles()
    .filter((f) => !f.getFilePath().includes('/node_modules/'))
    .filter((f) => f.getFilePath().startsWith(sourceRoot));

  const navigators = navigatorGlobs
    ? project.getSourceFiles(navigatorGlobs.map((g) => path.join(root, g))).filter((f) => !f.getFilePath().includes('/node_modules/'))
    : project.getSourceFiles().filter(declaresScreens);

  // Expo Router's routes are files: read from the router's root, wherever the app keeps it (ExpoRoot
  // mounted with require.context('./app/routes') would otherwise leave the map with no screen).
  const router = usesExpoRouter(root) ? routerRoot(root) : undefined;
  const fileRoutes = router ? expoRouterScreens(root, router) : undefined;
  if (navigators.length === 0 && !fileRoutes?.screens.length) {
    warnings.push(
      navigatorGlobs
        ? `No navigator files matched ${navigatorGlobs.join(', ')}`
        : usesExpoRouter(root)
          ? "No navigator found: this app routes with Expo Router, and its routes folder was not found (the folder require.context hands ExpoRoot, expo-router's root option in app.json, or app/ with a _layout)"
          : 'No navigator found: no file outside node_modules declares a screen (<Stack.Screen name=…> or { screen: … })',
    );
  }

  const screens: Record<string, ScreenNode> = {};
  // Of two files one name stands for, the shallower is kept: the root's `index`, not a tab's.
  const depth = (s: ScreenNode) => (s.file ?? '').split('/').length;
  for (const screen of [...(fileRoutes?.screens ?? [])].sort((a, b) => depth(a) - depth(b))) {
    if (screens[screen.route]) {
      warnings.push(`Route "${screen.route}" is a file in more than one layout (${screens[screen.route]!.file}, ${screen.file}); keeping the first`);
      continue;
    }
    screens[screen.route] = screen;
  }
  warnings.push(...(fileRoutes?.warnings ?? []));
  for (const navigator of navigators) {
    // A layout of Expo Router names its routes' options, not their components: the files are the screens.
    if (router && rel(navigator).startsWith(`${router}${path.sep}`) && /(^|\/)_layout\.[jt]sx?$/.test(rel(navigator))) continue;
    const firstOf = new Set<string>();
    for (const { route, component, declaredBy, devOnly, byNavigator, when, nestedIn } of screenDeclarations(navigator, rel(navigator))) {
      if (!component) {
        warnings.push(`${rel(navigator)}: route "${route}" has no resolvable component`);
        continue;
      }

      if (screens[route]) {
        warnings.push(`Route "${route}" declared more than once; keeping the first`);
        continue;
      }

      const file = resolveComponentFile(navigator, component);
      if (!file) {
        warnings.push(`${rel(navigator)}: "${route}" -> <${component}> unresolved to a file`);
      }

      // A navigator with no initialRouteName shows the first screen it declares.
      const initial = !firstOf.has(declaredBy ?? '');
      firstOf.add(declaredBy ?? '');
      screens[route] = {
        route,
        component,
        file: file ? rel(file) : null,
        declaredIn: rel(navigator),
        ...(declaredBy ? { declaredBy } : {}),
        ...(devOnly ? { devOnly } : {}),
        ...(byNavigator ? { opensBy: 'navigator' as const } : {}),
        ...(initial ? { initial: true as const } : {}),
        ...(when ? { when } : {}),
        ...(nestedIn ? { nestedIn } : {}),
      };
    }
  }

  const routes = new Set(Object.keys(screens));
  const files: Record<SourcePath, FileFacts> = {};
  for (const source of firstParty) {
    const mentions = TEST_FILE.test(source.getFilePath()) || source.isDeclarationFile() ? [] : collectRouteMentions(source, routes, rel(source));
    files[rel(source)] = {
      selectors: collectSelectors(source),
      navigates: collectNavigationEdges(source),
      ...(mentions.length ? { mentions } : {}),
      ...collectImports(source, root),
    };
  }

  return {
    app: packageName(root),
    root,
    extractedAt: new Date().toISOString(),
    screens,
    files,
    warnings,
  };
};

type ScreenElement = { attr: (name: string) => JsxAttribute | undefined; node: Node; tag: string };

export type ScreenDeclaration = {
  route: string;
  component: string | null;
  declaredBy?: string;
  /** The condition that registers it only in a development build (`devGuard`). */
  devOnly?: string;
  /** Declared in a tab, drawer or pager navigator, whose own UI opens it. */
  byNavigator?: boolean;
  /** Any other condition it is declared under (`registeredWhen`). */
  when?: string;
  /** The routes of an object-built navigator it sits inside, outermost first (`nestedRoutes`). */
  nestedIn?: string[];
};

// Keys of a navigator's object config that hold settings, not routes.
const NOT_ROUTES = new Set(['screen', 'screens', 'groups', 'options', 'params', 'initialParams', 'linking', 'config', 'screenOptions']);
const keyOf = (prop: Node): string | undefined => {
  if (!Node.isPropertyAssignment(prop)) return undefined;
  const name = prop.getNameNode();
  return Node.isStringLiteral(name) ? name.getLiteralValue() : Node.isIdentifier(name) ? name.getText() : undefined;
};

/**
 * In a navigator built from one object (`tabs: { Settings: { stack: { Profile: { screen } } } }`), the keys of the routes
 * a route sits inside, outermost first: React Navigation reaches Profile only through Settings while that tab's stack
 * is not mounted. A route's map is held by a settings key (`stack`), which is held by the enclosing route's object.
 */
const nestedRoutes = (prop: Node): string[] => {
  const out: string[] = [];
  for (let at = prop; ; ) {
    const holder = at.getParent()?.getParent();
    const outer = holder?.getParent()?.getParent();
    if (!holder || !outer || !Node.isPropertyAssignment(holder) || !Node.isPropertyAssignment(outer)) break;
    const key = keyOf(outer);
    // `groups: { SignedIn: { screens } }` names a group, not a route.
    const above = outer.getParent()?.getParent();
    if (!key || NOT_ROUTES.has(key) || (above && keyOf(above) === 'groups')) break;
    out.unshift(key);
    at = outer;
  }
  return out;
};

/** The name of the top-level function or variable a node sits in (`function SettingsTabs()`, `const Tabs = () =>`). */
const topLevelName = (node: Node): string | undefined => {
  const statement = node.getAncestors().find((a) => Node.isSourceFile(a.getParent() ?? a));
  if (!statement) return undefined;
  if (Node.isFunctionDeclaration(statement)) return statement.getName();
  if (Node.isVariableStatement(statement)) return statement.getDeclarations()[0]?.getName();
  return undefined;
};

/** Routes in either of React Navigation's shapes: `<Stack.Screen name component />`, or `screens: { 'A.B': { screen: AB } }`. */
const usesExpoRouter = (root: string): boolean => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    return !!(manifest.dependencies?.['expo-router'] ?? manifest.devDependencies?.['expo-router']);
  } catch {
    return false;
  }
};

// Navigators are found by what they declare, wherever they live: each template names its folder differently
// (app/navigation, app/navigators, src/routes). Tests render screens of their own and are left out.
const SCREEN_HINT = /\.Screen\b|<Screen\b|\bscreens?\s*:/;
const TEST_FILE = /\/(__tests__|__mocks__)\/|\.(test|spec)\.[jt]sx?$/;
const declaresScreens = (source: SourceFile): boolean => {
  const file = source.getFilePath();
  if (file.includes('/node_modules/') || TEST_FILE.test(file) || source.isDeclarationFile()) return false;
  return SCREEN_HINT.test(source.getFullText()) && screenDeclarations(source).length > 0;
};

/** `{ screen: Component }`: a route's own config, where a string there is a navigate() payload naming a route. */
const configuresScreen = (prop: Node): boolean => {
  const value = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
  if (!value || !Node.isObjectLiteralExpression(value)) return false;
  const screen = value.getProperty('screen');
  const target = screen && Node.isPropertyAssignment(screen) ? screen.getInitializer() : undefined;
  return !!target && !Node.isStringLiteral(target) && !Node.isNoSubstitutionTemplateLiteral(target);
};

/**
 * The component of a route in React Navigation's short form, `screens: { Home: HomeScreen }` or `{ HomeScreen }`: an entry
 * of a navigator's `screens`, or of a map where another entry is a route's config (`stack: { A: { screen: AMain }, B: BMain }`).
 */
const shortScreen = (prop: Node): string | undefined => {
  const component = Node.isShorthandPropertyAssignment(prop) ? prop.getNameNode() : Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
  if (!component || !Node.isIdentifier(component) || !/^[A-Z]/.test(component.getText())) return undefined;
  const map = prop.getParent();
  if (!map || !Node.isObjectLiteralExpression(map) || !map.getFirstAncestorByKind(SyntaxKind.CallExpression)) return undefined;
  const holder = map.getParent();
  const routes = (holder && keyOf(holder) === 'screens') || map.getProperties().some(configuresScreen);
  return routes ? component.getText() : undefined;
};

export const screenDeclarations = (source: SourceFile, file = source.getBaseName()): ScreenDeclaration[] => {
  const out: ScreenDeclaration[] = [];
  for (const element of findScreenElements(source)) {
    const route = stringAttribute(element.attr('name'));
    const declaredBy = topLevelName(element.node);
    const devOnly = devGuard(element.node, file);
    const when = devOnly ? undefined : registeredWhen(element.node, file);
    if (route)
      out.push({
        route,
        component: identifierAttribute(element.attr('component')),
        ...(declaredBy ? { declaredBy } : {}),
        ...(devOnly ? { devOnly } : {}),
        ...(when ? { when } : {}),
        ...(opensItsOwnScreens(element.tag, source) ? { byNavigator: true } : {}),
      });
  }
  for (const prop of source.getDescendants()) {
    if (!Node.isPropertyAssignment(prop) && !Node.isShorthandPropertyAssignment(prop)) continue;
    const short = shortScreen(prop);
    const value = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
    const screen = value && Node.isObjectLiteralExpression(value) ? value.getProperty('screen') : undefined;
    const target = screen && Node.isPropertyAssignment(screen) ? screen.getInitializer() : undefined;
    if (!short && !target) continue;
    const nameNode = prop.getNameNode();
    const route = Node.isStringLiteral(nameNode) ? nameNode.getLiteralValue() : Node.isIdentifier(nameNode) ? nameNode.getText() : null;
    if (!route) continue;
    // `params: { screen, params }` is React Navigation's nested-navigate payload, never a route.
    if (route === 'params' || route === 'initialParams') continue;
    if (target && Node.isCallExpression(target)) continue; // a nested navigator, not a screen
    // `params: { screen: 'X' }` is a navigate() payload naming a route, not a declaration.
    if (target && (Node.isStringLiteral(target) || Node.isNoSubstitutionTemplateLiteral(target))) continue;
    const devOnly = devGuard(prop, file);
    // `createBottomTabNavigator({ screens: { … } })`: the tab bar opens each.
    const creator = prop.getFirstAncestorByKind(SyntaxKind.CallExpression)?.getExpression().getText() ?? '';
    const nestedIn = nestedRoutes(prop);
    // The variable the config is built in (`const SettingsTabs = createTabs({ … })`) is the component a parent binds.
    const declaredBy = topLevelName(prop);
    out.push({
      route,
      component: short ?? (target && Node.isIdentifier(target) ? target.getText() : null),
      ...(declaredBy ? { declaredBy } : {}),
      ...(devOnly ? { devOnly } : {}),
      ...(nestedIn.length ? { nestedIn } : {}),
      ...(/tab|drawer|pager/i.test(creator) ? { byNavigator: true } : {}),
    });
  }
  return out;
};

/** `<Stack.Screen …>` / `<Tab.Screen …>`, self-closing or not. */
const findScreenElements = (source: SourceFile): ScreenElement[] => {
  const elements: ScreenElement[] = [];

  const consider = (node: Node, tagName: string, attributes: JsxAttribute[]) => {
    if (!tagName.endsWith('.Screen') && tagName !== 'Screen') return;
    elements.push({ node, tag: tagName, attr: (name) => attributes.find((a) => a.getNameNode().getText() === name) });
  };

  for (const node of source.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement)) {
    consider(node, node.getTagNameNode().getText(), node.getAttributes().filter(Node.isJsxAttribute));
  }
  for (const node of source.getDescendantsOfKind(SyntaxKind.JsxOpeningElement)) {
    consider(node, node.getTagNameNode().getText(), node.getAttributes().filter(Node.isJsxAttribute));
  }

  return elements;
};

const stringAttribute = (attr: JsxAttribute | undefined): string | null => {
  const initializer = attr?.getInitializer();
  if (!initializer) return null;
  if (Node.isStringLiteral(initializer)) return initializer.getLiteralValue();
  if (Node.isJsxExpression(initializer)) {
    const expression = initializer.getExpression();
    if (expression && Node.isStringLiteral(expression)) return expression.getLiteralValue();
  }
  return null;
};

const identifierAttribute = (attr: JsxAttribute | undefined): string | null => {
  const initializer = attr?.getInitializer();
  if (!initializer || !Node.isJsxExpression(initializer)) return null;
  const expression = initializer.getExpression();
  return expression && Node.isIdentifier(expression) ? expression.getText() : null;
};

const resolveComponentFile = (navigator: SourceFile, componentName: string): SourceFile | null => {
  const identifier = navigator.getDescendantsOfKind(SyntaxKind.Identifier).find((id) => id.getText() === componentName);
  if (!identifier) return null;

  for (const definition of identifier.getDefinitionNodes()) {
    const file = definition.getSourceFile();
    if (file.getFilePath().includes('/node_modules/')) continue;
    // A barrel re-export resolves to the export declaration itself; keep walking.
    if (Node.isExportSpecifier(definition) || Node.isExportDeclaration(definition)) continue;
    return file;
  }
  return null;
};

const collectSelectors = (source: SourceFile): Selector[] => {
  const selectors: Selector[] = [];
  for (const attr of source.getDescendantsOfKind(SyntaxKind.JsxAttribute)) {
    if (attr.getNameNode().getText() !== 'testID') continue;
    const id = stringAttribute(attr);
    if (!id) continue; // dynamic testID: the agent discovers it at runtime instead
    const names: Names = {};
    const off = disabledWhen(attr, names);
    const shown = conditionsOf(attr, 'jsx', names);
    selectors.push({
      id,
      line: attr.getStartLineNumber(),
      ...(off ? { disabledWhen: off } : {}),
      ...(shown.length ? { shownWhen: shown } : {}),
      ...(Object.keys(names).length ? { names } : {}),
    });
  }
  return selectors;
};

export const collectNavigationEdges = (source: SourceFile): NavigationEdge[] => {
  const handlerTriggers = mapHandlersToTriggers(source);
  const edges: NavigationEdge[] = [];

  for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) continue;
    if (!isNavigationReceiver(callee.getExpression().getText())) continue;

    const target = call.getArguments()[0];
    if (!target || !goesSomewhere(callee.getNameNode().getText(), target)) continue;

    const trigger = triggerFor(call, handlerTriggers);
    const names: Names = {};
    const when = conditionsOf(call, 'function', names);
    edges.push({
      ...(Node.isStringLiteral(target)
        ? { to: target.getLiteralValue(), confidence: 'static' as const }
        : {
            to: target.getText().replace(/\s+/g, ' ').slice(0, 120),
            confidence: 'dynamic' as const,
          }),
      line: call.getStartLineNumber(),
      via: trigger.via,
      ...(trigger.linkage ? { linkage: trigger.linkage } : {}),
      ...(when.length ? { when } : {}),
      ...(Object.keys(names).length ? { names } : {}),
    });
  }
  return edges;
};

const testIdOfElementOwning = (attribute: Node): NavigationTrigger | null => {
  const element = attribute.getFirstAncestor((a) => Node.isJsxSelfClosingElement(a) || Node.isJsxOpeningElement(a));
  if (!element) return null;

  const attributes = (Node.isJsxSelfClosingElement(element) || Node.isJsxOpeningElement(element) ? element.getAttributes() : []).filter(Node.isJsxAttribute);

  const testId = attributes.find((a) => a.getNameNode().getText() === 'testID');
  if (!testId) return null;

  const literal = stringAttribute(testId);
  if (literal) return { kind: 'testId', testId: literal };

  // Assembled at runtime (a list row keyed by item, a prop passed down): the device resolves it.
  const initializer = testId.getInitializer();
  return {
    kind: 'dynamicTestId',
    expression: (initializer?.getText() ?? '').replace(/\s+/g, ' ').slice(0, 80),
  };
};

// Separate from the one above: `getFirstAncestorByKind` does not match the node itself, so given an attribute it would look past it.
const owningElementTestId = (node: Node): NavigationTrigger | null => {
  const attribute = node.getFirstAncestorByKind(SyntaxKind.JsxAttribute);
  return attribute ? testIdOfElementOwning(attribute) : null;
};

/** `onPress={goToProfile}` on an element with `testID="profile-button"`: the handler's name to that testID, once per file. */
const mapHandlersToTriggers = (source: SourceFile): Map<string, NavigationTrigger> => {
  const handlers = new Map<string, NavigationTrigger>();

  for (const attribute of source.getDescendantsOfKind(SyntaxKind.JsxAttribute)) {
    const initializer = attribute.getInitializer();
    if (!initializer || !Node.isJsxExpression(initializer)) continue;

    const expression = initializer.getExpression();
    if (!expression || !Node.isIdentifier(expression)) continue;

    const trigger = testIdOfElementOwning(attribute);
    if (trigger) handlers.set(expression.getText(), trigger);
  }

  return handlers;
};

const triggerFor = (call: Node, handlers: Map<string, NavigationTrigger>): { via: NavigationTrigger; linkage?: 'element' | 'handler' } => {
  const direct = owningElementTestId(call);
  if (direct) return { via: direct, linkage: 'element' };

  // `const goAbout = () => …` and `function goAbout() { … }` alike, or the draft has no press.
  for (const at of call.getAncestors()) {
    const name = Node.isVariableDeclaration(at) || Node.isFunctionDeclaration(at) ? at.getName() : undefined;
    const viaHandler = name ? handlers.get(name) : undefined;
    if (viaHandler) return { via: viaHandler, linkage: 'handler' };
  }

  return { via: { kind: 'unknown' } };
};

const localExports = new WeakMap<SourceFile, Set<string>>();

// The names a file defines itself, read from its syntax: no type checker, so a
// whole app resolves in the time it takes to parse it.
const exportedHere = (source: SourceFile): Set<string> => {
  const known = localExports.get(source);
  if (known) return known;
  const names = new Set<string>();
  for (const statement of source.getStatements()) {
    if (Node.isExportAssignment(statement)) names.add('default');
    if (Node.isExportDeclaration(statement)) {
      if (!statement.getModuleSpecifier()) for (const spec of statement.getNamedExports()) names.add(spec.getAliasNode()?.getText() ?? spec.getName());
      continue;
    }
    if (!Node.isExportable(statement) || !statement.isExported()) continue;
    if (statement.isDefaultExport()) names.add('default');
    if (Node.isVariableStatement(statement)) for (const d of statement.getDeclarations()) names.add(d.getName());
    else if (Node.hasName(statement)) names.add(statement.getName());
  }
  localExports.set(source, names);
  return names;
};

type ReExport = { target: SourceFile; namespace?: string; names?: Map<string, string> };
const reExports = new WeakMap<SourceFile, ReExport[]>();

const reExportsOf = (source: SourceFile): ReExport[] => {
  const known = reExports.get(source);
  if (known) return known;
  const list: ReExport[] = [];
  for (const declaration of source.getExportDeclarations()) {
    const target = declaration.getModuleSpecifierSourceFile();
    if (!target || target.getFilePath().includes('/node_modules/')) continue;
    const namespace = declaration.getNamespaceExport()?.getName();
    const named = declaration.getNamedExports();
    list.push({
      target,
      namespace,
      names: named.length ? new Map(named.map((spec) => [spec.getAliasNode()?.getText() ?? spec.getName(), spec.getName()])) : undefined,
    });
  }
  reExports.set(source, list);
  return list;
};

const defined = new WeakMap<SourceFile, Map<string, SourceFile | undefined>>();

/** The file that defines `name`, following re-exports from `source`; undefined when it cannot be told. */
const definingFile = (source: SourceFile, name: string, seen = new Set<SourceFile>()): SourceFile | undefined => {
  const memo = defined.get(source) ?? new Map<string, SourceFile | undefined>();
  defined.set(source, memo);
  if (memo.has(name)) return memo.get(name);
  if (seen.has(source)) return undefined;
  seen.add(source);
  const find = (): SourceFile | undefined => {
    if (exportedHere(source).has(name)) return source;
    for (const { target, namespace, names } of reExportsOf(source)) {
      if (namespace !== undefined) {
        if (namespace === name) return target;
        continue;
      }
      if (!names) {
        const found = definingFile(target, name, seen);
        if (found) return found;
        continue;
      }
      const original = names.get(name);
      if (original !== undefined) return definingFile(target, original, seen) ?? target;
    }
    return undefined;
  };
  const found = find();
  memo.set(name, found);
  return found;
};

/**
 * Import edges. A named import through a barrel (`import { useThing } from
 * '~hooks'`) points at the file that defines the name, not at the barrel:
 * otherwise a change to one hook reaches every screen that imports any hook.
 * The barrels passed through are kept apart, for when the barrel itself changes.
 */
export const collectImports = (source: SourceFile, root: string): { imports: SourcePath[]; barrels: SourcePath[] } => {
  const imports = new Set<SourcePath>();
  const barrels = new Set<SourcePath>();
  const own = (file: SourceFile | undefined): file is SourceFile => !!file && !file.getFilePath().includes('/node_modules/');
  const relative = (file: SourceFile) => path.relative(root, file.getFilePath());

  for (const declaration of source.getImportDeclarations()) {
    const target = declaration.getModuleSpecifierSourceFile();
    if (!own(target)) continue;
    const named = declaration.getNamedImports();
    if (named.length === 0 || declaration.getDefaultImport() || declaration.getNamespaceImport()) imports.add(relative(target));
    for (const spec of named) {
      const defined = definingFile(target, spec.getName());
      if (!defined || defined === target) imports.add(relative(target));
      else {
        imports.add(relative(defined));
        barrels.add(relative(target));
      }
    }
  }
  for (const declaration of source.getExportDeclarations()) {
    const target = declaration.getModuleSpecifierSourceFile();
    if (own(target)) imports.add(relative(target));
  }

  return { imports: [...imports], barrels: [...barrels].filter((b) => !imports.has(b)) };
};
