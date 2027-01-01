import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { CasesConfig } from './cases/runner.js';
import { readJson, writeJson } from './files.js';
import * as edges from './knowledge/edges.js';
import * as frontier from './knowledge/frontier.js';
import type { ScreenGraph } from './knowledge/types.js';

export const lynkeusDir = (root = process.cwd()) => path.join(root, '.lynkeus');
export const graphFile = (root?: string) => path.join(lynkeusDir(root), 'graph.json');
export const edgesFile = (root?: string) => path.join(lynkeusDir(root), 'edges.jsonl');
export const frontierFile = (root?: string) => path.join(lynkeusDir(root), 'frontier.jsonl');
export const runsDir = (root?: string) => path.join(lynkeusDir(root), 'runs');
export const tokenFile = (root?: string) => path.join(lynkeusDir(root), 'token');

/**
 * The secret the app and its driver share. LYNKEUS_TOKEN wins; otherwise it is the one `lynkeus init` wrote to
 * `.lynkeus/token`, which the app's bundle reads too, so nobody has to set a variable in two terminals.
 */
export const readToken = (root?: string): string | undefined => {
  if (process.env.LYNKEUS_TOKEN) return process.env.LYNKEUS_TOKEN;
  try {
    return fs.readFileSync(tokenFile(root), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
};

/**
 * What `.lynkeus/.gitignore` says: everything Lynkeus writes there stays out of git (the token, runs, FastSim
 * bundles that inline the token, jest caches, the flake ledger, the route map, recorded screens) except what a
 * team reviews and shares: snapshot baselines, funnels and lint baselines.
 */
export const LYNKEUS_GITIGNORE = `# Written by lynkeus. Everything here is per machine or made again (the token, runs, FastSim bundles,
# caches, the route map); only what a team reviews is committed.
/*
!/.gitignore
!/snapshots/
!/funnels/
!/lint/
!/lint.json
`;

/**
 * Keeps `.lynkeus` out of git but for what a team shares. A file that ignores only the token, as Lynkeus wrote it
 * before, is replaced; one the project changed itself is only made sure to keep the token out.
 */
export const ensureLynkeusIgnore = (root?: string): void => {
  const ignore = path.join(lynkeusDir(root), '.gitignore');
  const ignored = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (ignored === LYNKEUS_GITIGNORE) return;
  fs.mkdirSync(lynkeusDir(root), { recursive: true });
  if (!ignored.trim() || ignored.trim() === 'token') fs.writeFileSync(ignore, LYNKEUS_GITIGNORE);
  else if (!ignored.split('\n').some((line) => ['token', '/token', '*', '/*'].includes(line.trim())))
    fs.writeFileSync(ignore, `${ignored}${ignored.endsWith('\n') ? '' : '\n'}token\n`);
};

/** Makes the project's token if it has none, and keeps it out of git: `.lynkeus` also holds what a team commits. */
export const ensureToken = (root?: string): { token: string; made: boolean } => {
  const had = readToken(root);
  if (had) return { token: had, made: false };
  const token = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(lynkeusDir(root), { recursive: true });
  fs.writeFileSync(tokenFile(root), `${token}\n`, { mode: 0o600 });
  ensureLynkeusIgnore(root);
  return { token, made: true };
};

export const loadGraph = (root?: string): ScreenGraph | null => {
  const file = graphFile(root);
  return fs.existsSync(file) ? readJson<ScreenGraph>(file) : null;
};

/** Writes a graph just built and collects the walked edges and frontier rows of routes it no longer has; how many went. */
/** Moves on when a graph learns something an older one lacks (2: which component declares each route; 3: where routes are opened, dev-only routes). */
export const GRAPH_FORMAT = 5;

export const saveGraph = (root: string, graph: ScreenGraph): number => {
  writeJson(graphFile(root), { ...graph, format: GRAPH_FORMAT });
  const routes = new Set(Object.keys(graph.screens));
  return edges.prune(edgesFile(root), routes) + frontier.prune(frontierFile(root), routes);
};

export type BuildConfig = {
  ios?: { scheme?: string; configuration?: string; appId?: string; command?: string };
  /** `reverse`: ports on this machine the Android app reaches at its own localhost (a dev backend on 3000): `adb reverse` on setup and attach. */
  android?: { variant?: string; appId?: string; command?: string; reverse?: number[] };
  env?: Record<string, string>;
};

/**
 * `lynkeus.config.json` in the app's folder: what would otherwise be repeated
 * as flags or environment on every invocation. Flags win over the
 * environment, the environment over the file.
 */
export type LynkeusConfig = {
  cases?: CasesConfig;
  /**
   * How the project's backend is started, for a person as for CI: `case run` brings it up with `up` when `ready` does
   * not answer, and leaves it up; `lynkeus ci` brings it up and takes it down (`ci.backend` wins there).
   */
  backend?: BackendConfig;
  /** What `lynkeus ci` brings up around a suite: the project's backend and the app's hosts. */
  ci?: CiConfig;
  /** The headless entry (default: `lynkeus.headless.tsx` at the app's root; one written earlier at `qa/headless.tsx` or in the cases folder is kept). */
  entry?: string;
  /** The environment variable the app reads its API base from (default: the one its source reads an address from, if any). */
  apiEnv?: string;
  /**
   * The local backend `headless start`, and a FastSim bundle Lynkeus makes, hand the app under `apiEnv` when the
   * environment and `build.env` set none: an agent starting the host over MCP cannot export a variable.
   */
  apiUrl?: string;
  /** The driver port the app dials. */
  port?: number;
  /** Simulator udid or name. */
  device?: string;
  /** The Android emulator (its AVD name) `setup` starts when no emulator or phone is up; it starts none the project does not name. */
  avd?: string;
  /** Bundle id or application id. */
  app?: string;
  /**
   * How `setup` builds the development build when the default (the project's `run:ios`/`run-android` with no scheme
   * or variant) is not the one: the iOS scheme and configuration, the Android variant (flavor and build type,
   * `devDebug`), the app id that build installs when it differs, or the project's own command that builds, installs
   * and opens it (run in a shell in the app's folder, with LYNKEUS_DEVICE_ID set to the device setup picked). `env`
   * is set for the build and for Metro, as the project's own run script would export it, and for every FastSim bundle
   * Lynkeus makes and the headless host, so the app inlines one backend address on every target.
   */
  build?: BuildConfig;
  /**
   * React Native's LogBox in a development build. Unset, a LogBox in front of the app is named, with the error it
   * shows, in the failure or crawl problem it causes. `dismiss`: the agent closes it each time it comes up while any
   * command drives the app (case run, smoke, crawl, screen and press), asked again after every relaunch, and every error
   * it showed still goes into the case's warnings and the crawl's and smoke's problems.
   */
  logbox?: 'dismiss';
  /**
   * The reports service: the project runs are filed under (default: the app's folder name), which runs are pushed
   * without `--push`, and what a pushed run's local folder becomes: kept (the default), or deleted once the service
   * has every file. The key is never here: LYNKEUS_REPORTS_KEY or `.lynkeus/reports.env`.
   */
  report?: { project?: string; push?: { caseRun?: boolean; evidence?: boolean; ci?: boolean }; afterPush?: 'keep' | 'delete' };
  /**
   * The language this app speaks, passed on and never interpreted: `os
   * language` defaults to it, the headless entry mocks this locale, and an MCP
   * client is told, so a model reading the screens knows their language.
   */
  language?: string;
  locale?: { languageTag?: string; country?: string };
  /**
   * What `case run` launches hosts with when the flags do not say: `seed` (repeatable random values), `locale`
   * (a language tag), `timeZone` (IANA) and `epoch` (the instant the app's clock starts at, ISO 8601). Recorded in run.json.
   */
  launch?: { seed?: string | number; locale?: string; timeZone?: string; epoch?: string };
  /**
   * `allow`: the hosts beyond this machine a FastSim host may reach, for an app whose test backend is not here
   * (`api.staging.example.com`, or `*.staging.example.com` for every host under it). Anything else fails as offline,
   * so a run cannot reach production or an analytics service by accident.
   */
  network?: { allow?: string[] };
  /** What the person answered to each step of `setup guide`, so whoever comes next goes on from there. */
  setup?: { [step: string]: string };
  /** How long to wait for the app to attach, in ms. */
  attachTimeout?: number;
  /** The lint baseline `lint` compares against when no file is given. */
  lintBaseline?: string;
  /** Regular expressions for the text this app shows when it is broken; `smoke` and `crawl` report a match. */
  errorCopy?: string[];
  /**
   * The shape of an untranslated key, the smallest acceptable touch target in points, and how text contrast is
   * judged: `false` turns it off; otherwise the least ratio for ordinary and for large text (4.5 and 3, WCAG 2 AA)
   * and the testIDs to leave out, as regular expressions.
   */
  lint?: { i18nKeyPatterns?: string[]; minTouchTarget?: number; contrast?: false | { normal?: number; large?: number; ignore?: string[] } };
  /**
   * Regular expressions for the testIDs of controls whose content changes on
   * its own (a ticking clock, a countdown). Their text stops counting as a
   * commit, or `idle` would wait out its whole timeout on every screen that
   * shows one.
   */
  live?: string[];
  /** Keep React.StrictMode in the headless host. Off by default: its double renders inflate what the host measures. */
  strictMode?: boolean;
  /** Regular expressions matched against a control's testID and label. Lynkeus ships none: only the app knows which controls are irreversible. */
  crawl?: {
    /** Never pressed. */
    never?: string[];
    /** Close an overlay the app raises. */
    close?: string[];
    /** Go back. Without them the crawl takes a small control in the top-left corner for one. */
    back?: string[];
    /**
     * How to sign in: a macro's name in cases.macros (`app.signIn`) or a list of steps. The crawl runs it when a press
     * signed out and the way back is behind the sign-in, and first when it starts on the screen the steps wait for.
     */
    login?: string | unknown[];
    /**
     * Press switches, checkboxes and other toggles too, each flipped back right after. Off by default: what a toggle
     * changes can stay changed on the device.
     */
    toggles?: boolean;
  };
};

export const configFile = (root?: string) => path.join(root ?? process.cwd(), 'lynkeus.config.json');

const readConfig = (file: string): LynkeusConfig => {
  if (!fs.existsSync(file)) return {};
  try {
    const config = readJson<LynkeusConfig>(file);
    // Paths under `cases` are relative to the file that declares them.
    if (config.cases) config.cases.base = path.dirname(path.resolve(file));
    return config;
  } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** The app's configuration, under the one `LYNKEUS_CONFIG` names: cases and fixtures often live in a repository of their own. */
export const loadConfig = (root?: string): LynkeusConfig => {
  const own = readConfig(configFile(root));
  const extra = process.env.LYNKEUS_CONFIG ? readConfig(path.resolve(process.env.LYNKEUS_CONFIG)) : {};
  return { ...own, ...extra };
};

/**
 * A reader of the configuration that stays current: it parses again only when a config file's modification time
 * changes, so a long-lived process (the MCP server) sees what the agent wrote after it started, at the cost of a stat.
 */
export const configReader = (root?: string): (() => LynkeusConfig) => {
  const stamp = () =>
    [configFile(root), process.env.LYNKEUS_CONFIG ? path.resolve(process.env.LYNKEUS_CONFIG) : undefined]
      .map((file) => {
        if (!file) return '-';
        try {
          return String(fs.statSync(file).mtimeMs);
        } catch {
          return 'missing';
        }
      })
      .join('|');
  let seen: string | undefined;
  let config: LynkeusConfig = {};
  return () => {
    const now = stamp();
    if (now !== seen) {
      config = loadConfig(root);
      seen = now;
    }
    return config;
  };
};

/** Shell commands that bring the project's backend up and down, and a URL that answers once it can serve. `up` returns once it is started. */
export type BackendConfig = { up: string; down?: string; ready?: string; timeoutMs?: number };

export type CiConfig = {
  /** The backend of a CI job, when it is not started as `backend` at the top says. */
  backend?: BackendConfig;
  /** How many hosts of the app, and the command that starts one (`{port}` is where it dials). Default: headless. */
  hosts?: { count?: number; command?: string; timeoutMs?: number };
  /** Upload the run (needs a reports key); wins over `report.push.ci`. */
  push?: boolean;
  /** Extra `case run` flags, as on the command line. */
  run?: string[];
};

/** Where the driver listens and the agent dials when nothing says otherwise. */
export const DEFAULT_PORT = 8123;

export const portFromEnv = (config: LynkeusConfig = {}): number | undefined => (process.env.LYNKEUS_PORT ? Number(process.env.LYNKEUS_PORT) : config.port);

/** A list of regular expressions from the configuration, as one that matches any of them. */
export const anyOf = (patterns: string[] | undefined): RegExp | undefined => (patterns?.length ? new RegExp(patterns.join('|'), 'i') : undefined);

export const packageName = (root: string): string => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { name?: string }).name ?? path.basename(root);
  } catch {
    return path.basename(root);
  }
};
