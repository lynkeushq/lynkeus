/**
 * Runs a case's setup, then its steps, stopping at the first that fails. The
 * app is driven through the terminal's own commands on one connection; the
 * backend is prepared and read through the project's fixtures. How this app
 * logs in or what a user is belongs to the project, as macros and fixtures.
 */
import { browsersOpened, isBrowser, logMark } from './browsers.js';
import { appCrashed, hostNativeHints, nativeRequestHints } from './hostCrash.js';
import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clearTimeout as clearWallTimer, setTimeout as wallTimer } from 'node:timers';
import { promisify } from 'node:util';

import type {
  Element,
  RequestRecord,
  RunEdges,
  RunLooked,
  RunTouch,
  RunNativeValue,
  RunScroll,
  RunSighting,
  RunStepPhase as StepPhase,
  Screen,
  Target,
  TraceEvent,
} from 'lynkeus-protocol';
import { type NotificationLaunch, notificationLaunch } from 'lynkeus-protocol';

import { edgesFile, lynkeusDir, runsDir } from '../config.js';
import { androidInFront, androidReversePorts, localPort } from '../device/devices.js';
import { launchFromNotification, openNotification, PHONE_COLD, pushOpenOf } from '../device/notifications.js';
import { type Device, describeScreen, logboxDismissed, logboxNote, movedNote, NATIVE_COVER, NOT_DRAWN, nativeCover, startAppAgain } from '../device/driver.js';
import { ffmpegJoin, type Recording } from '../device/platform.js';
import { failureGif } from './failureGif.js';
import { checkFilm, clearFilmLeftovers, cutStill, filmSeconds, settledFilm, shrinkFilm } from './film.js';
import { allowedUrl } from '../knowledge/allowedHosts.js';
import { trafficEvents } from '../knowledge/analyticsTraffic.js';
import { type AppEvent, normalizeEvents, type RunEvent } from '../knowledge/events.js';
import { load as loadEdges } from '../knowledge/edges.js';
import { leafOf } from '../knowledge/nesting.js';
import { type Base, type Command, find } from '../registry.js';
import { parseFor } from '../registry.js';
import { bodySays, coverName, isLocal, neverSent } from '../knowledge/why.js';
import { execute, laneLabel, markLogs, noteCaseEnd, notePrinted, onPhone, platformOf, scopeWhy, targetOf, unreachable, whyFor } from '../runtime.js';
import * as screens from '../knowledge/screens.js';
import { knownBugProblem } from './knownBug.js';
import { type Expected, isRoute, parseTarget, routeOf, scopedTarget } from '../targets.js';
import type { Fixtures, FixturesConfig } from './fixtures.js';
import { compactFrame } from './frames.js';
import { alikeOutside, type Content, contentParts, elementAt, movedOnlyByItself, movedPlaces, saidDiffers, ticking } from './stillness.js';
import { nativeHttpClients, nativeHttpNote, websocketClients } from '../knowledge/nativeHttp.js';
import {
  describeEscapes,
  describeGivenUp,
  describeMockMiss,
  describePatchedErrors,
  describeSocketMiss,
  givenUpWhileHeld,
  type HeldRequest,
  type RuleSetAt,
  ruleKeyOf,
  type SocketRule,
  socketRuleName,
  describePushes,
  describeWrites,
  routeWord,
} from './mockMisses.js';
import { netMocksEnv } from './netPresets.js';
import { appFacts, ownVersionConstants, readsOf, versionGateNote } from './nativeValues.js';
import { calledCommands, HOST_COMMANDS, sourceCommands, unregisteredCalls } from '../knowledge/appCommands.js';
import { type BackendSpan, newSpanId, newTraceId, type TraceSink, traceparent } from './traces.js';
import { liveCommands } from './liveCommands.js';
import { devOnlyReason } from './devOnly.js';
import {
  GALLERY_NEEDS,
  type Case,
  configKeyProblem,
  dig,
  pathHint,
  fillParams,
  interpolate,
  matcherOf,
  matches,
  type Scope,
  seeded,
  type Step,
  stepOf,
  type StepValue,
} from './format.js';

export type NativeMock = {
  result?: unknown;
  screen?: { title?: string; subtitle?: string; image?: string; buttons?: Record<string, unknown> };
  /** A native constant (`Module.name`) for both platforms: what the property reads as. `null` reads as null. */
  value?: unknown;
  /** The same for one platform; it wins over `value` there. */
  ios?: unknown;
  android?: unknown;
  /** The property does not exist on this platform (`true` for both, or the platforms listed): it reads as undefined. */
  absent?: boolean | ('ios' | 'android')[];
  /**
   * With `result`: the call returns it at once instead of resolving a Promise with it. Read from the module's TurboModule
   * spec when left out (a method declared to return no Promise); set it where there is no spec.
   */
  sync?: boolean;
  /**
   * For a method that answers through a callback: the exact arguments the app's callback gets. With `result` alone it
   * gets `(null, result)`, or `(result)` when a failure callback comes right before it.
   */
  callback?: unknown[];
  /**
   * A call that restarts the app (its own updater's or restart module's `restart`): on Lynkeus FastSim the call starts
   * the app's JavaScript over in the same host, keeping its storage, and answers `result` when one is given. FastSim
   * does this by itself for React Native's DevSettings.reload, react-native-restart and expo-updates' reloadAsync.
   */
  restart?: boolean;
};

export type CasesConfig = {
  /** The folder of the file that declared this, set when the configuration is read. */
  base?: string;
  /**
   * What a host answers where the app reads native code it has not got, keyed `Module.method` (the native module's name, as
   * `NativeModules` has it) or `Module.name` for a constant: `value`, `ios`, `android` and `absent` set what the constant reads as, from the
   * host's start; `result` is what a call resolves with; `screen` puts up a stand-in page with a
   * `title`, an optional `subtitle` and `image` (a URI), and `buttons`, label to result, each pressable as
   * `#native-mock-<label>`. Sent to the app at the start of every case; a step changes it with
   * `app.call: { command: nativeMocks, params: { set: { … } } }`, and `null` takes a key's mock away.
   */
  nativeMocks?: Record<string, NativeMock | null>;
  /**
   * Native views Lynkeus FastSim does not have, drawn as a host component it does: `{ "RichTextInput": "TextInput" }`
   * for a TextInput with a feature added. Passed to each FastSim host as it starts (LYNKEUS_NATIVE_VIEWS).
   */
  nativeViews?: Record<string, string>;
  /**
   * How a native HTTP client's answer is built, keyed by its module (`ApiClient`): which field holds the status, the
   * body and, if it has them, the headers and an ok flag. With it, `app.mock` answers that client's calls in its own
   * shape; without it, a mock that matches one fails the step and says to set this.
   */
  nativeHttp?: Record<string, { status: string; body: string; ok?: string; headers?: string }>;
  /** Where cases live (default `cases`). */
  dir?: string;
  /**
   * Where a case must pass for the project, checked with `case run --on targets` and run by `lynkeus ci`: `headless`,
   * `fastsim:ios`, `fastsim:android`, `ios` (the app on the iOS Simulator), `android` (the app on the
   * Android emulator or a phone). A case's own `targets:` frontmatter replaces it for that case.
   */
  targets?: string[];
  /** Where the flows a case runs live (default `flows`). */
  flows?: string;
  /** The long-lived command that answers fixture steps, as JSON lines. */
  fixtures?: FixturesConfig;
  /** The fixture `assert` reads the backend through (default `inspect`). */
  inspect?: string;
  /**
   * `{ "user": "user_id" }` turns `user: u` into `user_id: <u.user_id>`, and gives a step that names no user the latest
   * one (listed in the call's `implied`); `user: false` on a step sends none.
   */
  refs?: Record<string, string>;
  /** Steps this project adds: `{ "app.login": [...] }`. Inside, `{{param.x}}` is what the case passed. */
  /** The screen a case begins on, for drafts (`case new`): the first the app shows a signed-in person, say. */
  start?: string;
  /**
   * What `case coverage` counts. A screen nothing opens (no navigation names it, or only a development build or the dev
   * menu does) is left out of the figure and listed: `include` counts such routes back. `exclude` leaves routes out, each
   * with the reason, listed too.
   */
  coverage?: { include?: string[]; exclude?: Record<string, string> };
  macros?: Record<string, unknown[]>;
  /**
   * What the app may put in the way of a step and the steps that get past it; a step whose own words (its targets,
   * texts and ids, not the routes it names) match `unless` is about it, and is left alone.
   */
  interruptions?: { see: string | { testId: string } | { text: string; contains?: boolean }; do: unknown[]; unless?: string }[];
  /**
   * Hosts whose failed requests a run does not list among a passing case's new errors (a geo-IP lookup, an analytics
   * SDK's endpoint), subdomains included. Other hosts than the app's backend (local, or `apiUrl`'s) count as new only
   * after two passes in a row met the failure.
   */
  ignoreErrorHosts?: string[];
  /**
   * Elements that move by themselves (a balance that ticks, a pulsing badge), as `#testId` or text: a frame's stillness
   * is judged apart from them, so a screen still only but for them is no "frame of a moving screen".
   */
  stillIgnore?: string[];
  /**
   * Reasons `why` and a run's failures should leave out, as words or `/regex/` a reason holds (a third-party host the
   * host has no network for, a native value the app reads and no one answers): counted in one line instead.
   */
  knownNoise?: string[];
  /**
   * What the backend told its own analytics while a step ran, for a report: after each app step the fixture is
   * asked with `{ since }` (the step's start, ISO) and answers `{ events: [{ name | event, props | payload,
   * provider? }] }`. `provider` names the service when the fixture does not (a backend that sends to Mixpanel).
   */
  serverEvents?: { fixture: string; provider?: string };
  /** The service the app's own event list feeds (its `events` command), so a report names it instead of "App". */
  appEvents?: { provider: string };
  /** How long a step that names no `timeoutMs` may run before it fails as stuck (default 180000); one that names one gets it plus 30 s. */
  stepCeilingMs?: number;
};

/** What a host's analytics capture saw a step send: the SDK it went to and the event. */
/** `via`: the SDK's native module (a host that stands in for it), the request it sent, or the backend's own analytics. */
export type SentEvent = { provider: string; name: string; props?: Record<string, unknown>; via?: 'sdk' | 'network' | 'server' };

/** `unsupported`: the host the case ran on has no such thing to do (it answered "Unknown method" for the step), which says nothing about the app. */
export type StepReport = {
  step: string;
  status: 'passed' | 'failed' | 'skipped' | 'unsupported';
  ms: number;
  error?: string;
  /** A frame of the screen once the step was done, an absolute path. */
  screenshot?: string;
  /** On a failed step with no `screenshot`: why the screen at the failure could not be kept. */
  noShot?: string;
  /** The same step's frame from a run of the base branch, an absolute path. */
  baseScreenshot?: string;
  /** The second of the case's film at which the step began. */
  videoS?: number;
  /** Where it touched the screen, when the film shows its touches. */
  touch?: RunTouch;
  /** What the step made the app send its analytics SDKs, where the host captures them. */
  sent?: SentEvent[];
  /** What the backend did for it, from the traces it exported to the run. */
  backend?: BackendSpan[];
  /** The requests the app sent while it ran, with headers and bodies (secrets hidden), when the run keeps evidence. */
  requests?: RequestRecord[];
  /** What the app printed while it ran: its console and the errors it did not catch, when the run keeps evidence. */
  logs?: LogLine[];
  /** The screen the app was on when the step ended, when the run collected routes or kept a frame of the step. */
  route?: string;
  /** On a failed `app.see` or `app.wait` for a target: the whole listing, the scrolls made and what the target was last seen as. */
  looked?: RunLooked;
  /** Where its time went, in ms (see `RunStepPhase`); `other` is what the runner's own work took of `ms`. */
  phases?: Partial<Record<StepPhase, number>>;
};

/** A line the app printed: `at` in ms since the epoch, `source` where it came from (`js`, `native`, `host`). */
export type LogLine = { at: number; level: 'debug' | 'info' | 'warn' | 'error'; source: string; text: string; stack?: string };
export type CaseReport = {
  id: string;
  /** The in-app browsers the app opened during the case, as its FastSim host said (`fastsim: browser opened <url>`). */
  browsers?: string[];
  title?: string;
  file: string;
  /** What the case ran, as a hash (`caseVersion`). */
  version?: string;
  /** `unsupported`: a step could not be done on this host, so the case proved nothing here; it did not fail. */
  result: 'passed' | 'failed' | 'unsupported';
  /** The reason of a case marked as a known bug, when this run speaks of it (`knownBugOf`). */
  knownBug?: string;
  ms: number;
  steps: StepReport[];
  /**
   * What a reader needs before the steps: what the case proves (`description`), why it matters (`why`), what
   * has to be true when it starts (`given`), the ticket it covers and the outcome it expects. From its frontmatter.
   */
  about?: { description?: string; why?: string; given?: string; ticket?: string; expected?: string };
  /** When a step failed: the screen, the requests since the mark, and why. */
  evidence?: { screen?: string; requests?: string[]; why?: string };
  /** What the app told its analytics, each with the step that caused it, when the run asked for it. */
  events?: RunEvent[];
  /** The native properties the app read that this host could not answer, when it says (`nativeValues`). */
  nativeValues?: RunNativeValue[];
  /** The native calls the host's own log says it answered nothing for, each with how to answer it in cases.nativeMocks. */
  hostHints?: string[];
  /** The request headers the host's log says carry a native value it does not know, each with the nativeMocks entry. */
  nativeRequests?: string[];
  /** A GIF of the seconds before the failure, an absolute path, cut from the film. */
  gif?: string;
  /** The picture of the screen the case ended on, an absolute path, when the run asked for one (`--shot`). */
  endShot?: string;
  /** The case's film, an absolute path, where the host films. */
  video?: string;
  /** Parts of the film from before a relaunch, when they could not be joined into `video`. */
  videoParts?: { file: string; fromStep: number }[];
  /** Every screen the app went through while the case ran, when the run asked for them (`routes`). */
  routes?: string[];
  /** Why it failed, read as rules from the screen, the requests and the trace (`lynkeus why`). */
  diagnosis?: string[];
  /** What the run noticed that does not change the result: a teardown step that failed, a mock nothing asked for, a relaunch before the first step. */
  warnings?: string[];
  /** What each `app.dump` step printed: the screen there, and the requests since the dump before it (or the case's start). */
  dumps?: Dump[];
  /** Each `on` condition that did not hold here, with how many steps or blocks it skipped. */
  onSkipped?: Record<string, number>;
  /** Each `on` condition that held here. */
  onHeld?: string[];
};

/** `app.wait: 500`, or with only `ms`: time to let pass, not something to look for. */
const isPause = (value: unknown): boolean =>
  typeof value === 'number' ||
  (typeof value === 'string' && /^\d+$/.test(value.trim())) ||
  (!!value && typeof value === 'object' && Object.keys(value).every((k) => k === 'ms'));

/** `whole`: the step asked for all of it (`verbose: true`), so an answer does not cut it. */
export type Dump = { step: number; of: number; screen: string; requests?: string[]; whole?: boolean };

/** Where a case keeps what it can show of itself: a frame per step, a film. Each is taken only where the host can. */
/** `frames`: AVIF (lossy: a fifth of a PNG's bytes where the host writes it, about 4 % where the CLI encodes a simulator's PNG), or PNG, exact, for frames two runs are compared by. */
export type Evidence = {
  dir: string;
  screenshots?: boolean;
  settleMs?: number;
  /** Wait for the screen to stand still: two frames alike this many ms apart, on a host's own clock where it offers
   * that (`still`), or taken again on a device. */
  stillMs?: number;
  /** A looking step on an unchanged screen shares the last frame instead of taking one. With `stillMs` (a comparison run)
   * the `app.see` steps right after a step run before that step's settle and picture, which they then share: a
   * toast the step shows is still there to be seen, where a settle of a second or two first would have lost it. */
  onChange?: boolean;
  frames?: 'avif' | 'png';
  video?: { fps: number; scale?: number; touches?: boolean };
};

// A host that could not write AVIF once (an older one) is asked for PNG from then on.
let avifRefused = false;

export type RunOptions = {
  base: Base;
  /** Where the backend's traces arrive during the run: each app step's requests carry its id. */
  traces?: TraceSink;
  config: CasesConfig;
  fixtures?: Fixtures;
  /** The longest a step waits for `cases.serverEvents` (20 s). */
  serverEventsMs?: number;
  dry?: boolean;
  events?: boolean;
  evidence?: Evidence;
  /** The run keeps a run folder (`--out`): each step's requests with bodies and the app's console go into it, frames or not. */
  keep?: boolean;
  log?: (line: string) => void;
  /** The case's setup, or its first `covered` steps, already run (`case prepare`, before the app started): the case starts from here. */
  prepared?: Prepared;
  /**
   * Run only the setup and hand what it left to `keep`, for a case that will run later. `failed` hands it over after a
   * failed step too: the case then reports that failure and skips its steps, as it would have run it itself.
   */
  setupOnly?: { keep: (prepared: Prepared) => void; failed?: boolean };
  /** Keep running a case's steps after one fails, to see everything that is wrong in one pass. */
  continue?: boolean;
  /** The run's seed, from `--seed` or the config; `LYNKEUS_SEED` when absent. */
  seed?: string;
  /** Each step as it starts and as it ends, for a run's progress: where it is in the case and the section it is in. */
  onStep?: (step: StepProgress) => void;
  /** Collect the screens the app went through, for a coverage map. `fresh`: the app was started for this case. */
  routes?: boolean | 'fresh' /** The app's native log on a simulator or an emulator, read step by step into each step's logs. */;
  nativeLogs?: { take: () => LogLine[] };
  /** The log of the host the case runs in (a FastSim host's `hosts/<port>.err`): what it says of in-app browsers. */
  hostLog?: string;
  /**
   * The run started the host the app runs in (`--host`, `--host-command`): a frame comes from that host or not at
   * all, since simctl or adb would photograph some other device.
   */
  ownHost?: boolean;
  /** Where a failed step keeps a picture of the screen when no frame was taken for it: the case's folder of the run. */
  failureShot?: string;
  /** Where to keep a picture of the screen the case ends on (`--shot`), taken before its teardown changes it. */
  endShot?: string;
  /** How long to wait after each step of the app (`--pace`), for a person to follow the case; none unless given. */
  pace?: number;
  /** The app stays open for a person once the case ends (`--leave-open`): no teardown runs and its mocks stay in force. */
  leaveOpen?: boolean;
  /**
   * Steps run by hand on an app that stays open (`steps`): the mocks an earlier call set stay in force, and what these
   * steps named (`as: u`) is handed to `keep` for the next call, which gives it back as `prepared`.
   */
  goOn?: { keep: (left: Pick<Prepared, 'scope' | 'latest' | 'ran'>) => void };
  /** Makes a film smaller once the case ends; ffmpeg unless a test says otherwise. */
  shrinkFilm?: typeof shrinkFilm;
  /** Takes the still stretches out of a host's film (default: ffmpeg). */
  cutStill?: typeof cutStill;
  /** Joins the parts of a film a relaunch cut; ffmpeg unless a test says otherwise. */
  joinFilms?: (parts: string[], destination: string) => Promise<boolean>;
  /** Aborted when the run is stopped: no step after it starts, and the case ends without its teardown. */
  signal?: AbortSignal;
  /**
   * Starts the app again the way the run starts it for a fresh case, where the run started the host itself (a host
   * per case, a kept host): `app.relaunch` and the relaunch before a covered first step use it instead of their own.
   */
  relaunch?: (env?: Record<string, string>) => Promise<void>;
  /**
   * Mounts the app again in the process the run keeps for the job (a kept headless host), as the reset between cases
   * does: `app.relaunch` tries it before `relaunch` and starts the host again only when it answers false.
   */
  remount?: () => Promise<boolean>;
  /** A host started again begins with empty storage, where a device keeps it: what keeps it instead. */
  forgetsStorage?: string;
  /**
   * The host was started for this case with its first mocks (`firstMocks`): the case starts with those rules in force
   * instead of clearing them, and its steps take them over.
   */
  presetMocks?: boolean;
  /** Told what each frame (and what the step sent) took after its step, with screenshots. */
  onFrames?: (ms: number) => void;
};

/**
 * A step starting (no `status`) or ended: its place among the steps the case runs (`index` from 0 of `steps`), the
 * part of the case it is in, and the numbered section of the steps it falls under.
 */
export type StepProgress = {
  index: number;
  steps: number;
  section: 'setup' | 'steps';
  heading?: string;
  step: string;
  status?: StepReport['status'];
  ms?: number;
};

/**
 * What a case's setup leaves for its steps: the aliases and what they answered, and what ran. `covered` is how many of
 * the setup's first steps it ran, all of them when absent.
 */
export type Prepared = { scope: Scope; latest: Record<string, unknown>; ran: string[]; steps: StepReport[]; covered?: number };

// A macro may drive the app, and a condition is read from the app's hello.
const needsApp = (step: Step, config: CasesConfig): boolean => !!step.on || step.verb.startsWith('app.') || !!config.macros?.[step.verb];

/** A setup made only of the project's fixtures can run before the case, with no app attached. */
export const preparable = (c: Case, config: CasesConfig): boolean =>
  c.setup.length > 0 && c.setup.every((step) => !needsApp(step, config) && step.verb !== 'exec' && step.verb !== 'assert');

/**
 * How many of a case's first setup steps need no app (fixtures, `exec`, `assert`): a host started for the case starts
 * after them, so the app never reads the backend before its setup changed it.
 */
export const setupBeforeApp = (c: Pick<Case, 'setup'>, config: CasesConfig): number => {
  const first = c.setup.findIndex((step) => needsApp(step, config));
  return first === -1 ? c.setup.length : first;
};

/**
 * A case's `app.mock` rule, kept across an app reset inside the case (`sticky`): it is the case's until the case ends.
 * A bare word the command takes as a flag (`app.mock: clear`, `list`, `release`) stays that flag, not a route.
 */
const stickyMock = (command: Command, value: StepValue): StepValue =>
  typeof value === 'string'
    ? command.flags?.[value]?.type === 'boolean'
      ? value
      : { route: value, sticky: true }
    : value && typeof value === 'object' && !Array.isArray(value) && 'route' in value && !('sticky' in value)
      ? { ...value, sticky: true }
      : value;

/**
 * The `mock` command lines of a case's first `app.mock` steps: those before any other step that reaches the app. A host
 * started for the case is given them (`LYNKEUS_NET_MOCKS`), so they answer the app's first requests, which leave as
 * it starts, before its agent attaches and the steps could send them. Only steps that read the same at any time: none
 * under a condition (`on`) or with a `{{…}}` value, which may read otherwise once the case has run up to it.
 */
export const firstMocks = (c: Pick<Case, 'setup' | 'steps'>, config: CasesConfig): string[][] => {
  const mock = find('mock');
  if (!mock) return [];
  const lines: string[][] = [];
  for (const step of [...c.setup, ...c.steps]) {
    if (!needsApp(step, config)) continue;
    if (step.on || step.verb !== 'app.mock' || JSON.stringify(step.value).includes('{{')) break;
    try {
      lines.push(argvFor(mock, stickyMock(mock, step.value)));
    } catch {
      break;
    }
  }
  return lines;
};

/** What a buffer holds that it did not before, whichever end it grows from. */
export const newSince = (before: AppEvent[], now: AppEvent[]): AppEvent[] => {
  if (now.length < before.length) return now;
  if (now.length === before.length) return [];
  const same = (a: AppEvent[], b: AppEvent[]) => JSON.stringify(a) === JSON.stringify(b);
  const extra = now.length - before.length;
  if (same(now.slice(0, before.length), before)) return now.slice(before.length);
  if (same(now.slice(extra), before)) return now.slice(0, extra).reverse();
  return now;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The phases a step spent time in, in the order they happen; none when it spent none. What they leave of the step's
 * `ms` is `other` (the runner's own reads between them), so they add up to it.
 */
export const phased = (phases: Partial<Record<StepPhase, number>>, ms: number): Pick<StepReport, 'phases'> => {
  const spent = Object.entries(phases).filter(([, t]) => t > 0);
  if (spent.length === 0) return {};
  const other = ms - spent.reduce((sum, [, t]) => sum + t, 0);
  return { phases: Object.fromEntries(other > 0 ? [...spent, ['other', other]] : spent) };
};

/** How a case's warnings start for a frame that shows something other than the app; `evidence` lists them. */
export const FRAME_NOT_APP = 'frame not of the app';
/** How a case's warnings start for a frame taken while the host's screen still moved after the step; `evidence` lists them. */
export const FRAME_MOVING = 'frame of a moving screen';

/** Where a host's screen moved after a step, outside what cases.stillIgnore covers, and which of its entries matched. */
export type Moved = {
  still?: boolean;
  matched: string[];
  places: { place: { x: number; y: number; w: number; h: number }; element?: { name: string; ignore: string } }[];
};

/** The moving-frame warning after its step: what moved and where, what to put in cases.stillIgnore, and whether its entries matched. */
export const movingSaid = (where: Moved | undefined, ignore: readonly string[]): string => {
  const box = (p: Moved['places'][number]['place']) => `x ${Math.round(p.x)}, y ${Math.round(p.y)}, ${Math.round(p.w)}×${Math.round(p.h)} pt`;
  const places = where?.places ?? [];
  const at = places.length ? `, at ${places.map(({ place, element }) => (element ? `${element.name} (${box(place)})` : box(place))).join('; ')}` : '';
  const suggest = [...new Set(places.flatMap(({ element }) => (element ? [element.ignore] : [])))];
  const fix = suggest.length
    ? `; if that moves by itself (a ticking balance, a pulsing badge), put ${suggest.map((t) => JSON.stringify(t)).join(', ')} in cases.stillIgnore${suggest.some((t) => !t.startsWith('#')) ? ' (a text that changes needs a testID instead)' : ''} and the frame is judged without it`
    : '; an element that moves by itself (a ticking balance, a pulsing badge) goes in cases.stillIgnore, as #testId or its text, and the frame is judged without it';
  const unmatched = ignore.filter((t) => !where?.matched.includes(t));
  const ignored = !ignore.length
    ? ''
    : where?.matched.length
      ? `; cases.stillIgnore matched ${where.matched.join(', ')} here, and the screen moved outside ${where.matched.length > 1 ? 'them' : 'it'}${unmatched.length ? `; ${unmatched.join(', ')} matched nothing on this screen` : ''}`
      : `; cases.stillIgnore (${ignore.join(', ')}) matched nothing on this screen`;
  return `the host's screen still moved 1.5 s after the step${at}, so the frame is of a moment${fix}${ignored}`;
};

/** The entries for cases.stillIgnore a moving-frame warning suggests, as `movingSaid` writes them. */
const movingEntries = (warning: string): string[] => {
  const list = / put ("(?:[^"\\]|\\.)*"(?:, "(?:[^"\\]|\\.)*")*) in cases\.stillIgnore/.exec(warning)?.[1];
  return list ? (JSON.parse(`[${list}]`) as string[]) : [];
};

// Flagged in this many frames of a run, an element moves by itself: it is no step's doing.
const MOVES_BY_ITSELF = 5;
// "$12.30" and "$12.31" are the same ticking text.
const tickless = (entry: string) => (entry.startsWith('#') ? entry : entry.replace(/\d+/g, '0'));

/**
 * The moving frames of a run explained by elements that move all the time: said once each, with the setting that leaves
 * them out, instead of once a frame. `explained` tells whether a warning is one of those; one that also names an
 * element seen moving only now and then is not.
 */
export const movingByItself = (warnings: { case: string; warning: string }[]): { lines: string[]; explained: (warning: string) => boolean } => {
  const seen = new Map<string, { entry: string; frames: number; cases: Set<string> }>();
  for (const { case: id, warning } of warnings)
    for (const entry of new Set(movingEntries(warning))) {
      const at = seen.get(tickless(entry)) ?? { entry, frames: 0, cases: new Set<string>() };
      at.frames += 1;
      at.cases.add(id);
      seen.set(tickless(entry), at);
    }
  const always = [...seen.values()].filter((e) => e.frames >= MOVES_BY_ITSELF).sort((a, b) => b.frames - a.frames);
  const known = new Set(always.map((e) => tickless(e.entry)));
  return {
    lines: always.map(({ entry, frames, cases }) => {
      const where = `moves by itself: it was moving in ${frames} frames of ${cases.size} case${cases.size === 1 ? '' : 's'}`;
      return entry.startsWith('#')
        ? `${entry} ${where}. Add it to the config, "cases": { "stillIgnore": [${JSON.stringify(entry)}] }, and frames are judged without it`
        : `${JSON.stringify(entry)} ${where}. Give it a testID if its text changes, and add it to cases.stillIgnore in the config: frames are judged without it`;
    }),
    explained: (warning) => {
      const entries = movingEntries(warning);
      return entries.length > 0 && entries.every((e) => known.has(tickless(e)));
    },
  };
};

/** How a case's warnings start for an action's frame taken while the app's screen still read as before the step; `evidence` lists them. */
export const FRAME_UNCHANGED = 'frame unchanged after an action';

// The requests an `app.dump` lists, the latest of those since the dump before it.
/** How a case's warnings start when it was asked for a film and kept none that plays. */
export const FRAME_MISSING = 'no frame at step(s)';

/** `[4, 6, 7, 8]` as `4, 6-8`. */
const ranges = (numbers: number[]): string =>
  numbers
    .reduce<[number, number][]>((out, n) => {
      const last = out.at(-1);
      if (last && n === last[1] + 1) last[1] = n;
      else out.push([n, n]);
      return out;
    }, [])
    .map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`))
    .join(', ');

export const NO_FILM = 'no film';
export const SHORT_FILM = 'film ends early';
// A recorder still encoding when it is told to stop loses its last frames (the film ends on a spinner
// before the list the case checked).
const FILM_TAIL_MS = 1000;

// Below this a step's time needs no explaining in the console; the run's files keep its phases either way.
const SLOW_STEP_MS = 500;
// A step that spends longer than this finding its target is said in the case's warnings, passed or not: the time is
// usually a target that is never listed or never clear (a point on an overlay, a control the keyboard covers).
export const SLOW_TARGET_MS = 3000;

/** What a press that opened a system sheet on a host means for the steps after it. */
export const sheetNote = (press: string, kind: string): string =>
  `${press} opened ${kind}, which this host does not draw or answer: on a device it is in front of the app until it is dismissed, and what the app does after it (a dialog once it is shared or closed) never comes here. Check that part on a device, or keep it out of the case on a host (on: device)`;

/**
 * The warning for a step whose target took long to find, or undefined. `because` is the condition it was still waiting
 * on when its wait ran out (`it stayed inert`), when the step knows it.
 */
export const slowTargetNote = (step: Pick<StepReport, 'step' | 'phases'>, because?: string): string | undefined => {
  const ms = step.phases?.target ?? 0;
  if (ms <= SLOW_TARGET_MS) return undefined;
  if (because)
    return `${step.step}: ${(ms / 1000).toFixed(1)} s finding its target, which ${because} until its wait ran out, and then the step went on; a shorter timeoutMs makes it fast`;
  return `${step.step}: ${(ms / 1000).toFixed(1)} s finding its target (listed, in the window, clear and still); a testID or a shorter timeoutMs makes it fast, a target that never clears is said by \`guide evidence slow-step\``;
};

/** `: action 380 · settle 120`, for a step slow enough to ask where its time went. */
export const phaseNote = (step: Pick<StepReport, 'ms' | 'phases'>): string => {
  if (step.ms < SLOW_STEP_MS || !step.phases) return '';
  const parts = Object.entries(step.phases).map(([phase, ms]) => `${phase} ${ms}`);
  return parts.length > 0 ? `: ${parts.join(' · ')}` : '';
};

/**
 * A host on another machine (fastsim in a Linux VM or on a server) films there: the path it was given is this
 * machine's. Its stop says how big the film is, and `record { read }` hands it over a piece at a time. Nothing here
 * may fail the case: a film that does not arrive is left out of the report.
 */
export const fetchFilm = async (d: Pick<Device, 'command'>, film: string, bytes: number): Promise<boolean> => {
  const part = `${film}.part`;
  try {
    const out = fs.openSync(part, 'w');
    try {
      for (let offset = 0; offset < bytes; ) {
        const piece = (await d.command('record', { read: offset })) as { data?: unknown; done?: unknown } | undefined;
        const data = typeof piece?.data === 'string' ? Buffer.from(piece.data, 'base64') : Buffer.alloc(0);
        if (data.length === 0) break;
        fs.writeSync(out, data);
        offset += data.length;
        if (piece?.done === true) break;
      }
    } finally {
      fs.closeSync(out);
    }
    if (fs.statSync(part).size !== bytes) throw new Error('short film');
    fs.renameSync(part, film);
    return true;
  } catch {
    fs.rmSync(part, { force: true });
    return false;
  }
};
const run = promisify(exec);

// A step that outlives its own timeout by this much is stuck, not slow: the app or its host stopped answering mid-step.
export const STEP_MARGIN_MS = 30_000;
// A step that names no timeout: the longest wait Lynkeus itself makes in one (a host started again for a relaunch, an
// exec) is 120 s.
export const STEP_CEILING_MS = 180_000;
/** What the backend told its analytics is only for the report: a server that stopped answering must not hold the case for the fixtures' whole timeout. */
const SERVER_EVENTS_MS = 20_000;

/** How long one step may run before it is given up: its own `timeoutMs` and a margin, else the project's ceiling or 180 s. */
export const stepCeilingMs = (value: unknown, ceiling: number = STEP_CEILING_MS): number => {
  const own = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).timeoutMs : undefined;
  return typeof own === 'number' && Number.isFinite(own) ? Math.max(own + STEP_MARGIN_MS, 0) : ceiling;
};

export const label = (step: Step): string => {
  const value = step.value;
  if (value === null || value === undefined) return step.verb;
  const text =
    typeof value === 'object'
      ? Object.entries(value)
          .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
          .join(', ')
      : String(value);
  return `${step.verb} ${text}`.slice(0, 140);
};

const FLAG_NAMES: Record<string, string> = {
  within: 'in',
  advanceMs: 'advance',
  timeoutMs: 'timeout',
  delayMs: 'delay',
  durationMs: 'duration',
  holdMs: 'hold',
};

/** `wait` holds when the case passed it; `method=phone` when it passed that value. */
const holds = (condition: string, param: Record<string, unknown>, ran: Set<string> = new Set()): boolean => {
  if (condition.startsWith('ran:')) return ran.has(condition.slice(4));
  const [name, value] = condition.split('=', 2);
  const given = param[name!];
  if (value !== undefined) return String(given) === value;
  return given !== undefined && given !== null && given !== false && given !== 'none';
};

/** A step's value as the argv of the command it names: what matches a positional by name goes in place, the rest are flags. */
// A target a case writes as an object (`{ testId: a }`, `{ text: "Done", nth: 1 }`) in the CLI's own spelling.
const targetArg = (item: unknown): string => {
  if (typeof item !== 'object' || item === null) return String(item);
  const t = item as { testId?: unknown; text?: unknown; nth?: unknown };
  const nth = typeof t.nth === 'number' ? `[${t.nth}]` : '';
  if (typeof t.testId === 'string' && t.text === undefined) return `#${t.testId}${nth}`;
  if (typeof t.text === 'string' && t.testId === undefined) return `"${t.text}"${nth}`;
  throw new Error(`a target in a list is a string, { testId } or { text }: ${JSON.stringify(item)}`);
};

// What an `anyOf` entry may hold: a target as `app.see` and a `contains` wait read one.
const ANY_OF_KEYS = ['target', 'testId', 'text', 'contains', 'within', 'nth', 'enabled', 'value'];

/**
 * An `anyOf` the agent's own wait cannot take as it is, since its list holds only a testID or a text each: an entry
 * with both (`{ testId, text }`), part of one (`contains`), a scope (`within`), or a state (`enabled`, `value`). Such a
 * list is waited for by the check `app.see` makes of a single target, entry by entry.
 */
export const anyOfLooks = (value: StepValue): boolean => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const list = (value as { anyOf?: unknown }).anyOf;
  return (
    Array.isArray(list) &&
    list.some((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const t = item as Record<string, unknown>;
      return (t.testId !== undefined && t.text !== undefined) || Object.keys(t).some((k) => !['testId', 'text', 'nth'].includes(k));
    })
  );
};

/** What is wrong with an `anyOf` {@link anyOfLooks} waits for, as the run would refuse it; undefined when nothing is. */
export const anyOfProblem = (value: StepValue): string | undefined => {
  const v = value as Record<string, unknown>;
  const list = v.anyOf as unknown[];
  if (v.gone !== undefined) return 'app.wait gone takes one target, not anyOf';
  if (v.scroll !== undefined) return 'app.wait scroll looks for one target, not anyOf: wait for that one with scroll, or scroll first with app.swipe';
  const outer = Object.keys(v).filter((k) => !['anyOf', 'timeoutMs', 'timeout', 'enabled'].includes(k));
  if (outer.length) return `app.wait with anyOf has no ${outer.join(', ')} (it takes anyOf, timeoutMs, enabled; each entry takes ${ANY_OF_KEYS.join(', ')})`;
  for (const [i, item] of list.entries()) {
    if (typeof item === 'string') continue;
    if (!item || typeof item !== 'object' || Array.isArray(item))
      return `anyOf[${i}] is a target: a string, or an object with testId or text (${JSON.stringify(item)})`;
    const t = item as Record<string, unknown>;
    const off = Object.keys(t).filter((k) => !ANY_OF_KEYS.includes(k));
    if (off.length) return `anyOf[${i}] has no ${off.join(', ')} (an entry takes ${ANY_OF_KEYS.join(', ')})`;
    if (typeof t.testId !== 'string' && typeof t.text !== 'string' && typeof t.target !== 'string')
      return `anyOf[${i}] names no target: give it testId, text or target (${JSON.stringify(item)})`;
    if (t.nth !== undefined && (typeof t.nth !== 'number' || !Number.isInteger(t.nth) || t.nth < 0)) return `anyOf[${i}].nth is a whole number from 0`;
    try {
      withinText(t.within);
    } catch (error) {
      return `anyOf[${i}]: ${(error as Error).message}`;
    }
  }
  return undefined;
};

// What does the job of a key `app.wait` has not.
const WAIT_INSTEAD: Record<string, string> = {
  absent: ' (gone: true waits for the target to leave)',
  optional:
    ' (a wait that may fail checks nothing: app.press with optional: true waits for its own target, timeoutMs included, and goes on without it; anyOf waits for whichever of several comes)',
};

/** `within` (the CLI's `--in`) names one element as a target string; an object there was sent on as its own JSON. */
const withinText = (value: unknown): void => {
  if (typeof value !== 'object' || value === null) return;
  const { testId, text } = value as { testId?: unknown; text?: unknown };
  const meant = typeof testId === 'string' ? `#${testId}` : typeof text === 'string' ? text : '#testId';
  throw new Error(`within takes a target string ("#testId" or a text), not ${JSON.stringify(value)}: within: ${JSON.stringify(meant)}`);
};

/**
 * `known` says whether a bare capitalized word is a route the app has: with an explicit `target:` key, one that is not
 * is a text (`app.wait: { target: TextField }`), where a bare scalar step value stays a route.
 */
/**
 * A capitalized word a case gives as a target is a route the app has, else a text ("Continue" is a button's label).
 * A dotted name (`Welcome.Start`) is a route whether or not the route graph lists it yet, as a bare `app.wait Welcome.Start`
 * is: no label reads like that, and a graph not built yet must not turn routes into texts.
 */
const readsAsText = (item: string, known?: (route: string) => boolean): boolean =>
  !!known && isRoute(item) && !item.startsWith('route:') && !item.includes('.') && !known(item);

export const argvFor = (command: Command, value: StepValue, known?: (route: string) => boolean): string[] => {
  const argv = command.name.split(' ');
  if (value === null || value === undefined) return argv;
  if (typeof value === 'string' && command.flags?.[value]?.type === 'boolean') return [...argv, `--${value}`];
  if (typeof value !== 'object' || Array.isArray(value)) return [...argv, ...(Array.isArray(value) ? value.map(String) : [String(value)])];
  const given = { ...(value as Record<string, unknown>) };
  const positionals = command.positionals ?? [];
  if (typeof given.target === 'string' && readsAsText(given.target, known)) given.target = `"${given.target}"`;
  // A case names a control by `testId` wherever a command takes a target (`wait` calls its own `what`).
  if ('testId' in given && !('target' in given) && !('testId' in (command.flags ?? {})) && positionals.some((p) => p.name === 'target' || p.name === 'what')) {
    given.target = `#${String(given.testId)}`;
    delete given.testId;
  }
  // A case says `target` or `request` where a command may call its first argument something else.
  const first = positionals[0]?.name;
  for (const alias of ['target', 'request', 'route', 'url', 'state', 'text']) {
    if (first && !(first in given) && alias in given && !positionals.some((p) => p.name === alias) && !(alias in (command.flags ?? {}))) {
      // A `text:` is text: quoted where bare it would read as an index or milliseconds ("33"), a point, an id, or a
      // route (a capitalized word such as "Idioma" is a route when bare).
      const v = given[alias];
      given[first] = alias === 'text' && typeof v === 'string' ? (isRoute(v) ? quoteText(v) : asText(v)) : v;
      delete given[alias];
      break;
    }
  }
  for (const p of positionals) {
    if (!(p.name in given)) {
      if (positionals.slice(positionals.indexOf(p) + 1).some((later) => later.name in given)) throw new Error(`${command.name} needs ${p.name}`);
      break;
    }
    const v = given[p.name];
    argv.push(typeof v === 'object' ? JSON.stringify(v) : String(v));
    delete given[p.name];
  }
  // A swipe's end written as a pair or as { x, y } is the point it reads as.
  if (command.name === 'swipe')
    for (const end of ['from', 'to']) {
      const v = given[end] as unknown;
      const pair = Array.isArray(v) ? v : v && typeof v === 'object' && 'x' in v && 'y' in v && Object.keys(v).length === 2 ? [v.x, v.y] : [];
      if (pair.length === 2 && pair.every((n) => typeof n === 'number')) given[end] = pair.join(',');
    }
  for (const [key, v] of Object.entries(given)) {
    const flag = FLAG_NAMES[key] ?? key;
    if (!(flag in (command.flags ?? {}))) throw new Error(`${command.name} has no ${key}${(command.name === 'wait' && WAIT_INSTEAD[key]) || ''}`);
    if (flag === 'in') withinText(v);
    if (v === false || v === undefined || v === null) continue;
    if (v === true) argv.push(`--${flag}`);
    // Only a repeatable flag takes a list as one value each: anywhere else a list is data (a mock's body), sent as JSON.
    else if (Array.isArray(v) && command.flags?.[flag]?.type === 'list')
      // A capitalized word in a list is a route the app has, else a text, as a single target is.
      for (const item of v) argv.push(`--${flag}`, typeof item === 'string' && readsAsText(item, known) ? `"${item}"` : targetArg(item));
    else argv.push(`--${flag}`, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  return argv;
};

const presented = (screen: Screen): Element[] => screen.elements.filter((e) => !e.hidden || e.hidden === 'inert');
const textOf = (e: Element) => e.text ?? e.value ?? e.accessibilityLabel ?? '';
// Letter case aside, as the agent matches a target: a text drawn in capitals (`textTransform`) reads in capitals, and
// the words as the source writes them still find it.
/**
 * What is wrong with `cases.interruptions`, said the way the reference words it; nothing when each is
 * `{ see, do, unless? }` (`see` as an object must not crash with "raw.startsWith is not a function").
 */
export const interruptionsProblem = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  const form = 'each is { "see": "#consent-sheet" (or { "testId": … } / { "text": …, "contains"?: true }), "do": [steps], "unless"?: "words" }';
  if (!Array.isArray(value)) return `cases.interruptions is a list: ${form}`;
  for (const [i, one] of value.entries()) {
    const at = `cases.interruptions[${i}]`;
    if (!one || typeof one !== 'object' || Array.isArray(one)) return `${at} is not an object: ${form}`;
    const { see, do: steps, unless } = one as Record<string, unknown>;
    const target =
      typeof see === 'string' ||
      (!!see &&
        typeof see === 'object' &&
        !Array.isArray(see) &&
        (typeof (see as { testId?: unknown }).testId === 'string' || typeof (see as { text?: unknown }).text === 'string'));
    if (!target)
      return `${at}.see is the target that shows the interruption is up, ${JSON.stringify(see)} is not one: "#consent-sheet", "Not now", { "testId": "consent-sheet" } or { "text": "Not now" }`;
    if (!Array.isArray(steps) || steps.length === 0) return `${at}.do is the list of steps that get past it`;
    if (unless !== undefined && typeof unless !== 'string') return `${at}.unless is words (a pattern) a step names when it is about this interruption`;
  }
  return undefined;
};

/** What a failed `app.see` looked for, as `why` reads it: a step that failed on its own reading of the screen names no target otherwise. */
const soughtBy = (step: Step): Expected | undefined => {
  // What a step looked for, so why can say what is there instead.
  if (!/^app\.(see|press|wait|type)$/.test(step.verb)) return undefined;
  const params =
    step.verb === 'app.type' ? (typeof step.value === 'object' && step.value ? (step.value as Record<string, unknown>) : {}) : targetParams(step.value);
  if (params.absent === true || params.gone === true || params.request !== undefined) return undefined;
  const named = typeof params.target === 'string' ? parseTarget(params.target) : undefined;
  const text = typeof params.text === 'string' ? params.text : named && 'text' in named ? named.text : undefined;
  const testId = typeof params.testId === 'string' ? params.testId : named && 'testId' in named ? named.testId : undefined;
  const sought: Expected = {
    ...(text !== undefined ? { text } : {}),
    ...(testId !== undefined ? { testId } : {}),
    ...(params.contains === true && text !== undefined ? { contains: true } : {}),
  };
  return Object.keys(sought).length ? sought : undefined;
};

// A text as a press target names it and nothing else, whatever it looks like (a number, a route).
const quoteText = (text: string) => (text.includes('"') ? (text.includes("'") ? text : `'${text}'`) : `"${text}"`);
/** A text as a target string: bare where it reads as that text, quoted where bare it would be an index, a point or an id. */
const asText = (text: string): string => {
  const read = parseTarget(text);
  return 'text' in read && read.text === text && read.nth === undefined ? text : quoteText(text);
};
type Before = { commit: number; content?: Content };
const ACTING_STEP = /^app\.(press|type|swipe|back|nav|deeplink|notification)\b/;
// How long an action's frame waits for the app's screen to read differently from before the step.
const EFFECT_WAIT_MS = 1000;
// How long a press is given to make the app render or send a request before it is said to have changed nothing.
const IGNORED_PRESS_MS = 1000;
// How long a swipe waits for its target to be there and take touches, to stop moving, and to come out from under what covers it.
const SWIPE_ABSENT_MS = 5000;
const SWIPE_MOVING_MS = 3000;
const SWIPE_COVERED_MS = 1000;
const METRO_PORT = Number(process.env.RCT_METRO_PORT ?? 8081);
const EFFECT_POLL_MS = 100;
// How often an assert with timeoutMs reads the backend again: each read is a fixture call.
const ASSERT_POLL_MS = 500;
// Reads after an action across which a changed text stood still: then the action changed it, not a ticker.
const STILL_READS = 2;
/** What the app's screen says and where: the route, the layer open, and each element's id, text, value, state and place. */
const contentOf = (screen: Screen): string =>
  `${screen.route ?? ''}|${screen.presenting?.testId ?? (screen.presenting ? 'layer' : '')}|${screen.elements
    .map(
      (e) =>
        `${e.testId ?? ''}:${e.text ?? ''}:${e.value ?? ''}:${e.enabled ? 1 : 0}${e.focused ? 'f' : ''}${e.hidden ?? ''}:${Math.round(e.frame.x)},${Math.round(e.frame.y)}`,
    )
    .join(';')}`;

/** What each control and text on screen says and where it stands, by a name it keeps while its words change: its testID, or its kind, and its turn among those alike. */
const wordsOf = (screen: Screen): Map<string, string> => {
  const turns = new Map<string, number>();
  const words = new Map<string, string>();
  for (const e of screen.elements) {
    if (e.hidden && e.hidden !== 'inert') continue;
    const name = e.testId ?? e.kind;
    const turn = turns.get(name) ?? 0;
    turns.set(name, turn + 1);
    words.set(`${name}[${turn}]`, `${e.text ?? ''}|${e.value ?? ''}|${e.enabled ? 1 : 0}|${Math.round(e.frame.x)},${Math.round(e.frame.y)}`);
  }
  return words;
};
/** The names whose words differ between two reads; undefined when something came or went. */
const reworded = (a: Map<string, string>, b: Map<string, string>): string[] | undefined =>
  a.size === b.size && [...a.keys()].every((k) => b.has(k)) ? [...a].flatMap(([k, words]) => (b.get(k) === words ? [] : [k])) : undefined;
/** A text on screen now that was nowhere on it before, numbers aside (a balance that grows is no news); undefined when there is none. */
const newText = (before: Map<string, string>, now: Screen | undefined): string | undefined => {
  const bare = (text: string) => text.replace(/[\d.,]+/g, '#');
  const said = new Set([...before.values()].map((words) => bare(words.split('|')[0]!)));
  return now?.elements.find((e) => !e.hidden && e.kind === 'text' && e.text && !said.has(bare(e.text)))?.text?.slice(0, 60);
};
// Between two reads that tell what a screen changes on its own (a counter that grows, a carousel) with nobody touching it.
const OWN_CHANGE_MS = 600;

// A native screen transition (a stack push: about 350 ms on iOS, up to 425 ms on Android) moves nothing React renders,
// so it is waited for as a quiet spell after the route arrives.
const ROUTE_SETTLE_MS = 500;
// A pager keeps coasting after the finger lifts.
const SWIPE_SETTLE_MS = 700;
const SETTLE_CAP_MS = 8000;

/** Where each element sits, without what it says: a counter that ticks or a text that fades in place leaves it as it is. */
export const layoutOf = (screen: Screen): string =>
  `${screen.route ?? ''}|${screen.elements
    .map((e) => `${e.testId ?? e.kind}:${Math.round(e.frame.x)},${Math.round(e.frame.y)},${Math.round(e.frame.w)},${Math.round(e.frame.h)}`)
    .join(';')}`;

/**
 * Until the app has not rendered for `quietMs`, or has rendered only in place for as long: every element where it was
 * and nothing loading. A screen that animates a number for ever (a balance counting up) never goes quiet, and would
 * otherwise hold every step that waits on it to the cap.
 */
export const settleOnWallClock = async (d: Pick<Device, 'idle' | 'screen'>, quietMs: number, capMs = SETTLE_CAP_MS): Promise<void> => {
  const until = Date.now() + capMs;
  let layout = await d.screen().then(layoutOf, () => undefined);
  let since = Date.now();
  while (Date.now() < until) {
    const quiet = await d.idle({ quietMs, timeoutMs: Math.max(1, Math.min(quietMs + 200, until - Date.now())) }).catch(() => undefined);
    if (!quiet || quiet.idle) return;
    const screen = await d.screen().catch(() => undefined);
    if (!screen) return;
    const now = layoutOf(screen);
    if (now !== layout || screen.busy) {
      layout = now;
      since = Date.now();
    } else if (Date.now() - since >= quietMs) return;
  }
};

/**
 * Whether a field holds `value`: all of it, exactly, or part of it with `contains`. An empty value is an empty field. A
 * secure field is masked (`•`) on every target, so only its length can match.
 */
const holdsValue = (e: Element, value: string, contains: boolean) => {
  const has = e.value ?? '';
  return contains ? has.includes(value) : has === value;
};
const valueSaid = (e: Element) => (e.value ? JSON.stringify(e.value) : 'nothing');

const says = (e: Element, text: string) => textOf(e).toLowerCase().includes(text.toLowerCase());
// A text matches an element's whole text, case aside, as the agent's own targets do ("Enter your" does not pass
// against "Enter your email"); `contains: true` asks for part of it.
const saysAll = (e: Element, text: string) =>
  [textOf(e), e.accessibilityLabel].some((v) => typeof v === 'string' && v.trim().toLowerCase() === text.trim().toLowerCase());

/**
 * The element `{ testId, text }` names: the first with that testID (or, with `part`, one that holds it) that says the
 * text itself or in something inside it. Rows of a list often share a testID, or the start of one, and the first of
 * them need not be the one meant.
 */
const rowSaying = (elements: Element[], testId: string, text: string, part: boolean): Element | undefined => {
  const parents = new Map(elements.map((e) => [e.i, e.parent]));
  const saying = elements.filter((e) => (part ? says(e, text) : saysAll(e, text) || (e.kind === 'button' && says(e, text))));
  const within = (e: Element, row: Element) => {
    for (let at: number | undefined = e.i; at !== undefined; at = parents.get(at)) if (at === row.i) return true;
    return false;
  };
  return elements.find((row) => (part ? row.testId?.includes(testId) : row.testId === testId) && saying.some((e) => within(e, row)));
};

const MAX_SCROLLS_KEPT = 20;
const MAX_SIGHTINGS_KEPT = 8;

/** What a step that looks for something has seen so far; kept only for the step, reported only when it fails. */
type Trail = { startedMs: number; scrolls: RunScroll[]; scrollsTotal: number; seen: RunSighting[]; found: boolean; last?: string };

const NOT_IN_TREE = 'not in the tree';

/**
 * The top of a tab bar drawn over the page, when the screen has one: equal buttons side by side across the window's
 * bottom. Text has no hit test of its own, and the bar also covers the safe area under its buttons.
 */
const tabBarOver = (screen: Screen, el: Element): number | undefined => {
  const { w, h } = screen.window;
  const inside = (e: Element, of: Set<number>): boolean => of.has(e.i) || (e.parent !== undefined && inside(screen.elements[e.parent]!, of));
  const low = screen.elements.filter((e) => e.i > el.i && e.kind === 'button' && !e.hidden && e.frame.y >= h * 0.8);
  for (const first of low) {
    const row = low.filter((e) => Math.abs(e.frame.y - first.frame.y) <= 4 && Math.abs(e.frame.w - first.frame.w) <= 4);
    if (row.length < 2 || row.reduce((sum, e) => sum + e.frame.w, 0) < w * 0.9) continue;
    return inside(el, new Set(row.map((e) => e.i))) ? undefined : first.frame.y;
  }
  return undefined;
};

const outOfWindow = (screen: Screen, el: Element): boolean => {
  const x = el.frame.x + el.frame.w / 2;
  const y = el.frame.y + el.frame.h / 2;
  return !!el.offscreen || x < 0 || y < 0 || x > screen.window.w || y > screen.window.h;
};

/**
 * Why a listed element is not one a person sees, on a host that draws: something unlisted over it (a header, a native
 * view), under the tab bar, or (`scroll: false`) its middle out of the window. Covered by a control the app lists (a
 * transparent pressable over a card) is not unseen: it stays in plain view, and whether a touch reaches it is the
 * press's question.
 */
const unseenBecause = (screen: Screen, el: Element, here: boolean): string | undefined => {
  if (el.covered && !screen.elements.some((e) => e.i === el.coveredBy)) return 'covered: something is over it';
  const bar = tabBarOver(screen, el);
  if (bar !== undefined && el.frame.y + el.frame.h / 2 >= bar) return 'under the tab bar';
  if (here && outOfWindow(screen, el)) return 'outside the window';
  return undefined;
};

/** Where a found element stands: in the window, outside it, hidden for a reason, covered or inert. */
const stateOf = (found: Element | null, window: { w: number; h: number }, elements: Element[] = []): string => {
  if (!found) return NOT_IN_TREE;
  const top = found.frame.y;
  const bottom = top + found.frame.h;
  const left = found.frame.x;
  const right = left + found.frame.w;
  const facts: string[] = [];
  if (top >= window.h) facts.push('below the window');
  else if (bottom <= 0) facts.push('above the window');
  else if (left >= window.w || right <= 0) facts.push('beside the window');
  else if (found.offscreen) facts.push('outside the window');
  else if (top < 0 || bottom > window.h) facts.push('cut by the window edge');
  if (found.hidden === 'inert') facts.push('inert');
  else if (found.hidden) facts.push(`hidden (${found.hidden})`);
  if (found.covered) facts.push(coverName(elements, found));
  return facts.join(', ') || 'on screen';
};

/**
 * What keeps a typed step's field from taking keys yet, as its slow note says it; undefined once it takes them. A field
 * holding the focus takes them whatever is over it. One drawn under views of its own (a code input behind its digit
 * boxes) reads as inert for good: a host types into it untapped, but a device sends keys only to the focused field, so
 * there it waits, as one on a screen still sliding in does, until it takes a tap or the focus. A covered field waits
 * only while it moves (a screen or sheet still arriving): one covered for good (a pressable drawn over a code input to
 * focus it, the keyboard) is the tap's to reach, and waiting on it only ran out the step's time.
 */
export const fieldHeldBy = (seen: Element | null, at: { native: boolean; moving: boolean }): string | undefined => {
  if (!seen) return 'was never listed';
  if (seen.focused) return undefined;
  if (seen.hidden === 'inert') return seen.kind === 'input' && !at.native ? undefined : 'stayed inert (a view over it takes no touches)';
  if (seen.hidden && seen.kind !== 'input') return `stayed hidden (${seen.hidden})`;
  if (seen.covered && at.moving) return 'stayed covered while it moved (something is over it)';
  return undefined;
};

/**
 * An element the target names that the platform hides (a closed drawer's row, a screen behind another): the agent's
 * `find` passes over it, but it is in the tree, and the step's note says so as `why` does, not "never in the tree".
 */
const hiddenMatch = (screen: Screen, target: Target): Element | null => {
  const testId = 'testId' in target ? target.testId : undefined;
  const text = 'text' in target ? target.text.toLowerCase() : undefined;
  return (
    screen.elements.find(
      (e) =>
        e.hidden !== undefined &&
        e.hidden !== 'inert' &&
        ((testId !== undefined && e.testId === testId) ||
          (text !== undefined && ((e.text ?? '').toLowerCase() === text || (e.accessibilityLabel ?? '').toLowerCase() === text))),
    ) ?? null
  );
};

/** How long a check that an element does not say a text waits for that element, which a new screen draws a moment late. */
const HOLDER_ARRIVES_MS = 1500;

/** How long a press by a part of a text or testID waits for it to arrive before it scrolls to look for it. */
const PART_ARRIVES_MS = 500;

/** How long an optional press waits for a target the app's tree does not hold before calling it absent. */
const OPTIONAL_ABSENT_MS = 1000;
// How long an optional swipe waits for its target: as long as an optional press does.
const OPTIONAL_SWIPE_MS = 3000;
// How long a press that found nothing looks once more before it fails: a control a loaded host draws a moment late.
const LATE_TARGET_MS = 2000;
// How long a press waits for the screen's requests to land first: their answer re-renders the screen, and a tap that
// comes meanwhile can reach a control being replaced and do nothing while the step passes.
const BUSY_PRESS_MS = 1500;

/** Whether the app's tree holds the target in any state: hidden, outside the window, or under something. */
const treeHolds = async (d: Device, target: Target): Promise<boolean> => {
  const screen = await d.screen().catch(() => undefined);
  if (!screen || 'x' in target || 'i' in target) return false;
  return screen.elements.some((e) => ('testId' in target ? e.testId === target.testId : e.text === target.text || e.accessibilityLabel === target.text));
};

const readBytes = (file: string): Buffer | undefined => {
  try {
    return fs.readFileSync(file);
  } catch {
    return undefined;
  }
};
// Between the frame after an action and one more taken to see what moves on the screen by itself.
const SELF_MOTION_MS = 300;

/** The route and the layer over it: a scroll that changes them closed something or left. */
const layerOf = (screen: Screen): string => {
  const layer = screen.presenting;
  // Its index moves when the screen behind it renders again; the native tag stays with the view.
  return `${screen.route ?? ''}|${layer ? (layer.testId ?? `layer${screen.elements[layer.i]?.tag ?? ''}`) : ''}`;
};
/** Whether the layer open on `before`, if any, is still in the tree of `after`: one more opened over it, none closed. */
const layerStands = (before: Screen, after: Screen): boolean => {
  const layer = before.presenting;
  if (!layer) return true;
  const tag = before.elements[layer.i]?.tag;
  return after.elements.some((e) => (layer.testId ? e.testId === layer.testId : tag !== undefined && e.tag === tag));
};
const fingerprint = (screen: Screen): string => JSON.stringify(presented(screen).map((e) => [e.testId, textOf(e), Math.round(e.frame.y)]));

// With a sheet or modal open, how long a missing target may take to arrive before the search scrolls: its content often
// loads after it opens, and a swipe on a sheet can close it.
const LAYER_ARRIVES_MS = 3000;

// Swipes in a row that move nothing before a scroll search gives up: one may land on a control that swallows it.
const UNMOVED_SCROLLS = 2;

/**
 * Where a search swipe starts and ends: a column whose points are on no control (a button, a switch, a field) nor a
 * list that scrolls sideways. A drag that starts on a tile can be taken as a tap on it, and the search then opens
 * the tile's screen instead of scrolling; the middle of the window when every column holds one.
 */
export const clearColumn = (screen: Pick<Screen, 'elements' | 'window'>, from: number, to: number): number => {
  const { w } = screen.window;
  const blocking = screen.elements.filter((e) => !e.hidden && (e.kind === 'button' || e.kind === 'input' || e.kind === 'switch' || e.across));
  const on = (x: number, y: number) =>
    blocking.some((e) => {
      const f = e.across?.frame ?? e.frame;
      return x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h;
    });
  const columns = [0.5, 0.92, 0.08, 0.75, 0.25].map((p) => Math.round(w * p));
  return columns.find((x) => !on(x, from) && !on(x, to)) ?? columns.find((x) => !on(x, from)) ?? columns[0]!;
};

// A button this much of the window is the backdrop of a sheet: letting go of a drag on it closes the sheet.
const BACKDROP_SHARE = 0.4;

/**
 * Where a search pushes a page up: from low in the window, and with a sheet or modal open from a point within what
 * stands on its backdrop, never on the backdrop itself. Undefined when there is no such point: the sheet is left as is.
 */
export const searchSwipe = (screen: Pick<Screen, 'elements' | 'window' | 'presenting'>): { x: number; from: number; to: number } | undefined => {
  const { w, h } = screen.window;
  const at = (share: number, elements = screen.elements) => {
    const from = Math.round(h * share);
    const to = Math.round(h * Math.max(share - 0.45, 0.05));
    return { x: clearColumn({ elements, window: screen.window }, from, to), from, to };
  };
  const shown = screen.elements.filter((e) => !e.hidden);
  const backdrop = screen.presenting ? shown.findLastIndex((e) => e.kind === 'button' && e.frame.w * e.frame.h >= w * h * BACKDROP_SHARE) : -1;
  if (backdrop < 0) return at(0.75);
  const onSheet = shown.slice(backdrop + 1).map((e) => e.frame);
  const left = Math.min(...onSheet.map((f) => f.x));
  const right = Math.max(...onSheet.map((f) => f.x + f.w));
  const top = Math.min(...onSheet.map((f) => f.y));
  const bottom = Math.max(...onSheet.map((f) => f.y + f.h));
  // The backdrop is under every column, so it would leave none clear.
  const others = screen.elements.filter((e) => e !== shown[backdrop]);
  return [0.75, 0.8, 0.85, 0.9, 0.7, 0.65, 0.6]
    .map((share) => at(share, others))
    .find(({ x, from }) => x >= left && x <= right && from >= top && from <= bottom);
};

/** Whether a swipe moved the page: an element listed on both screens stands elsewhere, or none of them stayed. */
const scrolled = (before: Screen, after: Screen): boolean => {
  const key = (e: Element) => `${e.testId ?? ''}|${textOf(e)}|${e.kind}`;
  const was = new Map(presented(before).map((e) => [key(e), Math.round(e.frame.y)]));
  let shared = 0;
  for (const e of presented(after)) {
    const y = was.get(key(e));
    if (y === undefined) continue;
    shared += 1;
    if (Math.abs(y - Math.round(e.frame.y)) > 1) return true;
  }
  return shared === 0 && was.size > 0;
};

const edgesOf = (screen: Screen): RunEdges => {
  const shown = presented(screen);
  const name = (e: Element) => `${e.testId ? `#${e.testId}` : textOf(e).slice(0, 40) || e.kind} @y=${Math.round(e.frame.y)}`;
  return { count: shown.length, ...(shown.length ? { first: name(shown[0]!), last: name(shown[shown.length - 1]!) } : {}) };
};

/** What a failed `see` says on top of what is missing: whether the target was ever in the tree, and where it was last. */
const sightingNote = (trail: Trail | undefined): string => {
  if (!trail) return '';
  const scrolls = trail.scrollsTotal ? `, after ${trail.scrollsTotal} scroll${trail.scrollsTotal === 1 ? '' : 's'}` : '';
  if (!trail.found) return ` (never in the tree${scrolls})`;
  const finally_ = trail.seen[trail.seen.length - 1]?.state;
  return ` (found, ${trail.last}${finally_ === NOT_IN_TREE ? ', then gone' : ''}${scrolls})`;
};

/**
 * `METHOD /path` as its method and route; a bare path is any method's. A whole line written as one regular expression
 * (`^GET .+/cards$`) is its method and a regex of the path: the `^` belongs to the line, not to the method. Several
 * methods are an alternation, `^(PUT|POST) .+/pin` or `(?:PUT|POST) /pin`, answered as `PUT|POST`.
 */
export const splitRoute = (wanted: string): [method: string, route: string] => {
  const parts = /^(\^?)([A-Za-z]+|\*|\((?:\?:)?[A-Za-z]+(?:\|[A-Za-z]+)*\))\s+(\S.*)$/.exec(wanted.trim());
  if (!parts) return ['*', wanted.trim()];
  const [, anchored, method, route] = parts;
  return [method!.replace(/^\((?:\?:)?|\)$/g, '').toUpperCase(), anchored && !route!.startsWith('^') ? `^${route}` : route!];
};

/**
 * Whether a request's query holds every parameter a route's `?a=1&b=*` names, in any order and among others; `*`
 * stands for any value, or any text inside one. A route with an empty query (`/orders/?`) asks nothing of it.
 */
export const queryHolds = (url: string, query: string): boolean => {
  const got = new URLSearchParams(url.includes('?') ? url.slice(url.indexOf('?') + 1).split('#')[0] : '');
  // The query holds the parts named, whatever else it has: a `**` for the rest (`?**scope=me`, `?a=1&**`) asks nothing
  // more. Inside a value `*` stands for any text (`window=7d*`).
  const wanted = [...new URLSearchParams(query)].map(([name, value]) => [name.replace(/^\*+/, ''), value] as const).filter(([name]) => name !== '');
  const glob = (value: string) =>
    new RegExp(
      `^${value
        .split(/\*+/)
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*')}$`,
    );
  return wanted.every(([name, value]) =>
    value === '*' || value === '**'
      ? got.has(name)
      : value.includes('*')
        ? got.getAll(name).some((v) => glob(value).test(v))
        : got.getAll(name).includes(value),
  );
};

const requestMatches = (event: RequestRecord, wanted: string, status?: number): boolean => {
  if (event.status === undefined) return false;
  const [method, written] = splitRoute(wanted);
  // A regular expression keeps its `?` as a quantifier; any other route may end in the query it expects.
  const cut = written.startsWith('^') ? -1 : written.indexOf('?');
  const route = cut < 0 ? written : written.slice(0, cut);
  let pathname = event.url;
  try {
    pathname = new URL(event.url).pathname;
  } catch {
    pathname = event.url.split('?')[0]!;
  }
  if (method !== '*' && !method.split('|').includes(event.method.toUpperCase())) return false;
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  const normalizedRoute = route.replace(/\/+$/, '') || '/';
  if (!pathMatches(normalizedPath, normalizedRoute)) return false;
  if (cut >= 0 && !queryHolds(event.url, written.slice(cut + 1))) return false;
  return status === undefined ? true : event.status === status;
};

const urlPath = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0]!;
  }
};

/** The requests the app made that share the most words with a route no request matched, as `METHOD /path`. */
export const closestRequests = (wanted: string, made: RequestRecord[], max = 3): string[] => {
  const [, route] = splitRoute(wanted);
  const words = route
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((w) => w.length > 1);
  const best = new Map<string, number>();
  for (const e of made) {
    const key = `${e.method.toUpperCase()} ${urlPath(e.url)}`;
    const score = words.filter((w) => key.toLowerCase().includes(w)).length;
    if (score > (best.get(key) ?? 0)) best.set(key, score);
  }
  return [...best]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([key]) => key);
};

/** A request pattern with each lone `*` made `**`, which reaches into subpaths; undefined when that changes nothing. */
export const subpathsGlob = (wanted: string): string | undefined => {
  const [, written] = splitRoute(wanted);
  if (written.startsWith('^')) return undefined;
  const [route = '', query] = written.split(/\?(.*)/s);
  if (!/(^|[^*])\*(?!\*)/.test(route)) return undefined;
  const whole = wanted.trim();
  return `${whole.slice(0, whole.length - written.length)}${route.replace(/(^|[^*])\*(?!\*)/g, '$1**')}${query === undefined ? '' : `?${query}`}`;
};

/**
 * A request's path against what a step names, as its end: `*` stands for one path segment or part of one, `**` for
 * any number of them, and a route that starts with `^` is a regular expression, as `app.mock` reads it.
 */
export const pathMatches = (path: string, route: string): boolean => {
  if (route.startsWith('^')) return new RegExp(route).test(path);
  if (!route.includes('*')) return path.endsWith(route);
  const pattern = route
    .split(/(\*\*|\*)/)
    .map((part) => (part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`${pattern}$`).test(path);
};

/**
 * Gives each step that ran the screen the app was on when it ended: the last one reached before the next step acted
 * (`actedAt`, a trace mark per step, absent for a step that only looked). A look keeps the screen it found.
 */
export const stepRoutes = (ran: StepReport[], actedAt: (number | undefined)[], reached: { seq: number; route: string }[]): void => {
  let bound = Number.POSITIVE_INFINITY;
  const bounds: number[] = [];
  for (let i = ran.length - 1; i >= 0; i--) {
    bounds[i] = bound;
    if (actedAt[i] !== undefined) bound = actedAt[i]!;
  }
  let current: string | undefined;
  let next = 0;
  for (const [i, step] of ran.entries()) {
    while (next < reached.length && reached[next]!.seq <= bounds[i]!) current = reached[next++]!.route;
    if (current && step.status !== 'skipped') step.route = current;
  }
};

const aboutOf = (c: Case): { about?: CaseReport['about'] } => {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const about = Object.fromEntries(
    Object.entries({
      description: text(c.meta.description),
      why: text(c.meta.why),
      given: text(c.meta.given),
      ticket: text(c.meta.ticket),
      expected: c.expected,
    }).filter(([, v]) => v !== undefined),
  );
  return Object.keys(about).length ? { about } : {};
};

// How long a request wait that ran out gives an app still busy with the action before it to go quiet and send.
const REQUEST_GRACE_MS = 3000;
// Steps that look at the app rather than act on it: a request they wait for was caused by the action before them.
const LOOKING = new Set(['see', 'wait', 'event', 'requests', 'events', 'dump']);
/** Steps whose effect reaches the screen through the platform, a render or more after they return. */
const ACTING = /^app\.(press|type|swipe|back|nav|deeplink|notification)$/;
// The buttons and the words of a prompt to save a password, in the languages a test device is usually in.
const NOT_NOW = /^(not now|ahora no|nicht jetzt|plus tard|agora não|non ora)$/i;
const PASSWORD = /password|contraseña|passwort|mot de passe|senha/i;

const BUILT_IN = ['press', 'type', 'swipe', 'see', 'requests', 'wait', 'nav', 'call', 'run', 'events', 'event', 'relaunch', 'dump'];

/** A step's value as named parameters: a bare target (`"#save"`, or an index written as a number) is `target`. */
// `timeout`, the command flag's spelling, is the step's `timeoutMs` too: read as nothing, it left a check on its defaults
// (3 s, and up to 12 s while the app is busy) whatever it said.
const targetParams = (value: StepValue): Record<string, unknown> => {
  if (typeof value === 'string' || typeof value === 'number') return { target: String(value) };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const { timeout, ...rest } = value as Record<string, unknown>;
  const read = typeof timeout === 'number' && rest.timeoutMs === undefined ? { ...rest, timeoutMs: timeout } : (value as Record<string, unknown>);
  // `testId: "#save"`, as a target is written: the # is the sign for a testID, not part of it.
  return typeof read.testId === 'string' && /^#./.test(read.testId) ? { ...read, testId: read.testId.slice(1) } : read;
};

// Every key `app.see` reads (`app.event` hands its own to it): one it does not read was a check that passed whatever
// the app showed (`disabled: true` passed, and so did `disabled: false`).
const SEE_KEYS = [
  'target',
  'testId',
  'text',
  'contains',
  'within',
  'nth',
  'route',
  'layer',
  'absent',
  'scroll',
  'timeoutMs',
  'timeout',
  'request',
  'status',
  'answered',
  'event',
  'props',
  'properties',
  'sdk',
  'browser',
  'value',
  'enabled',
  'above',
  'below',
];
const ORDER_KEYS = ['above', 'below'] as const;
// Read only with `event`: on their own they check nothing (`props: { disabled: true }` passed whatever the control was).
const EVENT_ONLY_KEYS = ['props', 'properties', 'sdk'];
const EVENT_KEYS = ['name', 'props', 'properties', 'sdk', 'absent', 'timeoutMs', 'timeout'];
// An `app.wait` for part of a text (`contains`) reads what `app.see` reads of a target, and `gone`.
const WAIT_SEE_KEYS = ['target', 'what', 'testId', 'text', 'contains', 'within', 'nth', 'scroll', 'timeoutMs', 'timeout', 'enabled', 'value', 'gone'];
const STATE_KEYS = /^(enabled|disabled|checked|selected|focused|editable|visible|hidden)$/;

/** What `app.see` or `app.event` would not read in a step's value; undefined when it reads every key. */
export const lookProblem = (verb: 'app.see' | 'app.event' | 'app.wait', value: StepValue): string | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const known = verb === 'app.see' ? SEE_KEYS : verb === 'app.wait' ? WAIT_SEE_KEYS : EVENT_KEYS;
  const keys = Object.keys(value);
  const unknown = keys.filter((k) => !known.includes(k));
  const stateHint =
    '`enabled: false` checks a control is there and disabled, `enabled: true` that it is enabled; `app.wait: { target, enabled: true }` waits until it is';
  if (unknown.length === 0) {
    const v = value as Record<string, unknown>;
    if (verb === 'app.see' && 'enabled' in v && typeof v.target !== 'string' && v.testId === undefined)
      return 'app.see enabled checks one control: name it with target or testId (app.see: { testId: submit, enabled: false })';
    const order = ORDER_KEYS.filter((k) => k in v);
    if (order.length) {
      const bad = order.find((k) => typeof v[k] !== 'string' || !(v[k] as string).trim());
      if (bad) return `app.see ${bad} is the other element, "#testId" or the text it shows, not ${JSON.stringify(v[bad])}`;
      if (typeof v.target !== 'string' && v.testId === undefined && v.text === undefined)
        return `app.see ${order[0]} compares two elements: name the first with target, testId or text (app.see: { text: "Newest", ${order[0]}: "Oldest" })`;
      if (v.absent === true) return `app.see ${order[0]} needs both elements on screen, so it does not go with absent: check the order the other way round`;
    }
    const loose = verb === 'app.see' && !('event' in value) ? keys.filter((k) => EVENT_ONLY_KEYS.includes(k)) : [];
    if (!loose.length) return undefined;
    const props = v.props ?? v.properties;
    const state =
      props && typeof props === 'object' && Object.keys(props).some((k) => STATE_KEYS.test(k)) ? `; a control's state is not a prop here: ${stateHint}` : '';
    return `app.see ${loose.join(', ')} check${loose.length === 1 ? 's' : ''} an analytics event's properties and needs event (app.see: { event, props }); without it nothing is checked${state}`;
  }
  const state = unknown.some((k) => STATE_KEYS.test(k)) ? `; ${verb === 'app.see' ? stateHint : `it checks no state: ${stateHint}`}` : '';
  return `${verb} has no ${unknown.join(', ')} (it takes ${known.join(', ')})${state}`;
};

/** How long after the app attached `app.call` waits for it to register a command it does not have yet: an app registers them as it starts. */
const REGISTRATION_MS = 5000;

// The agent's own `stores` answers the names of the stores the app observes, unless it is given one to read. An app
// may register its own `stores`, so a case that expects fields from it is never refused before it runs.
const STORES_NAMES = 'stores without params: { name } answers only the names of the stores the app observes ({ stores: [...] })';
const storesHow = 'read one with params: { name: <store> }, which the app makes readable with qa.observe(<name>, store) from lynkeus-agent';

/**
 * Numbers at `x` and `y`, a point in window points as the protocol's Target has it, as the string a point target is
 * written as (`"370,437"`, whole points); undefined for anything else.
 */
const pointString = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { x, y } = value as Record<string, unknown>;
  const at = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  return at(x) && at(y) ? `${Math.round(x)},${Math.round(y)}` : undefined;
};

/** A request as a dump or a failure lists it, with what the answer said when it failed: the reason is in the body, not in the status. */
const requestLine = (r: Omit<RequestRecord, 'id' | 'startedAt'>): string => {
  const said = (r.status ?? 0) >= 400 && !r.mocked ? bodySays(r.response?.body) : undefined;
  return `${r.status ?? '…'} ${r.method} ${r.url}${said ? `, said ${JSON.stringify(said)}` : ''}${r.mocked ? ' (mocked)' : r.patched ? ' (patched)' : ''}`;
};

/** An `app.mock` or `app.swipe` without its `optional`, which the runner reads and the command does not take. */
const withoutOptional = (value: StepValue): StepValue => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as Record<string, unknown>).optional !== 'boolean') return value;
  const { optional: _, ...rest } = value as Record<string, unknown>;
  return rest as StepValue;
};

const PRESS_NEEDS_TARGET = 'app.press needs a target: "#testId", a text, or "x,y" for a point, or an object with target, testId, text, or x and y';

/** Whether a press step, its target hoisted, names something to press, as the run reads it. */
const pressNames = (value: StepValue): boolean => {
  const asked = targetParams(value);
  return typeof asked.target === 'string' || !!asked.testId || typeof asked.text === 'string';
};

// What a target written as an object may hold to be read as the step's own keys (`target: { text: "Pay" }`).
const HOISTED = ['text', 'testId', 'contains', 'nth', 'within'];

/** The other elements a step names (`within`, `above`, `below`), written as an object of one key, as the string they stand for. */
const otherTargets = (v: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...v };
  for (const k of ['within', 'above', 'below']) {
    const given = v[k];
    if (!given || typeof given !== 'object' || Array.isArray(given) || Object.keys(given).length !== 1) continue;
    const { testId, text } = given as Record<string, unknown>;
    if (typeof testId === 'string') out[k] = `#${testId.replace(/^#/, '')}`;
    else if (typeof text === 'string') out[k] = quoteText(text);
  }
  return out;
};

/**
 * A target written as an object (`target: { text: "Pay" }`, as a check elsewhere names it) read as what it says: its
 * keys become the step's own (`text: "Pay"`), the forms press, see and wait take. `app.type` and `app.swipe`, whose own
 * keys mean other things, get the string it stands for (`target: '"Pay"'`, `target: "#pay"`). Anything else is left
 * as it is, for {@link objectTargetProblem} to refuse. A press at a point written as the protocol writes one
 * (`{ x: 370, y: 437 }`, on the step or as its `target`) is the point's string, `target: "370,437"`.
 */
export const hoistTarget = (name: string, value: StepValue): StepValue => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const v = otherTargets(value as Record<string, unknown>);
  if (name === 'press') {
    const point = pointString(v);
    if (point && v.target === undefined && v.testId === undefined && v.text === undefined) {
      const { x: _x, y: _y, ...rest } = v;
      return { ...rest, target: point } as StepValue;
    }
    const pointed = pointString(v.target);
    if (pointed && Object.keys(v.target as object).length === 2) return { ...v, target: pointed } as StepValue;
  }
  const key = ['target', 'what'].find((k) => v[k] !== null && typeof v[k] === 'object' && !Array.isArray(v[k]));
  if (!key) return v as StepValue;
  const given = v[key] as Record<string, unknown>;
  const named = typeof given.text === 'string' || typeof given.testId === 'string';
  if (!named || !Object.keys(given).every((k) => HOISTED.includes(k))) return value;
  const { [key]: _, ...rest } = v;
  if (name === 'type' || name === 'swipe') {
    if (given.contains !== undefined) return value;
    const { text, testId, ...scope } = given;
    return { ...scope, ...rest, target: typeof testId === 'string' ? `#${testId}` : quoteText(String(text)) } as StepValue;
  }
  return { ...given, ...rest } as StepValue;
};

/**
 * An `app.wait` for part of a text or testID (`contains: true`), or for an element and what it says (`testId` with
 * `text`), as `app.see` takes them, which the agent's own wait has not: waited for by that check. A whole `text` or
 * `testId` alone is the agent's wait, as before.
 */
export const waitsLikeSee = (value: StepValue): boolean => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const both = v.text !== undefined && (v.testId !== undefined || v.target !== undefined || v.what !== undefined);
  // The agent's wait takes the match nearest `within`, wherever it is: one named by its testID is a place to look in.
  const inside = typeof v.within === 'string' && 'testId' in parseTarget(v.within) && !isRoute(String(v.what ?? v.target ?? '#'));
  return v.request === undefined && v.anyOf === undefined && (v.contains === true || both || inside);
};

/** What `app.dump` would not read. */
const dumpProblem = (value: StepValue): string | undefined => {
  if (value === null || value === undefined || value === true || value === '') return undefined;
  if (typeof value !== 'object' || Array.isArray(value))
    return `app.dump takes no value, or { points: true }, { all: true }, { verbose: true } (not ${JSON.stringify(value)})`;
  const off = Object.keys(value).filter((k) => !['points', 'verbose', 'all'].includes(k));
  return off.length
    ? `app.dump has no ${off.join(', ')} (it takes points: true, each element's center as @x,y, all: true, what is hidden too, and verbose: true, a long listing whole)`
    : undefined;
};

/**
 * A target written as an object (`target: { text: "Pay" }`): the step would look for that object's text, `{"text":"Pay"}`,
 * on screen. Said with the string it means.
 */
export const objectTargetProblem = (verb: string, value: StepValue): string | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const key = ['target', 'what'].find((k) => v[k] !== null && typeof v[k] === 'object');
  if (!key) return undefined;
  const given = v[key] as Record<string, unknown>;
  const meant =
    typeof given.testId === 'string' ? `"#${given.testId}"` : typeof given.text === 'string' ? JSON.stringify(given.text) : '"#testId" or the text it shows';
  return `${verb} ${key} is a string, not an object (${JSON.stringify(given)}): write ${key}: ${meant}`;
};

/** What is wrong with an `assert` as written. A value a reference stands for is only known at run time. */
const assertProblem = (value: StepValue): string | undefined => {
  if (typeof value === 'string' && value.includes('{{')) return undefined;
  const params = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  if (!matcherOf(params) || typeof params.path !== 'string') {
    const given = Object.keys(params).filter((k) => k !== 'path' && k !== 'timeoutMs');
    return `assert needs a path and a matcher: equals, includes (or contains), gte, lte, near, matches, present or absent${given.length ? ` (it has ${given.join(', ')})` : ''}`;
  }
  const { timeoutMs } = params;
  const later = typeof timeoutMs === 'string' && timeoutMs.includes('{{');
  if (timeoutMs !== undefined && !later && (typeof timeoutMs !== 'number' || timeoutMs < 0))
    return `assert's timeoutMs is milliseconds to keep reading the backend until the value holds, not ${JSON.stringify(timeoutMs)}`;
  return undefined;
};

const unknownStep = (step: Step, config: CasesConfig): string | undefined => {
  if (config.macros?.[step.verb]) return undefined;
  if (step.verb === 'assert') return assertProblem(step.value);
  if (!step.verb.startsWith('app.')) return undefined;
  const name = step.verb.slice(4);
  const targeted = ['press', 'wait', 'see', 'type', 'swipe'].includes(name);
  const value = targeted ? hoistTarget(name, step.value) : name === 'mock' ? withoutOptional(step.value) : step.value;
  const objectTarget = targeted ? objectTargetProblem(step.verb, value) : undefined;
  if (objectTarget) return objectTarget;
  if (name === 'see' || name === 'event') return lookProblem(step.verb as 'app.see' | 'app.event', value);
  const left = name === 'wait' && value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).gone : undefined;
  if (left !== undefined && typeof left !== 'boolean')
    return `app.wait gone is true or false, not ${JSON.stringify(left)}: name what leaves with target (app.wait: { target: ${typeof left === 'string' ? JSON.stringify(left) : '"#sheet"'}, gone: true })`;
  if (name === 'wait' && waitsLikeSee(value)) return lookProblem('app.wait', value);
  if (name === 'wait' && anyOfLooks(value)) return anyOfProblem(value);
  if (name === 'dump') return dumpProblem(value);
  if (name === 'press' && !pressNames(value)) return PRESS_NEEDS_TARGET;
  if (name === 'swipe' && value && typeof value === 'object' && !Array.isArray(value) && value.optional === true && !pressNames(value))
    return 'app.swipe optional needs a target: the swipe is skipped when that target is not on screen';
  if (name === 'gallery') {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
    if (v ? !v.uri && v.cancel !== true : typeof value !== 'string' || !value) return GALLERY_NEEDS;
  }
  // `app.wait` hands its keys to the `wait` command as written (all but the request form): checked like any command's.
  const waits = name === 'wait' && !(value && typeof value === 'object' && 'request' in value);
  if (BUILT_IN.includes(name) && !waits) return undefined;
  const command = find(name) ?? find(`os ${name}`);
  if (!command) return `${step.verb} is not a step: Lynkeus has no command ${name}, and the project declares no macro for it`;
  try {
    const argv = argvFor(command, name === 'swipe' ? withoutOptional(value) : value);
    // Parsed as the run parses it: a dry run refuses what the run would (`app.back: true`). A reference is only
    // known at run time.
    if (!JSON.stringify(value ?? null).includes('{{')) parseFor(command, argv.slice(command.name.split(' ').length));
  } catch (error) {
    return (error as Error).message;
  }
  return undefined;
};

const CONDITION = /^(device|host|headless|fastsim|ios|android|(fastsim|headless|platform):(ios|android)|has:\S+)$/;

/** What is wrong with an `on` condition, nested ones joined with `&`; undefined when every part is one Lynkeus knows. */
export const conditionProblem = (on: string): string | undefined => {
  const bad = on
    .split('&')
    .map((c) => c.trim().replace(/^!/, ''))
    .find((c) => !CONDITION.test(c));
  return bad === undefined
    ? undefined
    : `on: ${bad} is no condition: device, host, headless, fastsim, ios, android (a Simulator, emulator or phone), fastsim:<platform>, headless:<platform>, platform:<platform> (any of them), has:<command>, each turned around by !`;
};

/**
 * What a run would refuse in a macro's steps, found before it runs: a block without `on`, an unknown condition, an
 * entry that is not one step, blocks inside blocks included, and the same through the macros it calls.
 */
const macroProblem = (verb: string, config: CasesConfig, within: string[] = []): string | undefined => {
  const body = config.macros?.[verb];
  if (!body || within.includes(verb)) return undefined;
  const visit = (item: unknown, where: string): string | undefined => {
    const entry = item as Record<string, unknown> | null;
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && 'do' in entry) {
      if (!('on' in entry || 'when' in entry || 'unless' in entry)) return `${where} has \`do\` without \`on\`, \`when\` or \`unless\``;
      const bad = 'on' in entry ? conditionProblem(String(entry.on)) : undefined;
      if (bad) return `${where}: ${bad}`;
      for (const [j, inner] of (Array.isArray(entry.do) ? entry.do : [entry.do]).entries()) {
        const problem = visit(inner, `${where}.do[${j}]`);
        if (problem) return problem;
      }
      return undefined;
    }
    try {
      const step = stepOf(item, where);
      return macroProblem(step.verb, config, [...within, verb]) ?? (config.macros?.[step.verb] ? undefined : unknownStep(step, config));
    } catch (error) {
      return (error as Error).message;
    }
  };
  for (const [i, item] of body.entries()) {
    const problem = visit(item, `${verb}[${i}]`);
    if (problem) return problem;
  }
  return undefined;
};

const listStep = (step: Step, config: CasesConfig, within: string[]): string[] => {
  const macro = config.macros?.[step.verb];
  const problem = macro ? (within.includes(step.verb) ? `${step.verb} calls itself` : undefined) : unknownStep(step, config);
  const head = `${step.on ? `[on ${step.on}] ` : ''}${label(step)}${problem ? `  ✗ ${problem}` : ''}`;
  if (!macro || problem) return [head];
  const given = step.value && typeof step.value === 'object' && !Array.isArray(step.value) ? (step.value as Record<string, unknown>) : { value: step.value };
  const lines = [head];
  for (const raw of macro) {
    const entry = raw as Record<string, unknown>;
    const block = entry && typeof entry === 'object' && 'do' in entry;
    const when = block
      ? (['on', 'when', 'unless'] as const).filter((k) => k in entry).map((k) => `${k} ${(Array.isArray(entry[k]) ? entry[k] : [entry[k]]).join(', ')}`)
      : [];
    for (const inner of block ? (Array.isArray(entry.do) ? entry.do : [entry.do]) : [entry]) {
      let sub: Step;
      try {
        sub = stepOf(inner, `a step of ${step.verb}`);
      } catch (error) {
        lines.push(`  ↳ ✗ ${(error as Error).message}`);
        continue;
      }
      const [first = '', ...rest] = listStep({ ...sub, value: fillParams(sub.value, given) as StepValue }, config, [...within, step.verb]);
      lines.push(`  ↳ ${when.length ? `[${when.join('; ')}] ` : ''}${first}`, ...rest.map((l) => `    ${l}`));
    }
  }
  return lines;
};

/**
 * A case's steps as a dry run lists them: numbered as a run counts them, each macro opened into the steps it stands for
 * (its `{{param.*}}` filled with what the case passed), each `on`, `when` or `unless` named, and what cannot run marked ✗.
 */
export const expandSteps = (c: Pick<Case, 'setup' | 'steps' | 'teardown'>, config: CasesConfig): string[] => {
  let n = 0;
  const part = (name: string, list: Step[], numbered: boolean) =>
    list.length
      ? [
          `  ${name}:`,
          ...list.flatMap((step) => {
            const [first = '', ...rest] = listStep(step, config, []);
            const mark = numbered ? `${++n}.` : '-';
            return [`    ${mark} ${first}`, ...rest.map((l) => `    ${' '.repeat(mark.length + 1)}${l}`)];
          }),
        ]
      : [];
  return [...part('setup', c.setup, true), ...part('steps', c.steps, true), ...part('teardown', c.teardown, false)];
};

// Names a `{{name.path}}` reads that no step creates: Lynkeus's own.
// Details no two users share, by the names backends give them.
const OWN_DETAIL = /^(e-?mail|phone|phone_?number|user_?name|handle)$/i;

// Looks at a field that stands still, 50 ms apart or more, before the control around it is pressed.
const INERT_STILL_LOOKS = 6;

/** Whether a field sits inside a control a touch reaches. */
const pressableAround = async (d: Device, field: Element): Promise<boolean> => {
  const all = (await d.screen().catch(() => undefined))?.elements ?? [];
  const at = new Map(all.map((e) => [e.i, e]));
  let holder = at.get(field.i);
  while (holder?.parent !== undefined) {
    holder = at.get(holder.parent);
    if (holder?.kind === 'button' && holder.enabled && !holder.hidden) return true;
  }
  return false;
};

// How many requests an agent keeps at least before it drops the oldest (`KEEP` in lynkeus-agent's requests.ts, less a
// few that landed between two reads of the log).
const MOST_REQUESTS_KEPT = 150;

const BUILT_IN_REFS = new Set(['random', 'env', 'todo', 'param']);

/**
 * The aliases a case reads (`{{u.user_id}}`, and `user: u` where `cases.refs` takes it) that no step of it creates with
 * `as:`. A macro that creates one under a name its caller passes is not followed: a case that calls one is not judged.
 */
const aliasProblems = (c: Pick<Case, 'setup' | 'steps' | 'teardown'>, config: CasesConfig): string[] => {
  const all = [...c.setup, ...c.steps, ...c.teardown];
  const made = new Set<string>();
  const visit = (value: unknown, found: (key: string, v: unknown) => void) => {
    if (Array.isArray(value)) for (const v of value) visit(v, found);
    else if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) {
        found(k, v);
        visit(v, found);
      }
  };
  for (const step of all) visit(step.value, (k, v) => typeof v === 'string' && k === 'as' && made.add(v));
  const macroMakes = Object.values(config.macros ?? {}).some((body) => JSON.stringify(body).includes('"as":'));
  if (macroMakes && all.some((step) => config.macros?.[step.verb])) return [];
  const problems: string[] = [];
  const said = new Set<string>();
  const say = (name: string, how: string) => {
    if (made.has(name) || said.has(name)) return;
    said.add(name);
    problems.push(`${how} reads alias '${name}', which no step creates: add \`as: ${name}\` to the step that creates it`);
  };
  const refs = Object.keys(config.refs ?? {});
  for (const step of all) {
    const text = JSON.stringify(step.value ?? null);
    for (const m of text.matchAll(/\{\{\s*([\w-]+)\.[\w.*-]+\s*\}\}/g)) if (!BUILT_IN_REFS.has(m[1]!)) say(m[1]!, `${label(step)}`);
    const fixtureStep = !step.verb.startsWith('app.') && !config.macros?.[step.verb] && step.verb !== 'exec';
    if (!fixtureStep || !step.value || typeof step.value !== 'object' || Array.isArray(step.value)) continue;
    for (const param of refs) {
      const named = (step.value as Record<string, unknown>)[param];
      if (typeof named === 'string' && !named.includes('{{')) say(named.split('.')[0]!, `${step.verb} ${param}: ${named}`);
    }
  }
  return problems;
};

/**
 * What a case has that no run of it could get past, found before any host starts: a step Lynkeus has not, a key a
 * step does not read, a condition it does not know, an alias no step creates. One line per problem, each with where.
 */
export const shapeProblems = (c: Pick<Case, 'setup' | 'steps' | 'teardown'> & Partial<Pick<Case, 'meta'>>, config: CasesConfig): string[] => {
  const problems = [knownBugProblem(c.meta ?? {}), configKeyProblem(c.meta ?? {})].filter((p) => p !== undefined);
  const sections = [
    ['setup', c.setup],
    ['steps', c.steps],
    ['teardown', c.teardown],
  ] as const;
  let n = 0;
  for (const [section, list] of sections)
    for (const step of list) {
      const at = section === 'teardown' ? `teardown ${label(step)}` : `step ${++n} ${label(step)}`;
      const problem = (step.on ? conditionProblem(step.on) : undefined) ?? macroProblem(step.verb, config) ?? unknownStep(step, config);
      if (problem) problems.push(`${at}: ${problem}`);
    }
  return [...problems, ...aliasProblems(c, config)];
};

/**
 * The fixtures a case names that the project's server did not list. A macro's
 * own steps are the project's to keep right; these are the ones written in the case.
 */
export const missingFixtures = (c: Case, config: CasesConfig, known: string[]): string[] => {
  const names = [...c.setup, ...c.steps].flatMap((step) => {
    if (step.verb.startsWith('app.') || config.macros?.[step.verb] || step.verb === 'exec') return [];
    return [step.verb === 'assert' ? (config.inspect ?? 'inspect') : step.verb];
  });
  return [...new Set(names)].filter((name) => !known.includes(name));
};

/** What the app or its host answers to a method it does not have; the name is what it lacks. */
export const lacking = (message: string): string | undefined =>
  /Unknown method (\S+)|^this host has no (language switch)/.exec(message)?.slice(1).find(Boolean);

// What Lynkeus's own agent and hosts answer: a host without one is a limit of the host. Any other name is the app's.
const LYNKEUS_COMMANDS = new Set(
  'analytics biometrics clock events exit heap keychain logs memory nativeHttp nativeMocks nativeValues netmock netpatch networkBodies profile record screenshot socketmock still stores traceContext'.split(
    ' ',
  ),
);

const unregisteredCommand = async (device: Device, name: string, answered: string): Promise<string> => {
  const now = await device.command('ping').then(
    (pong) => (pong as { commands?: string[] } | null)?.commands,
    () => undefined,
  );
  const registered = now ?? device.server?.hello?.commands ?? [];
  const release = /Unknown method \S+ (\(.+\))$/.exec(answered)?.[1];
  return `the app registered no command ${name}; registered: ${registered.join(', ') || 'none'}. Fix the name, or relaunch an app that loaded before the command was added${release ? ` ${release}` : ''}`;
};

/** A step this host cannot do for a reason of its own (no window to scroll out of), said as `this host has no <missing> (<why>)`. */
class HostLacks extends Error {
  constructor(
    readonly missing: string,
    readonly why: string,
  ) {
    super(`this host has no ${missing} (${why})`);
  }
}

/** A press whose control was still disabled when its wait ran out: an optional press skips rather than fails. */
class StayedDisabled extends Error {
  constructor(
    named: string,
    readonly seconds: string,
  ) {
    super(
      `${named} stayed disabled for ${seconds} s: a touch on it does nothing, and nothing would be pressed. Do first what enables it, or give the step a longer timeoutMs (to check that it is off: app.see with enabled: false)`,
    );
  }
}

// A request is read from the app at the end of the step after the one that sent it when it leaves at the very
// end of a step (a GET the app sends as an action finishes): its trace, carrying the step it left in, says where
// it belongs. Each request without a trace in its own step moves to the step whose trace served the same method
// and path at the same moment.
export const fileRequestsByTrace = (steps: StepReport[], spans: Map<string, { index: number; startedMs: number }>) => {
  const started = new Map([...spans.values()].map((v) => [v.index, v.startedMs]));
  const pathOf = (u: unknown) => {
    try {
      return new URL(String(u)).pathname;
    } catch {
      return String(u ?? '').split('?')[0]!;
    }
  };
  const roots = steps.flatMap((st, index) =>
    (st.backend ?? [])
      .filter((sp) => sp.depth === 0)
      .map((sp) => ({
        index,
        method: String(sp.attributes?.['http.method'] ?? sp.attributes?.['http.request.method'] ?? '').toUpperCase(),
        path: pathOf(sp.attributes?.['http.target'] ?? sp.attributes?.['url.path'] ?? ''),
        at: (started.get(index) ?? 0) + sp.at,
      })),
  );
  if (!roots.length) return;
  steps.forEach((st, index) => {
    const keep: RequestRecord[] = [];
    for (const q of st.requests ?? []) {
      const method = String(q.method).toUpperCase(),
        path = pathOf(q.url);
      const same = roots.filter((r) => r.method === method && r.path === path);
      const here = same.some((r) => r.index === index);
      const near = same
        .filter((r) => typeof q.startedAt === 'number' && Math.abs(r.at - q.startedAt) < 1500)
        .sort((a, b) => Math.abs(a.at - q.startedAt!) - Math.abs(b.at - q.startedAt!))[0];
      if (here || !near || near.index === index || !steps[near.index]) keep.push(q);
      else steps[near.index]!.requests = [...(steps[near.index]!.requests ?? []), q].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
    }
    if (st.requests) st.requests = keep.length ? keep : undefined;
    if (st.requests === undefined) delete st.requests;
  });
};

/** Why a case failed when it ended with another app in front of its app: this case, not the ones after it. */
export const leftOutside = (opened: string | undefined): string =>
  `this case left the app in the background${opened ? `: a press opened ${opened}` : ' (another app or a system screen is in front)'}; the next case brings it back to the front before it starts`;

/** The Android permission prompt that sent the app to the background, from the device's focused window; undefined on anything else. */
const inFront = async (d: Device | undefined): Promise<{ prompt?: string; window?: string }> => {
  if (!d || d.opened || d.server.hello?.platform !== 'android') return {};
  const info = await Promise.resolve()
    .then(() => d.resolved())
    .catch(() => undefined);
  return info && info.platform === 'android' && info.id !== 'headless' ? androidInFront(info.id) : {};
};

/** What a case that failed under a system permission prompt says: what was in front, and how a run answers it before it comes. */
export const promptNote = (prompt: string): string =>
  prompt === 'inactive'
    ? 'the app is inactive under a prompt the OS draws (a permission request, most often): grant it before the run, `os permissions grant <service>` (camera, photos, location… on the iOS Simulator; the notifications prompt there is answered once on the Simulator and kept until the app is erased), or have the app skip asking in a QA build'
    : `an Android permission prompt (${prompt}) is in front of the app, so it went to the background: grant the permission before the run, \`os permissions grant notifications\` (or camera, location, photos, contacts, microphone, calendar, or a full android.permission.X; os_permissions over MCP); a grant lasts until the app is reinstalled or its data cleared`;

// Said once per process: the advice is the same for every case.
let saidNoFfmpeg = false;

export const runCase = async (c: Case, options: RunOptions): Promise<CaseReport> => {
  const { base, config } = options;
  const log = options.log ?? (() => undefined);
  let routesKnown: Set<string> | undefined;
  const isKnownRoute = (route: string): boolean => {
    if (!routesKnown) {
      routesKnown = new Set(screens.observed(lynkeusDir(base.root)).keys());
      try {
        for (const r of Object.keys(base.graph()?.screens ?? {})) routesKnown.add(r);
      } catch {
        // No route graph: only the routes observed so far count.
      }
    }
    return routesKnown.has(route) || routeLog.some((r) => r.route === route);
  };
  // The route on screen, and the navigators above it, are the app's own names, whatever the route map calls them.
  const learnRoutes = async (d: Device): Promise<void> => {
    const shown = await d.screen().catch(() => undefined);
    isKnownRoute('');
    for (const r of [shown?.route, ...(shown?.path ?? [])]) if (r) routesKnown!.add(r);
  };
  const scope: Scope = structuredClone(options.prepared?.scope ?? {});
  seeded(scope, c.id, options.seed);
  const ran = new Set<string>(options.prepared?.ran ?? []);
  const latest: Record<string, unknown> = structuredClone(options.prepared?.latest ?? {});
  const started = Date.now();
  const steps: StepReport[] = [];
  const warnings: string[] = [];
  const dumps: Dump[] = [];
  // The app's last request when the last `app.dump` printed: the next lists the ones after it.
  let dumpedRequest: number | undefined;
  // Said once per case: a press on part of a label inside a macro every step calls would say it at each call.
  const warn = (line: string) => {
    if (warnings.includes(line)) return;
    warnings.push(line);
    log(`  ⚠ ${line}`);
  };
  // A host's film: a host started again for a relaunch is a new process, so the film so far is finished first (kept as
  // video.<n>.mp4) and a new one begins in video.mp4. `from` is the first step the film in video.mp4 holds; each part
  // holds the steps from `from` to before `to`. At the case's end the parts are joined into one film where ffmpeg can.
  type Part = { file: string; from: number; to: number };
  const hostFilm: { file?: string; on: boolean; from?: number; parts: Part[]; start?: () => Promise<boolean> } = { on: false, parts: [] };
  let mark: number | undefined;
  // Where the trace stood as the last action began: a screen it led to that closes itself (a success screen) can
  // come and go while that step's frame settles or a wait for a request runs, and a wait for it still counts it.
  // Waits and looks change nothing, so they keep the mark of the action before them.
  let actedFrom: number | undefined;
  // The screen as a swipe step found it, read once for all that compare with it.
  let swipeScreen: Screen | undefined;
  // A route wait passes on a screen reached since the last action, even one the app has already left (a screen that
  // opens and bounces back). Until the next action, each step checks it is still there, and says once when it is not.
  // Read off the trace since the action before the wait, so a check costs no look at the screen: once at the next step,
  // and once more before the next action (or at the case's end).
  let waitedRoute: { route: string; at: number; since?: number; checked: boolean } | undefined;
  // The route the last wait passed on when the app had already left it: a check of it then says so.
  let routeLeft: string | undefined;
  // With routes asked for, where the trace stood as each step first acted, by its place among the steps run: the
  // screens reached before the next one acted are where that step left the app. Read off marks the steps take anyway.
  const actedAt: (number | undefined)[] = [];
  // The screens the case went through, gathered as it goes: a relaunch starts the app's trace over, and a long case
  // pushes its first screens out of it. `seq` keeps growing across both.
  const routeLog: { seq: number; route: string }[] = [];
  const routeTrace: { cursor?: number; offset: number; app?: number } = { offset: 0 };
  // A process started again counts its trace from 1: told by a new attach, or a count behind the one read.
  const restarted = (last: number, d: Device) => routeTrace.cursor !== undefined && (last < routeTrace.cursor || d.attachedAt !== routeTrace.app);
  const harvest = (t: { last: number; events: TraceEvent[] }, d: Device): void => {
    if (routeTrace.cursor === undefined) return;
    if (restarted(t.last, d)) {
      routeTrace.offset += routeTrace.cursor + 1;
      routeTrace.cursor = 0;
      routeTrace.app = d.attachedAt;
    }
    for (const e of t.events) {
      if (e.seq <= routeTrace.cursor) continue;
      if (e.kind === 'route' && e.route) routeLog.push({ seq: e.seq + routeTrace.offset, route: e.route });
      routeTrace.cursor = e.seq;
    }
  };
  const gather = async (): Promise<void> => {
    if (routeTrace.cursor === undefined) return;
    await device()
      .then(async (d) => {
        const t = await d.trace(routeTrace.cursor);
        harvest(restarted(t.last, d) ? await d.trace(0) : t, d);
      })
      .catch(() => undefined);
  };
  // A screen a check read counts too: an app may not say its first route again after a relaunch. It was read after the
  // last action, whose mark the trace may not have been read past yet: placed at that mark, it was taken as reached
  // before the action and given to the step before.
  const onRoute = (route: string | undefined): void => {
    if (!route || routeTrace.cursor === undefined || routeLog.at(-1)?.route === route) return;
    const marks = actedAt.slice(0, stepAt + 1).filter((at): at is number => at !== undefined);
    const read = routeTrace.cursor + routeTrace.offset;
    routeLog.push({ seq: marks.length ? Math.max(read, ...marks) + 0.5 : read, route });
  };
  let stepAt = -1;
  // `bytes`: the picture as taken, kept before a report copy replaces the file (a PNG encoded again as AVIF).
  let lastFrame: { file: string; shape?: string; bytes?: Buffer } | undefined;
  // The app numbers its requests as they start. A step that looks for one counts only those started after the
  // action before it began: an earlier screen's request to the same path would otherwise pass for the one the
  // action caused. `app.requests` marks by hand, and holds until a step has looked for a request.
  let requestsAfter: number | undefined;
  let markedByHand = false;
  let why: string | undefined;
  // The target an optional press just skipped as absent, in this step and in the one before it.
  let absentNow: string | undefined;
  let absentBefore: string | undefined;
  // Every target an optional press looked for, as the agent's own error names it: a wait for one that timed out explains no failure.
  const optionalTargets: string[] = [];
  let pushes: string[] = [];
  // The last action that left the screen as it was (a swipe on something that does not scroll): the failure after it
  // is most often its doing, whatever the requests say.
  let noEffect: { n: number; step: string } | undefined;
  // What a step's target was still short of when the step's own wait for it ran out (`stayed inert`), for its slow note.
  let slowBecause: string | undefined;
  // The last press, while no other action followed it: a route wait after it that times out asks whether it did anything.
  let lastPress:
    | { value: StepValue; n: number; from?: number; requestFrom?: number; commit?: number; shown?: Map<string, string>; retried?: boolean }
    | undefined;
  let pressShown: Map<string, string> | undefined;
  // Whether the app opened a sheet or modal by itself during the last scroll search: the target may be arriving in it.
  let layerOpened = false;
  // The screen a scroll search began on, when a swipe of it closed a sheet or left the route.
  let searchClosed: { screen: Screen; now: Screen } | undefined;
  let sought: Expected | undefined;
  // The same, whether or not the step gave its own reasons.
  let wanted: Expected | undefined;
  const recorded: RunEvent[] = [];
  let buffer: AppEvent[] = [];
  // A host that records what each SDK was handed (fastsim, the headless host) already has every event. Asking the
  // app for its own list as well turns on the app's tracking debug, which may draw on the screen (a counter in
  // every frame of the film).
  let sdkRecorded = false;
  // Read, never emptied: a case may be asserting on the buffer.
  const collect = async (index: number) => {
    if (!options.events || sdkRecorded) return;
    const d = await base.device().catch(() => undefined);
    if (!d?.server.connected || away || unreachable(d.server)) return;
    const now = normalizeEvents(await d.command('events').catch(() => []));
    const route = (await d.screen().catch(() => undefined))?.route;
    const provider = config.appEvents?.provider;
    for (const e of newSince(buffer, now)) recorded.push({ ...e, step: index, route, ...(provider ? { provider } : {}) });
    buffer = now;
  };

  const device = () => base.device();
  // The current step's phases; a macro's steps add to the step that runs it.
  let phases: Partial<Record<StepPhase, number>> = {};
  const timed = async <T>(phase: StepPhase, work: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      return await work();
    } finally {
      phases[phase] = (phases[phase] ?? 0) + Date.now() - started;
    }
  };
  // A phone's app in the background is suspended: its socket may stay open, but nothing answers, so every call to it
  // waits out its whole timeout (20 s). An app away that long meets its screen lock when it comes back.
  let away = false;
  // The case put the app in the background on a host, which keeps its connection (away is a device's).
  let backgrounded = false;
  let mocksSet = false;
  // The mock commands the case ran, to give a new process the same rules: a relaunch would otherwise drop them and
  // send the app to the real backend. `matchedBefore` are rules the app had asked for before it.
  let caseMocks: string[][] = [];
  const matchedBefore = new Set<string>();
  const ruleKey = (r: { method?: string; path?: string }) => `${r.method ?? '*'} ${r.path}`;
  type NetList = {
    rules?: { method?: string; path?: string; hits?: number; times?: number }[];
    holds?: { method?: string; path?: string; hits?: number; times?: number }[];
    patches?: { method?: string; path?: string; hits?: number; times?: number; patched?: number; unchanged?: string }[];
    held?: HeldRequest[];
    sockets?: SocketRule[];
  };
  // The case's rules as the app lists them, its patches (`app.mock` with `patch`, kept by the agent) among them.
  const listMocks = async (d: Device | undefined): Promise<NetList | undefined> => {
    const [listed, patches, sockets] = await Promise.all([
      d?.command('netmock', { action: 'list' }).catch(() => undefined) as Promise<NetList | undefined>,
      caseMocks.some((argv) => argv.includes('--patch') || argv.includes('--remove'))
        ? (d?.command('netpatch', { action: 'list' }).catch(() => undefined) as Promise<NetList | undefined>)
        : undefined,
      caseMocks.some((argv) => argv.includes('--socket'))
        ? (d?.command('socketmock', { action: 'list' }).catch(() => undefined) as Promise<NetList | undefined>)
        : undefined,
    ]);
    return listed || patches || sockets ? { ...listed, patches: patches?.patches, sockets: sockets?.sockets } : undefined;
  };
  // Rules a macro sets for whichever case needs them (`optional: true`): one the app never asks for is no warning.
  const optionalRules = new Set<string>();
  const socketKey = (socket: string | undefined, message: string | undefined) => `socket ${socket} ${message ?? ''}`;
  // Told the routes the case mocks, the agent counts the messages a WebSocket brings about the same data.
  const watchPushes = async (d: Device, argv: string[]): Promise<void> => {
    if (['--socket', '--clear', '--list', '--release'].some((flag) => argv.includes(flag)) || !d.server.hello?.commands?.includes('socketmock')) return;
    const word = routeWord(argv[argv.indexOf('mock') + 1] ?? '');
    if (word) await d.command('socketmock', { action: 'watch', words: [word] }).catch(() => undefined);
  };
  const writesOverMocks = async (d: Device | undefined): Promise<string[]> => {
    if (mockedFrom === undefined || !d?.server.connected || unreachable(d.server)) return [];
    const routes = caseMocks
      .filter((argv) => !['--socket', '--clear', '--list', '--release', '--hold'].some((flag) => argv.includes(flag)))
      .map((argv) => argv[argv.indexOf('mock') + 1] ?? '');
    const sent = await d.requests(mockedFrom).then(
      (r) => r.requests,
      () => [],
    );
    return [...describeWrites(routes, sent), ...describePatchedErrors(sent)];
  };
  const pushesOverMocks = async (d: Device | undefined): Promise<string[]> => {
    if (!mocksSet || !d?.server.connected || !d.server.hello?.commands?.includes('socketmock')) return [];
    const got = (await d.command('socketmock', { action: 'list' }).catch(() => undefined)) as { named?: Parameters<typeof describePushes>[0] } | undefined;
    return describePushes(got?.named ?? []);
  };
  // How the app's native HTTP clients answer, for the case's mocks to answer in their shape (an agent that knows them).
  const speaksNativeHttp = (d: Device | undefined) => !!d?.server.hello?.commands?.includes('nativeHttp');
  const sendShapes = async (): Promise<void> => {
    if (!config.nativeHttp) return;
    const d = await device().catch(() => undefined);
    if (speaksNativeHttp(d)) await d!.command('nativeHttp', { shapes: config.nativeHttp }).catch(() => undefined);
  };
  // A mock that matched a native client whose answer has no shape failed the app's call: the step that ran fails too.
  const unshapedMock = async (): Promise<void> => {
    if (!mocksSet) return;
    const d = await device().catch(() => undefined);
    if (!speaksNativeHttp(d)) return;
    const got = (await d!.command('nativeHttp', { take: true }).catch(() => undefined)) as { unshaped?: { said: string }[] } | undefined;
    if (got?.unshaped?.length) throw new Error(got.unshaped[0]!.said);
  };
  // Requests the app stopped waiting for while a hold kept them, by id: none of them went to the network.
  const givenUp = new Set<number>();
  const noteGivenUp = async (): Promise<void> => {
    if (!caseMocks.some((argv) => argv.includes('--hold') && !argv.includes('--socket'))) return;
    const d = await device().catch(() => undefined);
    const [listed, sent] = await Promise.all([listMocks(d), d?.requests().catch(() => undefined)]);
    for (const r of givenUpWhileHeld(listed?.held ?? [], sent?.requests ?? [])) {
      if (givenUp.has(r.id)) continue;
      givenUp.add(r.id);
      warn(describeGivenUp(r));
    }
  };
  const noteAnswered = async (): Promise<void> => {
    if (!caseMocks.length) return;
    await noteGivenUp();
    const d = await device().catch(() => undefined);
    const listed = await listMocks(d);
    for (const r of [...(listed?.rules ?? []), ...(listed?.holds ?? []), ...(listed?.patches ?? [])]) if (r.hits) matchedBefore.add(ruleKey(r));
    for (const r of listed?.sockets ?? []) if (r.hits) matchedBefore.add(socketRuleName(r));
  };
  // The app's last request when the case set its first mock: what it asked for after that is what the mocks were for.
  let mockedFrom: number | undefined;
  // The same for each rule: a request the app sent before a rule was set is no miss of the rule's path.
  const ruleSetAt = new Map<string, RuleSetAt>();
  // A route with `*` reaches the host as a regular expression: said back as the case wrote it.
  const writtenAs = new Map<string, string>();
  const lastRequest = async (d: Device): Promise<number> => Math.max(0, ...(await d.requests()).requests.map((r) => r.id));
  const markRequests = async (d: Device, byHand = false): Promise<void> => {
    if (markedByHand && !byHand) return;
    requestsAfter = await lastRequest(d);
    markedByHand = byHand;
  };
  const requestsSinceMark = async (): Promise<RequestRecord[]> => {
    const d = await device();
    const { requests } = await d.requests(requestsAfter);
    // An app started again numbers its requests from 1.
    if (requests.length === 0 && requestsAfter && (await lastRequest(d)) < requestsAfter) requestsAfter = 0;
    return requests;
  };
  /**
   * Why a request step found none: a match answered before the requests it counts from (the action before it, or
   * `app.requests`), or, when no request the app made matches at all, the closest ones it did make.
   */
  const missedRequest = async (wanted: string, status?: number): Promise<string> => {
    const d = await device().catch(() => undefined);
    const all = d ? (await d.requests().catch(() => ({ requests: [] as RequestRecord[] }))).requests : [];
    const answered = (e: RequestRecord) => requestMatches(e, wanted, status) && (status !== undefined || String(e.status).startsWith('2'));
    const before = all.filter((e) => requestsAfter !== undefined && e.id <= requestsAfter && answered(e)).at(-1);
    if (before)
      return `; ${before.method} ${urlPath(before.url)} answered ${before.status} before ${markedByHand ? 'the mark' : 'the action before this step began'}, and a request step counts only requests started after that (an \`app.requests: mark\` step earlier counts from there)`;
    if (all.some((e) => requestMatches(e, wanted))) return '';
    // Sent and not answered yet: the app made it, so it is never said that none matches.
    const pending = all.filter((e) => e.status === undefined && requestMatches({ ...e, status: 0 }, wanted)).at(-1);
    if (pending)
      return `; ${pending.method} ${urlPath(pending.url)} was sent ${Math.max(0, Date.now() - pending.startedAt)} ms before the wait ended and had no answer yet: the backend or a loaded machine is slow (give the step a longer timeoutMs, or run fewer jobs)`;
    // `*` stays inside one segment; a request under the path (`/loans/12`) needs `**`. Said first, so an answer
    // cut short still says it.
    const deeper = subpathsGlob(wanted);
    const under = deeper ? all.find((e) => requestMatches(e, deeper)) : undefined;
    const fix = under ? `; \`*\` stays in one path segment: ${deeper} matches ${under.method} ${urlPath(under.url)}` : '';
    const close = closestRequests(wanted, all);
    return close.length ? `${fix}; no request the app made matches it, the closest: ${close.join(', ')}` : '; the app has made no request';
  };
  // What `app.event` looks through besides the app's own `events`: the SDK calls already taken from the app, and,
  // for an SDK written in JavaScript, the requests the case sent (from the id it began at).
  let told: (AppEvent & { sdk: string })[] = [];
  let eventsFrom: number | undefined;
  const sdkAnswer = async (d: Device, take: boolean): Promise<(AppEvent & { sdk: string })[]> => {
    if (!d.server.hello?.commands?.includes('analytics')) return [];
    const raw = (await d.command('analytics', take ? { take: true } : {}).catch(() => [])) as {
      sdk?: string;
      name?: string;
      properties?: Record<string, unknown>;
    }[];
    return (Array.isArray(raw) ? raw : []).flatMap((e) =>
      e?.name ? [{ sdk: String(e.sdk ?? 'unknown'), name: String(e.name), ...(e.properties ? { props: e.properties } : {}) }] : [],
    );
  };
  const appEvents = async (d: Device): Promise<(AppEvent & { sdk?: string })[]> => {
    const listed = normalizeEvents(await d.command('events').catch(() => []));
    const pending = await sdkAnswer(d, false);
    const made =
      eventsFrom === undefined
        ? []
        : await d.requests(eventsFrom).then(
            (r) => r.requests,
            () => [],
          );
    const traffic = trafficEvents(made).map((e) => ({ sdk: e.provider, name: e.name, ...(e.props ? { props: e.props } : {}) }));
    return [...listed, ...told, ...pending, ...traffic];
  };
  const cli = async (argv: string[], waited = false) => {
    const outcome = await execute(argv, waited ? { ...base, waited } : base);
    if (outcome.error || outcome.code !== 0) {
      why = outcome.why;
      throw new Error(outcome.error || outcome.text || `${argv.join(' ')} failed`);
    }
    return outcome;
  };

  /** The `field` of the alias whose own detail a step passes under that detail's name (`phone: "{{a.phone}}"`), when it is one alone. */
  const selected = (written: StepValue | undefined, field: string): unknown => {
    if (!written || typeof written !== 'object' || Array.isArray(written)) return undefined;
    const ids = Object.entries(written).flatMap(([param, text]) => {
      const [, alias, part] = (typeof text === 'string' && /^\{\{\s*([\w-]+)\.(?:[\w.-]+\.)?([\w-]+)\s*\}\}$/.exec(text)) || [];
      const id = alias && part === param && Object.hasOwn(scope, alias) ? dig(scope[alias], field) : undefined;
      return id === undefined ? [] : [id];
    });
    return new Set(ids).size === 1 ? ids[0] : undefined;
  };

  /**
   * A step's params with `cases.refs` resolved: `user: u` becomes `user_id` of what `as: u` kept, and a step that names
   * no user gets the latest one, said in `implied` so the fixture server can tell it from one the step named.
   * `user: false` (or null) sends none. `written` is the step before its templates were filled: `username:
   * "{{a.username}}"` names the user `as: a` kept, so that one is implied and not the latest. A step that only `reads`
   * and gives a detail that is one user's own says who it is about by itself: an id sent with it would win over it on
   * the server, and answer for the user before, or for one deleted since.
   */
  const withRefs = (params: Record<string, unknown>, written?: StepValue, reads = false): { params: Record<string, unknown>; implied: string[] } => {
    const out = { ...params };
    const implied: string[] = [];
    // `user: u` with no ref for `user` is the `user_id` that `u` kept, as with one: sent as the text "u", a server that
    // ignores it acts on whoever it picks. Only where `u` has that very id, as a text may equal an alias.
    for (const [param, alias] of Object.entries(params)) {
      if (typeof alias !== 'string' || Object.hasOwn(config.refs ?? {}, param)) continue;
      const ids = [`${param}_id`, `${param}Id`];
      // `user: p.user`: the part of what `as: p` kept that holds the user, or the id itself (`user: p.user_id`).
      const [head = '', ...inner] = Object.hasOwn(scope, alias) || !/^[\w-]+(\.[\w-]+)+$/.test(alias) ? [alias] : alias.split('.');
      if (!Object.hasOwn(scope, head)) continue;
      const held: unknown = inner.length ? dig(scope[head], inner.join('.')) : scope[head];
      const id = held && typeof held === 'object' ? ids.find((key) => Object.hasOwn(held, key)) : ids.find((key) => held !== undefined && key === inner.at(-1));
      if (inner.length && !id) {
        const holds = held && typeof held === 'object' ? ` (it holds ${Object.keys(held).slice(0, 8).join(', ')})` : '';
        // Sent as the text it is, the server may act on whoever it picks.
        if (held && typeof held === 'object') throw new Error(`${param}: ${alias} has no ${ids[0]}${holds}`);
        if (held === undefined) warn(`${param}: ${alias} was sent as that text: \`${head}\` kept no ${inner.join('.')}`);
      }
      if (!id) continue;
      delete out[param];
      out[id] = held && typeof held === 'object' ? (held as Record<string, unknown>)[id] : held;
    }
    const itself = reads && Object.entries(params).some(([param, v]) => OWN_DETAIL.test(param) && (typeof v === 'string' || typeof v === 'number') && v !== '');
    for (const [param, field] of Object.entries(config.refs ?? {})) {
      const named = param in out;
      const alias = out[param];
      delete out[param];
      if (typeof alias === 'string') {
        // `user: p.user`: the part of what `as: p` kept that holds the user, as `{{p.user.user_id}}` would read it.
        const [head = '', ...path] = alias.split('.');
        const known = alias in scope || (path.length > 0 && head in scope);
        if (!known) throw new Error(`no alias '${alias}'${path.length ? ` (nor '${head}')` : ''}: add \`as: ${head}\` to the step that creates it`);
        const held = alias in scope ? scope[alias] : dig(scope[head], path.join('.'));
        // What it names may be the id itself (`user: p.user_id`).
        const found = dig(held, field) ?? (path.length && (typeof held === 'string' || typeof held === 'number') ? held : undefined);
        if (found === undefined)
          throw new Error(
            `alias '${alias}' has no ${field}${held && typeof held === 'object' ? ` (it holds ${Object.keys(held).slice(0, 8).join(', ')})` : ''}`,
          );
        out[field] = found;
      } else if (named && (alias === false || alias === null)) continue;
      else if (!itself && !(field in out) && latest[field] !== undefined) {
        out[field] = selected(written, field) ?? latest[field];
        implied.push(field);
      }
    }
    return { params: out, implied };
  };

  const fixture = async (name: string, value: StepValue, written?: StepValue): Promise<void> => {
    if (!options.fixtures)
      throw new Error(
        config.fixtures
          ? `${name} is a fixture, and what runs these steps started no fixtures server (cases.fixtures) for them`
          : `${name} is not a step Lynkeus has, and the project declares no fixtures (cases.fixtures in lynkeus.config.json)`,
      );
    const given = value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
    const as = typeof given.as === 'string' ? given.as : undefined;
    delete given.as;
    const sent = withRefs(given, written, name === (config.inspect ?? 'inspect'));
    const answer = await options.fixtures.call(name, sent.params, c.id, sent.implied, warn);
    if (as) scope[as] = answer;
    for (const field of Object.values(config.refs ?? {})) if (answer[field] !== undefined) latest[field] = answer[field];
  };

  // What the backend answered, until a step that can change it.
  const inspected = new Map<string, Record<string, unknown>>();

  const assert = async (value: StepValue, written?: StepValue): Promise<void> => {
    const problem = assertProblem(value);
    if (problem) throw new Error(problem);
    const params = value as Record<string, unknown> & { path: string };
    const matcher = matcherOf(params)!;
    if (!options.fixtures) throw new Error('assert reads the backend through fixtures, and the project declares none');
    const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : 0;
    const rest = Object.fromEntries(
      Object.entries(params).filter(([k]) => k !== 'path' && k !== 'timeoutMs' && !(k in matcher) && !(k === 'contains' && 'includes' in matcher)),
    );
    // `section` is the part of the answer the path reads: a server that works its answer out part by part
    // need only do that part. Asserts in a row on the same section read one answer.
    const sent = withRefs({ ...rest, section: params.path.split('.')[0] }, written, true);
    const ask = sent.params;
    const key = JSON.stringify(ask);
    let answered: unknown;
    const read = async (fresh: boolean) => {
      let answer = fresh ? undefined : inspected.get(key);
      if (!answer) {
        answer = await options.fixtures!.call(config.inspect ?? 'inspect', ask, c.id, sent.implied);
        inspected.set(key, answer);
      }
      answered = answer;
      return dig(answer, params.path);
    };
    // A backend that settles a moment after the screen says so (a credit a job books): read again until it holds.
    const until = Date.now() + timeoutMs;
    let got = await read(false);
    let reads = 1;
    while (!matches(got, matcher) && Date.now() < until) {
      await new Promise((resolve) => wallTimer(resolve, Math.min(ASSERT_POLL_MS, Math.max(0, until - Date.now()))));
      got = await read(true);
      reads += 1;
    }
    if (!matches(got, matcher))
      throw new Error(
        `${params.path} is ${JSON.stringify(got)}${got === undefined ? pathHint(answered, params.path) : ''}${timeoutMs ? ` (read ${reads} times in ${timeoutMs} ms)` : ''}`,
      );
  };

  const targetIn = (params: Record<string, unknown>): Target | undefined => {
    const given = typeof params.target === 'string' ? params.target : params.testId ? `#${String(params.testId)}` : undefined;
    // `contains` looks inside texts: "60" with it is a text (a chip reading +$60), never the element at index 60.
    const raw = given !== undefined && params.contains === true && /^\d+$/.test(given.trim()) ? quoteText(given.trim()) : given;
    withinText(params.within);
    return raw === undefined ? undefined : scopedTarget(raw, { in: params.within, nth: params.nth });
  };

  let trail: Trail | undefined;
  const startTrail = (): Trail => (trail = { startedMs: Date.now(), scrolls: [], scrollsTotal: 0, seen: [], found: false });
  // A positive see passes on a covered element (it is in view); what covers it is said once, for the press after it.
  const saidCovered = new Set<string>();
  const coveredSeen = (target: unknown, el: Element, elements: Element[]) => {
    const key = `${JSON.stringify(target)}|${el.coveredBy ?? ''}`;
    if (saidCovered.has(key)) return;
    saidCovered.add(key);
    const t = target as { testId?: string; text?: string };
    const named = t.testId ? `#${t.testId}` : t.text !== undefined ? JSON.stringify(t.text) : JSON.stringify(target);
    warn(`${named} is seen but ${coverName(elements, el)}: a press on it reaches that instead`);
  };
  const note = (found: Element | null, window: { w: number; h: number }, elements: Element[] = []) => {
    if (!trail) return;
    const state = stateOf(found, window, elements);
    if (state !== NOT_IN_TREE) {
      trail.found = true;
      trail.last = state;
    }
    if (trail.seen[trail.seen.length - 1]?.state === state) return;
    if (trail.seen.length === MAX_SIGHTINGS_KEPT) trail.seen.shift();
    trail.seen.push({ atMs: Date.now() - trail.startedMs, scrolls: trail.scrollsTotal, state });
  };

  /**
   * `contains: true`: the element whose own text holds the target's, ignoring case, where a target otherwise matches
   * a whole text. Inside `within`'s element when it names one; `nth` counts among those that hold it.
   */
  const containing = async (screen: Screen, target: Extract<Target, { text: string }>): Promise<Element[]> => {
    const d = await device();
    const scope = target.within ? ((await d.server.call('find', target.within)) as Element | null) : undefined;
    if (scope === null) return [];
    const inside = (e: Element) => {
      if (!scope) return true;
      for (let at: number | undefined = e.i; at !== undefined; at = screen.elements[at]?.parent) if (at === scope.i) return true;
      return false;
    };
    const all = presented(screen).filter((e) => inside(e) && says(e, target.text));
    return target.nth === undefined ? all : all.slice(target.nth, target.nth + 1);
  };

  // `contains: true` on a text matches text only; a part of a testID asked as a text is pointed to the form that finds it.
  const testIdHint = (elements: Element[], part: string): string => {
    const ids = [...new Set(elements.flatMap((e) => (e.testId?.toLowerCase().includes(part.toLowerCase()) ? [`#${e.testId}`] : [])))].slice(0, 3);
    return ids.length
      ? `; a text matches text only, and ${ids.join(', ')} hold${ids.length === 1 ? 's' : ''} it in a testID: \`{ testId: ${JSON.stringify(part)}, contains: true }\` finds an element by part of its testID`
      : '';
  };

  /**
   * What `within` holds a check to. A press takes the match nearest it, climbing out of it to find one; a check that did
   * would pass on a text anywhere on screen. A testID is a place: the match is that element or inside it. A text names a
   * row by what it says, so a control is still the nearest to it, and only a text on its own has to be inside.
   */
  const scopeOf = async (screen: Screen, within: unknown, textAlone: boolean): Promise<{ named: string; holds?: (e: Element) => boolean } | undefined> => {
    if (typeof within !== 'string') return undefined;
    const target = parseTarget(within);
    if (!('testId' in target) && !textAlone) return undefined;
    const scope = (await (await device()).server.call('find', target)) as Element | null;
    const named = 'testId' in target ? `#${target.testId}` : JSON.stringify('text' in target ? target.text : within);
    if (!scope) return { named };
    const holds = (e: Element) => {
      for (let at: number | undefined = e.i; at !== undefined; at = screen.elements[at]?.parent) if (at === scope.i) return true;
      return false;
    };
    return { named, holds };
  };

  /** `above` and `below`: whether `el` stands over or under the other element, both seen; what is wrong, or nothing. */
  const outOfOrder = async (
    d: Device,
    el: Element,
    elements: Element[],
    unseen: (e: Element) => string | undefined,
    params: Record<string, unknown>,
  ): Promise<string | undefined> => {
    const name = (e: Element) => (e.testId ? `#${e.testId}` : JSON.stringify(textOf(e)));
    const span = (e: Element) => `y ${Math.round(e.frame.y)} to ${Math.round(e.frame.y + e.frame.h)}`;
    for (const side of ORDER_KEYS) {
      if (typeof params[side] !== 'string') continue;
      const parsed = parseTarget(params[side]);
      // A price or a count is a text here, never the point or the index it would be elsewhere.
      const target: Target = 'testId' in parsed || 'text' in parsed ? parsed : { text: params[side] };
      const answered = (await d.server.call('find', target)) as Element | null;
      const other = answered && (elements.find((e) => (answered.tag !== undefined ? e.tag === answered.tag : e.i === answered.i)) ?? answered);
      const hidden = other ? ((other.hidden && other.hidden !== 'inert' ? other.hidden : undefined) ?? unseen(other)) : undefined;
      if (!other || hidden)
        return `not on screen: ${JSON.stringify(target)}${hidden ? ` (${hidden})` : ''}, which ${name(el)} should be ${side}: both have to be in view`;
      const [upper, lower] = side === 'above' ? [el, other] : [other, el];
      if (upper.frame.y + upper.frame.h > lower.frame.y + 1) return `${name(el)} (${span(el)}) is not ${side} ${name(other)} (${span(other)})`;
    }
    return undefined;
  };

  /** Every condition a `see` names, read off one screen and the trace since the mark; what is missing, or nothing. */
  // The testIDs several elements carry that a check was warned about: once a case.
  const saidShared = new Set<string>();
  // `app.wait: Home.Main` waits for a route; `app.see: Home.Main` looks for that text.
  const routeHint = (text: string): string =>
    isRoute(text) && (text.includes('.') || isKnownRoute(text)) ? `; app.see reads a bare word as a text: a route is app.see: { route: ${routeOf(text)} }` : '';

  const seen = async (params: Record<string, unknown>): Promise<string | undefined> => {
    const d = await device();
    const screen = await d.screen();
    onRoute(screen.route);
    const presentedNow = presented(screen);
    const scope = await scopeOf(screen, params.within, params.target === undefined && params.testId === undefined);
    if (scope && !scope.holds) return `not on screen: ${scope.named}, which within names`;
    const elements = scope?.holds ? presentedNow.filter(scope.holds) : presentedNow;
    const inScope = scope ? ` inside ${scope.named}` : '';
    if (typeof params.route === 'string' && screen.route !== params.route)
      return `on ${screen.route ?? 'no route'}, not ${params.route}${
        routeLeft === params.route
          ? ': the app went to it and left again, which is what the app.wait before saw; look at what sent it back (a request that failed, a guard)'
          : ''
      }`;
    if ('layer' in params) {
      const open = screen.presenting;
      const wanted = params.layer;
      const ok = wanted === true ? !!open : wanted === false ? !open : !!open && `${open.testId ?? ''}`.includes(String(wanted));
      if (!ok) return wanted === false ? 'a layer is open' : `no layer${wanted === true ? '' : ` ${String(wanted)}`} is open`;
    }
    let target = targetIn(params);
    let at: Element | undefined;
    // `{ testId, contains: true }`: the element whose testID holds it, then checked by its whole testID.
    if (target && params.contains === true && 'testId' in target) {
      const part = target.testId;
      const saying = typeof params.text === 'string' ? rowSaying(elements, part, params.text, true) : undefined;
      const whole = (saying ?? elements.find((e) => e.testId?.includes(part)))?.testId;
      if (!whole) return `not on screen: no testID holds ${JSON.stringify(part)}`;
      target = { ...target, testId: whole };
    }
    const text = typeof params.text === 'string' ? params.text : undefined;
    // What a field holds (`value`), as written: a number is its digits.
    const wanted = typeof params.value === 'string' || typeof params.value === 'number' ? String(params.value) : undefined;
    // An `absent` check is about what the app lists, or with `scroll: false` what is in the window; a positive one about
    // what a person sees, where the host draws.
    const unseen = (e: Element) => {
      // Headless lays out what no window shows; asked what is in view, what its layout puts outside is not seen.
      if (!d.server.hello?.native) return params.absent !== true && params.scroll === false && outOfWindow(screen, e) ? 'outside the window' : undefined;
      if (params.absent !== true) return unseenBecause(screen, e, params.scroll === false);
      return params.scroll === false && outOfWindow(screen, e) ? 'outside the window' : undefined;
    };
    if (target && params.contains === true && 'text' in target) {
      const matches = await containing(screen, target);
      // Present: the first that holds it. Absent: any of them still seen is enough to say it is there.
      const found = (params.absent === true ? matches.find((e) => !unseen(e)) : undefined) ?? matches[0] ?? null;
      note(found, screen.window, screen.elements);
      if (!found) return `not on screen: ${JSON.stringify(target)} (inside any text)${testIdHint(screen.elements, target.text)}`;
      const why = unseen(found);
      if (why) return `not on screen: ${JSON.stringify(target)} (${why})`;
      at = found;
      if (params.absent !== true && found.covered && found.coveredBy !== undefined) coveredSeen(target, found, screen.elements);
      if (typeof params.enabled === 'boolean' && params.absent !== true && found.enabled !== params.enabled)
        return `${JSON.stringify(target)} is ${found.enabled ? 'enabled' : 'disabled'}, not ${params.enabled ? 'enabled' : 'disabled'}`;
    } else if (target) {
      const answered = (await d.server.call('find', target)) as Element | null;
      note(answered ?? hiddenMatch(screen, target), screen.window, screen.elements);
      if (!answered || (answered.hidden && answered.hidden !== 'inert'))
        return `not on screen: ${JSON.stringify(target)}${'text' in target ? routeHint(target.text) : ''}`;
      if (scope?.holds && !scope.holds(answered)) return `not on screen: ${JSON.stringify(target)} (it is on screen, not${inScope})`;
      // `find` answers one match: a listed one carries what the rules below read (its place in the tree).
      const first = elements.find((e) => (answered.tag !== undefined ? e.tag === answered.tag : e.i === answered.i)) ?? answered;
      const listed = first;
      const twin = (e: Element) => (listed.testId ? e.testId === listed.testId : textOf(e) === textOf(listed));
      // `find` may answer the one scrolled away while another like it is in view.
      // So may it answer one scrolled away while another carrying the testID is in view: that one is read below.
      const sharing = 'testId' in target && target.nth === undefined && elements.filter((e) => e.testId === target.testId).length > 1;
      const why = (params.absent === true || sharing) && elements.some((e) => twin(e) && !unseen(e)) ? undefined : unseen(listed);
      if (why) return `not on screen: ${JSON.stringify(target)} (${why})`;
      if (params.absent !== true && listed.covered && listed.coveredBy !== undefined) coveredSeen(target, listed, screen.elements);
      // A testID several elements carry (a row's, in a list): the check reads the first a person sees, not one `find`
      // answered from outside the window or behind another; it may still not be the one meant, so `nth` names another.
      const id = 'testId' in target && target.nth === undefined ? target.testId : undefined;
      const carriers = id === undefined ? [] : elements.filter((e) => e.testId === id);
      const shared = carriers.length;
      const reads = text !== undefined || typeof params.enabled === 'boolean' || wanted !== undefined;
      const holds = params.contains === true ? says : saysAll;
      const textIn = (e: Element) => text !== undefined && (holds(e, text) || elements.some((c) => c.parent === e.i && holds(c, text)));
      // With a text, the carrier that says it is the one meant (a list's rows share a testID): read that one.
      const saying = shared > 1 && params.absent !== true && text !== undefined ? carriers.find((e) => !unseen(e) && textIn(e)) : undefined;
      const found =
        shared > 1 && params.absent !== true ? (saying ?? carriers.find((e) => !unseen(e) && !e.covered) ?? carriers.find((e) => !unseen(e)) ?? first) : first;
      at = found;
      const place = Math.max(
        0,
        carriers.findIndex((e) => e.i === found.i),
      );
      const which = place > 0 ? `the first in view (nth: ${place})` : 'the first';
      const sharedNote =
        shared > 1
          ? text !== undefined && params.absent !== true
            ? ` (${shared} elements carry testID ${id} and none in view says it; they say ${carriers
                .slice(0, 3)
                .map((e) => JSON.stringify(textOf(e)))
                .join(', ')}${shared > 3 ? ' …' : ''})`
            : ` (${shared} elements carry testID ${id} and this read ${which}: \`nth: 1\` reads the second, counted from 0)`
          : '';
      if (id !== undefined && shared > 1 && reads && params.absent !== true && !saying && !saidShared.has(id)) {
        saidShared.add(id);
        warn(`app.see #${id}: ${shared} elements carry this testID and the check read ${which}; \`nth\` picks another (nth: 1 is the second)`);
      }
      if (text !== undefined && !holds(found, text) && !elements.some((e) => e.parent === found.i && holds(e, text))) {
        const part = params.contains !== true && (says(found, text) || elements.some((e) => e.parent === found.i && says(e, text)));
        return `${JSON.stringify(target)} says ${JSON.stringify(textOf(found))}, not ${JSON.stringify(text)}${part ? ' (a text matches the whole text; `contains: true` checks part of it)' : ''}${sharedNote}`;
      }
      if (typeof params.enabled === 'boolean' && params.absent !== true && found.enabled !== params.enabled)
        return `${JSON.stringify(target)} is ${found.enabled ? 'enabled' : 'disabled'}, not ${params.enabled ? 'enabled' : 'disabled'}${sharedNote}`;
      if (wanted !== undefined) {
        const field = found.kind === 'input' ? found : elements.find((e) => e.parent === found.i && e.kind === 'input');
        if (!field)
          return `${JSON.stringify(target)} is no field (it is a ${found.kind}): \`value\` reads what an input holds; check what it shows with \`text\``;
        if (!holdsValue(field, wanted, params.contains === true))
          return `${JSON.stringify(target)} holds ${valueSaid(field)}, not ${JSON.stringify(wanted)}${sharedNote}`;
      }
    } else if (wanted !== undefined) {
      const fields = elements.filter((e) => e.kind === 'input');
      if (!fields.some((e) => holdsValue(e, wanted, params.contains === true)))
        return `no field holds ${JSON.stringify(wanted)}${
          fields.length
            ? ` (${fields
                .slice(0, 4)
                .map((e) => `${e.testId ? `#${e.testId}` : (e.placeholder ?? 'a field')} holds ${valueSaid(e)}`)
                .join(', ')})`
            : ': the screen has no field'
        }`;
    } else if (text !== undefined) {
      const saying = elements.filter((e) => says(e, text));
      const said = typeof params.nth === 'number' ? saying.slice(params.nth, params.nth + 1) : saying;
      const why = said.length ? unseen(said[0]!) : undefined;
      if (!said.length || (why && said.every((e) => unseen(e))))
        return `not on screen: ${JSON.stringify(text)}${inScope}${why ? ` (${why})` : ''}${said.length ? '' : `${testIdHint(screen.elements, text)}${routeHint(text)}`}`;
      at = said.find((e) => !unseen(e));
    }
    const misplaced = at && (await outOfOrder(d, at, presentedNow, unseen, params));
    if (misplaced) return misplaced;
    if (typeof params.request === 'string') {
      const status = typeof params.status === 'number' ? params.status : undefined;
      const made = (await requestsSinceMark()).filter((e) => requestMatches(e, params.request as string, status));
      if (made.length === 0) {
        const missed = await missedRequest(params.request as string, status);
        // A request the app was seen to make did not leave unseen: the note on native clients would only hide why.
        const seen = (await d.requests().catch(() => ({ requests: [] as RequestRecord[] }))).requests.some((e) =>
          requestMatches({ ...e, status: e.status ?? 0 }, params.request as string),
        );
        const native = seen ? undefined : nativeHttpNote(nativeHttpClients(base.root));
        return `not requested since ${markedByHand ? 'the mark' : 'the step before began'}: ${params.request}${missed}${native ? ` (${native})` : ''}`;
      }
      // Made is not answered: a request that never got a response (status 0: no network, refused, aborted) would pass this
      // check. It wants an answer unless the step names a status or says `answered: false`.
      if (status === undefined && params.answered !== false && !made.some((e) => (e.status ?? 0) > 0)) {
        const lost = made.at(-1)!;
        return `${params.request} was requested but got no answer (status 0${lost.error ? `: ${lost.error}` : ''}); a check that it was only sent says \`answered: false\`, one for a status names it (\`status: 500\`)`;
      }
      markedByHand = false;
    }
    if (typeof params.event === 'string') {
      const wanted = (params.props ?? params.properties ?? {}) as Record<string, unknown>;
      const sdk = typeof params.sdk === 'string' ? params.sdk : undefined;
      const events = (await appEvents(d)).filter((e) => !sdk || e.sdk === sdk);
      const hit = events.some((e) => e.name === params.event && Object.entries(wanted).every(([k, v]) => String(e.props?.[k]) === String(v)));
      if (!hit) {
        const names = [...new Set(events.map((e) => (e.sdk ? `${e.sdk} ${e.name}` : e.name)))].slice(-12);
        return `no ${params.event} event${sdk ? ` to ${sdk}` : ''}${Object.keys(wanted).length ? ` with ${JSON.stringify(wanted)}` : ''}; the case saw ${names.length ? names.join(', ') : 'none'}`;
      }
    }
    return undefined;
  };

  /**
   * A device, and a host that draws like one, lists what is in the window: what
   * a step looks for may be further down the page. This scrolls the window
   * itself, most of a screenful at a time, until `there` holds or the screen
   * stops changing; then back up in short pulls (at the top of a sheet a short
   * pull springs back, where a long one would drag the sheet shut).
   */
  const searchLeft = (closed: { screen: Screen; now: Screen }): string =>
    `${closed.screen.presenting ? `scrolling to look for it closed the ${closed.screen.presenting.modal ? 'modal' : 'sheet'} it searched (\`scroll: false\` keeps it open` : `scrolling to look for it left ${closed.screen.route ?? 'the screen'} (\`scroll: false\` keeps the step on it`}: the step then reads only what is in view, or scroll inside it with app.swipe first); now on ${closed.now.route ?? '?'}${closed.now.presenting ? ' with a layer' : ''}, so the search stopped there`;
  const scrollTo = async (there: () => Promise<boolean>, upward = false, until?: number): Promise<boolean> => {
    const d = await device();
    if (!d.server.hello?.native) return false;
    searchClosed = undefined;
    layerOpened = false;
    let start = await d.screen();
    const { h } = start.window;
    let layer = layerOf(start);
    let moves = 0;
    let swiped = false;
    const pull = async (
      swipe: (shown: Screen) => { x: number; from: number; to: number } | undefined,
      times: number,
      direction: RunScroll['direction'],
    ): Promise<boolean> => {
      let before: Screen | undefined;
      let unmoved = 0;
      for (let i = 0; i < times; i++) {
        if (await there()) return true;
        if (until !== undefined && Date.now() > until) return false;
        const shown = await d.screen();
        // A swipe closed what it searched (a sheet pulled down at its top) or left the route: what is on screen now
        // is not where the target was looked for.
        if (layerOf(shown) !== layer) {
          // Before any swipe, the app itself moved on (a sheet that was still opening): the search is of what is there now.
          if (!swiped) {
            start = shown;
            layer = layerOf(shown);
            continue;
          }
          // A sheet the app opened over what was searched: nothing was closed, and what is behind it is out of reach.
          if (shown.presenting && shown.route === start.route && layerStands(start, shown)) {
            layerOpened = true;
            return false;
          }
          searchClosed = { screen: start, now: shown };
          return false;
        }
        // Moved is what stood on screen before the swipe and stands elsewhere now: a ticking text or a carousel
        // turning by itself changes the screen without a scroll, and kept a screen that does not scroll searched 42 times.
        if (before !== undefined) {
          // The same screen to the pixel: the end of the page, as before.
          if (fingerprint(shown) === fingerprint(before)) return false;
          if (scrolled(before, shown)) {
            unmoved = 0;
            if (direction === 'down') moves += 1;
          } else if (++unmoved >= UNMOVED_SCROLLS) return false;
        }
        before = shown;
        const edges = trail ? edgesOf(shown) : undefined;
        const path = swipe(shown);
        if (!path) return false;
        const { x, from, to } = path;
        swiped = true;
        await execute(['swipe', '--from', `${x},${from}`, '--to', `${x},${to}`], base);
        await d.idle({ quietMs: 150, timeoutMs: 1500 }).catch(() => undefined);
        if (trail && edges) {
          trail.scrollsTotal += 1;
          if (trail.scrolls.length < MAX_SCROLLS_KEPT) {
            const after = await d.screen();
            // Moved is read off every element, not the two at the edges: a fixed header or tab bar stays put.
            trail.scrolls.push({
              atMs: Date.now() - trail.startedMs,
              direction,
              moved: fingerprint(after) !== fingerprint(shown),
              before: edges,
              after: edgesOf(after),
            });
          }
        }
      }
      return there();
    };
    if (!upward && (await pull(searchSwipe, 12, 'down'))) return true;
    if (searchClosed || layerOpened || (until !== undefined && Date.now() > until)) return there();
    const middle = Math.round(h * 0.5);
    const UP = 110;
    // A sheet or modal pulled down at its top closes: in one, scroll back up no further than the search went down.
    const ups = start.presenting ? Math.floor((moves * h * 0.45) / UP) : 30;
    const up = (shown: Screen) => ({ x: clearColumn(shown, middle, middle + UP), from: middle, to: middle + UP });
    return ups > 0 ? pull(up, ups, 'up') : there();
  };

  /** On a headless host, whether what an `absent` check names is still in the tree inside a list or scroll view. */
  const inListHeadless = async (params: Record<string, unknown>): Promise<boolean> => {
    const d = await device();
    if (d.server.hello?.native !== false) return false;
    const screen = await d.screen().catch(() => undefined);
    if (!screen) return false;
    const target = targetIn(params);
    const text = typeof params.text === 'string' ? params.text : undefined;
    const found = target
      ? ((await d.server.call('find', target).catch(() => null)) as Element | null)
      : text !== undefined
        ? presented(screen).find((e) => says(e, text))
        : undefined;
    for (let p = found?.parent; p !== undefined; p = screen.elements[p]?.parent) if (screen.elements[p]?.kind === 'scroll') return true;
    return false;
  };

  // In-app browsers are read from the host's log from here on: one an earlier case opened is not this one's.
  const browserMark = logMark(options.hostLog);
  /** Where the host's log was as the last action began: a browser past it was opened by that action. */
  let actionMark = browserMark;
  /** `app.see: { browser: "example.com" }`: an in-app browser opened at a URL holding that, within the step's time. */
  const seeBrowser = async (params: Record<string, unknown>): Promise<void> => {
    const wanted = String(params.browser);
    if (!options.hostLog)
      throw new HostLacks(
        'in-app browser log',
        'only a Lynkeus FastSim host says which in-app browser the app opened; a phone or a simulator shows it on screen, and a frame shows it',
      );
    const absent = params.absent === true;
    const deadline = Date.now() + (typeof params.timeoutMs === 'number' ? params.timeoutMs : absent ? 0 : 3000);
    for (;;) {
      const opened = browsersOpened(options.hostLog, browserMark);
      const hit = opened.find((url) => isBrowser(url, wanted));
      if (absent ? !hit : hit) return;
      if (Date.now() >= deadline) {
        const seen = opened.length ? `opened: ${opened.join(', ')}` : 'none opened since the case began';
        throw new Error(absent ? `an in-app browser opened ${hit}, which this case says it must not` : `no in-app browser opened at "${wanted}" (${seen})`);
      }
      await sleep(100);
    }
  };

  /**
   * For an absent `text` that only a longer text holds (a banner that says it in a sentence while the sheet with it as
   * its title has closed): which element holds it, and what to check instead. Nothing otherwise.
   */
  const insideLonger = async (params: Record<string, unknown>): Promise<string> => {
    const text = typeof params.text === 'string' ? params.text : undefined;
    if (text === undefined || targetIn(params)) return '';
    const holders = presented(await (await device()).screen()).filter((e) => says(e, text));
    if (!holders.length || holders.some((e) => saysAll(e, text))) return '';
    const holder = holders[0]!;
    const whole = textOf(holder);
    const shown = `${holder.testId ? `#${holder.testId} ` : ''}${JSON.stringify(whole.length > 80 ? `${whole.slice(0, 80)}…` : whole)}`;
    return ` (inside ${shown}: \`text\` looks inside every text, so a longer one that holds it counts; check what went away by its testId instead)`;
  };

  /**
   * A request check that it was not made counts from the last action, as every request check does: a request the app
   * made earlier on the same visit (when the screen opened, before the press) is outside it, and the check passes.
   */
  const absentButEarlier = async (wanted: string): Promise<void> => {
    const d = await device().catch(() => undefined);
    if (!d || requestsAfter === undefined) return;
    const earlier = (await d.requests().catch(() => ({ requests: [] as RequestRecord[] }))).requests.filter(
      (e) => e.id <= requestsAfter! && requestMatches(e, wanted),
    );
    const last = earlier.at(-1);
    if (last)
      warn(
        `app.see ${wanted} absent passed, but the app made ${last.method} ${urlPath(last.url)} earlier in the case, before ${markedByHand ? 'the mark' : 'the action before this step'}: a request check counts only what started after that. To check it was never made on this screen, put \`app.requests: mark\` before the screen opens`,
      );
  };
  /** For a check of a text inside an element named by testID: whether no element carries that testID. */
  const holderMissing = async (params: Record<string, unknown>): Promise<boolean> => {
    const { testId, text } = params;
    if (typeof testId !== 'string' || typeof text !== 'string') return false;
    const screen = await (await device()).screen().catch(() => undefined);
    return !!screen && !screen.elements.some((e) => e.testId === testId || (params.contains === true && e.testId?.includes(testId)));
  };
  const see = async (value: StepValue): Promise<void> => {
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof (value as Record<string, unknown>).browser === 'string')
      return seeBrowser(value as Record<string, unknown>);
    const params = targetParams(value);
    const absent = params.absent === true;
    startTrail();
    const given = typeof params.timeoutMs === 'number';
    const wait = given ? (params.timeoutMs as number) : 3000;
    const deadline = Date.now() + wait;
    // A step that names its own timeout is held to it, busy screen or not.
    const hard = given ? deadline : Date.now() + Math.max(wait, 12_000);
    // Where the listing is what the window shows, something missing gets three more looks before the
    // deadline counts: a short wait (it may be arriving), a scroll (it may be further down), and a long
    // wait (a carousel shows it a few seconds from now, and a host with its own clock gets there fast).
    const what = targetIn(params) ?? (typeof params.text === 'string' ? ({ text: params.text } as Target) : undefined);
    let looks = absent || !what || !(await device()).server.hello?.native ? 3 : 0;
    let lookedForHolder = false;
    while (true) {
      await interrupted(value);
      const missing = await seen(params);
      if (absent && missing !== undefined && typeof params.request === 'string') await absentButEarlier(params.request);
      if (absent && missing !== undefined && !lookedForHolder && (await holderMissing(params))) {
        // The text is not there because the element that would say it is not: right after a screen comes, its rows may
        // not be drawn yet, and a check that passes then says nothing.
        lookedForHolder = true;
        const until = Date.now() + HOLDER_ARRIVES_MS;
        let still = true;
        while (still && Date.now() < until) {
          await (await device()).idle({ quietMs: 100, timeoutMs: 300 }).catch(() => undefined);
          await sleep(50);
          still = await holderMissing(params);
        }
        if (!still) continue;
        warn(
          `${label({ verb: 'app.see', value })} passed because #${String(params.testId)} itself is not on screen, whatever it would say: wait for it first (app.wait: "#${String(params.testId)}"), or leave the text out if it is the element that must be gone`,
        );
      }
      if (absent ? missing !== undefined : missing === undefined) return;
      if (looks < 3 && what && missing?.startsWith('not on screen')) {
        const d = await device();
        looks += 1;
        // The agent's own wait matches a whole text: a part of one is looked for here, through the app's idle so a
        // host with its own clock still moves on.
        const arriving = async (timeoutMs: number) => {
          if (params.contains !== true) return void (await d.waitFor({ target: what, timeoutMs }).catch(() => undefined));
          const until = Date.now() + timeoutMs;
          while (Date.now() < until && (await seen(params)) !== undefined) await d.idle({ quietMs: 100, timeoutMs: 300 }).catch(() => sleep(150));
        };
        if (looks === 1) {
          const first = (await d.screen()).presenting ? LAYER_ARRIVES_MS : 1500;
          await arriving(given ? Math.min(first, Math.max(0, deadline - Date.now())) : first);
        } else if (looks === 2) {
          if (params.scroll !== false && (await scrollTo(async () => (await seen(params)) === undefined, false, given ? deadline : undefined))) return;
          // The search left the screen it looked on: what it finds or misses from here is another screen's.
          if (searchClosed && !absent) throw new Error(`${missing}: ${searchLeft(searchClosed)}`);
        } else {
          // A step that names its own timeout gets no more than what is left of it; one that does not may
          // wait for a carousel to come round.
          await arriving(given ? Math.max(0, deadline - Date.now()) : 20_000);
        }
        continue;
      }
      if (Date.now() > deadline && Date.now() < hard && (await (await device()).screen()).busy) {
        await sleep(150);
        continue;
      }
      if (Date.now() > deadline) {
        // Headless lays out approximately and scrolls nothing: it cannot judge what is in view, either way.
        if (!absent && params.scroll === false && missing!.endsWith('(outside the window)') && (await device()).server.hello?.native === false)
          throw new HostLacks('window', `headless cannot tell what is in view: its layout puts this outside the window; check it on a device or FastSim`);
        if (!absent) throw new Error(`${missing!}${targetIn(params) && missing!.startsWith('not on screen') ? sightingNote(trail) : ''}`);
        const { absent: _, ...what } = params;
        const named = label({ verb: '', value: what as StepValue }).trim();
        // Headless lays out every item of a list and scrolls nothing: what a device's window lost is still there.
        if (await inListHeadless(what)) {
          throw new HostLacks('window', `headless moves no row out of a list, so ${named} cannot leave the window here; check it on a device or FastSim`);
        }
        // The agent lists a scroll container only when it has a testID or a label, so a list without one goes unseen
        // above: say what headless does, or the reader is left with nothing that explains it.
        if ((await device()).server.hello?.native === false) {
          why = `  • headless has no window to leave: a list item a device would leave below it is still there. If that is what this checks, check it on a device or FastSim (\`on: device\`), or give the list a testID so headless reports it as unsupported.`;
          throw new Error(`still on screen: ${named} (headless moves no row out of a list: see why)`);
        }
        throw new Error(`still on screen: ${named}${await insideLonger(params)}`);
      }
      await sleep(150);
    }
  };

  /**
   * On an Android device, `localhost` is the device itself: a request to a port on it that nobody forwarded (a dev
   * backend on this machine) never arrives. Said with the key that forwards it, from what the app sent.
   */
  const unforwardedNote = (d: Device, events: RequestRecord[]): string => {
    if (platformOf(d) !== 'android' || !onWallClock(d)) return '';
    const forwarded = new Set([d.server.port, METRO_PORT, ...androidReversePorts(base.config)]);
    const port = events.map((e) => localPort(e.url)).find((p) => p !== undefined && !forwarded.has(p));
    return port === undefined
      ? ''
      : ` — the app sent requests to localhost:${port}, which on Android is the device itself unless forwarded: add ${port} to build.android.reverse in lynkeus.config.json (setup and every attach then run adb reverse tcp:${port} tcp:${port})`;
  };
  /**
   * An `anyOf` whose entries the agent's list cannot hold: each entry is checked as `app.see` checks one target, in
   * order, until one holds or the wait runs out. It looks without scrolling, as the agent's anyOf does.
   */
  const waitAnyOfLooks = async (params: Record<string, unknown>): Promise<void> => {
    const list = params.anyOf as unknown[];
    const ms = typeof params.timeoutMs === 'number' ? params.timeoutMs : typeof params.timeout === 'number' ? params.timeout : 10_000;
    const looks = list.map((item): Record<string, unknown> => {
      const own: Record<string, unknown> =
        typeof item === 'string'
          ? isRoute(item) && !readsAsText(item, isKnownRoute)
            ? { route: routeOf(item) }
            : { target: readsAsText(item, isKnownRoute) ? `"${item}"` : item }
          : { ...(item as Record<string, unknown>) };
      return { ...(typeof params.enabled === 'boolean' && own.enabled === undefined ? { enabled: params.enabled } : {}), ...own, scroll: false };
    });
    const until = Date.now() + ms;
    for (;;) {
      if (config.interruptions?.length) await interrupted(params as StepValue);
      const missing: string[] = [];
      for (const look of looks) {
        const why = await seen(look);
        if (why === undefined) return;
        missing.push(why);
      }
      if (Date.now() >= until)
        throw new Error(
          `Timed out waiting for any of ${list.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join(', ')} within ${ms} ms: ${missing.join('; ')}`,
        );
      await sleep(150);
    }
  };

  /** `between` runs before each look: what the app raises meanwhile (a passcode prompt) is cleared while it waits. */
  const waitForRequest = async (params: Record<string, unknown>, between?: () => Promise<void>): Promise<void> => {
    const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : 10_000;
    let deadline = Date.now() + timeoutMs;
    let graced = false;
    const any = params.status === 'any' || params.status === '*';
    // `4xx`, also written `4**`: any answer of that class.
    const family = typeof params.status === 'string' ? /^([1-5])(?:xx|\*\*)$/i.exec(params.status)?.[1] : undefined;
    if (params.status !== undefined && !any && !family && typeof params.status !== 'number')
      throw new Error(
        `status ${JSON.stringify(params.status)} is not one: a number (status: 409), a class (status: 4xx), or status: any for any answer. Without it, a 2xx`,
      );
    const status = typeof params.status === 'number' ? params.status : undefined;
    while (true) {
      await between?.();
      const events = await requestsSinceMark();
      const hit = events.some(
        (e) => requestMatches(e, String(params.request), status) && (any ? !!e.status : status !== undefined || String(e.status).startsWith(family ?? '2')),
      );
      if (hit) {
        markedByHand = false;
        return;
      }
      if (Date.now() > deadline) {
        // A match sent inside the time and still on its way counts once it answers: under load the answer, not the
        // request, comes late. So does one the app sends while it is still busy with the action before (one look once
        // it is quiet).
        if (!graced) {
          graced = true;
          const d = await device();
          const sent = events.some((e) => e.status === undefined && requestMatches({ ...e, status: 0 }, String(params.request)));
          await (sent ? sleep(0) : d.idle({ quietMs: 300, timeoutMs: REQUEST_GRACE_MS }).catch(() => undefined));
          if (sent) deadline = Date.now() + Math.min(timeoutMs, REQUEST_GRACE_MS * 3);
          continue;
        }
        const unforwarded = unforwardedNote(await device(), events);
        const other = events.find((e) => requestMatches(e, String(params.request)) && e.status !== undefined);
        const missed = other ? '' : await missedRequest(String(params.request), status);
        // What the matching requests did answer, in the order they came: the reason a wait for another status ran out.
        const answers = [
          ...new Set(
            events
              // Status 0 is a request that got no answer; a localhost the app cannot reach says why itself.
              .filter((e) => requestMatches(e, String(params.request)) && e.status !== undefined && !(e.status === 0 && unforwarded))
              .map((e) => `${e.status === 0 ? 'no answer' : e.status}${e.error ? ` (${e.error})` : ''}`),
          ),
        ];
        const answered = !other
          ? missed
          : !answers.length
            ? ''
            : answers.length > 1
              ? `; the matching requests answered ${answers.join(', ')}`
              : answers[0]!.startsWith('no answer')
                ? `; it got ${answers[0]}`
                : `; it answered ${answers[0]}`;
        if (status !== undefined) throw new Error(`no ${status} ${String(params.request)} within ${timeoutMs} ms${answered}${unforwarded}`);
        throw new Error(
          `no ${any ? 'answer to' : `${family ?? 2}xx`} ${String(params.request)} within ${timeoutMs} ms${answered}${unforwarded || (other && !any && !family ? ' — a request wait wants a 2xx unless it names another: pass status to wait for that one' : '')}`,
        );
      }
      await sleep(300);
    }
  };

  let pressMoved: { at: number; note: string } | undefined;
  // The last press on a host, when it went out by the app's clock, and the system sheet it opened at once if it did:
  // a host draws none, so the steps after it see what a device would hide.
  let pressSheet: { n: number; at: number; said: string; kind?: string; native?: boolean } | undefined;
  // The app's commit count when the last press tapped, as the agent says (0.7.7 and later).
  let pressedCommit: number | undefined;
  // Screens whose requests did not land within BUSY_PRESS_MS once (one that polls): not waited for again in this case.
  const stayedBusy = new Set<string>();
  // A press that came while the screen still loaded: what it showed and the last request then, to tell whether it did anything.
  let pressedBusy: { content: string; route?: string; lastRequest: number; inFlight: number } | undefined;
  // The last request the app had sent when a press came, to tell whether the press sent one.
  let requestBeforePress: number | undefined;
  /**
   * A press the app's JavaScript never answered: no render since the touch (the agent's commit count then) and no
   * request after the last one before it, given a moment for an effect that comes late. A system view or a link it
   * opened in front is an answer of its own.
   */
  const pressIgnored = async (d: Device, commit: number, lastRequest: number): Promise<boolean> => {
    const until = Date.now() + IGNORED_PRESS_MS;
    for (;;) {
      const [after, sent] = await Promise.all([d.screen().catch(() => undefined), d.requests(lastRequest).catch(() => undefined)]);
      if (!after || !sent || after.commit !== commit || after.system || d.inBackground) return false;
      if (sent.requests.some((r) => r.id > lastRequest) || sent.inFlight > 0) return false;
      if (Date.now() >= until) return true;
      await d.idle({ quietMs: 50, timeoutMs: 250 }).catch(() => sleep(100));
    }
  };
  /** Whether the screen was loading when the press came to it: only then is it read again at the press. */
  const quietBeforePress = async (d: Device): Promise<boolean> => {
    // The request log first: it is light, and a screen with nothing in flight (or an app that is gone) is not read.
    const sent = await d.requests().catch(() => undefined);
    // Kept to tell whether the press sends one: a request during the scroll to the target only spares a warning.
    requestBeforePress = sent ? Math.max(0, ...sent.requests.map((r) => r.id)) : undefined;
    if (!sent?.inFlight) return false;
    let screen = await d.screen().catch(() => undefined);
    const route = screen?.route ?? '';
    if (!screen?.busy) return false;
    if (stayedBusy.has(route)) return true;
    for (const until = Date.now() + BUSY_PRESS_MS; screen?.busy && Date.now() < until; ) {
      // Through the app, so a host with its own clock moves on; held to the wall clock here.
      await d.idle({ quietMs: 50, timeoutMs: 250 }).catch(() => sleep(100));
      screen = await d.screen().catch(() => undefined);
    }
    if (screen?.busy) stayedBusy.add(route);
    return true;
  };
  /**
   * A swipe's target once it is listed, takes touches and holds still, as a press waits for its own: a sheet the press
   * before opened is still sliding in, and a drag on it lands where the target was. Looked at from here as well as by
   * the agent, whose wait runs out in no real time on a host with a virtual clock. One that keeps moving, or that
   * something covers for good (a slider under its own label), is swiped as it is.
   */
  const landedForSwipe = async (d: Device, target: Target, absentMs = SWIPE_ABSENT_MS): Promise<Element | undefined> => {
    const native = !!helloOf(d)?.native;
    const started = Date.now();
    let was: string | undefined;
    let found: Element | undefined;
    for (;;) {
      found = ((await d.server.call('find', target).catch(() => null)) as Element | null) ?? undefined;
      const spent = Date.now() - started;
      if (found && found.hidden !== 'inert') {
        const at = JSON.stringify(found.frame);
        const still = at === was || !native;
        if (still && (!native || !found.covered || spent > SWIPE_COVERED_MS)) return found;
        if (spent > SWIPE_MOVING_MS) return found;
        was = at;
      } else was = undefined;
      if (spent > absentMs) return found;
      await d.idle({ quietMs: 50, timeoutMs: 200 }).catch(() => undefined);
    }
  };
  /**
   * Whether a swipe missed a target that was sliding across its direction (a sheet coming up under a swipe to the
   * side) and did nothing: nothing on screen moved but with that slide, no text changed, the app rendered nothing, sent
   * no request and left no route in the second after it. Movement along the swipe is its own effect, so never a miss.
   */
  const sweptPast = async (d: Device, target: Target, lookup: Element, before: Screen, direction: string): Promise<boolean> => {
    const sideways = direction === 'left' || direction === 'right';
    const now = (await d.server.call('find', target).catch(() => null)) as Element | null;
    if (!now || lookup.tag === undefined || now.tag !== lookup.tag) return false;
    const slid = (from: Element, to: Element) => {
      const [x, y] = [Math.abs(to.frame.x - from.frame.x), Math.abs(to.frame.y - from.frame.y)];
      return { along: sideways ? x : y, across: sideways ? y : x };
    };
    const moved = slid(lookup, now);
    if (moved.along >= 1 || moved.across < 1 || actedFrom === undefined) return false;
    const until = Date.now() + IGNORED_PRESS_MS;
    for (;;) {
      await d.idle({ quietMs: 50, timeoutMs: 250 }).catch(() => sleep(100));
      const [after, sent, trace] = await Promise.all([
        d.screen().catch(() => undefined),
        d.requests().catch(() => undefined),
        d.trace(actedFrom).catch(() => undefined),
      ]);
      if (!after || !sent || !trace || after.commit !== before.commit || after.route !== before.route || after.system || d.inBackground) return false;
      if (sent.inFlight > 0 || trace.events.some((e) => e.kind === 'request' || e.kind === 'route')) return false;
      const earlier = new Map(before.elements.map((e) => [e.tag, e]));
      const answered = after.elements.some((e) => {
        const from = e.tag === undefined ? undefined : earlier.get(e.tag);
        return from && (slid(from, e).along >= 1 || textOf(from) !== textOf(e) || from.value !== e.value || from.enabled !== e.enabled);
      });
      if (answered) return false;
      if (Date.now() >= until) return true;
    }
  };
  const press = async (value: StepValue): Promise<'skipped' | undefined> => {
    const asked = targetParams(value);
    // A target and a text: the text inside that target (a row's button), as `within` reads it.
    const scoped = typeof asked.text === 'string' && (typeof asked.target === 'string' || typeof asked.testId === 'string') && asked.within === undefined;
    const { target: scope, testId: scopeId, ...unscoped } = asked;
    const given: Record<string, unknown> = scoped ? { ...unscoped, within: typeof scope === 'string' ? scope : `#${String(scopeId)}` } : asked;
    const d = await device();
    const row = scoped ? parseTarget(String(given.within)) : undefined;
    // The row `app.see` and `app.wait` read for the same target: the one that says the text, among those that share the
    // testID or, with `contains`, a part of it.
    if (row && 'testId' in row && row.nth === undefined) {
      const part = asked.contains === true;
      const said = String(asked.text);
      const until = Date.now() + (typeof asked.timeoutMs === 'number' ? asked.timeoutMs : 5000);
      const look = async () => {
        const elements = presented(await d.screen());
        const found = rowSaying(elements, row.testId, said, part);
        if (!found) return undefined;
        // The app takes a bare testID several elements carry as the last of them, so the first is numbered as well.
        const twins = elements.filter((e) => e.testId === found.testId);
        return `#${found.testId}${twins.length > 1 ? `[${twins.indexOf(found)}]` : ''}`;
      };
      let name = await timed('target', look);
      // A whole testID is found by the press's own wait, which also scrolls to it; a part of one has to be known first.
      while (!name && part && Date.now() < until) {
        await d.idle({ quietMs: 50, timeoutMs: 250 }).catch(() => sleep(100));
        name = await timed('target', look);
      }
      if (name) given.within = name;
      else if (part) {
        if (asked.optional === true) return 'skipped';
        const held = presented(await d.screen()).some((e) => e.testId?.includes(row.testId));
        throw new Error(
          held
            ? `No element whose testID holds ${JSON.stringify(row.testId)} says ${JSON.stringify(said)}`
            : `No element's testID holds ${JSON.stringify(row.testId)}`,
        );
      }
    }
    const { text, ...named } = given;
    // A `text:` is always text: quoted, "33" is not the element at index 33. Only a bare number (`app.press: 2`) is one.
    const params: Record<string, unknown> = 'target' in given || 'testId' in given || typeof text !== 'string' ? given : { ...named, target: asText(text) };
    let target = targetIn(params);
    if (!target) throw new Error(PRESS_NEEDS_TARGET);
    // `{ testId, contains: true }`: the first element whose testID holds it, pressed by its whole testID.
    if (params.contains === true && 'testId' in target) {
      const part = target.testId;
      const until = Date.now() + (typeof params.timeoutMs === 'number' ? params.timeoutMs : 5000);
      const holder = async () => presented(await d.screen()).find((e) => e.testId?.includes(part))?.testId;
      let whole = await timed('target', holder);
      const scrollFrom = Date.now() + PART_ARRIVES_MS;
      let scrolled = params.scroll === false || params.optional === true;
      while (!whole && Date.now() < until) {
        if (!scrolled && Date.now() >= scrollFrom) {
          scrolled = true;
          await timed('target', () => scrollTo(async () => !!(await holder()), false, typeof params.timeoutMs === 'number' ? until : undefined));
        } else await d.idle({ quietMs: 50, timeoutMs: 250 }).catch(() => sleep(100));
        whole = await timed('target', holder);
      }
      if (!whole) {
        if (params.optional === true) return 'skipped';
        throw new Error(`No element's testID holds ${JSON.stringify(part)}`);
      }
      target = { ...target, testId: whole };
      params.target = `#${whole}`;
      delete params.testId;
      delete params.contains;
    }
    // `contains: true`, as app.see takes it: the first element whose text holds the target's is pressed by its whole text.
    if (params.contains === true && 'text' in target) {
      const whole = await timed('target', () => holding(d, target as Extract<Target, { text: string }>, params));
      if (!whole) {
        if (params.optional === true) return 'skipped';
        const part = (target as { text: string }).text;
        throw new Error(`No element matches ${JSON.stringify(part)} inside any text${testIdHint((await d.screen()).elements, part)}`);
      }
      target = whole.target;
      params.target = quoteText(whole.target.text);
      if (whole.target.nth !== undefined) params.nth = whole.target.nth;
      else delete params.nth;
    }
    delete params.contains;
    const shownAs = 'testId' in target ? `#${target.testId}` : 'text' in target ? JSON.stringify(target.text) : 'its target';
    const movingNote = (ms: number) =>
      `app.press ${shownAs} (optional) was skipped because it kept moving, not because it was absent: it was in the app's tree but never held still in the window for ${ms} ms (a carousel that advances by itself moves it); give the step a longer timeoutMs, or stop what moves it first`;
    const optionalWait = typeof params.timeoutMs === 'number' ? (params.timeoutMs as number) : 3000;
    // The step before waited for this same target and found none: the presses of a code after it (`#key-1` four times)
    // need not wait again each.
    if (params.optional === true && absentBefore === shownAs && !(await timed('target', () => treeHolds(d, target)))) {
      absentNow = shownAs;
      return 'skipped';
    }
    if (params.optional === true) {
      optionalTargets.push(JSON.stringify(target));
      // Decided once the app has gone quiet: what it presses (a one-time question, a promo) arrives a moment
      // after the screen before it, and a fast host gets here first.
      const there = await timed('target', async (): Promise<boolean | 'moving' | 'absent'> => {
        // A step with a short `timeoutMs` (a wait before it already settled which screen it is) spends no more than that here.
        const by = Date.now() + optionalWait;
        const quiet = (await d.idle({ quietMs: 150, timeoutMs: Math.min(1000, optionalWait) }).catch(() => undefined)) as { idle?: boolean } | undefined;
        const shown = () =>
          d.waitFor({ target, timeoutMs: Math.max(50, Math.min(300, by - Date.now())) }).then(
            () => true,
            () => false,
          );
        if (await shown()) return true;
        // In the tree but not in the window, or on a screen that never went quiet (an auto-advancing carousel): moving,
        // not absent. It gets the wait a press gets for its control to hold still before it is skipped.
        const inTree = await treeHolds(d, target);
        // Asked to scroll for it: further down the page is not absent.
        if (!inTree && params.scroll === true && (await scrollTo(() => treeHolds(d, target), false, Date.now() + optionalWait))) return true;
        if (!inTree && quiet?.idle !== false) return false;
        // Not in the tree on a screen still changing: it gets a short while to arrive (a sheet that slides in), then
        // is absent. Only a target in the tree, moving or covered, gets the whole wait.
        if (!inTree) {
          const until = Math.min(Date.now() + OPTIONAL_ABSENT_MS, by);
          while (Date.now() < until && !(await treeHolds(d, target))) await sleep(100);
          if (!(await treeHolds(d, target))) return 'absent';
        }
        const found = await d.waitFor({ target, timeoutMs: optionalWait }).then(
          () => true,
          () => false,
        );
        return found || 'moving';
      });
      if (there === 'moving') {
        warn(movingNote(optionalWait));
        return 'skipped';
      }
      if (there === 'absent') {
        absentNow = shownAs;
        warn(
          `app.press ${shownAs} (optional) was skipped as absent: not in the app's tree within ${Math.min(OPTIONAL_ABSENT_MS, optionalWait) / 1000} s while the screen kept changing (a target in the tree that moves or is covered gets the whole timeoutMs). If an app.wait before it already settled which screen this is, timeoutMs: 200 skips it sooner`,
        );
        return 'skipped';
      }
      if (!there) {
        absentNow = shownAs;
        return 'skipped';
      }
    }
    requestBeforePress = undefined;
    const loading = !('x' in target) && (await timed('target', () => quietBeforePress(d)));
    try {
      await timed('target', () => pressable(d, target, params));
    } catch (error) {
      if (!(error instanceof StayedDisabled) || params.optional !== true) throw error;
      warn(`app.press ${shownAs} (optional) was skipped: it stayed disabled for ${error.seconds} s`);
      return 'skipped';
    }
    pressedBusy = undefined;
    const atPress = loading ? await d.screen().catch(() => undefined) : undefined;
    if (atPress?.busy) {
      const sent = await d.requests().catch(() => undefined);
      pressedBusy = {
        content: contentOf(atPress),
        route: atPress.route,
        lastRequest: Math.max(0, ...(sent?.requests ?? []).map((r) => r.id)),
        inFlight: sent?.inFlight ?? 0,
      };
    }
    const beforePress = atPress ?? (await d.screen().catch(() => undefined));
    pressShown = beforePress && wordsOf(beforePress);
    const { optional: _optional, timeoutMs: _timeout, scroll: _scroll, ...rest } = params;
    const pressNow = () => timed('action', () => cli(argvFor(find('press')!, rest as StepValue, isKnownRoute), true));
    try {
      let outcome: Awaited<ReturnType<typeof pressNow>>;
      try {
        outcome = await pressNow();
      } catch (error) {
        // Under load the control can arrive just after the press gave up, and the failure frame then shows it: a step
        // that named no timeout looks once more, and presses what is there now rather than fail beside it.
        const gone = error instanceof Error && error.message.startsWith('No element matches') && !/while the press waited/.test(error.message);
        if (!gone || params.optional === true || typeof params.timeoutMs === 'number') throw error;
        const late = await d.waitFor({ target, timeoutMs: LATE_TARGET_MS }).then(
          () => true,
          () => false,
        );
        if (!late) throw error;
        warn(`app.press ${shownAs} arrived only after the press's wait ran out (a loaded machine): pressed then; give the step a longer timeoutMs`);
        outcome = await pressNow();
        why = undefined;
      }
      const { part, moved, taken, commit, sheet, at } = (outcome.json ?? {}) as {
        part?: unknown;
        moved?: Parameters<typeof movedNote>[0];
        taken?: unknown;
        commit?: unknown;
        sheet?: unknown;
        at?: unknown;
      };
      if (typeof commit === 'number') pressedCommit = commit;
      pressSheet = typeof at === 'number' && !onWallClock(d) ? { n: steps.length + 1, at, said: label({ verb: 'app.press', value }) } : undefined;
      if (pressSheet && typeof sheet === 'string') {
        pressSheet.kind = sheet;
        warn(sheetNote(pressSheet.said, sheet));
      }
      if (typeof taken === 'number')
        warn(
          `app.press ${shownAs}: a view that scrolls by itself (an autoplaying carousel) moved while the finger was down, and React Native took the touch from ${shownAs} without calling its onPress; ${taken < 3 ? 'pressed again after it' : 'so it did with the next two presses'}. A person's tap can be lost the same way`,
        );
      if (typeof part === 'string') warn(`app.press ${part}: if that is not the one, write its whole label or its testID`);
      // Said with the step after it if that one fails: the press is what went wrong, the next step only notices.
      pressMoved = moved ? { at: steps.length, note: movedNote(moved) } : undefined;
    } catch (error) {
      // A one-time sheet can disappear between the presence check and the native press.
      if (params.optional === true && error instanceof Error && error.message.includes('No element matches')) {
        if (/while the press waited for it to hold still/.test(error.message)) warn(movingNote(optionalWait));
        return 'skipped';
      }
      const left = error instanceof Error && error.message.includes('No element matches') ? await leftDuringPress(d, target) : undefined;
      if (left?.landed) {
        warn(
          left.touched
            ? `app.press ${shownAs}: a touch before the press (a scroll toward it) landed on ${shownAs}, and the app went to ${left.route}; the step counts it as pressed`
            : `app.press ${shownAs}: the app reached ${left.route}, where ${shownAs} leads, before the press touched it (a scroll toward it that the host took as a tap, or an earlier touch the app answered late); the step counts it as pressed`,
        );
        return undefined;
      }
      if (left) throw new Error(`${(error as Error).message.split('\n')[0]}: the app went to ${left.route} during this step, before the press touched it`);
      throw error;
    }
    return undefined;
  };

  /**
   * Where the app went during a press that found its target gone: the agent touches nothing it cannot find, so a
   * screen reached since the step began came from something else (a scroll toward the target that a host took as a
   * tap). `landed` when an earlier run saw that control lead to that screen (edges.jsonl).
   */
  const leftDuringPress = async (d: Device, target: Target): Promise<{ route: string; landed: boolean; touched: boolean } | undefined> => {
    if (actedFrom === undefined) return undefined;
    const events = await d.trace(actedFrom).then(
      (t) => t.events,
      () => [],
    );
    const movedAt = events.findLastIndex((e) => e.kind === 'route');
    const moved = events[movedAt];
    const route = moved?.kind === 'route' ? moved.route : undefined;
    if (!route) return undefined;
    // The agent names what a touch landed on: one on the target itself, before the route changed, is what pressed it.
    const touched = events
      .slice(0, movedAt + 1)
      .some((e) => e.kind === 'touch' && ('testId' in target ? e.testId === target.testId : 'text' in target && e.text === target.text));
    const via = 'testId' in target ? target.testId : 'text' in target ? `text:${target.text}` : undefined;
    const landed = touched || (!!via && loadEdges(edgesFile(base.root)).some((e) => e.via === via && e.to === route && !e.typed));
    return { route, landed, touched };
  };

  /**
   * The element whose own text holds a press's target text, waited for as long as the step's timeoutMs (else 5 s), as a
   * target its whole text names: that text, and among elements with the same text its place (`nth`).
   */
  const holding = async (
    d: Device,
    target: Extract<Target, { text: string }>,
    params: Record<string, unknown>,
  ): Promise<{ target: { text: string; nth?: number } } | undefined> => {
    const until = Date.now() + (typeof params.timeoutMs === 'number' ? params.timeoutMs : 5000);
    const scrollFrom = Date.now() + PART_ARRIVES_MS;
    let scrolled = params.scroll === false || params.optional === true;
    for (;;) {
      const screen = await d.screen();
      // A field holding the words (a search box with what was typed) matches by its value, and has no text to press
      // by: the element pressed is the first that says them, a result row below that field.
      const saying = (await containing(screen, target)).filter((e) => (!e.hidden || e.hidden === 'inert') && !!(e.text ?? e.accessibilityLabel));
      // A scroll view made accessible reads all it holds as one text, and takes no press: what says the words inside it does.
      const parents = new Map(screen.elements.map((e) => [e.i, e.parent]));
      const holds = (outer: Element, inner: Element) => {
        for (let up = parents.get(inner.i); up !== undefined; up = parents.get(up)) if (up === outer.i) return true;
        return false;
      };
      const found = saying.find((e) => (e.kind !== 'scroll' && e.kind !== 'view') || !saying.some((other) => other !== e && holds(e, other)));
      const whole = found && (found.text ?? found.accessibilityLabel);
      if (found && whole) {
        const twins = (await containing(screen, { ...target, text: whole, nth: undefined })).filter((e) => (e.text ?? e.accessibilityLabel) === whole);
        const nth = twins.findIndex((e) => e.i === found.i);
        return { target: { text: whole, ...(nth > 0 ? { nth } : {}) } };
      }
      if (Date.now() >= until) return undefined;
      // Further down a page that lists only its window: scrolled to, as a press by the whole text does.
      if (!scrolled && Date.now() >= scrollFrom) {
        scrolled = true;
        await scrollTo(async () => (await containing(await d.screen(), target)).length > 0, false, typeof params.timeoutMs === 'number' ? until : undefined);
        continue;
      }
      await d.idle({ quietMs: 50, timeoutMs: 250 }).catch(() => undefined);
    }
  };

  /**
   * Until the target is listed, in the window, clear of what covers it and enabled, and (by testId) still. A control
   * still disabled when the wait runs out fails the step: a touch on it does nothing, and the step would pass.
   */
  /** Whether a disabled control sits inside one that is on: React Native hands the touch up to that one. */
  const insideEnabled = async (d: Device, e: Element): Promise<boolean> => {
    if (e.tag === undefined) return false;
    const { elements } = await d.screen();
    let at = elements.find((x) => x.tag === e.tag);
    while (at?.parent !== undefined) {
      const parent = at.parent;
      at = elements.find((x) => x.i === parent);
      if (at?.kind === 'button' && at.enabled) return true;
    }
    return false;
  };

  const pressable = async (d: Device, target: Target, params: Record<string, unknown>): Promise<void> => {
    // A point is where the case asked to press, whatever covers it: there is nothing to find, scroll to or wait for.
    if ('x' in target) return;
    // A step that names its own timeout is held to it in every wait below; one that does not keeps the defaults.
    const asked = typeof params.timeoutMs === 'number' ? (params.timeoutMs as number) : undefined;
    const given = asked === undefined ? undefined : Date.now() + asked;
    // Not listed at all: arriving, or further down a page that only lists its window. A short wait, then
    // a scroll, rather than spending the whole deadline on something that is below the fold.
    // The last read of the target: a text target is waited on only when that read found it covered.
    let seen: Element | null = null;
    const listed = async () => {
      seen = (await d.server.call('find', target)) as Element | null;
      return !!seen;
    };
    // `scroll: false` presses only what is already there; by default (or `scroll: true`) it searches as app.see does.
    const scrolls = params.scroll !== false;
    if (!(await listed())) {
      const arrives = (await d.screen()).presenting ? LAYER_ARRIVES_MS : 500;
      await d.waitFor({ target, timeoutMs: Math.min(arrives, asked ?? arrives) }).catch(() => undefined);
      if (!(await listed()) && scrolls && !(await scrollTo(listed, false, given)) && layerOpened) {
        const left = given === undefined ? LAYER_ARRIVES_MS : Math.max(0, given - Date.now());
        await d.waitFor({ target, timeoutMs: left }).catch(() => undefined);
        await listed();
      }
      if (searchClosed && !seen) throw new Error(`No element matches ${JSON.stringify(target)}: ${searchLeft(searchClosed)}`);
    }
    // Listed, but scrolled out of the window, cut by its edge or under the header or tab bar (a page left
    // further down than the control): towards it, until it is clear.
    const outside = async (): Promise<'above' | 'below' | undefined> => {
      const found = (await d.server.call('find', target)) as Element | null;
      if (!found) return undefined;
      const { h } = (await d.screen()).window;
      // Covered near an edge is the screen's own header or tab bar over a scrolled page, not an overlay.
      const top = found.frame.y,
        bottom = found.frame.y + found.frame.h;
      // Taller than the window (a full-width card scaled past the screen) it never fits, so no scroll clears it, and
      // a scroll's finger lands on it: a tap that opens it before the press. Its centre in the window is where the press lands.
      const middle = top + found.frame.h / 2;
      if (found.frame.h >= h && middle > 0 && middle < h) return undefined;
      if (top < 0 || (found.covered && top < h * 0.2)) return 'above';
      if (bottom > h || (found.covered && bottom > h * 0.8)) return 'below';
      return undefined;
    };
    const side = scrolls ? await outside() : undefined;
    if (side) await scrollTo(async () => (await outside()) === undefined, side === 'above', given);
    // The control may still be disabled while what it depends on loads. The waits go through the app,
    // so a host with its own clock moves it on instead of standing still while this one sleeps.
    const started = Date.now();
    const deadline = given ?? started + 3000;
    const hard = given ?? started + 15_000;
    let was: string | undefined;
    const underKeyboard = async (e: Element) => e.kind !== 'input' && (await d.screen()).elements.some((x) => x.focused);
    // Only a button or a switch turns a touch away by being disabled. A read-only field (`editable={false}`) or a label
    // with `disabled` often sits inside a pressable that opens a picker: the touch reaches that, so it is pressed.
    const disabled = (e: Element | null) => !!e && !e.enabled && (e.kind === 'button' || e.kind === 'switch');
    while (Date.now() < hard && ('testId' in target || (seen as Element | null)?.covered || disabled(seen))) {
      const found = (await d.server.call('find', target)) as Element | null;
      seen = found;
      // Covered or still moving is often for a moment (a screen or button sliding in, a sheet still
      // closing), and a press then lands on whatever covers it or where the control no longer is.
      const at = found ? JSON.stringify(found.frame) : undefined;
      // A control the keyboard covers stays covered until the press: the agent closes the keyboard before it
      // presses anything but a field, and measures again. Waiting for it to clear only ran out the deadline.
      // Still is two reads alike, a quiet window apart; a host that draws nothing has no transition to wait out, and
      // the agent's own press waits for the target to hold still anyway.
      const still = at === was || (at !== undefined && !helloOf(d)?.native);
      if (found?.enabled && still && (!found.covered || (await underKeyboard(found)))) break;
      was = at;
      if (Date.now() > deadline && !(await d.screen()).busy) break;
      await d.idle({ quietMs: 50, timeoutMs: 200 }).catch(() => undefined);
    }
    // Still covered once the wait ran out: a tap reaches what covers it and the step would pass with nothing pressed.
    // The keyboard closes before the press, and a view the app did not draw is said by the press itself.
    const last = seen as Element | null;
    if (last?.covered && params.covered !== true && !params.js) {
      const screen = await d.screen();
      if (!screen.system && !(await underKeyboard(last))) {
        const named = last.testId ? `#${last.testId}` : JSON.stringify((last.text ?? last.accessibilityLabel ?? '').slice(0, 40));
        throw new Error(
          `${named} is ${coverName(screen.elements, last)}: a tap there reaches that instead, and nothing would be pressed. Close or wait out what covers it (press it, app.back), or give the step covered: true to tap it anyway`,
        );
      }
    }
    if (last && disabled(last) && !(await insideEnabled(d, last))) {
      const named =
        'testId' in target ? `#${target.testId}` : 'text' in target ? JSON.stringify(target.text) : last?.testId ? `#${last.testId}` : `element ${last?.i}`;
      throw new StayedDisabled(named, ((Date.now() - started) / 1000).toFixed(1));
    }
  };

  const call = async (params: Record<string, unknown> | undefined): Promise<void> => {
    if (!params?.command) throw new Error('app.call needs a command');
    const d = await device();
    const deadline = Date.now() + (typeof params.timeoutMs === 'number' ? params.timeoutMs : 3000);
    const expect = (params.expect ?? {}) as Record<string, unknown>;
    // Only an app that has just attached may still be registering; one that attached long ago never will.
    const registeredBy = (d.attachedAt ?? 0) + REGISTRATION_MS;
    for (;;) {
      let answer: unknown;
      try {
        answer = await d.command(String(params.command), params.params);
      } catch (error) {
        // Right after a launch the app may not have registered its commands yet: an unknown one is asked for again
        // for a while, as a press waits for its control. A release bundle that never registers it says so at once.
        const message = error instanceof Error ? error.message : String(error);
        const name = String(params.command);
        if (lacking(message) !== name) throw error;
        if (message.includes('release bundle') || Date.now() > registeredBy) {
          if (LYNKEUS_COMMANDS.has(name)) throw error;
          throw new Error(await unregisteredCommand(d, name, message));
        }
        await d.idle({ quietMs: 100, timeoutMs: 300 }).catch(() => sleep(200));
        continue;
      }
      if (typeof params.as === 'string') scope[params.as] = answer;
      const miss = Object.entries(expect).find(([p, wanted]) => {
        const got = dig(answer, p);
        return wanted === null ? got !== undefined && got !== null : String(got) !== String(wanted);
      });
      if (!miss) return;
      if (Date.now() > deadline) {
        // An app may register a `stores` of its own that answers its fields: only the agent's list of names gets the hint.
        const listed = (answer as { stores?: unknown } | undefined)?.stores;
        const names =
          params.command === 'stores' &&
          (params.params as { name?: unknown } | undefined)?.name === undefined &&
          Array.isArray(listed) &&
          Object.keys(answer as object).length === 1;
        const observed = names ? listed : undefined;
        const hint = names
          ? `; ${STORES_NAMES}, and it observes ${Array.isArray(observed) && observed.length ? observed.join(', ') : 'none'}: ${storesHow}`
          : '';
        throw new Error(`${String(params.command)}: ${miss[0]} is ${JSON.stringify(dig(answer, miss[0]))}, expected ${JSON.stringify(miss[1])}${hint}`);
      }
      await sleep(250);
    }
  };

  // A host that keeps its own clock lets an animation finish before it answers. A phone runs on the
  // wall's and keeps moving after the last render, so only there is a pause worth its time; and a case's
  // `on: device` steps are written for that phone.
  // What the app said when it last attached: a phone's app sent to the background lets go of the driver, but the
  // host is the same kind it was, and a block's steps after that one are still its own.
  let lastHello: Device['server']['hello'] = null;
  const helloOf = (d: Device) => {
    lastHello = d.server.hello ?? lastHello;
    return lastHello;
  };
  const onWallClock = (d: Device) => {
    const hello = helloOf(d);
    return !!hello?.native && !hello.commands?.includes('clock');
  };

  let handling = false;
  // What the interruptions did during the step that runs, said with its failure: one that fired took the screen the
  // step expected, and one left alone explains a wait that ran out on it.
  let interruptionNotes: string[] = [];
  const noteInterruption = (line: string) => {
    if (!interruptionNotes.includes(line)) interruptionNotes.push(line);
  };
  /**
   * Clears each configured interruption on screen. A step that names its target (a wait for it, a see, a press on it)
   * or whose words match its `unless` is about it and leaves it alone, at every look: whether it fires never depends on
   * when it came up.
   */
  // What a step names that a person sees (its targets, texts, ids), without the routes it waits for or goes to and the
  // requests it waits for: a route's name is the app's own (`Profile.ChangePin`), a request's path the backend's
  // (`/pin_verifications`), and an interruption on top of either is still in the way.
  const shownWords = (value: unknown, key?: string): string[] => {
    if (typeof value === 'string')
      return key === 'route' ||
        key === 'request' ||
        value.startsWith('route:') ||
        /^[A-Z]\w*(\.[A-Z]\w*)+$/.test(value) ||
        (/^[A-Z]\w*$/.test(value) && isKnownRoute(value))
        ? []
        : [value];
    if (Array.isArray(value)) return value.flatMap((v) => shownWords(v, key));
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => shownWords(v, k === 'route' || k === 'request' ? k : key));
    return value === null || value === undefined ? [] : [String(value)];
  };
  // What the case's own last action named: a wait for the request it sends goes on with it.
  let actedOn = '';
  const interrupted = async (value: StepValue): Promise<void> => {
    if (handling || !config.interruptions?.length) return;
    const d = await device();
    const about = JSON.stringify(value ?? '').toLowerCase();
    const shown = shownWords(value).join('\n').toLowerCase();
    for (const [n, one] of config.interruptions.entries()) {
      const named =
        typeof one.see === 'string'
          ? one.see.replace(/^#/, '')
          : String((one.see as { text?: string; testId?: string }).text ?? (one.see as { testId?: string }).testId ?? '');
      const target = typeof one.see === 'string' ? parseTarget(one.see) : (one.see as Target);
      // `{ text, contains: true }`, as app.see takes it: any element whose text holds it.
      const part = typeof one.see === 'object' && 'text' in one.see && one.see.contains === true ? one.see.text : undefined;
      const lookUp = async () =>
        part ? (presented(await d.screen()).find((e) => says(e, part)) ?? null) : ((await d.server.call('find', target).catch(() => null)) as Element | null);
      const found = await lookUp();
      if (!found || found.hidden) continue;
      const which = `cases.interruptions[${n}] (${typeof one.see === 'string' ? one.see : JSON.stringify(one.see)})`;
      if (named && about.includes(named.toLowerCase())) {
        noteInterruption(`${which} was on screen and left alone: this step names it`);
        continue;
      }
      if (one.unless && new RegExp(one.unless, 'i').test(shown)) {
        noteInterruption(`${which} was on screen and left alone: this step's words match its unless /${one.unless}/`);
        continue;
      }
      // The case answered it itself (typed the passcode) and waits for the request that sends: answered again on its
      // way out, the keys would land on the next screen.
      const forRequest = !shown && !!value && typeof value === 'object' && 'request' in value;
      if (forRequest && actedOn && ((named && actedOn.includes(named.toLowerCase())) || (one.unless && new RegExp(one.unless, 'i').test(actedOn)))) {
        noteInterruption(`${which} was on screen and left alone: the case's last action was on it`);
        continue;
      }
      const did = one.do.map((step) => (typeof step === 'string' ? step : (Object.keys((step ?? {}) as object)[0] ?? '?'))).join(', ');
      log(`  ⤷ ${which} was on screen: ran ${did}`);
      noteInterruption(`${which} came up during this step and ran ${did}`);
      handling = true;
      try {
        // Presses made to clear it (a passcode keypad) are no way through the app: the connection does not learn them as edges.
        const unlearned = (d as { unlearned?: <T>(fn: () => Promise<T>) => Promise<T> }).unlearned;
        await (typeof unlearned === 'function' ? unlearned.call(d, () => performAll(one.do)) : performAll(one.do));
      } catch (error) {
        const still = await lookUp();
        if (still && !still.hidden) throw error;
      } finally {
        handling = false;
      }
    }
  };

  const routeStayed = async (d: Device): Promise<void> => {
    const visit = waitedRoute;
    if (!visit) return;
    visit.checked = true;
    const shown =
      visit.since === undefined
        ? await d.screen().catch(() => undefined)
        : await d.trace(visit.since).then(
            (t) => {
              const last = [...t.events].reverse().find((e) => e.kind === 'route');
              return last?.kind === 'route' ? last : undefined;
            },
            () => undefined,
          );
    if (!shown?.route || [shown.route, ...(shown.path ?? [])].includes(visit.route)) return;
    waitedRoute = undefined;
    routeLeft = visit.route;
    warn(
      `app.wait ${visit.route} passed on a visit: ${Date.now() - visit.at} ms later the app was on ${shown.route}, where the steps after the wait ran; \`app.see "route: ${visit.route}"\` after them checks the screen stays`,
    );
  };

  /** Whether all that changed since `before` keeps changing with nobody touching the screen. */
  const changedAlone = async (d: Device, before: Map<string, string> | undefined, now: Screen): Promise<boolean> => {
    const since = before && reworded(before, wordsOf(now));
    if (!since) return false;
    await sleep(OWN_CHANGE_MS);
    const later = await d.screen().catch(() => undefined);
    // No word changed, yet it rendered: a highlight the press left, unless it goes on rendering untouched.
    if (!since.length) return !!later && later.commit !== now.commit;
    const own = later && reworded(wordsOf(now), wordsOf(later));
    return !!own && since.every((name) => own.includes(name));
  };
  /**
   * The last press, when it was not pressed again yet and the app did nothing after it: no screen, no request that
   * changes data. `still`: its own target must also be on screen still, uncovered and taking touches, for a step that
   * looked for something a press may open without a new screen (a sheet, a row): one that opened anything over it
   * was not lost. `request`: nothing the app sent since matched it.
   */
  const lostPress = async (d: Device, also: { still?: boolean; request?: string } = {}): Promise<NonNullable<typeof lastPress> | undefined> => {
    const last = lastPress;
    if (!last || last.retried || last.from === undefined || away) return undefined;
    const trace = await d.trace(last.from).catch(() => undefined);
    if (!trace || trace.events.some((e) => e.kind === 'route')) return undefined;
    const sent = await d.requests(last.requestFrom).catch(() => undefined);
    if (!sent || sent.requests.some((r) => r.method.toUpperCase() !== 'GET' && r.method.toUpperCase() !== 'HEAD')) return undefined;
    // An app keeps its last requests only: after this many, what the press sent may be gone from the log, and pressed
    // again it could send a payment twice.
    if (sent.requests.length >= MOST_REQUESTS_KEPT) return undefined;
    // Before a request wait, a press that sent anything at all did something: only one that sent nothing is lost.
    if (also.request && sent.requests.length) return undefined;
    // One that changed what the screen says (a digit typed on a keypad) did too: made again, it would type it twice.
    if (also.request && last.shown) {
      const now = await d.screen().catch(() => undefined);
      if (now && reworded(last.shown, wordsOf(now))?.length && !(await changedAlone(d, last.shown, now))) return undefined;
    }
    if (also.still) {
      // Without a new screen, only a press after which nothing rendered, or only what renders on its own, is known to
      // be lost: one that changed a count or a highlight did its work, and a second press would do it twice.
      const now = last.commit === undefined ? undefined : await d.screen().catch(() => undefined);
      if (!now || (now.commit !== last.commit && !(await changedAlone(d, last.shown, now)))) return undefined;
      const target = targetIn(targetParams(last.value));
      const there = target && !('x' in target) ? ((await d.server.call('find', target).catch(() => null)) as Element | null) : null;
      if (!there || there.hidden || there.covered) return undefined;
    }
    return last;
  };
  /**
   * After a step that needed the last press's effect failed and that press did nothing: pressed once more, as a person
   * would, and the step tried again (`again`), with a warning naming the lost press. `then` says what the step saw once
   * it passed (`reached Card.Intro`), `wants` what the press should lead to.
   */
  const pressAgain = async (
    d: Device,
    error: unknown,
    lost: NonNullable<typeof lastPress> | undefined,
    words: { after: string; wants: string },
    again: () => Promise<unknown>,
  ): Promise<void> => {
    if (!lost) throw error;
    const said = label({ verb: 'app.press', value: lost.value });
    // Listed only now: sent by the press and answered after it was taken for lost.
    const listed = (await d.requests().catch(() => undefined))?.requests ?? [];
    const late = listed.find((r) => r.id > (lost.requestFrom ?? Number.POSITIVE_INFINITY) && !['GET', 'HEAD'].includes(r.method.toUpperCase()));
    if (late)
      throw new Error(
        `${(error as Error).message}; the press before it (step ${lost.n}, ${said}) sent ${late.method.toUpperCase()} ${late.url}, answered ${late.status ?? 'nothing yet'}, without leading to ${words.wants}`,
      );
    lost.retried = true;
    const before = Math.max(0, ...listed.map((r) => r.id));
    try {
      await interrupted(lost.value);
      await press(lost.value);
      await timed('settle', () => d.idle({ quietMs: 50, timeoutMs: 400 }).catch(() => undefined));
      await again();
    } catch {
      const since = await d.requests(before).catch(() => undefined);
      const wrote = since?.requests.find((r) => !['GET', 'HEAD'].includes(r.method.toUpperCase()));
      if (wrote)
        throw new Error(
          `${(error as Error).message}; the press before it (step ${lost.n}, ${said}) was lost (it changed no screen and sent no request that changes data), and pressed once more it sent ${wrote.method.toUpperCase()} ${wrote.url}, answered ${wrote.status ?? 'nothing yet'}, without leading to ${words.wants}`,
        );
      // An intro's cards or a carousel go on in place: the press worked, and the screen asked for comes after the last.
      const next = lost.shown && newText(lost.shown, await d.screen().catch(() => undefined));
      throw new Error(
        `${(error as Error).message}; the press before it (step ${lost.n}, ${said}) ${
          next
            ? `stayed on this screen and changed what it shows (now ${JSON.stringify(next)}), as the next card of an intro or the next question of a form does: press on until the last one`
            : `changed no screen and sent no request that changes data, and pressing it once more did not either: check that its target leads to ${words.wants}`
        }`,
      );
    }
    why = undefined;
    warn(
      `${said} (step ${lost.n}) was lost: the app stayed on its screen and sent nothing that changes data, so it was pressed once more and then ${words.after}. A press on a screen still loading or re-rendering is dropped: wait for it first (app.idle, or app.wait for its last element)`,
    );
  };
  const app = async (name: string, written: StepValue): Promise<'skipped' | undefined> => {
    const value = ['press', 'wait', 'see', 'type', 'swipe'].includes(name) ? hoistTarget(name, written) : written;
    const params = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
    const objectTarget = ['press', 'wait', 'see', 'type', 'swipe'].includes(name) ? objectTargetProblem(`app.${name}`, value) : undefined;
    if (objectTarget) throw new Error(objectTarget);
    const d = await device();
    // An app in the background has no connection to answer with: the step that brings it back must still run.
    const lastSeq = () =>
      away
        ? Promise.resolve(undefined)
        : d.trace().then(
            (t) => {
              harvest(t, d);
              return t.last;
            },
            () => undefined,
          );
    await timed('marks', async () => {
      mark ??= await lastSeq();
      if (!LOOKING.has(name)) actedFrom = await lastSeq();
      if (options.routes && stepAt >= 0 && actedAt[stepAt] === undefined && !LOOKING.has(name))
        actedAt[stepAt] = actedFrom === undefined ? undefined : actedFrom + routeTrace.offset;
      // An interruption handled inside a wait is not the action the wait is about.
      if (!away && ((!LOOKING.has(name) && !handling && macroDepth === 0) || requestsAfter === undefined)) await markRequests(d).catch(() => undefined);
    });
    if (!LOOKING.has(name) && name !== 'press' && name !== 'idle') lastPress = undefined;
    if (waitedRoute && !away) {
      const what = typeof value === 'string' ? value : String(params?.what ?? params?.target ?? '');
      const acting = !LOOKING.has(name);
      // A wait for the next screen expects the app to move on: a splash waited for, then the screen after it.
      if (name === 'wait' && isRoute(what)) waitedRoute = undefined;
      else if (acting || !waitedRoute.checked) await routeStayed(d);
      if (acting) waitedRoute = undefined;
    }
    if (!LOOKING.has(name)) {
      routeLeft = undefined;
      if (!handling) actedOn = shownWords(value).join('\n').toLowerCase();
    }
    if (options.hostLog && !LOOKING.has(name)) {
      const opened = name === 'back' ? browsersOpened(options.hostLog, actionMark).at(-1) : undefined;
      if (opened)
        warn(
          `app.back went back in the app, not in the in-app browser the action before it opened (${opened}): FastSim draws none and tells the app it was closed. To stay on the screen that opened it, leave this app.back out`,
        );
      actionMark = logMark(options.hostLog);
    }
    switch (name) {
      case 'press': {
        await interrupted(value);
        const from = actedFrom;
        const outcome = await press(value).catch(async (error: unknown) => {
          // A target the press before should have brought (a sheet's button) that never came, after a press that did
          // nothing at all: that press was lost, and is pressed once more before this one is tried again.
          if (!/^No element matches|never in the tree/.test((error as Error).message ?? '')) throw error;
          let pressed: 'skipped' | undefined;
          const lost = await lostPress(d, { still: true });
          await pressAgain(
            d,
            error,
            lost,
            { after: `${label({ verb: 'app.press', value })} found its target`, wants: label({ verb: 'app.press', value }).replace(/^app\.press /, '') },
            async () => {
              pressed = await press(value);
            },
          );
          return pressed;
        });
        lastPress =
          outcome === 'skipped' ? undefined : { value, n: steps.length + 1, from, requestFrom: requestBeforePress, commit: pressedCommit, shown: pressShown };
        // One touch, one render: the next step reads what this one caused.
        await timed('settle', () => d.idle({ quietMs: 50, timeoutMs: 400 }).catch(() => undefined));
        if (outcome !== 'skipped' && pressedBusy && !away) {
          const before = pressedBusy;
          pressedBusy = undefined;
          const [after, sent] = await Promise.all([d.screen().catch(() => undefined), d.requests().catch(() => undefined)]);
          const asked = (sent?.requests ?? []).some((r) => r.id > before.lastRequest);
          if (after && !asked && after.route === before.route && contentOf(after) === before.content) {
            const said = label({ verb: 'app.press', value });
            noEffect = { n: steps.length + 1, step: said };
            warn(
              `${said} came while the screen still loaded (${before.inFlight || 'its'} request${before.inFlight === 1 ? '' : 's'} in flight) and changed nothing: no new screen, request or text. If the next step fails, wait for what the screen loads first (app.wait for its last element, or app.idle) and press then`,
            );
          }
        } else if (outcome !== 'skipped' && !away && pressedCommit !== undefined && requestBeforePress !== undefined) {
          const ignored = await pressIgnored(d, pressedCommit, requestBeforePress);
          if (ignored) {
            const said = label({ verb: 'app.press', value });
            noEffect = { n: steps.length + 1, step: said };
            warn(
              `${said} changed nothing: the app rendered nothing and sent no request in the ${IGNORED_PRESS_MS / 1000} s after it (a touch it ignored mid-transition, a control that does nothing yet, or one whose effect is native only). If the next step fails, this press is the likely cause: wait for what the screen is doing first (app.wait, app.idle) and press then`,
            );
          }
        }
        return outcome;
      }
      case 'type':
      case 'swipe': {
        await interrupted(value);
        // A field that arrives with its screen (a code input that mounts a moment after the keyboard) takes
        // what is typed only once it is there: under load that moment is longer than the step's own wait.
        const field = name === 'type' && params ? targetIn(params) : undefined;
        // A point is where the case asked to type, as with a press: there is no field to find there, so a wait for one
        // would run its whole timeout.
        // Keys with no field named go to whichever has the focus: not while the screen a press asked for still arrives.
        if (name === 'type' && !field && helloOf(d)?.native) await timed('settle', () => d.idle({ quietMs: 100, timeoutMs: 800 }).catch(() => undefined));
        if (field && !('x' in field))
          await timed('target', async () => {
            const waitMs = typeof params?.timeoutMs === 'number' ? params.timeoutMs : 5000;
            const until = Date.now() + waitMs;
            const native = !!helloOf(d)?.native;
            let seen: Element | null = null;
            let was: string | undefined;
            let still = 0;
            for (;;) {
              seen = (await d.server.call('find', field).catch(() => null)) as Element | null;
              const at = seen ? JSON.stringify(seen.frame) : undefined;
              const held = fieldHeldBy(seen, { native, moving: was !== undefined && at !== was });
              still = at !== undefined && at === was ? still + 1 : 0;
              was = at;
              if (!held) break;
              // In a control that focuses it when pressed (a code input under its digits), once it stands still: the
              // agent presses there, as a person does. The focus it may take by itself comes in the looks before.
              if (native && still >= INERT_STILL_LOOKS && seen?.kind === 'input' && seen.hidden === 'inert' && (await pressableAround(d, seen))) break;
              if (Date.now() >= until) {
                // Keys sent now would reach no field: a device types only into the focused one, and this one can
                // neither be tapped nor holds the focus.
                if (native && seen?.kind === 'input' && seen.hidden === 'inert' && !seen.focused)
                  throw new Error(
                    `${'testId' in field ? `#${field.testId}` : 'text' in field ? JSON.stringify(field.text) : JSON.stringify(field)} ${held} for ${waitMs / 1000} s and never took the focus, so the keys would reach no field and nothing was typed: wait for its screen to land first (app.wait for something on it), or press what is drawn over the field to focus it, then type`,
                  );
                slowBecause = held;
                break;
              }
              await d.idle({ quietMs: 50, timeoutMs: 200 }).catch(() => sleep(100));
            }
            // A device's field may still be sliding in with its screen; a host's is where it will be once it is listed.
            if (native) await d.idle({ quietMs: 100, timeoutMs: 800 }).catch(() => undefined);
          });
        const swiped = name === 'swipe' && params ? targetIn(params) : undefined;
        const before = swipeScreen;
        swipeScreen = undefined;
        const lookup =
          swiped && !('x' in swiped)
            ? await timed('target', () =>
                landedForSwipe(d, swiped, typeof params?.timeoutMs === 'number' ? params.timeoutMs : params?.optional === true ? OPTIONAL_SWIPE_MS : undefined),
              )
            : undefined;
        if (name === 'swipe' && params?.optional === true && (!lookup || (lookup.hidden && lookup.hidden !== 'inert'))) return 'skipped';
        const { timeoutMs: _timeout, ...typed } = params ?? {};
        const act = () =>
          timed('action', () => cli(argvFor(find(name)!, name === 'type' && params ? (typed as StepValue) : withoutOptional(value), isKnownRoute)));
        await act();
        if (swiped && lookup && before && helloOf(d)?.native && (await sweptPast(d, swiped, lookup, before, String(params?.direction)))) {
          await timed('target', () => landedForSwipe(d, swiped));
          await act();
          warn(`${label({ verb: 'app.swipe', value })} was made twice: its target was still sliding into place under the first, which did nothing`);
        }
        // A pager on a device keeps moving after the finger lifts, and swallows a swipe sent into that momentum.
        if (name === 'swipe' && onWallClock(d)) await timed('settle', () => settleOnWallClock(d, SWIPE_SETTLE_MS));
        return undefined;
      }
      case 'see': {
        const unread = lookProblem('app.see', value);
        if (unread) throw new Error(unread);
        await timed('look', () => see(value));
        return undefined;
      }
      case 'dump': {
        const unread = dumpProblem(value);
        if (unread) throw new Error(unread);
        // Printed as a failure prints its screen, and the case goes on: a look mid-case costs no failed run, and no
        // scroll (a check's search may close a sheet or leave the screen).
        await timed('look', async () => {
          await d.idle({ quietMs: 150, timeoutMs: 2000 }).catch(() => undefined);
          const [screen, sent] = await Promise.all([d.screen(), d.requests(dumpedRequest).catch(() => undefined)]);
          const made = sent?.requests ?? [];
          if (made.length) dumpedRequest = Math.max(...made.map((r) => r.id));
          const hello = helloOf(d);
          const requests = made.map((r) => {
            // Without the reason, a `0` reads as the app's failure or the backend's.
            const unsent = hello?.native && hello.commands?.includes('clock') && neverSent(r, base.config.network?.allow);
            return `${requestLine(r)}${unsent ? ' (never sent: this host reaches only this machine; app.mock answers it, or network.allow names its host)' : ''}`;
          });
          const listing = describeScreen(screen, { limit: Number.POSITIVE_INFINITY, frames: params?.points === true, all: params?.all === true });
          dumps.push({
            // Counted as the report counts them: a setup made ahead (`prepared`) is in it.
            step: firstRun + stepAt + 1,
            of: firstRun + todo.length,
            screen: listing,
            ...(requests.length ? { requests } : {}),
            ...(params?.verbose === true ? { whole: true } : {}),
          });
          const printed = describeScreen(screen, {
            limit: params?.verbose === true ? Number.POSITIVE_INFINITY : 120,
            frames: params?.points === true,
            all: params?.all === true,
          });
          log(`  📋 app.dump at step ${firstRun + stepAt + 1}:\n${printed.replace(/^/gm, '      ')}`);
        });
        return undefined;
      }
      case 'requests':
        mark = (await d.trace()).last;
        await markRequests(d, true);
        return undefined;
      case 'wait': {
        // The wait for a target or a route, as written (not a request, a time, or part of a text).
        const waitFor = async (what: string): Promise<void> => {
          const since = isRoute(what) && actedFrom !== undefined ? { since: actedFrom } : {};
          const named = [params?.target, ...(Array.isArray(params?.anyOf) ? params.anyOf : [])].filter((t): t is string => typeof t === 'string');
          if (named.some((t) => isRoute(t) && !isKnownRoute(t))) await learnRoutes(d);
          if (config.interruptions?.length) {
            const asked: Record<string, unknown> = { ...(typeof value === 'string' ? { what: value } : (params ?? {})), ...since };
            const deadline = Date.now() + (typeof asked.timeoutMs === 'number' ? asked.timeoutMs : 10_000);
            for (;;) {
              await interrupted(value);
              const left = deadline - Date.now();
              const outcome = await timed('wait', () =>
                execute(argvFor(find('wait')!, { ...asked, timeoutMs: Math.max(Math.min(left, 1000), 100) } as StepValue, isKnownRoute), base),
              );
              if (!outcome.error && outcome.code === 0) {
                partOfAnyOf(outcome.json);
                break;
              }
              if (Date.now() >= deadline) {
                why = outcome.why;
                throw new Error(outcome.error ?? outcome.text ?? 'wait failed');
              }
            }
          } else
            partOfAnyOf(
              (
                await timed('wait', () =>
                  cli(
                    argvFor(
                      find('wait')!,
                      'since' in since ? { ...(typeof value === 'string' ? { what: value } : (params ?? {})), ...since } : value,
                      isKnownRoute,
                    ),
                  ),
                )
              ).json,
            );
          // A screen that just arrived on a device is still sliding in, which no render shows: a press then lands on the one it left.
          if (onWallClock(d) && isRoute(what)) await timed('settle', () => settleOnWallClock(d, ROUTE_SETTLE_MS));
          if (isRoute(what) && params?.gone !== true) waitedRoute = { route: routeOf(what), at: Date.now(), since: actedFrom, checked: false };
        };
        const partOfAnyOf = (json: unknown) => {
          const part = (json as { part?: unknown } | undefined)?.part;
          if (typeof part === 'string') warn(`app.wait anyOf ${part}: if that is not the one, write its whole label or its testID`);
        };
        startTrail();
        if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) await timed('wait', () => sleep(Number(value)));
        // Part of a text or testID (`contains`): waited for as `app.see` checks it, for as long as a wait waits, and
        // without the scroll a check makes unless it asks for one.
        else if (params && waitsLikeSee(value)) {
          const unread = lookProblem('app.wait', value);
          if (unread) throw new Error(unread);
          const { gone, what, timeout, timeoutMs, scroll, ...look } = params;
          const ms = typeof timeoutMs === 'number' ? timeoutMs : typeof timeout === 'number' ? timeout : 10_000;
          await timed('wait', () =>
            see({
              ...look,
              ...(typeof what === 'string' && look.target === undefined ? { target: what } : {}),
              ...(gone === true ? { absent: true } : {}),
              scroll: scroll === true,
              timeoutMs: ms,
            } as StepValue),
          );
        }
        // Entries the agent's list cannot hold (`{ testId, text }`, `contains`): each read as app.see reads one target.
        else if (params && anyOfLooks(value)) {
          const problem = anyOfProblem(value);
          if (problem) throw new Error(problem);
          await timed('wait', () => waitAnyOfLooks(params));
        }
        // A request the app makes only once a prompt is answered (a passcode before a payment) waits on the interruption.
        else if (params?.request) {
          const request = String(params.request);
          await timed('wait', () => waitForRequest(params, () => interrupted(value))).catch(async (error: unknown) => {
            // The press before it sent nothing, the request included: it was lost, as before a route wait.
            const lost = await lostPress(d, { request });
            await pressAgain(d, error, lost, { after: `sent ${request}`, wants: request }, () =>
              timed('wait', () => waitForRequest(params, () => interrupted(value))),
            );
          });
        } else {
          const what = typeof value === 'string' ? value : String(params?.what ?? params?.target ?? '');
          try {
            await waitFor(what);
          } catch (error) {
            // A press that landed while the screen was still settling (a busy screen re-rendering) is lost: the app
            // stays where it was, opens nothing and sends nothing that changes data. Pressed once more, as a person
            // would. A target waited for (not a route) may come without a new screen, so the press's own target must
            // still be there, uncovered, for the press to count as lost.
            const route = isRoute(what);
            const lost = params?.gone !== true ? await lostPress(d, { still: !route }) : undefined;
            await pressAgain(d, error, lost, { after: route ? `reached ${what}` : `showed ${what}`, wants: what }, () => waitFor(what));
          }
        }
        // A wait is where an unexpected sheet shows up most: one a screen opens on arrival, after the wait's own last
        // look. It is handled before the next step reads, whatever kind of wait this was (a route, a request, time).
        if (config.interruptions?.length && !away) {
          await d.idle({ quietMs: 150, timeoutMs: 1000 }).catch(() => undefined);
          await interrupted(value);
        }
        return undefined;
      }
      case 'nav': {
        const route = leafOf(routeOf(typeof value === 'string' ? value : String(params?.route)), params?.params);
        await timed('action', () => cli(argvFor(find('nav')!, value)));
        // A navigator's own name is reached once the focused screen is inside it; an agent from before 0.7.7 only
        // compares the focused screen, so its timeout is checked against the path.
        await timed('wait', () =>
          d.waitFor({ route, timeoutMs: 8000 }).catch(async (error: unknown) => {
            const path = (await d.screen().catch(() => undefined))?.path;
            if (!path?.includes(route)) throw error;
          }),
        );
        await timed('settle', () => d.idle({ quietMs: 300, timeoutMs: 8000 }));
        return undefined;
      }
      case 'notification': {
        const n = pushOpenOf(params ?? {});
        if (params?.cold !== true) {
          // A notification is opened from outside the app: an app in the background comes to the front with the tap.
          if (away || backgrounded) await timed('action', () => cli(argvFor(find('os appstate')!, { state: 'active' })));
          backgrounded = false;
          await timed('action', () => openNotification(d, n));
          await timed('settle', () => d.idle({ quietMs: 150, timeoutMs: 2000 }).catch(() => undefined));
          return undefined;
        }
        if (onWallClock(d)) throw new HostLacks('launch from a notification', PHONE_COLD.slice(1, -1));
        // The host keeps it for the next launch; a host started again for the launch gets it in its environment.
        await timed('action', () => launchFromNotification(d, n));
        log(`  ↺ ${await timed('relaunch', () => relaunch(notificationLaunch(n)))}`);
        backgrounded = false;
        return undefined;
      }
      case 'call':
        await timed('action', () => call(params));
        return undefined;
      case 'relaunch':
        log(`  ↺ ${await timed('relaunch', relaunch)}`);
        return undefined;
      case 'run': {
        const flow = typeof value === 'string' ? value : String(params?.flow);
        const file = path.isAbsolute(flow) ? flow : path.resolve(config.base ?? base.root, config.flows ?? 'flows', flow);
        const vars = Object.entries((params?.vars ?? {}) as Record<string, unknown>).flatMap(([k, v]) => ['--var', `${k}=${String(v)}`]);
        const outcome = await execute(['run', file, ...vars], base);
        if (outcome.error || outcome.code !== 0) {
          why = outcome.why;
          const failed = (outcome.json as { failed?: { step: number; of: number; label: string; error: string } } | undefined)?.failed;
          if (!failed) throw new Error(outcome.error || outcome.text || `run ${flow} failed`);
          // Said as a macro's step is: `in passcode.json step 3/3 waitFor {…}: <why>`.
          throw Object.assign(new Error(failed.error), { macroSteps: [`${path.basename(file)} step ${failed.step}/${failed.of} ${failed.label}`] });
        }
        return undefined;
      }
      case 'events':
        await collect(steps.length + 1);
        await d.command('events', { clear: true });
        buffer = [];
        await sdkAnswer(d, true);
        told = [];
        if (eventsFrom !== undefined) eventsFrom = await lastRequest(d).catch(() => eventsFrom);
        return undefined;
      case 'event': {
        const unread = lookProblem('app.event', value);
        if (unread) throw new Error(unread);
        await see({ ...(params ?? {}), event: typeof value === 'string' ? value : params?.name, name: undefined } as StepValue);
        return undefined;
      }
      default: {
        const command = find(name) ?? find(`os ${name}`);
        if (!command) throw new Error(`app.${name} is not a step: Lynkeus has no command ${name}, and the project declares no macro for it`);
        let setFrom: number | undefined;
        if (name === 'mock') {
          mocksSet = true;
          setFrom = await lastRequest(d).catch(() => undefined);
          if (mockedFrom === undefined) mockedFrom = setFrom;
        }
        // A case's rule is the case's until it ends (the runner clears them before and after each case): an app reset
        // inside it (a sign-in macro calling the app's `reset`) must not drop it on a host, as it does not on a device
        // (otherwise a sign-in macro drops the case's mock and the request goes to the network).
        const maybe = name === 'mock' && params?.optional === true;
        const kept = name !== 'mock' ? value : stickyMock(command, withoutOptional(value));
        const argv = argvFor(command, kept, isKnownRoute);
        if (name === 'mock' && (argv.includes('--release') || argv.includes('--clear'))) await noteGivenUp();
        await timed('action', () => cli(argv));
        if (name === 'mock') {
          await watchPushes(d, argv);
          caseMocks = argv.includes('--clear') ? [] : argv.includes('--list') ? caseMocks : [...caseMocks, argv];
          if (argv.includes('--clear')) ruleSetAt.clear();
          const key = ruleKeyOf(argv);
          if (key) maybe ? optionalRules.add(key) : optionalRules.delete(key);
          const onSocket = argv.includes('--socket')
            ? socketKey(argv[argv.indexOf('--socket') + 1], argv.includes('--message') ? argv[argv.indexOf('--message') + 1] : undefined)
            : undefined;
          if (onSocket) maybe ? optionalRules.add(onSocket) : optionalRules.delete(onSocket);
          if (key && !argv.includes('--list') && !argv.includes('--release')) {
            ruleSetAt.set(key, { from: setFrom });
            writtenAs.set(key, argv[argv.indexOf('mock') + 1]!);
          }
        }
        if (name === 'appstate') {
          away = (params?.state ?? value) === 'background' && onWallClock(d);
          backgrounded = (params?.state ?? value) === 'background';
        }
        return undefined;
      }
    }
  };

  const shell = async (value: StepValue): Promise<void> => {
    const params = typeof value === 'string' ? { run: value } : ((value ?? {}) as Record<string, unknown>);
    // A stopped run takes its command down with it.
    const { stdout } = await run(String(params.run), { cwd: config.base ?? base.root, env: process.env, timeout: 120_000, signal: options.signal });
    if (typeof params.as !== 'string') return;
    const json = /\{[\s\S]*\}/.exec(stdout)?.[0];
    scope[params.as] = json ? JSON.parse(json) : { out: stdout.trim() };
  };

  /**
   * Starts the app again as a fresh case finds it: the host started again where the run started one for the case, the
   * app terminated and launched on a simulator or an emulator, and mounted again (`reset`) on a host it did not start.
   * The native mocks of the config are sent again; the case's own mocks went with the app on a device.
   */
  const relaunch = async (launch?: NotificationLaunch): Promise<string> => {
    let how: string;
    // The trace goes with the process: what it holds of the case is read before it starts over.
    await gather();
    await noteAnswered();
    // The same process goes on, and so does its film.
    const remounted = !!options.remount && (await options.remount());
    if (remounted) how = 'mounted the app again (the host is kept for the run)';
    else if (options.relaunch) {
      if (hostFilm.on && hostFilm.file) {
        const file = hostFilm.file;
        const d = await device();
        const stopped = (await d.command('record', { stop: true }).catch(() => undefined)) as { bytes?: unknown } | undefined;
        if (!fs.existsSync(file) && typeof stopped?.bytes === 'number' && stopped.bytes > 0) await fetchFilm(d, file, stopped.bytes);
        const checked = checkFilm(file);
        clearFilmLeftovers(file);
        // Filmed before the case's first step started the host again, it is only the screen the case began on.
        if ('seconds' in checked && steps.length > 0) {
          const part = file.replace(/\.mp4$/, `.${hostFilm.parts.length + 1}.mp4`);
          fs.renameSync(file, part);
          hostFilm.parts.push({ file: part, from: hostFilm.from ?? 0, to: steps.length });
        } else fs.rmSync(file, { force: true });
        hostFilm.on = false;
        hostFilm.from = steps.length;
      }
      // The case's rules go with the new host, in force before the app's first request; sent again below, they are
      // taken over rather than set twice.
      await options.relaunch({ ...(launch ? { LYNKEUS_LAUNCH_NOTIFICATION: JSON.stringify(launch) } : {}), ...netMocksEnv(caseMocks) });
      how = 'started the host again';
      // A check after it about what was saved would pass or fail on nothing.
      if (options.forgetsStorage)
        warn(
          `this host starts the relaunched app with empty storage, unlike a device: what the case checks about saved state after app.relaunch (a session, a setting) proves nothing; ${options.forgetsStorage}`,
        );
    } else {
      const d = await device();
      if (onWallClock(d)) {
        await d.relaunch();
        how = 'relaunched the app';
      } else if (helloOf(d)?.commands?.includes('relaunch')) {
        // A FastSim host the run did not start runs the app over in its own process, what it stored kept.
        await startAppAgain(d, undefined);
        how = 'relaunched the app';
      } else {
        await d.command('reset', { relaunch: true }).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          if (!/no command reset registered|Unknown method reset/.test(message)) throw error;
          throw new Error(
            'Unknown method relaunch (this host cannot start the app again by itself: run the case with host_command, which starts a host per case and again for a relaunch)',
          );
        });
        how = 'mounted the app again';
      }
    }
    away = false;
    requestsAfter = 0;
    const d = await device();
    let judgeEscapes: (() => Promise<void>) | undefined;
    // A host that mounts the app again keeps the case's rules (they are sticky); a new process has none.
    if (how === 'relaunched the app' || how === 'started the host again') {
      // The new process asked for what it needs at start before the rules were back: a miss told for those is no
      // mismatch of the rule's path.
      givenUp.clear();
      const early = caseMocks.length
        ? await d.requests().then(
            (r) => r.requests,
            () => undefined,
          )
        : undefined;
      const from = early && Math.max(0, ...early.map((r) => r.id));
      for (const argv of caseMocks) {
        await cli(argv).catch((error: unknown) =>
          warn(`the case's ${argv.join(' ')} could not be set again after the relaunch: ${(error as Error).message.split('\n')[0]}`),
        );
        await watchPushes(d, argv);
        const key = ruleKeyOf(argv);
        if (key) ruleSetAt.set(key, { from, again: true });
      }
      if (early?.length) {
        const listed = await listMocks(d);
        // The app's agent marks a request as mocked only once it is answered: one still on its way is judged after the
        // app has settled, and one that has no answer even then is not called the server's.
        judgeEscapes = async () => {
          const now = await d.requests().catch(() => undefined);
          const answered = early.map((r) => now?.requests.find((n) => n.id === r.id) ?? r).filter((r) => r.status !== undefined || r.error !== undefined);
          const escaped = describeEscapes([...(listed?.rules ?? []), ...(listed?.holds ?? []), ...(listed?.patches ?? [])], answered, listed?.held ?? []);
          if (escaped) warn(escaped);
        };
      }
    }
    // A remount in a kept host is the reset between cases, and takes its quiet: modules, fonts and i18n are loaded already.
    await d.idle({ quietMs: remounted ? 100 : 300, timeoutMs: 8000 }).catch(() => undefined);
    await judgeEscapes?.();
    if (config.nativeMocks) await d.command('nativeMocks', { replace: config.nativeMocks }).catch(() => undefined);
    await sendShapes();
    if (hostFilm.start && !hostFilm.on) hostFilm.on = await hostFilm.start();
    return how;
  };

  /** A host's film once stopped: fetched when the host is on another machine, then whether it plays (a warning when not). */
  /** The parts of a film a relaunch cut, joined into `film` with each step's second moved along; false when it cannot be. */
  const joinParts = async (film: string, segments: Part[]): Promise<boolean> => {
    const lengths = segments.map((p) => filmSeconds(p.file));
    const together = `${film.replace(/\.mp4$/, '')}.joined.mp4`;
    if (
      lengths.some((l) => l === undefined) ||
      !(await (options.joinFilms ?? ffmpegJoin)(
        segments.map((p) => p.file),
        together,
      ))
    )
      return false;
    if ('missing' in checkFilm(together)) {
      fs.rmSync(together, { force: true });
      return false;
    }
    for (const p of segments) fs.rmSync(p.file, { force: true });
    fs.renameSync(together, film);
    const startsAt = segments.map((_, i) => lengths.slice(0, i).reduce<number>((sum, l) => sum + l!, 0));
    steps.forEach((step, n) => {
      if (step.videoS === undefined) return;
      const i = segments.findIndex((p) => n >= p.from && (n < p.to || p === segments.at(-1)));
      // A step whose part did not play has no second in the film; the step that relaunched goes on at its part's start.
      if (i < 0) delete step.videoS;
      else step.videoS = Math.round((startsAt[i]! + (n === segments[i]!.from && n > 0 ? 0 : step.videoS)) * 100) / 100;
    });
    report.video = film;
    return true;
  };

  const finishHostFilm = async (d: Device, file: string, stopped: { bytes?: unknown } | undefined): Promise<boolean> => {
    if (!fs.existsSync(file) && typeof stopped?.bytes === 'number' && stopped.bytes > 0) await fetchFilm(d, file, stopped.bytes);
    return keepFilm(file, checkFilm(file));
  };
  const keepFilm = (file: string, checked: ReturnType<typeof checkFilm>): boolean => {
    clearFilmLeftovers(file);
    if ('seconds' in checked) return true;
    fs.rmSync(file, { force: true });
    warn(`${NO_FILM}: ${checked.missing}`);
    return false;
  };

  // A macro is one step of the case: the requests it waits for are the ones it set off, from its first
  // action on, not only those of its last (`app.refresh` asks for a refresh, then waits for it to settle).
  let macroDepth = 0;
  const macro = async (steps: unknown[], value: StepValue, name: string): Promise<void> => {
    if (macroDepth === 0 && !handling) {
      const d = await device().catch(() => undefined);
      if (d) await markRequests(d);
    }
    macroDepth++;
    try {
      await runMacro(steps, value, name);
    } finally {
      macroDepth--;
    }
  };
  const runMacro = async (steps: unknown[], value: StepValue, name: string): Promise<void> => {
    const given = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { value };
    // A parameter that names an alias is that alias: `as: u` makes `{{param.as.user_id}}` the user's. A dotted one is a
    // part of it: `as: p.user`, for a fixture that answers the user one level down.
    const aliased = (v: string): unknown => {
      if (v in scope) return scope[v];
      const dot = v.indexOf('.');
      if (dot <= 0 || !(v.slice(0, dot) in scope)) return v;
      const part = dig(scope[v.slice(0, dot)], v.slice(dot + 1));
      return part === undefined ? v : part;
    };
    const param = Object.fromEntries(Object.entries(given).map(([k, v]) => [k, typeof v === 'string' ? aliased(v) : v]));
    const outer = scope.param;
    scope.param = param;
    try {
      await performAll(steps, param, name);
    } finally {
      scope.param = outer;
    }
  };

  /** A list of steps as a macro or an interruption writes them: a step, or a `do` block (one step or a list) under `when`, `unless` or `on`. */
  const performAll = async (steps: unknown[], param: Record<string, unknown> = {}, macroName?: string): Promise<void> => {
    // A macro's step that fails is named in the case's failure, which otherwise names only the macro.
    const run = async (step: Step, n: number) => {
      try {
        await perform(step);
      } catch (error) {
        if (macroName && error instanceof Error) {
          const inner = error as Error & { macroSteps?: string[] };
          const ran = filledValues.has(step) ? { ...step, value: filledValues.get(step)! } : step;
          inner.macroSteps = [`${macroName} step ${n}/${steps.length} ${label(ran)}`, ...(inner.macroSteps ?? [])];
        }
        throw error;
      }
    };
    for (const [i, raw] of steps.entries()) {
      const entry = raw as Record<string, unknown>;
      if (entry && typeof entry === 'object' && 'do' in entry) {
        const all = (v: unknown) => (Array.isArray(v) ? v : [v]).map(String);
        if ('when' in entry && !all(entry.when).every((c) => holds(c, param, ran))) continue;
        if ('unless' in entry && all(entry.unless).some((c) => holds(c, param, ran))) continue;
        if ('on' in entry && !(await ranHere(String(entry.on)))) continue;
        for (const inner of Array.isArray(entry.do) ? entry.do : [entry.do]) {
          // A block inside a block: its own conditions, then its steps.
          if (inner && typeof inner === 'object' && !Array.isArray(inner) && 'do' in inner) await performAll([inner], param, macroName);
          else await run(stepOf(inner), i + 1);
        }
      } else await run(stepOf(entry), i + 1);
    }
  };

  /**
   * `device` (a Simulator, an emulator, a phone), `headless` (the app in Node), `fastsim` (a FastSim host), `host`
   * (either host), a platform (`ios`, `android`: a device only; `fastsim:ios`, `headless:ios`: that host; `platform:ios`: any), or `has:<command>` for a host whose app registered that command (a hosted build often
   * has commands a store build does not); `!` in front turns any of them around. One case then carries the way each
   * host does a thing, and runs on all of them.
   */
  const runsHere = async (on: string): Promise<boolean> => {
    // Nested blocks: every condition around a step holds.
    if (on.includes('&')) {
      for (const one of on.split('&')) if (!(await runsHere(one.trim()))) return false;
      return true;
    }
    if (on.startsWith('!')) return !(await runsHere(on.slice(1)));
    const hello = helloOf(await device());
    const phone = onWallClock(await device());
    if (on === 'device') return phone;
    if (on === 'host') return !phone;
    // A FastSim host draws natively, with real layout and frames: it is not the Node host a headless step is for.
    if (on === 'headless') return !phone && !hello?.native;
    if (on === 'fastsim') return !phone && !!hello?.native;
    // As cases.targets names them: `ios` and `android` are a Simulator, emulator or phone, never a host that reports
    // that platform (an `exec: xcrun simctl …` step must not run headless). `platform:ios` is any of them.
    if (on === 'ios' || on === 'android') return phone && hello?.platform === on;
    if (on.startsWith('fastsim:')) return !phone && !!hello?.native && hello.platform === on.slice(8);
    if (on.startsWith('headless:')) return !phone && !hello?.native && hello?.platform === on.slice(9);
    if (on.startsWith('platform:')) return hello?.platform === on.slice(9);
    if (on.startsWith('has:')) {
      const name = on.slice(4);
      const live = await liveCommands(await device(), hello);
      const held = !!live?.includes(name);
      // Said when it matters: the app answers otherwise than its hello did, or the command is not there.
      if (!held || live?.length !== hello?.commands?.length)
        log(
          `  ℹ️ has:${name} is ${held} (the hello listed ${hello?.commands?.length ?? 'no'} commands, the app now ${live?.length ?? 'no'}${hello?.commands?.includes(name) ? '' : `; the hello had no ${name}`})`,
        );
      return held;
    }
    return hello?.platform === on;
  };

  // Each `on` condition as it came out: one skipped on every target of a run is said once for the run.
  const onSkipped: Record<string, number> = {};
  const onHeld = new Set<string>();
  const ranHere = async (on: string): Promise<boolean> => {
    const here = await runsHere(on);
    if (here) onHeld.add(on);
    else onSkipped[on] = (onSkipped[on] ?? 0) + 1;
    return here;
  };

  // Each step's value as it ran, its `{{alias.path}}` filled: what a failure says it looked for is that, not the template
  // (filled again, a `{{random.*}}` would draw another value).
  const filledValues = new WeakMap<Step, StepValue>();
  const perform = async (step: Step): Promise<'skipped' | undefined> => {
    if (step.on && !(await ranHere(step.on))) return 'skipped';
    ran.add(step.verb);
    if (!['assert', 'app.see', 'app.wait'].includes(step.verb)) inspected.clear();
    const value = interpolate(step.value, scope);
    filledValues.set(step, value);
    const custom = config.macros?.[step.verb];
    if (custom) {
      await macro(custom, value, step.verb);
      return undefined;
    }
    absentBefore = absentNow;
    absentNow = undefined;
    const outcome = await bounded(step, value, async () => {
      if (step.verb.startsWith('app.')) return app(step.verb.slice(4), value);
      if (step.verb === 'assert') return void (await assert(value, step.value));
      if (step.verb === 'exec') return void (await shell(value));
      return void (await fixture(step.verb, value, step.value));
    });
    if (step.verb.startsWith('app.') && outcome !== 'skipped') {
      if (ACTING.test(step.verb)) acted += 1;
      else if (step.verb !== 'app.see') replay.push({ verb: step.verb, value });
    }
    return outcome;
  };

  // What the case has done so far, for running it again after a system view: the steps that touched the app as a
  // person (which a relaunch would undo) and the ones that set it up (app commands, mocks, waits), which can run again.
  let acted = 0;
  const replay: Step[] = [];
  let systemCleared = false;
  /**
   * A system view over the app inside a case, not left from before it: iOS raises its Save Password sheet a moment after
   * a sign-in, so it can cover the case's first press once the case's own `reset` took the login form away. A password
   * prompt with words is answered "Not now"; one another process draws can only go with the app, so,
   * when the case has not touched the app yet, it is relaunched and what the case set up runs again. Answers whether
   * the step that failed on it should run again; once per case, on a phone or simulator only.
   */
  const clearedSystemView = async (step: Step, error: unknown, actedBefore: number, setUp: Step[]): Promise<boolean> => {
    if (systemCleared || options.dry || options.signal?.aborted) return false;
    // Only a step the agent itself said it could not touch: any other failure costs no read.
    if (!(error instanceof Error ? error.message : String(error)).includes(NOT_DRAWN)) return false;
    const d = await device().catch(() => undefined);
    if (!d?.server.connected || unreachable(d.server) || !onWallClock(d)) return false;
    const screen = await d.screen().catch(() => undefined);
    if (!screen?.system) return false;
    const words = screen.elements.filter((e) => e.system);
    const notNow = words.find((e) => e.kind === 'button' && NOT_NOW.test(e.text ?? ''));
    const what = label(step).trim();
    if (notNow && words.some((e) => PASSWORD.test(e.text ?? ''))) {
      if (acted !== actedBefore) return false;
      systemCleared = true;
      await d.press({ text: notNow.text! }).catch(() => undefined);
      await d.idle({ quietMs: 300, timeoutMs: 3000 }).catch(() => undefined);
      warn(`the system's prompt to save a password covered ${what}: pressed "${notNow.text}" and ran the step again`);
      return true;
    }
    if (words.length > 0 || acted > 0) return false;
    systemCleared = true;
    try {
      await relaunch();
      // The relaunch gives the app the case's mocks again itself: set twice, the first copy never matches, and the case
      // warned that a rule its requests used never matched.
      for (const s of setUp) if (s.verb !== 'app.mock') await bounded(s, s.value, () => app(s.verb.slice(4), s.value));
    } catch (again) {
      warn(
        `a view the app did not draw covered ${what}; relaunching the app and running the case's setup again failed: ${again instanceof Error ? again.message.split('\n')[0] : String(again)}`,
      );
      return false;
    }
    warn(
      `a view the app did not draw, which another process draws (iOS's Save Password prompt after a sign-in), covered ${what} before the case had touched the app: relaunched the app${setUp.length ? `, ran the ${setUp.length} step(s) before it again` : ''} and ran the step again`,
    );
    return true;
  };
  // An alert another process draws (SpringBoard's "Open in …?", a permission prompt) leaves the app inactive while its
  // tree still answers: a case would pass on what nobody can see. Looked at once, before the first step
  // that reads or touches the screen.
  let lookedInFront = false;
  const assertInFront = async (verb: string): Promise<void> => {
    if (lookedInFront || options.dry || !/^app\.(see|wait|press|type|swipe)$/.test(verb)) return;
    lookedInFront = true;
    const d = await device().catch(() => undefined);
    if (!d || !onPhone(d.server) || d.server.appState !== 'inactive') return;
    // A launch passes through inactive for a moment.
    for (let i = 0; i < 20 && d.server.appState === 'inactive'; i++) await sleep(100);
    if (d.server.appState === 'inactive')
      throw new Error(
        'the app is inactive: a system alert or prompt is in front of it, so nothing this case reads is on screen. Answer it on the device (a permission can be granted beforehand), or restart the Simulator if it does not go away',
      );
  };

  const performClear = async (step: Step): Promise<'skipped' | undefined> => {
    await assertInFront(step.verb);
    const actedBefore = acted;
    const setUp = [...replay];
    try {
      return await perform(step);
    } catch (error) {
      if (!(await clearedSystemView(step, error, actedBefore, setUp))) throw error;
      return perform(step);
    }
  };

  // A step ends by its ceiling or by the run being stopped, whatever it waits on: a run that is cancelled or stuck
  // would otherwise sit in one step for as long as that wait lasts. A macro's own steps are each held to theirs.
  const bounded = <T>(step: Step, value: unknown, work: () => Promise<T>): Promise<T> => {
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(new Error(`stopped (${String(signal.reason ?? 'the run was stopped')}) before this step`));
    const ms = stepCeilingMs(value, typeof config.stepCeilingMs === 'number' ? config.stepCeilingMs : undefined);
    return new Promise<T>((resolve, reject) => {
      const own = typeof (value as { timeoutMs?: unknown } | null | undefined)?.timeoutMs === 'number';
      const seconds = ms < 10_000 ? (ms / 1000).toFixed(1) : String(Math.round(ms / 1000));
      // On the wall clock, whatever clock the app's waits run on (a test's virtual one).
      const timer = wallTimer(() => {
        const limit = own ? `its timeoutMs and ${STEP_MARGIN_MS / 1000} s` : 'the step ceiling, cases.stepCeilingMs';
        const unanswered = options.fixtures?.waitingFor;
        options.fixtures?.giveUp?.();
        reject(
          new Error(
            unanswered
              ? `${label(step)}: the fixtures command did not answer within ${ms} ms (${limit}), asked ${unanswered}; the step was given up`
              : `${label(step)}: still running after ${seconds} s (${limit}), so it was given up: the app or its host stopped answering`,
          ),
        );
      }, ms);
      const stop = () => {
        options.fixtures?.giveUp?.();
        reject(new Error(`stopped (${String(signal?.reason ?? 'the run was stopped')}) during this step`));
      };
      signal?.addEventListener('abort', stop, { once: true });
      work()
        .then(resolve, reject)
        .finally(() => {
          clearWallTimer(timer);
          signal?.removeEventListener('abort', stop);
        });
    });
  };

  // A case before this one may have left the app behind another app (a link it opened): every step of this one would
  // wait out its whole timeout on an app that answers nothing. Known from what the app said last, at no cost.
  if (!options.dry) {
    const d = await base.device().catch(() => undefined);
    if (d?.inBackground) {
      await d.foreground().then(
        (how) =>
          log(
            `  ↺ the app was in the background, left there before this case: brought it back to the front${how === 'relaunched' ? ' by relaunching it' : ''}`,
          ),
        (error: unknown) => log(`  ⚠ the app is in the background and could not be brought back: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
  }

  // A view the app did not draw over it before the first step (iOS's Save Password prompt after the case before signed
  // in, an alert that case left open) would fail every press of this one: the case starts on a fresh launch instead.
  // Only a phone's app outlives the case before it; a host has no other process to draw over it.
  if (!options.dry && !options.setupOnly && !options.signal?.aborted) {
    const d = await base.device().catch(() => undefined);
    const phone = d?.server.connected && !unreachable(d.server) && onWallClock(d);
    const covered = phone
      ? await d.screen().then(
          (sc) => sc.system,
          () => undefined,
        )
      : undefined;
    if (covered) {
      const said = await relaunch().then(
        async (how) => {
          const again = await (await device()).screen().then(
            (sc) => sc.system,
            () => undefined,
          );
          return `a view the app did not draw covered it before the first step (a system prompt or alert left from before): ${how}${again ? '; it is there again, so the launch itself shows it: answer it in the case' : ''}`;
        },
        (error: unknown) =>
          `a view the app did not draw covers it before the first step, and starting it again failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      warn(said);
    }
  }

  if (options.events && !options.dry) {
    const d = await base.device().catch(() => undefined);
    sdkRecorded = !!d?.server.hello?.commands?.includes('analytics');
    if (d?.server.connected && !sdkRecorded) buffer = normalizeEvents(await d.command('events').catch(() => []));
  }

  const evidence = options.dry ? undefined : options.evidence;
  const offers = async (command: string) => !away && !!(await base.device().catch(() => undefined))?.server.hello?.commands?.includes(command);
  const film = evidence?.video && (await offers('record')) ? path.join(evidence.dir, 'video.mp4') : undefined;
  // Asked when the run keeps events or a report: it is a call per step.
  const capturing = !options.dry && (!!options.events || !!options.evidence) && (await offers('analytics'));
  if (evidence) fs.mkdirSync(evidence.dir, { recursive: true });
  const keeping = !options.dry && (!!evidence || !!options.keep);
  // A simulator or emulator the app runs on, as against a host that films itself: its OS films it (simctl, screenrecord).
  let osFilm: Recording | undefined;
  if (evidence?.video && !film && !options.ownHost) {
    const d = await device().catch(() => undefined);
    if (d && onPhone(d.server))
      osFilm = await d.recordVideo(path.join(evidence.dir, 'video.mp4')).catch((error: unknown) => {
        warn(`${NO_FILM}: the device's recorder did not start (${error instanceof Error ? error.message : String(error)})`);
        return undefined;
      });
  }
  if (film && evidence?.video) {
    const video = evidence.video;
    hostFilm.file = film;
    // A host that films at one size only ignores the scale.
    hostFilm.start = async () =>
      (await device()).command('record', { path: film, fps: video.fps, ...(video.scale ? { scale: video.scale } : {}) }).then(
        () => true,
        (error: unknown) => {
          warn(`${NO_FILM}: the host would not start one (${error instanceof Error ? error.message : String(error)})`);
          return false;
        },
      );
    hostFilm.on = await hostFilm.start();
  }
  // What the app sent before the case began is not the case's.
  // Only a case that checks events (its own steps or a macro's) pays for keeping request bodies and ids.
  const checksEvents = /app\.event\b|"event":/.test(JSON.stringify([...c.setup, ...c.steps].map((step) => [step, config.macros?.[step.verb]])));
  if (!options.dry && (capturing || checksEvents)) {
    const d = await device().catch(() => undefined);
    if (d?.server.connected) {
      await sdkAnswer(d, true);
      eventsFrom = await lastRequest(d).catch(() => undefined);
    }
  }
  // Asked once per case, so a relaunched app keeps LogBox off too; what it showed before the case is not the case's.
  const keepingLogBoxOut = !options.dry && base.config.logbox === 'dismiss' && (await offers('logbox'));
  if (keepingLogBoxOut) await (await device()).command('logbox', { keepOut: true }).catch(() => undefined);
  // The same for what it printed.
  const logging = keeping && (await offers('logs'));
  if (logging) await (await device()).command('logs', { take: true }).catch(() => undefined);
  options.nativeLogs?.take();
  // A report shows what each request sent and got: the app keeps headers and bodies only while this case runs.
  let requestsSeen: number | undefined;
  // Requests filed while still waiting for an answer: read again later and completed where they were filed.
  const inFlight = new Map<number, RequestRecord>();
  const answered = (r: RequestRecord) => r.status !== undefined || !!r.error;
  const completeInFlight = async (d: Device) => {
    if (!inFlight.size) return;
    const again = await d.requests(Math.min(...inFlight.keys()) - 1).then(
      (r) => r.requests,
      () => [],
    );
    for (const r of again) {
      const kept = inFlight.get(r.id);
      if (kept && answered(r)) {
        Object.assign(kept, r);
        inFlight.delete(r.id);
      }
    }
  };
  // The steps a frame was asked for, so the ones left without say so.
  const framed = new Set<StepReport>();
  // Frames the host is still encoding: the case waits for them before it says it is done.
  const encoding: string[] = [];
  // Frames a simulator or emulator gave as PNG, being encoded again as AVIF while the case goes on.
  const compacting: Promise<[string, string]>[] = [];
  // A JavaScript SDK's events are read from its requests' bodies, which the app keeps only when asked.
  if ((keeping || checksEvents) && (await offers('networkBodies'))) {
    const d = await device();
    await d.command('networkBodies', { on: true }).catch(() => undefined);
    if (keeping)
      requestsSeen = await d.requests().then(
        (r) => r.requests.at(-1)?.id ?? 0,
        () => undefined,
      );
  }
  const frameAt = async (): Promise<number | undefined> => {
    if (osFilm) return Math.max(0, Math.round((Date.now() - osFilm.startedAt) / 10) / 100);
    if (!hostFilm.on || !evidence?.video) return undefined;
    const answer = (await (await device()).command('record', { frames: true }).catch(() => undefined)) as { frames?: number } | undefined;
    return typeof answer?.frames === 'number' ? Math.round((answer.frames / evidence.video.fps) * 100) / 100 : undefined;
  };
  // A touch reaches the app through the platform, and what it renders can come after the step has returned: a frame
  // taken once the app is merely quiet then shows the screen from before the step. Waiting for a commit past the one
  // the step began on makes the frame the step's; a step that rendered nothing takes the quiet screen instead.
  const idleAfter = async (d: Device, quietMs: number, before: number | undefined): Promise<boolean> => {
    const timeoutMs = Math.max(1000, quietMs * 4);
    if (before !== undefined) {
      const after = await d.idle({ quietMs, timeoutMs, after: before }).catch(() => undefined);
      if (after?.idle) return true;
      if (after && after.commit > before) return false;
    }
    return d.idle({ quietMs, timeoutMs }).then(
      (r) => r.idle,
      () => false,
    );
  };
  /** Whether the app's screen still reads as `content` EFFECT_WAIT_MS after an action; once it changes, a quiet spell for it to be drawn. */
  /**
   * Whether the app's screen still reads as `before` EFFECT_WAIT_MS after an action: undefined when it changed, else
   * how many texts were left out because they change by themselves (a ticking balance changes with no action).
   */
  const stillAsBefore = async (d: Device, before: Content, quietMs: number): Promise<{ ticking: number } | undefined> => {
    const until = Date.now() + EFFECT_WAIT_MS;
    const reads: Content[] = [];
    // The first read that differed from before: an effect that arrived after it is given a quiet spell to finish.
    let differedAt: number | undefined;
    const changed = async () => {
      if ((differedAt ?? reads.length) > 1) await d.idle({ quietMs, timeoutMs: Math.max(1000, quietMs * 4) }).catch(() => undefined);
      return undefined;
    };
    for (;;) {
      const now = await d.screen().then(contentParts, () => undefined);
      if (now === undefined) return undefined;
      reads.push(now);
      const differs = saidDiffers(before, now);
      if (differs === undefined) return changed();
      if (differs.length) differedAt ??= reads.length;
      const moving = ticking(reads);
      // A text that changed and then stood still across reads was changed by the action (a typed value, a count).
      if (reads.length - (differedAt ?? reads.length) + 1 >= STILL_READS && differs.some((i) => !moving.has(i))) return changed();
      if (Date.now() >= until) return differs.every((i) => moving.has(i)) ? { ticking: moving.size } : changed();
      await sleep(EFFECT_POLL_MS);
    }
  };
  // The steps whose logs and requests are already read.
  const trafficOf = new Set<StepReport>();
  /** What the app logged and sent since the step before: read at once for a step whose picture waits for the next one, or that one's requests would be told as this one's. */
  const traffic = async (d: Device, report: StepReport): Promise<void> => {
    trafficOf.add(report);
    if (logging) {
      const raw = (await d.command('logs', { take: true }).catch(() => [])) as Partial<LogLine>[];
      const logs = (Array.isArray(raw) ? raw : []).flatMap((l): LogLine[] =>
        typeof l?.text === 'string' && typeof l.at === 'number'
          ? [
              {
                at: l.at,
                level: l.level === 'debug' || l.level === 'warn' || l.level === 'error' ? l.level : 'info',
                source: typeof l.source === 'string' ? l.source : 'js',
                text: l.text,
                ...(typeof l.stack === 'string' ? { stack: l.stack } : {}),
              },
            ]
          : [],
      );
      if (logs.length > 0) report.logs = logs;
      notePrinted(d.server.port, logs, platformOf(d));
    }
    const native = options.nativeLogs?.take() ?? [];
    // In the order they were printed, whichever side printed them.
    if (native.length > 0) report.logs = [...(report.logs ?? []), ...native].sort((x, y) => x.at - y.at);
    if (requestsSeen !== undefined) {
      await completeInFlight(d);
      const made = await d.requests(requestsSeen).then(
        (r) => r.requests,
        () => [],
      );
      // A reload (app.refresh) turns the app's keeping of bodies off with everything else it held: ask again.
      await d.command('networkBodies', { on: true }).catch(() => undefined);
      if (made.length > 0) {
        report.requests = made;
        requestsSeen = made.at(-1)!.id;
        for (const r of made) if (!answered(r)) inFlight.set(r.id, r);
        // A JS SDK (Segment, PostHog…) never reaches a native module: what it sent is in its requests.
        const traffic = trafficEvents(made).map((e) => ({ ...e, via: 'network' as const }));
        if (traffic.length > 0) report.sent = [...(report.sent ?? []), ...traffic];
      }
    }
  };
  // What a step leaves for a report: the frame after it and what it sent. Nothing here may fail the case.
  const record = async (...args: Parameters<typeof keep>): Promise<void> => {
    if (!evidence?.screenshots || !options.onFrames) return keep(...args);
    const from = Date.now();
    await keep(...args);
    options.onFrames(Date.now() - from);
  };
  let serverEventsLost = false;
  const keep = async (report: StepReport, index: number, startedAt: number | undefined, begunMs: number, before?: Before) => {
    if (startedAt !== undefined) report.videoS = startedAt;
    if (evidence?.video?.touches && startedAt !== undefined) {
      const touch = (await device().catch(() => undefined))?.takeTouch?.();
      if (touch) report.touch = touch;
    }
    if (config.serverEvents && options.fixtures && !serverEventsLost) {
      const { fixture: name, provider } = config.serverEvents;
      const answer = await options.fixtures
        .call(name, { since: new Date(begunMs).toISOString() }, c.id, [], undefined, options.serverEventsMs ?? SERVER_EVENTS_MS)
        .catch((error: unknown) => {
          if (error instanceof Error && error.message.includes('did not answer within')) {
            serverEventsLost = true;
            warn(`${error.message}: the steps from here on say nothing of the backend's own events (cases.serverEvents)`);
          }
          return undefined;
        });
      const list = Array.isArray(answer?.events) ? (answer.events as Record<string, unknown>[]) : [];
      const server = list.flatMap((e) => {
        const named = typeof e?.name === 'string' ? e.name : typeof e?.event === 'string' ? e.event : undefined;
        const props = (e?.props ?? e?.payload) as Record<string, unknown> | undefined;
        return named
          ? [
              {
                provider: String(e.provider ?? provider ?? 'backend'),
                name: named,
                ...(props && typeof props === 'object' ? { props } : {}),
                via: 'server' as const,
              },
            ]
          : [];
      });
      if (server.length > 0) report.sent = [...(report.sent ?? []), ...server];
    }
    if (evidence?.screenshots) framed.add(report);
    const d = await device().catch(() => undefined);
    if (!d?.server.connected || away || unreachable(d.server)) return;
    if (capturing) {
      const taken = await sdkAnswer(d, true);
      told.push(...taken);
      const sent = taken.map((e) => ({ provider: e.sdk, name: e.name, ...(e.props ? { props: e.props } : {}), via: 'sdk' as const }));
      // Added to what the backend told its analytics, read above for the same step, not in its place.
      if (sent.length > 0) report.sent = [...(report.sent ?? []), ...sent];
    }
    if (!trafficOf.has(report)) await traffic(d, report);
    // A step that only looks (app.see, app.wait) on a screen no different from the last frame's shares that frame:
    // its wait and capture are what make a frame per step slow on a device. The shape is the route and each
    // element's id, text and place, read from the app, so a change in any of them still takes a frame.
    let shape: string | undefined;
    if (evidence?.screenshots && evidence.onChange && !away) {
      shape = await d.screen().then(
        (sc) => `${sc.route}|${sc.elements.map((e) => `${e.testId ?? ''}:${e.text ?? ''}:${Math.round(e.frame.x)},${Math.round(e.frame.y)}`).join(';')}`,
        () => undefined,
      );
      if (shape !== undefined && shape === lastFrame?.shape && /^app\.(see|wait)\b/.test(report.step)) {
        report.screenshot = lastFrame.file;
        return;
      }
    }
    if (evidence?.screenshots) {
      // A step may end mid-transition (a screen fading in, the splash fading out): the frame is of where the
      // step left the app, so two runs' frames of the same step show the same screen.
      // A screen that never settles (an animation that keeps going) is noted as such, and its frame is of a
      // moment, not of a state. The wait is paid on every step: short for a report, and long enough for what
      // arrives after a short delay (700 ms) where two runs' frames are compared pixel by pixel.
      const quietMs = evidence.settleMs ?? 150;
      const settled = away ? false : await idleAfter(d, quietMs, before?.commit);
      // A tap reaches the app's JavaScript a moment after it lands: an action whose screen still reads as it did
      // before the step is given a moment for its effect, or its frame shows the step before's.
      const unchanged =
        !away && report.status === 'passed' && before?.content !== undefined && ACTING_STEP.test(report.step) && onWallClock(d)
          ? await stillAsBefore(d, before.content, quietMs)
          : undefined;
      const stem = path.join(
        evidence.dir,
        `${String(index).padStart(2, '0')}-${report.step
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .slice(0, 48)
          .replace(/^-|-$/g, '')}`,
      );
      // A host on another machine writes the file there; `inline` asks it for the picture as well.
      // A host that knows what was still animating says so, as frames in points.
      let moving: unknown;
      // A host that waits for a still screen on its own clock signs each picture, so it can say whether the screen
      // it settled on is still the one in the picture.
      const hostStill = !!evidence.stillMs && (await offers('still'));
      let signature: string | undefined;
      const hostShot = async (file: string) =>
        d.command('screenshot', { path: file, inline: true, ...(hostStill ? { sign: true } : {}) }).then(
          (answer) => {
            const { png, moving: animating, signature: signed } = (answer ?? {}) as { png?: unknown; moving?: unknown; signature?: unknown };
            if (typeof png === 'string' && !fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(png, 'base64'));
            if (Array.isArray(animating)) moving = animating;
            if (typeof signed === 'string') signature = signed;
            return fs.existsSync(file);
          },
          () => false,
        );
      let still: boolean | undefined;
      // The tree can be settled while the picture is not: a keyboard inset or a layout animation the host runs on its
      // own clock (a button still a thin bar after typing). A host that can say
      // when its screen stands still is waited for, on its clock (no real time passes), before the picture.
      if (!hostStill && !away && helloOf(d)?.commands?.includes('clock') && (await offers('still'))) {
        const painted = (await d.command('still', { stepMs: 100, timeoutMs: 1500 }).catch(() => undefined)) as
          | { still?: unknown; moving?: unknown }
          | undefined;
        const where = painted?.still === false ? await whereItMoves(d, config.stillIgnore ?? [], stem) : undefined;
        if (where?.still) still = true;
        else if (painted?.still === false) {
          still = false;
          if (Array.isArray(painted.moving)) moving = painted.moving;
          warn(`${FRAME_MOVING} at step ${index} (${report.step}): ${movingSaid(where, config.stillIgnore ?? [])}`);
        }
      }
      let file = `${stem}.png`;
      let taken: boolean;
      if (await offers('screenshot')) {
        const avif = evidence.frames !== 'png' && !avifRefused;
        file = `${stem}.${avif ? 'avif' : 'png'}`;
        // A host on this machine encodes an AVIF frame after it answers, so the step does not wait for it;
        // the case waits for all its frames once, at its end.
        const later = avif
          ? await d.command('screenshot', { path: file, background: true }).then(
              (answer) => {
                const { background, moving: animating } = (answer ?? {}) as { background?: unknown; moving?: unknown };
                if (Array.isArray(animating)) moving = animating;
                return background === true;
              },
              () => false,
            )
          : false;
        if (later) encoding.push(file);
        taken = later || (await hostShot(file));
        if (!taken && avif) {
          avifRefused = true;
          file = `${stem}.png`;
          taken = await hostShot(file);
        }
      } else taken = !options.ownHost && (await execute(['screenshot', file], base)).code === 0;
      // An animation the agent cannot see (a device's native transition, a host's printer running on its own clock)
      // leaves a quiet app on a moving screen: the picture itself says when it stopped. Two frames alike, taken
      // stillMs apart, are a still screen. Frames still being encoded (AVIF on a host) are left as they are.
      if (taken && hostStill && signature !== undefined && !encoding.includes(file)) {
        // No real time passes and no picture is made while the host waits; the picture is taken again only when
        // the screen it settled on is another one.
        const stillMs = evidence.stillMs!;
        const answer = (await d.command('still', { stepMs: stillMs, timeoutMs: Math.max(2000, stillMs * 8), since: signature }).catch(() => undefined)) as
          | { still?: unknown; changed?: unknown; moving?: unknown }
          | undefined;
        if (answer) {
          still = answer.still === true;
          if (answer.changed === true) {
            fs.rmSync(file, { force: true });
            taken = await hostShot(file);
          }
          // A screen that never stood still: what moved during the wait is of a moment too.
          if (Array.isArray(answer.moving)) moving = [...(Array.isArray(moving) ? moving : []), ...answer.moving];
        }
      } else if (taken && evidence.stillMs && !encoding.includes(file)) {
        const stillMs = evidence.stillMs;
        const take = async (to: string) => ((await offers('screenshot')) ? hostShot(to) : (await execute(['screenshot', to], base)).code === 0);
        still = false;
        const until = Date.now() + Math.max(2000, stillMs * 8);
        let last = fs.readFileSync(file);
        while (!still && Date.now() < until) {
          await sleep(stillMs);
          const again = `${file}.again${path.extname(file)}`;
          if (!(await take(again))) break;
          const now = fs.readFileSync(again);
          fs.renameSync(again, file);
          still = now.equals(last);
          last = now;
        }
      }
      if (taken && (encoding.includes(file) || fs.existsSync(file))) {
        const previous = lastFrame;
        const bytes = encoding.includes(file) ? undefined : readBytes(file);
        report.screenshot = file;
        lastFrame = { file, shape, ...(bytes ? { bytes } : {}) };
        // The app's tree can stay as it was while the picture changes (dots a keypad draws, a canvas): only a frame
        // whose pixels are the step before's too is one where nothing happened. On a screen where something moves by
        // itself (a ticking balance), the pixels are compared apart from what moves between two pictures after the step.
        if (unchanged && previous?.bytes && bytes) {
          let same = previous.bytes.equals(bytes);
          let byItself = false;
          if (!same && file.endsWith('.png')) {
            await sleep(SELF_MOTION_MS);
            const again = `${stem}.again.png`;
            if ((await execute(['screenshot', again], base)).code === 0 && fs.existsSync(again))
              byItself = movedOnlyByItself(previous.bytes, bytes, fs.readFileSync(again));
            fs.rmSync(again, { force: true });
            same = byItself;
          }
          if (same) {
            noEffect = { n: index, step: report.step };
            const apart = [
              ...(unchanged.ticking ? [`${unchanged.ticking} text(s) that change by themselves`] : []),
              ...(byItself ? ['what moves on screen by itself'] : []),
            ];
            warn(
              `${FRAME_UNCHANGED} at step ${index} (${report.step}): the app's screen read as before the step ${EFFECT_WAIT_MS} ms after it${apart.length ? `, apart from ${apart.join(' and ')}` : ''}, so the action changed nothing the app lists, or its effect came later than the frame`,
            );
          }
        }
        // The OS tells the agent when something covers the app (a permission prompt, another app): a frame then is
        // not of the app. Read from what the app last said, so it costs no call.
        const state = onPhone(d.server) ? d.server.appState : undefined;
        if (state === 'inactive' || state === 'background')
          warn(`${FRAME_NOT_APP} at step ${index} (${report.step}): the app was ${state}, so a system view or another app is in front`);
        if (file.endsWith('.png') && evidence.frames !== 'png') {
          const taken = file;
          compacting.push(compactFrame(taken).then((compact): [string, string] => [taken, compact]));
        }
        // What each pixel shows: comparing two runs' frames needs to tell the data they were given (a name,
        // a balance) from how it was drawn.
        const screen = away ? undefined : await d.screen().catch(() => undefined);
        // A sheet another process draws over an active app (iOS's Save Password prompt) leaves the app's state as it
        // was: the screen says so instead, or evidence sees none.
        if (screen?.system && state !== 'inactive' && state !== 'background') {
          const words = screen.elements.filter((e) => e.system && e.text).map((e) => `"${e.text}"`);
          warn(
            `${FRAME_NOT_APP} at step ${index} (${report.step}): a view the app did not draw is in front of it${words.length ? ` (${words.slice(0, 3).join(', ')})` : ", drawn by another process (iOS's Save Password prompt)"}`,
          );
        }
        if (screen?.route) report.route ??= screen.route;
        if (screen)
          fs.writeFileSync(
            file.replace(/\.(png|avif)$/, '.json'),
            JSON.stringify({ ...screen, settled, ...(still === undefined ? {} : { still }), ...(moving ? { moving } : {}) }),
          );
      }
    }
  };

  // A host whose screen kept moving after a step may move only where cases.stillIgnore points (a ticking balance): two
  // pictures a moment apart on its clock, alike outside those elements, are a still screen. Where they differ is
  // named by the element there, so the warning says what to leave out.
  const whereItMoves = async (d: Device, ignore: string[], stem: string): Promise<Moved | undefined> => {
    const screen = await d.screen().catch(() => undefined);
    if (!screen?.window) return undefined;
    const ignored = screen.elements.filter(
      (e) => !e.hidden && ignore.some((t) => (t.startsWith('#') ? e.testId === t.slice(1) : e.text === t || e.accessibilityLabel === t)),
    );
    const matched = ignore.filter((t) => ignored.some((e) => (t.startsWith('#') ? e.testId === t.slice(1) : e.text === t || e.accessibilityLabel === t)));
    const masks = ignored.map((e) => e.frame);
    const shot = async (file: string): Promise<Buffer | undefined> => {
      const answer = (await d.command('screenshot', { path: file, inline: true }).catch(() => undefined)) as { png?: unknown } | undefined;
      if (typeof answer?.png === 'string' && !fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(answer.png, 'base64'));
      const bytes = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
      fs.rmSync(file, { force: true });
      return bytes;
    };
    const first = await shot(`${stem}.still-a.png`);
    // Time passes on the host's clock only while it waits: a short `still` is that wait.
    await d.command('still', { stepMs: 300, timeoutMs: 300 }).catch(() => sleep(300));
    const second = await shot(`${stem}.still-b.png`);
    if (!first || !second) return { matched, places: [] };
    // A PNG's width is in its header: bytes 16 to 20.
    const width = first.length > 24 ? first.readUInt32BE(16) : 0;
    if (!(width > 0)) return { matched, places: [] };
    const scale = width / screen.window.w;
    if (masks.length && alikeOutside(first, second, masks, scale)) return { still: true, matched, places: [] };
    const places = movedPlaces(first, second, scale, masks).map((place) => ({ place, element: elementAt(place, screen.elements) }));
    return { matched, places };
  };

  // A picture of the device's screen when the app went behind something, for a run that keeps no frames.
  const awayPicture = async (): Promise<string | undefined> => {
    const file = path.join(runsDir(base.root), 'away', `${c.id}-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const taken = await execute(['screenshot', file], base).catch(() => undefined);
    return taken?.code === 0 && fs.existsSync(file) ? file : undefined;
  };

  // The picture of what was there when a step failed, taken before teardown changes the screen. The host's own frame
  // where it draws one, else the OS's of a Simulator or emulator (it shows a system view in front too).
  // A picture of the screen as it is now, at `file`: the host's own frame where it draws one, else the OS's of a
  // Simulator or emulator (it shows a system view in front too). Answers why there is none.
  const shoot = async (file: string): Promise<string | undefined> => {
    const d = await device().catch(() => undefined);
    try {
      if (!d) return 'the app was not attached';
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const fromHost = d.server.connected && !unreachable(d.server) && (await offers('screenshot'));
      if (fromHost) {
        const answer = (await d.command('screenshot', { path: file, inline: true })) as { png?: unknown } | undefined;
        if (typeof answer?.png === 'string' && !fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(answer.png, 'base64'));
      } else if (helloOf(d)?.app?.runtime === 'headless') return 'the headless host draws no screen';
      else if (options.ownHost) return d.server.connected ? 'this host takes no screenshots' : 'the host was gone';
      else {
        const taken = await execute(['screenshot', file], base);
        if (taken.code !== 0) return (taken.error ?? taken.text ?? 'the screenshot failed').split('\n')[0]!;
      }
      return fs.existsSync(file) ? undefined : 'the host wrote no picture';
    } catch (error) {
      return (error instanceof Error ? error.message : String(error)).split('\n')[0]!;
    }
  };

  // The picture of what was there when a step failed, taken before teardown changes the screen.
  const shootFailure = async (report: StepReport, index: number, dir: string) => {
    const file = path.join(dir, `${String(index).padStart(2, '0')}-failed.png`);
    const why = await shoot(file);
    if (why) report.noShot = why;
    else report.screenshot = evidence?.frames === 'png' ? file : await compactFrame(file);
  };

  let failed = false;
  // A setup that failed leaves the steps nothing to stand on, with or without `continue`.
  let setupFailed = false;
  let unsupported = false;
  // The screen a reused app was left on: a reset reports it once more before the case's own screens.
  let routesStale: string | undefined;
  if (options.prepared) {
    steps.push(...options.prepared.steps);
    if (options.prepared.covered === undefined) log(`  ⚡ setup made ahead (${options.prepared.steps.length} steps)`);
    // A setup step that failed before the app started leaves the case nothing to stand on, as one that failed here.
    if (options.prepared.steps.some((s) => s.status === 'failed')) failed = setupFailed = true;
  }
  // What the case mocked that the app never asked for, and what it asked the network for instead: a rule with a path
  // the app does not use passes quietly and leaves the case testing the real server.
  const unmatchedMocks = async (): Promise<string[]> => {
    if (options.dry || away) return [];
    const d = await device().catch(() => undefined);
    if (!d?.server.connected || unreachable(d.server)) return [];
    await noteGivenUp();
    const listed = await listMocks(d);
    // A rule set twice (a case that set it again) matched when either copy did: the newer one answers.
    const answered = new Set([...(listed?.rules ?? []), ...(listed?.holds ?? []), ...(listed?.patches ?? [])].filter((r) => r.hits).map(ruleKey));
    const unmatched = (r: { method?: string; path?: string; hits?: number }) =>
      r.hits === 0 && !optionalRules.has(ruleKey(r)) && !matchedBefore.has(ruleKey(r)) && !answered.has(ruleKey(r));
    const named = (kind: string, r: { method?: string; path?: string }) =>
      `mock ${kind} ${writtenAs.get(ruleKey(r)) ?? `${r.method && r.method !== '*' ? `${r.method} ` : ''}${r.path}`}`;
    const idle = [
      ...(listed?.rules ?? []).filter(unmatched).map((r) => ({ label: named('rule', r), rule: r })),
      ...(listed?.holds ?? []).filter(unmatched).map((r) => ({ label: named('hold', r), rule: r })),
      ...(listed?.patches ?? []).filter(unmatched).map((r) => ({ label: named('patch', r), rule: r })),
    ];
    // A patch that matched and changed nothing leaves the case checking the server's own answer, as a miss does.
    const unchanged = (listed?.patches ?? [])
      .filter((r) => r.hits && !r.patched)
      .map((r) => `${named('patch', r)} matched ${r.hits} request${r.hits === 1 ? '' : 's'} and changed none: ${r.unchanged ?? 'no answer came back'}`);
    for (const r of listed?.sockets ?? []) {
      if (r.hits === 0 && optionalRules.has(socketKey(r.socket, r.message))) continue;
      const missed = matchedBefore.has(socketRuleName(r)) ? undefined : describeSocketMiss(r);
      if (missed) unchanged.push(missed);
    }
    if (idle.length === 0) return unchanged;
    const asked =
      mockedFrom === undefined
        ? []
        : await d.requests(mockedFrom).then(
            (r) => r.requests.filter((e) => !givenUp.has(e.id)),
            () => [],
          );
    const sockets = websocketClients(base.root);
    return [...idle.map(({ label, rule }) => describeMockMiss(label, rule, asked, ruleSetAt.get(ruleKey(rule)), sockets)), ...unchanged];
  };
  // A mock answers for the case that set it: one an earlier case or a hand left on the app would make this case pass
  // or fail on an answer it never asked for. Cleared again once a case that set one is done, so neither the next case
  // nor the app driven by hand meets it.
  const clearMocks = async (keepPresets = false) => {
    if (options.setupOnly || options.dry || away) return;
    mocksSet = false;
    caseMocks = [];
    ruleSetAt.clear();
    optionalRules.clear();
    const d = await device().catch(() => undefined);
    if (!d?.server.connected) return;
    await Promise.all([
      // A host older than presets clears them too: the case's steps set them again, as before.
      d.command('netmock', { action: 'clear', ...(keepPresets ? { keep: 'preset' } : {}) }).catch(() => undefined),
      // Patches are the agent's (an agent older than them lists no netpatch).
      d.server.hello?.commands?.includes('netpatch')
        ? d.command('netpatch', { action: 'clear', ...(keepPresets ? { keep: 'preset' } : {}) }).catch(() => undefined)
        : undefined,
      d.server.hello?.commands?.includes('socketmock') ? d.command('socketmock', { action: 'clear' }).catch(() => undefined) : undefined,
    ]);
  };
  if (!options.goOn) await clearMocks(!!options.presetMocks);
  // The app's log from here on is this case's: why reads nothing an earlier case or run printed.
  if (!options.dry && !options.setupOnly && !away) {
    const d = await device().catch(() => undefined);
    if (d?.server.connected) await markLogs(d);
  }
  // What native SDKs answer in this case starts as the config says, whatever the last case on this app set.
  if (config.nativeMocks && !options.setupOnly && !options.dry) {
    const d = await device().catch(() => undefined);
    await d?.command('nativeMocks', { replace: config.nativeMocks }).catch(() => undefined);
  }
  if (!options.setupOnly && !options.dry) await sendShapes();
  // Each app step gets a span id the host puts in the `traceparent` of every request the app sends while it
  // runs; a backend that exports traces to the run files what it did under that step.
  const tracing =
    options.traces && !options.dry && !options.setupOnly && (await offers('traceContext'))
      ? { traceId: newTraceId(), steps: new Map<string, { index: number; startedMs: number }>() }
      : undefined;
  // A failed `see` or `wait` for a target keeps the whole listing, the scrolls it made and what the target was
  // last seen as: enough to tell a button off the window from one not mounted yet or one covered.
  let lookedScreen: Screen | undefined;
  const lookedAfter = async (step: Step): Promise<RunLooked | undefined> => {
    if (options.dry || !trail || (step.verb !== 'app.see' && step.verb !== 'app.wait')) return undefined;
    const d = await device().catch(() => undefined);
    if (!d?.server.connected || unreachable(d.server)) return undefined;
    const screen = await d.screen().catch(() => undefined);
    if (!screen) return undefined;
    lookedScreen = screen;
    const params = (typeof step.value === 'string' ? { target: step.value } : (step.value ?? {})) as Record<string, unknown>;
    const wanted =
      step.verb === 'app.wait' ? (typeof params.what === 'string' || typeof params.target === 'string' ? targetOfWait(params) : undefined) : targetIn(params);
    // A wait is the CLI's own loop: all it can say is where the target stands now.
    if (step.verb === 'app.wait' && wanted) note((await d.server.call('find', wanted).catch(() => null)) as Element | null, screen.window);
    const listing = describeScreen(screen, { all: true, limit: 150 });
    return {
      listing: listing.length > 16_000 ? `${listing.slice(0, 16_000)}\n… cut` : listing,
      scrolls: trail.scrolls,
      scrollsTotal: trail.scrollsTotal,
      ...(wanted ? { target: { found: trail.found, ...(trail.last ? { last: trail.last } : {}), seen: trail.seen } } : {}),
    };
  };
  const screenNow = async () => {
    if (options.dry) return undefined;
    const d = await device().catch(() => undefined);
    return d?.server.connected ? d.screen().catch(() => undefined) : undefined;
  };
  const targetOfWait = (params: Record<string, unknown>): Target | undefined => {
    const what = typeof params.what === 'string' ? params.what : typeof params.target === 'string' ? params.target : undefined;
    return what && !isRoute(what) && !/^\d+$/.test(what) ? targetIn({ target: what, within: params.within, nth: params.nth }) : undefined;
  };

  const setupLeft = options.prepared ? c.setup.slice(options.prepared.covered ?? c.setup.length) : c.setup;
  const todo = options.setupOnly ? c.setup : [...setupLeft, ...c.steps];
  const setupLength = options.setupOnly ? c.setup.length : setupLeft.length;
  const looksFirst = !!evidence?.onChange && !!evidence.stillMs;
  // On a host with its own clock, the wait for a still picture passes on the app's: seconds of it on a screen where
  // something always moves (a ticking balance), and a toast is gone before the step that looks for it. What looks
  // right after a step runs before that step's picture there too, one wait for a target included. A second wait takes
  // the picture first: it may be for the screen after this one, which would be in no frame.
  const looksNext = async (next: Step | undefined): Promise<boolean> => {
    if (next?.verb !== 'app.see' && next?.verb !== 'app.wait') return false;
    if (looksFirst) return next.verb === 'app.see';
    if (!evidence?.screenshots || evidence.stillMs || (next.verb === 'app.wait' && isPause(next.value))) return false;
    const d = await device().catch(() => undefined);
    return !!d && !!helloOf(d)?.commands?.includes('clock') && (await offers('still'));
  };
  let held: { report: StepReport; n: number; at: number | undefined; t0: number; looks: StepReport[]; next: number; before?: Before } | undefined;
  const flush = async () => {
    if (!held) return;
    const h = held;
    held = undefined;
    await record(h.report, h.n, h.at, h.t0, h.before);
    if (h.report.screenshot) for (const l of h.looks) l.screenshot = h.report.screenshot;
  };
  const firstRun = steps.length;
  // A command the case calls that the app never registers fails the case before its first step, not at that step after
  // the steps before it ran (and the wait for an app still registering). The source says it; an attached app's hello too.
  const called = options.setupOnly ? [] : calledCommands(todo, config.macros).filter((n) => !HOST_COMMANDS.has(n));
  const source = called.length ? sourceCommands(base.root) : undefined;
  const callsMissing = async (): Promise<string | undefined> => {
    if (!source) return undefined;
    const registered = options.dry ? [] : ((await device().catch(() => undefined))?.server.hello?.commands ?? []);
    return unregisteredCalls(called, source, registered);
  };
  const missingCall = todo.length && !failed && !setupFailed ? await callsMissing() : undefined;
  for (const [index, step] of todo.entries()) {
    if (!(held && (step.verb === 'app.see' || (step.verb === 'app.wait' && index === held.next)))) await flush();
    stepAt = index;
    const text = label(step);
    if (unsupported || setupFailed || (failed && !options.continue) || options.signal?.aborted) {
      steps.push({ step: text, status: 'skipped', ms: 0 });
      continue;
    }
    if (missingCall && !options.dry) {
      steps.push({ step: text, status: 'failed', ms: 0, error: missingCall });
      log(`  ❌ ${text}  — ${missingCall}`);
      failed = true;
      why = `  • ${missingCall}`;
      continue;
    }
    if (options.dry) {
      const unknown =
        (step.on ? conditionProblem(step.on) : undefined) ??
        unknownStep(step, config) ??
        macroProblem(step.verb, config) ??
        (missingCall && source ? unregisteredCalls(calledCommands([step], config.macros), source) : undefined);
      steps.push({ step: text, status: unknown ? 'failed' : 'passed', ms: 0, ...(unknown ? { error: unknown } : {}) });
      if (unknown) log(`  ❌ ${text}  — ${unknown}`);
      continue;
    }
    const t0 = Date.now();
    phases = {};
    slowBecause = undefined;
    const place = {
      index,
      steps: todo.length,
      section: index < setupLength ? ('setup' as const) : ('steps' as const),
      ...(index >= setupLength && c.sections?.[index - setupLength] ? { heading: c.sections[index - setupLength] } : {}),
      step: text,
    };
    options.onStep?.(place);
    const ended = (status: StepReport['status']) => options.onStep?.({ ...place, status, ms: Date.now() - t0 });
    // Where the app's trace stood before the case first touched it: the screens after it are the case's.
    if (options.routes && routeTrace.cursor === undefined && (step.verb.startsWith('app.') || config.macros?.[step.verb])) {
      const d = await device().catch(() => undefined);
      await d?.trace().then(
        (t) => {
          routeTrace.cursor = t.last;
          routeTrace.app = d.attachedAt;
        },
        () => undefined,
      );
      // An app started for this case begins where it begins; one reused from a case before was left elsewhere.
      if (options.routes !== 'fresh')
        routesStale = await d?.screen().then(
          (sc) => sc.route,
          () => undefined,
        );
    }
    const at = step.verb.startsWith('app.') || config.macros?.[step.verb] ? await frameAt() : undefined;
    if (tracing && (step.verb.startsWith('app.') || config.macros?.[step.verb])) {
      const spanId = newSpanId();
      tracing.steps.set(spanId, { index: steps.length, startedMs: t0 });
      await (await device()).command('traceContext', { traceparent: traceparent(tracing.traceId, spanId) }).catch(() => undefined);
    }
    swipeScreen = undefined;
    const acts = ACTING.test(step.verb) || !!config.macros?.[step.verb];
    let commitBefore: Before | undefined =
      evidence?.screenshots && acts && !away
        ? await (await device().catch(() => undefined))?.screen().then(
            (sc) => {
              if (step.verb === 'app.swipe') swipeScreen = sc;
              return { commit: sc.commit, content: contentParts(sc) };
            },
            () => undefined,
          )
        : undefined;
    pressedCommit = undefined;
    trail = undefined;
    interruptionNotes = [];
    if (acts) noEffect = undefined;
    // A swipe is checked without frames too: one that moved nothing is what a failure after it most often comes from.
    // Headless lays out no window and scrolls nothing, so a swipe there moves nothing by design.
    // A device's frames say it by their pixels (below), a host's do not.
    const swiping = step.verb === 'app.swipe' && !away ? await device().catch(() => undefined) : undefined;
    const swipeBefore =
      swiping && helloOf(swiping)?.native && !(commitBefore && onWallClock(swiping))
        ? await (swipeScreen ? Promise.resolve(swipeScreen) : swiping.screen()).then(
            (sc) => {
              swipeScreen = sc;
              return { content: contentOf(sc), commit: sc.commit };
            },
            () => undefined,
          )
        : undefined;
    try {
      const outcome = await performClear(step);
      if (swipeBefore !== undefined && outcome !== 'skipped') {
        const d = await device().catch(() => undefined);
        // On a device the swipe step already waited for the scroll to stop coasting; a host with its own clock gets
        // there once it is quiet. Then one read says whether anything moved: no element, no text, and on a host, no render.
        const wall = !!d && onWallClock(d);
        if (d && !wall) await d.idle({ quietMs: 150, timeoutMs: 1500 }).catch(() => undefined);
        const after = d ? await d.screen().catch(() => undefined) : undefined;
        const same = !!after && contentOf(after) === swipeBefore.content;
        // Kept for the failure that may follow even when the app rendered: a screen that animates by itself always does.
        if (same) noEffect = { n: steps.length + 1, step: text };
        if (same && (wall || after.commit === swipeBefore.commit)) {
          warn(
            `${text} changed nothing: the screen read the same after it (no element moved, no text changed${wall ? '' : ', the app rendered nothing'}), so the finger landed on something that does not take that gesture (a slider whose knob sits elsewhere, a pager at its last page, a list at its end). Name the control and the way it slides (app.swipe: { target, direction }; one that ignored up or down may slide right or left, and the other way round): the finger then starts at its edge. app.dump: { points: true } gives each element's center, for a drag with from and to`,
          );
        }
      }
      // A render before the tap (an earlier step's, arriving late) is not this step's effect.
      if (commitBefore && pressedCommit !== undefined && pressedCommit > commitBefore.commit) commitBefore = { ...commitBefore, commit: pressedCommit };
      await unshapedMock();
      if (step.verb.startsWith('app.') || config.macros?.[step.verb]) await timed('events', () => collect(steps.length + 1));
      const ms = Date.now() - t0;
      const done: StepReport = { step: text, status: outcome === 'skipped' ? 'skipped' : 'passed', ms, ...phased(phases, ms) };
      steps.push(done);
      const slow = slowTargetNote(done, slowBecause);
      if (slow) warn(slow);
      log(`  ${outcome === 'skipped' ? '⏭️' : '✅'} ${text}  (${Date.now() - t0}ms${phaseNote(done)})`);
      ended(done.status);
      if ((keeping || capturing) && outcome !== 'skipped' && (step.verb.startsWith('app.') || config.macros?.[step.verb])) {
        const waits = !!held || (await looksNext(todo[index + 1]));
        if (waits) {
          const d = await device().catch(() => undefined);
          if (d?.server.connected && !away && !unreachable(d.server)) await traffic(d, done);
        }
        if (held) {
          held.looks.push(done);
          if (evidence?.screenshots) framed.add(done);
        } else if (waits) held = { report: done, n: steps.length, at, t0, looks: [], next: index + 1, before: commitBefore };
        else await record(done, steps.length, at, t0, commitBefore);
      }
    } catch (error) {
      const left = error instanceof Error ? error.message : String(error);
      // The app leaving says nothing of why: its host's log does (a fatal error, a native module FastSim cannot answer).
      const crash = /App disconnected mid-call|the app is gone/.test(left) ? appCrashed(options.hostLog, base.root, browserMark) : undefined;
      const raw = crash ? `${left}: ${crash}` : left;
      const within = (error as { macroSteps?: string[] } | undefined)?.macroSteps;
      const named = within?.length ? `in ${within.join(', in ')}: ${raw}` : raw;
      const [head = '', ...rest] = named.split('\n');
      const message = interruptionNotes.length ? [`${head} (${interruptionNotes.join('; ')})`, ...rest].join('\n') : named;
      const missing = error instanceof HostLacks ? error.missing : lacking(raw);
      if (missing) {
        // Not the app's doing: the rest of the case would be standing on a step that never happened.
        unsupported = true;
        // The agent says why when it can (a release bundle, where commands registered behind __DEV__ never ran).
        const why = error instanceof HostLacks ? `(${error.why})` : /(?:Unknown method \S+|language switch) (\(.+\))$/.exec(named)?.[1];
        const said = `this host has no ${missing}${why ? ` ${why}` : ''}`;
        steps.push({ step: text, status: 'unsupported', ms: Date.now() - t0, error: said });
        log(`  🚫 ${text}  — ${said}`);
        ended('unsupported');
        continue;
      }
      if (!failed) wanted = soughtBy(filledValues.has(step) ? { ...step, value: filledValues.get(step)! } : step);
      if (!failed && !why) sought = wanted;
      failed = true;
      if (index < setupLength) setupFailed = true;
      const ms = Date.now() - t0;
      const broke: StepReport = { step: text, status: 'failed', ms, error: message, ...phased(phases, ms) };
      lookedScreen = undefined;
      const looked = await lookedAfter(step);
      // A see or wait has just read the screen; a press or a type reads it once more, only when it fails. LogBox is
      // named even when the message already says a view the app did not draw is in front: it is that view.
      const said = message.includes(NATIVE_COVER) || message.includes(NOT_DRAWN);
      const seen = lookedScreen ?? (said || step.verb === 'app.press' || step.verb === 'app.type' ? await screenNow() : undefined);
      const cover = logboxNote(seen) ?? (said || !seen ? undefined : nativeCover(seen));
      if (cover) broke.error = `${message} (${cover})`;
      if (looked) broke.looked = looked;
      if (step.verb === 'app.wait' && looked?.target) {
        const [first = '', ...more] = message.split('\n');
        broke.error = [`${first}${sightingNote(trail)}${cover ? ` (${cover})` : ''}`, ...more].join('\n');
      }
      if (pressMoved && steps.length - pressMoved.at <= 1) {
        const [first = '', ...more] = (broke.error ?? message).split('\n');
        broke.error = [`${first} (${pressMoved.note})`, ...more].join('\n');
      }
      // A sheet the press before opened late (after an await in its handler) shows only in the screen now.
      if (pressSheet && !pressSheet.kind && steps.length + 1 - pressSheet.n <= 2) {
        const now = (await device().catch(() => undefined))?.screen().catch(() => undefined);
        const opened = (await now)?.sheet;
        if (opened && opened.at >= pressSheet.at) pressSheet.kind = opened.kind;
        // A share library's native call (react-native-share's RNShare.open) is no JS call the agent sees; the host
        // lists it among the native values the app called, with no time: said as likely, not as certain.
        else if (await offers('nativeValues')) {
          const reads = readsOf(await (await device().catch(() => undefined))?.command('nativeValues').catch(() => undefined));
          // The call that opens the sheet, not a helper beside it (isBase64File).
          const share = reads.find(
            (r) => r.called && r.readAs === 'function' && /share/i.test(r.module) && /^(open|share\w*|show\w*)$/i.test(r.property ?? ''),
          );
          if (share) {
            pressSheet.kind = `${share.module}.${share.property}()`;
            pressSheet.native = true;
          }
        }
      }
      if (pressSheet?.kind && steps.length + 1 - pressSheet.n <= 2) {
        const [first = '', ...more] = (broke.error ?? message).split('\n');
        const note = pressSheet.native
          ? `the app called ${pressSheet.kind} during this case, most likely at the press at step ${pressSheet.n}, ${pressSheet.said}: ${sheetNote('it', 'a system share sheet on a device').replace(/^it opened /, '')}`
          : sheetNote(`the press at step ${pressSheet.n}, ${pressSheet.said},`, pressSheet.kind);
        broke.error = [`${first} (${note})`, ...more].join('\n');
      }
      steps.push(broke);
      log(`  ❌ ${text}  — ${(broke.error ?? message).split('\n')[0]}  (${Date.now() - t0}ms${phaseNote(broke)})`);
      ended('failed');
      await flush();
      if (keeping || capturing) await record(broke, steps.length, at, t0, commitBefore);
      if (options.failureShot && !options.dry && !broke.screenshot) await shootFailure(broke, steps.length, options.failureShot);
    }
    // For a person watching the app: the step's effect stays on screen before the next one. Not counted in the step's time.
    if (options.pace && !options.dry && !failed && !options.signal?.aborted && (step.verb.startsWith('app.') || config.macros?.[step.verb]))
      await sleep(options.pace);
  }

  await flush();
  stepAt = -1;
  let endShot: string | undefined;
  if (options.endShot && !options.dry && !options.setupOnly) {
    // A screen still drawing what the last step set off is not the one the person asked to see.
    const d = await device().catch(() => undefined);
    if (d?.server.connected && !away) await d.idle({ quietMs: 300, timeoutMs: 5000 }).catch(() => undefined);
    fs.rmSync(options.endShot, { force: true });
    const why = await shoot(options.endShot);
    if (why) warn(`no picture of the last screen (--shot): ${why}`);
    else endShot = options.endShot;
  }
  if (waitedRoute && !failed && !away && !options.dry) {
    const d = await device().catch(() => undefined);
    if (d?.server.connected) await routeStayed(d);
  }
  // A case that changes what the next one runs on (a face enrolled on a shared Simulator) puts it back here, whether
  // its steps passed, failed or were skipped. A teardown step that fails is said and does not change the result.
  if (options.leaveOpen && c.teardown.length && !options.dry && !options.setupOnly)
    warn(`the teardown (${c.teardown.length} step(s)) was not run: the app was left open as the case ended, with what the case made`);
  if (!options.dry && !options.setupOnly && !options.signal?.aborted && !options.leaveOpen) {
    for (const step of c.teardown) {
      try {
        const outcome = await perform(step);
        log(`  ${outcome === 'skipped' ? '⏭️' : '↩️'} teardown ${label(step)}`);
      } catch (error) {
        warn(`teardown ${label(step).trim()} failed: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`);
      }
    }
  }
  if (mocksSet) {
    for (const line of await unmatchedMocks()) warn(line);
    // Read before the rules go: clearing them forgets what the sockets brought.
    if (steps.some((s) => s.status === 'failed')) {
      const d = await device().catch(() => undefined);
      pushes = [...(await pushesOverMocks(d)), ...(await writesOverMocks(d))];
    }
    // An app left open goes on getting the answers the case gave it.
    if (!options.leaveOpen) await clearMocks();
  }
  if (requestsSeen !== undefined) {
    const d = await device().catch(() => undefined);
    // The last answers of the case, given a moment to arrive.
    for (let i = 0; d && inFlight.size && i < 5; i++) {
      await sleep(200);
      await completeInFlight(d);
    }
    await d?.command('networkBodies', { on: false }).catch(() => undefined);
  }
  // Every step that shares a frame (one that only looked, with `onChange`) follows it to its new name.
  const compacted = new Map(await Promise.all(compacting));
  for (const step of steps) if (step.screenshot && compacted.has(step.screenshot)) step.screenshot = compacted.get(step.screenshot);
  if (encoding.length > 0) {
    const until = Date.now() + 15_000;
    while (encoding.some((f) => !fs.existsSync(f)) && Date.now() < until) await sleep(25);
    // A frame that never arrived is not offered to a report.
    for (const s of steps) if (s.screenshot && encoding.includes(s.screenshot) && !fs.existsSync(s.screenshot)) delete s.screenshot;
  }
  // A run that asked for frames and kept some says which steps it has none for, never leaving a gap to be found by eye
  // (a host may drop frames after a relaunch). A host that kept none at all is said by the run.
  if (steps.some((s) => s.screenshot)) {
    const missing = steps.flatMap((s, n) => (framed.has(s) && !s.screenshot ? [n + 1] : []));
    for (const n of missing) steps[n - 1]!.noShot ??= 'no frame was kept for this step';
    if (missing.length) warn(`${FRAME_MISSING} ${ranges(missing)}: --screenshots asked for one and none was kept`);
  }
  if (tracing && options.traces) {
    await (await device().catch(() => undefined))?.command('traceContext', { traceparent: null }).catch(() => undefined);
    // A backend exports in batches, a moment after the requests it served.
    await options.traces.settle(tracing.traceId);
    for (const [index, spans] of options.traces.take(tracing.traceId, tracing.steps)) {
      const s = steps[index];
      // A step that set off thousands of spans keeps the first ones; a report is not a profiler.
      if (s) s.backend = spans.slice(0, 1500);
    }
    fileRequestsByTrace(steps, tracing.steps);
  }
  if (options.setupOnly && (!failed || options.setupOnly.failed)) options.setupOnly.keep({ scope, latest, ran: [...ran], steps });
  if (!options.dry) options.goOn?.keep({ scope, latest, ran: [...ran] });
  if (options.dry) failed = steps.some((s) => s.status === 'failed');
  const report: CaseReport = {
    id: c.id,
    title: c.title,
    ...aboutOf(c),
    file: c.file,
    result: failed ? 'failed' : unsupported ? 'unsupported' : 'passed',
    ms: Date.now() - started,
    steps,
    ...(warnings.length ? { warnings } : {}),
    ...(Object.keys(onSkipped).length ? { onSkipped } : {}),
    ...(onHeld.size ? { onHeld: [...onHeld] } : {}),
    ...(dumps.length ? { dumps } : {}),
    ...(endShot ? { endShot } : {}),
  };
  if (options.events) report.events = recorded;
  if (routeTrace.cursor !== undefined) {
    await gather();
    const walked = routeLog.map((e) => e.route);
    while (walked.length > 0 && walked[0] === routesStale) walked.shift();
    report.routes = [...new Set(walked)].sort();
    stepRoutes(steps.slice(firstRun), actedAt, routeLog);
  }
  if (!options.dry && !options.setupOnly && (await offers('nativeValues'))) {
    const reads = readsOf(await (await device().catch(() => undefined))?.command('nativeValues').catch(() => undefined));
    if (reads.length > 0) report.nativeValues = reads;
  }
  if (hostFilm.on && film) {
    const d = await device();
    const stopped = (await d.command('record', { stop: true }).catch(() => undefined)) as { bytes?: unknown } | undefined;
    if (await finishHostFilm(d, film, stopped)) report.video = film;
  }
  if (hostFilm.from !== undefined && film) {
    const from = hostFilm.from;
    const segments = [...hostFilm.parts, ...(report.video ? [{ file: film, from, to: steps.length }] : [])];
    const joined = segments.length > 1 && (await joinParts(film, segments));
    if (!joined) {
      // A step's second counts in video.mp4: those before the relaunch are not in it, and the step that relaunched goes on at its start.
      for (const step of steps.slice(0, from)) delete step.videoS;
      if (steps[from]?.videoS !== undefined) steps[from]!.videoS = 0;
      if (hostFilm.parts.length) report.videoParts = hostFilm.parts.map((p) => ({ file: p.file, fromStep: p.from + 1 }));
      if (from > 0)
        warn(
          `the film ${report.video ? `in ${path.basename(film)} starts during step ${from + 1}` : 'after the relaunch is missing'}: the host was started again there (a relaunch), and what it filmed before ${hostFilm.parts.length ? `is in ${hostFilm.parts.map((p) => path.basename(p.file)).join(', ')}, shown beside it in report.html (with ffmpeg installed they are joined into one)` : 'did not play and was not kept'}`,
        );
    }
  }
  if (osFilm) {
    if (!options.signal?.aborted) await sleep(FILM_TAIL_MS);
    await osFilm.stop().catch(() => false);
    if (keepFilm(osFilm.file, await settledFilm(osFilm.file))) report.video = osFilm.file;
    for (const note of osFilm.notes ?? []) warn(note);
  }
  const length = report.video ? filmSeconds(report.video) : undefined;
  if (length !== undefined) {
    const after = steps.filter((s) => s.videoS !== undefined && s.videoS > length + 0.5).length;
    if (after) warn(`${SHORT_FILM}: it plays ${length.toFixed(1)} s, and ${after} step(s) happened after its end`);
  }
  const brokeAt = report.video ? steps.find((s) => s.status === 'failed') : undefined;
  if (brokeAt?.videoS !== undefined) {
    const gif = failureGif(report.video!, brokeAt.videoS + brokeAt.ms / 1000);
    if (gif) report.gif = gif;
  }
  // A host's film is timed by the app's clock, which jumps ahead while the app waits: its still stretches are not time anyone waited.
  if (hostFilm.file && report.video) await (options.cutStill ?? cutStill)(report.video, steps);
  for (const film of [report.video, ...(report.videoParts ?? []).map((p) => p.file)]) {
    if (film && (await (options.shrinkFilm ?? shrinkFilm)(film)) === 'no-ffmpeg' && !saidNoFfmpeg) {
      saidNoFfmpeg = true;
      warn('films are kept as recorded: with ffmpeg installed they are about a tenth of the size');
    }
  }
  // Kept off the screen, never out of the report: what LogBox would have shown is said with the case.
  if (keepingLogBoxOut) {
    const d = await device().catch(() => undefined);
    for (const line of d?.server.connected ? await logboxDismissed(d) : []) {
      warnings.push(line);
      log(`  ⚠ ${line}`);
    }
  }
  // What the film said came after the report was made.
  if (warnings.length) report.warnings = warnings;
  const browsers = options.dry ? [] : browsersOpened(options.hostLog, browserMark);
  const hostHints = options.dry ? [] : hostNativeHints(options.hostLog, browserMark, base.root);
  if (hostHints.length) report.hostHints = hostHints;
  const nativeRequests = options.dry ? [] : nativeRequestHints(options.hostLog, browserMark);
  if (nativeRequests.length) report.nativeRequests = nativeRequests;
  if (browsers.length) {
    report.browsers = browsers;
    log(`  ↪ the app opened an in-app browser: ${browsers.join(', ')}`);
  }
  if (failed && !options.dry && !options.setupOnly && !options.signal?.aborted) {
    const d = await device().catch(() => undefined);
    const away = unreachable(d?.server);
    // A step that failed on its own reading of the screen left no reasons; ask for them, about this case only.
    const front = away ? await inFront(d) : {};
    const prompt = front.prompt ?? (!away && d && onPhone(d.server) && d.server.appState === 'inactive' ? 'inactive' : undefined);
    // What was in front is kept in a picture, whether or not the run keeps frames: the words alone say little.
    const picture = away && d && onPhone(d.server) && !steps.find((st) => st.status === 'failed')?.screenshot ? await awayPicture() : undefined;
    const seen = picture ? ` (picture: ${picture})` : '';
    const appPackage = d?.appId ?? undefined;
    const other = front.window && !(appPackage && front.window.startsWith(`${appPackage}/`)) ? front.window : undefined;
    if (prompt) why = `  • ${promptNote(prompt)}${seen}`;
    else if (away) why = `  • ${d?.inBackground ? leftOutside(d.opened) : away}${other ? `; in front: ${other}` : ''}${seen}`;
    // The fixtures command that stopped answering owes nothing to the app: its requests and native modules explain nothing.
    else if (/(?:^|: )the fixtures command (?:ended|did not answer within)/.test(steps.find((st) => st.status === 'failed')?.error ?? ''))
      why =
        '  • the step failed outside the app: the fixtures command gave no answer (a busy or stopped backend). Run it again with fewer jobs, or look at that command';
    else if (!why && d?.server.connected) why = (await whyFor(base, sought, started, mark, true, optionalTargets, c.id).catch(() => '')) || undefined;
    // Said first: a request error the app shrugged off reads as the cause when the gesture before did nothing.
    if (noEffect && !prompt && !away)
      why = [
        `  • the step before it changed nothing on screen (step ${noEffect.n}, ${noEffect.step}): it touched something that does not move or answer, so what came after it never showed. Check that step's target first`,
        why,
      ]
        .filter(Boolean)
        .join('\n');
    // A rule nothing matched is often the cause itself: the app asked the network for what the case meant to answer.
    const idle = warnings.filter((w) => /^mock (rule|hold|patch) .* never matched/.test(w));
    if (idle.length) why = [...idle.map((w) => `  • ${w}`), why].filter(Boolean).join('\n');
    // An in-app browser in front of the app on a device takes what the case reads; on FastSim, none is drawn.
    if (browsers.length)
      why = [`  • the app opened an in-app browser during the case (${browsers.join(', ')}): FastSim draws none; on a device it is in front of the app`, why]
        .filter(Boolean)
        .join('\n');
    let screen = d?.server.connected && !away ? await d.screen().catch(() => undefined) : undefined;
    if (searchClosed) {
      const was = searchClosed.screen.presenting
        ? `closed the ${searchClosed.screen.presenting.modal ? 'modal' : 'sheet'} it searched`
        : `left ${searchClosed.screen.route ?? 'the screen'}`;
      why = [
        `  • scrolling to look for the target ${was} (now on ${searchClosed.now.route ?? '?'}${searchClosed.now.presenting ? ' with a layer' : ''}); the screen below is as it was before the search. \`scroll: false\` keeps the step from scrolling (it reads only what is in view), or scroll inside it with app.swipe first`,
        why,
      ]
        .filter(Boolean)
        .join('\n');
      screen = searchClosed.screen;
    }
    // A wait that ended a moment before its target came: what explains a missing element (a refused request, an empty
    // state) explains nothing, and the screen kept beside it shows the target.
    const waited = steps.find((st) => st.status === 'failed');
    const late =
      screen && !searchClosed && waited?.error && /Timed out waiting for/.test(waited.error) && waited.error.includes('(never in the tree')
        ? wanted
        : undefined;
    const lateId = late?.testId;
    const lateText = late?.text;
    const came = screen && late && presented(screen).find((e) => (lateId ? e.testId === lateId : lateText !== undefined && says(e, lateText)));
    if (came && waited?.error) {
      const name = lateId ? `#${lateId}` : JSON.stringify(lateText);
      waited.error = waited.error.replace(/\(never in the tree[^)]*\)/, '(it came just after the wait ended)');
      why = [
        `  • ${name} is on screen now: it came just after the wait ended, so the wait is too short, not the screen wrong. Give the step a longer timeoutMs than the app takes to show it (slides that turn by themselves, a delay in its code)`,
        ...(why ?? '').split('\n').filter((l) => l.trim() && !l.includes(`${name} is not on screen`)),
      ].join('\n');
    }
    const logbox = logboxNote(screen);
    if (logbox && !why?.includes("React Native's LogBox")) why = [`  • ${logbox}`, why].filter(Boolean).join('\n');
    // A backend's version gate refuses every request after the first: said first, with the guessed values it read.
    const hello = d ? helloOf(d) : undefined;
    const answersNative = hello?.app?.runtime === 'headless' ? 'headless' : hello?.native && hello.commands?.includes('clock') ? 'fastsim' : undefined;
    if (d?.server.connected && !away && answersNative) {
      const requests = (await d.requests().catch(() => undefined))?.requests ?? [];
      const gate = requests.some((r) => r.status === 417 || r.status === 426)
        ? versionGateNote(requests, {
            reads: report.nativeValues,
            own: ownVersionConstants(base.root),
            dependencies: appFacts(base.root, base.config.app).dependencies,
            nativeMocks: config.nativeMocks,
            host: answersNative,
          })
        : undefined;
      if (gate) why = [`  • ${gate}`, why].filter(Boolean).join('\n');
    }
    // A control the release bundle FastSim runs never drew, which the app's source draws only behind __DEV__.
    const failure = steps.find((st) => st.status === 'failed')?.error;
    const devOnly = answersNative === 'fastsim' && failure ? devOnlyReason(base.root, failure) : undefined;
    if (devOnly) why = [`  • ${devOnly}`, why].filter(Boolean).join('\n');
    if (pushes.length) why = [why, ...pushes.map((p) => `  • ${p}`)].filter(Boolean).join('\n');
    if (d?.server.connected && !away) {
      const events = await d.trace(mark).catch(() => undefined);
      const made = events?.events.flatMap((e) => (e.kind === 'request' ? [e] : [])) ?? [];
      // A host with no network (FastSim reaches only this machine) leaves every third-party call unanswered: listed
      // under every failure, they push out the requests that say something. Their hosts go in one line.
      const hello = helloOf(d);
      const offline =
        hello?.native && hello.commands?.includes('clock')
          ? made.filter((e) => !e.mocked && !e.status && !isLocal(e.url) && !allowedUrl(base.config.network?.allow, e.url))
          : [];
      const offHosts = [...new Set(offline.map((e) => /^\w+:\/\/([^/]+)/.exec(e.url)?.[1] ?? e.url))];
      report.evidence = {
        screen: screen ? describeScreen(screen, { limit: 40 }) : undefined,
        requests: events
          ? [
              ...made
                .filter((e) => !offline.includes(e))
                .map(requestLine)
                .slice(-8),
              ...(offline.length
                ? [
                    `${offline.length} request(s) off this machine got no answer, as this host has no network: ${offHosts.slice(0, 4).join(', ')}${offHosts.length > 4 ? ', …' : ''}`,
                  ]
                : []),
            ]
          : undefined,
        why,
      };
    } else if (away) report.evidence = { why };
    const reasons = (why ?? '')
      .split('\n')
      .map((l) => l.replace(/^\s*•\s*/, '').trim())
      .filter((l) => l.length > 0);
    if (reasons.length > 0) report.diagnosis = reasons;
  }
  if (!failed && !options.dry) {
    const d = await device().catch(() => undefined);
    if (d?.inBackground) log(`  ↪ ${leftOutside(d.opened)}`);
    else if (!failed && d && onPhone(d.server) && d.server.appState === 'inactive')
      warn('the app is inactive at the end of the case: a system alert or prompt is in front of it, so the last checks may have read what was not visible');
  }
  if (!options.dry && !options.setupOnly) {
    const broke = steps.find((s) => s.status === 'failed');
    const ran = await device().catch(() => undefined);
    const hello = ran?.server?.hello;
    const stopped = steps.find((s) => s.status === 'unsupported');
    noteCaseEnd(
      { case: c.id, target: targetOf(hello), lane: laneLabel(hello, ran?.info?.type) },
      broke && report.result === 'failed'
        ? {
            at: Date.now(),
            failed: `${broke.step}: ${(broke.error ?? '').split('\n')[0]}`,
            ...(broke.error ? { error: broke.error } : {}),
            ...(report.evidence?.screen ? { screen: report.evidence.screen } : {}),
            ...(report.hostHints ? { hostHints: report.hostHints } : {}),
            ...(report.nativeRequests ? { nativeRequests: report.nativeRequests } : {}),
            ...(report.evidence?.why ? { why: report.evidence.why } : {}),
            ...(report.evidence?.requests?.length ? { requests: report.evidence.requests } : {}),
          }
        : undefined,
      report.result === 'unsupported' && stopped ? `${stopped.step}: ${stopped.error ?? ''}` : undefined,
    );
    scopeWhy(
      ran?.server?.port,
      {
        at: started,
        since: mark,
        case: c.id,
        ...(broke ? { failed: `${broke.step}: ${(broke.error ?? '').split('\n')[0]}` } : {}),
      },
      platformOf(ran),
    );
  }
  return report;
};
