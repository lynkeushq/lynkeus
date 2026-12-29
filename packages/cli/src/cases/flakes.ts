/**
 * How each case has done across runs, kept in one JSON file: the last results,
 * how often it needed its second chance, the step it last died on. A case that
 * passes and fails without anything changing is the one to look at first.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { Case } from './format.js';
import type { CaseReport } from './runner.js';

const KEPT = 20;
// Clean passes in a row, latest last, after which a case that was flaky is no longer called so: it was.
const STEADY_PASSES = 3;

/**
 * `where`: what ran the app (`ios`, `android`, `fastsim:ios`, `host:android`…), and `app`: the app's source when it ran
 * (`appStamp`). Runs are only compared with runs of the same both: a case may pass on one target and fail on another,
 * and fail for good after an app change, without being flaky.
 */
export type Outcome = {
  at: string;
  result: CaseReport['result'];
  retried: boolean;
  ms?: number;
  step?: string;
  error?: string;
  where?: string;
  app?: string;
  /** Launch facts the run was given over the project's (`locale=es-ES`): such runs are only compared with each other. */
  launch?: string;
  /** The run kept frames or a film: slower than a plain one, so no measure of how long the case takes. */
  evidence?: boolean;
  /** It failed on what the run stands on (the fixtures command, a host), not on the case: never counted as flaky. */
  infrastructure?: true;
};

/**
 * An app on a Simulator, emulator or phone in a build without the agent's native module: it drives the device's own
 * renderer (`fabric`) but cannot touch. Another build installed over the one setup made looks like this. Without
 * `backend` (an older agent) it cannot be told from the headless host.
 */
export const withoutModule = (hello: { native?: boolean; backend?: string; commands?: string[] } | null | undefined): boolean =>
  !!hello && hello.native === false && hello.backend === 'fabric' && !hello.commands?.includes('clock');

const EDITED = 'this case changed since it last passed here (';

/** The note `changedSincePass` gives, among a report's diagnosis. */
export const isEditedNote = (note: string): boolean => note.startsWith(EDITED);

/** The same in a few words, for a line that already names the case. */
export const editedGist = (note: string): string =>
  `edited since it last passed: ${note.replace(/^.*?\): /, '').replace(/\. If the edit is what broke it.*$/, '')}`;

/** What ran the app, from what it said when it attached: a phone's platform, FastSim's or a host's. */
export const whereOf = (hello: { platform?: string; native?: boolean; backend?: string; commands?: string[] } | undefined): string | undefined => {
  if (!hello?.platform) return undefined;
  if (withoutModule(hello)) return hello.platform;
  if (!hello.native) return `host:${hello.platform}`;
  return hello.commands?.includes('clock') ? `fastsim:${hello.platform}` : hello.platform;
};

/** The target a run file records (`RunManifest.target`), from the same hello. */
export const runTargetOf = (hello: Parameters<typeof whereOf>[0]): string | undefined => {
  const where = whereOf(hello);
  return where?.startsWith('host:') ? 'headless' : where?.replace(':', '-');
};

/**
 * The app's source as a short hash: the commit and what the working tree changed on top of it, leaving out `excluded`
 * (the case files and Lynkeus's own, which `caseVersion` already follows; a `*` makes it a glob), and the content of
 * `watched` files, tracked or not (the config, the headless entry, the fixtures: what a case is written against while
 * it is authored, which git's diff misses until they are committed). Undefined outside git.
 */
export const appStamp = (root: string, excluded: string[] = [], watched: string[] = []): string | undefined => {
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return undefined;
    }
  };
  const head = git('rev-parse', 'HEAD')?.trim();
  if (!head) return undefined;
  const diff = git('diff', 'HEAD', '--no-ext-diff', '--', '.', ...excluded.map((p) => `:(exclude${p.includes('*') ? ',glob' : ''})${p}`)) ?? '';
  const hash = createHash('sha1').update(head).update(diff);
  for (const file of watched) {
    hash.update(`\0${file}\0`);
    try {
      hash.update(fs.readFileSync(path.resolve(root, file)));
    } catch {
      // Not there is a state too.
    }
  }
  return hash.digest('hex').slice(0, 12);
};
/**
 * `version`: what the case ran when these runs were kept (`caseVersion`); another version starts the history again.
 * `passed`: its last pass, whatever version that was, with the steps it ran then, so a failure after an edit can say what
 * the edit changed.
 */
export type Ledger = Record<
  string,
  { runs: number; failed: number; retried: number; last: Outcome[]; version?: string; passed?: { at: string; version?: string; steps: string[] } }
>;

const MAX_STEP_CHANGES = 6;
const clipStep = (step: string) => JSON.stringify(step.length > 90 ? `${step.slice(0, 89)}…` : step);

/** The steps one list has and the other lacks, in order, as a longest common subsequence leaves them. */
const stepChanges = (before: string[], after: string[]): string[] => {
  const n = before.length;
  const m = after.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) lcs[i]![j] = before[i] === after[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      i++;
      j++;
    } else if (i < n && j < m && lcs[i + 1]![j + 1] === lcs[i]![j]) {
      out.push(`step ${j + 1} was ${clipStep(before[i]!)}, now ${clipStep(after[j]!)}`);
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      out.push(`step ${j + 1} added: ${clipStep(after[j]!)}`);
      j++;
    } else {
      out.push(`removed ${clipStep(before[i]!)}`);
      i++;
    }
  }
  return out;
};

/**
 * What a case runs, as a hash: its steps and the macros they call (from the project's config, which changes without the
 * case file changing), not its prose, so a reworded description keeps its history.
 */
export const caseVersion = (c: Pick<Case, 'setup' | 'steps' | 'teardown'>, macros: Record<string, unknown[]> = {}): string => {
  const used = new Map<string, unknown[]>();
  const visit = (verb: string) => {
    const body = macros[verb];
    if (!body || used.has(verb)) return;
    used.set(verb, body);
    // A macro's steps are `verb: value` objects, or `do` blocks of them; any key that names a macro is one it calls.
    JSON.stringify(body, (key, value) => {
      if (key in macros) visit(key);
      return value;
    });
  };
  for (const step of [...c.setup, ...c.steps, ...c.teardown]) visit(step.verb);
  return createHash('sha1')
    .update(JSON.stringify([c.setup, c.steps, c.teardown, [...used].sort(([a], [b]) => a.localeCompare(b))]))
    .digest('hex')
    .slice(0, 12);
};

// No app to drive: nothing of the case reached one.
const NO_APP = [/(?:^|: )No app attached/, /(?:^|: )Port \d+ is already taken/];

// Failures that fail the same way every time until someone changes something: no app to drive, or a case or project
// that cannot run as written. They say nothing about whether the case passes and fails on its own.
// Each from the error's start, or from where a macro's step that failed is named (`in app.signIn step 2/3 …: `).
const STEADY = [
  ...NO_APP,
  /is not a step/,
  /\bneeds an? /,
  /(?:^|: )no alias /,
  /(?:^|: )a recorded draft left this value to fill/,
  /declares no fixtures/,
  /declares none/,
  /(?:^|: )no command \S+ registered/,
];

// Failures of what the run stands on, not of the case or the app: the fixtures command that died or stopped answering,
// a host that exited, no grant for the next host. Counted apart: they say nothing of whether the case is flaky.
const INFRASTRUCTURE = [
  /(?:^|: )the fixtures command (?:ended|did not answer within)/,
  /(?:^|: )the host on port \d+ /,
  /(?:^|: )no Lynkeus FastSim grant for the next host/,
];

/** Whether a failure's error is one of what the run stands on (the fixtures command, a host), not of the case. */
export const infrastructureFailure = (error: string | undefined): boolean => !!error && INFRASTRUCTURE.some((p) => p.test(error));

/** Whether an error says the case never got to the app: what the run stands on failed, or no app was there. */
export const runFailure = (error: string | undefined): boolean => infrastructureFailure(error) || (!!error && NO_APP.some((p) => p.test(error)));

export const countsForFlakiness = (o: Outcome): boolean =>
  !(o.result === 'failed' && o.error && (STEADY.some((p) => p.test(o.error!)) || infrastructureFailure(o.error)));

/**
 * The cases of a run that failed on what the run stands on, said apart from the app's failures and the flaky warning:
 * the cause once, with the cases it took down.
 */
export const infrastructureNote = (reports: Pick<CaseReport, 'id' | 'result' | 'steps'>[]): string[] => {
  const down = reports.flatMap((r) => {
    const error = r.result === 'failed' ? r.steps.find((s) => s.status === 'failed')?.error?.split('\n')[0] : undefined;
    return error && infrastructureFailure(error) ? [{ id: r.id, error }] : [];
  });
  if (down.length === 0) return [];
  const cause = down[0]!.error.replace(/^.*?(?=the fixtures command|the host on port|no Lynkeus FastSim grant)/, '');
  const ids = down.map((d) => d.id);
  return [
    `⚠ ${down.length} case(s) failed on what the run stands on, not on the app or the case: ${cause.length > 160 ? `${cause.slice(0, 159)}…` : cause}. Not counted as flaky; fix that and run them again: ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? `, ${ids.length - 5} more` : ''}`,
  ];
};

export class Flakes {
  private readonly ledger: Ledger;

  constructor(private readonly file: string) {
    let read: Ledger = {};
    try {
      read = JSON.parse(fs.readFileSync(file, 'utf8')) as Ledger;
    } catch {
      // No ledger yet, or one this cannot read: start a new one.
    }
    this.ledger = read;
  }

  note(
    report: CaseReport & { retried?: boolean },
    at = new Date(),
    version?: string,
    ran: { where?: string; app?: string; launch?: string; evidence?: boolean } = {},
  ): void {
    const kept = this.ledger[report.id];
    // Runs of another version of the case (or of a ledger that kept no version) are not this case's history.
    const entry: Ledger[string] =
      kept && (version === undefined || kept.version === version)
        ? kept
        : { runs: 0, failed: 0, retried: 0, last: [], ...(kept?.passed ? { passed: kept.passed } : {}) };
    if (version !== undefined) entry.version = version;
    if (report.result === 'passed') entry.passed = { at: at.toISOString(), ...(version ? { version } : {}), steps: report.steps.map((s) => s.step) };
    this.ledger[report.id] = entry;
    const broke = report.steps.find((s) => s.status === 'failed');
    const infrastructure = report.result === 'failed' && infrastructureFailure(broke?.error?.split('\n')[0]);
    entry.runs += 1;
    if (report.result === 'failed' && !infrastructure) entry.failed += 1;
    if (report.retried) entry.retried += 1;
    entry.last = [
      ...entry.last,
      {
        at: at.toISOString(),
        result: report.result,
        retried: !!report.retried,
        ms: report.ms,
        ...(broke ? { step: broke.step, error: broke.error?.split('\n')[0] } : {}),
        ...(infrastructure ? { infrastructure: true as const } : {}),
        ...(ran.where ? { where: ran.where } : {}),
        ...(ran.app ? { app: ran.app } : {}),
        ...(ran.launch ? { launch: ran.launch } : {}),
        ...(ran.evidence ? { evidence: true } : {}),
      },
    ].slice(-KEPT);
  }

  /**
   * For a case that failed: when its steps (or a macro they call) changed since it last passed, a line saying when that
   * pass was and which steps differ; undefined when it never passed here or runs what it passed with.
   */
  changedSincePass(id: string, version: string, steps: string[]): string | undefined {
    const passed = this.ledger[id]?.passed;
    if (!passed?.version || passed.version === version) return undefined;
    const changes = stepChanges(passed.steps, steps);
    const when = `${passed.at.slice(0, 16).replace('T', ' ')} UTC`;
    const what = changes.length
      ? `${changes.slice(0, MAX_STEP_CHANGES).join('; ')}${changes.length > MAX_STEP_CHANGES ? `; and ${changes.length - MAX_STEP_CHANGES} more` : ''}`
      : 'its steps read the same, so a macro it calls changed (lynkeus.config.json)';
    return `${EDITED}${when}, version ${passed.version} → ${version}): ${what}. If the edit is what broke it, the edit is where to look first`;
  }

  /** Whether the ledger has the case on a Simulator, emulator or phone already. */
  ranOnDevice(id: string): boolean {
    return !!this.ledger[id]?.last.some((o) => o.where === 'ios' || o.where === 'android');
  }

  /** How long a case took when it last passed, if the ledger has seen it pass; a run that kept frames or film does not count. */
  lastMs(id: string): number | undefined {
    return this.lastPass(id)?.ms;
  }

  /** Whether a kept run of the case passed (with `passed: false`, ran at all) where `on` holds of what ran the app, frames or not. */
  ranOn(id: string, on: (where: string | undefined) => boolean, passed = true): boolean {
    return !!this.ledger[id]?.last.some((r) => (!passed || r.result === 'passed') && on(r.where));
  }

  /** The last plain run of a case that passed (where `on` holds of what ran the app, when given): when, and how long it took. */
  lastPass(id: string, on?: (where: string | undefined) => boolean): { ms: number; at: string } | undefined {
    const o = [...(this.ledger[id]?.last ?? [])].reverse().find((r) => r.result === 'passed' && r.ms !== undefined && !r.evidence && (!on || on(r.where)));
    return o ? { ms: o.ms!, at: o.at } : undefined;
  }

  /**
   * The cases among `ids` whose recent runs disagree with each other, worded for a summary. Only runs on the same
   * target with the same app source are compared. A failure that reproduced (it failed again on its second chance, or
   * another kept run failed at the same step with the same error) is a break, not a flake: it counts on neither side.
   */
  flaky(ids: string[]): string[] {
    return ids.flatMap((id) => {
      const groups = new Map<string, Outcome[]>();
      const counted = (this.ledger[id]?.last ?? []).filter(countsForFlakiness);
      // The clean passes in a row at the end of a target's runs, whatever app source they ran: the latest say how the
      // case does now, an older source's mix of results only how it did.
      const passedSince = (where: string | undefined, launch: string | undefined): number => {
        const runs = counted.filter((o) => o.where === where && o.launch === launch);
        let n = 0;
        for (let i = runs.length - 1; i >= 0 && runs[i]!.result === 'passed' && !runs[i]!.retried; i--) n += 1;
        return n;
      };
      for (const o of counted) {
        const key = `${o.where ?? ''}|${o.app ?? ''}|${o.launch ?? ''}`;
        groups.set(key, [...(groups.get(key) ?? []), o]);
      }
      const verdicts = [...groups.values()].flatMap((kept) => {
        const same = (a: Outcome, b: Outcome) => a.step === b.step && a.error === b.error;
        const reproduced = (o: Outcome) =>
          o.result === 'failed' && (o.retried || kept.some((other) => other !== o && other.result === 'failed' && same(other, o)));
        const last = kept.filter((o) => !reproduced(o));
        const shaky = last.filter((o) => o.result === 'failed' || o.retried).length;
        if (shaky === 0 || shaky === last.length) return [];
        const since = passedSince(kept[0]?.where, kept[0]?.launch);
        return [{ shaky, of: last.length, where: kept[0]?.where, since: since >= STEADY_PASSES ? since : 0 }];
      });
      // One still flaky comes before one that has passed since; the worst of each first.
      const worst = verdicts.sort((a, b) => Number(a.since > 0) - Number(b.since > 0) || b.shaky / b.of - a.shaky / a.of)[0];
      if (!worst) return [];
      const on = worst.where ? ` on ${worst.where}` : '';
      if (worst.since > 0)
        return [
          `ℹ ${id} was flaky${on} (${worst.shaky} of ${worst.of} kept runs failed or needed a second chance) and passed the last ${worst.since} in a row`,
        ];
      return [`⚠ ${id} is flaky${on}: ${worst.shaky} of its last ${worst.of} runs failed or needed a second chance`];
    });
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(this.ledger, null, 2)}\n`);
  }
}

/**
 * Whether a headless host has rendered this app: the cases kept on it (every ledger under .lynkeus, by `where`),
 * passed and failed. A host that starts is no proof: one may render nothing.
 */
export const headlessRecord = (root: string): { passed: number; failed: number; rendered?: boolean } => {
  const record = recordOn(root, (where, file) => file === 'flakes.headless.json' || !!where?.startsWith('host:'), ['headless']);
  return fs.existsSync(renderedFile(root)) ? { ...record, rendered: true } : record;
};

const renderedFile = (root: string) => path.join(root, '.lynkeus', 'headless-rendered.json');

/**
 * Notes that a headless host drew this app's screen (`case here --host` read one with elements on it): failed cases
 * written while authoring no longer make status call headless unable to render it.
 */
export const markHeadlessRendered = (root: string, route: string | undefined): void => {
  try {
    fs.mkdirSync(path.dirname(renderedFile(root)), { recursive: true });
    fs.writeFileSync(renderedFile(root), `${JSON.stringify({ at: new Date().toISOString(), route })}\n`);
  } catch {
    // A note, not the read's answer.
  }
};

/** The same for FastSim: one that is installed and starts may still not start this app. */
export const fastsimRecord = (root: string): { passed: number; failed: number } =>
  recordOn(root, (where) => !!where?.startsWith('fastsim:'), ['fastsim-ios', 'fastsim-android']);

/**
 * The cases that passed on one of `targets` in any run `case run --out` kept under .lynkeus/runs (a run folder, or a
 * target's folder of an `--on` run, up to three levels down), by id: a ledger keeps only each case's last outcomes,
 * and a run made with its own `--flakes` none of them.
 */
const passedInRuns = (root: string, targets: string[]): Set<string> => {
  const passed = new Set<string>();
  const visit = (dir: string, depth: number) => {
    let manifest: { target?: string } | undefined;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')) as { target?: string };
    } catch {
      manifest = undefined;
    }
    if (manifest?.target && targets.includes(manifest.target)) {
      try {
        for (const line of fs.readFileSync(path.join(dir, 'cases.jsonl'), 'utf8').split('\n')) {
          if (!line.trim()) continue;
          const c = JSON.parse(line) as { id?: string; result?: string };
          if (c.id && c.result === 'passed') passed.add(c.id);
        }
      } catch {
        // A run cut short mid-line still counts what it wrote before.
      }
      return;
    }
    if (depth === 0) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) if (e.isDirectory()) visit(path.join(dir, e.name), depth - 1);
  };
  visit(path.join(root, '.lynkeus', 'runs'), 3);
  return passed;
};

const recordOn = (root: string, on: (where: string | undefined, file: string) => boolean, targets: string[]): { passed: number; failed: number } => {
  const dir = path.join(root, '.lynkeus');
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^flakes(\.[\w-]+)?\.json$/.test(f));
  } catch {
    return { passed: 0, failed: 0 };
  }
  let passed = 0;
  let failed = 0;
  const passedHere = new Set<string>();
  for (const file of files) {
    let ledger: Ledger = {};
    try {
      ledger = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Ledger;
    } catch {
      continue;
    }
    for (const [id, entry] of Object.entries(ledger))
      for (const o of entry.last ?? []) {
        if (!on(o.where, file)) continue;
        if (o.result === 'passed') {
          passed += 1;
          passedHere.add(id);
        } else if (o.result === 'failed' && !o.infrastructure && !infrastructureFailure(o.error)) failed += 1;
      }
  }
  // A pass only a run folder kept counts once per case, past what the ledgers already counted.
  for (const id of passedInRuns(root, targets)) if (!passedHere.has(id)) passed += 1;
  return { passed, failed };
};
