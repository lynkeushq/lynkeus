import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Element, Screen, Target } from 'lynkeus-protocol';
import { PNG } from 'pngjs';

import { lynkeusDir } from '../config.js';
import { type Device, describeScreen, describeTrace, logboxNote, movedNote, NATIVE_COVER, NOT_DRAWN, nativeCover } from '../device/driver.js';
import { readJson, writeJson } from '../files.js';
import { lintContrast } from '../knowledge/contrast.js';
import { describeFindings, lintScreen } from '../knowledge/lint.js';
import { leafOf, nestedNavigate, routeChain } from '../knowledge/nesting.js';
import { describePerf, summarize, visitsFrom } from '../knowledge/perf.js';
import { coverName } from '../knowledge/why.js';
import { foldWhy } from '../knowledge/whyNoise.js';
import * as screens from '../knowledge/screens.js';
import { screenTree } from '../knowledge/tree.js';
import { type Base, type Ctx, define } from '../registry.js';
import {
  awayNote,
  describeKept,
  failureBeforePass,
  keptCaseFailure,
  keptFailure,
  overlappingRuns,
  laneLabel,
  onPhone,
  platformOf,
  runFailure,
  targetLane,
  whyFor,
  whyScope,
} from '../runtime.js';
import { bareWordNote, expectedOf, isRoute, parseTarget, partMatchNote, routeOf, scopedTarget, TARGET_HELP } from '../targets.js';
import { type LintBaseline, newFindings } from './check.js';
import { AXE_INSTALL, axeTap, findAxe } from '../device/axe.js';

const SCOPE_FLAGS = {
  in: { type: 'string' as const, help: 'the match nearest this target', value: 'target' },
  nth: { type: 'number' as const, help: 'the nth match, from 0', value: 'n' },
};

const coverOf = (device: Device): Promise<string | undefined> =>
  device.screen().then(
    (s) => logboxNote(s) ?? nativeCover(s),
    () => undefined,
  );

/** Whether a press failed on a button of a prompt the OS draws in front of the app, which the agent cannot reach. */
const underOsPrompt = (device: Device, error: unknown): boolean =>
  error instanceof Error && /^No element matches/.test(error.message) && onPhone(device.server) && device.server.appState === 'inactive';

/**
 * The Simulator's id when `device` is an iOS Simulator; a prompt there can be pressed through the person's AXe, which
 * reaches SpringBoard's alerts. Undefined on anything else: a phone, an emulator (`os permissions grant`), a host.
 */
const iosSimulator = async (device: Device): Promise<string | undefined> => {
  const info = await Promise.resolve()
    .then(() => device.resolved())
    .catch(() => undefined);
  return info?.platform === 'ios' && info.type === 'simulator' ? info.id : undefined;
};

/**
 * A press of a text target that failed on an OS prompt over the app, on the iOS Simulator, made again through AXe: the
 * press and only that, never a step of a case or any other touch. What it answered, or undefined to fail as before.
 */
const pressOsPrompt = async (device: Device, target: Target, error: unknown): Promise<{ via: string; label: string; active: boolean } | undefined> => {
  if (!underOsPrompt(device, error) || !('text' in target) || typeof target.text !== 'string' || target.within) return undefined;
  const udid = await iosSimulator(device);
  const axe = udid ? findAxe() : undefined;
  if (!udid || !axe) return undefined;
  const tapped = await axeTap(axe, target.text, udid);
  if (!tapped.ok) {
    if (error instanceof Error) error.message = `${error.message}; AXe could not press "${target.text}" on the OS prompt either: ${tapped.why}`;
    return undefined;
  }
  // The prompt going away hands the app back: active again within a moment.
  for (let i = 0; i < 30 && device.server.appState === 'inactive'; i++) await new Promise((r) => setTimeout(r, 100));
  return { via: 'axe', label: target.text, active: device.server.appState !== 'inactive' };
};

/** A press that failed while a native view covers the app says so: the agent alone only reads every control as covered. */
const withCover = async (device: Device, error: unknown): Promise<unknown> => {
  // A button of a prompt the OS draws in front of the app ("Don't Allow") is in no tree the agent reads.
  if (underOsPrompt(device, error) && error instanceof Error) {
    const simulator = await iosSimulator(device);
    const axe =
      simulator && !findAxe()
        ? `; on the iOS Simulator, \`press\` answers it with its button's words through AXe once it is installed (\`${AXE_INSTALL}\`)`
        : '';
    error.message = `${error.message}: the app is inactive, under a prompt the OS draws (a permission request), whose buttons the agent can press neither by text nor by point. Answer it beforehand: \`os permissions grant <service>\` (notifications on Android, camera, photos, location… on both; on the iOS Simulator the notifications prompt is answered once and kept), or answer it on the device${axe}`;
    return error;
  }
  if (!(error instanceof Error)) return error;
  // A message that already says a view the app did not draw is in front still gains LogBox's name: it is that view.
  const said = error.message.includes(NOT_DRAWN);
  const screen = await device.screen().catch(() => undefined);
  const cover = logboxNote(screen) ?? (said || !screen ? undefined : nativeCover(screen));
  if (cover) error.message = `${error.message} (${cover})`;
  return error;
};

// The looks below go through the app (`idle`), so a host with a clock of its own moves on between them.
const look = (device: Device, ms: number) => device.idle({ quietMs: ms, timeoutMs: ms * 2 }).catch(() => undefined);

/**
 * A control still under what covers it (a screen sliding in, the app coming back from a reset) takes no tap: a press
 * is lost and typing finds no focused input. Waited for as a case's steps wait: there, then not covered.
 */
export const untilUncovered = async (device: Device, target: Target, timeoutMs = 3000, typing = false): Promise<Element | null | undefined> => {
  // A point is pressed where it is, whatever covers it: the agent never lists one, so a wait would only run out.
  if ('x' in target) return undefined;
  const deadline = Date.now() + timeoutMs;
  const find = async () => (await device.server.call('find', target).catch(() => null)) as Element | null;
  // The keyboard of a focused field covers a control only until the press itself closes it (the agent does); a view
  // the app did not draw stays until someone answers it, and the press then says so.
  const stuck = async (e: Element) => {
    const screen = await device.screen();
    // Typing into the next field of a form: what covers it is the keyboard the last one left up, or a footer that rides
    // on it. The agent closes the keyboard and waits for the field itself, so a wait here would only run out.
    if (e.kind === 'input') return !!screen.system || (typing && screen.elements.some((x) => x.focused && x.i !== e.i));
    return !!screen.system || screen.elements.some((x) => x.focused);
  };
  let found = await find();
  if (!found) {
    await device.waitFor({ target, timeoutMs }).catch(() => undefined);
    found = await find();
  }
  while (found?.covered && Date.now() < deadline && !(await stuck(found))) {
    await look(device, 50);
    found = await find();
  }
  return found?.covered && (await stuck(found)) ? undefined : found;
};

/**
 * Why a press must not tap its target: still covered once the wait for it to clear ran out, so the finger would land
 * on what covers it and the press would pass with nothing pressed. Undefined for a target that is clear, or covered
 * only by the keyboard (the press closes it first) or by a view the app did not draw (the press says that itself).
 */
export const coveredRefusal = async (device: Device, target: Target, waitMs: number): Promise<string | undefined> => {
  const found = await untilUncovered(device, target, waitMs);
  if (!found?.covered) return undefined;
  const screen = await device.screen().catch(() => undefined);
  const cover = coverName(screen?.elements ?? [], found);
  const named = found.testId ? `#${found.testId}` : JSON.stringify((found.text ?? found.accessibilityLabel ?? '').slice(0, 40));
  return `${named} is ${cover}, still after ${waitMs / 1000} s: a tap there reaches that instead, and nothing would be pressed. Close or wait out what covers it (press it, \`back\`), or pass --covered to tap the point anyway`;
};

const coveredShape = (screen: Screen) =>
  screen.elements
    .filter((e) => e.covered && !e.hidden)
    .map((e) => `${e.i}@${Math.round(e.frame.x)},${Math.round(e.frame.y)}`)
    .join('|');

// What is on screen and where: a drawer sliding in brings rows in and moves them without covering anything.
const placedShape = (screen: Screen) =>
  screen.elements
    .filter((e) => !e.hidden)
    .map((e) => `${e.i}@${Math.round(e.frame.x)},${Math.round(e.frame.y)},${Math.round(e.frame.w)},${Math.round(e.frame.h)}${e.covered ? 'c' : ''}`)
    .join('|');

// Longer than a platform's screen transition: covered controls that stay so this long are covered for good (a header
// over a scrolled list), not by a screen still moving.
const STEADY_COVER_MS = 600;
// An animation begins a frame or more after the press: nothing moving for this long is a screen at rest.
const STEADY_MOVE_MS = 300;

/**
 * The screen once the app is quiet and done moving. A native transition or an animation on the UI thread changes no
 * React state, so a quiet app can still be sliding the next screen or a drawer in: the screen is read again until
 * nothing has moved for a while.
 */
export const settledScreen = async (device: Device, timeoutMs = 3000): Promise<Screen> => {
  await device.idle({ quietMs: 200, timeoutMs }).catch(() => undefined);
  let screen = await device.screen();
  let shape = placedShape(screen);
  let since = Date.now();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && Date.now() - since < (coveredShape(screen) ? STEADY_COVER_MS : STEADY_MOVE_MS)) {
    // A host on a clock of its own answers a look at once: the steady time is still the wall's.
    await Promise.all([look(device, 100), new Promise((r) => setTimeout(r, 50))]);
    screen = await device.screen();
    const now = placedShape(screen);
    if (now !== shape) {
      shape = now;
      since = Date.now();
    }
  }
  return screen;
};

// A screen still landing reads every control as covered for a second or so (after `call reset`), which
// is no native view over the app: said only of a cover that is still there after this.
const COVER_CONFIRM_MS = 2000;

export const confirmedScreen = async (device: Device): Promise<Screen> => {
  let screen = await device.screen();
  for (const until = Date.now() + COVER_CONFIRM_MS; nativeCover(screen) === NATIVE_COVER && Date.now() < until; ) {
    await Promise.all([look(device, 200), new Promise((r) => setTimeout(r, 200))]);
    screen = await device.screen();
  }
  return screen;
};

// The OS takes a moment to put the browser up once the app hands it a URL; the app says so when it steps back.
const AWAY_WAIT_MS = 1500;

/** Whether a press sent the app behind something else, and what: waited for only when the press opened a URL. */
export const awayAfter = async (device: Device, opened: string | undefined): Promise<string | undefined> => {
  if (opened && onPhone(device.server) && device.server.appState === 'active') {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        device.server.off('appstate', done);
        resolve();
      };
      const timer = setTimeout(done, AWAY_WAIT_MS);
      device.server.on('appstate', done);
    });
  }
  return awayNote(device.server, opened);
};

/**
 * `wait --anyOf` with routes among its targets: the agent's anyOf takes elements only, so the routes are read off the
 * screen here, and the elements asked of the agent a moment at a time, until one holds.
 */
const anyRouteOrTarget = async (device: Device, routes: string[], targets: Target[], timeoutMs: number, said: string[]) => {
  const started = Date.now();
  let route: string | undefined;
  for (;;) {
    const screen = await device.screen();
    route = screen.route;
    const reached = routes.find((r) => screen.route === r || screen.path.includes(r));
    if (reached) return { route, matched: { route: reached }, waitedMs: Date.now() - started };
    if (targets.length) {
      const hit = await device.waitFor({ anyOf: targets, timeoutMs: 250 }).catch(() => undefined);
      if (hit) return hit;
    } else await new Promise((r) => setTimeout(r, 100));
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for any of ${said.join(', ')} (on ${route ?? 'no route'})`);
  }
};

const graphOrNull = (ctx: Base) => {
  try {
    return ctx.graph();
  } catch {
    return null;
  }
};

/** The note `bareWordNote` makes about a bare word, against the routes the route graph and the screens read so far name. */
const bareWordOnScreen = async (ctx: Base, device: Device, raw: string): Promise<string | undefined> => {
  if (raw.startsWith('route:') || !isRoute(raw)) return undefined;
  const known = new Set<string>(screens.observed(lynkeusDir(ctx.root)).keys());
  for (const route of Object.keys(graphOrNull(ctx)?.screens ?? {})) known.add(route);
  const screen = await device.screen().catch(() => undefined);
  if (!screen) return undefined;
  if (screen.route) known.add(screen.route);
  const texts = screen.elements.filter((e) => !e.hidden || e.hidden === 'inert').flatMap((e) => [e.text, e.accessibilityLabel].filter((t): t is string => !!t));
  return bareWordNote(raw, texts, known);
};

const DEVICE_LANES = ['ios', 'android'];
const WHY_LANES = [...DEVICE_LANES, 'fastsim:ios', 'fastsim:android', 'headless'];
const HOST_LANE_NAMES: Record<string, string> = { 'fastsim:ios': 'FastSim iOS', 'fastsim:android': 'FastSim Android', headless: 'headless' };

// How long an end of a swipe given as a target is waited for.
const SWIPE_END_MS = 5000;

export const driveCommands = [
  define({
    name: 'screen',
    mcp: 'core',
    mcpOmit: ['record', 'tree', 'verbose', 'frames'],
    mcpDetails: 'One line per element: index, kind, #testId, label, value, state (~disabled ~covered ~inert). The header counts what is not presented.',
    group: 'drive',
    summary: 'Route, path and every element on screen, in ms',
    details:
      'One line per element: index, kind, #testId, label, value and state (`~disabled`, `~covered`, `~inert`). What the platform is not presenting is left out and counted in the header; `--all` lists it. `--frames` adds each centre in points; `--verbose` the commit count and cost. `--tree` prints nested lines with no geometry: the form to diff. `--record` keeps the structure under .lynkeus/screens/ and notes what changed since the last read.',
    flags: {
      tree: { type: 'boolean', help: 'as a tree of meaning, without frames' },
      record: { type: 'boolean', help: 'keep it under .lynkeus/screens/ and report changes (or LYNKEUS_RECORD_SCREENS=1)' },
      all: { type: 'boolean', help: 'also list what is not presented' },
      frames: { type: 'boolean', help: 'with each centre, in points' },
      verbose: { type: 'boolean', help: 'commit count and read cost in the header' },
    },
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const screen = await confirmedScreen(device);
      const away = awayNote(device.server);
      if (ctx.flags.record || process.env.LYNKEUS_RECORD_SCREENS === '1') {
        const change = screens.record(lynkeusDir(ctx.root), screen);
        if (change) ctx.err(`screen changed since last read:\n${screens.describeChange(change)}`);
      }
      const options = { all: Boolean(ctx.flags.all), frames: Boolean(ctx.flags.frames), verbose: Boolean(ctx.flags.verbose) };
      const text = ctx.flags.tree ? screenTree(screen) : describeScreen(screen, options);
      return { text: away ? `! ${away}\n${text}` : text, json: away ? { ...screen, away } : screen };
    },
  }),
  define({
    name: 'press',
    mcp: 'core',
    mcpOmit: ['hold', 'js', 'nth'],
    group: 'drive',
    summary: 'A finger on an element',
    details:
      'Waits for the target to hold still first, and for what covers it to go (3 s); one still covered then is refused, naming what covers it, since the tap would reach that instead (`--covered` taps it anyway; `--js` calls its onPress and ignores covering). On a device, while the screen is still committing (a banner or an image arriving above the target), it also waits, up to a second, for the layout to stop moving, and measures again. Right after a swipe it waits for the scroll to stop coasting (a tap on a decelerating scroll only stops it). A control that still moved out from under the finger is said: the press may have landed on what was there before; let the screen settle (`idle`, `app.idle` in a case) and press again.',
    positionals: [{ name: 'target', help: TARGET_HELP, required: true }],
    flags: {
      ...SCOPE_FLAGS,
      hold: { type: 'number', help: 'hold for this long', value: 'ms' },
      js: { type: 'boolean', help: 'call onPress directly instead of a synthesized touch' },
      settle: { type: 'boolean', help: 'wait for the app to stop committing and nothing to move, then print the screen' },
      covered: { type: 'boolean', help: 'tap the target where it is even though something covers it: the tap reaches what covers it' },
    },
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const target = scopedTarget(ctx.args[0]!, ctx.flags);
      // A control a screen is still sliding over takes no tap: waited for as a case's press waits (a case's step
      // waited, and refuses a covered target, itself). One still covered then is refused, naming what covers it.
      if (!ctx.waited && !ctx.flags.js && !ctx.flags.covered) {
        const refused = await coveredRefusal(device, target, 3000);
        if (refused) throw new Error(refused);
      } else if (!ctx.waited) await untilUncovered(device, target);
      let prompt: Awaited<ReturnType<typeof pressOsPrompt>>;
      const result = await device
        .press({
          ...target,
          holdMs: ctx.flags.hold as number | undefined,
          mode: ctx.flags.js ? 'js' : undefined,
        })
        .catch(async (error: unknown) => {
          prompt = await pressOsPrompt(device, target, error);
          if (prompt) return undefined;
          throw await withCover(device, error);
        });
      if (!result) {
        const said = `pressed "${prompt!.label}" on the prompt the OS drew over the app, through AXe${prompt!.active ? '' : '; the app is still inactive: another prompt may be in front'}`;
        return { text: said, json: { pressed: prompt!.label, via: prompt!.via, osPrompt: true, appActive: prompt!.active } };
      }
      const away = await awayAfter(device, result.opened);
      if (away) return { text: `! ${away}`, json: { ...result, away } };
      const part = partMatchNote(scopedTarget(ctx.args[0]!, ctx.flags), result.element);
      const pressed = part ? { ...result, part } : result;
      const note =
        [part ? `! pressed ${part}: if that is not the one, write its whole label or its testID` : '', result.moved ? `! ${movedNote(result.moved)}` : '']
          .filter(Boolean)
          .join('\n') || undefined;
      if (!ctx.flags.settle) return note ? { text: note, json: pressed } : { json: pressed };
      const screen = await settledScreen(device);
      const late = awayNote(device.server);
      return late
        ? { text: `! ${late}`, json: { ...pressed, away: late } }
        : { text: [note, describeScreen(screen)].filter(Boolean).join('\n'), json: pressed };
    },
  }),
  define({
    name: 'type',
    mcp: 'core',
    mcpOmit: ['paste', 'nth'],
    group: 'drive',
    summary: 'Type into the focused input, or tap a target first',
    positionals: [
      { name: 'text', help: 'what to type', required: true },
      { name: 'target', help: `tap this first: ${TARGET_HELP}` },
    ],
    flags: {
      ...SCOPE_FLAGS,
      paste: { type: 'boolean', help: 'insert at once instead of key by key' },
      submit: { type: 'boolean', help: 'then the return key (onSubmitEditing)' },
      clear: { type: 'boolean', help: 'clear the field first' },
    },
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const target = ctx.args[1] ? scopedTarget(ctx.args[1], ctx.flags) : undefined;
      if (target) await untilUncovered(device, target, undefined, true);
      return {
        json: await device.type({ text: ctx.args[0]!, target, paste: !!ctx.flags.paste, clear: !!ctx.flags.clear, submit: !!ctx.flags.submit }),
      };
    },
  }),
  define({
    name: 'swipe',
    mcp: 'core',
    group: 'drive',
    summary: 'A drag; on a target, drives its gesture (a slider, a sheet)',
    details:
      'On a target the finger lands just inside the edge the drag moves away from (a slider dragged right, at its left end) and travels 60% of the screen, or `--distance`: the same command works on both platforms, with no coordinates. `--from`/`--to` place both ends instead, each a point (x,y) or a target, whose centre is used.',
    positionals: [
      { name: 'direction', help: 'the way the finger goes, up | down | left | right: up shows what is further down (omit when giving --from/--to)' },
      { name: 'target', help: TARGET_HELP },
    ],
    flags: {
      distance: { type: 'number', help: 'how far, in points', value: 'pt' },
      from: { type: 'string', help: 'where the finger lands: x,y or a target', value: 'x,y|target' },
      to: { type: 'string', help: 'where it lifts: x,y or a target', value: 'x,y|target' },
      duration: { type: 'number', help: 'how long the drag takes, ms', value: 'ms' },
    },
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const durationMs = ctx.flags.duration as number | undefined;
      const point = async (flag: 'from' | 'to') => {
        const given = ctx.flags[flag] as string;
        const parts = given.split(',').map((n) => (n.trim() === '' ? Number.NaN : Number(n.trim())));
        if (parts.length === 2 && parts.every(Number.isFinite)) return { x: parts[0]!, y: parts[1]! };
        // Numbers that make no point are a mistake in the point, not the text of a target.
        if (/^[\d\s.,-]+$/.test(given)) throw new Error(`--${flag} must be two numbers, as x,y, or a target`);
        const target = parseTarget(given);
        const until = Date.now() + SWIPE_END_MS;
        for (;;) {
          const found = (await device.server.call('find', target).catch(() => null)) as Element | null;
          if (found) return { x: found.frame.x + found.frame.w / 2, y: found.frame.y + found.frame.h / 2 };
          if (Date.now() >= until) throw new Error(`--${flag}: ${given} is not on screen`);
          await device.idle({ quietMs: 50, timeoutMs: 200 }).catch(() => undefined);
        }
      };
      if (ctx.flags.from || ctx.flags.to) {
        if (!ctx.flags.from || !ctx.flags.to) throw new Error('--from and --to go together');
        return { json: await device.swipe({ from: await point('from'), to: await point('to'), durationMs }) };
      }
      const direction = ctx.args[0] as 'up' | 'down' | 'left' | 'right';
      if (!['up', 'down', 'left', 'right'].includes(direction)) throw new Error('swipe needs a direction (up, down, left or right), or --from and --to');
      if (ctx.args[1]) {
        const distance = ctx.flags.distance as number | undefined;
        return { json: await device.swipe({ direction, target: parseTarget(ctx.args[1]), distance, durationMs }) };
      }
      await device.swipe({ direction });
      return { json: { direction } };
    },
  }),
  define({
    name: 'back',
    group: 'drive',
    summary: 'Back, as a person goes back: an open drawer, menu or sheet closes first, else the current route pops',
    needs: 'app',
    mcp: 'core',
    run: async (ctx) => {
      const result = await (await ctx.device()).back();
      return {
        text: result?.closed
          ? `closed the ${result.closed.replace(/^(close|dismiss) /i, '')}; still on ${result.route ?? '?'}`
          : `back on ${result?.route ?? '?'}`,
        json: result,
      };
    },
  }),
  define({
    name: 'nav',
    group: 'drive',
    summary: 'Jump straight to a route (a teleport, not a user action)',
    details:
      'A screen inside a nested navigator is reached through its parents, which nav finds itself: from the path the screen had when a run last saw it, else from the route graph (`lynkeus map build`). `{ "screen": "Inner" }` in the params names the nested screen of a navigator route, as React Navigation takes it. The answer names the screen it lands on, and `via` the parents it went through.',
    positionals: [
      { name: 'route', help: 'e.g. Settings.Main', required: true },
      { name: 'params', help: 'JSON params' },
    ],
    needs: 'app',
    run: async (ctx) => {
      const route = routeOf(ctx.args[0]!);
      const params = ctx.args[1] ? (JSON.parse(ctx.args[1]) as object) : undefined;
      const chain = routeChain(route, { graph: graphOrNull(ctx), observed: screens.observed(lynkeusDir(ctx.root)) });
      const call = chain && chain.length > 1 ? nestedNavigate(chain, params) : { name: route, params };
      await (await ctx.device()).navigate(call.name, call.params);
      return { json: { route: leafOf(route, params), ...(call.name !== route ? { via: chain!.slice(0, -1) } : {}) } };
    },
  }),
  define({
    name: 'wait',
    mcp: 'core',
    mcpOmit: ['nth', 'since'],
    group: 'drive',
    summary: 'Until a route or element appears (or leaves), any of several targets appears, or a number of ms',
    positionals: [{ name: 'what', help: `Route | route:index | ${TARGET_HELP} | 800 (ms)` }],
    flags: {
      ...SCOPE_FLAGS,
      anyOf: { type: 'list', help: 'accept any of these targets (repeatable)', value: 'target' },
      gone: { type: 'boolean', help: 'until it leaves the screen' },
      scroll: {
        type: 'boolean',
        help: 'scroll until it is in the window and not covered (by a tab bar, a header); a target on another page of a pager turns the pager to it, after this page is scrolled through',
      },
      enabled: {
        type: 'boolean',
        help: 'until it is present and enabled too (a form button that waits on its fields); a control is always waited for until it takes touches, as a press needs',
      },
      timeout: { type: 'number', help: 'give up after', default: 10000, value: 'ms' },
      since: { type: 'number', help: 'a trace mark: a route reached after it counts, even if already left', value: 'seq' },
    },
    needs: 'app',
    run: async (ctx) => {
      const raw = ctx.args[0];
      if (raw && /^\d+$/.test(raw)) {
        await new Promise((r) => setTimeout(r, Number(raw)));
        return { json: { waitedMs: Number(raw) } };
      }
      const given = (ctx.flags.anyOf as string[] | undefined) ?? [];
      // A route among them is a route, as anywhere else (`anyOf: [SignIn, Welcome]` is two routes, not two texts).
      const routes = given.filter(isRoute).map(routeOf);
      const anyOf = given.filter((t) => !isRoute(t)).map((target) => scopedTarget(target, ctx.flags));
      if (!raw && !given.length) throw new Error('wait needs a route, target, milliseconds, or --anyOf');
      // Which of several should leave? Ambiguous, and the agent would wait for presence instead.
      if (given.length && ctx.flags.gone) throw new Error('wait --gone takes one target, not --anyOf');
      const device = await ctx.device();
      if (routes.length && !raw) return { json: await anyRouteOrTarget(device, routes, anyOf, ctx.flags.timeout as number, given) };
      try {
        const waited = await device.waitFor({
          ...(raw ? (isRoute(raw) ? { route: routeOf(raw) } : { target: scopedTarget(raw, ctx.flags) }) : {}),
          ...(anyOf?.length ? { anyOf } : {}),
          gone: ctx.flags.gone ? true : undefined,
          scroll: ctx.flags.scroll ? true : undefined,
          ...(ctx.flags.enabled ? { enabled: true } : {}),
          timeoutMs: ctx.flags.timeout as number,
          since: ctx.flags.since as number | undefined,
        });
        // A text of anyOf matches part of a label, as a press does: "Google" holds for "Link Google", and the wait ends
        // on the screen before the one meant. Said, as a press says it.
        const matched = anyOf.length ? waited.matched : undefined;
        const found = matched && 'text' in matched ? ((await device.server.call('find', matched).catch(() => null)) as Element | null) : null;
        const part = matched && found ? partMatchNote(matched, found) : undefined;
        return part ? { text: `! anyOf ${part}: if that is not the one, write its whole label or its testID`, json: { ...waited, part } } : { json: waited };
      } catch (error) {
        const note = raw && !ctx.flags.gone ? await bareWordOnScreen(ctx, device, raw) : undefined;
        if (!note || !(error instanceof Error)) throw error;
        throw new Error(`${error.message} — ${note}`);
      }
    },
  }),
  define({
    name: 'screenshot',
    group: 'drive',
    summary: 'What the screen looks like right now, written to a file',
    details:
      'A host that draws the app (Lynkeus FastSim) captures its own frame, within the output folders it allows; a device or simulator is captured by its OS; the headless host renders nothing to capture.',
    positionals: [{ name: 'file', help: 'where to write the png', required: true }],
    needs: 'app',
    run: async (ctx) => {
      const file = path.resolve(ctx.args[0]!);
      await (await ctx.device()).screenshot(file);
      return { text: file, json: { file } };
    },
  }),
  define({
    name: 'see',
    group: 'drive',
    summary: 'Assert a route or element is on screen now (exit 1 if not)',
    positionals: [{ name: 'what', help: `Route | route:index | ${TARGET_HELP}`, required: true }],
    flags: {
      absent: { type: 'boolean', help: 'assert it is not there' },
      within: { type: 'number', help: 'allow it this long to appear', default: 0, value: 'ms' },
    },
    needs: 'app',
    run: async (ctx) => {
      const raw = ctx.args[0]!;
      const device = await ctx.device();
      try {
        const result = await device.waitFor({
          ...(isRoute(raw) ? { route: routeOf(raw) } : { target: parseTarget(raw) }),
          gone: ctx.flags.absent ? true : undefined,
          timeoutMs: Math.max(1, ctx.flags.within as number),
        });
        return { text: `${ctx.flags.absent ? 'gone' : 'on screen'}: ${raw}`, json: result };
      } catch {
        const cover = ctx.flags.absent ? undefined : await coverOf(device);
        return { text: `${ctx.flags.absent ? 'still on screen' : 'not on screen'}: ${raw}${cover ? ` (${cover})` : ''}`, json: { ok: false }, code: 1 };
      }
    },
  }),
  define({
    name: 'idle',
    group: 'drive',
    summary: 'Until the app stops committing: data arrived, animations done',
    details:
      'A screen that has not started looks exactly like one that has finished — both are quiet. `--after <commit>`, given the commit count from before whatever was supposed to happen, waits for the app to commit past it first.',
    flags: {
      quiet: { type: 'number', help: 'no commit for this long counts as settled', default: 300, value: 'ms' },
      timeout: { type: 'number', help: 'give up after (the answer says whether it settled)', default: 5000, value: 'ms' },
      after: { type: 'number', help: 'a commit count from before: quiet only counts once the app has committed past it', value: 'commit' },
    },
    needs: 'app',
    run: async (ctx) => ({
      json: await (await ctx.device()).idle({
        quietMs: ctx.flags.quiet as number,
        timeoutMs: ctx.flags.timeout as number,
        after: ctx.flags.after as number | undefined,
      }),
    }),
  }),
  define({
    name: 'requests',
    group: 'drive',
    summary: 'The HTTP requests the app made: method, path, status, ms',
    flags: { last: { type: 'number', help: 'how many', default: 30, value: 'n' } },
    needs: 'app',
    run: async (ctx) => {
      const result = await (await ctx.device()).requests();
      const list = result.requests.slice(-(ctx.flags.last as number));
      const lines = [
        `in flight: ${result.inFlight}${result.held ? `, held: ${result.held}` : ''}`,
        ...list.map(
          (r) =>
            `${String(r.status ?? '…').padStart(4)} ${String(r.ms ?? '').padStart(6)}ms ${r.method.padEnd(6)} ${r.url}${r.error ? `  (${r.error})` : ''}${r.mocked ? '  (mocked)' : r.patched ? '  (patched)' : ''}`,
        ),
      ];
      return { text: lines.join('\n'), json: { inFlight: result.inFlight, held: result.held ?? 0, requests: list } };
    },
  }),
  define({
    name: 'trace',
    group: 'drive',
    summary: 'What happened, in order: routes, requests, store diffs, touches, commands',
    flags: {
      since: { type: 'number', help: 'only after this seq (from a previous trace)', value: 'seq' },
      last: { type: 'number', help: 'how many', default: 60, value: 'n' },
    },
    needs: 'app',
    run: async (ctx) => {
      const result = await (await ctx.device()).trace(ctx.flags.since as number | undefined);
      const events = result.events.slice(-(ctx.flags.last as number));
      ctx.err(`last seq ${result.last}`);
      return { text: describeTrace(events), json: { last: result.last, events } };
    },
  }),
  define({
    name: 'call',
    mcp: 'core',
    group: 'drive',
    summary: 'An app command registered with qa.register (reset, busy, …)',
    positionals: [
      { name: 'command', help: 'its name', required: true },
      { name: 'params', help: 'JSON params' },
    ],
    needs: 'app',
    run: async (ctx) => ({ json: await (await ctx.device()).command(ctx.args[0]!, ctx.args[1] ? JSON.parse(ctx.args[1]) : undefined) }),
  }),
  define({
    name: 'hello',
    group: 'drive',
    summary: 'What the app said about itself: platform, native, registered commands',
    needs: 'app',
    run: async (ctx) => {
      const { language, locale } = ctx.config;
      const hello = { ...(await ctx.device()).server.hello, ...(language || locale ? { locale: { language, ...locale } } : {}) };
      return { text: JSON.stringify(hello, null, 2), json: hello };
    },
  }),
  define({
    name: 'launch',
    group: 'drive',
    summary: 'Relaunch the app and wait for the agent',
    positionals: [{ name: 'bundleId', help: 'or --app' }],
    flags: { clean: { type: 'boolean', help: "run the app's reset command first, if it is attached" } },
    needs: 'app',
    run: async (ctx) => {
      const device = await ctx.device();
      const appId = ctx.args[0] ?? (ctx.flags.app as string | undefined) ?? ctx.config.app ?? device.appId ?? undefined;
      if (!appId) throw new Error('launch needs a bundle id (argument, --app, or app in lynkeus.config.json), and the app’s agent did not say it');
      if (ctx.flags.clean) await device.command('reset').catch(() => undefined);
      await device.launchApp(appId, { fresh: true });
      await device.idle({ quietMs: 200, timeoutMs: 3000 }).catch(() => undefined);
      const screen = await device.screen();
      return { text: describeScreen(screen), json: screen };
    },
  }),
  define({
    name: 'why',
    mcp: 'core',
    mcpOmit: ['route'],
    mcpDetails:
      "Runs by itself after a failed step. With nothing given it explains the last failed case of the last case_run, on whichever lane it ran (FastSim, headless or a device), and names the lane; give what you looked for to read the app now. One server is shared by every agent of a session (subagents too), so the last run may be another agent's: give case (its id) to explain the last failure of your own case, and run (a run's name or folder) to explain a failure of an earlier run.",
    group: 'drive',
    summary: 'Why the last thing failed: screen, requests and trace read as rules',
    details:
      "Runs by itself after a failed press, wait, type, swipe or nav. With no target it explains the last failed case of the last `case run`, on whichever lane it ran (a FastSim host, the headless host, a Simulator, emulator or phone), named in the answer, as the run read it at the failure; after a command of yours, that command. `--case <id>` explains the last failure of that case instead, from any run this process kept: on an MCP server several agents share, the last run may be another agent's. `--run <name or folder>` reads an earlier run from its folder (a name under .lynkeus/runs, or an `--out` folder): its last failed case, or with `--case` that case's failure there. Give it what you were looking for to read the app now and sharpen the answer.",
    positionals: [{ name: 'target', help: `what was expected: Route | ${TARGET_HELP}` }],
    flags: {
      route: { type: 'string', help: 'the route that was expected', value: 'Route' },
      case: { type: 'string', help: 'explain the last failure of this case (its id), from any run kept here', value: 'id' },
      run: {
        type: 'string',
        help: "explain a failure of an earlier run, read from its folder's cases.jsonl: a name under .lynkeus/runs or a folder (with case, that case's failure there)",
        value: 'run',
      },
      on: {
        type: 'string',
        help: `the lane to explain: ${WHY_LANES.join(', ')} (default: the last run's last failed case, else the attached app)`,
        value: 'lane',
      },
    },
    needs: 'app',
    run: async (ctx) => {
      const on = ctx.flags.on as string | undefined;
      if (on !== undefined && !WHY_LANES.includes(on)) return { text: `--on takes ${WHY_LANES.join(', ')}, not ${on}`, code: 2 };
      const caseId = ctx.flags.case as string | undefined;
      const run = ctx.flags.run as string | undefined;
      if (run !== undefined) {
        const read = runFailure(ctx.root, run, caseId, on);
        if (typeof read === 'string') return { text: read, code: 1 };
        // Headed by the run's own lane: the app attached here may run on another one.
        return {
          text: describeKept(read, true, ctx.config.cases?.knownNoise).replace('(as the run read it at the failure)', `(as ${run} kept it)`),
          lane: read.target ? targetLane(read.target) : (read.lane ?? run),
        };
      }
      if (caseId !== undefined) {
        const kept = keptCaseFailure(caseId, on);
        if (kept && kept !== 'passed') return { text: describeKept(kept, true, ctx.config.cases?.knownNoise), ...(kept.lane ? { lane: kept.lane } : {}) };
        const before = kept ? failureBeforePass(caseId, on) : undefined;
        if (before)
          return {
            text: `${caseId} passed when it last ran${on ? ` on ${on}` : ''}; the attempt before that failed:\n${describeKept(before, true, ctx.config.cases?.knownNoise)}`,
            ...(before.lane ? { lane: before.lane } : {}),
          };
        return {
          text: kept
            ? `${caseId} passed when it last ran${on ? ` on ${on}` : ''}: there is no failure of it to explain here; an earlier run's failure is read from its folder (run: <name or folder>)`
            : `no run of ${caseId}${on ? ` on ${on}` : ''} is kept here: run it (case_run), then ask again`,
          ...(kept ? {} : { code: 1 }),
        };
      }
      const asked = ctx.args[0] !== undefined || ctx.flags.route !== undefined;
      // An answer about the last run on a lane is that lane's, not the attached app's.
      const withLane = (text: string) => (on ? { text, lane: HOST_LANE_NAMES[on] ?? on } : text);
      // A FastSim or headless host a run started is gone: what the run read at its last failure is the answer.
      const kept = asked ? undefined : keptFailure(on);
      if (kept && 'case' in kept)
        return {
          text: [describeKept(kept, false, ctx.config.cases?.knownNoise), overlappingRuns(kept.case, on)].filter(Boolean).join('\n'),
          ...(kept.lane ? { lane: kept.lane } : {}),
        };
      if (kept) {
        const { cases, lanes, unrun } = kept.passed;
        const ran = `${cases} case(s)${lanes.length ? ` on ${lanes.join(', ')}` : ''}`;
        const at = on ? ` on ${on}` : '';
        if (unrun.length)
          return withLane(
            [
              `no case of the last run failed${at} (${ran}), but ${unrun.length} could not run there (unsupported), so they checked nothing:`,
              ...unrun.slice(0, 5).map((u) => `  • ${u.case}: ${u.stopped}`),
              ...(unrun.length > 5 ? [`  • and ${unrun.length - 5} more`] : []),
            ].join('\n'),
          );
        return withLane(
          `the last run failed nothing${on ? ` on ${on}` : ''} (${ran}): there is no failure to explain. Give what you looked for to read the app now.`,
        );
      }
      if (on && !DEVICE_LANES.includes(on)) {
        // A host's screen is gone with it: what it was asked to look for is answered from what the run kept.
        const failed = asked ? keptFailure(on) : undefined;
        if (failed && 'case' in failed)
          return {
            text: `only a host still running can be read for ${ctx.args[0] ?? `route ${String(ctx.flags.route)}`}; what the run kept of its failure there:\n${describeKept(failed, false, ctx.config.cases?.knownNoise)}`,
            lane: failed.lane ?? HOST_LANE_NAMES[on]!,
          };
        return {
          text: `no failed case on ${on} is kept from a run here; a host's own state can be read only while it runs (fastsim start, headless start).`,
          lane: HOST_LANE_NAMES[on]!,
        };
      }
      const expected = { ...expectedOf(ctx.args[0]), ...(ctx.flags.route ? { route: ctx.flags.route as string } : {}) };
      let base: Ctx = ctx;
      let device = await ctx.device();
      const attachedOn = platformOf(device);
      // `--on` the other platform reads that app, not the one attached here.
      const other = on && attachedOn && on !== attachedOn ? ctx.forApp?.((hello) => hello.platform === on && onPhone({ hello }), on) : undefined;
      try {
        if (on && attachedOn && on !== attachedOn) {
          const found = await other?.base.device().catch(() => undefined);
          if (!found) {
            const kept = whyScope(device.server.port, on);
            const last = kept?.failed ? `the last ${kept.case ? `case (${kept.case})` : 'command'} there failed at ${kept.failed}\n` : '';
            return {
              text: `${last}the app attached here runs on ${attachedOn}, and no ${on} app is attached to read: open it there, or leave out --on`,
              code: 1,
            };
          }
          base = { ...ctx, ...other!.base } as Ctx;
          device = found;
        }
        // About the last case or command run on this app, not whatever failed before it.
        const scope = whyScope(device.server.port, on ?? platformOf(device));
        const read = await whyFor(base, Object.keys(expected).length ? expected : undefined, scope?.at, scope?.since, !!scope?.case);
        const failed = scope?.failed ? `the last ${scope.case ? `case (${scope.case})` : 'command'} failed at ${scope.failed}` : undefined;
        const word = ctx.args[0] ? await bareWordOnScreen(base, device, ctx.args[0]) : undefined;
        const text =
          [failed, word && `  • ${word}`, read && foldWhy(read, { noise: ctx.config.cases?.knownNoise })].filter(Boolean).join('\n') ||
          '(no evidence available)';
        // Named by the app it read: with --on that may not be the app the session drives, whose lane heads answers.
        const lane = on ? laneLabel(device.server.hello, device.info?.type) : undefined;
        return lane ? { text, lane } : text;
      } finally {
        await other?.stop().catch(() => undefined);
      }
    },
  }),
  define({
    name: 'lint',
    group: 'drive',
    summary: 'Unlabeled controls, small targets, low-contrast text, untranslated keys, covered or clipped elements',
    flags: {
      strict: { type: 'boolean', help: 'exit 1 on any warning' },
      'no-contrast': { type: 'boolean', help: 'skip the contrast of text against its background (it takes a screenshot)' },
      save: { type: 'string', help: "keep this screen's findings in a baseline file", value: 'file' },
      baseline: { type: 'string', help: 'print only what is new against a baseline file', value: 'file' },
    },
    needs: 'app',
    run: async (ctx) => {
      const screen = await (await ctx.device()).screen();
      const { lint, lintBaseline } = ctx.config;
      let findings = lintScreen(screen, { i18nKeyPatterns: lint?.i18nKeyPatterns?.map((p) => new RegExp(p, 'i')), minTouchTarget: lint?.minTouchTarget });
      const route = screen.route ?? '?';
      const notes: string[] = [];
      if (lint?.contrast !== false && !ctx.flags['no-contrast']) {
        // Contrast is read off the pixels, so it needs a host that can take a picture of the screen.
        const file = path.join(os.tmpdir(), `lynkeus-lint-${process.pid}-${Date.now()}.png`);
        try {
          await (await ctx.device()).screenshot(file);
          const picture = PNG.sync.read(fs.readFileSync(file));
          const contrast = lint?.contrast;
          findings = [
            ...findings,
            ...lintContrast(screen, picture, { normal: contrast?.normal, large: contrast?.large, ignore: contrast?.ignore?.map((p) => new RegExp(p)) }),
          ];
        } catch {
          notes.push('contrast not measured: this host takes no screenshots');
        } finally {
          fs.rmSync(file, { force: true });
        }
      }
      const withIds = findings.map((finding) => ({ finding, testId: screen.elements[finding.element]?.testId }));
      const lines: string[] = [];
      const save = ctx.flags.save as string | undefined;
      const baselineFile = (ctx.flags.baseline as string | undefined) ?? lintBaseline;
      if (save) {
        const baseline = fs.existsSync(save) ? readJson<LintBaseline>(save) : {};
        baseline[route] = withIds.map((f) => ({ rule: f.finding.rule, testId: f.testId, subject: f.finding.subject, message: f.finding.message }));
        writeJson(save, baseline);
        lines.push(`saved ${findings.length} finding(s) for ${route} → ${save}`);
      } else if (baselineFile && fs.existsSync(baselineFile)) {
        findings = newFindings(readJson<LintBaseline>(baselineFile), route, withIds).map((f) => f.finding);
        lines.push(findings.length ? `${findings.length} new against ${baselineFile}:` : `nothing new on ${route} against ${baselineFile}`);
      }
      lines.push(describeFindings(findings, screen.route), ...notes);
      return { text: lines.join('\n'), json: findings, code: ctx.flags.strict && findings.some((f) => f.severity === 'warn') ? 1 : 0 };
    },
  }),
  define({
    name: 'perf',
    group: 'drive',
    summary: 'Per screen: requests on arrival, time to quiet, errors, stalls, the slowest call',
    flags: {
      since: { type: 'number', help: 'only after this trace seq', value: 'seq' },
      last: { type: 'number', help: 'only the last n trace events', value: 'n' },
    },
    needs: 'app',
    run: async (ctx) => {
      const { events } = await (await ctx.device()).trace(ctx.flags.since as number | undefined);
      const summary = summarize(visitsFrom(ctx.flags.last ? events.slice(-(ctx.flags.last as number)) : events));
      return { text: describePerf(summary), json: summary };
    },
  }),
  define({
    name: 'profile',
    group: 'drive',
    summary: 'What React spent rendering, per route, measured by the Profiler auto() mounts',
    details:
      '`profile start` clears and starts recording, `profile` reports what was recorded since, `profile stop` reports and stops. Recording is off until started, so an app that never asks pays nothing.',
    positionals: [{ name: 'action', help: 'start | stop (omit to report)' }],
    needs: 'app',
    run: async (ctx) => {
      const action = ctx.args[0];
      if (action !== undefined && action !== 'start' && action !== 'stop') return { text: `profile: unknown action ${action} (start | stop)`, code: 2 };
      const result = await (await ctx.device()).command<{
        recording: boolean;
        commits?: number;
        ms?: number;
        routes?: Record<string, { commits: number; ms: number; maxMs: number }>;
      }>('profile', action ? { action } : {});
      if (action === 'start') return { text: 'profile: recording', json: result };
      const routes = Object.entries(result.routes ?? {})
        .sort(([, a], [, b]) => b.ms - a.ms)
        .map(([route, r]) => `  ${route}: ${r.ms} ms in ${r.commits} commits (slowest ${r.maxMs} ms)`);
      const head = `profile: ${result.ms ?? 0} ms in ${result.commits ?? 0} commits${result.recording ? '' : ' (not recording)'}`;
      return { text: [head, ...routes].join('\n'), json: result };
    },
  }),
];
