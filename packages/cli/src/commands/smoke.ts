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

  await clearOverlayIfShown(device, options.overlay);
  const observed = screens.observed(lynkeusDir(options.appRoot));
  for (const route of routes) {
    const t0 = performance.now();
    const result: SmokeResult = { route, ok: true, elements: 0, ms: 0, problems: [] };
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
      result.problems.push(error instanceof Error ? error.message : String(error));
    }
    result.ok = result.problems.length === 0;
    result.ms = Math.round(performance.now() - t0);
    results.push(result);
    options.onResult?.(result);
  }
  writeJson(path.join(options.outDir, 'summary.json'), results);
  return results;
};
