/**
 * What lynkeus reads from an app's source. Facts are kept per file and
 * attributed to screens by traversal: most testIDs and navigations live in
 * shared components, so attributing them at extraction would always miss some.
 */

/** As declared to the navigator, e.g. `Settings.Profile`. */
export type RouteName = string;

/** Relative to the app's root. */
export type SourcePath = string;

/** A testID written as a literal; one built at runtime is only found on the device. */
export type Selector = {
  id: string;
  line: number;
  /** What its `disabled` holds, quoted. Read since graph format 5, as the two below. */
  disabledWhen?: string;
  /** The conditions its element is rendered under, nearest first. */
  shownWhen?: string[];
  /** What the names in those conditions are, as the same file defines them. */
  names?: Record<string, string>;
};

/** What the user touches to cause a navigation. */
export type NavigationTrigger =
  | { kind: 'testId'; testId: string }
  /** The element has a testID built at runtime. */
  | { kind: 'dynamicTestId'; expression: string }
  /** Nothing to attribute it to: conditional routing, effects, deep links. */
  | { kind: 'unknown' };

export type NavigationEdge = {
  /** The route when it is a literal, otherwise the source expression. */
  to: string;
  line: number;
  confidence: 'static' | 'dynamic';
  via: NavigationTrigger;
  /** `element` when the call sits in the element's own handler, `handler` when it was reached through a named function. */
  linkage?: 'element' | 'handler';
  /** The conditions the call sits under, nearest first, and what the names in them are; read since graph format 5. */
  when?: string[];
  names?: Record<string, string>;
};

/**
 * A route's name written where it can open the route (`collectRouteMentions`): handed to a call or a navigation's
 * params, a deep link's `screens:` key, a navigator's `initialRouteName`, or an item of React Native's dev menu.
 * `dev` names the condition when only a development build gets there.
 */
export type RouteMention = { to: RouteName; line: number; how: 'navigation' | 'deepLink' | 'initial' | 'devMenu'; dev?: string };

export type FileFacts = {
  selectors: Selector[];
  navigates: NavigationEdge[];
  /** Where the file names a route it may open; read since graph format 3. */
  mentions?: RouteMention[];
  /** First-party imports; a name imported through a barrel points at the file that defines it. */
  imports: SourcePath[];
  /** The barrels those names came through: a dependency only when the barrel itself changes. */
  barrels?: SourcePath[];
};

export type ScreenNode = {
  route: RouteName;
  /** The component bound in the navigator. */
  component: string;
  /** Null when the component could not be resolved to a file. */
  file: SourcePath | null;
  declaredIn: SourcePath;
  /**
   * The top-level component of declaredIn whose JSX declares this route (`SettingsTabs`), when it can be told: the
   * parent route is the one bound to that component, as a file can hold the root navigator and a nested one.
   */
  declaredBy?: string;
  /** Registered only in a development build: the condition, as `` `__DEV__` (file:line) ``. */
  devOnly?: string;
  /** Opened without a call: a tab or drawer item of its navigator, or an Expo Router file reached by its URL. */
  opensBy?: 'navigator' | 'url';
  /** The first screen its navigator declares, shown when the navigator opens. */
  initial?: true;
  /** A condition its navigator declares it under (`{signedIn && <Stack.Screen …>}`), as `` `signedIn` (file:line) ``. */
  when?: string;
  /** The routes of an object-built navigator it sits inside, outermost first: `navigate` reaches it through them. */
  nestedIn?: string[];
};

export type ScreenGraph = {
  /** What this Lynkeus reads into a graph (GRAPH_FORMAT when it saved it); a graph of another is built again. */
  format?: number;
  app: string;
  root: string;
  extractedAt: string;
  screens: Record<RouteName, ScreenNode>;
  files: Record<SourcePath, FileFacts>;
  /** What could not be read, so the graph is never silently wrong. */
  warnings: string[];
};
