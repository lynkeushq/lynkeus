/**
 * An app running the agent. The screen is the React tree the app hands over and
 * touches are synthesized inside its process, so an action costs milliseconds;
 * only launching, screenshots and the status bar go through simctl or adb.
 */
import { AgentServer } from 'lynkeus-client';
import type { CoreMethods, HelloEvent, LogBoxEntry, RunTouch, Screen, TraceEvent } from 'lynkeus-protocol';

import { portFromEnv, readToken } from '../config.js';
import { withoutHost } from '../knowledge/problems.js';
import { viaOf, type Walk } from '../knowledge/walk.js';
import { onPhone } from '../runtime.js';
import type { DeviceInfo } from './devices.js';
import { lifecycleFor, type PlatformLifecycle, type Recording } from './platform.js';

// The OS brings an app back to the front in well under a second; a suspended one may take a few to answer again.
const FOREGROUND_MS = 8000;
// A wait the agent gave up on with more than this left on the wall clock is asked again, this long after.
const WALL_RETRY_MS = 100;

/** Whether the app says it is in front again within the time, from an AppState event or the hello of a reconnect. */
const untilActive = (server: AgentServer, timeoutMs: number): { done: Promise<boolean>; cancel: () => void } => {
  let finish: (back: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => {
    const check = (event: { state?: string; appState?: string }) => {
      const state = event.state ?? event.appState;
      // An agent older than AppState says hello without one: being back on the line is all it can say.
      if (state === undefined || state === 'active') finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    finish = (back) => {
      clearTimeout(timer);
      server.off('appstate', check);
      server.off('hello', check);
      resolve(back);
    };
    server.on('appstate', check);
    server.on('hello', check);
  });
  return { done, cancel: () => finish(false) };
};

/** Whether an app says hello on this server within the time: a process started again, not the connection that was there. */
export const nextHello = (server: Pick<AgentServer, 'on' | 'off'>, timeoutMs: number): { done: Promise<boolean>; cancel: () => void } => {
  let finish: (back: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => {
    const onHello = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    finish = (back) => {
      clearTimeout(timer);
      server.off('hello', onHello);
      resolve(back);
    };
    server.on('hello', onHello);
  });
  return { done, cancel: () => finish(false) };
};

const OBSERVING = new Set([
  'events',
  'logs',
  'logbox',
  'analytics',
  'networkBodies',
  'traceContext',
  'record',
  'screenshot',
  'still',
  'nativeValues',
  'netmock',
  'netpatch',
  'socketmock',
  'nativeMocks',
  'nativeHttp',
]);

// After Lynkeus starts the app again, the commands that follow wait this long for it to attach: a development build
// fetching its bundle from Metro can take well past the 10 s an app that just left gets.
const RELAUNCH_BACK_MS = 60_000;

/**
 * Starts the app again keeping what it stored, the way its target can: a phone's app is terminated and launched
 * (simctl, adb), which needs its id; FastSim runs the app's JavaScript over in its own process (`relaunch`); a headless
 * host mounts the app again (`reset` with `relaunch`). Neither host has a device id simctl or adb would know.
 */
export const startAppAgain = async (device: Device, appId: string | undefined, timeoutMs = RELAUNCH_BACK_MS): Promise<void> => {
  // A phone's app that crashed said no hello since: what it said last tells the target.
  const hello = device.server.hello;
  if (onPhone({ hello: hello ?? device.lastHello })) {
    if (!appId)
      throw new Error(
        'Lynkeus does not know the app’s bundle id or application id to relaunch it: set app in lynkeus.config.json, or pass --app (the app’s agent did not say it either)',
      );
    await device.launchApp(appId, { fresh: true });
    return;
  }
  if (!device.server.connected || !hello)
    throw new Error(
      'the host is gone (it crashed or was stopped), and a host cannot be started again from here: start it again (fastsim_start, or the run’s host)',
    );
  if (hello.commands?.includes('relaunch')) {
    // The call is answered by the process that comes back, its request resent on the new hello; held past the
    // reconnect grace it fails instead, and the new process still holds the ask until a second call clears it.
    const attached = nextHello(device.server, timeoutMs);
    device.server.expectBack?.(timeoutMs);
    const answered = device.command('relaunch', undefined, timeoutMs).then(
      () => true,
      () => false,
    );
    if (!(await attached.done)) throw new Error(`the app did not attach again within ${timeoutMs} ms of its relaunch on the host`);
    if (!(await answered)) await device.command('relaunch', undefined, timeoutMs);
    return;
  }
  // Only the headless host's own remount keeps storage: an app's `reset` on another host is its own (a sign-out, say).
  if (hello.app?.runtime === 'headless') {
    await device.command('reset', { relaunch: true });
    return;
  }
  throw new Error('this host cannot start the app again by itself (it has no relaunch or reset command): start the host again');
};

export class Device {
  info: DeviceInfo;
  readonly server: AgentServer;

  #lifecycle: PlatformLifecycle;
  #lifecycleGiven: boolean;
  #appId: string | null;
  #resolving?: Promise<DeviceInfo>;
  #locate?: (hello: HelloEvent) => Promise<DeviceInfo>;
  // The app whose device `info` names, and a hello from another app (the port taken over) still to look up.
  #locatedFor?: string;
  #unlocated?: { hello: HelloEvent; lookup?: Promise<DeviceInfo> };
  #walk?: Walk;
  // A phone's app that let go of the driver in the background says hello no more; what it said last tells it was a phone.
  #hello: HelloEvent | null = null;
  #opened?: string;
  #helloAt?: number;

  /**
   * `locate` finds the device an app that said hello runs on. It is asked again whenever another app takes the port
   * (the Android app after the iOS one, both dialing 8123), so screenshots, films and OS commands follow the app that
   * is attached, never the device the first one was on.
   */
  constructor(
    info: DeviceInfo,
    options: {
      server?: AgentServer;
      appId?: string | null;
      resolving?: Promise<DeviceInfo>;
      locate?: (hello: HelloEvent) => Promise<DeviceInfo>;
      lifecycle?: PlatformLifecycle;
    } = {},
  ) {
    this.info = info;
    this.#resolving = options.resolving;
    this.#locate = options.locate;
    // The app serves commands only to a driver that presents its token; without one, anything on the loopback could drive a dev build.
    this.server = options.server ?? new AgentServer({ token: readToken(), port: portFromEnv() });
    this.#lifecycleGiven = options.lifecycle !== undefined;
    this.#lifecycle = options.lifecycle ?? lifecycleFor(info.platform);
    this.#appId = options.appId ?? null;
    if (this.#locate && this.server.hello) this.#relocate(this.server.hello);
    // A stand-in server in a test may have no events.
    if (typeof this.server.on === 'function')
      this.server.on('hello', (hello: HelloEvent) => {
        this.#helloAt = Date.now();
        this.#relocate(hello);
      });
  }

  #relocate(hello: HelloEvent): void {
    if (!this.#locate) return;
    const platform = hello.platform === 'android' ? 'android' : 'ios';
    const app = `${platform}\0${hello.appId ?? ''}\0${String(hello.app?.name ?? '')}\0${String(hello.app?.runtime ?? '')}`;
    if (app === this.#locatedFor) return;
    this.#locatedFor = app;
    this.#resolving = undefined;
    this.#unlocated = { hello };
    this.info = { ...this.info, platform };
    if (!this.#lifecycleGiven) this.#lifecycle = lifecycleFor(platform);
  }

  /** When this connection last heard the app say hello (a launch, a relaunch, a reconnect); undefined if before it existed. */
  get attachedAt(): number | undefined {
    return this.#helloAt;
  }

  /** The device as the OS knows it: reading the screen needs none of it; launching, screenshots and OS commands do. */
  async resolved(): Promise<DeviceInfo> {
    const pending = this.#unlocated;
    if (pending && this.#locate) {
      // One lookup for the callers that ask at once; a failed one is tried again by the next.
      pending.lookup ??= this.#locate(pending.hello);
      try {
        const info = await pending.lookup;
        if (this.#unlocated === pending) {
          this.info = info;
          this.#unlocated = undefined;
        }
        return info;
      } catch (error) {
        if (this.#unlocated === pending) pending.lookup = undefined;
        throw error;
      }
    }
    if (this.#resolving) {
      this.info = await this.#resolving;
      this.#resolving = undefined;
    }
    return this.info;
  }

  /** The app's hello on this connection, or the last one while it is away (crashed, relaunching). */
  get lastHello(): HelloEvent | null {
    this.#hello = this.server.hello ?? this.#hello;
    return this.#hello;
  }

  /** The id the caller gave (config, --app), else the one the app said in its hello. */
  get appId(): string | null {
    return this.#appId ?? this.server.hello?.appId ?? this.#hello?.appId ?? null;
  }

  /** Learns where presses lead from what this connection reads anyway (see knowledge/walk.ts). */
  learn(walk: Walk): void {
    this.#walk = walk;
    this.server.on('navigation', (event: { route?: string }) => this.#walk?.routed(event.route));
    // A new hello is another process or another app (a relaunch, a second device taking the port): where a press led
    // from before it is not known, and an edge across it would be invented.
    this.server.on('hello', () => this.#walk?.forget());
  }

  /** Before an OS command that restarts the app (os language): the same device's app is the one waited for. */
  expectRelaunch(): void {
    this.server.expectBack?.(RELAUNCH_BACK_MS);
  }

  /** Drives the app without learning from it, for a caller that records what it learns itself (a crawl). */
  async unlearned<T>(fn: () => Promise<T>): Promise<T> {
    const walk = this.#walk;
    this.#walk = undefined;
    try {
      return await fn();
    } finally {
      walk?.forget();
      this.#walk = walk;
    }
  }

  async stop(): Promise<void> {
    this.#walk?.settle();
    await this.server.close();
  }

  /**
   * Whether the app's process runs on the Simulator, emulator or phone while its agent is away: it is loading or
   * reloading its JavaScript, not crashed. False on a host, which the run starts and stops itself, and when unknown.
   */
  async processRunning(): Promise<boolean> {
    this.#hello = this.server.hello ?? this.#hello;
    const appId = this.appId;
    if (!appId || !onPhone({ hello: this.#hello })) return false;
    return this.#lifecycle.running((await this.resolved()).id, appId).catch(() => false);
  }

  async launchApp(appId: string, options: { fresh?: boolean } = {}): Promise<void> {
    this.#appId = appId;
    this.server.expectBack?.(RELAUNCH_BACK_MS);
    await this.server.listen();
    await this.#lifecycle.launchApp((await this.resolved()).id, appId, options.fresh ?? true);
    await this.server.waitForApp();
  }

  /** The OS put another app in front of this one (a press opened a link, say). Only a phone's app: a host stands in for the OS. */
  get inBackground(): boolean {
    this.#hello = this.server.hello ?? this.#hello;
    return this.server.appState === 'background' && onPhone({ hello: this.#hello });
  }

  /** The last URL a press made the app hand the OS, until the app is brought back: what is in front of it. */
  get opened(): string | undefined {
    return this.#opened;
  }

  /**
   * Brings the app back to the front after the OS put another app there, the way it is launched (simctl launch,
   * the launcher intent), which keeps it as it was; only if it does not come back is it relaunched, losing its state.
   */
  async foreground(timeoutMs = FOREGROUND_MS): Promise<'returned' | 'relaunched'> {
    const appId = this.appId;
    if (!appId)
      throw new Error(
        'the app is in the background and Lynkeus does not know its bundle id or application id to bring it back: set app in lynkeus.config.json, or pass --app (the app’s agent did not say it either)',
      );
    const id = (await this.resolved()).id;
    this.#opened = undefined;
    const active = untilActive(this.server, timeoutMs);
    const launched = await this.#lifecycle.launchApp(id, appId, false).then(
      () => true,
      () => false,
    );
    if (!launched) active.cancel();
    else this.server.expectBack?.(RELAUNCH_BACK_MS);
    if (await active.done) return 'returned';
    // The old connection can outlive the relaunch for a moment and answer for an app that is not there any more.
    const relaunched = untilActive(this.server, timeoutMs);
    await this.launchApp(appId, { fresh: true }).catch((error: unknown) => {
      relaunched.cancel();
      throw error;
    });
    if (this.server.appState === 'background') await relaunched.done;
    else relaunched.cancel();
    return 'relaunched';
  }

  /** Terminates the app and launches it again (simctl, adb), and waits for the new process to attach. */
  async relaunch(timeoutMs = 30_000): Promise<void> {
    const appId = this.appId;
    if (!appId)
      throw new Error(
        'Lynkeus does not know the app’s bundle id or application id to relaunch it: set app in lynkeus.config.json, or pass --app (the app’s agent did not say it either)',
      );
    const id = (await this.resolved()).id;
    this.#opened = undefined;
    this.#walk?.acted(true);
    // The old connection can answer for a moment after the launch: only the new process's hello counts.
    const attached = nextHello(this.server, timeoutMs);
    this.server.expectBack?.(RELAUNCH_BACK_MS);
    try {
      await this.server.listen();
      await this.#lifecycle.launchApp(id, appId, true);
    } catch (error) {
      attached.cancel();
      throw error;
    }
    if (!(await attached.done)) throw new Error(`the app did not attach again within ${timeoutMs} ms of its relaunch`);
  }

  async openUrl(url: string): Promise<void> {
    this.#walk?.acted(true);
    await this.server.call('deepLink', { url });
  }

  /** Pins the clock, battery and radios so a pixel baseline survives the calendar. */
  async freezeChrome(): Promise<void> {
    await this.#lifecycle.freezeChrome((await this.resolved()).id);
  }

  /** A host that draws the app itself (fastsim) captures its own frame; a device or simulator is captured by its OS. */
  async screenshot(destination: string): Promise<void> {
    if (this.server.hello?.commands?.includes('screenshot')) {
      await this.command('screenshot', { path: destination });
      return;
    }
    await this.#lifecycle.screenshot((await this.resolved()).id, destination);
  }

  /** Films the simulator or emulator the app is on, through its OS; a host films with its own `record` command instead. */
  async recordVideo(destination: string): Promise<Recording> {
    return this.#lifecycle.recordVideo((await this.resolved()).id, destination);
  }

  async screen(): Promise<Screen> {
    const screen = await this.server.call<Screen>('screen');
    this.#walk?.saw(screen);
    this.#window = screen.window;
    return screen;
  }

  async press(params: CoreMethods['press']['params']): Promise<CoreMethods['press']['result']> {
    this.#walk?.pressing();
    try {
      const result = await this.server.call<CoreMethods['press']['result']>('press', params);
      this.#opened = result.opened;
      this.#touched(result);
      this.#walk?.pressed(viaOf(result.element) ?? ('testId' in params || 'text' in params ? viaOf(params) : undefined));
      return result;
    } catch (error) {
      this.#walk?.pressed(undefined);
      throw error;
    }
  }

  type(params: CoreMethods['type']['params']): Promise<CoreMethods['type']['result']> {
    this.#walk?.typed();
    return this.server.call('type', params);
  }

  async swipe(params: CoreMethods['swipe']['params']): Promise<CoreMethods['swipe']['result']> {
    this.#walk?.acted(true);
    const result = await this.server.call<CoreMethods['swipe']['result']>('swipe', params);
    if (result?.from) this.#touched(result.from, result.to);
    return result;
  }

  #window: Screen['window'] | undefined;
  #touch: RunTouch | undefined;

  #touched(from: { x: number; y: number }, to?: { x: number; y: number }): void {
    const { w = 0, h = 0 } = this.#window ?? {};
    const part = (value: number, of: number) => Math.round(Math.min(1, Math.max(0, value / of)) * 1000) / 1000;
    const at = (p: { x: number; y: number }) => ({ x: part(p.x, w), y: part(p.y, h) });
    this.#touch = w > 0 && h > 0 && Number.isFinite(from.x + from.y) ? { ...at(from), ...(to ? { to: at(to) } : {}) } : undefined;
  }

  /** The last tap or swipe since this was asked, as parts of the window. */
  takeTouch(): RunTouch | undefined {
    const touch = this.#touch;
    this.#touch = undefined;
    return touch;
  }

  async back(): Promise<CoreMethods['back']['result']> {
    this.#walk?.acted(true);
    const result = await this.server.call<CoreMethods['back']['result']>('back');
    this.#walk?.routed(result?.route);
    return result;
  }

  async navigate(name: string, params?: object): Promise<void> {
    this.#walk?.acted(true);
    await this.server.call('navigate', { name, params });
  }

  /**
   * The agent's own timeout governs, held to the wall clock: on a host with a clock of its own (Lynkeus FastSim) the
   * app's `Date.now` jumps ahead while it animates or sleeps, so a 15 s wait ran out after a few hundred real ms. A
   * wait that gave up early is asked again for the time left, a scroll wait too: what it looks for may still be on
   * its way from the backend. The transport waits a little longer so it hears the agent's answer.
   */
  async waitFor(params: CoreMethods['waitFor']['params']): Promise<CoreMethods['waitFor']['result']> {
    const timeoutMs = params.timeoutMs ?? 5000;
    const started = Date.now();
    for (let tries = 1; ; tries++) {
      const left = Math.max(timeoutMs - (Date.now() - started), 1);
      try {
        const result = await this.server.call<CoreMethods['waitFor']['result']>('waitFor', { ...params, timeoutMs: left }, left + 2000);
        if (!result?.passed) this.#walk?.routed(result?.route);
        return result && tries > 1 ? { ...result, waitedMs: Date.now() - started } : result;
      } catch (error) {
        const early = timeoutMs - (Date.now() - started) > WALL_RETRY_MS;
        if (!early || !(error instanceof Error) || !error.message.startsWith('Timed out waiting for')) throw error;
        await new Promise((r) => setTimeout(r, WALL_RETRY_MS));
      }
    }
  }

  idle(params?: CoreMethods['idle']['params']): Promise<CoreMethods['idle']['result']> {
    return this.server.call('idle', params, (params?.timeoutMs ?? 3000) + 2000);
  }

  requests(since?: number): Promise<CoreMethods['requests']['result']> {
    return this.server.call('requests', { since });
  }

  trace(since?: number): Promise<CoreMethods['trace']['result']> {
    return this.server.call('trace', { since });
  }

  /** A command the app registered with `qa.register`. */
  command<T = unknown>(name: string, params?: unknown, timeoutMs?: number): Promise<T> {
    // An app's own command may move it anywhere (a reset, a sign-in); Lynkeus's own observers move nothing.
    if (!OBSERVING.has(name)) this.#walk?.acted(true);
    return this.server.call<T>(name, params, timeoutMs);
  }
}

const quote = (value: string) => JSON.stringify(value);

// The agent sends a text whole, so a check can name all of it; a listing only needs enough to recognize it.
const PRINTED_TEXT = 200;
const shortened = (text: string) => (text.length > PRINTED_TEXT ? `${text.slice(0, PRINTED_TEXT - 1)}…` : text);

export const describeTrace = (events: TraceEvent[]): string => {
  if (events.length === 0) return '(no events)';
  const t0 = events[0]!.t;
  const rel = (t: number) => `+${String(t - t0).padStart(6)}ms`;
  return events
    .map((e) => {
      if (e.kind === 'route') return `${rel(e.t)}  route    ${e.route ?? '?'}  (${e.path.join(' > ')})`;
      if (e.kind === 'request')
        return `${rel(e.t)}  request  ${String(e.status ?? '…').padStart(3)} ${e.method.padEnd(5)} ${withoutHost(e.url)}${e.error ? `  (${e.error})` : ''}${e.mocked ? '  (mocked)' : e.patched ? '  (patched)' : ''}`;
      if (e.kind === 'stall')
        return `${rel(e.t)}  stall    render loop broken: ${e.renders} updates${e.component ? ` to ${e.component}` : ''} in ${e.windowMs}ms`;
      if (e.kind === 'touch')
        return `${rel(e.t)}  touch    ${e.testId ? `#${e.testId}` : e.text ? JSON.stringify(e.text) : `${e.x},${e.y}`}  on ${e.route ?? '?'}`;
      if (e.kind === 'crash') return `${rel(e.t)}  crash    ${e.message}`;
      if (e.kind === 'event') return `${rel(e.t)}  event    ${e.name}${e.props ? ` ${JSON.stringify(e.props)}` : ''}`;
      if (e.kind === 'store')
        return `${rel(e.t)}  store    ${e.store}: ${Object.entries(e.changed)
          .map(([k, v]) => `${k} ${JSON.stringify(v.from)}→${JSON.stringify(v.to)}`)
          .join(', ')}`;
      return `${rel(e.t)}  command  ${e.method} ${e.ms}ms${e.error ? `  ✗ ${e.error}` : ''}`;
    })
    .join('\n');
};

type DescribeOptions = {
  limit?: number;
  /** Also what the platform is not presenting: behind a layer, out of the accessibility tree. */
  all?: boolean;
  /** Each element's centre, in points. */
  frames?: boolean;
  /** The commit count and the read's cost in the header. */
  verbose?: boolean;
};

export const NATIVE_COVER =
  'a native view outside React Native covers the app (the Expo dev menu’s sheet, a system alert, a permission prompt): every control reads ~covered, and that view’s own buttons are not in the tree; close it on the device, or relaunch the app';

/** How the agent and these notes name a view outside the app's React tree; a message that has it already says why. */
export const NOT_DRAWN = 'the app did not draw';

export const SYSTEM_VIEW = `a view ${NOT_DRAWN} is in front of it (a system alert, a native sheet): its words are listed ~system, and its buttons are pressed by their text`;

export const REMOTE_SYSTEM_VIEW = `a view ${NOT_DRAWN} is in front of it, drawn by another process (iOS's Save Password prompt after a login form, a permission prompt) or natively outside React (Expo's dev-menu onboarding sheet on a development build's first launch: \`lynkeus status\` marks it seen, then relaunch the app): Lynkeus can neither read nor tap it, and presses under it fail; relaunch the app, or answer it on the device`;

/**
 * Whether something outside the app's React tree is over it. The agent marks a control covered when a touch at its
 * centre would land elsewhere; when every presented control is covered at once and the tree shows nothing on top,
 * what is over them is a native view of its own (expo-dev-client's onboarding sheet on a first launch, say).
 */
/**
 * A press whose target stood elsewhere right after the tap: the layout moved under the finger (a banner or an image
 * arriving above it), and the press may have opened nothing or something else.
 */
export const movedNote = (moved: { from: { x: number; y: number }; to: { x: number; y: number } }): string =>
  `the control moved while it was pressed (from ${Math.round(moved.from.x)},${Math.round(moved.from.y)} to ${Math.round(moved.to.x)},${Math.round(moved.to.y)}): content above it was still loading, so the press may have landed on what was there before. Let the screen settle first (\`app.idle\` before the press in a case, \`idle\` when driving) and press again`;

/**
 * React Native's LogBox in front of the app in a development build, with the error it shows: often a real bug in the
 * app, worth reporting, and the reason presses under it fail.
 */
export const logboxNote = (screen: Pick<Screen, 'logbox'> | undefined): string | undefined => {
  const box = screen?.logbox;
  if (!box) return undefined;
  const where = box.shown === 'inspector' ? 'its full-screen inspector covers the app' : 'its notification bar covers the bottom of the app';
  return `React Native's LogBox is up (${where}) with ${logboxWhat(box)}${box.logs > 1 ? ` (${box.logs} logs)` : ''}; it is the app's own, worth reporting. To keep LogBox off the screen in runs, set "logbox": "dismiss" in lynkeus.config.json (the errors still go into the report)`;
};

const logboxWhat = (entry: LogBoxEntry): string =>
  `${entry.level === 'warn' ? 'a warning' : entry.level === 'syntax' ? 'a syntax error' : 'an error'}: "${entry.message.split('\n')[0]?.slice(0, 200) ?? ''}"`;

/**
 * With "logbox": "dismiss", the agent closes LogBox each time it comes up, until its app restarts: asked again at every
 * hello (a launch, a relaunch, a reload), so every command that drives the app keeps it closed, after a relaunch too.
 */
export const keepLogBoxOut = (device: Pick<Device, 'server'>, wanted: () => boolean): void => {
  const ask = () => {
    if (wanted() && device.server.hello?.commands?.includes('logbox')) void device.server.call('logbox', { keepOut: true }).catch(() => undefined);
  };
  if (device.server.connected) ask();
  if (typeof device.server.on === 'function') device.server.on('hello', ask);
};

/** What LogBox showed and the agent closed since the last ask, for a run with `"logbox": "dismiss"`: one line each. */
export const logboxDismissed = async (device: Pick<Device, 'command' | 'server'>, { warnings = true } = {}): Promise<string[]> => {
  if (!device.server.hello?.commands?.includes('logbox')) return [];
  const answer = await device.command<{ dismissed?: LogBoxEntry[] }>('logbox', {}).catch(() => undefined);
  return (Array.isArray(answer?.dismissed) ? answer.dismissed : [])
    .filter((e) => warnings || e.level !== 'warn')
    .map((e) => `LogBox showed ${logboxWhat(e)} (closed by "logbox": "dismiss")`);
};

export const nativeCover = (screen: Pick<Screen, 'elements' | 'presenting' | 'system'>): string | undefined => {
  if (screen.system) return screen.elements.some((e) => e.system) ? SYSTEM_VIEW : REMOTE_SYSTEM_VIEW;
  const controls = screen.elements.filter((e) => !e.hidden && (e.kind === 'button' || e.kind === 'input'));
  return !screen.presenting && controls.length > 0 && controls.every((e) => e.covered) ? NATIVE_COVER : undefined;
};

export const describeScreen = (screen: Screen, options: DescribeOptions = {}): string => {
  const { limit = 80, all = false, frames = false, verbose = false } = options;
  const layer = `${screen.presenting ? ` +${screen.presenting.modal ? 'modal' : 'overlay'}${screen.presenting.testId ? `#${screen.presenting.testId}` : ''}` : ''}${screen.system ? ' +system' : ''}${screen.logbox ? ' +logbox' : ''}`;
  // Plain views are layout; one that names itself (a testID, a label) is content.
  const named = screen.elements.filter((e) => e.kind !== 'view' || e.accessibilityLabel !== undefined || e.testId !== undefined);
  // What sits inside a button is the button: its icon is not something else to read or press.
  const insideButton = (e: Screen['elements'][number]) => {
    for (let p = e.parent; p !== undefined; p = screen.elements[p]?.parent) if (screen.elements[p]?.kind === 'button') return true;
    return false;
  };
  // An inert control is still read, even though it cannot be touched.
  const listed = all ? named : named.filter((e) => (!e.hidden || e.hidden === 'inert') && !(e.kind === 'view' && insideButton(e)));
  const counts = new Map<string, number>();
  if (!all) for (const e of named) if (e.hidden && e.hidden !== 'inert') counts.set(e.hidden, (counts.get(e.hidden) ?? 0) + 1);
  const hiddenTotal = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const hiddenNote = hiddenTotal ? ` · ${hiddenTotal} hidden: ${[...counts].map(([reason, n]) => `${n} ${reason}`).join(', ')}` : '';
  const stats = verbose ? ` commit=${screen.commit}${screen.busy ? ' busy' : ''} ${screen.costMs}ms` : screen.busy ? ' busy' : '';
  // The path says which navigators hold the route; alone, it only repeats it.
  const trail = screen.path.join(' > ');
  const header = `${screen.route ?? '?'}${trail === screen.route ? '' : ` (${trail})`}${layer}${stats}${hiddenNote}`;
  // An index is how to point at what has no name of its own, or shares it: a control
  // with a testID nothing else carries is pointed at by that.
  const nameOf = (e: Screen['elements'][number]) => (e.testId ? `#${e.testId}` : (e.text ?? e.accessibilityLabel));
  const uses = new Map<string, number>();
  for (const e of listed) {
    const name = nameOf(e);
    if (name !== undefined) uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  const lines = listed.slice(0, limit).map((e) => {
    const id = e.testId ? ` #${e.testId}` : '';
    const name = nameOf(e);
    const index = name !== undefined && uses.get(name) === 1 ? '' : `${e.i} `;
    // A label that only repeats the testID says nothing new.
    const label = (e.text ?? e.accessibilityLabel) === e.testId ? undefined : (e.text ?? e.accessibilityLabel);
    const value =
      e.kind === 'input'
        ? ` value=${quote(e.value ?? '')}${e.placeholder ? ` placeholder=${quote(e.placeholder)}` : ''}${e.focused ? ' *focused' : ''}`
        : e.value !== undefined
          ? ` value=${quote(e.value)}` // a QR's encoded string, say
          : '';
    const state = `${e.enabled ? '' : ' ~disabled'}${e.covered ? ' ~covered' : ''}${e.hidden ? ` ~${e.hidden}` : ''}${e.system ? ' ~system' : ''}`;
    const at = frames ? ` @${Math.round(e.frame.x + e.frame.w / 2)},${Math.round(e.frame.y + e.frame.h / 2)}` : '';
    return `${index}${e.kind}${id}${label ? ` ${quote(shortened(label))}` : ''}${value}${state}${at}`;
  });
  const rest = listed.length - lines.length;
  const cover = logboxNote(screen) ?? nativeCover(screen);
  return [header, cover ? `! ${cover}` : '', ...lines, rest > 0 ? `… ${rest} more` : ''].filter(Boolean).join('\n');
};
