import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  caseLine,
  declaredTargets,
  parseTargets,
  retryNote,
  runOnTargets,
  skippedEverywhere,
  skippedOn,
  type SuiteReport,
  type SuiteResult,
  type TargetName,
  type TargetPlan,
} from '../cases/onTargets.js';
import { lastRunFile, statusOf } from '../cases/progress.js';
import { caseCommands, deviceProbes, fastsimBundles, fastsimHostCommand, relaunchCandidates } from '../commands/cases.js';
import { driveCommands } from '../commands/drive.js';
import type { Device } from '../device/driver.js';
import { type Base, type Ctx, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...driveCommands, ...caseCommands]);

const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const passed = (id: string, extra: Partial<SuiteReport> = {}): SuiteReport => ({
  id,
  file: `${id}.md`,
  result: 'passed',
  ms: 10,
  steps: [{ step: 'app.press: "#go"', status: 'passed', ms: 5 }],
  ...extra,
});

const failed = (id: string, error = 'no element matches #welcome\nwaited 5000 ms'): SuiteReport => ({
  id,
  file: `${id}.md`,
  result: 'failed',
  ms: 10,
  steps: [
    { step: 'app.press: "#go"', status: 'passed', ms: 5 },
    { step: 'app.see: "#welcome"', status: 'failed', ms: 5, error },
    { step: 'app.press: "#next"', status: 'skipped', ms: 0 },
  ],
});

const ctxIn = (root: string, flags: Record<string, string | boolean | number | undefined> = {}, signal?: AbortSignal): Ctx & { said: string[] } => {
  const said: string[] = [];
  return {
    root,
    config: {},
    attached: true,
    err: (line) => said.push(line),
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => {
      throw new Error('no app');
    },
    args: [],
    flags,
    passthrough: [],
    ...(signal ? { signal } : {}),
    said,
  };
};

test('--on takes the target names, emulator and device for simulator, all, and targets; in the order the answer lists them', () => {
  assert.deepEqual(parseTargets('all'), ['ios', 'android', 'fastsim:ios', 'fastsim:android', 'headless']);
  assert.deepEqual(parseTargets('headless, emulator'), ['simulator', 'headless']);
  assert.deepEqual(parseTargets('android,IOS'), ['ios', 'android']);
  assert.deepEqual(parseTargets('fastsim:android,fastsim'), ['fastsim', 'fastsim:android']);
  assert.deepEqual(parseTargets('device,fastsim,all'), ['simulator', 'ios', 'android', 'fastsim', 'fastsim:ios', 'fastsim:android', 'headless']);
  assert.equal(parseTargets('targets'), 'declared');
  assert.match(String(parseTargets('targets,ios')), /^--on targets: alone/);
  assert.match(String(parseTargets('web')), /^--on web: not a target\. Name headless, fastsim:ios, fastsim:android, ios \(the app on the iOS Simulator/);
  assert.match(String(parseTargets(' , ')), /^--on: name headless, fastsim:ios/);
});

test("a case's targets are its own frontmatter's, else the project's; a name that is not a target is said", () => {
  assert.deepEqual(declaredTargets({}, ['fastsim:android', 'fastsim:ios']), ['fastsim:ios', 'fastsim:android']);
  assert.deepEqual(declaredTargets({ targets: ['ios'] }, ['headless']), ['ios']);
  assert.deepEqual(declaredTargets({ targets: 'headless, android' }, undefined), ['android', 'headless']);
  assert.equal(declaredTargets({}, undefined), undefined);
  assert.match(String(declaredTargets({}, ['web'])), /^cases\.targets in lynkeus\.config\.json: web is not a target/);
  assert.match(String(declaredTargets({ targets: [1] }, undefined, 'a.md')), /^a\.md: targets is a list of target names/);
  assert.match(String(declaredTargets({ targets: [] }, undefined, 'a.md')), /^a\.md: targets is empty: name one or more/);
});

test('a case on a target is one line: the result, and for a failure the step and the first line of its error', () => {
  assert.equal(caseLine(passed('login'), 'simulator'), '✅ simulator  login');
  assert.equal(caseLine(passed('login', { retried: true }), 'headless'), '✅ headless  login  ⚠ passed on retry');
  assert.equal(caseLine(failed('login'), 'headless'), '❌ headless  login — step 2/3 app.see: "#welcome": no element matches #welcome');
  const lost = { ...failed('login', 'No app attached'), diagnosis: ['during this case the host exited (1): out of memory'] };
  assert.equal(
    caseLine(lost, 'fastsim'),
    '❌ fastsim  login — step 2/3 app.see: "#welcome": No app attached (during this case the host exited (1): out of memory)',
  );
  // An edit since the last pass is the likeliest cause: said on the same line.
  const note =
    'this case changed since it last passed here (2026-12-29 12:59 UTC, version a → b): step 2 was "deposit amount: 5", now "deposit amount: 50". If the edit is what broke it, the edit is where to look first';
  assert.equal(
    caseLine({ ...failed('login'), diagnosis: [note] }, 'headless'),
    '❌ headless  login — step 2/3 app.see: "#welcome": no element matches #welcome — edited since it last passed: step 2 was "deposit amount: 5", now "deposit amount: 50"',
  );
  const unsupported: SuiteReport = {
    id: 'film',
    file: 'film.md',
    result: 'unsupported',
    ms: 1,
    steps: [{ step: 'os.biometric: enroll', status: 'unsupported', ms: 1, error: 'Unknown method' }],
  };
  assert.equal(caseLine(unsupported, 'headless'), '🚫 headless  film — step 1/1 os.biometric: enroll: not on this host');
});

/** Targets planned and run by fakes: `plans` says which can run, `results` what each run answers. */
const onTargets = async (
  o: {
    plans: Partial<Record<TargetName, TargetPlan>>;
    results: Partial<Record<TargetName, SuiteResult>>;
    cases?: string[];
    verbose?: boolean;
    brief?: boolean;
    dumpsDir?: string;
    signal?: AbortSignal;
    hold?: Promise<void>;
    /** Each target's run waits for its own stop instead of `hold`: a run that is never stopped then never ends. */
    holdUntilStopped?: boolean;
    budget?: { ms: number; stop: string };
    targets?: TargetName[];
    /** Filled as each target's run starts, for a test that looks before the run ends. */
    started?: TargetName[];
  },
  root = tmp('lynkeus-on-'),
) => {
  const ctx = ctxIn(root, { on: 'all', jobs: 2, verbose: o.verbose }, o.signal);
  const started: TargetName[] = o.started ?? [];
  const seen: { target: TargetName; flags: Ctx['flags']; signal?: AbortSignal }[] = [];
  const outcome = await runOnTargets(ctx, {
    targets: o.targets ?? ['simulator', 'fastsim', 'headless'],
    cases: (o.cases ?? ['login']).map((id) => ({ id })),
    plan: async (t) => o.plans[t] ?? { unavailable: 'nothing here' },
    run: async (sub, t) => {
      started.push(t);
      seen.push({ target: t, flags: sub.flags, signal: sub.signal });
      sub.err(`▶ login`);
      sub.progress?.({ type: 'case-start', at: new Date().toISOString(), id: 'login', job: 0, attempt: 1, steps: 1 });
      await o.hold;
      if (o.holdUntilStopped)
        await new Promise<void>((resolve) => {
          if (sub.signal?.aborted) resolve();
          else sub.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      sub.progress?.({ type: 'case-end', at: new Date().toISOString(), id: 'login', job: 0, attempt: 1, result: 'passed', ms: 10 });
      return o.results[t] ?? { text: 'never planned', code: 1 };
    },
    detail: (r) => `— failed at ${r.id}\n    the screen`,
    verbose: !!o.verbose,
    brief: !!o.brief,
    ...(o.dumpsDir ? { dumpsDir: o.dumpsDir } : {}),
    progressFile: path.join(root, '.lynkeus', 'last-run.progress.ndjson'),
    ...(o.budget ? { budget: o.budget } : {}),
  });
  return { outcome, ctx, started, seen, root };
};

const host = (jobs = 1): TargetPlan => ({ flags: { 'host-command': 'start {port}', ports: '9001', jobs }, jobs });

test('every target that can run takes the cases at once; one that cannot is said once and fails nothing', async () => {
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = onTargets({
    plans: {
      simulator: { flags: { jobs: 1 }, jobs: 1, label: 'emulator' },
      headless: host(2),
      fastsim: { unavailable: 'not installed: `lynkeus fastsim install`' },
    },
    results: {
      simulator: { code: 0, reports: [passed('login')], notes: [] },
      headless: { code: 0, reports: [passed('login')], notes: ['native values the headless host did not answer:', '  Foo.bar'] },
    },
    hold,
  });
  // Both are running before either ends.
  await new Promise((r) => setTimeout(r, 20));
  release();
  const { outcome, started, seen, ctx, root } = await run;
  assert.deepEqual(started.sort(), ['headless', 'simulator']);
  assert.equal(outcome.code, 0);
  assert.equal(
    outcome.text,
    [
      '✅ emulator  login',
      '✅ headless  login',
      '○ fastsim not available: not installed: `lynkeus fastsim install`',
      'headless:',
      '  native values the headless host did not answer:',
      '    Foo.bar',
      'emulator 1/1 passed · headless 1/1 passed · fastsim not available',
    ].join('\n'),
  );
  // Each target's run takes its own flags over the caller's, never --on again, and says whose its lines are.
  const headless = seen.find((s) => s.target === 'headless')!;
  assert.equal(headless.flags.on, undefined);
  assert.equal(headless.flags['host-command'], 'start {port}');
  assert.equal(headless.flags.progress, 'none');
  assert.ok(ctx.said.includes('emulator: ▶ login') && ctx.said.includes('headless: ▶ login'));
  // case status reads one run with every target's cases in it, each job its own.
  const progress = (JSON.parse(fs.readFileSync(lastRunFile(root), 'utf8')) as { progress: string }).progress;
  const status = statusOf(progress);
  assert.equal(status.state, 'finished');
  assert.equal(status.total, 2);
  assert.equal(status.jobs, 3);
  assert.equal(status.passed, 2);
});

test('the device targets run one after the other, since their apps dial one port; hosts run beside them', async () => {
  const soFar: TargetName[] = [];
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = onTargets({
    plans: { ios: { flags: { jobs: 1 }, jobs: 1 }, android: { flags: { jobs: 1 }, jobs: 1 }, headless: host() },
    results: {
      ios: { code: 0, reports: [passed('login')], notes: [] },
      android: { code: 0, reports: [passed('login')], notes: [] },
      headless: { code: 0, reports: [passed('login')], notes: [] },
    },
    hold,
    targets: ['ios', 'android', 'headless'],
    started: soFar,
  });
  await new Promise((r) => setTimeout(r, 20));
  const early = [...soFar];
  release();
  const { outcome, started, ctx } = await run;
  assert.deepEqual(early.sort(), ['headless', 'ios']);
  assert.deepEqual(started.sort(), ['android', 'headless', 'ios']);
  assert.equal(outcome.code, 0);
  assert.ok(
    ctx.said.some((l) => l.startsWith('ios and android run one after the other: their apps dial the same driver port')),
    ctx.said.join('\n'),
  );
});

test('a one-target failure says where the app stood and what it showed in a few lines, brief or not, and does not suggest running that target alone', async () => {
  const plans = { simulator: { flags: {}, jobs: 1 } };
  const rows = Array.from({ length: 12 }, (_, i) => `  text "Row ${i}"`).join('\n');
  const report = { ...failed('login'), evidence: { screen: `Wallet (Main > Wallet) +modal#filters\n  #apply button "Apply"\n  text "Total $ 10"\n${rows}` } };
  const results = { simulator: { code: 1, reports: [report] } };
  for (const brief of [false, true]) {
    const text = (await onTargets({ plans, results, brief })).outcome.text ?? '';
    assert.match(
      text,
      /❌ simulator {2}login — step 2\/3 app\.see: "#welcome": no element matches #welcome\n {4}screen: Wallet \(Main > Wallet\) \+modal#filters\n {6}#apply button "Apply"\n {6}text "Total \$ 10"\n {6}text "Row 0"\n {6}text "Row 1"\n {6}… 10 more like it\n(?! {6})/,
    );
    assert.match(
      text,
      /a failure's whole screen and requests: run it again with verbose(\nto see the screen at any step without failing \(or scrolling\), put `app\.dump` there: the case prints it and goes on)?$/,
    );
    // Said once in a process, with the first failed check.
    assert.equal(text.includes('app.dump'), !brief);
    assert.doesNotMatch(text, /alone/);
  }
  const buttons = 'abcdefghijkl'
    .split('')
    .map((x) => `  #pay-${x} button "Pay ${x}"`)
    .join('\n');
  const many = { simulator: { code: 1, reports: [{ ...failed('login'), evidence: { screen: `Pay.Main\n${buttons}` } }] } };
  const text = (await onTargets({ plans, results: many, brief: true })).outcome.text ?? '';
  assert.match(text, /\n {6}#pay-h button "Pay h"\n {6}… 4 more \(verbose shows the whole screen\)\n/);
});

test('a failure on any target fails the run, with its step and error on its line; verbose adds the whole failure', async () => {
  const plans = { simulator: { flags: {}, jobs: 1 }, headless: host() };
  const results = { simulator: { code: 0, reports: [passed('login')] }, headless: { code: 1, reports: [failed('login')] } };
  const compact = await onTargets({ plans, results });
  assert.equal(compact.outcome.code, 1);
  assert.match(compact.outcome.text ?? '', /^✅ simulator {2}login\n❌ headless {3}login — step 2\/3 app\.see: "#welcome": no element matches #welcome\n/);
  assert.match(
    compact.outcome.text ?? '',
    /simulator 1\/1 passed · headless 0\/1 passed · fastsim not available\na failure's whole screen and requests: run that target again alone, or with verbose$/,
  );
  assert.doesNotMatch(compact.outcome.text ?? '', /the screen/);
  const verbose = await onTargets({ plans, results, verbose: true });
  assert.match(verbose.outcome.text ?? '', /❌ headless {3}login — .*\n {4}— failed at login\n {8}the screen\n/);
  assert.doesNotMatch(verbose.outcome.text ?? '', /run that target again/);
});

test('a mock no request matched is said under the case on each target; brief counts such passes on one line', async () => {
  const plans = { simulator: { flags: {}, jobs: 1 }, headless: host() };
  const warning = 'mock rule GET /v1/feed.json never matched; GET /api/v1/api.json went to the network';
  const results = {
    simulator: { code: 0, reports: [passed('feed-error', { warnings: [warning, 'no film: the recorder wrote no file'] })] },
    headless: { code: 0, reports: [passed('feed-error')] },
  };
  const { outcome } = await onTargets({ plans, results, cases: ['feed-error'] });
  assert.match(outcome.text ?? '', new RegExp(`✅ simulator {2}feed-error\n {4}⚠ ${warning.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n`));
  assert.doesNotMatch(outcome.text ?? '', /no film/);
  const brief = await onTargets({ plans, results, cases: ['feed-error'], brief: true });
  assert.doesNotMatch(brief.outcome.text ?? '', /✅ simulator/);
  assert.match(
    brief.outcome.text ?? '',
    /^⚠ 1 passed with a warning that they may have passed on the wrong thing:\n {4}feed-error \(simulator\): mock rule GET \/v1\/feed\.json never matched/m,
  );
});

test("a patch no request matched, or one that changed nothing, is said under the failed case's line, brief or not", async () => {
  const plans = { headless: host() };
  const miss = 'mock patch GET ^/api/v3/user$ never matched, though GET /api/v3/user went to the network after it was set';
  const unchanged = 'mock patch GET /api/v3/plans matched 1 request and changed none: the answer was not JSON';
  const results = { headless: { code: 1, reports: [{ ...failed('day-one'), warnings: [miss, unchanged] }] } };
  for (const brief of [false, true]) {
    const { outcome } = await onTargets({ plans, results, cases: ['day-one'], brief });
    assert.match(outcome.text ?? '', /^ {4}⚠ mock patch GET \^\/api\/v3\/user\$ never matched, though/m);
    assert.match(outcome.text ?? '', /^ {4}⚠ mock patch GET \/api\/v3\/plans matched 1 request and changed none/m);
  }
});

test('a teardown step that failed is said under the case on its target, brief or not', async () => {
  const plans = { headless: host() };
  const warning = "teardown set_banner banner: qa_promo, active: false failed: set_banner: banner 'qa_promo' not found";
  const results = { headless: { code: 0, reports: [passed('banners', { warnings: [warning] }), passed('other')] } };
  for (const brief of [false, true]) {
    const { outcome } = await onTargets({ plans, results, cases: ['banners', 'other'], brief });
    assert.match(
      outcome.text ?? '',
      /✅ headless {2}banners\n {4}⚠ teardown set_banner banner: qa_promo, active: false failed: set_banner: banner 'qa_promo' not found\n/,
    );
    assert.doesNotMatch(outcome.text ?? '', /may have passed on the wrong thing/);
  }
});

test('cases that failed alike on a target are one line, with the first of them named', async () => {
  const plans = { headless: host() };
  const alike = (id: string) => failed(id, 'Timed out waiting for {"testId":"inbox.screen"}');
  const ids = Array.from({ length: 27 }, (_, i) => `nav-${String(i).padStart(2, '0')}`);
  const results = { headless: { code: 1, reports: [...ids.map(alike), failed('other')] } };
  const { outcome } = await onTargets({ plans, results, cases: [...ids, 'other'] });
  const text = outcome.text ?? '';
  assert.match(
    text,
    /^❌ headless {2}27 cases — step 2\/3 app\.see: "#welcome": Timed out waiting for \{"testId":"inbox\.screen"\}: nav-00, nav-01, nav-02, nav-03, nav-04 and 22 more$/m,
  );
  assert.match(text, /^❌ headless {2}other — /m);
  assert.equal(text.split('\n').filter((l) => l.startsWith('❌')).length, 2);
});

test('with verbose, cases grouped as failing alike each show their own failure, so the fourth screen is there too', async () => {
  const plans = { headless: host() };
  const ids = ['pay-a', 'pay-b', 'pay-c', 'pay-d'];
  const results = { headless: { code: 1, reports: ids.map((id) => failed(id, 'Timed out waiting for {"testId":"done"}')) } };
  const { outcome } = await onTargets({ plans, results, cases: ids, verbose: true });
  const text = outcome.text ?? '';
  assert.match(text, /^❌ headless {2}4 cases — /m);
  for (const id of ids) assert.match(text, new RegExp(`^ {2}${id}:\n {4}— failed at ${id}$`, 'm'));
});

test('a target whose run could not start fails the run and says why', async () => {
  const { outcome } = await onTargets({
    plans: { simulator: { flags: {}, jobs: 1 }, fastsim: host() },
    results: {
      simulator: { code: 0, reports: [passed('login')] },
      fastsim: {
        text: 'the FastSim bundle at /b is older than App.tsx, and bundling it again failed (exit 1); fix that and run:\n  fastsim-bundle /app /b ios',
        code: 1,
      },
    },
  });
  assert.equal(outcome.code, 1);
  assert.match(outcome.text ?? '', /✖ fastsim could not run: the FastSim bundle at \/b is older than App\.tsx.*\n {4} {2}fastsim-bundle \/app \/b ios/);
  assert.match(outcome.text ?? '', /simulator 1\/1 passed · fastsim could not run · headless not available$/);
});

test('with no target to run on, nothing runs and the answer says why for each', async () => {
  const { outcome, started } = await onTargets({ plans: {}, results: {} });
  assert.equal(outcome.code, 1);
  assert.deepEqual(started, []);
  assert.equal(
    outcome.text,
    [
      '○ simulator not available: nothing here',
      '○ fastsim not available: nothing here',
      '○ headless not available: nothing here',
      'no target could run the cases',
    ].join('\n'),
  );
});

test('a caller cancelling the run stops every target', async () => {
  const caller = new AbortController();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = onTargets({
    plans: { simulator: { flags: {}, jobs: 1 }, headless: host() },
    results: { simulator: { code: 130, reports: [] }, headless: { code: 130, reports: [] } },
    signal: caller.signal,
    hold,
  });
  await new Promise((r) => setTimeout(r, 20));
  caller.abort();
  release();
  const { outcome, seen } = await run;
  assert.ok(seen.every((s) => s.signal?.aborted && s.signal.reason === 'the caller cancelled case run'));
  assert.equal(outcome.code, 130);
  assert.match(outcome.text ?? '', /⏹ stopped \(the caller cancelled case run\)/);
});

// The targets' runs end only when something stops them, so the budget is the only way this run can end: on a loaded
// machine its timer may fire late, never wrongly. A run the budget never stopped fails at the test's timeout.
test('a run past its budget stops every target with that reason, and names once the cases no target reached', { timeout: 20_000 }, async () => {
  const stop = "the run's budget of 1 s ran out";
  const t0 = Date.now();
  const { outcome, seen } = await onTargets({
    plans: { simulator: { flags: {}, jobs: 1 }, headless: host() },
    results: { simulator: { code: 130, reports: [] }, headless: { code: 130, reports: [] } },
    cases: ['login', 'logout'],
    holdUntilStopped: true,
    budget: { ms: 50, stop },
  });
  assert.ok(Date.now() - t0 >= 45, 'not stopped before its budget');
  assert.equal(seen.length, 2);
  assert.ok(seen.every((s) => s.signal?.aborted && s.signal.reason === stop));
  assert.ok(
    seen.every((s) => s.flags.budget === undefined),
    'a target does not keep a budget of its own',
  );
  assert.equal(outcome.code, 130);
  assert.match(outcome.text ?? '', /⏹ stopped \(the run's budget of 1 s ran out\)/);
  assert.match(outcome.text ?? '', /not run: login \(simulator\), logout \(simulator\), login \(headless\), logout \(headless\); run them with `--left`/);
});

test('a run whose process ends midway tells which cases each target had not finished', async () => {
  const left: { id: string; target: TargetName }[][] = [];
  const before = process.listeners('exit');
  await runOnTargets(ctxIn(tmp('lynkeus-on-'), { on: 'all', jobs: 1 }), {
    targets: ['fastsim:ios', 'headless'],
    cases: [{ id: 'login' }, { id: 'logout' }],
    plan: async () => host(),
    run: async (sub, t) => {
      const end = { type: 'case-end', at: '', job: 0, attempt: 1, result: 'failed', ms: 1 } as const;
      sub.progress?.({ ...end, id: 'login', retrying: t === 'headless' });
      await new Promise((r) => setTimeout(r, 20));
      if (t === 'headless') for (const onExit of process.listeners('exit').filter((l) => !before.includes(l))) (onExit as () => void)();
      return { reports: [] };
    },
    detail: () => '',
    verbose: false,
    onStopped: (cases) => void left.push(cases),
  });
  assert.deepEqual(left, [
    [
      { id: 'logout', target: 'fastsim:ios' },
      { id: 'login', target: 'headless' },
      { id: 'logout', target: 'headless' },
    ],
  ]);
  assert.deepEqual(process.listeners('exit'), before);
});

test('a run of only some of the named cases gives each target those files, even when every target takes them all', async () => {
  const given: string[][] = [];
  const go = (partial: boolean) =>
    runOnTargets(ctxIn(tmp('lynkeus-on-'), { on: 'all', jobs: 1 }), {
      targets: ['headless'],
      cases: [{ id: 'login', file: '/cases/login.md' }],
      partial,
      plan: async () => host(),
      run: async (sub) => {
        given.push(sub.args);
        return { reports: [] };
      },
      detail: () => '',
      verbose: false,
    });
  await go(true);
  await go(false);
  assert.deepEqual(given, [['/cases/login.md'], []]);
});

/** A FastSim kit as fastsim install leaves it: `<kits>/<version>/<variant>` with its platform and fastsim-run. */
const kit = (kits: string, platform: string): string => {
  const dir = path.join(kits, '2026.11.17', `darwin-arm64-${platform}`);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'share'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.sha256'), 'x');
  fs.writeFileSync(path.join(dir, 'share', 'platform'), platform);
  fs.writeFileSync(path.join(dir, 'bin', 'fastsim-run'), '#!/bin/sh\n', { mode: 0o755 });
  return dir;
};

const bundle = (root: string, name: string, platform: string, at: number): string => {
  const dir = path.join(root, '.lynkeus', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'host.args'), `--platform ${platform}\n`);
  fs.writeFileSync(path.join(dir, 'app.hbc'), '');
  fs.utimesSync(path.join(dir, 'app.hbc'), at, at);
  return dir;
};

test('the FastSim target runs the installed kit on the last bundle under .lynkeus, names the folder to make one in, or says what is missing', () => {
  const root = tmp('lynkeus-on-fastsim-');
  const kits = tmp('lynkeus-on-kits-');
  assert.match(JSON.stringify(fastsimHostCommand(root, { kits })), /not installed in [^:]+: `lynkeus fastsim install --platform ios\|android`/);
  const ios = kit(kits, 'ios');
  // No bundle yet: the run makes one in .lynkeus/fastsim-<platform> before its first host.
  assert.deepEqual(fastsimHostCommand(root, { kits }), {
    command: `${JSON.stringify(path.join(ios, 'bin', 'fastsim-run'))} ${JSON.stringify(path.join(root, '.lynkeus', 'fastsim-ios'))} {port}`,
    missing: true,
  });
  const older = bundle(root, 'fastsim-ios', 'ios', 1_000);
  const newer = bundle(root, 'fastsim-android', 'android', 2_000);
  assert.deepEqual(fastsimBundles(root), [newer, older]);
  const nested = path.join(root, '.lynkeus', 'fastsim', 'ios');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'host.args'), '--platform ios\n');
  assert.ok(fastsimBundles(root).includes(nested), 'one level into a fastsim folder');
  const elsewhere = path.join(root, '.lynkeus', 'bundles', 'ios');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.writeFileSync(path.join(elsewhere, 'host.args'), '--platform ios\n');
  assert.ok(fastsimBundles(root).includes(elsewhere), 'one level into any other folder');
  fs.mkdirSync(path.join(root, '.lynkeus', 'runs', 'r1'), { recursive: true });
  fs.writeFileSync(path.join(root, '.lynkeus', 'runs', 'r1', 'host.args'), '--platform ios\n');
  assert.ok(!fastsimBundles(root).some((b) => b.includes(`${path.sep}runs${path.sep}`)), 'never into a run folder');
  assert.match(JSON.stringify(fastsimHostCommand(root, { kits })), /the bundle draws android, and no Lynkeus FastSim for it is installed/);
  assert.deepEqual(fastsimHostCommand(root, { kits, bundle: older }), {
    command: `${JSON.stringify(path.join(ios, 'bin', 'fastsim-run'))} ${JSON.stringify(older)} {port}`,
  });
  // A project's own FastSim host command (ci.hosts.command) is the one it runs.
  const configured = '/opt/fastsim/bin/fastsim-run .lynkeus/fastsim-ios {port}';
  assert.deepEqual(fastsimHostCommand(root, { kits, configured }), { command: configured });
  assert.match(JSON.stringify(fastsimHostCommand(root, { kits, configured: 'LYNKEUS_PORT={port} lynkeus headless start' })), /draws android/);
  // fastsim:ios and fastsim:android each take their own platform's kit and last bundle.
  assert.deepEqual(fastsimHostCommand(root, { kits, platform: 'ios' }), {
    command: `${JSON.stringify(path.join(ios, 'bin', 'fastsim-run'))} ${JSON.stringify(older)} {port}`,
  });
  assert.deepEqual(fastsimHostCommand(root, { kits, platform: 'ios', bundle: newer }), {
    command: `${JSON.stringify(path.join(ios, 'bin', 'fastsim-run'))} ${JSON.stringify(older)} {port}`,
  });
  assert.match(JSON.stringify(fastsimHostCommand(root, { kits, platform: 'android' })), /not installed in [^:]+: `lynkeus fastsim install --platform android`/);
  const android = kit(kits, 'android');
  assert.deepEqual(fastsimHostCommand(root, { kits, platform: 'android', configured }), {
    command: `${JSON.stringify(path.join(android, 'bin', 'fastsim-run'))} ${JSON.stringify(newer)} {port}`,
  });
  assert.deepEqual(fastsimHostCommand(root, { kits, platform: 'ios', configured }), { command: configured });
  fs.rmSync(newer, { recursive: true });
  assert.deepEqual(fastsimHostCommand(root, { kits, platform: 'android' }), {
    command: `${JSON.stringify(path.join(android, 'bin', 'fastsim-run'))} ${JSON.stringify(path.join(root, '.lynkeus', 'fastsim-android'))} {port}`,
    missing: true,
  });
  // A --bundle folder not made yet is made for the platform its name says; the other target takes its own.
  const mine = path.join(root, 'out', 'android');
  assert.deepEqual(fastsimHostCommand(root, { kits, platform: 'android', bundle: mine }), {
    command: `${JSON.stringify(path.join(android, 'bin', 'fastsim-run'))} ${JSON.stringify(mine)} {port}`,
    missing: true,
  });
  assert.deepEqual(fastsimHostCommand(root, { kits, platform: 'ios', bundle: mine }), {
    command: `${JSON.stringify(path.join(ios, 'bin', 'fastsim-run'))} ${JSON.stringify(older)} {port}`,
  });
});

test('an organization that cannot start FastSim is told that, not to make a bundle', async () => {
  const kits = tmp('lynkeus-on-kits-');
  kit(kits, 'ios');
  const { fastsimTarget } = await import('../commands/cases.js');
  const said = await fastsimTarget(tmp('lynkeus-on-fastsim-'), { kits }, async () => 'this organization does not have Lynkeus FastSim enabled');
  assert.deepEqual(said, { unavailable: 'installed, but it cannot start: this organization does not have Lynkeus FastSim enabled' });
});

/** A project with one case, and an app on a Simulator that answers every step at once. */
const simulatorProject = (hello: Record<string, unknown> | null) => {
  const root = tmp('lynkeus-on-run-');
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'one.md'), '---\nid: one\n---\nsteps:\n  - app.wait: "#go"\n');
  const device = {
    server: {
      connected: true,
      hello,
      port: 19_250 + (process.pid % 50),
      call: async (method: string) =>
        method === 'find' ? { i: 0, kind: 'button', testId: 'go', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 100, h: 40 } } : null,
    },
    info: { id: 'sim', name: 'iPhone 16', platform: 'ios', type: 'simulator' },
    screen: async () => ({ route: 'Home', path: ['Home'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements: [] }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    idle: async () => ({ idle: true }),
    press: async () => ({ x: 0, y: 0, mode: 'native' }),
    waitFor: async () => ({ waitedMs: 0 }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = {
    root,
    config: { port: device.server.port, cases: { dir: 'cases' } },
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { root, base };
};

/** The Simulators and emulators the device targets find booted, for the length of `body`. */
const withDevices = async <T>(ios: number, android: number, body: () => Promise<T>): Promise<T> => {
  const before = { ...deviceProbes };
  const one = (platform: 'ios' | 'android', i: number) =>
    ({ id: `${platform}-${i}`, name: `${platform} ${i}`, platform, type: platform === 'ios' ? 'simulator' : 'emulator', connected: true }) as const;
  deviceProbes.ios = async () => Array.from({ length: ios }, (_, i) => one('ios', i));
  deviceProbes.android = async () => Array.from({ length: android }, (_, i) => one('android', i));
  try {
    return await body();
  } finally {
    Object.assign(deviceProbes, before);
  }
};

test('case run --on simulator runs on the attached app and names the targets this machine lacks', async () => {
  const kits = tmp('lynkeus-on-nokits-');
  const before = process.env.LYNKEUS_FASTSIM_DIR;
  process.env.LYNKEUS_FASTSIM_DIR = kits;
  try {
    const p = simulatorProject({ native: true, commands: [], platform: 'ios' });
    const outcome = await withDevices(1, 0, () => execute(['case', 'run', '--on', 'simulator,fastsim,headless', '--once'], p.base));
    const lines = (outcome.text ?? '').split('\n');
    assert.equal(lines[0], '✅ simulator  one');
    assert.match(lines[1] ?? '', /^○ fastsim not available: not installed/);
    assert.match(lines[2] ?? '', /^○ headless not available: not set up/);
    assert.equal(lines.at(-1), 'simulator 1/1 passed · fastsim not available · headless not available');
    assert.equal(outcome.code, 0);
    // The attached app's run keeps the ledger a plain run keeps.
    assert.ok(fs.existsSync(path.join(p.root, '.lynkeus', 'flakes.json')));
  } finally {
    if (before === undefined) delete process.env.LYNKEUS_FASTSIM_DIR;
    else process.env.LYNKEUS_FASTSIM_DIR = before;
  }
});

test('the simulator target is not available when the attached app runs on a host', async () => {
  const p = simulatorProject({ native: true, commands: ['clock', 'screenshot'], platform: 'ios' });
  const outcome = await withDevices(1, 0, () => execute(['case', 'run', '--on', 'simulator'], p.base));
  assert.equal(outcome.code, 1);
  assert.match(
    outcome.text ?? '',
    /^○ simulator not available: the app on port \d+ runs on a host \(FastSim\), not on a Simulator or emulator\nno target could run the cases$/,
  );
});

test('a Simulator build without the native module is refused with what to do, not taken for a host', async () => {
  const p = simulatorProject({ native: false, backend: 'fabric', commands: [], platform: 'ios', appId: 'com.example.shop' });
  const outcome = await withDevices(1, 0, () => execute(['case', 'run', '--on', 'simulator'], p.base));
  assert.equal(outcome.code, 1);
  assert.match(
    outcome.text ?? '',
    /^○ simulator not available: on port \d+, com\.example\.shop is a build without the Lynkeus native module .*\(`lynkeus setup --platform ios --rebuild`\)\nno target could run the cases$/,
  );
  // A plain run on it stops before its first case, saying the same.
  const plain = await withDevices(1, 0, () => execute(['case', 'run', '--once'], p.base));
  assert.notEqual(plain.code, 0);
  assert.match(`${plain.text ?? ''}${plain.error ?? ''}`, /com\.example\.shop is a build without the Lynkeus native module .*\. No case was run/);
});

test('a failure says the reasons its screen does not, and one cause under many cases once', async () => {
  const gate = '417 GET /me refused the app as too old (an "update required" gate), and FastSim guessed the values the app may send as its version';
  const failed = (id: string) =>
    ({
      ...passed(id),
      result: 'failed',
      steps: [{ step: 'app.wait Home', status: 'failed', ms: 1, error: 'Timed out' }],
      evidence: { why: `  • ${gate}\n  • Home is not on screen` },
    }) as ReturnType<typeof passed>;
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const some of [['a'], ids]) {
    const outcome = await runOnTargets(ctxIn(tmp('lynkeus-on-gate-'), { on: 'fastsim:ios' }), {
      targets: ['fastsim:ios'],
      cases: some.map((id) => ({ id, file: `/cases/${id}.md` })),
      plan: async () => host(),
      run: async () => ({ code: 1, reports: some.map(failed) }),
      detail: () => '',
      verbose: false,
      brief: true,
    });
    assert.equal(outcome.text?.split(`⚠ ${gate}`).length, 2, outcome.text);
    assert.doesNotMatch(outcome.text ?? '', /Home is not on screen/);
  }
});

test('a brief failure says that a WebSocket push may have undone a mocked answer', async () => {
  const pushed = 'the WebSocket /cable brought the app 1 message naming campaigns, whose route this case mocks: a push may have undone the mocked answer';
  const outcome = await runOnTargets(ctxIn(tmp('lynkeus-on-pushed-'), { on: 'fastsim:ios' }), {
    targets: ['fastsim:ios'],
    cases: [{ id: 'a', file: '/cases/a.md' }],
    plan: async () => host(),
    run: async () => ({
      code: 1,
      reports: [
        {
          ...passed('a'),
          result: 'failed',
          steps: [{ step: 'app.wait #plain-card', status: 'failed', ms: 1, error: 'Timed out' }],
          evidence: { why: `  • #plain-card is not on screen\n  • ${pushed}` },
        } as ReturnType<typeof passed>,
      ],
    }),
    detail: () => '',
    verbose: false,
    brief: true,
  });
  assert.ok((outcome.text ?? '').split('\n').includes(`    ⚠ ${pushed}`), outcome.text);
  assert.doesNotMatch(outcome.text ?? '', /#plain-card is not on screen/);
});

test('--on targets runs each case on its declared targets only; a declared target missing here leaves the check incomplete', async () => {
  const root = tmp('lynkeus-on-declared-');
  const ctx = ctxIn(root, { on: 'targets' });
  const planned: TargetName[] = [];
  const given: Record<string, string[]> = {};
  const outcome = await runOnTargets(ctx, {
    targets: ['ios', 'fastsim:ios', 'fastsim:android', 'headless'],
    cases: [
      { id: 'a', file: '/cases/a.md', targets: ['fastsim:ios', 'headless'] },
      { id: 'b', file: '/cases/b.md', targets: ['fastsim:ios', 'fastsim:android'] },
    ],
    declared: true,
    plan: async (t) => {
      planned.push(t);
      return t === 'fastsim:android' ? { unavailable: 'not installed' } : host();
    },
    run: async (sub, t) => {
      given[t] = sub.args;
      const ids = t === 'headless' ? ['a'] : ['a', 'b'];
      return { code: 0, reports: ids.map((id) => passed(id)) };
    },
    detail: () => '',
    verbose: false,
  });
  // No case asks for ios: it is not even planned.
  assert.deepEqual(planned.sort(), ['fastsim:android', 'fastsim:ios', 'headless']);
  // A target every case takes keeps the caller's files; one only some take gets theirs.
  assert.deepEqual(given, { 'fastsim:ios': [], headless: ['/cases/a.md'] });
  assert.equal(outcome.code, 1);
  assert.equal(
    outcome.text,
    [
      '✅ fastsim:ios  a',
      '✅ headless     a',
      '✅ fastsim:ios  b',
      '✖ fastsim:android not available: not installed',
      'fastsim:ios 2/2 passed · headless 1/1 passed · fastsim:android not available',
      '⚠ check incomplete: fastsim:android (1 case(s)) declared but not available here, so not checked there; run on a machine that has it, or change the declared targets',
    ].join('\n'),
  );
});

test('case run --on targets takes cases.targets, a case may override them, and none declared asks for them', async () => {
  const kits = tmp('lynkeus-on-nokits-');
  const before = process.env.LYNKEUS_FASTSIM_DIR;
  process.env.LYNKEUS_FASTSIM_DIR = kits;
  try {
    const bare = simulatorProject({ native: true, commands: [], platform: 'ios' });
    const none = await execute(['case', 'run', '--on', 'targets'], bare.base);
    assert.equal(none.code, 2);
    assert.match(none.text ?? '', /^--on targets: the project declares no targets \(cases\.targets in lynkeus\.config\.json\)\. Ask the person/);

    const p = simulatorProject({ native: true, commands: [], platform: 'ios' });
    p.base.config.cases = { dir: 'cases', targets: ['simulator', 'fastsim:ios'] };
    fs.writeFileSync(path.join(p.root, 'cases', 'two.md'), '---\nid: two\ntargets: [simulator]\n---\nsteps:\n  - app.wait: "#go"\n');
    const outcome = await withDevices(1, 0, () => execute(['case', 'run', '--on', 'targets', '--once'], p.base));
    const lines = (outcome.text ?? '').split('\n');
    assert.deepEqual(lines.slice(0, 2), ['✅ simulator  one', '✅ simulator  two']);
    // The FastSim folder it looked in, and the variable that moved it, are named: a shell and an MCP server may read different ones.
    assert.match(
      lines[2] ?? '',
      /^✖ fastsim:ios not available: not installed in \S+ \(from LYNKEUS_FASTSIM_DIR\): `lynkeus fastsim install --platform ios` \(when your organization has Lynkeus FastSim enabled\)$/,
    );
    assert.equal(lines[3], 'simulator 2/2 passed · fastsim:ios not available');
    assert.match(lines.at(-1) ?? '', /^⚠ check incomplete: fastsim:ios \(1 case\(s\)\) declared but not available here/);
    assert.equal(outcome.code, 1);

    // Asked for by one case only, a target this machine lacks is said and does not fail the project's check.
    p.base.config.cases = { dir: 'cases', targets: ['simulator'] };
    fs.writeFileSync(path.join(p.root, 'cases', 'three.md'), '---\nid: three\ntargets: [fastsim:ios]\n---\nsteps:\n  - app.wait: "#go"\n');
    const own = await withDevices(1, 0, () => execute(['case', 'run', '--on', 'targets', '--once'], p.base));
    assert.match(own.text ?? '', /⚠ not checked here: three, whose own targets \(fastsim:ios\) this machine does not have/);
    assert.doesNotMatch(own.text ?? '', /check incomplete/);
    assert.equal(own.code ?? 0, 0, own.text);

    // brief leaves out what passed, never a case that passes in spite of its mark: it fails the run.
    fs.writeFileSync(path.join(p.root, 'cases', 'two.md'), '---\nid: two\nknownBug: { reason: gone, fails: "#go" }\n---\nsteps:\n  - app.wait: "#go"\n');
    const fixed = await withDevices(1, 0, () => execute(['case', 'run', '--on', 'targets', '--once', '--brief'], p.base));
    assert.match(fixed.text ?? '', /❌ simulator {2}two — passes now, but is marked as a known bug \(gone\)/);
    assert.equal(fixed.code, 1);

    p.base.config.cases = { dir: 'cases', targets: ['simulator', 'web'] };
    const wrong = await execute(['case', 'run', '--on', 'targets'], p.base);
    assert.equal(wrong.code, 2);
    assert.match(wrong.text ?? '', /^cases\.targets in lynkeus\.config\.json: web is not a target/);
  } finally {
    if (before === undefined) delete process.env.LYNKEUS_FASTSIM_DIR;
    else process.env.LYNKEUS_FASTSIM_DIR = before;
  }
});

test('--on refuses the flags that pick one place to run, and names that are not targets', async () => {
  const p = simulatorProject(null);
  const clash = await execute(['case', 'run', '--on', 'all', '--host'], p.base);
  assert.equal(clash.code, 2);
  assert.equal(clash.text, "--on starts each target's hosts itself: leave out --host");
  const few = await execute(['case', 'run', '--on', 'fastsim:ios,fastsim:android', '--jobs', '2', '--ports', '8301,8302'], p.base);
  assert.equal(few.code, 2);
  assert.match(few.text ?? '', /^--ports 8301,8302: this run needs 4 different port\(s\), one per job \(2\) on each of fastsim:ios, fastsim:android\./);
  const unknown = await execute(['case', 'run', '--on', 'web'], p.base);
  assert.equal(unknown.code, 2);
  assert.match(unknown.text ?? '', /^--on web: not a target/);
});

test('--on ios,android runs on the iOS Simulator and the Android emulator, each app on its own connection', async () => {
  const ios = simulatorProject({ native: true, commands: [], platform: 'ios' });
  const android = simulatorProject({ native: true, commands: [], platform: 'android' });
  const apps = [await ios.base.device(), await android.base.device()];
  const stopped: string[] = [];
  const base: Base = {
    ...ios.base,
    device: async () => {
      throw new Error('the run asked the caller for its app');
    },
    forApp: (accepts, share) => {
      const app = apps.find((d) => d.server.hello && accepts(d.server.hello))!;
      return {
        base: { ...ios.base, device: async () => app, shares: share },
        stop: async () => {
          stopped.push(String(app.server.hello?.platform));
        },
      };
    },
  };
  const outcome = await withDevices(1, 1, () => execute(['case', 'run', '--on', 'ios,android', '--once'], base));
  const lines = (outcome.text ?? '').split('\n');
  assert.deepEqual(lines, ['✅ ios      one', '✅ android  one', 'ios 1/1 passed · android 1/1 passed']);
  assert.equal(outcome.code, 0);
  assert.deepEqual(stopped.sort(), ['android', 'ios']);
  // Side by side, each keeps a ledger of its own.
  assert.ok(fs.existsSync(path.join(ios.root, '.lynkeus', 'flakes.ios.json')));
  assert.ok(fs.existsSync(path.join(ios.root, '.lynkeus', 'flakes.android.json')));
});

test('a platform with no Simulator or emulator up is said at once, and its connection is let go', async () => {
  const p = simulatorProject({ native: true, commands: [], platform: 'ios' });
  let opened = 0;
  const base: Base = {
    ...p.base,
    forApp: () => {
      opened++;
      return { base: p.base, stop: async () => undefined };
    },
  };
  const outcome = await withDevices(1, 0, () => execute(['case', 'run', '--on', 'ios,android', '--once'], base));
  const lines = (outcome.text ?? '').split('\n');
  assert.equal(lines[0], '✅ ios  one');
  assert.equal(lines[1], '○ android not available: no Android emulator or phone is up (adb devices lists none)');
  assert.equal(opened, 1);
});

test('skippedOn says why a case with its own targets does not run on another', () => {
  assert.equal(skippedOn({ targets: ['ios', 'android'] }, 'headless'), 'skipped on headless: its targets are ios, android');
  assert.equal(skippedOn({ targets: ['ios', 'android'] }, 'ios'), undefined);
  assert.equal(skippedOn({}, 'headless'), undefined);
});

test("a case its own targets leave out of a target is counted apart from that target's count, and handed to its run", async () => {
  const root = tmp('lynkeus-on-skip-');
  const handed: Record<string, Ctx['skippedHere']> = {};
  const outcome = await runOnTargets(ctxIn(root, { on: 'fastsim:android,headless' }), {
    targets: ['fastsim:android', 'headless'],
    cases: [{ id: 'login' }, { id: 'biometrics', targets: ['headless'] }],
    plan: async () => host(1),
    run: async (sub, t) => {
      handed[t] = sub.skippedHere;
      return { code: 0, reports: t === 'headless' ? [passed('login'), passed('biometrics')] : [passed('login')], notes: [] };
    },
    detail: () => '',
    verbose: false,
    progressFile: path.join(root, '.lynkeus', 'last-run.progress.ndjson'),
  });
  assert.match(outcome.text ?? '', /skipped on fastsim:android: biometrics, its targets are headless/);
  assert.match(outcome.text ?? '', /fastsim:android 1\/1 passed, 1 skipped \(not among their targets, out of the count\) · headless 2\/2 passed$/);
  assert.deepEqual(handed['fastsim:android'], [{ id: 'biometrics', why: 'its targets are headless' }]);
  assert.deepEqual(handed.headless, []);
});

test('brief leaves out the cases that passed and cuts notes to a line; the counts and failures stay', async () => {
  const { outcome } = await onTargets({
    plans: { simulator: { flags: { jobs: 1 }, jobs: 1, label: 'ios' }, headless: host() },
    results: {
      simulator: { code: 1, reports: [passed('login'), failed('cart'), passed('tabs', { retried: true })], notes: [] },
      headless: {
        code: 0,
        reports: [passed('login'), passed('cart'), passed('tabs')],
        notes: ['native values the headless host did not answer:\n  Foo.bar\n  Foo.baz'],
      },
    },
    cases: ['login', 'cart', 'tabs'],
    brief: true,
  });
  const text = outcome.text ?? '';
  assert.doesNotMatch(text, /✅ \S+\s+login/);
  assert.match(text, /❌ ios\s+cart — step 2\/3/);
  assert.match(text, /✅ ios\s+tabs {2}⚠ passed on retry/);
  assert.match(text, /headless: native values the headless host did not answer:$/m);
  assert.doesNotMatch(text, /Foo\.bar/);
  assert.match(text, /ios 2\/3 passed \(1 on the 2nd attempt\) · headless 3\/3 passed/);
});

test('the native values notice two targets give word for word is said once for both', async () => {
  const note = 'native values Lynkeus FastSim could not answer (1): A.b; verbose says what each read as and how to answer it';
  const { outcome } = await onTargets({
    plans: { simulator: { flags: { jobs: 1 }, jobs: 1, label: 'ios' }, headless: host() },
    results: { simulator: { code: 0, reports: [passed('login')], notes: [note] }, headless: { code: 0, reports: [passed('login')], notes: [note] } },
  });
  const text = outcome.text ?? '';
  assert.equal(text.split(note).length, 2);
  assert.match(text, /^ios, headless: native values/m);
});

test('a long warning every target gives is said once, and in brief cut to its first clause', async () => {
  const note = `⚠ this app depends on some-blob-lib, a native HTTP client: ${'requests it sends leave from native code; '.repeat(6)}`.trim();
  const results = { simulator: { code: 0, reports: [passed('login')], notes: [note] }, headless: { code: 0, reports: [passed('login')], notes: [note] } };
  const plans = { simulator: { flags: { jobs: 1 }, jobs: 1, label: 'ios' }, headless: host() };
  const full = (await onTargets({ plans, results })).outcome.text ?? '';
  assert.equal(full.split(note).length, 2);
  const brief = (await onTargets({ plans, results, brief: true })).outcome.text ?? '';
  assert.match(brief, /^ios, headless: ⚠ this app depends on some-blob-lib, a native HTTP client … \(in full without brief\)$/m);
  assert.equal(brief.split('some-blob-lib').length, 2);
});

test('an app alive on the Simulator but not attached is launched again before ios is called unavailable', async () => {
  const p = simulatorProject({ native: true, commands: [], platform: 'ios' });
  const app = await p.base.device();
  let relaunched = 0;
  const base: Base = {
    ...p.base,
    config: { ...p.base.config, app: 'com.shop' },
    forApp: (() => ({
      base: { ...p.base, device: async () => (relaunched ? app : Promise.reject(new Error('No app attached'))) },
      stop: async () => undefined,
    })) as never,
  };
  const outcome = await withDevices(1, 0, () => {
    deviceProbes.runs = async () => true;
    deviceProbes.relaunch = async () => {
      relaunched += 1;
    };
    return execute(['case', 'run', '--on', 'ios', '--once'], base);
  });
  assert.equal(relaunched, 1);
  assert.match(outcome.text ?? '', /✅ ios\s+one/);
});

test('a stuck app is launched again only on the device the project asked for, never on another booted Simulator', async () => {
  const p = simulatorProject({ native: true, commands: [], platform: 'ios' });
  const relaunched: string[] = [];
  const base: Base = {
    ...p.base,
    config: { ...p.base.config, app: 'com.shop', device: 'ios-1' },
    forApp: (() => ({ base: { ...p.base, device: async () => Promise.reject(new Error('No app attached')) }, stop: async () => undefined })) as never,
  };
  await withDevices(2, 0, () => {
    deviceProbes.runs = async () => true;
    deviceProbes.relaunch = async (device) => {
      relaunched.push(device.id);
    };
    return execute(['case', 'run', '--on', 'ios', '--once'], base);
  });
  assert.deepEqual(relaunched, ['ios-1']);
  const one = { platform: 'ios', type: 'simulator', connected: true } as const;
  const sims = [
    { ...one, id: 'A', name: 'iPhone 17 Pro' },
    { ...one, id: 'B', name: 'QA iPhone 17 Pro' },
  ];
  assert.deepEqual(
    relaunchCandidates(sims, 'ios', 'iPhone 17 Pro').map((d) => d.id),
    ['A'],
  );
  assert.deepEqual(
    relaunchCandidates(sims, 'ios', 'B').map((d) => d.id),
    ['B'],
  );
  assert.deepEqual(
    relaunchCandidates(sims, 'ios', 'Pixel').map((d) => d.id),
    [],
  );
  assert.deepEqual(
    relaunchCandidates(sims, 'ios').map((d) => d.id),
    ['A', 'B'],
  );
});

test('FastSim targets run together keep the app’s storage apart, each case in its own file, gone when it ends', { timeout: 30_000 }, async () => {
  const root = tmp('lynkeus-on-storage-');
  const kits = tmp('lynkeus-on-storage-kits-');
  const said = path.join(kits, 'said.txt');
  // iOS signs in at once and holds on; Android looks a moment later for what a sign-in left, as an app restoring it would.
  const host = (platform: string, script: string) =>
    fs.writeFileSync(path.join(kit(kits, platform), 'bin', 'fastsim-run'), `#!/bin/sh\n${script}\nexit 3\n`, { mode: 0o755 });
  host('ios', `echo "ios $FASTSIM_STORAGE" >> "${said}"; echo signed-in > "$FASTSIM_STORAGE"; sleep 1`);
  host('android', `sleep 0.4; [ -s "$FASTSIM_STORAGE" ] && echo "android found a sign-in" >> "${said}"; echo "android $FASTSIM_STORAGE" >> "${said}"`);
  const future = Date.now() / 1000 + 60;
  bundle(root, 'fastsim-ios', 'ios', future);
  bundle(root, 'fastsim-android', 'android', future);
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'signed-out.md'), '---\nid: signed-out\n---\nsteps:\n  - app.see: { route: Login }\n');
  const before = process.env.LYNKEUS_FASTSIM_DIR;
  process.env.LYNKEUS_FASTSIM_DIR = kits;
  try {
    await execute(['case', 'run', '--on', 'fastsim:ios,fastsim:android', '--once', '--host-timeout', '3000'], {
      ...ctxIn(root),
      config: { cases: { dir: 'cases' } },
      // No app ever dials in: the hosts here only show what they were given.
      forPort: (() => ({ base: { ...ctxIn(root), device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined })) as never,
    });
  } finally {
    if (before === undefined) delete process.env.LYNKEUS_FASTSIM_DIR;
    else process.env.LYNKEUS_FASTSIM_DIR = before;
  }
  const lines = fs.readFileSync(said, 'utf8').trim().split('\n');
  assert.ok(!lines.includes('android found a sign-in'), lines.join('\n'));
  const files = lines.map((l) => l.split(' ')[1]!);
  assert.equal(files.length, 2, lines.join('\n'));
  assert.notEqual(files[0], files[1]);
  for (const file of files) assert.ok(!fs.existsSync(path.dirname(file)), `${file} is left behind`);
});

test('an exclusive case runs alone across targets: FastSim iOS and Android never run it at once', { timeout: 30_000 }, async () => {
  const root = tmp('lynkeus-on-exclusive-');
  const kits = tmp('lynkeus-on-exclusive-kits-');
  const said = path.join(kits, 'said.txt');
  for (const platform of ['ios', 'android'])
    fs.writeFileSync(
      path.join(kit(kits, platform), 'bin', 'fastsim-run'),
      `#!/bin/sh\necho "${platform} in" >> "${said}"; sleep 0.6; echo "${platform} out" >> "${said}"\nexit 3\n`,
      {
        mode: 0o755,
      },
    );
  const future = Date.now() / 1000 + 60;
  bundle(root, 'fastsim-ios', 'ios', future);
  bundle(root, 'fastsim-android', 'android', future);
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'flag.md'), '---\nid: flag\nexclusive: true\n---\nsteps:\n  - app.see: { route: Login }\n');
  const before = process.env.LYNKEUS_FASTSIM_DIR;
  process.env.LYNKEUS_FASTSIM_DIR = kits;
  try {
    await execute(['case', 'run', '--on', 'fastsim:ios,fastsim:android', '--once', '--host-timeout', '3000'], {
      ...ctxIn(root),
      config: { cases: { dir: 'cases' } },
      forPort: (() => ({ base: { ...ctxIn(root), device: async () => Promise.reject(new Error('no app')) }, stop: async () => undefined })) as never,
    });
  } finally {
    if (before === undefined) delete process.env.LYNKEUS_FASTSIM_DIR;
    else process.env.LYNKEUS_FASTSIM_DIR = before;
  }
  const lines = fs.readFileSync(said, 'utf8').trim().split('\n');
  assert.equal(lines.length, 4, lines.join('\n'));
  const first = lines[0]!.split(' ')[0];
  assert.deepEqual(lines.slice(0, 2), [`${first} in`, `${first} out`], lines.join('\n'));
});

test('a case that passed on its retry says how its first try failed, and that it began in another state when it did', () => {
  const first: SuiteReport = {
    ...failed('article-list'),
    steps: [
      { step: 'app.see: { route: Login }', status: 'failed', ms: 5, route: 'Welcome', error: 'on Welcome, not Login' },
      { step: 'app.press: "#go"', status: 'skipped', ms: 0 },
    ],
  };
  const again: SuiteReport = passed('article-list', { steps: [{ step: 'app.see: { route: Login }', status: 'passed', ms: 5, route: 'Login' }] });
  const note = retryNote(first, again);
  assert.equal(
    note,
    'the first try failed at step 1 app.see: { route: Login }: on Welcome, not Login; it was on Welcome there and the retry on Login: it began in another state, so something carried over into it (app storage, backend data, a host another run shared)',
  );
  assert.equal(caseLine({ ...again, retried: true, firstTry: note }, 'fastsim:ios'), `✅ fastsim:ios  article-list  ⚠ passed on retry (${note})`);
  assert.equal(retryNote(failed('x'), passed('x')), 'the first try failed at step 2 app.see: "#welcome": no element matches #welcome');
});

test('cases grouped as failing alike name each screen they failed on, not the first one for all', async () => {
  const plans = { headless: host() };
  const on = (id: string, screen: string): SuiteReport => ({
    ...failed(id, 'Timed out waiting for {"testId":"done"}'),
    evidence: { screen: `${screen}\nbutton #x` },
  });
  const results = { headless: { code: 1, reports: [on('a', 'Home.Main'), on('b', 'Home.Main'), on('c', 'Card.Main'), on('d', 'Home.Main')] } };
  const text = (await onTargets({ plans, results, cases: ['a', 'b', 'c', 'd'], brief: true })).outcome.text ?? '';
  assert.match(text, /^ {4}screen: Home\.Main \(a, b, d\)$/m);
  assert.match(text, /^ {4}screen: Card\.Main \(c\)$/m);
  const same = { headless: { code: 1, reports: ['a', 'b', 'c'].map((id) => on(id, 'Home.Main')) } };
  assert.match((await onTargets({ plans, results: same, cases: ['a', 'b', 'c'] })).outcome.text ?? '', /^ {4}screen: Home\.Main$/m);
});

test('a device condition that held on no target of a run with a host of its platform is said once, with what to write', () => {
  const ran: Parameters<typeof skippedEverywhere>[0] = [
    {
      label: 'fastsim:ios',
      reports: [
        { id: 'card', onSkipped: { ios: 2, android: 1 } },
        { id: 'pay', onSkipped: { ios: 1 }, onHeld: ['fastsim'] },
      ],
    },
    { label: 'fastsim:android', reports: [{ id: 'card', onSkipped: { ios: 2 }, onHeld: ['android'] }] },
  ];
  assert.deepEqual(skippedEverywhere(ran), [
    '⚠ on: ios held on no target of this run (fastsim:ios, fastsim:android), so its 5 steps in card, pay never ran: ios means a Simulator, emulator or phone. Write on: platform:ios for any iOS target, or fastsim:ios for FastSim alone',
  ]);
  // On a device run the same block is meant to be skipped on the other platform: nothing to say.
  assert.deepEqual(skippedEverywhere([{ label: 'ios', reports: [{ id: 'card', onSkipped: { android: 2 } }] }]), []);
});

test('brief says each app.dump in one line and where its screen was written; without brief the dump prints in full', async () => {
  const plans = { simulator: { flags: {}, jobs: 1 } };
  const dumps = [
    { step: 5, of: 16, screen: 'Deposit.Intro\n  button #start-button "Start"', requests: ['200 GET http://localhost:3000/api/banner'] },
    { step: 8, of: 16, screen: 'Deposit.Amount\n  button #continue-button "Continue"' },
  ];
  const results = { simulator: { code: 0, reports: [passed('probe-deposit', { dumps })] } };
  const root = tmp('lynkeus-dumps-');
  const dir = path.join(root, '.lynkeus', 'dumps');
  const brief = (await onTargets({ plans, results, brief: true, cases: ['probe-deposit'], dumpsDir: dir }, root)).outcome.text ?? '';
  assert.doesNotMatch(brief, /#start-button|#continue-button|api\/banner/);
  const file = path.join(dir, 'probe-deposit.simulator.txt');
  assert.match(
    brief,
    new RegExp(
      `✅ simulator {2}probe-deposit\n {4}📋 2 app.dump at steps 5, 8/16: left out by brief, the screen is in ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n`,
    ),
  );
  const kept = fs.readFileSync(file, 'utf8');
  assert.match(kept, /📋 app\.dump at step 5\/16:\n {2}Deposit\.Intro\n {4}button #start-button "Start"\n {2}requests:\n {4}200 GET/);
  assert.match(kept, /📋 app\.dump at step 8\/16:/);
  const full = (await onTargets({ plans, results, cases: ['probe-deposit'], dumpsDir: dir })).outcome.text ?? '';
  assert.ok(full.includes(`📋 app.dump at step 5/16 (kept in ${file}):\n      Deposit.Intro`), full);
  assert.ok(full.includes(`· each app.dump listing is kept whole in ${dir}`), full);
  assert.doesNotMatch(brief, /is kept whole in/);
});
