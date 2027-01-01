/**
 * Writes a run of cases as the directory `lynkeus-protocol` describes: run.json
 * and cases.jsonl. The manifest is written at the start and again at the end,
 * so a run that was cut short still says when it began and what it ran on.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { RUN_SCHEMA, type RunCase, type RunEventChange, type RunLaunch, type RunManifest, type RunNativeValue, type RunStep } from 'lynkeus-protocol';

import { caseArtifactId, type Case } from './format.js';
import { type Outcome, outcomeOf } from './knownBug.js';
import type { CaseReport } from './runner.js';

export type Attempt = { report: CaseReport; attempt: number; startedAt: Date };

/** Paths in the run file are relative to its directory, so the directory can move. */
const within = (dir: string | undefined, file: string | undefined) => (file ? (dir ? path.relative(dir, file) : file) : undefined);

export const toRunCase = (c: Case, { report, attempt, startedAt }: Attempt, root: string, dir?: string): RunCase => {
  const steps: RunStep[] = report.steps.map((s, index) => {
    // The runner numbers an event's step from 1, in the order the steps ran.
    const told = (report.events ?? [])
      .filter((e) => e.step === index + 1)
      .map((e) => ({
        origin: 'app' as const,
        ...(e.provider ? { provider: e.provider } : {}),
        name: e.name,
        ...(e.props ? { props: e.props } : {}),
        ...(e.route ? { route: e.route } : {}),
      }));
    const sent = (s.sent ?? []).map((e) => ({
      origin: e.via === 'server' ? ('server' as const) : ('app' as const),
      provider: e.provider,
      name: e.name,
      ...(e.props ? { props: e.props } : {}),
    }));
    const events = [...told, ...sent];
    const screenshot = within(dir, s.screenshot);
    const baseScreenshot = within(dir, s.baseScreenshot);
    return {
      step: s.step,
      status: s.status,
      ms: s.ms,
      ...(s.phases ? { phases: s.phases } : {}),
      ...(s.error ? { error: s.error } : {}),
      section: index < c.setup.length ? 'setup' : 'steps',
      // The numbered section of the case the step is in (`3 A wrong PIN`), for a report to group the steps by.
      ...(index >= c.setup.length && c.sections?.[index - c.setup.length] ? { heading: c.sections[index - c.setup.length] } : {}),
      ...(events.length > 0 ? { events } : {}),
      ...(s.route ? { route: s.route } : {}),
      ...(screenshot ? { screenshot } : {}),
      ...(baseScreenshot ? { baseScreenshot } : {}),
      ...(s.videoS !== undefined ? { videoS: s.videoS } : {}),
      ...(s.touch ? { touch: s.touch } : {}),
      ...(s.noShot ? { noShot: s.noShot } : {}),
      ...(s.backend?.length ? { backend: s.backend } : {}),
      ...(s.requests?.length ? { requests: s.requests } : {}),
      ...(s.logs?.length ? { logs: s.logs } : {}),
      ...(s.looked ? { looked: s.looked } : {}),
    };
  });
  const description = typeof c.meta.description === 'string' ? c.meta.description : undefined;
  const video = within(dir, report.video);
  const gif = within(dir, report.gif);
  return {
    id: report.id,
    ...(report.title ? { title: report.title } : {}),
    ...(description ? { description } : {}),
    ...(report.about ? { about: report.about } : {}),
    file: path.relative(root, path.resolve(root, report.file)),
    attempt,
    ...(report.version ? { version: report.version } : {}),
    result: report.result,
    ...(report.knownBug ? { knownBug: report.knownBug } : {}),
    startedAt: startedAt.toISOString(),
    ms: report.ms,
    steps,
    ...(report.diagnosis ? { diagnosis: report.diagnosis } : {}),
    ...(report.evidence ? { evidence: report.evidence } : {}),
    ...(video ? { video } : {}),
    ...(gif ? { gif } : {}),
    ...(report.videoParts?.length ? { videoParts: report.videoParts.map((p) => ({ file: within(dir, p.file)!, fromStep: p.fromStep })) } : {}),
    ...(report.warnings?.length ? { warnings: report.warnings } : {}),
  };
};

/** The files `git status --porcelain` lists: `XY path`, or `XY old -> new` for a rename, whose new name is the one that changed. */
export const porcelainFiles = (status: string): string[] =>
  status
    .split('\n')
    .filter((l) => l.length > 3)
    .map((l) =>
      l
        .slice(3)
        .split(' -> ')
        .at(-1)!
        .replace(/^"(.*)"$/, '$1'),
    )
    .filter(Boolean);

/** How far back a run says which commits its code has: weeks of a busy repository, in under 10 KB. */
const CONTAINS_MOST = 300;

/** The pull request a commit's subject says it merged: in the words GitHub writes for a squash or a merge commit. */
const mergedBy = (subject: string): number | undefined => {
  const pr = subject.match(/\(#(\d+)\)$/) ?? subject.match(/^Merge pull request #(\d+) /);
  return pr ? Number(pr[1]) : undefined;
};

/** The repository's default branch, from the event that started a GitHub job: its checkout has no `origin/HEAD` to ask. */
const defaultOnGithub = (): string | undefined => {
  try {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8')) as { repository?: { default_branch?: unknown } };
    return typeof event.repository?.default_branch === 'string' ? event.repository.default_branch : undefined;
  } catch {
    return undefined;
  }
};

/** The branch and commit the run was made from, so a report can say which code it tested. */
export const gitOf = (root: string): RunManifest['git'] => {
  const raw = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return undefined;
    }
  };
  const ask = (...args: string[]) => raw(...args)?.trim() || undefined;
  const commit = ask('rev-parse', '--short', 'HEAD');
  if (!commit) return undefined;
  const branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || ask('rev-parse', '--abbrev-ref', 'HEAD');
  const remote = webOf(ask('remote', 'get-url', 'origin'));
  // What the run had that no commit has: a report says the app was not exactly the commit it names. Not trimmed: the
  // first line's status column may start with a space (` M file`).
  const changed = porcelainFiles(raw('status', '--porcelain', '--untracked-files=no') ?? '');
  // A branch that lives only on this machine names nothing a reader can open: the run names the remote branch
  // that has its commit instead (the one it tracks first, else any), and keeps the local name beside it.
  const local = branch && branch !== 'HEAD' ? branch : undefined;
  const onRemote = (name: string) => !!ask('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`);
  const holding = remote && local && !onRemote(local) ? remoteBranchWith(ask, commit) : undefined;
  const shown = holding ?? local;
  const pushed = remote ? { branch: !!shown && (shown === holding || onRemote(shown)), commit: !!ask('branch', '--remotes', '--contains', commit) } : undefined;
  const log = (ask('log', `--max-count=${CONTAINS_MOST}`, '--format=%h %t %s') ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split(' '));
  const pr = process.env.GITHUB_REF?.match(/^refs\/pull\/(\d+)\//)?.[1];
  const base = process.env.GITHUB_BASE_REF || defaultOnGithub() || ask('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')?.replace(/^origin\//, '');
  return {
    commit,
    ...(shown ? { branch: shown } : {}),
    ...(holding && local ? { localBranch: local } : {}),
    ...(remote ? { remote } : {}),
    ...(pushed ? { pushed } : {}),
    ...(changed.length ? { changed: changed.slice(0, 20), changedCount: changed.length } : {}),
    ...(log[0]?.[1] ? { tree: log[0][1] } : {}),
    ...(pr ? { pr: Number(pr) } : {}),
    ...(base ? { base } : {}),
    ...(log.length
      ? {
          contains: {
            commits: log.map(([c]) => c!),
            trees: log.map(([, tree]) => tree!),
            prs: log.flatMap(([, , ...subject]) => mergedBy(subject.join(' ')) ?? []),
          },
        }
      : {}),
  };
};

/** The origin branch that holds `commit`: the one the checkout tracks when it does, else the first. */
const remoteBranchWith = (ask: (...args: string[]) => string | undefined, commit: string): string | undefined => {
  const strip = (ref: string) => ref.replace(/^origin\//, '');
  const upstream = ask('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
  const holders = (ask('branch', '--remotes', '--contains', commit, '--format=%(refname:short)') ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('origin/') && l !== 'origin/HEAD' && l !== 'origin');
  if (upstream && holders.includes(upstream)) return strip(upstream);
  return holders[0] ? strip(holders[0]) : undefined;
};

/** A remote as a web address a report can link commits to, without any credentials it carried. */
export const webOf = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  const ssh = url.match(/^[\w.-]+@([\w.-]+):(.+?)(\.git)?$/);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'ssh:') return undefined;
    return `https://${u.hostname}${u.pathname.replace(/\.git$/, '')}`;
  } catch {
    return undefined;
  }
};

export class RunFile {
  private readonly manifest: RunManifest;
  private readonly last = new Map<string, { outcome: Outcome; attempt: number }>();

  constructor(
    private readonly dir: string,
    private readonly root: string,
    startedAt = new Date(),
    launch?: RunLaunch,
  ) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'cases.jsonl'), '');
    const git = gitOf(root);
    this.manifest = { schema: RUN_SCHEMA, startedAt: startedAt.toISOString(), ...(git ? { git } : {}), ...(launch ? { launch } : {}) };
    this.save();
  }

  /** Where a case's frames and film go: one folder per attempt. */
  evidenceDir(id: string, attempt: number): string {
    const root = path.resolve(this.dir);
    const dir = path.resolve(root, `${caseArtifactId(id)}${attempt > 1 ? `.${attempt}` : ''}`);
    if (path.dirname(dir) !== root) throw new Error(`case id "${id}" resolves outside the run folder`);
    return dir;
  }

  /** The attempt's line, as written: what a report filled as the run goes is sent. */
  add(c: Case, attempt: Attempt): RunCase {
    const line = toRunCase(c, attempt, this.root, this.dir);
    fs.appendFileSync(path.join(this.dir, 'cases.jsonl'), `${JSON.stringify(line)}\n`);
    this.last.set(line.id, { outcome: outcomeOf(line), attempt: line.attempt });
    return line;
  }

  /** The manifest as it stands: at the start, what it began with; after `finish`, the run's totals too. */
  get current(): RunManifest {
    return this.manifest;
  }

  get directory(): string {
    return this.dir;
  }

  finish(
    app: {
      platform?: string;
      native?: boolean;
      target?: string;
      nativeValues?: RunNativeValue[];
      eventChanges?: RunEventChange[];
      skipped?: { id: string; why: string }[];
    } = {},
    finishedAt = new Date(),
  ): void {
    const cases = [...this.last.values()];
    const knownBugs = cases.filter((c) => c.outcome === 'knownBug').length;
    this.manifest.finishedAt = finishedAt.toISOString();
    if (app.platform) this.manifest.platform = app.platform;
    if (app.native !== undefined) this.manifest.native = app.native;
    if (app.target) this.manifest.target = app.target;
    if (app.nativeValues?.length) this.manifest.nativeValues = app.nativeValues;
    if (app.eventChanges?.length) this.manifest.eventChanges = app.eventChanges;
    this.manifest.totals = {
      cases: cases.length,
      passed: cases.filter((c) => c.outcome === 'passed').length,
      failed: cases.filter((c) => c.outcome === 'failed').length,
      unsupported: cases.filter((c) => c.outcome === 'unsupported').length,
      retried: cases.filter((c) => c.attempt > 1).length,
      ...(app.skipped?.length ? { skipped: app.skipped.length } : {}),
      ...(knownBugs ? { knownBugs } : {}),
    };
    if (app.skipped?.length) this.manifest.skipped = app.skipped;
    this.save();
  }

  private save(): void {
    fs.writeFileSync(path.join(this.dir, 'run.json'), `${JSON.stringify(this.manifest, null, 2)}\n`);
  }
}
