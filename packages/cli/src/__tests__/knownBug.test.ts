import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { RunCase } from 'lynkeus-protocol';

import { parseCase } from '../cases/format.js';
import { knownBugOf, outcomeOf } from '../cases/knownBug.js';
import { caseLine, type SuiteReport } from '../cases/onTargets.js';
import { readEvents, RunState } from '../cases/progress.js';
import { shapeProblems, type StepReport } from '../cases/runner.js';
import { caseCommands } from '../commands/cases.js';
import { summaryOf } from '../commands/ci.js';
import { commentOf } from '../commands/ciComment.js';
import { driveCommands } from '../commands/drive.js';
import { renderRunReport } from '../commands/localReport.js';
import type { Device } from '../device/driver.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';

register([...driveCommands, ...caseCommands]);

const REASON = 'the total leaves out the fee, #123';

/** An app on Home that shows "Total $10", and the cases given, by file name. */
const project = (cases: Record<string, string>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-known-bug-'));
  fs.mkdirSync(path.join(root, 'cases'));
  for (const [name, text] of Object.entries(cases)) fs.writeFileSync(path.join(root, 'cases', `${name}.md`), text);
  const total = { i: 0, kind: 'text', text: 'Total $10', enabled: true, depth: 0, frame: { x: 0, y: 0, w: 100, h: 20 } };
  const device = {
    server: { connected: true, hello: null, call: async () => null },
    screen: async () => ({ route: 'Home', path: ['Home'], commit: 1, busy: false, window: { w: 390, h: 844 }, costMs: 1, elements: [total] }),
    trace: async () => ({ last: 0, events: [] }),
    requests: async () => ({ inFlight: 0, requests: [] }),
    waitFor: async () => {
      throw new Error('Timed out');
    },
    idle: async () => ({ idle: true }),
    command: async () => ({}),
  } as unknown as Device;
  const base: Base = {
    root,
    config: { port: 40_000 + Math.floor(Math.random() * 10_000), cases: { dir: 'cases' } },
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  return { root, base };
};

const kase = (id: string, sees: string, mark = `knownBug: { reason: "${REASON}", fails: "Total $12" }\n`) =>
  `---\nid: ${id}\n${mark}---\nsteps:\n  - app.see: { text: "${sees}", timeoutMs: 50 }\n`;

test('a case marked as a known bug that fails is told apart, once, and does not fail the run', async () => {
  const { root, base } = project({ fee: kase('fee', 'Total $12'), home: kase('home', 'Total $10', '') });
  const out = path.join(root, 'out');
  const run = await execute(['case', 'run', '--out', out], base);
  assert.equal(run.code ?? 0, 0, run.text);
  assert.match(run.text ?? '', /🐞 fee — known bug: the total leaves out the fee, #123 \(failed at step 1\/1 app\.see .*: not on screen: "Total \$12"/);
  assert.match(run.text ?? '', /1\/2 passed, 1 known bug/);
  const lines = fs
    .readFileSync(path.join(out, 'cases.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as RunCase);
  assert.equal(lines.filter((l) => l.id === 'fee').length, 1, 'a known bug is not tried twice');
  assert.deepEqual([lines.find((l) => l.id === 'fee')?.result, lines.find((l) => l.id === 'fee')?.knownBug], ['failed', REASON]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')).totals, {
    cases: 2,
    passed: 1,
    failed: 0,
    unsupported: 0,
    retried: 0,
    knownBugs: 1,
  });
  const state = new RunState();
  for (const e of readEvents(path.join(out, 'progress.ndjson'))) state.apply(e);
  const { passed, failed, knownBugs, failures } = state.status();
  assert.deepEqual({ passed, failed, knownBugs, failures }, { passed: 1, failed: 0, knownBugs: 1, failures: [] });
  assert.match(fs.readFileSync(path.join(out, 'report.html'), 'utf8'), /known bugs 1<[\s\S]*Known bug: the total leaves out the fee, #123/);
});

test('a case marked as a known bug that passes fails the run and says to remove the mark', async () => {
  const { root, base } = project({ fee: kase('fee', 'Total $10') });
  const out = path.join(root, 'out');
  const run = await execute(['case', 'run', '--out', out], base);
  assert.equal(run.code, 1);
  assert.match(
    run.text ?? '',
    /❌ fee — passes now, but is marked as a known bug \(the total leaves out the fee, #123\): remove knownBug from its frontmatter/,
  );
  const { totals } = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'));
  assert.deepEqual([totals.passed, totals.failed, totals.knownBugs], [0, 1, undefined]);
});

test('a knownBug that gives no reason is refused before anything runs, and in a dry run', async () => {
  for (const mark of ['knownBug: true\n', 'knownBug: "  "\n', 'knownBug:\n', 'knownBug: { reason: x, step: 3 }\n']) {
    const { base } = project({ fee: kase('fee', 'Total $10', mark) });
    for (const flags of [[], ['--dry-run']]) {
      const run = await execute(['case', 'run', ...flags], base);
      assert.equal(run.code, 2, `${mark} ${flags}: ${run.text}`);
      assert.match(run.text ?? '', /cases\/fee\.md.*knownBug is why the case fails, in words, and the step or error it fails with/);
    }
  }
  assert.deepEqual(shapeProblems(parseCase(kase('fee', 'x'), 'fee.md'), {}), []);
  const { base } = project({ fee: kase('fee', 'Total $10') });
  const dry = await execute(['case', 'run', '--dry-run'], base);
  assert.equal(dry.code ?? 0, 0, dry.text);
  assert.doesNotMatch(dry.text ?? '', /passes now/);
});

test('a failure of the setup, the host or the fixtures command is not the known bug', () => {
  const c = parseCase(
    `---\nid: fee\nknownBug: { reason: "${REASON}", fails: 'on screen: "x"' }\n---\nsetup:\n  - create_user\nsteps:\n  - app.see: x\n`,
    'fee.md',
  );
  const step = (status: StepReport['status'], error?: string): StepReport => ({ step: 's', status, ms: 1, ...(error ? { error } : {}) });
  const failed = (steps: StepReport[], diagnosis?: string[]) => knownBugOf(c, { result: 'failed', steps, ...(diagnosis ? { diagnosis } : {}) });
  assert.deepEqual(failed([step('passed'), step('failed', 'not on screen: "x"')]), { is: 'known', reason: REASON });
  assert.equal(failed([step('failed', 'no such user'), step('skipped')]), undefined);
  assert.equal(failed([step('passed'), step('failed', 'the fixtures command ended (exit 1)')]), undefined);
  assert.equal(failed([step('passed'), step('failed', 'No app attached on port 8099')]), undefined);
  assert.equal(failed([step('passed'), step('failed', 'x')], ['during this case the host exited with code 1']), undefined);
  assert.equal(knownBugOf(c, { result: 'unsupported', steps: [] }), undefined);
  assert.equal(outcomeOf({ result: 'failed' }), 'failed');
});

test('a marked case that fails elsewhere, or does not say where it fails, fails the run and says why', async () => {
  const { root, base } = project({
    moved: kase('moved', 'Total $11'),
    vague: kase('vague', 'Total $12', `knownBug: "${REASON}"\n`),
  });
  const run = await execute(['case', 'run', '--once', '--out', path.join(root, 'out')], base);
  assert.equal(run.code, 1, run.text);
  assert.match(run.text ?? '', /❌ moved[\s\S]*not its known bug \(the total leaves out the fee, #123\), which fails at "Total \$12": this is another failure/);
  assert.match(run.text ?? '', /❌ vague[\s\S]*write knownBug: \{ reason: "the total leaves out the fee, #123", fails: "app\.see .*Total \$12/);
  assert.match(run.text ?? '', /0\/2 passed/);
});

test('a setting of cases written in a case is refused, as nothing there reads it', async () => {
  const { base } = project({ fee: kase('fee', 'Total $10', 'nativeMocks: { "Sdk.version": { "result": "1" } }\n') });
  for (const flags of [[], ['--dry-run']]) {
    const run = await execute(['case', 'run', ...flags], base);
    assert.equal(run.code, 2, run.text);
    assert.match(run.text ?? '', /cases\/fee\.md(:| \(fee\)) nativeMocks in a case's frontmatter does nothing.*cases\.nativeMocks in lynkeus\.config\.json/);
  }
});

const line = (id: string, result: RunCase['result'], knownBug?: string): RunCase => ({
  id,
  file: `cases/${id}.md`,
  attempt: 1,
  result,
  startedAt: '2026-12-26T10:00:00Z',
  ms: 100,
  ...(knownBug ? { knownBug } : {}),
  steps: [{ step: 'app.see x', status: result === 'failed' ? 'failed' : 'passed', ms: 1, ...(result === 'failed' ? { error: 'not on screen: "x"' } : {}) }],
});

test('the CI summary, the pull request comment, the report and a target line tell known bugs apart', () => {
  const lane = (...cases: RunCase[]) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-known-bug-ci-'));
    fs.writeFileSync(path.join(dir, 'cases.jsonl'), `${cases.map((c) => JSON.stringify(c)).join('\n')}\n`);
    return { dir };
  };
  const still = [line('home', 'passed'), line('fee', 'failed', REASON)];
  const green = commentOf({ lanes: [lane(...still)] });
  assert.match(green, /### ✅ 1 case passes/);
  assert.match(green, /\*\*Known bugs, still there\*\* \(they do not fail this check\)\n\n- `fee`: the total leaves out the fee, #123/);
  const summary = summaryOf(still, undefined, 'all');
  assert.match(summary, /1\/2 cases passed, 1 known bug\n/);
  assert.match(summary, /\| `fee` \| the total leaves out the fee, #123 \|/);
  assert.doesNotMatch(summary, /Failed/);

  const gone = [line('home', 'passed'), line('fee', 'passed', REASON)];
  const red = commentOf({ lanes: [lane(...gone)] });
  assert.match(red, /### ❌ 1 case marked as a known bug passes now/);
  assert.match(red, /remove `knownBug` from their frontmatter/);
  assert.match(summaryOf(gone, undefined, 'all'), /1\/2 cases passed, 1 failed\n[\s\S]*\| `fee` \| passes now, but is marked/);
  const html = renderRunReport('.', { manifest: { schema: 1, startedAt: '2026-12-26T10:00:00Z' } as never, cases: gone });
  assert.match(html, /data-result="failed">\n<h2><span class="badge failed">passes now<\/span>/);

  const report = (c: RunCase): SuiteReport => ({
    id: c.id,
    file: c.file,
    result: c.result,
    ms: c.ms,
    steps: c.steps as StepReport[],
    ...(c.knownBug ? { knownBug: c.knownBug } : {}),
  });
  assert.equal(caseLine(report(still[1]!), 'ios'), '🐞 ios  fee — known bug (the total leaves out the fee, #123): step 1/1 app.see x: not on screen: "x"');
  assert.match(caseLine(report(gone[1]!), 'ios'), /^❌ ios {2}fee — passes now, but is marked as a known bug/);
});
