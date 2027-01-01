/**
 * `ci setup`: what the repository's CI is, what Lynkeus would run on each pull request, and the GitHub workflow that
 * does it, written only when asked (`--write`, after the person agreed). Secrets are named with the commands the person
 * runs; no value is ever asked for, read or printed.
 */
import { execFileSync } from 'node:child_process';
import { headlessRecord } from '../cases/flakes.js';
import fs from 'node:fs';
import path from 'node:path';

import { Flakes } from '../cases/flakes.js';
import { readCases } from '../cases/format.js';
import { declaredTargets, skippedOn, targetSlug, type TargetName } from '../cases/onTargets.js';
import { gitOf } from '../cases/runfile.js';
import type { LynkeusConfig } from '../config.js';
import { define } from '../registry.js';
import { pushes } from '../reportsConfig.js';
import { detectApiEnv } from './appEnv.js';
import { ciBackend } from './backend.js';
import { caseFiles } from './cases.js';
import { COMMENT_FILE, COMMENT_MARKER } from './ciComment.js';
import { ciInstall, managerOf } from './init.js';
import { bundleSteps, casesJobPlan, type CasesJobPlan, ciVersion, installAdvice, secretEnv, seenCache, uninstallable } from './map.js';

export const WORKFLOW = path.join('.github', 'workflows', 'lynkeus.yml');

/** The top of the checkout, where CI reads its configuration; the app may sit in a folder of it. */
const repoTop = (root: string): string => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return root;
  }
};

const read = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const yamlIn = (dir: string): string[] => {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
};

export type Provider = 'github' | 'gitlab' | 'circleci' | 'bitrise' | 'eas';

const PROVIDERS: Record<Provider, string> = {
  github: 'GitHub Actions',
  gitlab: 'GitLab CI',
  circleci: 'CircleCI',
  bitrise: 'Bitrise',
  eas: 'EAS Workflows',
};

/** The CI configurations the repository holds (or its remote suggests), and the files of each that already run Lynkeus. */
export const detectCi = (root: string): { providers: Provider[]; wired: string[]; easBuild: boolean } => {
  const top = repoTop(root);
  const remote = gitOf(root)?.remote ?? '';
  const files: Record<Provider, string[]> = {
    github: yamlIn(path.join(top, '.github', 'workflows')),
    gitlab: [path.join(top, '.gitlab-ci.yml')].filter((f) => fs.existsSync(f)),
    circleci: [path.join(top, '.circleci', 'config.yml')].filter((f) => fs.existsSync(f)),
    bitrise: [path.join(top, 'bitrise.yml')].filter((f) => fs.existsSync(f)),
    eas: [...yamlIn(path.join(root, '.eas', 'workflows')), ...(root === top ? [] : yamlIn(path.join(top, '.eas', 'workflows')))],
  };
  const hinted: Partial<Record<Provider, boolean>> = { github: /\/\/github\.com\//.test(remote), gitlab: /\/\/[^/]*gitlab/.test(remote) };
  const providers = (Object.keys(PROVIDERS) as Provider[]).filter((p) => files[p].length > 0 || hinted[p]);
  // A job that runs cases, not one that only reads the map (`map ci` without --cases).
  const wired = Object.values(files)
    .flat()
    .filter((f) => /lynkeus(@[^'"\s]*)?['"]?\s+(ci\b|case run|evidence)/.test(read(f)))
    .map((f) => path.relative(top, f));
  return { providers, wired, easBuild: fs.existsSync(path.join(root, 'eas.json')) };
};

/** Whether an outcome's `where` (what ran the app, as the flake ledger notes it) is the target `t`. */
const ranOn = (t: TargetName) => (where: string | undefined) => (t === 'headless' ? !!where?.startsWith('host:') : where === t);

/**
 * About how long the cases take on each CI target, from what they took on this machine's last passing runs there.
 * A case that has not passed on a target is not timed for it: a run elsewhere, or a failure, says nothing of the time.
 */
export const caseSeconds = (
  root: string,
  config: LynkeusConfig,
  targets: TargetName[],
): {
  cases: number;
  seconds?: number;
  timed?: number;
  from?: string;
  to?: string;
  elsewhere?: number;
  /** Per target, the cases that run there, how many of them ran there on this machine, and how many passed there. */
  targets: { target: TargetName; cases: number; ran: number; passed: number }[];
} => {
  const files = caseFiles([], config.cases?.base ?? root, config.cases?.dir);
  if (typeof files === 'string') return { cases: 0, targets: [] };
  const all = files.flatMap(readCases);
  let ms = 0;
  const timed = new Set<string>();
  const runs = new Set<string>();
  const dates: string[] = [];
  const perTarget: { target: TargetName; cases: number; ran: number; passed: number }[] = [];
  for (const target of targets.length ? targets : (['headless'] as TargetName[])) {
    const ledger = new Flakes(path.join(root, '.lynkeus', `flakes.${targetSlug(target)}.json`));
    const plain = new Flakes(path.join(root, '.lynkeus', 'flakes.json'));
    // A case whose own targets leave this one out (a device-only case) does not run there, nor count in its time.
    const ids = all.filter((c) => !skippedOn(c.meta, target)).map((c) => c.id);
    for (const id of ids) runs.add(id);
    // The target's own ledger is that target's; the plain one holds every place this machine ran the app.
    const own = (where: string | undefined) => where === undefined || ranOn(target)(where);
    const kept = (id: string, passed: boolean) => ledger.ranOn(id, own, passed) || plain.ranOn(id, ranOn(target), passed);
    perTarget.push({ target, cases: ids.length, ran: ids.filter((id) => kept(id, false)).length, passed: ids.filter((id) => kept(id, true)).length });
    for (const id of ids) {
      // The last passing run that kept no frames or film: an evidence run takes many times longer and would
      // skew the estimate.
      const took = ledger.lastPass(id, own) ?? plain.lastPass(id, ranOn(target));
      if (!took) continue;
      timed.add(id);
      ms += took.ms;
      dates.push(took.at.slice(0, 10));
    }
  }
  dates.sort();
  const elsewhere = all.length - runs.size;
  return {
    cases: runs.size,
    targets: perTarget,
    ...(elsewhere ? { elsewhere } : {}),
    ...(timed.size ? { seconds: Math.round(ms / 1000), timed: timed.size, from: dates[0], to: dates.at(-1) } : {}),
  };
};

/** The declared targets as written, for a plan that cannot use any of them. */
const declaredList = (config: LynkeusConfig): string => {
  const declared = declaredTargets({}, config.cases?.targets);
  return Array.isArray(declared) ? declared.join(', ') : 'none';
};

/**
 * How long the cases take, from those that passed on the CI targets here; the others are named apart, since a case
 * that never passed there gives no time (a failure ends early: 18 cases "in 1 s" from one signed-out case).
 */
const timeLine = (time: ReturnType<typeof caseSeconds>, jobs: number): string => {
  if (time.seconds === undefined) return `${time.cases} case(s), none timed here yet: none has passed on these targets on this machine`;
  // Hosts side by side share the backend: dividing by them holds only while it keeps up.
  const shared =
    jobs > 1
      ? `; it assumes the backend keeps up with ${jobs} apps at once: a development server often serves about 2 before its requests slow to seconds or answer 503 or 429, and past that more hosts make the run longer, so time \`--jobs 1\` and \`--jobs ${jobs}\` against the backend the job uses`
      : '';
  const about = `about ${Math.ceil(time.seconds / jobs)} s on ${jobs} hosts (${estimateSource(time)}; a diff reaching fewer runs fewer${shared})`;
  if (time.timed! >= time.cases) return `all ${time.cases} cases ${about}`;
  return `${time.timed} of ${time.cases} cases ${about}; the other ${time.cases - time.timed!} have not passed on these targets here, so the estimate leaves them out`;
};

/** Where an estimate comes from, so a jump in it can be traced to the runs it read. */
const estimateSource = (time: ReturnType<typeof caseSeconds>): string =>
  `from the last passing run of ${time.timed} of them on this machine${time.from ? (time.from === time.to ? `, ${time.from}` : `, ${time.from} to ${time.to}`) : ''}, leaving out runs that kept frames or film`;

export type CiPlan = {
  version: { range: string; note?: string };
  /** The command the workflow runs: the app's own lynkeus when it depends on it, else npx at the range. */
  cli: string;
  manager: string;
  install: string;
  job: CasesJobPlan;
  /** The app's folder from the repository's top; empty at the top. */
  dir: string;
  runner: string;
  /** Pushes to this branch run every case and keep their frames, for a pull request's comment to compare with. */
  baseBranch?: string;
};

export const planCi = (root: string, config: LynkeusConfig): CiPlan | string => {
  const job = casesJobPlan(config);
  if (typeof job === 'string') return job;
  const top = repoTop(root);
  const dir = path.relative(fs.realpathSync(top), fs.realpathSync(root)).split(path.sep).join('/');
  // An app that depends on lynkeus runs what its lockfile installed: a tarball or a release npm does not have works too,
  // and CI runs the same build the team does. npm is asked only when there is nothing installed to run.
  const own = dependsOn(root, 'lynkeus');
  const version = own ? { range: own } : ciVersion(root);
  return {
    version,
    cli: own ? 'npx --no-install lynkeus' : `npx --yes 'lynkeus@${version.range}'`,
    manager: managerOf(root),
    install: ciInstall(root),
    job,
    dir,
    runner: job.targets.includes('fastsim:ios') ? 'macos-latest' : 'ubuntu-latest',
  };
};

export const workflowOf = (plan: CiPlan): string => {
  const npx = plan.cli;
  const at = plan.dir ? `${plan.dir}/` : '';
  const base = plan.baseBranch;
  const affected = `${npx} ci --affected --base origin/\${{ github.base_ref }}`;
  return `name: lynkeus
on:
  pull_request:
${base ? `  push:\n    branches: [${base}]\n` : ''}
permissions:
  contents: read
  pull-requests: write

concurrency:
  group: lynkeus-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  cases:
    runs-on: ${plan.runner}
${plan.dir ? `    defaults:\n      run:\n        working-directory: ${plan.dir}\n` : ''}    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - run: ${plan.install}
${bundleSteps(plan.cli, plan.job.targets, plan.job.bundleEnv)}${seenCache(at, base ? ['base-frames', 'events-baseline.json'] : [])}      - name: Run the cases this diff reaches
${secretEnv(plan.job.secrets)}        run: ${base ? `|\n          if [ "$GITHUB_EVENT_NAME" = push ]; then ${npx} ci --keep-base-frames\n          else ${affected}; fi` : affected}
      - name: Keep the run
        id: run
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: lynkeus-run
          path: ${at}lynkeus-run
          if-no-files-found: ignore
      - name: Comment on the pull request
        if: ${base ? "always() && github.event_name == 'pull_request'" : 'always()'}
        # A pull request from a fork has a read-only token: the job summary still has the results.
        continue-on-error: true
        env:
          GH_TOKEN: \${{ github.token }}
          PR: \${{ github.event.pull_request.number }}
          ARTIFACT: \${{ steps.run.outputs.artifact-url }}
        run: |
          body="$RUNNER_TEMP/lynkeus-comment.md"
          if [ -f lynkeus-run/${COMMENT_FILE} ]; then cp lynkeus-run/${COMMENT_FILE} "$body"
          else printf '%s\\n### lynkeus did not finish: see the job log\\n' '${COMMENT_MARKER}' > "$body"; fi
          # The zip itself, which exists only once the step above has uploaded it; without one, the run's page stays.
          if [ -n "$ARTIFACT" ]; then
            sed "s#\\[Download this run (zip)\\]([^)]*)#[Download this run (zip)]($ARTIFACT)#" "$body" > "$body.new" && mv "$body.new" "$body"
          fi
          id=$(gh api "repos/$GITHUB_REPOSITORY/issues/$PR/comments" --paginate --jq '.[] | select(.body | startswith("${COMMENT_MARKER}")) | .id' | head -n 1)
          if [ -n "$id" ]; then gh api --method PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$id" -F body=@"$body" > /dev/null
          else gh pr comment "$PR" --repo "$GITHUB_REPOSITORY" --body-file "$body"; fi
`;
};

/** A \`gh\` answer, or undefined when gh is not there, not signed in, or the repository has no GitHub remote. */
export const gh = (root: string, args: string[]): string | undefined => {
  try {
    return execFileSync('gh', args, { cwd: root, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
};

/** The repository's secret names, as gh lists them (never a value); undefined when it cannot. */
const secretNames = (root: string): string[] | undefined => {
  const out = gh(root, ['secret', 'list', '--json', 'name']);
  if (out === undefined) return undefined;
  try {
    return (JSON.parse(out) as { name: string }[]).map((s) => s.name);
  } catch {
    return undefined;
  }
};

const SECRET_SAID: Record<string, (dir: string) => string> = {
  LYNKEUS_TOKEN: (dir) => `gh secret set LYNKEUS_TOKEN < ${dir ? `${dir}/` : ''}.lynkeus/token`,
  LYNKEUS_CLOUD_KEY: () => "gh secret set LYNKEUS_CLOUD_KEY   (paste an owner's key with “May download Lynkeus FastSim”, from lynkeus.io)",
  LYNKEUS_REPORTS_KEY: () => 'gh secret set LYNKEUS_REPORTS_KEY   (paste an API key of your organization, from lynkeus.io)',
};

const secretLines = (root: string, plan: CiPlan): string[] => {
  const set = secretNames(root);
  return [
    `secrets the job reads (the person sets them; never ask for a value)${set ? '' : ', with gh signed in to this repository'}:`,
    ...plan.job.secrets.map((name) => {
      const how = SECRET_SAID[name]?.(plan.dir) ?? `gh secret set ${name}`;
      if (set?.includes(name)) return `  ✓ ${name} is set`;
      return `  ${set ? '✗' : '·'} ${name}: ${how}`;
    }),
  ];
};

const dependsOn = (root: string, name: string): string | undefined => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    return pkg.devDependencies?.[name] ?? pkg.dependencies?.[name];
  } catch {
    return undefined;
  }
};

const elsewhere = (p: Provider, plan: CiPlan): string => {
  const base = {
    github: 'origin/$GITHUB_BASE_REF',
    gitlab: 'origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME',
    circleci: 'origin/main',
    bitrise: 'origin/$BITRISEIO_GIT_BRANCH_DEST',
    eas: 'origin/main',
  }[p];
  return `${PROVIDERS[p]}: not written by this command. Add a job on ${plan.runner.startsWith('macos') ? 'an Apple Silicon Mac' : 'Linux'} with Node 22 and full git history that installs, then runs \`${plan.cli} ci --affected --base ${base}\` with ${plan.job.secrets.join(', ')} set; it leaves lynkeus-run/ (report.html, ${COMMENT_FILE}) to keep and post`;
};

/** The remote's default branch, as `origin/HEAD` points; `main` when it does not say. */
const defaultBranch = (root: string): string => {
  try {
    return execFileSync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .replace(/^origin\//, '');
  } catch {
    return 'main';
  }
};

/** What `ci setup` answers: the detection, the plan, the secrets and what was or was not written. */
export const setupCi = (
  root: string,
  config: LynkeusConfig,
  o: { write?: boolean; force?: boolean; baseFrames?: boolean } = {},
): { ok: boolean; lines: string[] } => {
  const planned = planCi(root, config);
  if (typeof planned === 'string') return { ok: false, lines: [planned] };
  const plan = o.baseFrames ? { ...planned, baseBranch: defaultBranch(root) } : planned;
  const found = detectCi(root);
  const others = found.providers.filter((p) => p !== 'github');
  const github = found.providers.includes('github') || found.providers.length === 0;
  const targets = plan.job.declared ? plan.job.targets : [];
  const headlessOnly = targets.every((t) => t === 'headless');
  const time = caseSeconds(root, config, targets);
  const jobs = Math.max(1, config.ci?.hosts?.count ?? 2);
  const fastsim = targets.filter((t) => t.startsWith('fastsim')).length;
  const api = config.apiEnv ?? detectApiEnv(root);
  const blocked = uninstallable(root);
  // A job on headless that never rendered this app would only fail every case, or pass a run that tested nothing.
  const record = targets.length === 0 || targets.includes('headless') ? headlessRecord(root) : undefined;
  const headlessBlind = record && record.passed === 0 && record.failed > 0;
  // Declared targets with none a CI job can start: a plan would run nothing, and never say so on a pull request.
  const nothing = plan.job.declared && plan.job.targets.length === 0;
  // Most of a target's cases have never passed there: the job would fail them as they stand.
  const unproven = nothing ? [] : time.targets.filter((t) => t.ran > 0 && t.passed * 2 < t.cases && !(t.target === 'headless' && headlessBlind));
  const lines = [
    ...(headlessBlind
      ? [
          `⚠ no case has passed on headless for this app (${record!.failed} failed, in the flake ledgers and the runs under .lynkeus/runs): a CI job there would fail every case; run one case with \`case run --host\` to see why (\`lynkeus headless doctor\`), or declare FastSim in cases.targets`,
        ]
      : []),
    ...unproven.map(
      (t) =>
        `⚠ only ${t.passed} of ${t.cases} cases have passed on ${t.target} on this machine: as they stand, a CI job there would fail the others; run them there first (\`case run --on ${t.target}\`) and fix what fails`,
    ),
    ...(blocked ? [`⚠ this workflow would fail at install: ${blocked}; ${installAdvice(blocked)}`] : []),
    `CI: ${found.providers.length ? found.providers.map((p) => PROVIDERS[p]).join(', ') : 'none found (GitHub Actions is written)'}${found.easBuild && !found.providers.includes('eas') ? '; eas.json is EAS Build, not a pull request job' : ''}`,
    ...(found.wired.length ? [`already runs Lynkeus: ${found.wired.join(', ')}`] : []),
    `package manager: ${plan.manager}${plan.dir ? `; the app is in ${plan.dir}/` : ''}`,
    nothing
      ? `per pull request: nothing: cases.targets names only targets a CI job cannot start (${declaredList(config)}); add headless or a FastSim target`
      : `per pull request: the cases the diff reaches (\`ci --affected\`) on ${targets.length ? targets.join(', ') : 'headless (no cases.targets declared)'}, and one comment that says what broke and which change caused it`,
    `runner: ${plan.runner}${plan.runner.startsWith('macos') ? ' (FastSim iOS needs Apple Silicon)' : ''}`,
    ...(nothing
      ? []
      : [
          `rough time: install 2-4 min${fastsim ? `, ${fastsim} FastSim bundle(s) 1-2 min each` : ''}, ${timeLine(time, jobs)}${time.elsewhere ? `; ${time.elsewhere} more are not run in CI (their targets: name no CI target)` : ''}`,
        ]),
    ciBackend(config)
      ? `backend: \`${ciBackend(config)!.up}\` (${config.ci?.backend ? 'ci.backend' : 'backend'})`
      : api
        ? `backend: the app reads ${api} and no backend is declared: declare one (\`backend\`: { up, down, ready }) unless the cases mock every request`
        : 'backend: none needed as far as the source says',
    pushes(config, 'ci')
      ? `reports: pushed, so the comment links each failed case${headlessOnly ? '' : ' and shows its screen'}`
      : `reports: not pushed: the comment lists failures; report.push.ci (or \`reports setup\`) adds report links${headlessOnly ? '' : ' and pictures'}`,
    ...(targets.includes('headless') || !targets.length
      ? [`headless draws no screen: ${headlessOnly ? 'the comment carries no picture' : 'its failures carry no picture'}`]
      : []),
    o.baseFrames
      ? `base frames: every push to ${plan.baseBranch} runs all the cases and keeps their frames, so a failure is shown beside how that step looked there (one more job per merge)`
      : 'base frames: off; with --base-frames a push to the default branch runs the cases too, and a failure is shown beside how the step looked there',
    ...secretLines(root, plan),
    ...others.map((p) => elsewhere(p, plan)),
    ...(plan.version.note ? [plan.version.note] : []),
  ];
  if (nothing) return { ok: false, lines: [...lines, 'nothing written: a workflow would run no case'] };
  if (!github) return { ok: true, lines: [...lines, 'nothing written: this repository does not use GitHub Actions'] };
  const top = repoTop(root);
  const file = path.join(top, WORKFLOW);
  const old = path.join(top, '.github', 'workflows', 'lynkeus-map-check.yml');
  if (!o.write) return { ok: true, lines: [...lines, `nothing written: once the person agrees, \`ci setup --write\` writes ${WORKFLOW}`] };
  if (fs.existsSync(file) && !o.force) return { ok: false, lines: [...lines, `${WORKFLOW} exists: left as it is (--force overwrites it)`] };
  const running = found.wired.filter((f) => path.join(top, f) !== file);
  if (blocked && !o.force) return { ok: false, lines: [...lines, 'not written: it would fail at install as the project stands (--force writes it anyway)'] };
  if (running.length && !o.force)
    return {
      ok: false,
      lines: [...lines, `not written: ${running.join(', ')} already runs Lynkeus, and the cases would run twice (--force writes it anyway)`],
    };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, workflowOf(plan));
  return {
    ok: true,
    lines: [
      ...lines,
      `wrote ${WORKFLOW}: commit it on a branch and open a pull request to see it run`,
      ...(fs.existsSync(old)
        ? ['lynkeus-map-check.yml comments the screens too, which the results comment already says: delete it if one comment is enough (left as it is)']
        : []),
    ],
  };
};

/** The secrets `ci setup` would give the job that no GitHub workflow running the cases reads. */
const missingSecrets = (root: string, wired: string[], config: LynkeusConfig | undefined): string[] => {
  const workflows = wired.filter((f) => f.startsWith('.github'));
  const job = config && workflows.length ? casesJobPlan(config) : undefined;
  if (!job || typeof job === 'string') return [];
  const top = repoTop(root);
  const text = workflows
    .map((f) => {
      try {
        return fs.readFileSync(path.join(top, f), 'utf8');
      } catch {
        return '';
      }
    })
    .join('\n');
  // `secrets: inherit` hands a called workflow all of them.
  return /secrets:\s*inherit/.test(text) ? [] : job.secrets.filter((name) => !text.includes(`secrets.${name}`));
};

/** The `status` line: whether CI runs the cases, and how its last run ended when gh can say. */
export const ciCheck = (
  root: string,
  o: { offline?: boolean; config?: LynkeusConfig } = {},
): { what: string; ok: boolean; optional?: boolean; fix?: string } => {
  const found = detectCi(root);
  if (!found.wired.length)
    return {
      what: 'CI runs the cases on pull requests',
      ok: false,
      optional: true,
      fix: '`lynkeus ci setup` proposes a workflow; it writes nothing without --write',
    };
  const wired = `CI runs the cases (${found.wired.join(', ')})`;
  // A workflow written before reports or FastSim were set up still runs, without what they need.
  const missing = missingSecrets(root, found.wired, o.config);
  if (missing.length)
    return {
      what: `${wired}, but it does not pass ${missing.join(', ')}`,
      ok: false,
      fix: '`lynkeus ci setup` shows the workflow it would write now; `ci setup --write --force` updates it',
    };
  const workflow = found.wired.find((f) => f.startsWith('.github'));
  const out =
    !o.offline && workflow
      ? gh(root, ['run', 'list', '--workflow', path.basename(workflow), '--limit', '1', '--json', 'conclusion,status,headBranch,url,createdAt'])
      : undefined;
  let last: { conclusion?: string; status?: string; headBranch?: string; url?: string; createdAt?: string } | undefined;
  try {
    last = out ? (JSON.parse(out) as (typeof last)[])[0] : undefined;
  } catch {
    last = undefined;
  }
  if (!last) return { what: wired, ok: true };
  const result = last.conclusion || last.status || 'unknown';
  return {
    what: `${wired}; last run: ${result} on ${last.headBranch ?? '?'}, ${last.createdAt?.slice(0, 16).replace('T', ' ') ?? '?'} UTC ${last.url ?? ''}`.trimEnd(),
    ok: result !== 'failure',
    optional: true,
    ...(result === 'failure' ? { fix: 'open that run: its summary and comment say what failed' } : {}),
  };
};

export const ciSetupCommands = [
  define({
    name: 'ci setup',
    group: 'runs',
    summary: 'Propose how CI runs the cases on each pull request, and write the GitHub workflow once the person agrees',
    details:
      'Detects the CI (GitHub Actions; GitLab CI, CircleCI, Bitrise and EAS Workflows are told what applies), the package manager, the CI targets and whether the app needs a backend; says what each pull request would run, on which runner and about how long (from this machine’s last passing runs of the cases whose targets: include a CI target; device-only cases are counted apart), and the secrets it reads with the commands that set them (names only: no value is asked for or read; `gh` marks those already set). Writes nothing without --write. With it, writes `.github/workflows/lynkeus.yml` at the repository’s top: `lynkeus ci --affected`, the run kept as an artifact, and one pull request comment, updated each push: what broke and which change caused it, expected against on screen, the steps, how to reproduce it, and the picture and report link when the run is pushed. A workflow that is there, or another that already runs Lynkeus, is left as it is (--force).',
    flags: {
      write: { type: 'boolean', help: 'write the workflow, once the person agreed to the plan' },
      force: { type: 'boolean', help: 'overwrite the workflow, or write it beside another that runs Lynkeus' },
      'base-frames': { type: 'boolean', help: 'run the cases on pushes to the default branch too, to show a failure beside the step as it was there' },
    },
    needs: 'nothing',
    session: false,
    mcp: 'core',
    mcpDetails:
      'Answers the plan for running the cases in CI on each pull request (detected CI, targets, runner, time of the cases whose targets include the CI target, backend, secrets). Show it to the person; call again with write: true only after they agree. Secrets: give them the commands; never ask for a value.',
    run: async (ctx) => {
      const done = setupCi(ctx.root, ctx.config, { write: !!ctx.flags.write, force: !!ctx.flags.force, baseFrames: !!ctx.flags['base-frames'] });
      return { text: done.lines.join('\n'), json: done, ...(done.ok ? {} : { code: 1 }) };
    },
  }),
];
