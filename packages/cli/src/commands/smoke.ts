import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { lynkeusDir } from '../config.js';
import { type Device, logboxDismissed } from '../device/driver.js';
import { writeJson } from '../files.js';
import { nestedNavigate, routeChain } from '../knowledge/nesting.js';
import { problemsOf } from '../knowledge/problems.js';
import { type RouteParamsInfo, readRouteParams } from '../knowledge/route-params.js';
import * as screens from '../knowledge/screens.js';
import type { ScreenGraph } from '../knowledge/types.js';
import { onPhone } from '../runtime.js';
import { settledScreen } from './drive.js';
import { clearOverlayIfShown, type Overlay } from './overlay.js';

export type SmokeResult = {
  route: string;
  ok: boolean;
  reached?: string;
  elements: number;
  ms: number;
  problems: string[];
  screen?: string;
  screenshot?: string;
};

/** A route not opened: what tells it needs params, read before opening it or seen when it threw opened without them. */
export type SmokeSkip = { route: string; why: string; by: 'read' | 'threw' };

export type SmokeRun = {
  results: SmokeResult[];
  skipped: SmokeSkip[];
  /** Why the run ended before the last route, and the routes it did not try. */
  stopped?: { why: string; untried: string[] };
};

export type SmokeOptions = {
  device: Device;
  graph: ScreenGraph;
  appRoot: string;
  /** Path of the route params type map, relative to appRoot. */
  paramsFile?: string;
  outDir: string;
  only?: string[];
  screenshots?: boolean;
  overlay?: Overlay;
  appId?: string;
  errorCopy?: RegExp;
  /** What each route needs to open, as the app's runtime reads it; the params type of a React Native app when left out. */
  routeParams?: RouteParamsInfo[];
  /** After each relaunch: what gets the app past what it shows on launch (a lock screen, a sign-in). */
  afterRelaunch?: () => Promise<void>;
  /** `dismiss` keeps React Native's LogBox closed for the whole run, a relaunch included; each error it showed is a problem of its route. */
  logbox?: 'dismiss';
  onResult?: (r: SmokeResult) => void;
  onSkip?: (s: SmokeSkip) => void;
};

const TRANSITION_MS = 400;
// The agent's answer when the app has no navigation left: a render error unmounted its screens under a red box, and
// every route after it failed the same way after 10 s.
const NO_NAVIGATION = /Navigation container not found/;
const MAX_RELAUNCHES = 5;
// Routes in a row that fail with the same error: the app or its setup is broken, and every route after would fail too.
const SAME_FAILURES = 3;
// What a screen opened without the params it reads throws: a read of a member of undefined.
const PARAMS_ERROR = /TypeError|undefined is not an object|of undefined|Cannot destructure|is not an object/;

// A native transition runs on after the JavaScript is quiet (a picture shows the screen before, then half of the
// push): wait out a push, then take pictures until two in a row match.
const stillShot = async (device: Device, file: string): Promise<void> => {
  await sleep(TRANSITION_MS);
  await device.screenshot(file);
  let last = fs.readFileSync(file);
  for (const until = Date.now() + 3000; Date.now() < until; ) {
    await sleep(250);
    await device.screenshot(file);
    const now = fs.readFileSync(file);
    if (now.equals(last)) return;
    last = now;
  }
};

export const smoke = async (options: SmokeOptions): Promise<SmokeRun> => {
  const { device, graph } = options;
  const read = options.routeParams ?? readRouteParams(options.appRoot, options.paramsFile, graph);
  const params = new Map(read.map((p) => [p.route, p]));
  const skipped: SmokeSkip[] = [];
  const routes = Object.keys(graph.screens)
    .filter((r) => (options.only ? options.only.some((o) => r === o || r.startsWith(o)) : true))
    .sort()
    // A route whose params are unknown is tried: what it cannot do without one shows as its problem.
    .filter((route) => {
      const known = params.get(route);
      if (known?.free ?? true) return true;
      skipped.push({ route, why: known!.why ?? `its params type requires one: ${known!.shape}`, by: 'read' });
      return false;
    });
  fs.mkdirSync(options.outDir, { recursive: true });
  const results: SmokeResult[] = [];
  let stopped: SmokeRun['stopped'];

  const keepLogBoxOut = async () => {
    if (options.logbox === 'dismiss' && device.server.hello?.commands?.includes('logbox'))
      await device.command('logbox', { keepOut: true }).catch(() => undefined);
  };

  const recover = async () => {
    if (!options.appId) throw new Error('App disconnected and no app id to relaunch (--app, app in lynkeus.config.json, or the agent’s hello)');
    await device.launchApp(options.appId, { fresh: true });
    await keepLogBoxOut();
    await clearOverlayIfShown(device, options.overlay);
  };

  // What took the app's screens away, from its log: the last error it printed, first line.
  const lastError = async (): Promise<string | undefined> => {
    if (!device.server.hello?.commands?.includes('logs')) return undefined;
    const lines = await device.command('logs').catch(() => []);
    const errors = (Array.isArray(lines) ? (lines as { level?: string; text?: unknown }[]) : []).filter(
      (l) => l?.level === 'error' && typeof l.text === 'string',
    );
    return (errors.at(-1)?.text as string | undefined)?.split('\n')[0]?.slice(0, 200);
  };
  let relaunches = 0;
  // Where the app stood when smoke began: a relaunch goes back there.
  let start: string | undefined;

  // The route before this one took the screens with it: it is the one that broke. Opened without the params it reads,
  // it threw a TypeError: it needs params, and is skipped, said so. Any other error is its problem.
  const blame = (broke: SmokeResult, why: string | undefined) => {
    if (why && PARAMS_ERROR.test(why)) {
      results.splice(results.indexOf(broke), 1);
      const skip: SmokeSkip = { route: broke.route, why: `it threw when opened without params: ${why}`, by: 'threw' };
      skipped.push(skip);
      options.onSkip?.(skip);
      return;
    }
    broke.problems.push(`the app's screens unmounted after it opened${why ? `: ${why}` : ''} (a render error, as a red box shows); smoke relaunched the app`);
    broke.ok = false;
    options.onResult?.(broke);
  };

  // A new process: an app only brought to the front keeps the tree a render error unmounted. What it stored stays
  // (signed in). Back on the route smoke started from, or the reason it cannot go on.
  const relaunch = async (broke: string | undefined): Promise<string | undefined> => {
    if (!options.appId) return 'the app lost its navigation and smoke has no app id to relaunch it (--app, or app in lynkeus.config.json)';
    if (relaunches >= MAX_RELAUNCHES)
      return `the app lost its navigation ${MAX_RELAUNCHES + 1} times; smoke relaunched it after each of the first ${MAX_RELAUNCHES}`;
    relaunches += 1;
    try {
      await device.launchApp(options.appId, { fresh: true });
      await keepLogBoxOut();
      await clearOverlayIfShown(device, options.overlay);
      await options.afterRelaunch?.();
    } catch (error) {
      return `relaunching the app after its screens unmounted failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    let screen = await device.screen().catch(() => undefined);
    if (screen?.route && start && screen.route !== start && !screen.path.includes(start)) {
      await device.navigate(start).catch(() => undefined);
      screen = await settledScreen(device, 1500).catch(() => undefined);
    }
    if (screen?.route) return undefined;
    return `the app came back without its navigation after a relaunch${broke ? `: it may restore ${broke}, the route that broke it, on launch (navigation state persistence)` : ''}`;
  };

  await keepLogBoxOut();
  await clearOverlayIfShown(device, options.overlay);
  start = (await device.screen().catch(() => undefined))?.route;
  const observed = screens.observed(lynkeusDir(options.appRoot));
  let thrown: string | undefined;
  let same = 0;
  for (const [n, route] of routes.entries()) {
    const t0 = performance.now();
    let result: SmokeResult = { route, ok: true, elements: 0, ms: 0, problems: [] };
    let opened = await open(route, result);
    if (opened.gone) {
      const broke = results.at(-1);
      const why = await lastError();
      if (broke) blame(broke, why);
      const cannot = await relaunch(broke?.route);
      if (cannot) {
        stopped = { why: cannot, untried: routes.slice(n) };
        break;
      }
      result = { route, ok: true, elements: 0, ms: 0, problems: [] };
      opened = await open(route, result);
    }
    if (options.logbox === 'dismiss') result.problems.push(...(await logboxDismissed(device, { warnings: false })));
    result.ok = result.problems.length === 0;
    result.ms = Math.round(performance.now() - t0);
    results.push(result);
    options.onResult?.(result);
    const failure = opened.threw?.replace(/\d+/g, '#');
    same = failure !== undefined && failure === thrown ? same + 1 : failure === undefined ? 0 : 1;
    thrown = failure;
    if (same >= SAME_FAILURES && n < routes.length - 1) {
      stopped = { why: `${SAME_FAILURES} routes in a row failed the same way: ${opened.threw}`, untried: routes.slice(n + 1) };
      break;
    }
  }
  writeJson(path.join(options.outDir, 'summary.json'), { results, skipped, ...(stopped ? { stopped } : {}) });
  return { results, skipped, ...(stopped ? { stopped } : {}) };

  /** Opens one route and records what it shows into `result`; answers whether the app had no navigation left, and what threw. */
  async function open(route: string, result: SmokeResult): Promise<{ gone: boolean; threw?: string }> {
    try {
      if (!device.server.connected) await recover();
      const before = await device.requests();
      const from = (await device.screen()).route;
      // A screen inside a nested navigator (a tab of Settings) is reached through its parents, as `nav` reaches it:
      // the root navigator has no such screen.
      const chain = routeChain(route, { graph, observed });
      const call = chain && chain.length > 1 ? nestedNavigate(chain) : { name: route };
      await device.navigate(call.name, call.params);
      // A screen still sliding in reads its controls as covered.
      const screen = await settledScreen(device, 1500);
      const { requests } = await device.requests(before.requests.at(-1)?.id);
      result.reached = screen.route;
      result.elements = screen.elements.length;
      if (screen.route !== route && !screen.path.includes(route))
        result.problems.push(screen.route === from ? `could not open it: still on ${from ?? '?'}` : `landed on ${screen.route ?? '?'}`);
      if (screen.elements.length && screen.elements.every((e) => e.kind === 'text' || !e.enabled)) result.problems.push('nothing to interact with');
      result.problems.push(...problemsOf(screen, requests, options.errorCopy));
      const slug = route.replace(/[^\w.]+/g, '_');
      result.screen = path.join(options.outDir, `${slug}.json`);
      writeJson(result.screen, { screen, requests });
      if (options.screenshots) {
        result.screenshot = path.join(options.outDir, `${slug}.png`);
        await (onPhone(device.server) ? stillShot(device, result.screenshot) : device.screenshot(result.screenshot));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.problems.push(message);
      return { gone: NO_NAVIGATION.test(message), threw: message };
    }
    return { gone: false };
  }
};
