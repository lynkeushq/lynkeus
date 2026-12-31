import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Element, Screen } from 'lynkeus-protocol';

import { emptyAnswer } from '../cases/stateHints.js';
import { edgesFile, lynkeusDir } from '../config.js';
import { androidInFront } from '../device/devices.js';
import { type Device, logboxDismissed, startAppAgain } from '../device/driver.js';
import { writeJson } from '../files.js';
import { load as loadEdges } from '../knowledge/edges.js';
import { navigatorRoutes, nestedNavigate, routeChain } from '../knowledge/nesting.js';
import { fixedEdges } from '../knowledge/plan.js';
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
  /** Requests other than GET, HEAD and OPTIONS the screen sent while it opened, and how many of them read-only mode answered itself. */
  writes?: number;
  blocked?: number;
};

/**
 * A route not opened: what tells it needs params, read before opening it or seen when it threw (or the app crashed)
 * opened without them.
 */
export type SmokeSkip = { route: string; why: string; by: 'read' | 'threw' | 'crashed' };

export type SmokeRun = {
  results: SmokeResult[];
  skipped: SmokeSkip[];
  /** Routes that are navigators, not opened: their screens are. */
  navigators?: string[];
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
  /** The hosts a target with no network may reach all the same (`network.allow`). */
  allowHosts?: string[];
  /** What each route needs to open, as the app's runtime reads it; the params type of a React Native app when left out. */
  routeParams?: RouteParamsInfo[];
  /** After each relaunch: what gets the app past what it shows on launch (a lock screen, a sign-in). */
  afterRelaunch?: () => Promise<void>;
  /** Answers every request other than GET, HEAD and OPTIONS with a 403 through the network layer (`netmock`), so no screen writes. */
  readOnly?: boolean;
  /** `dismiss` keeps React Native's LogBox closed for the whole run, a relaunch included; each error it showed is a problem of its route. */
  logbox?: 'dismiss';
  /** Why the app went away, from its host's log (a fatal JavaScript error), when the connection only says it left. */
  crashReason?: () => string | undefined;
  /**
   * Starts the app's host again, for a host Lynkeus started (`fastsim start`): a crash took the agent's connection, and
   * with it the host's own relaunch. False when this run cannot.
   */
  restartHost?: () => Promise<boolean>;
  onResult?: (r: SmokeResult) => void;
  onSkip?: (s: SmokeSkip) => void;
};

const TRANSITION_MS = 400;
// The agent's answer when the app has no navigation left: a render error unmounted its screens under a red box, and
// every route after it failed the same way after 10 s.
const NO_NAVIGATION = /Navigation container not found/;
const MAX_RELAUNCHES = 5;
// A host started again loads the whole bundle before its app attaches.
const HOST_RESTART_MS = 60_000;
// Routes in a row that fail with the same error: the app or its setup is broken, and every route after would fail too.
const SAME_FAILURES = 3;
// What a screen opened without the params it reads throws: a read of a member of undefined.
const PARAMS_ERROR = /TypeError|undefined is not an object|of undefined|Cannot destructure|is not an object/;
// The agent's answer when no navigator that is mounted has the screen: one inside a tab or stack not opened yet.
const NOT_MOUNTED = /No mounted navigator has a screen named/;
// The app went away under a call: it crashed (a native crash, an abort), not a render error React caught.
const CRASHED = /App disconnected mid-call|the app is gone/;
// Parents tried for a nested screen the route graph cannot place: enough for a tab bar, not a walk of every route.
const MAX_PARENTS = 6;
// Known presses tried for a screen no navigate opens, the most seen first.
const MAX_PRESS_WAYS = 3;
// A deny button of a system alert or permission prompt, in the words it lists: the system writes them in the device's
// language, so the common ones are here in the languages a test device is most often set to.
const DENY_WORDS = [
  "don[’']t allow|deny|not now|cancel|close|no|dismiss",
  'no permitir|denegar|ahora no|cancelar|cerrar|rechazar|descartar',
  'não permitir|negar|agora não|cancelar|fechar|recusar',
  'ne pas autoriser|refuser|pas maintenant|annuler|fermer|non',
  'nicht erlauben|ablehnen|nicht jetzt|abbrechen|schließen|nein',
  'non consentire|non consentito|nega|non ora|annulla|chiudi',
].join('|');
// What allows the least when no deny button shows: Android's "while using the app" and "only this time".
const ALLOW_LEAST =
  'while using the app|only this time|mientras se usa la app|mientras usas la app|solo esta vez|durante o uso do app|apenas desta vez|seulement cette fois|nur dieses mal|solo questa volta';
const DENY = new RegExp(`^(${DENY_WORDS}|${ALLOW_LEAST})$`, 'i');
const DENY_FIRST = new RegExp(`^(${DENY_WORDS})$`, 'i');
// What a prompt asks for, in its words, by the service name `os permissions grant` takes.
const ASKS_FOR: [string, RegExp][] = [
  ['camera', /camera|cámara|câmera|caméra|kamera|fotocamera/i],
  ['photos', /photo|fotos|foto|galería|galeria|médiathèque/i],
  ['microphone', /microphone|micrófono|microfone|mikrofon|microfono/i],
  ['location', /location|ubicación|localização|localisation|standort|posizione/i],
  ['contacts', /contacts|contactos|contatos|kontakte|contatti/i],
  ['notifications', /notification|notificaciones|notificações|mitteilungen|notifiche/i],
  ['calendar', /calendar|calendario|calendário|calendrier|kalender/i],
  ['bluetooth', /bluetooth/i],
  ['reminders', /reminders|recordatorios|lembretes|rappels|erinnerungen|promemoria/i],
  ['motion', /motion|movimiento|movimento|mouvement|bewegung/i],
  ['tracking', /tracking|rastre|rastrear|suivre|tracken|tracciare/i],
  ['health', /health|salud|saúde|santé|gesundheit|salute/i],
  ['speech', /speech|voz|parole|sprache|vocale/i],
  ['media', /media|música|musique|musik|musica/i],
];
// What `os permissions grant` takes (granted after the prompt showed, a Simulator still queues it: before the run).
const GRANTABLE = new Set(['camera', 'photos', 'microphone', 'location', 'contacts', 'calendar', 'reminders', 'motion', 'notifications']);

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
// 403 rather than a 2xx or a network error: the app sees a server that refused, which every screen already has a path
// for, where a fake success would let it show state that was never saved and a lost request reads as an outage.
const READ_ONLY_BODY = JSON.stringify({ error: 'blocked: Lynkeus runs read-only' });

/** Rules that answer each write method before the network; clearing first keeps a rule a reset did not drop from doubling. */
export const blockWrites = async (device: Device): Promise<void> => {
  try {
    await device.command('netmock', { action: 'clear' });
    // `^` is a regex that matches every path.
    for (const method of WRITE_METHODS) await device.command('netmock', { action: 'add', method, path: '^', status: 403, body: READ_ONLY_BODY });
  } catch (error) {
    throw new Error(`--read-only needs the network layer (netmock), and this host did not take it: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** Runs what has to write (a sign-in) with the write methods let through, and blocks them again after it. */
export const letWrite = async <T>(device: Device, run: () => Promise<T>): Promise<T> => {
  await device.command('netmock', { action: 'clear' });
  try {
    return await run();
  } finally {
    await blockWrites(device);
  }
};

const EARLIER = ', in an earlier smoke run; name the route to open it again';

/**
 * The routes earlier smoke runs (sibling folders of `outDir`) skipped because they threw or crashed the app when opened
 * without params, with why; a later run that opened one (named) forgets it.
 */
const earlierSkips = (outDir: string): Map<string, string> => {
  const parent = path.dirname(outDir);
  const learned = new Map<string, string>();
  let runs: string[] = [];
  try {
    // Run folders are named by their start time, so they sort in the order they ran.
    runs = fs
      .readdirSync(parent)
      .filter((d) => /^\d{4}-\d\d-\d\dT/.test(d) && path.join(parent, d) !== outDir)
      .sort();
  } catch {
    return learned;
  }
  for (const run of runs) {
    let summary: { results?: { route: string }[]; skipped?: SmokeSkip[] };
    try {
      summary = JSON.parse(fs.readFileSync(path.join(parent, run, 'summary.json'), 'utf8'));
    } catch {
      continue;
    }
    for (const r of summary.results ?? []) learned.delete(r.route);
    for (const s of summary.skipped ?? [])
      if (s.by === 'threw' || s.by === 'crashed' || s.why.endsWith(EARLIER)) learned.set(s.route, s.why.replace(EARLIER, ''));
  }
  return learned;
};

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

/**
 * Routes that cannot be opened by name: their params type requires one, their screen reads `route.params` with no
 * default, or an earlier smoke run in `smokeDir` saw them throw or crash the app without params. Each with why.
 */
const CONTROLS = new Set(['button', 'input', 'switch']);

const controlsOf = (screen: Screen): Element[] => screen.elements.filter((e) => CONTROLS.has(e.kind) && e.enabled && !e.hidden && !e.system && !e.offscreen);

const nameOf = (e: Element): string | undefined =>
  e.testId ? `#${e.testId}` : (e.text ?? e.accessibilityLabel) ? JSON.stringify((e.text ?? e.accessibilityLabel)!.slice(0, 40)) : undefined;

/** A view in front of every control a screen drew: what it shows (its texts and controls), and its controls, to know it again. */
export type Front = { named: string; controls: string[] };

/**
 * The view in front of a screen whose controls are all covered: a touch at each reaches something drawn after it, and
 * what is drawn after the last of them fills the window (a scanner, a sheet an earlier screen left open). Its controls
 * are the ones drawn after the covered ones.
 */
export const frontOf = (screen: Screen): Front | undefined => {
  const controls = controlsOf(screen).sort((a, b) => a.i - b.i);
  // A touch that reaches an element drawn before the control reaches what holds it (a pressable row): nothing in front.
  const blocked = (c: Element) => !!c.covered && (c.coveredBy === undefined || c.coveredBy > c.i);
  const last = controls.filter(blocked).at(-1);
  if (!last || !controls.filter((c) => c.i <= last.i).every(blocked)) return undefined;
  const window = screen.window.w * screen.window.h;
  const start = screen.elements.find((e) => e.i > last.i && !e.hidden && e.frame.w * e.frame.h >= 0.9 * window);
  if (!start) return undefined;
  const shown = [...new Set(screen.elements.filter((e) => e.i >= start.i && !e.hidden && !e.system).flatMap((e) => nameOf(e) ?? []))];
  return {
    named: shown.length ? `${shown.slice(0, 4).join(', ')}${shown.length > 4 ? ', …' : ''}` : 'a view over the whole window',
    controls: [...new Set(controls.filter((c) => c.i >= start.i).flatMap((c) => nameOf(c) ?? []))],
  };
};

/** Whether the view an earlier screen had in front is on this one too: every control it held is here. */
export const stillInFront = (screen: Screen, front: Front): boolean => {
  if (!front.controls.length) return false;
  const here = new Set(controlsOf(screen).flatMap((c) => nameOf(c) ?? []));
  return front.controls.every((c) => here.has(c));
};

export const routesNeedingParams = (read: RouteParamsInfo[], smokeDir: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const p of read) if (!p.free) out.set(p.route, p.why ?? `its params type requires one: ${p.shape}`);
  for (const [route, why] of earlierSkips(path.join(smokeDir, 'none'))) if (!out.has(route)) out.set(route, why);
  return out;
};

export const smoke = async (options: SmokeOptions): Promise<SmokeRun> => {
  if (!options.readOnly) return runSmoke(options);
  await blockWrites(options.device);
  try {
    return await runSmoke(options);
  } finally {
    // A rule left behind would refuse the app's own writes in every command after the run.
    if (options.device.server.connected) await options.device.command('netmock', { action: 'clear' }).catch(() => undefined);
  }
};

const runSmoke = async (options: SmokeOptions): Promise<SmokeRun> => {
  const { device, graph } = options;
  const read = options.routeParams ?? readRouteParams(options.appRoot, options.paramsFile, graph);
  const params = new Map(read.map((p) => [p.route, p]));
  const skipped: SmokeSkip[] = [];
  // A navigator is no screen of its own: navigating to its name fails ("No mounted navigator has a screen named"),
  // and its screens are opened instead. Named whole in `only`, it is tried.
  const containers = new Set(navigatorRoutes(graph));
  const navigators: string[] = [];
  const learned = earlierSkips(options.outDir);
  const routes = Object.keys(graph.screens)
    .filter((r) => (options.only ? options.only.some((o) => r === o || r.startsWith(o)) : true))
    .sort()
    .filter((route) => {
      if (!containers.has(route) || options.only?.includes(route)) return true;
      navigators.push(route);
      return false;
    })
    // A route whose params are unknown is tried: what it cannot do without one shows as its problem.
    .filter((route) => {
      const known = params.get(route);
      if (known && !known.free) {
        skipped.push({ route, why: known.why ?? `its params type requires one: ${known.shape}`, by: 'read' });
        return false;
      }
      // One an earlier run found throwing or crashing the app without params is not opened again, unless named.
      const before = learned.get(route);
      if (!before || options.only?.includes(route)) return true;
      skipped.push({ route, why: `${before}${EARLIER}`, by: 'read' });
      return false;
    });
  fs.mkdirSync(options.outDir, { recursive: true });
  const results: SmokeResult[] = [];
  let stopped: SmokeRun['stopped'];
  let stuck = false;
  // The target, while the app is still attached: a phone's app is relaunched by its id, a host's through the agent.
  const phone = onPhone(device.server);

  // Also asks for the answers' bodies: a screen whose request answered an empty list is one that needs a backend state.
  const keepLogBoxOut = async () => {
    if (options.logbox === 'dismiss' && device.server.hello?.commands?.includes('logbox'))
      await device.command('logbox', { keepOut: true }).catch(() => undefined);
    if (device.server.hello?.commands?.includes('networkBodies')) await device.command('networkBodies', { on: true }).catch(() => undefined);
  };

  // A crash that took the agent with it leaves nobody to ask for a relaunch: the host itself is started again then.
  const startAgain = async () => {
    try {
      await startAppAgain(device, options.appId);
    } catch (error) {
      if (device.server.connected || !(await options.restartHost?.())) throw error;
      await device.server.waitForApp(HOST_RESTART_MS);
    }
  };

  const recover = async () => {
    if (phone && !options.appId) throw new Error('App disconnected and no app id to relaunch (--app, app in lynkeus.config.json, or the agent’s hello)');
    // A host's app that left mid-relaunch comes back on its own; one that does not went with its host, and
    // startAppAgain says so.
    const back =
      !phone &&
      (await device.server.waitForApp(10_000).then(
        () => true,
        () => false,
      ));
    if (!back) await startAgain();
    await keepLogBoxOut();
    await clearOverlayIfShown(device, options.overlay);
    if (options.readOnly) await blockWrites(device);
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
  // A prompt closed by a relaunch is not the app breaking: it does not count toward the relaunches allowed.
  const relaunch = async (broke: string | undefined, counted = true): Promise<string | undefined> => {
    // A host (FastSim, headless) starts the app again through the agent, with no app id.
    if (phone && !options.appId) return 'the app lost its navigation and smoke has no app id to relaunch it (--app, or app in lynkeus.config.json)';
    if (counted && relaunches >= MAX_RELAUNCHES)
      return `the app lost its navigation ${MAX_RELAUNCHES + 1} times; smoke relaunched it after each of the first ${MAX_RELAUNCHES}`;
    if (counted) relaunches += 1;
    try {
      await startAgain();
      await keepLogBoxOut();
      await clearOverlayIfShown(device, options.overlay);
      // The sign-in after a relaunch writes: it runs with the rules down, and they go back up before the next route.
      if (options.readOnly) await device.command('netmock', { action: 'clear' });
      await options.afterRelaunch?.();
      if (options.readOnly) await blockWrites(device);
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
  // The presses runs saw lead somewhere (edges.jsonl): a screen no navigate opens may open from a press, as cases reach it.
  const walked = fixedEdges(loadEdges(edgesFile(options.appRoot)));
  let thrown: string | undefined;
  let same = 0;
  // What the last route left in front of the screen, and fronts a relaunch did not take away.
  let front: Front | undefined;
  const lasting = new Set<string>();
  for (const [n, route] of routes.entries()) {
    const t0 = performance.now();
    let result: SmokeResult = { route, ok: true, elements: 0, ms: 0, problems: [] };
    let opened = await open(route, result);
    // The app crashed under this route's own navigation: like a TypeError, most often a screen opened without the
    // params it needs. Said, skipped, and the app started again for the routes after it.
    if (opened.crashed) {
      const skip: SmokeSkip = {
        route,
        why: `it crashed the app when opened without params: ${opened.threw?.split('\n')[0]?.slice(0, 160)}`,
        by: 'crashed',
      };
      skipped.push(skip);
      options.onSkip?.(skip);
      const cannot = await relaunch(route);
      if (cannot) {
        stopped = { why: cannot, untried: routes.slice(n + 1) };
        break;
      }
      continue;
    }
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
    // A view the route before opened over the app (a scanner, a sheet) can stay over every route after it, each read
    // under it as clean: the app starts again and the route opens once more. One a relaunch keeps is the app's own.
    if (front && opened.screen && !lasting.has(front.named) && stillInFront(opened.screen, front)) {
      const cannot = await relaunch(undefined, false);
      if (cannot) {
        stopped = {
          why: `${front.named} stayed in front of the screens after ${results.at(-1)?.route ?? 'an earlier route'}, and ${cannot}`,
          untried: routes.slice(n),
        };
        break;
      }
      result = { route, ok: true, elements: 0, ms: 0, problems: [] };
      opened = await open(route, result);
      if (opened.screen && stillInFront(opened.screen, front)) lasting.add(front.named);
    }
    const covered = opened.screen ? frontOf(opened.screen) : undefined;
    if (covered) result.problems.push(`every control on it is covered: a touch reaches ${covered.named} instead, a view in front of the screen`);
    front = covered ?? (front && opened.screen && stillInFront(opened.screen, front) ? front : undefined);
    if (options.logbox === 'dismiss') result.problems.push(...(await logboxDismissed(device, { warnings: false })));
    // A system alert or permission prompt the screen raised stays in front of the app, and of every route and case
    // after it: said on this route, and closed before the next.
    const prompt = await promptInFront();
    const closed = prompt ? await closePrompt(prompt) : undefined;
    if (prompt) result.problems.push(`${prompt.said}; ${closed ? `smoke closed it (${closed})` : 'smoke could not close it'}`);
    result.ok = result.problems.length === 0;
    result.ms = Math.round(performance.now() - t0);
    results.push(result);
    options.onResult?.(result);
    // A prompt left in front stays over every route after it: each would only relaunch the app and fail behind it.
    if (prompt && !closed) {
      stopped = { why: stuckPrompt(prompt), untried: routes.slice(n + 1) };
      stuck = true;
      break;
    }
    const failure = opened.threw?.replace(/\d+/g, '#');
    same = failure !== undefined && failure === thrown ? same + 1 : failure === undefined ? 0 : 1;
    thrown = failure;
    if (same >= SAME_FAILURES && n < routes.length - 1) {
      stopped = { why: `${SAME_FAILURES} routes in a row failed the same way: ${opened.threw}`, untried: routes.slice(n + 1) };
      break;
    }
  }
  // Never left in front: the next run would find the app inactive under it.
  const left = stuck ? undefined : await promptInFront();
  if (left && !(await closePrompt(left))) {
    const note = stuckPrompt(left);
    stopped = stopped ? { ...stopped, why: `${stopped.why}; ${note}` } : { why: note, untried: [] };
  }
  if (device.server.connected && device.server.hello?.commands?.includes('networkBodies'))
    await device.command('networkBodies', { on: false }).catch(() => undefined);
  const run: SmokeRun = { results, skipped, ...(navigators.length ? { navigators } : {}), ...(stopped ? { stopped } : {}) };
  writeJson(path.join(options.outDir, 'summary.json'), run);
  return run;

  /**
   * A system alert or permission prompt in front of the app, what it asks for, and its deny button: iOS leaves the app
   * inactive under one, Android puts its permission controller in front, and either may list the alert's words.
   */
  async function promptInFront(): Promise<{ said: string; deny?: string; service?: string } | undefined> {
    if (!onPhone(device.server)) return undefined;
    const screen = await device.screen().catch(() => undefined);
    const words = (screen?.elements ?? []).filter((e) => e.system && e.text).map((e) => e.text!.trim());
    const deny = words.find((w) => DENY_FIRST.test(w)) ?? words.find((w) => DENY.test(w));
    // A launch or a transition passes through inactive for a moment.
    for (let i = 0; i < 10 && device.server.appState === 'inactive'; i++) await sleep(100);
    let android: string | undefined;
    if (device.server.appState === 'background' && device.server.hello?.platform === 'android') {
      const info = await device.resolved().catch(() => undefined);
      if (info?.platform === 'android' && info.id !== 'headless') android = (await androidInFront(info.id).catch(() => ({ prompt: undefined }))).prompt;
    }
    const alert = device.server.appState === 'inactive' || android !== undefined || (!!screen?.system && deny !== undefined);
    if (!alert) return undefined;
    const all = words.join(' ');
    const asks = ASKS_FOR.find(([, says]) => says.test(all))?.[0];
    const title = words.find((w) => !DENY.test(w) && w.length > 8);
    const said = asks
      ? `it asks for ${asks} permission${title ? ` ("${title.slice(0, 100)}")` : ''}`
      : android
        ? `an Android permission prompt came up over it (${android})`
        : `a system alert or prompt came up over it${title ? ` ("${title.slice(0, 100)}")` : ''}`;
    return { said, ...(deny ? { deny } : {}), ...(asks ? { service: asks } : {}) };
  }

  /** Why a run stops at a prompt it cannot close, and how the person gets past it. */
  function stuckPrompt(prompt: { said: string; service?: string }): string {
    const grant = prompt.service && GRANTABLE.has(prompt.service) ? `, or grant it before the run (\`os permissions grant ${prompt.service}\`)` : '';
    return `${prompt.said}, and smoke could not close it: answer it on the device${grant}, then run smoke again`;
  }

  /** Closes what promptInFront found: its deny button when listed, else a relaunch, which takes an app's prompt away. */
  async function closePrompt(prompt: { deny?: string }): Promise<string | undefined> {
    const gone = async () => {
      await sleep(300);
      return (await promptInFront()) === undefined;
    };
    if (prompt.deny) {
      await device.press({ text: prompt.deny }).catch(() => undefined);
      if (await gone()) return `pressed "${prompt.deny}"`;
    }
    const cannot = await relaunch(undefined, false);
    return !cannot && (await gone()) ? 'relaunched the app' : undefined;
  }

  /**
   * Navigates to a nested route the graph could not place, through each navigator that may hold it: those its own file
   * declares, else every navigator route (a tab bar's). True once the app shows it.
   */
  async function throughParents(route: string): Promise<boolean> {
    const declaredIn = graph.screens[route]?.declaredIn;
    const declaring = Object.values(graph.screens).filter((s) => s.route !== route && s.file !== null && s.file === declaredIn);
    const parents = (declaring.length ? declaring.map((s) => s.route) : navigatorRoutes(graph).filter((r) => r !== route)).slice(0, MAX_PARENTS);
    for (const parent of parents) {
      // A tab whose own stack holds the route (an object-built navigator) comes between the parent and the route.
      const call = nestedNavigate([...(routeChain(parent, { graph, observed }) ?? [parent]), ...(graph.screens[route]?.nestedIn ?? []), route]);
      try {
        await device.navigate(call.name, call.params);
      } catch {
        continue;
      }
      const now = await settledScreen(device, 800).catch(() => undefined);
      if (now && (now.route === route || now.path.includes(route))) return true;
    }
    return false;
  }

  /**
   * Opens a route no navigate reaches (a tab of a tab bar that is not open, which the app opens only from its own tab
   * press) the way runs reached it: on the screen a known press leads from, that press. True once the app shows it.
   */
  async function throughPresses(route: string): Promise<boolean> {
    const ways = walked
      .filter((e) => e.to === route && e.from !== route && !e.fromLayer && !e.toLayer && !e.typed && !e.via.startsWith('text:'))
      .sort((a, b) => b.seen - a.seen)
      .slice(0, MAX_PRESS_WAYS);
    for (const way of ways) {
      const chain = routeChain(way.from, { graph, observed });
      const call = chain && chain.length > 1 ? nestedNavigate(chain) : { name: way.from };
      const there = await device.navigate(call.name, call.params).then(
        () => true,
        () => throughParents(way.from),
      );
      if (!there) continue;
      const pressed = await device
        .waitFor({ target: { testId: way.via }, timeoutMs: 1500 })
        .then(() => device.press({ testId: way.via }))
        .then(
          () => true,
          () => false,
        );
      if (!pressed) continue;
      const now = await settledScreen(device, 800).catch(() => undefined);
      if (now && (now.route === route || now.path.includes(route))) return true;
    }
    return false;
  }

  /**
   * Opens one route and records what it shows into `result`; answers whether the app had no navigation left, whether it
   * crashed under this route's navigation, and what threw.
   */
  async function open(route: string, result: SmokeResult): Promise<{ gone: boolean; crashed?: boolean; threw?: string; screen?: Screen }> {
    let sent = false;
    let shown: Screen | undefined;
    try {
      if (!device.server.connected) await recover();
      const before = await device.requests();
      const from = (await device.screen()).route;
      // A screen inside a nested navigator (a tab of Settings) is reached through its parents, as `nav` reaches it:
      // the root navigator has no such screen.
      const chain = routeChain(route, { graph, observed });
      const call = chain && chain.length > 1 ? nestedNavigate(chain) : { name: route };
      sent = true;
      try {
        await device.navigate(call.name, call.params);
      } catch (error) {
        // A screen in a tab or stack not open yet: through the navigators that may hold it, as nav would be told to.
        // Then as runs reached it, by a press.
        if (!(error instanceof Error && NOT_MOUNTED.test(error.message))) throw error;
        if (!((await throughParents(route)) || (await throughPresses(route)))) {
          // A screen its navigator declares under a condition (a feature, a kind of user) is not there in this session.
          const when = graph.screens[route]?.when;
          throw when
            ? new Error(`no mounted navigator has it: its navigator declares it only when ${when}, which does not hold for this session's user`)
            : error;
        }
      }
      // A screen still sliding in reads its controls as covered.
      const screen = await settledScreen(device, 1500);
      shown = screen;
      const { requests } = await device.requests(before.requests.at(-1)?.id);
      result.reached = screen.route;
      const writes = requests.filter((r) => !READ_METHODS.has(r.method.toUpperCase()));
      if (writes.length) {
        result.writes = writes.length;
        if (options.readOnly) result.blocked = writes.filter((r) => r.mocked).length;
      }
      result.elements = screen.elements.length;
      if (screen.route !== route && !screen.path.includes(route))
        result.problems.push(screen.route === from ? `could not open it: still on ${from ?? '?'}` : `landed on ${screen.route ?? '?'}`);
      if (screen.elements.length && screen.elements.every((e) => e.kind === 'text' || !e.enabled)) result.problems.push('nothing to interact with');
      // FastSim reaches only this machine: a remote image it could not load is no problem of the screen.
      const noNetwork = !!device.server.hello?.native && !!device.server.hello.commands?.includes('clock');
      result.problems.push(...problemsOf(screen, requests, options.errorCopy, { noNetwork, allowHosts: options.allowHosts }));
      const slug = route.replace(/[^\w.]+/g, '_');
      result.screen = path.join(options.outDir, `${slug}.json`);
      // Bodies are not kept: only whether an answer held nothing to show, for case coverage's state hints.
      const kept = requests.map(({ request: _sent, response, ...r }) => {
        const empty = r.status !== undefined && r.status < 300 ? emptyAnswer(response?.body) : undefined;
        return empty ? { ...r, empty } : r;
      });
      writeJson(result.screen, { screen, requests: kept });
      if (options.screenshots) {
        result.screenshot = path.join(options.outDir, `${slug}.png`);
        await (onPhone(device.server) ? stillShot(device, result.screenshot) : device.screenshot(result.screenshot));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (sent && (CRASHED.test(message) || !device.server.connected)) return { gone: false, crashed: true, threw: options.crashReason?.() ?? message };
      result.problems.push(message);
      return { gone: NO_NAVIGATION.test(message), threw: message, ...(shown ? { screen: shown } : {}) };
    }
    return { gone: false, ...(shown ? { screen: shown } : {}) };
  }
};
