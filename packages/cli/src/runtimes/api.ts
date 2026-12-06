/**
 * The one module a runtime's directory imports from the core: the adapter it implements and the few helpers it may
 * use. A runtime reaching past this into the core's internals is refused by scripts/check-runtime-boundary.mjs, so a
 * runtime could later be its own package with this file as its contract.
 */
import type { LynkeusConfig } from '../config.js';
import type { SetupCheck } from '../commands/init.js';
import type { RouteParamsInfo } from '../knowledge/route-params.js';
import type { IdentifierChange } from '../knowledge/identifiers.js';
import type { StringEntry } from '../knowledge/stringTables.js';
import type { ScreenGraph } from '../knowledge/types.js';
import type { Ctx, Result } from '../registry.js';
import type { RuntimeId } from './detect.js';

export { ensureToken, lynkeusDir, portFromEnv, readToken, tokenFile } from '../config.js';
export type { LynkeusConfig } from '../config.js';
export { runHost } from '../commands/hostProcess.js';
export type { SetupCheck } from '../commands/init.js';
export type { FileFacts, NavigationEdge, NavigationTrigger, ScreenGraph, ScreenNode, Selector, SourcePath } from '../knowledge/types.js';
export type { RouteParamsInfo } from '../knowledge/route-params.js';
export type { StringEntry } from '../knowledge/stringTables.js';
export { type IdentifierChange, SUBSTITUTION } from '../knowledge/identifiers.js';
export type { Ctx, Result } from '../registry.js';
export { runtimeOf, type RuntimeId } from './detect.js';

/**
 * React Native's own code that still lives in the core, where it was before runtimes had directories. Its runtime
 * reaches it only through here; moving it under runtimes/react-native is listed in docs/ARCHITECTURE.md.
 */
export { headlessMissing, installAgent, mountAgent, setupChecks } from '../commands/init.js';
export { readRouteParams } from '../knowledge/route-params.js';
/** The TypeScript reader brings a compiler with it: only a command that builds the graph pays for loading it. */
export const reactNativeExtractor = () => import('../knowledge/extract.js');

/** The simulator, emulator or phone `setup` builds for: `avd` is an emulator's AVD name, which some build tools want instead of its serial. */
export type BuildDevice = { platform: 'ios' | 'android'; id: string; name: string; type: 'simulator' | 'emulator' | 'physical'; avd?: string; only: boolean };

/** Which build of the app `setup` asks for, from the project's `build` config: an iOS scheme and configuration, an Android variant. */
export type BuildChoice = { scheme?: string; configuration?: string; variant?: string; appId?: string };

/** What the core asks a runtime, instead of asking which runtime a folder is. */
export type RuntimeAdapter = {
  id: RuntimeId;
  /** `lynkeus init`: sets the agent up and says what is left to do. */
  init: (root: string, options: { install: boolean; headless: boolean }) => string[];
  /** `lynkeus status`, from the files alone. */
  setupChecks: (root: string) => SetupCheck[];
  /** What attaches an app when none is attached. */
  attachFix: string;
  /** Whether the app can run headless; `entry` is the headless entry the flags or config name. */
  headlessCheck: (root: string, entry: string) => SetupCheck;
  /** `lynkeus headless start`; without it, the core's Node host under jest. */
  startHeadless?: (ctx: Ctx, token: string) => Promise<Result>;
  /** Why the route graph cannot be read here, or undefined when it can. */
  graphMissing: (root: string) => string | undefined;
  /** The route graph; what could not be read is told to `warn`, for a runtime whose reader reports it. */
  buildGraph: (root: string, warn?: (line: string) => void) => Promise<ScreenGraph>;
  /** The files of a diff that are the app's source, and whether the diff is named from the app's folder. */
  sources: { pattern: RegExp; relative: boolean };
  /**
   * The strings of a source file that is only string tables (object literals of strings, nested or not), or undefined
   * for any other file: a change to one reaches the files naming its changed keys, not every importer. Without it,
   * every changed file reaches all its importers.
   */
  stringTable?: (source: string, file: string) => Promise<StringEntry[] | { why: string } | undefined>;
  /**
   * When two versions of a source file differ only in comments, formatting, or the values that name or label its
   * elements (React Native's testID and accessibilityLabel): the values that went and came; undefined when anything
   * else changed. Such a change reaches the cases that name those values, not every importer. Without it, every
   * changed file reaches all its importers.
   */
  identifierChange?: (before: string, after: string, file: string) => Promise<IdentifierChange | undefined>;
  /** What each route needs to open, for `smoke`. */
  routeParams: (appRoot: string, paramsFile: string | undefined, graph: ScreenGraph) => RouteParamsInfo[];
  /** The FastSim build for `--platform`: a platform per build, or one build for both. Throws on a platform it lacks. */
  fastsimBuild: (platform: string) => string;
  /** What a host started with `--host-command` reads from the environment. */
  hostCommandEnv: (config: LynkeusConfig) => Record<string, string>;
  /**
   * `setup`: the project's own commands that build a development build, install it on `device` and open it there
   * without starting a bundler, and that start the bundler (Metro). Without them, setup stops after init.
   */
  devBuild?: (root: string, device: BuildDevice, choice?: BuildChoice) => string[];
  /**
   * What must run before devBuild can succeed, and why (CocoaPods not installed, or missing a native module init
   * added): each command with the folder it runs in. None when the project is ready.
   */
  beforeBuild?: (root: string, device: BuildDevice) => { argv: string[]; cwd: string; why: string }[];
  bundler?: (root: string, o: { port: number; resetCache: boolean }) => string[];
  /** How the case runner reaches what a step names. */
  runner: {
    /** A control just below the window is reached in short pulls rather than screenfuls. */
    shortPullsBelow: boolean;
    /** `app.wait: { text: X }` always waits for the text X, never a route. */
    waitTextIsText: boolean;
  };
};
