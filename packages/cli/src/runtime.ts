/**
 * Runs one command from an argv: resolve, parse, run, and on failure read the
 * evidence. The terminal, session lines, a recording's stdin, cases and the
 * MCP server all come through here.
 */
import { execFileSync } from 'node:child_process';
import { nativeHttpClients, nativeHttpNote } from './knowledge/nativeHttp.js';
import fs from 'node:fs';
import path from 'node:path';

import type { AgentServer } from 'lynkeus-client';

import { UsageError } from './args.js';
import { withoutModule, isEditedNote, runTargetOf } from './cases/flakes.js';
import { appFacts, ownVersionConstants, versionGateNote } from './cases/nativeValues.js';
import { GRAPH_FORMAT, graphFile, lynkeusDir, saveGraph } from './config.js';
import { readJson } from './files.js';
import * as screens from './knowledge/screens.js';
import type { ScreenGraph } from './knowledge/types.js';
import { passedCommit, usualFailures } from './knowledge/eventChanges.js';
import { describeWhy, explain } from './knowledge/why.js';
import { foldWhy } from './knowledge/whyNoise.js';
import { COMPACT, screenGist } from './cases/screenGist.js';
import { type Base, helpFor, parseFor, resolve } from './registry.js';
import { runtimeAt } from './runtimes/index.js';
import { type Expected, expectedOf } from './targets.js';

/** `lane`: the lane the answer is about when it is not the attached app's (`why` explaining a FastSim case). */
export type Outcome = { text?: string; json?: unknown; code: number; error?: string; why?: string; lane?: string };

/**
 * Why the app cannot answer now, worded to stand alone: gone, or a phone's app behind another one (suspended, its
 * socket open and silent); undefined when it can. A host keeps answering in the background, so only a phone counts.
 */
export const unreachable = (server: Partial<Pick<AgentServer, 'gone' | 'appState' | 'hello'>> | undefined): string | undefined => {
  if (server?.gone) return 'the app is gone (crashed or closed)';
  if (server?.appState === 'background' && onPhone(server)) return 'the app went to the background (another app is in front)';
  return undefined;
};

type HelloLane = { platform?: string; native?: boolean; backend?: string; commands?: string[] };

export { withoutModule };

/** What to do about `withoutModule`, said wherever such an app is refused. */
export const moduleFix = (platform: string | undefined, appId?: string): string =>
  `${appId ? `${appId} is` : 'the app is'} a build without the Lynkeus native module (another build installed over the one setup made, or one built before lynkeus-agent was added), so nothing can press in it: build and install it again (\`lynkeus setup${platform ? ` --platform ${platform}` : ''} --rebuild\`)`;

/**
 * The lane an app runs in, from its hello, for an answer to name: a FastSim host, the headless host, or a phone's OS
 * (`type` tells an iPhone from a Simulator once the device is known).
 */
export const laneLabel = (hello: HelloLane | null | undefined, type?: string): string | undefined => {
  if (!hello?.platform) return undefined;
  const ios = hello.platform === 'ios';
  if (withoutModule(hello))
    return `${type === 'physical' ? (ios ? 'iPhone' : 'Android phone') : ios ? 'iOS Simulator' : 'Android emulator'}, without the native module`;
  if (!hello.native) return 'headless';
  if (hello.commands?.includes('clock')) return `FastSim ${ios ? 'iOS' : 'Android'}`;
  if (type === 'physical') return ios ? 'iPhone' : 'Android phone';
  return ios ? 'iOS Simulator' : 'Android emulator';
};

/**
 * The note `appNote` gives, from what was told last: the app now driven (its identity and lane), the apps on the port
 * turned away. Answers the note, or undefined when nothing changed, and what to remember for the next answer.
 */
export const drivenNote = (
  now: { key: string; lane: string; name?: string; away: { key: string; lane: string; name: string; platform?: string }[]; port: number },
  told: { key?: string; lane?: string; away?: string },
): { note?: string; told: { key: string; lane: string; away: string } } => {
  const notes: string[] = [];
  if (told.key && told.key !== now.key)
    notes.push(`now driving the ${now.lane} app; the ${told.lane} app the answers came from before left (closed, relaunched or sent away)`);
  const away = now.away
    .map((a) => a.key)
    .sort()
    .join(',');
  if (now.away.length && away !== told.away) {
    const others = [...new Set(now.away.map((a) => `${a.name} on ${a.lane}`))].join(', ');
    const platforms = [...new Set(now.away.flatMap((a) => (a.platform ? [a.platform] : [])))];
    notes.push(
      `this answer is from ${now.name ? `${now.name} on ` : 'the app on '}${now.lane}, the app attached on port ${now.port}; ${others} dials the same port and waits while it is attached (expected with two devices up, not an error): case run and why reach it with --on${platforms.length ? ` ${platforms.join('|')}` : ''}; screen, press and the other tools stay on the ${now.lane} app until it closes (status lists both)`,
    );
  }
  return { ...(notes.length ? { note: notes.join('; ') } : {}), told: { key: now.key, lane: now.lane, away } };
};

/** An answer to a command that drove the app, headed by the lane it came from. */
export const fromLane = (lane: string | undefined, text: string): string => (lane ? `[${lane}] ${text}` : text);

/** A simulator, an emulator or a phone, where the OS puts other apps in front; a host stands in for the OS and never does. */
export const onPhone = (server: Partial<Pick<AgentServer, 'hello'>> | undefined): boolean =>
  server?.hello?.native === true && !server.hello.commands?.includes('clock');

/**
 * What is in front of the app when the OS put something there, said to stand alone; undefined while the app is.
 * `opened` is a URL the app handed the OS, which names what came up.
 */
export const awayNote = (server: Partial<Pick<AgentServer, 'appState' | 'hello'>> | undefined, opened?: string): string | undefined => {
  if (!onPhone(server)) return undefined;
  const state = server?.appState;
  if (state !== 'background' && state !== 'inactive') return undefined;
  const back = 'what it lists is not what is on screen; bring it back with os appstate active (the os_appstate tool over MCP), or relaunch it';
  if (opened)
    return `the app went to the background: it opened ${opened}, and ${/^https?:/i.test(opened) ? 'the browser' : 'another app'} is in front; ${back}`;
  if (state === 'inactive') return `the app is inactive: a system screen is in front of it (a permission prompt, Control Center); ${back}`;
  return `the app went to the background: another app or a system screen is in front; ${back}`;
};

/**
 * What `why` reads about on a port: the last case or command that ran there, so a failure from before it (a probe the
 * app did not know, a step of an earlier case) is not given as its cause. `since` is the app's trace sequence at its
 * start, where known; `failed` the step or command that failed, with its own error.
 */
export type WhyScope = { at: number; since?: number; case?: string; failed?: string };
// Two apps can share a port (`case run --on ios,android`, routed by platform), so what a run kept is keyed by the
// port and the platform of the app that ran it: a `why` on one lane never reads the other's case.
const lane = (port: number | undefined, platform: string | undefined) => `${port ?? ''}:${platform ?? ''}`;
const scopes = new Map<string, WhyScope>();
let runsGoing = 0;
// When a command or case last ran outside a `case run` (a press, a wait): after it, `why` is about that, not the run.
let commandAt = 0;
export const scopeWhy = (port: number | undefined, scope: WhyScope, platform?: string): void => {
  scopes.set(lane(port, platform), scope);
  if (runsGoing === 0) commandAt = Math.max(commandAt, scope.at);
};
export const whyScope = (port: number | undefined, platform?: string): WhyScope | undefined => scopes.get(lane(port, platform));
export const platformOf = (device: { server?: { hello?: { platform?: string } | null } } | undefined): string | undefined => device?.server?.hello?.platform;

/** The `--on` name of the lane an app runs in, from its hello: `fastsim:ios`, `headless`, `android`… */
export const targetOf = (hello: HelloLane | null | undefined): string | undefined => {
  if (!hello?.platform) return undefined;
  if (withoutModule(hello)) return hello.platform;
  if (!hello.native) return 'headless';
  return hello.commands?.includes('clock') ? `fastsim:${hello.platform}` : hello.platform;
};

/**
 * A case that failed, as its run read it at the failure: a FastSim or headless host the run started is gone by the
 * time `why` is asked, so the reasons, screen and requests are kept instead of read again.
 */
export type KeptFailure = {
  at: number;
  case: string;
  failed: string;
  /** That its steps changed since it last passed, and which. */
  edited?: string;
  /** How an answer names the lane (`FastSim iOS`), and its `--on` name (`fastsim:ios`). */
  lane?: string;
  target?: string;
  why?: string;
  requests?: string[];
  /** The failing step's whole error, of which `failed` holds the first line. */
  error?: string;
  /** The screen listing at the failure. */
  screen?: string;
  /** The native calls the host's log says it answered nothing for, with how to answer them. */
  hostHints?: string[];
  /** The request headers the host's log says carry a native value it does not know. */
  nativeRequests?: string[];
};
type Unrun = { case: string; target?: string; stopped: string };
/** `runs`: how many runs went on at once, whose cases are kept together. */
type KeptRun = { at: number; runs: number; cases: number; lanes: Set<string>; failed: KeptFailure[]; unrun: Unrun[] };
let lastRun: KeptRun | undefined;
// Each case's last outcome on each lane, across runs: on a server several agents share, the last run may be another
// agent's, and `why` with a case names whose failure to explain. A pass drops the case's failure on that lane.
const byCase = new Map<string, KeptFailure | 'passed'>();
// The failure a case's last pass came after (its first attempt, or the run before), for `why` to show when asked by name.
const failedBefore = new Map<string, KeptFailure>();
const CASES_KEPT = 500;
const caseKey = (id: string, target: string | undefined) => `${id}\n${target ?? ''}`;

/** A `case run` begins: what `why` keeps of the run before it is dropped. Call the function it returns when the run ends. */
export const noteRunStart = (at = Date.now()): (() => void) => {
  // Beside a run still going (another agent's, on a shared server), its failures so far are kept too: dropping them
  // would let "the last run failed nothing" be said while one of them failed.
  if (runsGoing > 0 && lastRun) lastRun.runs += 1;
  else lastRun = { at, runs: 1, cases: 0, lanes: new Set(), failed: [], unrun: [] };
  runsGoing += 1;
  let ended = false;
  return () => {
    if (!ended) runsGoing -= 1;
    ended = true;
  };
};

/** A case of the current run ended: a failure is kept; a pass of the same case on the same lane (a retry) drops its failure. */
export const noteCaseEnd = (
  c: { case: string; target?: string; lane?: string },
  failure?: Omit<KeptFailure, 'case' | 'target' | 'lane'>,
  /** The step a host could not do, of a case that ended `unsupported`. */
  stopped?: string,
): void => {
  if (!lastRun) return;
  lastRun.unrun = lastRun.unrun.filter((u) => u.case !== c.case || u.target !== c.target);
  if (stopped) lastRun.unrun.push({ case: c.case, ...(c.target ? { target: c.target } : {}), stopped });
  lastRun.cases += 1;
  if (c.lane) lastRun.lanes.add(c.lane);
  lastRun.failed = lastRun.failed.filter((f) => f.case !== c.case || f.target !== c.target);
  if (failure) lastRun.failed.push({ ...failure, ...c });
  const key = caseKey(c.case, c.target);
  const last = byCase.get(key);
  if (failure) failedBefore.delete(key);
  else if (last && last !== 'passed') failedBefore.set(key, last);
  else failedBefore.delete(key);
  byCase.delete(key);
  byCase.set(key, failure ? { ...failure, ...c } : 'passed');
  if (byCase.size > CASES_KEPT) {
    const oldest = byCase.keys().next().value!;
    byCase.delete(oldest);
    failedBefore.delete(oldest);
  }
};

/** A case's failure on a lane came after its steps were edited: `why` says so first, as the edit is the likeliest cause. */
export const noteEdited = (id: string, target: string | undefined, edited: string): void => {
  const kept = byCase.get(caseKey(id, target));
  for (const f of [...(kept && kept !== 'passed' ? [kept] : []), ...(lastRun?.failed.filter((l) => l.case === id && l.target === target) ?? [])])
    f.edited = edited;
};

/** The failure right before a case's last pass on `on` (any lane without it): its first attempt when it passed on a retry. */
export const failureBeforePass = (id: string, on?: string): KeptFailure | undefined =>
  [...failedBefore.entries()]
    .filter(([key]) => key.split('\n')[0] === id && (!on || key.split('\n')[1] === on))
    .map(([, f]) => f)
    .sort((a, b) => b.at - a.at)[0];

/**
 * The last failure of one case, on `on` when given (else on whichever lane failed last), from any run on this server;
 * `passed` when it last passed everywhere it ran, undefined when it never ran here.
 */
export const keptCaseFailure = (id: string, on?: string): KeptFailure | 'passed' | undefined => {
  const outcomes = [...byCase.entries()].filter(([key]) => key.split('\n')[0] === id && (!on || key.split('\n')[1] === on)).map(([, o]) => o);
  if (!outcomes.length) return undefined;
  const failures = outcomes.filter((o): o is KeptFailure => o !== 'passed');
  return failures.reduce<KeptFailure | undefined>((a, f) => (!a || f.at >= a.at ? f : a), undefined) ?? 'passed';
};

/**
 * What `why` with no target explains: the case that failed last in the most recent run, on `on` when given, unless a
 * command was given after it. `passed` when that run failed nothing (on that lane), so an older failure is not given.
 */
export const keptFailure = (on?: string): KeptFailure | { passed: { cases: number; lanes: string[]; unrun: Unrun[] } } | undefined => {
  // A run refused before any case (a stale bundle, no target here) leaves what came before it.
  if (!lastRun || lastRun.cases === 0 || commandAt > lastRun.at) return undefined;
  const failed = lastRun.failed.filter((f) => !on || f.target === on);
  const last = failed.reduce<KeptFailure | undefined>((a, f) => (!a || f.at >= a.at ? f : a), undefined);
  if (last) return last;
  return { passed: { cases: lastRun.cases, lanes: [...lastRun.lanes], unrun: lastRun.unrun.filter((u) => !on || u.target === on) } };
};

/**
 * Said beside `why` with no target when several runs went on at once: whose failure it gave is the caller's to check.
 * `shown` is the case it explained.
 */
export const overlappingRuns = (shown?: string, on?: string): string | undefined => {
  if (!lastRun || lastRun.runs < 2) return undefined;
  const others = [...new Set(lastRun.failed.filter((f) => f.case !== shown && (!on || f.target === on)).map((f) => f.case))];
  const failed = others.length ? `; also failed: ${others.slice(0, 5).join(', ')}${others.length > 5 ? ` and ${others.length - 5} more` : ''}` : '';
  return `  (${lastRun.runs} runs overlapped on this server, so this may be another run's${failed}. For yours, name it: why --case <id>, \`case\` over MCP)`;
};

const SLUG_LANES: Record<string, string> = { 'fastsim-ios': 'FastSim iOS', 'fastsim-android': 'FastSim Android', headless: 'headless' };
/** How an answer is headed for a run's target (`fastsim:android` → `FastSim Android`). */
export const targetLane = (target: string): string => SLUG_LANES[target.replace(':', '-')] ?? target;

/**
 * A failure read back from a run's folder (`why --run`): the process keeps only each case's latest outcome, so a
 * failure an earlier run kept on disk (`runs/<name>`, or an `--out` folder) is read from its cases.jsonl. The run's
 * own folder, or one folder per target in it. The failure of `id` when given, else the run's last failed case, on `on`.
 */
export const runFailure = (root: string, run: string, id?: string, on?: string): KeptFailure | string => {
  const dir = [path.resolve(root, run), path.join(lynkeusDir(root), 'runs', run)].find((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
  if (!dir) return `no run folder ${run}: give a folder (an evidence or case run --out) or a name under ${path.join(lynkeusDir(root), 'runs')}`;
  const slug = on?.replace(':', '-');
  // A target's own folder (`<run>/fastsim-android`) says its target in run.json, so its failure is named by that lane.
  const ownTarget = (): string | undefined => {
    const named = SLUG_LANES[path.basename(dir)] ? path.basename(dir) : undefined;
    try {
      const t = (JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')) as { target?: unknown }).target;
      return typeof t === 'string' && t ? t : named;
    } catch {
      return named;
    }
  };
  const files = [
    ...(fs.existsSync(path.join(dir, 'cases.jsonl')) ? [{ file: path.join(dir, 'cases.jsonl'), target: ownTarget() }] : []),
    ...fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'cases.jsonl')))
      .map((e) => ({ file: path.join(dir, e.name, 'cases.jsonl'), target: e.name })),
  ].filter((f) => !slug || f.target === slug);
  if (!files.length) return `${dir} holds no cases.jsonl${on ? ` for ${on}` : ''}: not a run folder${on ? ' on that target' : ''}`;
  type Line = {
    id: string;
    result: string;
    knownBug?: string;
    startedAt?: string;
    steps?: { step: string; status: string; error?: string }[];
    evidence?: { screen?: string; requests?: string[]; why?: string };
    diagnosis?: string[];
  };
  const failed = files.flatMap(({ file, target }) =>
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((l) => {
        try {
          const c = l.trim() ? (JSON.parse(l) as Line) : undefined;
          return c && c.result === 'failed' && (!id || c.id === id) ? [{ c, target }] : [];
        } catch {
          return [];
        }
      }),
  );
  // A known bug failing as its mark says is no news: the failure asked about is the other one, on whichever target.
  const news = failed.filter((f) => !f.c.knownBug);
  const last = (news.length ? news : failed).reduce<(typeof failed)[number] | undefined>(
    (a, f) => (!a || (f.c.startedAt ?? '') >= (a.c.startedAt ?? '') ? f : a),
    undefined,
  );
  if (!last) return `${id ? `${id} did not fail` : 'no case failed'} in ${dir}${on ? ` on ${on}` : ''}: there is no failure there to explain`;
  const { c, target } = last;
  const rel = path.relative(root, dir);
  // A folder outside the project (`/tmp/…`) reads better whole than as a climb of `../`.
  const where = !rel ? dir : rel.startsWith('..') ? dir : rel;
  const broke = c.steps?.find((s) => s.status === 'failed');
  const edited = c.diagnosis?.find(isEditedNote);
  const rest = c.diagnosis?.filter((d) => d !== edited);
  const why = c.evidence?.why ?? (rest?.length ? rest.map((d) => `  • ${d}`).join('\n') : undefined);
  return {
    at: Date.parse(c.startedAt ?? '') || 0,
    case: c.id,
    failed: broke ? `${broke.step}: ${(broke.error ?? '').split('\n')[0]}` : 'a step (the run kept no failed step)',
    ...(target ? { target: target.replace('-', ':'), lane: `${SLUG_LANES[target] ?? target} in ${where}` } : { lane: where }),
    ...(broke?.error ? { error: broke.error } : {}),
    ...(c.evidence?.screen ? { screen: c.evidence.screen } : {}),
    ...(edited ? { edited } : {}),
    ...(why ? { why } : {}),
    ...(c.evidence?.requests?.length ? { requests: c.evidence.requests } : {}),
  };
};

export const describeKept = (kept: KeptFailure, asked?: boolean, noise?: readonly string[]): string => {
  const head = `${asked ? `the last failure of ${kept.case}${kept.lane ? ` on ${kept.lane}` : ''}` : `the last failed case of the last run (${kept.case}${kept.lane ? `, on ${kept.lane}` : ''})`} failed at ${kept.failed}`;
  // The step's own cause and the screen come whole every time: the run's answer may have cut them (brief, a target of
  // `on`), and only the reasons after them repeat from one failure to the next.
  const cause = (kept.error ?? '')
    .split('\n')
    .slice(1)
    .filter((l) => l.trim());
  const shownCause = cause.slice(0, COMPACT.errorLines);
  const screen = kept.screen?.trim() ? ['  screen at the failure:', ...screenGist(kept.screen).map((l) => `    ${l}`)] : [];
  const why = kept.why?.trim() ? foldWhy(kept.why, { noise }) : describeWhy([]);
  const requests = kept.requests?.length ? `  requests: ${kept.requests.join(', ')}` : undefined;
  return [
    head,
    ...shownCause.map((l) => `    ${l}`),
    ...(cause.length > shownCause.length ? [`    … ${cause.length - shownCause.length} more lines`] : []),
    ...screen,
    ...(kept.edited ? [`  • ${kept.edited}`] : []),
    why,
    ...(kept.hostHints?.length ? ['  the host answered nothing for (its log):', ...kept.hostHints.map((h) => `    ${h}`)] : []),
    ...(kept.nativeRequests?.length
      ? ['  a native value the host does not know reaches what the app sends (its log):', ...kept.nativeRequests.map((h) => `    ${h}`)]
      : []),
    requests,
    '  (as the run read it at the failure)',
  ]
    .filter(Boolean)
    .join('\n');
};

type Printed = { at: number; level: string; text: string };
// A run that keeps the console takes it from the app after each step: the lines it took are kept here a while, so
// `why` still reads what the app logged during the step before (where a fetch whose body it could not use failed).
const printed = new Map<string, Printed[]>();
const PRINTED_KEPT = 200;
export const notePrinted = (port: number | undefined, lines: Printed[], platform?: string): void => {
  if (lines.length) printed.set(lane(port, platform), [...(printed.get(lane(port, platform)) ?? []), ...lines].slice(-PRINTED_KEPT));
};

const heldLogs = async (device: Awaited<ReturnType<Base['device']>>): Promise<Printed[]> =>
  device.server.hello?.commands?.includes('logs')
    ? device.command('logs').then(
        (raw) =>
          (Array.isArray(raw) ? (raw as Partial<Printed>[]) : []).flatMap((l) =>
            typeof l?.text === 'string' && typeof l.at === 'number' ? [{ at: l.at, level: String(l.level ?? 'info'), text: l.text }] : [],
          ),
        () => [],
      )
    : Promise.resolve([]);

// Where each lane's current case began in its app's log: the last line's time on the app's own clock (a host's
// virtual clock included), so a line printed before it never counts for this case, whatever the clocks say.
const logMarks = new Map<string, number>();

/**
 * A case begins on this app: what the app logged before (an earlier case, an earlier run on a port a new host took
 * again) is not this case's, so `why` never quotes another case's error.
 */
export const markLogs = async (device: Awaited<ReturnType<Base['device']>>): Promise<void> => {
  const key = lane(device.server.port, platformOf(device));
  printed.delete(key);
  const held = await heldLogs(device).catch(() => []);
  logMarks.set(
    key,
    held.reduce((latest, l) => Math.max(latest, l.at), Number.NEGATIVE_INFINITY),
  );
};

// What the app logged from `startedAt` on, and since its case began: lines a run already took, and those the app
// still holds (read, not taken).
const printedSince = async (device: Awaited<ReturnType<Base['device']>>, startedAt: number | undefined): Promise<Printed[]> => {
  const key = lane(device.server.port, platformOf(device));
  const held = await heldLogs(device);
  const after = logMarks.get(key) ?? Number.NEGATIVE_INFINITY;
  const all = [...(printed.get(key) ?? []), ...held].filter((l) => l.at > after);
  const unique = all.filter((l, i) => all.findIndex((o) => o.at === l.at && o.text === l.text) === i);
  return fromStart(unique, startedAt, (l) => l.at);
};

/**
 * The screen, requests and trace after a failure, read as rules; empty when there is nothing to read. Only what
 * happened from `startedAt` on (from trace sequence `since` on, where given) counts. `skipped`: the targets the case's
 * optional steps looked for and did not find. `caseId`: the case, whose last pass says since when the source may have changed.
 */
export const whyFor = async (
  base: Base,
  expected?: Expected,
  startedAt?: number,
  since?: number,
  inCase?: boolean,
  skipped?: string[],
  caseId?: string,
): Promise<string> => {
  try {
    const device = await base.device();
    // Each read would wait out its whole timeout.
    const away = unreachable(device.server);
    if (away) return `  • ${away}: nothing on its screen can be read`;
    const [screen, requests, trace] = await Promise.all([device.screen(), device.requests(), device.trace(since)]);
    const branch = diffBase();
    // Locally a change is often committed on a branch whose base nobody named: the commit the case last passed on is one.
    const passedOn = !branch && caseId ? passedCommit(base.root, runTargetOf(device.server.hello ?? undefined), caseId) : undefined;
    const sourceDiff = expected?.text ? changesSinceBase(base.root, branch ?? passedOn) : undefined;
    const lastSeen = expected?.text && screen.route ? screens.lastRead(lynkeusDir(base.root), screen.route) : undefined;
    const textInSource = expected?.text && !expected.contains ? sourceHolds(base.root, expected.text) : undefined;
    const during = duringCommand(requests.requests, startedAt);
    const logs = await printedSince(device, startedAt).catch(() => []);
    // Read, not taken: a run takes them after the step, for the step's report.
    const sdkEvents = device.server.hello?.commands?.includes('analytics')
      ? await device.command('analytics').then(
          (raw) => (Array.isArray(raw) ? (raw as { name?: unknown }[]) : []).flatMap((e) => (typeof e?.name === 'string' ? [e.name] : [])),
          () => [],
        )
      : [];
    // The name a run keeps its passes under (`fastsim-ios`), not the one `--on` takes.
    const target = runTargetOf(device.server.hello ?? undefined);
    const usual = target ? usualFailures(base.root, target) : undefined;
    const events = since === undefined ? fromStart(trace.events, startedAt, (e) => e.t) : trace.events;
    // A refusal at the app's start explains every command after it, so all its requests count. A case's run says it itself.
    const gate = inCase ? undefined : versionGate(base, device.server.hello, requests.requests);
    const read = describeWhy(
      explain({
        screen,
        requests: during.slice(-40),
        inFlight: requests.inFlight,
        pending: requests.requests.filter((r) => r.status === undefined && !r.error),
        now: Date.now(),
        trace: events.slice(-40),
        target: expected,
        fetchedBefore: during.length < requests.requests.length,
        ...(device.server.hello?.native && device.server.hello.commands?.includes('clock') ? { noNetwork: true, allowHosts: base.config.network?.allow } : {}),
        ...(sourceDiff ? { sourceDiff, ...(branch ? { sinceBase: true } : passedOn ? { sincePass: true } : {}) } : {}),
        ...(lastSeen ? { lastSeen } : {}),
        ...(inCase ? { inCase } : {}),
        ...(usual?.size ? { usual } : {}),
        ...(skipped?.length ? { skipped } : {}),
        ...(textInSource === undefined ? {} : { textInSource }),
        ...(logs.length ? { logs: logs.slice(-40) } : {}),
        ...(sdkEvents.length ? { sdkEvents: sdkEvents.slice(-40) } : {}),
        ...(nativeHttpClients(base.root).length ? { nativeHttp: nativeHttpNote(nativeHttpClients(base.root)) } : {}),
      }),
    );
    // Told the refusal, "nothing explains it" is no longer so.
    return [gate && `  • ${gate}`, gate && !read.includes('•') ? undefined : read].filter(Boolean).join('\n');
  } catch {
    return '';
  }
};

/** The app refused as too old by its backend, on a host that guessed the version it sent; undefined when neither. */
const versionGate = (base: Base, hello: (HelloLane & { app?: { runtime?: string } }) | null | undefined, requests: Parameters<typeof versionGateNote>[0]) => {
  const host = hello?.app?.runtime === 'headless' ? 'headless' : hello?.native && hello.commands?.includes('clock') ? 'fastsim' : undefined;
  if (!host || !requests.some((r) => r.status === 417 || r.status === 426)) return undefined;
  return versionGateNote(requests, {
    own: ownVersionConstants(base.root),
    dependencies: appFacts(base.root, base.config.app).dependencies,
    nativeMocks: base.config.cases?.nativeMocks,
    host,
  });
};

/**
 * Whether a tracked file of the app holds the longest word of `text` (letter case aside), so a text the source no
 * longer has is told from one the screen failed to show. Undefined when it cannot be told: no word long enough to mean
 * something, a word that reads as data (digits), outside a git checkout, or git too slow.
 */
export const sourceHolds = (root: string, text: string): boolean | undefined => {
  const word = text
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !/\d/.test(w))
    .sort((a, b) => b.length - a.length)[0];
  if (!word) return undefined;
  try {
    // Cases, their config and tests quote the old text themselves: only what the app ships counts.
    const quoting = [':!*.lock', ':!.lynkeus', ':!*.md', ':!*.snap', ':!*.test.*', ':!*.spec.*', ':!**/__tests__/**', ':!lynkeus.config.json'];
    execFileSync('git', ['grep', '-q', '-I', '-i', '-F', '--untracked', '-e', word, '--', '.', ...quoting], {
      cwd: root,
      timeout: 3000,
      stdio: 'ignore',
    });
    return true;
  } catch (error) {
    // 1: no match. Anything else (not a checkout, a timeout) says nothing.
    return (error as { status?: number }).status === 1 ? false : undefined;
  }
};

/** `ci` says what the branch is compared with: its changes are committed, and `why` reads them too. A sha only. */
const diffBase = (): string | undefined => (/^[0-9a-f]{7,40}$/.test(process.env.LYNKEUS_DIFF_BASE ?? '') ? process.env.LYNKEUS_DIFF_BASE : undefined);

/** The app folder's changes since `base`, else uncommitted, with no context lines; undefined outside a git checkout or when git is slow. */
export const changesSinceBase = (root: string, base: string | undefined): string | undefined => {
  try {
    return execFileSync('git', ['diff', '-U0', '--no-color', '--no-ext-diff', '--relative', base ?? 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return undefined;
  }
};

/**
 * The requests made while the failed command ran, and a little before: a 403 from minutes ago is not why a wait
 * failed now. Only when the app's clock reads like this machine's (a simulator, an emulator); a host on a clock of
 * its own keeps them all.
 */
export const duringCommand = <R extends { startedAt: number }>(requests: R[], startedAt: number | undefined, now = Date.now()): R[] =>
  fromStart(requests, startedAt, (r) => r.startedAt, now);

const fromStart = <T>(items: T[], startedAt: number | undefined, at: (item: T) => number, now = Date.now()): T[] => {
  if (startedAt === undefined || items.length === 0) return items;
  const latest = Math.max(...items.map(at));
  if (Math.abs(latest - now) > 10 * 60_000) return items;
  return items.filter((item) => at(item) >= startedAt - 3000);
};

const TARGET_ARG: Record<string, number> = { press: 0, see: 0, wait: 0, swipe: 1, nav: 0, type: 1 };

const laneOf = async (base: Base) => {
  const device = await base.device().catch(() => undefined);
  return { port: device?.server?.port, platform: platformOf(device) };
};

/**
 * Whether a source file the graph was read from changed after it, or a folder holding one gained or lost a file (a
 * new screen in an Expo Router app is a new file, with no edit anywhere else). Stats only, no parse.
 */
export const graphStale = (root: string, graph: Pick<ScreenGraph, 'files'>, builtMs: number): boolean => {
  const folders = new Set<string>();
  for (const file of Object.keys(graph.files)) {
    const at = path.join(root, file);
    folders.add(path.dirname(at));
    const stat = fs.statSync(at, { throwIfNoEntry: false });
    if (!stat || stat.mtimeMs > builtMs) return true;
  }
  for (const folder of folders) if ((fs.statSync(folder, { throwIfNoEntry: false })?.mtimeMs ?? 0) > builtMs) return true;
  return false;
};

/**
 * A command that reads the route graph builds it when there is none and again when the source changed since, instead
 * of failing or answering from an old map: no agent or person has to remember `map build`, and `case new` after an
 * edit to the app already knows its new screen. Any runtime whose routes can be read here gets one.
 */
const graphFirst = async (root: string, required: boolean): Promise<void> => {
  const file = graphFile(root);
  const builtMs = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  const had = builtMs === undefined ? undefined : readJson<ScreenGraph>(file);
  // A graph with no screen is read again: the navigators may have been added since, or found by a newer Lynkeus.
  // One an older Lynkeus read lacks what this one reads (which component declares a route), even with the source unchanged.
  if (had && builtMs !== undefined && had.format === GRAPH_FORMAT && Object.keys(had.screens ?? {}).length > 0 && !graphStale(root, had, builtMs)) return;
  const runtime = await runtimeAt(root);
  if (runtime.graphMissing(root)) return;
  const graph = await runtime.buildGraph(root);
  saveGraph(root, graph);
  // A command about screens on an empty map would answer as if the app had none: say why instead.
  if (required && Object.keys(graph.screens).length === 0)
    throw new Error(`the route map is empty: ${graph.warnings[0] ?? 'no screen was found in the source'}`);
};

export const execute = async (argv: string[], base: Base): Promise<Outcome> => {
  const found = resolve(argv);
  if (!found) return { code: 2, error: `unknown command "${argv.slice(0, 2).join(' ')}"; \`lynkeus help\` lists them` };
  const { command, rest } = found;
  let parsed: ReturnType<typeof parseFor>;
  try {
    parsed = parseFor(command, rest);
  } catch (error) {
    if (error instanceof UsageError) return { code: 2, error: `${error.message}\n\n${helpFor(command)}` };
    throw error;
  }
  if (parsed.flags.help) return { code: 0, text: helpFor(command) };
  const startedAt = Date.now();
  try {
    if (command.needs === 'graph' || command.readsGraph) await graphFirst(base.root, command.needs === 'graph');
    const result = await command.run({ ...base, ...parsed });
    if (TARGET_ARG[command.name] !== undefined) {
      const on = await laneOf(base);
      scopeWhy(on.port, { at: startedAt }, on.platform);
    }
    if (result === undefined) return { code: 0 };
    if (typeof result === 'string') return { code: 0, text: result };
    return {
      code: result.code ?? 0,
      text: result.text ?? (result.json === undefined ? undefined : JSON.stringify(result.json)),
      json: result.json,
      ...(result.lane ? { lane: result.lane } : {}),
    };
  } catch (error) {
    const out: Outcome = { code: 1, error: error instanceof Error ? error.message : String(error) };
    const at = TARGET_ARG[command.name];
    if (at !== undefined) {
      const on = await laneOf(base);
      scopeWhy(on.port, { at: startedAt, failed: `${argv.join(' ')}: ${out.error}` }, on.platform);
      const why = await whyFor(base, expectedOf(parsed.args[at]), startedAt);
      if (why) out.why = why;
    }
    return out;
  }
};
