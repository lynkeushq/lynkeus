/**
 * `case run --on`: the same cases on several targets at once (the app on the iOS Simulator, the app on the Android
 * emulator, Lynkeus FastSim, the headless host), each run as `case run` runs on it alone, and answered with one line
 * per case per target. A target this machine cannot run on is said once, with why, and fails nothing, unless the project
 * declared it (`--on targets`): then the check is incomplete and says so. `simulator` is whichever device's app is
 * attached, as before there were two.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { FlagValues } from '../args.js';
import type { Base, Ctx, Result } from '../registry.js';
import type { ProgressEvent } from './progress.js';
import { writeLastRun } from './progress.js';
import { editedGist, isEditedNote } from './flakes.js';
import { isAnotherFailure, knownBugsNote, markOutOfDate, type Outcome, outcomeOf } from './knownBug.js';
import type { CaseReport } from './runner.js';
import { screenGist } from './screenGist.js';

export const TARGETS = ['simulator', 'ios', 'android', 'fastsim', 'fastsim:ios', 'fastsim:android', 'headless'] as const;
export type TargetName = (typeof TARGETS)[number];
/** The targets that drive an app on a Simulator, emulator or phone, which dials the driver's own port. */
export const DEVICE_TARGETS: readonly TargetName[] = ['simulator', 'ios', 'android'];
/** The targets a CI job can start on its own, with no device: hosts. */
export const CI_TARGETS: readonly TargetName[] = ['headless', 'fastsim', 'fastsim:ios', 'fastsim:android'];
// `all` names each platform's device and FastSim once: `simulator` and `fastsim` would be one of them again.
const ALL: readonly TargetName[] = ['ios', 'android', 'fastsim:ios', 'fastsim:android', 'headless'];

const NAMES: Record<string, TargetName> = {
  simulator: 'simulator',
  emulator: 'simulator',
  device: 'simulator',
  ios: 'ios',
  android: 'android',
  fastsim: 'fastsim',
  'fastsim:ios': 'fastsim:ios',
  'fastsim:android': 'fastsim:android',
  headless: 'headless',
};
const NAMED =
  'headless, fastsim:ios, fastsim:android, ios (the app on the iOS Simulator or an iPhone), android (the app on the Android emulator or a phone), fastsim (the last bundle, either platform), simulator (the attached app on either platform; emulator and device stand for it)';

/** A target as a file or folder name: `fastsim:ios` would not survive every file system. */
export const targetSlug = (t: TargetName): string => t.replace(':', '-');

const wordsOf = (value: string | readonly string[]): string[] =>
  (typeof value === 'string' ? value.split(',') : [...value]).map((w) => String(w).trim().toLowerCase()).filter(Boolean);

/** The targets a list names, in the order answers list them; a sentence starting with `where` when one is not a target. */
export const targetList = (value: string | readonly string[], where: string): TargetName[] | string => {
  const picked = new Set<TargetName>();
  for (const word of wordsOf(value)) {
    if (!NAMES[word]) return `${where}: ${word} is not a target. Name ${NAMED}`;
    picked.add(NAMES[word]);
  }
  if (picked.size === 0) return `${where} is empty: name one or more of ${NAMED}`;
  return TARGETS.filter((t) => picked.has(t));
};

/**
 * What `--on` names: targets, or `declared` for `targets`, each case on its own declared targets (the case's
 * `targets:`, else `cases.targets`). A sentence when it names something else.
 */
export const parseTargets = (value: string): TargetName[] | 'declared' | string => {
  const words = wordsOf(value);
  if (words.includes('targets')) return words.length === 1 ? 'declared' : '--on targets: alone, as each case declares its own (cases.targets)';
  if (words.length === 0) return `--on: name ${NAMED}, comma-separated, all, or targets`;
  const picked = new Set<TargetName>();
  for (const word of words) {
    if (word === 'all') for (const t of ALL) picked.add(t);
    else if (NAMES[word]) picked.add(NAMES[word]);
    else return `--on ${word}: not a target. Name ${NAMED}, comma-separated, all (every one this machine has), or targets (the project's, cases.targets)`;
  }
  return TARGETS.filter((t) => picked.has(t));
};

/**
 * The targets a case must pass on: its own `targets:` frontmatter, else the project's `cases.targets`. Undefined when
 * neither declares any; a sentence when one names something that is not a target.
 */
export const declaredTargets = (meta: Record<string, unknown>, project: readonly string[] | undefined, file?: string): TargetName[] | string | undefined => {
  const own = meta.targets;
  if (own !== undefined) {
    if (typeof own !== 'string' && !(Array.isArray(own) && own.every((t) => typeof t === 'string')))
      return `${file ?? 'a case'}: targets is a list of target names, as cases.targets`;
    return targetList(own as string | string[], `${file ?? 'a case'}: targets`);
  }
  if (project === undefined) return undefined;
  if (!Array.isArray(project)) return 'cases.targets in lynkeus.config.json is a list of target names';
  return targetList(project, 'cases.targets in lynkeus.config.json');
};

/**
 * Whether a run on `ran` (as run.json names it: `fastsim-ios`) is one of the targets a case must pass on. True when
 * none is declared, or the app did not say where it ran.
 */
export const isDeclared = (ran: string | undefined, declared: readonly TargetName[] | undefined): boolean =>
  !ran ||
  !declared ||
  declared.some((t) => targetSlug(t) === ran || (t === 'simulator' && (ran === 'ios' || ran === 'android')) || (t === 'fastsim' && ran.startsWith('fastsim')));

/** One line for a case its own `targets:` leave out of `target`, or undefined when it runs there. */
export const skippedOn = (meta: Record<string, unknown>, target: TargetName, label: string = target): string | undefined => {
  const own = declaredTargets(meta, undefined);
  if (!Array.isArray(own) || own.length === 0) return undefined;
  const hit = own.some(
    (t) => t === target || (target === 'simulator' && (t === 'ios' || t === 'android')) || (target === 'fastsim' && t.startsWith('fastsim')),
  );
  return hit ? undefined : `skipped on ${label}: its targets are ${own.join(', ')}`;
};

/** The first line of a failure's screen as the report kept it: route, navigators, the layer over it. */
const screenLine = (report: CaseReport): string | undefined => report.evidence?.screen?.split('\n')[0]?.trim() || undefined;

// What a failed case's line keeps of its screen under the route, brief or not: enough to see what was there without
// a call to `why`.
const SCREEN_ROWS = 8;
const screenRows = (report: CaseReport): string[] => {
  const screen = report.evidence?.screen;
  if (!screen) return [];
  const rows = screenGist(screen)
    .slice(1)
    .filter((l) => !l.startsWith('… ') || !l.includes('verbose'))
    .map((l) => l.trim());
  const listed = screen.split('\n').length - 1;
  const shown = rows.slice(0, SCREEN_ROWS);
  const told = shown.reduce((n, l) => n + (l.startsWith('… ') ? Number(/\d+/.exec(l)?.[0] ?? 0) : 1), 0);
  const left = listed - told;
  return [...shown, ...(left > 0 && rows.length > 0 ? [`… ${left} more (verbose shows the whole screen)`] : [])];
};

// What an answer prints of a dump: the kept file has all of it.
const DUMP_ROWS = 121;
const DUMP_REQUESTS = 12;

/**
 * What each `app.dump` step of a case printed, under the case's line: the screen there and the requests since, cut to a length unless `everything` or the step asked for all of it.
 * `file`: where the listing is kept, named first since whoever shows a long answer may cut it.
 */
export const dumpLines = (report: Pick<CaseReport, 'dumps'>, by = '    ', file?: string, everything = false): string[] =>
  (report.dumps ?? []).flatMap((d) => {
    const whole = everything || d.whole === true;
    const screen = d.screen.split('\n');
    const requests = d.requests ?? [];
    const cut = !whole && screen.length > DUMP_ROWS ? screen.length - DUMP_ROWS : 0;
    const before = whole ? 0 : Math.max(0, requests.length - DUMP_REQUESTS);
    return [
      `${by}📋 app.dump at step ${d.step}/${d.of}${file ? ` (kept in ${file})` : ''}:`,
      ...(cut ? screen.slice(0, DUMP_ROWS) : screen).map((l) => `${by}  ${l}`),
      ...(cut ? [`${by}  … ${cut} more`] : []),
      ...(requests.length
        ? [`${by}  requests:`, ...(before ? [`${by}    … ${before} earlier`] : []), ...requests.slice(before).map((r) => `${by}    ${r}`)]
        : []),
    ];
  });

/** Writes a case's dumps to `dir`, one file per case and target; the file, or undefined when there is nothing to keep or no way to. */
export const keepDumps = (report: Pick<CaseReport, 'id' | 'dumps'>, lane: string, dir: string | undefined): string | undefined => {
  if (!dir || !report.dumps?.length) return undefined;
  const file = path.join(dir, `${report.id.replace(/[^\w.=-]+/g, '_')}.${lane.replace(/[^\w.-]+/g, '-')}.txt`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${dumpLines(report, '', undefined, true).join('\n')}\n`);
    return file;
  } catch {
    return undefined;
  }
};

/** Said at the end of an answer that printed listings: the folder that has them whole. */
export const dumpsKeptNote = (reports: Pick<CaseReport, 'dumps'>[], dir: string): string[] =>
  reports.some((r) => r.dumps?.length) ? [`· each app.dump listing is kept whole in ${dir}`] : [];

/**
 * `brief`: each `app.dump` of a case as one line, its listing written to `dir` (one file per case and target) for
 * whoever wants to read it. A dump is for a person or an agent looking at one case, not for a suite's summary.
 */
export const briefDumpLine = (report: Pick<CaseReport, 'id' | 'dumps'>, lane: string, dir: string | undefined, by = '    '): string[] => {
  const dumps = report.dumps ?? [];
  if (!dumps.length) return [];
  const steps = dumps.map((d) => d.step).join(', ');
  const head = `${by}📋 ${dumps.length === 1 ? 'app.dump' : `${dumps.length} app.dump`} at step${dumps.length === 1 ? '' : 's'} ${steps}/${dumps[0]!.of}`;
  const file = keepDumps(report, lane, dir);
  return [`${head}: left out by brief${file ? `, the screen is in ${file}` : ' (a run without it prints the screen)'}`];
};

let saidDumpHint = false;

/**
 * Said once a process, with the first failed check: a check for text no screen has was how authors printed a screen
 * mid-case, a failed run each time (and a scroll that could close the sheet it looked at).
 */
export const dumpHint = (reports: Pick<CaseReport, 'steps' | 'result'>[]): string | undefined => {
  if (saidDumpHint) return undefined;
  const looked = reports.some((r) => r.result === 'failed' && r.steps.some((st) => st.status === 'failed' && /^app\.(see|wait)\b/.test(st.step)));
  if (!looked) return undefined;
  saidDumpHint = true;
  return 'to see the screen at any step without failing (or scrolling), put `app.dump` there: the case prints it and goes on';
};

export type SuiteReport = CaseReport & { retried?: boolean; firstTry?: string };
/** What one target's run answers: `reports` is missing when it could not start (its `text` says why). */
export type SuiteResult = Result & { reports?: SuiteReport[]; notes?: string[] };

/**
 * How a target runs here: the flags its run takes over the caller's, or why it cannot. `label` is how the answer names
 * it; `base`, the connection its run drives instead of the caller's, stopped with `stop` when the run ends.
 */
export type TargetPlan = { flags: FlagValues; jobs: number; label?: string; base?: Base; stop?: () => Promise<void> } | { unavailable: string };

export type OnTargetsOptions = {
  targets: TargetName[];
  /**
   * The cases the runs take, in the order the answer lists them. A case with `targets` runs only on those (its file
   * is what that target's run is given); one without, on every target.
   */
  cases: { id: string; title?: string; file?: string; targets?: readonly TargetName[] }[];
  /**
   * The targets are the ones the project declared (`--on targets`): one this machine cannot run on leaves the check
   * incomplete, and the run fails, instead of being named and passed over.
   */
  declared?: boolean;
  /**
   * The project's own list (`cases.targets`). A target only some cases ask for in their frontmatter and this machine
   * lacks is said, and leaves the rest of the check complete. Without it, every declared target counts.
   */
  project?: readonly TargetName[];
  plan: (target: TargetName) => Promise<TargetPlan>;
  run: (ctx: Ctx, target: TargetName) => Promise<SuiteResult>;
  /** A failed case in full, for verbose. */
  detail: (report: SuiteReport) => string;
  verbose: boolean;
  /**
   * Only what needs reading: the cases that did not pass (or passed on retry), each target's count, and each target's
   * notes cut to their first line. For a suite on several targets, where all-green is thirty lines that say nothing.
   */
  brief?: boolean;
  /** With `brief`, where each case's `app.dump` listings are written instead of printed. */
  dumpsDir?: string;
  /** Where the events of every target go, for case status; none when left out. */
  progressFile?: string;
  /** The events on stdout too (--progress json), the summary then on stderr. */
  jsonProgress?: boolean;
  /** The whole run's time: past `ms` every target stops, with `stop` as the reason. */
  budget?: { ms: number; stop: string };
  /** `cases` are only some of those the command's arguments name (`--left`). */
  partial?: boolean;
  /** Told what a stopped run did not reach, each case with its target. */
  onStopped?: (left: { id: string; target: TargetName }[]) => void;
};

/** What to do about the cases a run held to a budget did not reach. */
export const budgetAdvice = (left: string[]): string =>
  left.length
    ? `not run: ${left.slice(0, 8).join(', ')}${left.length > 8 ? ` and ${left.length - 8} more` : ''}; run them with \`--left\` (\`left: true\` over MCP), or give budget more seconds`
    : 'every case ran; give budget more seconds if its last one was cut short';

const MARK_KNOWN = '🐞';
const MARK = { passed: '✅', failed: '❌', unsupported: '🚫' } as const;
// From this many cases failing alike on a target, they are said on one line.
const GROUP_FAILED = 3;
const STEP_CHARS = 100;
const WHY_CHARS = 220;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const UNMATCHED_MOCK = /^mock (rule|hold|patch) .* never matched/;
// What a passing case still has to say in a summary of one line per case: it may have passed on the wrong thing.
const TELLING = [
  UNMATCHED_MOCK,
  / went to the network as the app started again, /,
  /^mock patch .* changed none: /,
  /^app\.press .* matched only part of /,
  /^app\.wait anyOf .* matched only part of /,
  /^app\.swipe .* changed nothing: /,
  /^app\.see #\S+: \d+ elements carry this testID/,
  /^launch\.(time|epoch) .* not applied: /,
];
// A teardown step that failed leaves the backend or the device as the case changed it, for every case after: said under
// the case's line on every target, brief or not.
const UNDONE = /^teardown .* failed: /;
// The lines of a failure's `why` its error and screen never tell: a push undid a mocked answer, the backend refused the
// app's version, the app's own text changed, a write answered 2xx and failed.
const DECISIVE = [
  /^the WebSocket \S+ brought the app /,
  / refused the app as too old /,
  /:\d+ changed it (since this case last passed|on this branch|in the working tree): /,
  /, and its body says .+: accepted and not done/,
];
const REASON_CHARS = 400;
const decisive = (report: SuiteReport): string[] =>
  report.result === 'failed'
    ? (report.evidence?.why ?? '').split('\n').flatMap((l) => {
        const said = /^\s*• (.+)$/.exec(l)?.[1];
        return said && DECISIVE.some((d) => d.test(said)) ? [clip(said, REASON_CHARS)] : [];
      })
    : [];

/**
 * How the first try of a case that passed on its retry failed, and what differed between the two when the steps tell:
 * a retry that passes must not hide state that leaked into the first (a case that began signed in with
 * another platform's session, and passed on its retry).
 */
export const retryNote = (first: CaseReport, again: CaseReport): string | undefined => {
  const at = first.steps.findIndex((s) => s.status === 'failed');
  const step = first.steps[at];
  if (!step) return first.diagnosis?.[0] ? `the first try failed: ${clip(first.diagnosis[0], STEP_CHARS)}` : undefined;
  const said = `the first try failed at step ${at + 1} ${clip(step.step, STEP_CHARS)}: ${clip(step.error?.split('\n')[0] ?? 'no error given', STEP_CHARS)}`;
  const then = step.route;
  const now = again.steps[at]?.route;
  if (!then || !now || then === now) return said;
  return `${said}; it was on ${then} there and the retry on ${now}${at === 0 ? ': it began in another state, so something carried over into it (app storage, backend data, a host another run shared)' : ''}`;
};

/** How many of the passes came on the second attempt, as the count line says it: ` (2 on the 2nd attempt)`, or nothing. */
export const onRetry = (reports: SuiteReport[]): string => {
  const n = reports.filter((r) => r.result === 'passed' && r.retried).length;
  return n ? ` (${n} on the 2nd attempt)` : '';
};

/** One case on one target, on one line: the result, and for a case that did not pass the step and the first line of its error. */
export const caseLine = (report: SuiteReport, label: string): string => {
  const outcome = outcomeOf(report);
  const head = `${outcome === 'knownBug' ? MARK_KNOWN : MARK[outcome]} ${label}  ${report.id}`;
  if (report.knownBug && outcome === 'failed') return `${head} — ${markOutOfDate(report.knownBug)}`;
  if (report.result === 'passed') return `${head}${report.retried ? `  ⚠ passed on retry${report.firstTry ? ` (${report.firstTry})` : ''}` : ''}`;
  const at = report.steps.findIndex((s) => s.status === report.result);
  const step = report.steps[at];
  // The host dying explains the step's error better than the error does.
  const lost = report.diagnosis?.find((d) => d.startsWith('during this case the host'));
  const why = report.result === 'unsupported' ? 'not on this host' : (step?.error?.split('\n')[0] ?? report.diagnosis?.[0] ?? 'failed, with no error given');
  const where = step ? `step ${at + 1}/${report.steps.length} ${clip(step.step, STEP_CHARS)}: ` : '';
  // An error's first line can carry its whole advice (a navigation error is 500 characters); the line keeps its start.
  const known = outcome === 'knownBug' ? `known bug (${clip(report.knownBug!, STEP_CHARS)}): ` : '';
  const another = report.diagnosis?.find(isAnotherFailure);
  const edited = outcome === 'failed' ? report.diagnosis?.find(isEditedNote) : undefined;
  return `${head} — ${known}${where}${clip(why, WHY_CHARS)}${lost ? ` (${lost})` : ''}${another ? ` — ${another}` : ''}${edited ? ` — ${clip(editedGist(edited), WHY_CHARS)}` : ''}`;
};

const indent = (text: string, by: string) =>
  text
    .split('\n')
    .map((l) => `${by}${l}`)
    .join('\n');

const stopPlans = (planned: { plan: TargetPlan }[]) =>
  Promise.all(planned.map(({ plan }) => ('stop' in plan && plan.stop ? plan.stop().catch(() => undefined) : undefined)));

/**
 * The device conditions (`on: ios`, `android`, `device`) that held on no target of a run that had a host of that
 * platform (FastSim, headless): a block written as `on: ios` for FastSim iOS is skipped there, as `ios` is a
 * Simulator, emulator or phone, and the case passes as if it ran. One line each, naming the targets and the cases.
 */
export const skippedEverywhere = (ran: { label: string; reports: Pick<CaseReport, 'id' | 'onSkipped' | 'onHeld'>[] }[]): string[] => {
  const labels = ran.filter(({ reports }) => reports.length).map(({ label }) => label);
  const host = (on: string) => labels.some((l) => /^headless/.test(l) || (/^fastsim/.test(l) && (on === 'device' || l.endsWith(`:${on}`) || l === 'fastsim')));
  const held = new Set(ran.flatMap(({ reports }) => reports.flatMap((r) => r.onHeld ?? [])));
  const skipped = new Map<string, { steps: number; cases: Set<string> }>();
  for (const { reports } of ran)
    for (const r of reports)
      for (const [on, n] of Object.entries(r.onSkipped ?? {})) {
        if (held.has(on) || !/^(ios|android|device)$/.test(on) || !host(on)) continue;
        const one = skipped.get(on) ?? { steps: 0, cases: new Set<string>() };
        one.steps += n;
        one.cases.add(r.id);
        skipped.set(on, one);
      }
  return [...skipped].map(([on, { steps, cases }]) => {
    const named = [...cases];
    const where =
      on === 'device' ? 'on: host, or fastsim' : `on: platform:${on} for any ${on === 'ios' ? 'iOS' : 'Android'} target, or fastsim:${on} for FastSim alone`;
    return `⚠ on: ${on} held on no target of this run (${labels.join(', ')}), so its ${steps} step${steps === 1 ? '' : 's'} in ${named.slice(0, 3).join(', ')}${named.length > 3 ? ` and ${named.length - 3} more` : ''} never ran: ${on} means a Simulator, emulator or phone. Write ${where}`;
  });
};

export const wants = (c: Pick<OnTargetsOptions['cases'][number], 'targets'>, t: TargetName) => !c.targets || c.targets.includes(t);

// Skipped cases are in no count: said beside the count, so `91/98 passed` does not read as counting them as passed.
const skippedNote = (n: number) => (n ? `, ${n} skipped (not among their targets, out of the count)` : '');

const BRIEF_NOTE = 160;

/** A note in `brief`: its first line, and of a long one its first clause, the rest left for a run without brief. */
export const briefNote = (note: string): string => {
  if (note.length <= BRIEF_NOTE) return note;
  // A colon in the first words belongs to them (`on: ios`), not to the clause's end.
  const clause = note.indexOf(': ', 40);
  return `${clause > 0 && clause < BRIEF_NOTE ? note.slice(0, clause) : `${note.slice(0, BRIEF_NOTE).replace(/\s+\S*$/, '')}`} … (in full without brief)`;
};

export const runOnTargets = async (ctx: Ctx, o: OnTargetsOptions): Promise<Result> => {
  const startedAt = Date.now();
  const casesOn = (t: TargetName) => o.cases.filter((c) => wants(c, t));
  // Under `--on targets` a case runs where it declares, which is no skip.
  const skippedOnTarget = (t: TargetName) =>
    o.declared ? [] : o.cases.filter((c) => !wants(c, t) && c.targets).map((c) => ({ id: c.id, why: `its targets are ${c.targets!.join(', ')}` }));
  const skipped = o.targets.flatMap((t) => skippedOnTarget(t).map((c) => `skipped on ${t}: ${c.id}, ${c.why}`));
  // A target no case asks for is not even planned: planning one can start a connection or ask for a grant.
  const asked = o.targets.filter((t) => casesOn(t).length > 0);
  const planned = await Promise.all(
    asked.map(async (target) => ({
      target,
      plan: await o.plan(target).catch((error: unknown): TargetPlan => ({ unavailable: (error as Error).message.split('\n')[0] ?? 'unknown' })),
    })),
  );
  const missing = planned.flatMap(({ target, plan }) =>
    'unavailable' in plan ? [`${o.declared ? '✖' : '○'} ${target} not available: ${plan.unavailable}`] : [],
  );
  const absent = planned.flatMap(({ target, plan }) => ('unavailable' in plan ? [target] : []));
  const ownOnly = o.declared && o.project ? absent.filter((t) => !o.project!.includes(t)) : [];
  const unchecked = absent.filter((t) => !ownOnly.includes(t)).map((t) => `${t} (${casesOn(t).length} case(s))`);
  // A case with another target that did run was checked there.
  const nowhere = o.cases.filter(
    (c) => c.targets?.some((t) => ownOnly.includes(t)) && !planned.some(({ target, plan }) => !('unavailable' in plan) && wants(c, target)),
  );
  if (nowhere.length)
    missing.push(
      `⚠ not checked here: ${nowhere
        .slice(0, 5)
        .map((c) => c.id)
        .join(
          ', ',
        )}${nowhere.length > 5 ? ` and ${nowhere.length - 5} more` : ''}, whose own targets (${ownOnly.join(', ')}) this machine does not have. The rest of the check stands`,
    );
  const incomplete =
    o.declared && unchecked.length > 0
      ? `⚠ check incomplete: ${unchecked.join(', ')} declared but not available here, so not checked there; run on a machine that has ${unchecked.length === 1 ? 'it' : 'them'}, or change the declared targets`
      : undefined;
  let offset = 0;
  // Each target's jobs get their own numbers in the events, after the targets before it.
  const lanes = planned.flatMap(({ target, plan }) => {
    if ('unavailable' in plan) return [];
    const own = casesOn(target);
    // Only the files of the cases this target takes; every case wanting it leaves the caller's arguments alone.
    const files = (o.partial || own.length < o.cases.length) && own.every((c) => c.file) ? [...new Set(own.map((c) => c.file as string))] : undefined;
    const lane = { target, label: plan.label ?? target, flags: plan.flags, jobs: plan.jobs, offset, base: plan.base, cases: own, files };
    offset += plan.jobs;
    return [lane];
  });
  if (lanes.length === 0) {
    await stopPlans(planned);
    return { text: [...skipped, ...missing, incomplete ?? 'no target could run the cases'].join('\n'), code: 1 };
  }

  const halt = new AbortController();
  const stopAll = (why: string) => {
    if (!halt.signal.aborted) halt.abort(why);
  };
  const cancelled = () => stopAll('the caller cancelled case run');
  if (ctx.signal?.aborted) cancelled();
  ctx.signal?.addEventListener('abort', cancelled, { once: true });
  const stopFile = o.progressFile ? `${o.progressFile}.stop` : undefined;
  if (o.progressFile) {
    fs.mkdirSync(path.dirname(o.progressFile), { recursive: true });
    fs.writeFileSync(o.progressFile, '');
    if (stopFile) fs.rmSync(stopFile, { force: true });
    writeLastRun(ctx.root, o.progressFile, stopFile);
  }
  const watching = stopFile
    ? setInterval(() => {
        if (!fs.existsSync(stopFile)) return;
        fs.rmSync(stopFile, { force: true });
        stopAll('stopped with case stop');
      }, 500)
    : undefined;
  watching?.unref();
  const budget = o.budget ? setTimeout(() => stopAll(o.budget!.stop), o.budget.ms) : undefined;
  budget?.unref();
  const emit = (e: ProgressEvent) => {
    if (o.progressFile) fs.appendFileSync(o.progressFile, `${JSON.stringify(e)}\n`);
    if (o.jsonProgress) process.stdout.write(`${JSON.stringify(e)}\n`);
    ctx.progress?.(e);
  };
  const named = (id: string, target: string) => `${id} (${target})`;
  // Ctrl-C ends the process from inside a lane, before any result comes back: what is left is told on the way out.
  const finished = new Set<string>();
  const cutShort = () =>
    o.onStopped?.(lanes.flatMap((lane) => lane.cases.filter((c) => !finished.has(named(c.id, lane.label))).map((c) => ({ id: c.id, target: lane.target }))));
  process.once('exit', cutShort);
  emit({
    type: 'run-start',
    at: new Date().toISOString(),
    pid: process.pid,
    total: lanes.reduce((n, lane) => n + lane.cases.length, 0),
    jobs: offset,
    cases: lanes.flatMap((lane) => lane.cases.map((c) => ({ id: named(c.id, lane.label), ...(c.title ? { title: c.title } : {}), lane: lane.label }))),
  });

  let results: { lane: (typeof lanes)[number]; result: SuiteResult }[];
  // The apps on a Simulator, an emulator or a phone all dial the driver's one port: run side by side, a relaunch of one
  // could come back on the other's connection (cases landed on the other device's flow, "App disconnected mid-call").
  // They run one after the other; hosts, each on ports of its own, run beside them.
  const deviceLanes = lanes.filter((lane) => DEVICE_TARGETS.includes(lane.target));
  let deviceTurn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(lane: (typeof lanes)[number], go: () => Promise<T>): Promise<T> => {
    if (!DEVICE_TARGETS.includes(lane.target)) return go();
    const mine = deviceTurn.then(go, go);
    deviceTurn = mine.catch(() => undefined);
    return mine;
  };
  if (deviceLanes.length > 1)
    ctx.err(`${deviceLanes.map((l) => l.label).join(' and ')} run one after the other: their apps dial the same driver port; the hosts run beside them`);
  try {
    results = await Promise.all(
      lanes.map(async (lane) => {
        const sub: Ctx = {
          ...ctx,
          ...(lane.base ? { device: lane.base.device, forPort: lane.base.forPort, forApp: lane.base.forApp, shares: lane.base.shares } : {}),
          ...(lane.files ? { args: lane.files } : {}),
          skippedHere: skippedOnTarget(lane.target),
          // The run's budget is kept here, for every target at once.
          flags: { ...ctx.flags, on: undefined, bundle: undefined, budget: undefined, left: undefined, progress: 'none', ...lane.flags },
          err: (line) => ctx.err(indent(line, `${lane.label}: `)),
          // A target's own start and end are not the run's: the run starts and ends once, for all of them.
          progress: (e) => {
            if (e.type === 'run-start' || e.type === 'run-end') return;
            if (e.type === 'report') return emit(e);
            if (e.type === 'case-end' && !e.retrying) finished.add(named(e.id, lane.label));
            emit({ ...e, id: named(e.id, lane.label), job: lane.offset + e.job, lane: lane.label });
          },
          signal: halt.signal,
        };
        const result = await inTurn(lane, () =>
          halt.signal.aborted ? Promise.resolve<SuiteResult>({ text: `not run: ${String(halt.signal.reason)}`, code: 1 }) : o.run(sub, lane.target),
        ).catch((error: unknown): SuiteResult => ({ text: (error as Error).message, code: 1 }));
        return { lane, result };
      }),
    );
  } finally {
    process.off('exit', cutShort);
    if (watching) clearInterval(watching);
    clearTimeout(budget);
    ctx.signal?.removeEventListener('abort', cancelled);
    await stopPlans(planned);
  }

  const width = Math.max(...lanes.map((l) => l.label.length));
  const lines: string[] = [];
  // Cases that failed alike on a target (the same step, the same error) are one line: dozens of cases that
  // each failed at their sign-in would make a long answer of one fact.
  const failedAlike = new Map<string, string[]>();
  for (const c of o.cases)
    for (const { lane, result } of results) {
      const report = result.reports?.find((r) => r.id === c.id);
      if (report?.result !== 'failed' || report.knownBug) continue;
      const line = caseLine(report, lane.label.padEnd(width));
      const key = `${lane.label}\u0000${line.slice(line.indexOf(' — '))}`;
      failedAlike.set(key, [...(failedAlike.get(key) ?? []), report.id]);
    }
  const grouped = new Set<string>();
  // Passing with a warning that it may have passed on the wrong thing: in brief, counted on one line.
  const warned: string[] = [];
  const doubt = (report: CaseReport, label: string, telling: string[]) => {
    const said = telling.find((w) => !UNDONE.test(w));
    if (said) warned.push(`${results.length > 1 ? `${report.id} (${label})` : report.id}: ${clip(said.split('\n')[0]!, 160)}`);
  };
  for (const c of o.cases)
    for (const { lane, result } of results) {
      const report = result.reports?.find((r) => r.id === c.id);
      if (!report) continue;
      // A mock no request matched, or a press on a label that only contained the text: said under its line, passed or not.
      const telling = (report.warnings ?? []).filter((w) => TELLING.some((t) => t.test(w)) || UNDONE.test(w));
      const undone = telling.some((w) => UNDONE.test(w));
      if (o.brief && outcomeOf(report) === 'passed' && !report.retried && !undone) {
        lines.push(...(report.dumps?.length ? [caseLine(report, lane.label.padEnd(width)), ...briefDumpLine(report, lane.label, o.dumpsDir)] : []));
        doubt(report, lane.label, telling);
        continue;
      }
      const line = caseLine(report, lane.label.padEnd(width));
      const key = `${lane.label}\u0000${line.slice(line.indexOf(' — '))}`;
      const alike = report.result === 'failed' && !report.knownBug ? (failedAlike.get(key) ?? []) : [];
      if (alike.length >= GROUP_FAILED) {
        if (grouped.has(key)) continue;
        grouped.add(key);
        const shown = alike.slice(0, 5);
        lines.push(
          `${MARK.failed} ${lane.label.padEnd(width)}  ${alike.length} cases${line.slice(line.indexOf(' — '))}: ${shown.join(', ')}${alike.length > shown.length ? ` and ${alike.length - shown.length} more` : ''}`,
        );
        if (o.verbose) {
          // Alike in their error is not alike on screen: verbose shows each case whose detail differs, under its id.
          const reports = alike.map((id) => result.reports?.find((r) => r.id === id)).filter((r): r is SuiteReport => !!r);
          const said = new Set<string>();
          for (const one of reports) {
            const detail = o.detail(one);
            if (said.has(detail)) continue;
            said.add(detail);
            lines.push(...(reports.length > 1 ? [`  ${one.id}:`] : []), indent(detail, '    '));
          }
        } else {
          // Alike in their error, not always on the same screen: each screen once, with the cases that failed on it.
          const screens = new Map<string, string[]>();
          for (const id of alike) {
            const one = result.reports?.find((r) => r.id === id);
            const at = one ? screenLine(one) : undefined;
            if (at) screens.set(at, [...(screens.get(at) ?? []), id]);
          }
          if (screens.size === 1) lines.push(`    screen: ${[...screens.keys()][0]}`);
          else
            for (const [at, ids] of screens)
              lines.push(`    screen: ${at} (${ids.length > 3 ? `${ids.slice(0, 3).join(', ')} and ${ids.length - 3} more` : ids.join(', ')})`);
          // One cause under all of them (a version gate) is said once.
          const reasons = new Set(alike.flatMap((id) => result.reports?.find((r) => r.id === id) ?? []).flatMap(decisive));
          lines.push(...[...reasons].slice(0, 3).map((w) => `    ⚠ ${w}`));
        }
        continue;
      }
      lines.push(line);
      if (outcomeOf(report) === 'knownBug' && !o.verbose) {
        // Expected: its line says it all.
      } else if (o.brief && report.result === 'passed' && !report.retried) {
        lines.push(...telling.filter((w) => UNDONE.test(w)).map((w) => `    ⚠ ${w}`));
        doubt(report, lane.label, telling);
      } else if (o.verbose && report.result !== 'passed') lines.push(indent(o.detail(report), '    '));
      else {
        // Where the app stood when it failed, in one line: the route, the layer over it.
        if (report.result === 'failed' && screenLine(report)) lines.push(`    screen: ${screenLine(report)}`, ...screenRows(report).map((l) => `      ${l}`));
        lines.push(...telling.map((w) => `    ⚠ ${w}`));
        lines.push(...decisive(report).map((w) => `    ⚠ ${w}`));
      }
      lines.push(...(o.brief ? briefDumpLine(report, lane.label, o.dumpsDir) : dumpLines(report, '    ', keepDumps(report, lane.label, o.dumpsDir))));
    }
  if (warned.length)
    lines.push(
      `⚠ ${warned.length} passed with a warning that they may have passed on the wrong thing:`,
      ...warned.slice(0, 5).map((w) => `    ${w}`),
      ...(warned.length > 5 ? [`    and ${warned.length - 5} more; without brief, each says which`] : []),
    );
  for (const { lane, result } of results)
    if (!result.reports) {
      const said = (result.text ?? `exit ${result.code}`).split('\n');
      const shown = o.verbose ? said : said.slice(0, 4);
      lines.push(
        `✖ ${lane.label} could not run: ${shown.join('\n    ')}${shown.length < said.length ? `\n    … ${said.length - shown.length} more lines (verbose)` : ''}`,
      );
    }
  lines.push(...skipped, ...missing);
  lines.push(...skippedEverywhere(results.map(({ lane, result }) => ({ label: lane.label, reports: result.reports ?? [] }))));
  // A one-line note several targets give word for word (the native values notice, a library's warning) is said once,
  // for all of them.
  const shared = new Map<string, string[]>();
  for (const { lane, result } of results)
    for (const n of new Set(result.notes ?? [])) if (!n.includes('\n')) shared.set(n, [...(shared.get(n) ?? []), lane.label]);
  for (const [note, labels] of shared) if (labels.length > 1) lines.push(`${labels.join(', ')}: ${o.brief ? briefNote(note) : note}`);
  for (const { lane, result } of results) {
    const own = (result.notes ?? []).filter((n) => (shared.get(n)?.length ?? 0) < 2);
    const all = own.flatMap((n) => n.split('\n'));
    const notes = o.brief ? own.map((n) => briefNote(n.split('\n')[0]!)) : all;
    if (notes.length === 1) lines.push(`${lane.label}: ${notes[0]}`);
    else if (notes.length > 1) lines.push(`${lane.label}:`, ...notes.map((n) => `  ${n}`));
  }
  const count = (reports: SuiteReport[] | undefined, outcome: Outcome) => (reports ?? []).filter((r) => outcomeOf(r) === outcome).length;
  lines.push(
    [
      ...results.map(({ lane, result }) =>
        result.reports
          ? `${lane.label} ${count(result.reports, 'passed')}/${result.reports.length} passed${onRetry(result.reports)}${knownBugsNote(count(result.reports, 'knownBug'))}${result.reports.length < lane.cases.length ? `, ${lane.cases.length - result.reports.length} not run` : ''}${skippedNote(skippedOnTarget(lane.target).length)}`
          : `${lane.label} could not run`,
      ),
      ...planned.flatMap(({ target, plan }) => ('unavailable' in plan ? [`${target} not available`] : [])),
    ].join(' · '),
  );
  if (incomplete) lines.push(incomplete);
  const failed = results.some(({ result }) => (result.code ?? 0) !== 0 || !result.reports) || incomplete !== undefined;
  if (failed && !o.verbose && results.some(({ result }) => result.reports?.some((r) => r.result === 'failed' && !r.knownBug)))
    lines.push(
      results.length > 1
        ? "a failure's whole screen and requests: run that target again alone, or with verbose"
        : "a failure's whole screen and requests: run it again with verbose",
    );
  if (!o.brief && o.dumpsDir)
    lines.push(
      ...dumpsKeptNote(
        results.flatMap(({ result }) => result.reports ?? []),
        o.dumpsDir,
      ),
    );
  const hint = dumpHint(results.flatMap(({ result }) => result.reports ?? []));
  if (hint) lines.push(hint);

  // `case stop` in this process stops each target's run itself, not this one.
  const known = results.reduce((n, { result }) => n + count(result.reports, 'knownBug'), 0);
  const stoppedBy = halt.signal.aborted ? String(halt.signal.reason) : results.some(({ result }) => result.code === 130) ? 'stopped with case stop' : undefined;
  emit({
    type: 'run-end',
    at: new Date().toISOString(),
    passed: results.reduce((n, { result }) => n + count(result.reports, 'passed'), 0),
    failed: results.reduce((n, { result }) => n + count(result.reports, 'failed'), 0),
    unsupported: results.reduce((n, { result }) => n + count(result.reports, 'unsupported'), 0),
    ...(known ? { knownBugs: known } : {}),
    ms: Date.now() - startedAt,
    ...(stoppedBy ? { stopped: stoppedBy } : {}),
  });
  if (stoppedBy) lines.push(`⏹ stopped (${stoppedBy}): no step starts after it, and every host a target started is stopped`);
  if (stoppedBy)
    o.onStopped?.(
      results.flatMap(({ lane, result }) =>
        lane.cases.filter((c) => !result.reports?.some((r) => r.id === c.id)).map((c) => ({ id: c.id, target: lane.target })),
      ),
    );
  if (stoppedBy && stoppedBy === o.budget?.stop) {
    const left = results.flatMap(({ lane, result }) =>
      lane.cases.filter((c) => !result.reports?.some((r) => r.id === c.id)).map((c) => `${c.id} (${lane.label})`),
    );
    lines.push(budgetAdvice(left));
  }
  const code = stoppedBy ? 130 : failed ? 1 : 0;
  const text = lines.join('\n');
  const json = [
    ...results.map(({ lane, result }) => ({ target: lane.target, label: lane.label, code: result.code ?? 0, reports: result.reports ?? [] })),
    ...planned.flatMap(({ target, plan }) => ('unavailable' in plan ? [{ target, unavailable: plan.unavailable }] : [])),
  ];
  if (o.jsonProgress) {
    ctx.err(text);
    return { code, json };
  }
  return { text, json, code };
};
