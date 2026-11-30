import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { lynkeusDir } from '../config.js';
import type { Device } from '../device/driver.js';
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
  onResult?: (r: SmokeResult) => void;
};

const TRANSITION_MS = 400;
// The agent's answer when the app has no navigation left: a render error unmounted its screens under a red box, and
// every route after it failed the same way after 10 s (trial run 35: 129 of 130, 1298 s).
const NO_NAVIGATION = /Navigation container not found/;
const MAX_RELAUNCHES = 5;

// A native transition runs on after the JavaScript is quiet (trial run 20: About.png showed the screen before, then
// half of the push): wait out a push, then take pictures until two in a row match.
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

export const smoke = async (options: SmokeOptions): Promise<SmokeResult[]> => {
  const { device, graph } = options;
  const read = options.routeParams ?? readRouteParams(options.appRoot, options.paramsFile);
  const params = new Map(read.map((p) => [p.route, p]));
  const routes = Object.keys(graph.screens)
    .filter((r) => (options.only ? options.only.some((o) => r === o || r.startsWith(o)) : true))
    // A route whose params are unknown is tried: what it cannot do without one shows as its problem.
    .filter((r) => params.get(r)?.free ?? true)
    .sort();
  fs.mkdirSync(options.outDir, { recursive: true });
  const results: SmokeResult[] = [];

  const recover = async () => {
    if (!options.appId) throw new Error('App disconnected and no app id to relaunch (--app, app in lynkeus.config.json, or the agent’s hello)');
    await device.launchApp(options.appId, { fresh: true });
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

  await clearOverlayIfShown(device, options.overlay);
  const observed = screens.observed(lynkeusDir(options.appRoot));
  for (const route of routes) {
    const t0 = performance.now();
    let result: SmokeResult = { route, ok: true, elements: 0, ms: 0, problems: [] };
    for (let attempt = 0; attempt < 2; attempt++) {
      result = { route, ok: true, elements: 0, ms: 0, problems: [] };
      const gone = await open(route, result);
      // The route before this one took the screens with it: it is the one that broke. The app comes back as it was
      // (signed in), without its data cleared, and this route is opened again.
      if (!gone || attempt > 0 || !options.appId || relaunches >= MAX_RELAUNCHES) break;
      const before = results.at(-1);
      const why = await lastError();
      if (before) {
        before.problems.push(
          `the app's screens unmounted after it opened${why ? `: ${why}` : ''} (a render error, as a red box shows); smoke relaunched the app`,
        );
        before.ok = false;
        options.onResult?.(before);
      }
      relaunches += 1;
      try {
        await device.launchApp(options.appId, { fresh: false });
        await clearOverlayIfShown(device, options.overlay);
      } catch (error) {
        result.problems.push(`relaunching the app after its screens unmounted failed: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
    }
    result.ok = result.problems.length === 0;
    result.ms = Math.round(performance.now() - t0);
    results.push(result);
    options.onResult?.(result);
  }
  writeJson(path.join(options.outDir, 'summary.json'), results);
  return results;

  /** Opens one route and records what it shows into `result`; answers whether the app had no navigation left. */
  async function open(route: string, result: SmokeResult): Promise<boolean> {
    try {
      if (!device.server.connected) await recover();
      const before = await device.requests();
      const from = (await device.screen()).route;
      // A screen inside a nested navigator (a tab of Library) is reached through its parents, as `nav` reaches it
      // (trial run 30: smoke asked for Books by name and the root navigator has no such screen).
      const chain = routeChain(route, { graph, observed });
      const call = chain && chain.length > 1 ? nestedNavigate(chain) : { name: route };
      await device.navigate(call.name, call.params);
      // A screen still sliding in reads its controls as covered (trial run 25: About's back arrow).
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
      return NO_NAVIGATION.test(message);
    }
    return false;
  }
};
