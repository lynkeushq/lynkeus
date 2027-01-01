import type { RequestRecord } from './index.js';
/**
 * What a run of cases leaves behind: a directory anything can read without
 * knowing how the run was made.
 *
 *   run.json            a RunManifest
 *   cases.jsonl         one RunCase per line, one line per attempt, in the order they ran
 *   <case id>/…         what a case's steps point at: frames, a film
 *
 * Whoever writes it is an engine; whoever reads it (a report, a dashboard, a
 * script) depends on this file and on nothing else. A field is only ever
 * added. Anything that would change the meaning of an existing field raises
 * RUN_SCHEMA, and a reader refuses a schema it does not know.
 */
export const RUN_SCHEMA = 1;

/** Where an event was observed: inside the app, or by the backend the app talks to. */
export type RunEventOrigin = 'app' | 'server';

export type RunEvent = {
  origin: RunEventOrigin;
  name: string;
  props?: Record<string, unknown>;
  /** Who it was sent to, when the engine can tell: 'mixpanel', 'datadog', … */
  provider?: string;
  /** The route the app was on, for an event observed in the app. */
  route?: string;
  /** ISO 8601, when the source says. */
  at?: string;
  /** The request that caused it, for a server event: what files it under a step. */
  requestId?: string;
};

/** `unsupported`: the host the run was on has no way to do the step; it says nothing about the app. */
export type RunStepStatus = 'passed' | 'failed' | 'skipped' | 'unsupported';

/**
 * What the backend did for a step, from the traces it exported: the request the step's app sent, and the
 * queries, jobs and calls out it set off. One per span, in the order they began; `depth` nests them.
 */
export type RunBackendSpan = {
  name: string;
  /** server, client, internal, producer or consumer, as OpenTelemetry says. */
  kind: string;
  /** Milliseconds after the step began. */
  at: number;
  ms: number;
  depth: number;
  /** The service that exported it, when it says. */
  service?: string;
  error?: string;
  /** What it did: method, route, status, table, job class, host called. */
  attributes?: Record<string, string | number | boolean>;
};

/**
 * Where a step's time went, timed where the runner waits anyway. `marks`: where the trace and the requests stood
 * before it acted. `target`: waiting for its target to be listed, clear and enabled (a scroll to it included).
 * `action`: the command itself, the agent's wait for the target to hold still included. `settle`: the app going quiet
 * after it. `wait`: an `app.wait`, or the wait for the route a nav leads to. `look`: an `app.see`. `events`: reading
 * what the app told its analytics. `other`: the rest, the runner's own reads between them (the screen, the trace, a
 * frame). A macro's steps add to the step that runs it.
 */
export type RunStepPhase = 'marks' | 'target' | 'action' | 'settle' | 'wait' | 'look' | 'events' | 'relaunch' | 'other';

export type RunStep = {
  /** The step as the case words it. */
  step: string;
  status: RunStepStatus;
  ms: number;
  /** Its `ms` by phase, those it spent time in; `other` is the rest, the runner's own work, so the phases add up to `ms`. */
  phases?: Partial<Record<RunStepPhase, number>>;
  error?: string;
  /** Which part of the case it belongs to. */
  section?: 'setup' | 'steps';
  /** The numbered section of the case's steps it falls under, from the comment that opens it (`# 3 A wrong PIN` reads `3 A wrong PIN`). */
  heading?: string;
  events?: RunEvent[];
  /** The screen the app was on when the step ended, by its route name, when the run kept it. */
  route?: string;
  /** A frame taken once the step was done, relative to the run directory. */
  screenshot?: string;
  /** The same step's frame from a run of the base branch, relative to the run directory, for a failed step. */
  baseScreenshot?: string;
  /** The second of the case's film this step starts at. */
  videoS?: number;
  /** Where the step touched the screen, when the film was asked for its touches. */
  touch?: RunTouch;
  /** What the backend did for it, when the backend exports traces to the run. */
  backend?: RunBackendSpan[];
  /** The requests the app sent while it ran, with headers and bodies whose secrets are hidden. */
  requests?: RequestRecord[];
  /** What the app printed while it ran: its console, the errors it did not catch, its native log. */
  logs?: RunLogLine[];
  /** On a failed `app.see` or `app.wait` for a target: what the step saw of the screen and of its target. */
  looked?: RunLooked;
  /** On a step that should have a `screenshot` and has none (a failed one, or any when frames were asked for): why. */
  noShot?: string;
};

/** A tap, or a swipe when `to` is there: points as parts of the window, 0 to 1 from its top left. */
export type RunTouch = { x: number; y: number; to?: { x: number; y: number } };

/** What a failed `see` or `wait` kept: the whole listing at the failure, the scrolls it made, and what its target was last seen as. */
export type RunLooked = {
  /** Every element of the screen at the failure, as `lynkeus screen --all` lists them: off the window, hidden with its reason, covered. Cut at 150 elements. */
  listing: string;
  /** The scrolls the step made, in order (the first 20). */
  scrolls: RunScroll[];
  /** How many scrolls the step made, when more than `scrolls` holds. */
  scrollsTotal: number;
  /** What the target was seen as: `found` is false when it was never in the element tree during the step. */
  target?: { found: boolean; last?: string; seen: RunSighting[] };
};

/** A scroll the step made: which way the content was taken, when (ms into the step), and the first and last element of the listing before and after. */
export type RunScroll = { atMs: number; direction: 'down' | 'up'; moved: boolean; before: RunEdges; after: RunEdges };
export type RunEdges = { count: number; first?: string; last?: string };
/** The target's state when it changed (at most 8), `atMs` into the step and `scrolls` made so far: `not in the tree`, `on screen`, `below the window`, `covered`, `inert`, `hidden (<reason>)`… */
export type RunSighting = { atMs: number; scrolls: number; state: string };

/** A printed line: `at` in ms since the epoch; `source` is `js`, `native` or `host`. */
export type RunLogLine = { at: number; level: 'debug' | 'info' | 'warn' | 'error'; source: string; text: string; stack?: string };

/** A case that passed whose analytics events or errors differ from its last pass on the same target. */
export type RunEventChange = {
  id: string;
  /** `<who to>: <name>`, names with their ids and numbers as `*`: sent by the last pass, not by this one. */
  lost: string[];
  added: string[];
  /** Errors met now and not then: failed requests, error logs, errors reported to SDKs, backend errors. */
  errors: string[];
  /** The pass it was compared with: when, at what commit, and its report when the service compared them. */
  against: { at: string; commit?: string; url?: string };
};

export type RunCase = {
  id: string;
  title?: string;
  description?: string;
  /** What the case says about itself: why it matters, what is true when it starts, its ticket and expected outcome. */
  about?: { description?: string; why?: string; given?: string; ticket?: string; expected?: string };
  /** The case file, relative to where the run was started. */
  file: string;
  /** 1 for the first try; a case that failed and ran again has a line for each. */
  attempt: number;
  /**
   * A hash of what the case ran (its steps and the macros they call, as the file was when it ran, committed or not).
   * Runs of different versions are not compared to call a case flaky.
   */
  version?: string;
  /** `unsupported`: one of its steps could not be done on this host, so it proved nothing here. */
  result: 'passed' | 'failed' | 'unsupported';
  /**
   * The reason of a case marked as a known bug (`knownBug` in its frontmatter), when this run speaks of the bug. With
   * `result: 'failed'` the bug is still there and the run is not failed by it; with `passed` it is gone and the run
   * fails until the mark is removed. Absent when the case failed before it reached the bug.
   */
  knownBug?: string;
  /** ISO 8601. */
  startedAt: string;
  ms: number;
  steps: RunStep[];
  /** Why it failed, as rules read off the screen, the requests and the trace. */
  diagnosis?: string[];
  /** When a step failed: the screen, the requests since the case began, and why. */
  evidence?: { screen?: string; requests?: string[]; why?: string };
  /** The case's film, relative to the run directory. */
  video?: string;
  /** A GIF of the seconds before the failure, cut from the film, relative to the run directory. */
  gif?: string;
  /** Earlier parts of the film, cut where the host was started again (a relaunch) and not joined; `video` holds what came after. */
  videoParts?: { file: string; fromStep: number }[];
  /** What the run noticed that did not change the result: a teardown step that failed, a mock rule nothing matched, a relaunch before the first step. */
  warnings?: string[];
};

/** The four facts a run can pin at launch. */
export type RunLaunchFact = 'seed' | 'locale' | 'timeZone' | 'epoch';

/**
 * What the run asked its hosts to start with. `seed` makes random values repeatable, `locale` is a language tag
 * (`es-AR`), `timeZone` an IANA name, `epoch` the instant (ISO 8601, UTC) the app's clock starts at. `unsupported`
 * names the facts that were asked for and the host the run used could not apply (an attached simulator or emulator
 * has the Mac's time zone and clock, and its app's own random values: a seed there makes only the case's `{{random.*}}`
 * repeatable); the run is still valid, it just did not have them.
 */
export type RunLaunch = {
  seed?: string;
  locale?: string;
  timeZone?: string;
  epoch?: string;
  unsupported?: RunLaunchFact[];
};

/**
 * A native property the app read that its host could not answer, so the host's own default stood in: Lynkeus FastSim
 * (`host: 'fastsim'`) answers with a function, which reads as true, and headless with undefined. `called` says whether
 * the app ever called that function: one read and never called is a constant with a wrong value, or a method the app
 * only took a reference to (the CLI tells them apart by the module's TurboModule spec, when it finds one). A read of a whole
 * module that does not exist has no `property`. The cases config's `nativeMocks` sets it.
 *
 * `readAs: 'empty'` is a whole module headless's fallback answered, because the library that needs it has no mock:
 * each method a no-op that resolves empty (its reads follow as `function`). `package` names the library that read it.
 */
export type RunNativeValue = {
  module: string;
  property?: string;
  platform: 'ios' | 'android';
  host: 'fastsim' | 'headless';
  readAs: 'function' | 'undefined' | 'empty';
  called?: boolean;
  /** The app passed the call a callback that nothing called: it waits for it. */
  callback?: boolean;
  package?: string;
};

export type RunManifest = {
  schema: typeof RUN_SCHEMA;
  /** ISO 8601. */
  startedAt: string;
  /** Absent while the run is going, or when it was cut short. */
  finishedAt?: string;
  /** What the app said it runs on: 'ios', 'android', … */
  platform?: string;
  /** Whether the app ran on a device or simulator (true) or hosted without one. */
  native?: boolean;
  /**
   * Where the app ran: `ios` (a Simulator or iPhone), `android` (an emulator or phone), `fastsim-ios`,
   * `fastsim-android` or `headless`. `platform` alone does not tell a FastSim run from a Simulator's; a report
   * compares a run only with runs of the same target. Absent in runs made before it was recorded.
   */
  target?: string;
  /** Where the run was made from, when it was a git checkout. */
  /** `remote`: the repository's web address (no credentials); `changed`: files with changes no commit has (at most 20 of `changedCount`). */
  /**
   * `pushed`: what of it the remote has, as the clone knew when the run began (its remote-tracking refs, not a
   * request): the branch, and the commit on any remote branch. A report links only what is there. A branch only this
   * machine has is replaced by the remote branch that holds the commit, and `localBranch` keeps its name.
   *
   * `contains`, `tree`, `pr` and `base` tell a report which earlier runs are of code this one has, so that it is not
   * compared with someone's open pull request: the newest commits up to this one (at most 300) with their trees and the
   * pull requests their messages say were merged; this commit's tree; the pull request a GitHub run is for; and the
   * branch pull requests merge into.
   */
  git?: {
    branch?: string;
    localBranch?: string;
    commit?: string;
    remote?: string;
    changed?: string[];
    changedCount?: number;
    pushed?: { branch: boolean; commit: boolean };
    tree?: string;
    pr?: number;
    base?: string;
    contains?: { commits: string[]; trees: string[]; prs: number[] };
  };
  /** The seed, locale, time zone and epoch the run was asked to launch with; absent when it asked for none. */
  launch?: RunLaunch;
  /** The native properties the app read that its host could not answer, over every case of the run. */
  nativeValues?: RunNativeValue[];
  /**
   * Cases by their last attempt. `cases` counts those that ran; `skipped`, those of a run on several targets whose own
   * `targets:` leave this one out, which are in no other count (absent when there were none). `knownBugs`: cases that
   * failed as their `knownBug` says, not in `failed`; one that passes in spite of it is in `failed`.
   */
  totals?: { cases: number; passed: number; failed: number; unsupported: number; retried: number; skipped?: number; knownBugs?: number };
  /** The cases counted in `totals.skipped`, with why. */
  skipped?: { id: string; why: string }[];
  /** Cases that passed whose events or errors differ from their last pass on this target. */
  eventChanges?: RunEventChange[];
};
