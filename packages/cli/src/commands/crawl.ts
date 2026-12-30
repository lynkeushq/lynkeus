import fs from 'node:fs';
import path from 'node:path';

import type { Element, Screen } from 'lynkeus-protocol';

import { type Device, logboxDismissed, NOT_DRAWN as NOT_DRAWN_NOTE, nativeCover, SYSTEM_VIEW } from '../device/driver.js';
import type { Flow } from '../flow/types.js';
import { pathOf, problemsOf } from '../knowledge/problems.js';
import * as observedScreens from '../knowledge/screens.js';
import { createReturns, RecoveryError } from './crawl/return.js';
import { candidates, controlName, isToggle, label, layerName, nodeOf, pattern, presented, stateKey, targetOf } from './crawl/state.js';
import { awayAfter } from './drive.js';
import { clearOverlayIfShown, type Overlay } from './overlay.js';
import { onPhone } from '../runtime.js';

export type LoginRecovery = {
  /** Run in order after a reset, with `vars`; the last should land logged in. */
  flows: Flow[];
  vars: Record<string, unknown>;
  /** Shell commands that print a variable, run right before a flow that declares it: a one-time code, a minted session. */
  varCommands?: Record<string, string>;
};

// The one signal about a press's consequences that holds in any app, with no vocabulary.
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type Transition = {
  from: string;
  fromRoute?: string;
  fromLayer?: string;
  toLayer?: string;
  button: { testId?: string; text?: string };
  to: string;
  toRoute?: string;
  ms: number;
  problems: string[];
  /** The writes the press caused, when it caused any. */
  wrote?: string[];
  /**
   * The press put another app in front (a link opened in the browser), or a view the app did not draw over it (an
   * in-app browser, a native SDK's screen): what it opened, whether it was such a view, and whether the app had to be
   * relaunched to come back.
   */
  outside?: { opened?: string; relaunched?: boolean; view?: boolean };
  /**
   * The press changed only words or values in place, as a toggle does (an eye that hides a balance): pressed again
   * to put it back, and whether that worked.
   */
  inPlace?: { restored: boolean };
  /** Pressed on a screen `cases.interruptions` handles (a passcode keypad): not an edge a case should take. */
  interruption?: boolean;
};

const CONTROL_KINDS = new Set(['button', 'input', 'switch']);
const wordsOf = (e: Element) => [e.text, e.value, e.accessibilityLabel].filter((w): w is string => w !== undefined).join(' | ');
const bag = (elements: Element[]) => {
  const out = new Map<string, number>();
  for (const w of elements.map(wordsOf).filter((w) => w.trim())) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
};
const minus = (a: Map<string, number>, b: Map<string, number>) => [...a].flatMap(([w, n]) => Array(Math.max(0, n - (b.get(w) ?? 0))).fill(w) as string[]);
// The same route, layer and controls: the screen's shape. A balance's text, masked or not, moves, resizes and may go.
const sameShape = (before: Screen, after: Screen): boolean => {
  if (before.route !== after.route || (before.presenting?.i ?? -1) !== (after.presenting?.i ?? -1)) return false;
  const controls = (screen: Screen) =>
    presented(screen)
      .filter((e) => CONTROL_KINDS.has(e.kind))
      .map((e) => `${e.kind}|${e.testId ?? ''}`)
      .sort()
      .join('\n');
  return controls(before) === controls(after);
};

/**
 * What a press changed on the screen in place, anywhere on it, when it changed nothing else: the same route and layer,
 * the same controls, and only words, values or labels different, a text gone or come (a balance masked or emptied).
 * A plain button that flips a setting (an eye that hides a balance, a favorite star) does that, often to another
 * element than itself, and what it flipped can stay flipped on the device like a switch's. Undefined when the press
 * did more (another screen, a control come or gone) or nothing.
 */
export const inPlaceChange = (before: Screen, after: Screen): { from: string[]; to: string[] } | undefined => {
  if (!sameShape(before, after) || presented(before).length === 0) return undefined;
  const was = bag(presented(before));
  const now = bag(presented(after));
  const from = minus(was, now);
  const to = minus(now, was);
  return from.length || to.length ? { from, to } : undefined;
};

export const changedInPlace = (before: Screen, after: Screen): boolean => inPlaceChange(before, after) !== undefined;

/** A change in place as the summary says it: what read differently, a few words of it. */
const changeText = (change: { from: string[]; to: string[] }): string => {
  const cut = (w: string | undefined) => (w === undefined ? 'nothing' : JSON.stringify(w.length > 30 ? `${w.slice(0, 29)}…` : w));
  const pairs = Array.from({ length: Math.min(2, Math.max(change.from.length, change.to.length)) }, (_, i) => `${cut(change.from[i])} → ${cut(change.to[i])}`);
  const more = Math.max(change.from.length, change.to.length) - pairs.length;
  return `${pairs.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** Where a press that put another app in front leads: no screen of this app. */
export const OUTSIDE = 'outside';

/**
 * Whether a view the app did not draw now covers it, one Lynkeus can neither read nor press (an in-app browser such as
 * SFSafariViewController, a native SDK's screen): the press left the app as surely as one that opened another app. A
 * system alert whose words are listed is not one: its buttons are pressed by their text.
 */
export const foreignCover = (screen: Pick<Screen, 'elements' | 'presenting' | 'system' | 'logbox'>): boolean => {
  // LogBox's inspector is a window of its own too, but it is the app's error, closed from inside the app.
  if (screen.logbox) return false;
  const cover = nativeCover(screen);
  return cover !== undefined && cover !== SYSTEM_VIEW;
};

/** How long a crawl waits for the app's first screen to offer something to press. */
const START_MS = 10_000;

export type CrawlOptions = {
  device: Device;
  outDir: string;
  depth: number;
  maxActions: number;
  /** How long to wait for a first screen with nothing to press yet. */
  startMs?: number;
  neverPress?: RegExp;
  errorCopy?: RegExp;
  /** Without one, an overlay is closed by tapping its backdrop, then by a swipe down. */
  closers?: RegExp;
  backs?: RegExp;
  /** `read-only` (default): a press that makes the app write is reported, never repeated, and not explored past. */
  safety?: 'read-only' | 'anything';
  appId?: string;
  overlay?: Overlay;
  /**
   * Press switches, checkboxes and other toggles too, each flipped back right after. Off by default: what a toggle
   * changes (a privacy setting, a preference) can stay changed on the device and break later runs.
   */
  toggles?: boolean;
  /** `dismiss`: the agent keeps LogBox closed for the whole crawl, and what it showed goes into each press's problems. */
  logbox?: 'dismiss';
  /** How to log in again after a headless host is reset (a crashed screen kills its navigator). */
  login?: LoginRecovery;
  /**
   * Signs in (`crawl.login`, a macro or steps): run when a route the crawl goes to is not mounted (a press signed
   * out, so the root holds only the sign-in screens), and first when the crawl starts on `signInFrom`. Resolves with
   * why it failed, or undefined.
   */
  signIn?: () => Promise<string | undefined>;
  /**
   * Run after every relaunch the crawl makes, before it goes on: what the app raises on launch (a lock screen, a
   * passcode, a prompt), as `cases.interruptions` declares it, and the sign-in when it is shown.
   */
  afterRelaunch?: () => Promise<void>;
  /** Whether a screen is one `cases.interruptions` handles (a lock screen): a press made on it is no way through the app. */
  interruption?: (screen: Screen) => boolean;
  /** The screen the sign-in begins on (its first wait for a route): a crawl that starts there signs in first. */
  signInFrom?: string;
  /**
   * What the sign-in waits for first when it is not a route (`#login-button`): the sign-in runs only while that is on
   * screen, so a crawl already signed in never runs it.
   */
  signInShows?: Record<string, unknown>;
  /** Goes to a route the way `nav` does, through the navigators that hold it; default the app's own navigate. */
  nav?: (route: string) => Promise<void>;
  /**
   * Why a route cannot be opened by name (it reads params it is only given by the press that leads there), or
   * undefined: such a route is reached by pressing only, never jumped to, resumed at or returned to by name.
   */
  needsParams?: (route: string) => string | undefined;
  /** Where to start, reached through a sign-in when it is behind one; default the screen the app is on. */
  from?: string;
  /** Press what the directions say leads here first, and stop on arrival. */
  goal?: string;
  /** What earlier crawls pressed, and what this one learns. */
  memory?: {
    tried: (node: string) => string[];
    record: (node: string, update: { tried?: string[]; seen?: string[]; visited?: boolean }) => void;
    /** Places with controls nobody has pressed, most owed first. */
    unfinished: () => string[];
  };
  directions?: (from: string, to: string) => { press?: string; to: string }[] | null;
  onTransition?: (t: Transition) => void;
  log?: (line: string) => void;
  /** Aborted when the caller gives up (an MCP client cancelling): no press starts after it. */
  signal?: AbortSignal;
};

/** A route the crawl could not get to because the app's root does not hold it: the other side of a sign-in. */
export type Gate = { route: string; root: string[]; error?: string; afterRelaunch?: boolean };

const GATE = /No mounted navigator has a screen named (\S+?) \(the root's: ([^)]*)\)/;
// A sign-in that keeps being undone (every crawl of a screen signs out) is not worth repeating past this.
const MAX_SIGN_INS = 3;

class GateError extends Error {}

export const crawl = async (
  options: CrawlOptions,
): Promise<{
  transitions: Transition[];
  states: Record<string, Screen>;
  gate?: Gate;
  signedOutOnly?: string[];
  nested?: string[];
  toggles?: string[];
  inPlace?: string[];
}> => {
  const { device, memory } = options;
  const readOnly = (options.safety ?? 'read-only') === 'read-only';
  fs.mkdirSync(options.outDir, { recursive: true });
  const transitions: Transition[] = [];
  const states: Record<string, Screen> = {};
  const explored = new Set<string>();
  const wrote = new Set<string>();
  const left = new Set<string>();
  const walked = new Set<string>();
  let actions = 0;
  let reached = false;
  let start: string | undefined;
  let gate: Gate | undefined;
  const signedOutOnly = new Set<string>();
  // Switches and checkboxes left alone, by where they are: said in the summary with how to press them.
  const untoggled = new Set<string>();
  // Presses that changed the screen in place, as toggles do, put back by pressing them again.
  const inPlace = new Set<string>();
  // The routes a signed-out app's root holds, as its gates said.
  const signedOutRoots = new Set<string>();
  // Routes a way back could not reach by name while the app stayed signed in: nested in a navigator not open then.
  const nested = new Set<string>();
  // The outermost navigator of the screen the crawl began on: a signed-out app's root no longer holds it.
  let startTop: string | undefined;
  let signIns = 0;
  const signIn = async (): Promise<string | undefined> => {
    signIns += 1;
    options.log?.('signing in (crawl.login)');
    const failed = await options.signIn!().catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    await device.idle({ quietMs: 200, timeoutMs: 2000 }).catch(() => undefined);
    return failed;
  };
  const go = async (route: string) => {
    // Opened by name, it would get none of the params the press that leads there passes, and throw or crash the app.
    const needs = options.needsParams?.(route);
    if (needs) throw new Error(`${route} is not opened by name: it needs params (${needs}); only a press leads there`);
    return options.nav ? options.nav(route) : device.navigate(route);
  };
  /**
   * Whether the sign-in is what stands in the way: its first screen in the app's root, or what it waits for first on
   * screen. A route the root does not hold for another reason (a nested navigator not open yet) is no sign-in.
   */
  const signInShown = async (root: string[]): Promise<boolean> => {
    if (options.signInFrom) return root.includes(options.signInFrom) || (await device.screen()).route === options.signInFrom;
    if (options.signInShows) return !!(await device.server.call('find', options.signInShows).catch(() => null));
    return true;
  };
  /** Goes to a route; one the root does not hold is behind a sign-in: signed in through crawl.login, else the crawl stops there. */
  const navigate = async (route: string): Promise<void> => {
    try {
      await go(route);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const hit = GATE.exec(message);
      if (!hit) throw error;
      const root = hit[2]!.split(', ').filter(Boolean);
      if (options.signIn && !(await signInShown(root))) {
        // Signed in, the route is a screen only a signed-out app shows: left, not the crawl's end.
        if (route === options.signInFrom || signedOutRoots.has(route)) {
          signedOutOnly.add(route);
          throw new GateError(message);
        }
        // Signed in already (crawl.login on Welcome fails): a plain way that did not work.
        throw error;
      }
      // Where the crawl began still opens by name: nothing signed out, the route sits in a navigator that is not open now
      // (a tab of another tab bar). This screen is left, from where the crawl began; the crawl goes on.
      const signedIn =
        start !== undefined &&
        route !== start &&
        startTop !== undefined &&
        root.includes(startTop) &&
        (await go(start).then(
          () => true,
          () => false,
        ));
      if (signedIn) {
        options.log?.(`${route} is not mounted, but ${start}, where this crawl began, still opens: it sits in a navigator not open now`);
        nested.add(route);
        throw new GateError(message);
      }
      for (const r of root) signedOutRoots.add(r);
      let failed: string | undefined;
      if (options.signIn && signIns < MAX_SIGN_INS) {
        failed = await signIn();
        if (!failed) {
          const again = await go(route).then(
            () => undefined,
            (e: unknown) => (e instanceof Error ? e.message : String(e)),
          );
          if (again === undefined) return;
          if (!GATE.test(again)) throw new Error(again);
          // Signed in, the route is still not there: it is a sign-in screen itself. Left, not the crawl's end.
          signedOutOnly.add(route);
          throw new GateError(again);
        }
      }
      gate = { route, root, ...(failed ? { error: failed } : {}), ...(relaunched ? { afterRelaunch: true } : {}) };
      throw new GateError(message);
    }
  };
  const goTo = async (route: string | undefined): Promise<void> => {
    const target = route ?? start;
    if (target) await navigate(target);
    else await device.back();
  };
  const { dead, recover, settle, revive, restore } = createReturns({ device, options, goTo });

  const report = (transition: Transition, t0: number) => {
    transition.ms = Math.round(performance.now() - t0);
    transitions.push(transition);
    options.onTransition?.(transition);
  };

  // Whether the crawl started the app again: a lock screen it shows on launch then reads as a sign-in.
  let relaunched = false;
  const relaunchedNow = async () => {
    relaunched = true;
    await options.afterRelaunch?.().catch((error: unknown) => options.log?.(`after the relaunch: ${error instanceof Error ? error.message : String(error)}`));
  };
  const back = async (): Promise<'returned' | 'relaunched'> => {
    try {
      const how = await device.foreground();
      if (how === 'relaunched') await relaunchedNow();
      return how;
    } catch (error) {
      throw new RecoveryError(error instanceof Error ? error.message : String(error));
    }
  };

  /**
   * A press that put another app in front went somewhere, outside the app: like a press that wrote, it is reported
   * and never repeated (it would only leave again), and the app is brought back as it was to go on from there.
   */
  const wentOutside = async (transition: Transition, button: Element, node: string, t0: number, view?: { opened?: string }) => {
    const opened = view ? (view.opened ?? device.opened) : device.opened;
    const how = view ? await closeView() : await back();
    transition.to = OUTSIDE;
    transition.toRoute = undefined;
    transition.toLayer = undefined;
    transition.outside = { ...(opened ? { opened } : {}), ...(how === 'relaunched' ? { relaunched: true } : {}), ...(view ? { view: true } : {}) };
    left.add(pattern(button));
    report(transition, t0);
    memory?.record(node, { tried: [controlName(button)] });
    options.log?.(
      `${controlName(button)} left the app (${opened ?? (view ? `a view ${NOT_DRAWN_NOTE} came up over it` : 'another app came to the front')}); brought it back${how === 'relaunched' ? ' by relaunching it' : ''}`,
    );
  };

  // Nothing inside the app reaches such a view's close button: the app is started again, and the crawl walks back.
  const closeView = async (): Promise<'relaunched'> => {
    try {
      // A host (FastSim, headless) starts the app again through the agent: recover does it.
      if (!onPhone(device.server) || !(device.appId ?? options.appId)) await recover();
      else await device.relaunch();
      await clearOverlayIfShown(device, options.overlay);
      await relaunchedNow();
      return 'relaunched';
    } catch (error) {
      throw new RecoveryError(error instanceof Error ? error.message : String(error));
    }
  };

  // An in-app browser can come up after the press was answered: the next control reads as under it.
  const blameCover = async (prior: typeof last): Promise<boolean> => {
    if (!prior) return false;
    const now = await device.screen().catch(() => undefined);
    if (!now || !foreignCover(now)) return false;
    const { transition, button, node } = prior;
    last = undefined;
    const how = await closeView();
    transition.to = OUTSIDE;
    transition.toRoute = undefined;
    transition.toLayer = undefined;
    transition.outside = { ...(device.opened ? { opened: device.opened } : {}), ...(how === 'relaunched' ? { relaunched: true } : {}), view: true };
    left.add(pattern(button));
    memory?.record(node, { tried: [controlName(button)] });
    options.log?.(`${controlName(button)} put a view ${NOT_DRAWN_NOTE} over the app after it had answered; brought it back by relaunching it`);
    return true;
  };

  // A link opened after an await puts the other app up once the press is long answered: the press before sent the
  // app out, not the control that was about to be pressed.
  let last: { transition: Transition; button: Element; node: string } | undefined;
  const blameLast = async (): Promise<boolean> => {
    if (!last || !device.inBackground) return false;
    const { transition, button, node } = last;
    last = undefined;
    const opened = device.opened;
    const how = await back();
    transition.to = OUTSIDE;
    transition.toRoute = undefined;
    transition.toLayer = undefined;
    transition.outside = { ...(opened ? { opened } : {}), ...(how === 'relaunched' ? { relaunched: true } : {}) };
    left.add(pattern(button));
    memory?.record(node, { tried: [controlName(button)] });
    options.log?.(`${controlName(button)} left the app after it had answered (${opened ?? 'another app came to the front'}); brought it back`);
    return true;
  };

  /** With a goal, whatever the directions say leads towards it goes first. */
  const ordered = (buttons: Element[], next: string | undefined): Element[] => {
    const toward = next ? buttons.filter((b) => b.testId === next) : [];
    if (toward.length === 0) return buttons;
    options.log?.(`towards ${options.goal}: press ${next} first`);
    return [...toward, ...buttons.filter((b) => !toward.includes(b))];
  };

  const explore = async (origin: Screen, depth: number, layer?: string): Promise<void> => {
    const key = stateKey(origin);
    if (explored.has(key) || depth > options.depth || reached || gate) return;
    explored.add(key);
    states[key] = origin;
    const node = nodeOf(origin, layer);
    const pressable = candidates(origin, options.neverPress, options.backs, options.closers);
    const all = options.toggles ? pressable : pressable.filter((b) => !isToggle(origin, b));
    if (!options.toggles)
      for (const b of pressable)
        if (isToggle(origin, b)) untoggled.add(`${origin.route ?? '?'}${layer ? `#${layer}` : ''} ${b.testId ? `#${b.testId}` : JSON.stringify(b.text ?? '')}`);
    // Only a testID is promised to a later run: a control known by its text may render differently next time.
    memory?.record(node, { seen: all.filter((b) => b.testId).map(controlName), visited: true });
    const done = new Set(memory?.tried(node) ?? []);
    const next = options.goal && options.directions ? options.directions(node, options.goal)?.[0]?.press : undefined;
    const buttons = ordered(
      all.filter((b) => !done.has(controlName(b))),
      next,
    );
    const found = new Map<string, { button: Element; layer?: string }>();
    options.log?.(
      `explore ${origin.route ?? '?'}${layer ? ` +${layer}` : ''} depth ${depth}: ${buttons.length} buttons ` +
        `(${origin.elements.filter((e) => e.hidden).length} hidden, ${presented(origin).filter((e) => e.covered).length} covered)`,
    );
    for (const button of buttons) {
      if (actions >= options.maxActions || reached || gate || options.signal?.aborted) return;
      if (readOnly && wrote.has(pattern(button))) continue;
      if (left.has(pattern(button))) continue;
      const t0 = performance.now();
      const transition: Transition = {
        from: key,
        fromRoute: origin.route,
        fromLayer: layer,
        button: label(button),
        to: '',
        ms: 0,
        problems: [],
        ...(options.interruption?.(origin) ? { interruption: true } : {}),
      };
      let sent = false;
      let prior = last;
      try {
        if (!(await blameLast()) && device.inBackground) await back();
        if (!device.server.connected) {
          await recover();
          if (!(await restore(origin, layer))) return;
        }
        const before = await device.requests();
        const present = await device.waitFor({ target: targetOf(button), timeoutMs: 800 }).then(
          () => true,
          () => false,
        );
        if (!present && (await blameLast())) {
          if (!(await restore(origin, layer))) await goTo(origin.route);
          buttons.push(button);
          continue;
        }
        if (!present) {
          options.log?.(`skip ${controlName(button)}: no longer on screen`);
          continue;
        }
        actions++;
        sent = true;
        prior = last;
        last = undefined;
        const { opened } = await device.press(targetOf(button));
        await awayAfter(device, opened);
        if (device.inBackground) {
          await wentOutside(transition, button, node, t0);
          if (!(await restore(origin, layer))) await goTo(origin.route);
          continue;
        }
        const after = await settle();
        if (foreignCover(after) && !foreignCover(origin)) {
          await wentOutside(transition, button, node, t0, { opened });
          if (!(await restore(origin, layer))) await goTo(origin.route);
          continue;
        }
        transition.to = stateKey(after);
        transition.toRoute = after.route;
        // A press made inside a layer that is still up stays in it; one that raised a layer names it.
        transition.toLayer = layerName(after, origin.presenting ? layer : controlName(button));
        const { requests } = await device.requests(before.requests.at(-1)?.id);
        transition.problems.push(...problemsOf(after, requests, options.errorCopy));
        // The error LogBox shows is the press's finding; LogBox is closed so the crawl can go on pressing under it.
        if (after.logbox) {
          transition.problems.push(
            `React Native's LogBox came up with ${after.logbox.level === 'warn' ? 'a warning' : 'an error'}: "${after.logbox.message.split('\n')[0]?.slice(0, 200)}"`,
          );
          await device.command('logbox', { dismiss: true }).catch(() => undefined);
        } else if (keepingLogBoxOut) transition.problems.push(...(await logboxDismissed(device)));
        const writes = requests.filter((r) => WRITE_METHODS.has(r.method.toUpperCase()));
        if (writes.length) {
          transition.wrote = [...new Set(writes.map((r) => `${r.method} ${pathOf(r.url)}`))];
          wrote.add(pattern(button));
        }
        // A toggle pressed on purpose is flipped back at once: the crawl learns what it does, the device keeps its setting.
        if (isToggle(origin, button)) {
          const again = await device
            .waitFor({ target: targetOf(button), timeoutMs: 800 })
            .then(() => device.press(targetOf(button)))
            .then(
              () => true,
              () => false,
            );
          if (again) await settle();
          else transition.problems.push('a toggle the crawl could not flip back: its setting may stay changed');
        } else if (inPlaceChange(origin, after)) {
          const change = inPlaceChange(origin, after)!;
          const name = `${placeOf(origin.route, layer)} ${button.testId ? `#${button.testId}` : JSON.stringify(button.text ?? '')}: ${changeText(change)}`;
          if (transition.wrote) {
            // Pressed again it would write again (a payment twice); what it changed is said for the person to undo.
            transition.inPlace = { restored: false };
            inPlace.add(`${name} (it wrote, so it was not pressed again: undo it on the device)`);
          } else {
            // A button that flips something in place is put back the same way, so the device keeps its setting; put
            // back means the screen reads as it did before the first press.
            const again = await device
              .waitFor({ target: targetOf(button), timeoutMs: 800 })
              .then(() => device.press(targetOf(button)))
              .then(
                () => true,
                () => false,
              );
            const back = again ? await settle() : undefined;
            transition.inPlace = { restored: !!back && sameShape(origin, back) && inPlaceChange(origin, back) === undefined };
            inPlace.add(`${name}${transition.inPlace.restored ? '' : ' (pressing it again did not put it back)'}`);
          }
        }
        report(transition, t0);
        last = { transition, button, node };
        memory?.record(node, { tried: [controlName(button)] });
        if (options.goal && after.route === options.goal) {
          options.log?.(`reached ${options.goal}`);
          reached = true;
          return;
        }
        if (transition.to === key) continue;
        if (transition.wrote && readOnly) {
          options.log?.(`stop here: pressing ${controlName(button)} wrote (${transition.wrote.join(', ')})`);
        } else if (next !== undefined && button.testId === next) {
          // Getting somewhere in particular: follow the directions now instead of sweeping this screen first.
          await explore(after, depth + 1, transition.toLayer);
        } else if (!explored.has(transition.to) && !found.has(transition.to)) {
          found.set(transition.to, { button, layer: transition.toLayer });
        }
        if (after.route) memory?.record(nodeOf(after, transition.toLayer), {});
        if (!device.server.connected) await recover();
        if (!(await restore(origin, layer))) {
          await goTo(origin.route);
          await device.idle({ quietMs: 200, timeoutMs: 1500 });
        }
      } catch (error) {
        if (error instanceof RecoveryError) throw error;
        // The press went through and was reported; the way back is behind a sign-in: the crawl stops here (signed
        // out, no way in), or leaves this screen (one only a signed-out app shows).
        if (error instanceof GateError) return;
        // The OS can take longer to put the other app up than the press waits for: the read after it is what fails.
        if (sent && device.inBackground) {
          await wentOutside(transition, button, node, t0);
          if (!(await restore(origin, layer).catch(() => false))) await goTo(origin.route).catch(() => undefined);
          continue;
        }
        // Under a view the app did not draw that the press before raised: that press left the app, and this control is
        // tried again once the app is back.
        const message = error instanceof Error ? error.message : String(error);
        if ((message.includes(NOT_DRAWN_NOTE) || message.includes('covers the app')) && (await blameCover(prior).catch(() => false))) {
          if (!(await restore(origin, layer).catch(() => false))) await goTo(origin.route).catch(() => undefined);
          buttons.push(button);
          continue;
        }
        // Not this control's doing: it is tried again once the app is back.
        if (!sent && (await blameLast())) {
          if (!(await restore(origin, layer).catch(() => false))) await goTo(origin.route).catch(() => undefined);
          buttons.push(button);
          continue;
        }
        transition.problems.push(error instanceof Error ? error.message : String(error));
        report(transition, t0);
        if (!device.server.connected) await recover().catch(() => undefined);
        if (!(await restore(origin, layer).catch(() => false))) await goTo(origin.route).catch(() => undefined);
      }
    }

    // The whole screen is swept before going into what it opened: depth-first from the first control would
    // spend the budget inside it. Layers go first: one only exists while this screen holds it open, while a
    // route stays reachable by name.
    const queue = [...found].sort(([, a], [, b]) => Number(b.layer !== undefined) - Number(a.layer !== undefined));
    for (const [to, { button, layer: into }] of queue) {
      if (reached || gate) return;
      if (actions >= options.maxActions || explored.has(to) || options.signal?.aborted) continue;
      if (!(await restore(origin, layer).catch(() => false))) return;
      const target = targetOf(button);
      const back = await device
        .waitFor({ target, timeoutMs: 800 })
        .then(() => device.press(target))
        .then(() => settle())
        .catch(() => undefined);
      if (!back) continue;
      // What is there now, not what was: a banner may have rotated since the sweep.
      await explore(back, depth + 1, into);
      if (!device.server.connected) await recover().catch(() => undefined);
    }
  };

  /** A route can be jumped to; a layer is opened again from the route under it, the way the edge that found it says. */
  const walkTo = async (node: string): Promise<Screen | undefined> => {
    const [route, layer] = node.split('#');
    if (!route) return undefined;
    const jump = async () => {
      await navigate(route).catch(() => undefined);
      await device.idle({ quietMs: 200, timeoutMs: 2000 });
      return settle();
    };
    await revive();
    let now = await jump();
    if (now.route !== route) {
      // A dead navigator answers every jump with the same nothing; one reset is the difference between resuming and not.
      if (!dead(now)) return undefined;
      await revive();
      now = await jump();
      if (now.route !== route) return undefined;
    }
    if (!layer) return now;
    for (const step of options.directions?.(route, node) ?? []) {
      if (!step.press) return undefined;
      const press = step.press;
      const ok = await device
        .waitFor({ target: { testId: press }, timeoutMs: 1000 })
        .then(() => device.press({ testId: press }))
        .then(
          () => true,
          () => false,
        );
      if (!ok) return undefined;
      now = await settle();
    }
    return now.presenting ? now : undefined;
  };

  if (device.inBackground) await back();
  await clearOverlayIfShown(device, options.overlay);
  const keepingLogBoxOut = options.logbox === 'dismiss' && !!device.server.hello?.commands?.includes('logbox');
  if (keepingLogBoxOut) await device.command('logbox', { keepOut: true }).catch(() => undefined);
  // Started on the screen the sign-in begins on: signed in first, so the crawl walks the app behind it.
  const startsSignedOut = options.signInFrom
    ? (await device.screen()).route === options.signInFrom
    : !!options.signInShows && !!(await device.server.call('find', options.signInShows).catch(() => null));
  if (options.signIn && startsSignedOut) {
    const failed = await signIn();
    const here = (await device.screen()).route ?? '?';
    if (failed) gate = { route: options.from ?? here, root: options.signInFrom ? [options.signInFrom] : [], error: failed };
  }
  if (options.from && !gate) {
    // A layer as the map names it (`Home.Main#withdraw-button`) is no route: its screen, then the control that opens it.
    const [from = options.from, opener] = options.from.split('#', 2);
    await navigate(from).catch((error: unknown) => {
      if (!(error instanceof GateError)) throw error;
    });
    if (opener && !gate) {
      await device.waitFor({ target: { testId: opener }, timeoutMs: 5000 });
      await device.press({ testId: opener });
    }
    await device.idle({ quietMs: 200, timeoutMs: 2000 }).catch(() => undefined);
  }
  let first = await revive();
  // An app still starting shows a screen with nothing to press yet (a splash, an intro that animates in).
  const giveUpAt = performance.now() + (options.startMs ?? START_MS);
  while (
    !gate &&
    !options.signal?.aborted &&
    candidates(first, options.neverPress, options.backs, options.closers).length === 0 &&
    performance.now() < giveUpAt
  ) {
    await new Promise((r) => setTimeout(r, 250));
    first = await settle();
  }
  start = first.route;
  startTop = first.path?.[0] ?? first.route;
  if (!gate) await explore(first, 0);

  // The budget is per run and the app is bigger than one: what is left goes back in the frontier, and what
  // is still reachable gets walked to while there is budget.
  while (!reached && !gate && actions < options.maxActions && !options.signal?.aborted) {
    const next = memory?.unfinished().find((node) => !walked.has(node));
    if (!next) break;
    walked.add(next);
    options.log?.(`resuming at ${next}`);
    const there = await walkTo(next);
    if (!there) {
      options.log?.(`could not get back to ${next}`);
      continue;
    }
    await explore(there, 0, next.split('#')[1]);
  }
  const more = {
    ...(gate ? { gate } : {}),
    ...(signedOutOnly.size ? { signedOutOnly: [...signedOutOnly] } : {}),
    ...(nested.size ? { nested: [...nested] } : {}),
    ...(untoggled.size ? { toggles: [...untoggled].sort() } : {}),
    ...(inPlace.size ? { inPlace: [...inPlace].sort() } : {}),
  };
  fs.writeFileSync(path.join(options.outDir, 'transitions.json'), JSON.stringify({ transitions, states, ...more }, null, 2));
  return { transitions, states, ...more };
};

/** Each screen a crawl stood on was opened by a run, as `screen` there records it: `map show` and `map screens` say so. */
export const rememberScreens = (lynkeusDir: string, states: Record<string, Screen>): void => {
  const lastOfRoute = new Map<string, Screen>();
  for (const state of Object.values(states)) if (state.route) lastOfRoute.set(state.route, state);
  for (const state of lastOfRoute.values()) observedScreens.record(lynkeusDir, state);
};

/** Why a crawl stopped at a sign-in, and what lets it past: a line for its summary. */
export const describeGate = (gate: Gate, login: boolean): string => {
  const root = gate.root.length ? ` (the app's root holds ${gate.root.join(', ')})` : '';
  if (gate.error) return `stopped at a sign-in: crawl.login failed (${gate.error.split('\n')[0]}), so ${gate.route} could not be reached${root}`;
  if (login) return `stopped at a sign-in: ${gate.route} is not mounted${root} and crawl.login was used ${MAX_SIGN_INS} times already`;
  return gate.afterRelaunch
    ? `stopped at a sign-in: ${gate.route} is not mounted${root} after the crawl relaunched the app; a press may have signed out, or the app shows a lock screen or passcode on launch: declare it under cases.interruptions (crawl runs them after every relaunch), or set crawl.login in lynkeus.config.json to a macro that signs in (such as "app.signIn")`
    : `stopped at a sign-in: a press signed out and ${gate.route} is not mounted${root}; set crawl.login in lynkeus.config.json to a macro that signs in (such as "app.signIn") and crawl signs in there and goes on`;
};

const placeOf = (route: string | undefined, layer: string | undefined) => `${route ?? '?'}${layer ? `#${layer}` : ''}`;
const buttonOf = (t: Transition) => (t.button.testId ? `#${t.button.testId}` : JSON.stringify(t.button.text ?? ''));

/**
 * What a crawl found, in a few lines a model can read whole: the places it stood, the edges it learned, the problems and
 * the presses it did not go past; never a line per press (those go to stderr while it runs).
 */
export const describeCrawl = (r: {
  transitions: Transition[];
  learned: string[];
  reinforced: number;
  seconds: number;
  /** The press budget was spent: there is more to find. */
  spent: boolean;
  outDir: string;
  /** Where it stopped at a sign-in, said with what lets it past. */
  gate?: string;
  /** Screens only a signed-out app shows, left once it had signed in. */
  signedOutOnly?: string[];
  /** Screens a way back could not open by name, in a navigator not open then: left, not the crawl's end. */
  nested?: string[];
  /** Switches and checkboxes not pressed, by where they are. */
  toggles?: string[];
  /** Presses that changed the screen in place, put back by pressing them again. */
  inPlace?: string[];
  /** Where the crawl stood: with no press, the screen that offered nothing. */
  stoodOn?: string[];
}): string => {
  const places = new Set<string>();
  for (const t of r.transitions) {
    places.add(placeOf(t.fromRoute, t.fromLayer));
    if (t.toRoute) places.add(placeOf(t.toRoute, t.toLayer));
  }
  const listed = (items: string[], cap: number) => [
    ...items.slice(0, cap).map((i) => `    ${i}`),
    ...(items.length > cap ? [`    … ${items.length - cap} more`] : []),
  ];
  const problems = r.transitions
    .filter((t) => t.problems.length)
    .map((t) => `${placeOf(t.fromRoute, t.fromLayer)} ${buttonOf(t)} → ${placeOf(t.toRoute, t.toLayer)}: ${t.problems.join('; ')}`);
  const wrote = r.transitions.filter((t) => t.wrote).map((t) => `${placeOf(t.fromRoute, t.fromLayer)} ${buttonOf(t)}: ${t.wrote!.join(', ')}`);
  const outside = [
    ...new Set(
      r.transitions
        .filter((t) => t.outside)
        .map(
          (t) =>
            `${placeOf(t.fromRoute, t.fromLayer)} ${buttonOf(t)} → ${t.outside!.opened ?? (t.outside!.view ? `a view ${NOT_DRAWN_NOTE} (an in-app browser, a native screen)` : 'another app')}${
              t.outside!.view ? ' (closed by relaunching the app)' : t.outside!.relaunched ? ' (it did not come back: relaunched)' : ''
            }`,
        ),
    ),
  ];
  return [
    `  ${r.transitions.length} presses on ${places.size} screens in ${r.seconds}s; ${r.learned.length} new edges (${r.reinforced} seen again), ${problems.length} problems`,
    ...(r.transitions.length === 0 && r.stoodOn?.length && !r.gate
      ? [`  nothing left to press on ${r.stoodOn.join(', ')}: start from another screen (route), or wait for the app to get past this one`]
      : []),
    ...(places.size ? [`  screens: ${[...places].sort().join(', ')}`] : []),
    ...(r.learned.length ? ['  new edges', ...listed(r.learned, 10)] : []),
    ...(problems.length ? ['  problems', ...listed(problems, 5)] : []),
    ...(wrote.length ? ['  not explored past (the press wrote)', ...listed(wrote, 5)] : []),
    ...(outside.length ? ['  left the app (brought back; not pressed again)', ...listed(outside, 5)] : []),
    ...(r.gate ? [`  ${r.gate}`] : []),
    ...(r.signedOutOnly?.length
      ? [`  left once signed in (the crawl does not sign out to go back): ${r.signedOutOnly.join(', ')}; crawl from there to finish them`]
      : []),
    ...(r.nested?.length
      ? [
          `  left, still signed in: ${r.nested.join(', ')} could not be opened again by name (inside a navigator not open then, such as another tab bar's tab); crawl --from there to finish them`,
        ]
      : []),
    ...(r.toggles?.length
      ? [
          '  not pressed: switches and checkboxes (what they change can stay changed on the device); crawl.toggles: true in lynkeus.config.json or --toggles presses them, each flipped back right after',
          ...listed(r.toggles, 5),
        ]
      : []),
    ...(r.inPlace?.length
      ? [
          '  changed the screen in place, as a toggle does (a setting it flips can stay on the device): pressed again to put it back; crawl.never keeps the crawl off one',
          ...listed(r.inPlace, 5),
        ]
      : []),
    ...(r.spent ? ['  more to find: the press budget ran out; crawl again to go on where it stopped, or pass a larger max or depth'] : []),
    `  artifacts: ${r.outDir}`,
  ].join('\n');
};
