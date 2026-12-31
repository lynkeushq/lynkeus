import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { RUN_SCHEMA, type RunCase, type RunManifest } from 'lynkeus-protocol';

import { parseCase } from '../format.js';
import { porcelainFiles, toRunCase, RunFile, webOf } from '../runfile.js';
import type { CaseReport } from '../runner.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-run-'));
const c = parseCase(
  [
    '---',
    'id: pay',
    'title: Paying a friend',
    'description: The money leaves one wallet and reaches the other.',
    '---',
    'setup:',
    '  - create_user: { as: a }',
    'steps:',
    '  - app.press: "#send"',
    '  - app.see: Sent',
    '',
  ].join('\n'),
  path.join(root, 'cases', 'pay.md'),
);
const report = (result: CaseReport['result']): CaseReport => ({
  id: 'pay',
  title: 'Paying a friend',
  file: path.join(root, 'cases', 'pay.md'),
  result,
  ms: 1200,
  steps: [
    { step: 'create_user as: a', status: 'passed', ms: 300 },
    { step: 'app.press #send', status: 'passed', ms: 40 },
    result === 'passed'
      ? { step: 'app.see Sent', status: 'passed', ms: 5 }
      : { step: 'app.see Sent', status: 'failed', ms: 3000, error: 'not on screen: Sent' },
  ],
  events: [{ name: 'Tap - Send', props: { amount: 10 }, step: 2, route: 'Pay.Main' }],
  ...(result === 'failed' ? { evidence: { why: 'the transfer was refused' } } : {}),
});
const lines = (dir: string) =>
  fs
    .readFileSync(path.join(dir, 'cases.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as RunCase);

test('a case becomes a line that says where each step and event belongs', () => {
  const line = toRunCase(c, { report: report('passed'), attempt: 1, startedAt: new Date('2026-01-02T03:04:05Z') }, root);
  assert.equal(line.file, path.join('cases', 'pay.md'));
  assert.equal(line.description, 'The money leaves one wallet and reaches the other.');
  assert.equal(line.startedAt, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(
    line.steps.map((s) => s.section),
    ['setup', 'steps', 'steps'],
  );
  assert.deepEqual(line.steps[1]?.events, [{ origin: 'app', name: 'Tap - Send', props: { amount: 10 }, route: 'Pay.Main' }]);
  assert.equal(line.steps[0]?.events, undefined);
});

test("an event keeps the service the app's list feeds, and one the backend sent says so", () => {
  const r = report('passed');
  r.events = [{ name: 'Tap - Send', step: 2, provider: 'mixpanel' }];
  r.steps[1] = { ...r.steps[1]!, sent: [{ provider: 'mixpanel', name: 'TransferSent', via: 'server' }] };
  const line = toRunCase(c, { report: r, attempt: 1, startedAt: new Date('2026-01-02T03:04:05Z') }, root);
  assert.deepEqual(line.steps[1]?.events, [
    { origin: 'app', provider: 'mixpanel', name: 'Tap - Send' },
    { origin: 'server', provider: 'mixpanel', name: 'TransferSent' },
  ]);
});

test('a run keeps every attempt and counts a case by its last one', () => {
  const dir = path.join(root, 'run');
  const run = new RunFile(dir, root, new Date('2026-01-02T03:00:00Z'));
  const started = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')) as RunManifest;
  assert.deepEqual(started, { schema: RUN_SCHEMA, startedAt: '2026-01-02T03:00:00.000Z' });

  run.add(c, { report: report('failed'), attempt: 1, startedAt: new Date() });
  run.add(c, { report: report('passed'), attempt: 2, startedAt: new Date() });
  run.finish({ platform: 'ios', native: false }, new Date('2026-01-02T03:01:00Z'));

  assert.deepEqual(
    lines(dir).map((l) => [l.attempt, l.result, l.evidence?.why]),
    [
      [1, 'failed', 'the transfer was refused'],
      [2, 'passed', undefined],
    ],
  );
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')) as RunManifest;
  assert.equal(manifest.finishedAt, '2026-01-02T03:01:00.000Z');
  assert.equal(manifest.platform, 'ios');
  assert.equal(manifest.native, false);
  assert.deepEqual(manifest.totals, { cases: 1, passed: 1, failed: 0, unsupported: 0, retried: 1 });
  assert.equal(manifest.skipped, undefined);
});

test('cases a run skipped for their targets are counted apart, in no other total', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-runfile-skip-'));
  const run = new RunFile(dir, dir, new Date('2026-01-02T03:00:00Z'));
  run.add(c, { report: report('passed'), attempt: 1, startedAt: new Date() });
  run.finish({ skipped: [{ id: 'biometrics', why: 'its targets are headless' }] });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')) as RunManifest;
  assert.deepEqual(manifest.totals, { cases: 1, passed: 1, failed: 0, unsupported: 0, retried: 0, skipped: 1 });
  assert.deepEqual(manifest.skipped, [{ id: 'biometrics', why: 'its targets are headless' }]);
});

test('a remote becomes a web address with no credentials in it', () => {
  assert.equal(webOf('git@github.com:acme/app.git'), 'https://github.com/acme/app');
  assert.equal(webOf('https://x-access-token:secret@github.com/acme/app.git'), 'https://github.com/acme/app');
  assert.equal(webOf('ssh://git@gitlab.com/acme/app.git'), 'https://gitlab.com/acme/app');
  assert.equal(webOf('/local/path/app.git'), undefined);
  assert.equal(webOf(undefined), undefined);
});

test('a step carries the numbered section of the case it is in, and a step before any section none', () => {
  const sectioned = parseCase(
    [
      '---',
      'id: pin',
      '---',
      'setup:',
      '  - create_user: { as: a }',
      'steps:',
      '  - app.login: { as: a }',
      '  # 1 A phone sign-in',
      '  - app.press: "#phone"',
      '  # Not a section: a note about the next step.',
      '  - app.see: Code',
      '  # 2b The keypad, wrong twice',
      '  - on: device',
      '    do:',
      '      - app.press: "#numpad-1-button"',
      '      - app.press: "#numpad-2-button"',
      '',
    ].join('\n'),
    path.join(root, 'cases', 'pin.md'),
  );
  const stepsRun: CaseReport['steps'] = [
    'create_user as: a',
    'app.login as: a',
    'app.press #phone',
    'app.see Code',
    'app.press #numpad-1-button',
    'app.press #numpad-2-button',
  ].map((step) => ({ step, status: 'passed', ms: 1 }));
  const line = toRunCase(
    sectioned,
    { report: { id: 'pin', file: path.join(root, 'cases', 'pin.md'), result: 'passed', ms: 6, steps: stepsRun }, attempt: 1, startedAt: new Date(0) },
    root,
  );
  assert.deepEqual(
    line.steps.map((s) => s.heading),
    [undefined, undefined, '1 A phone sign-in', '1 A phone sign-in', '2b The keypad, wrong twice', '2b The keypad, wrong twice'],
  );
  // A case with no numbered comments says nothing more than before.
  assert.ok(toRunCase(c, { report: report('passed'), attempt: 1, startedAt: new Date(0) }, root).steps.every((s) => !('heading' in s)));
});

test('a step carries the screen it ended on, when the run knows it', () => {
  const steps: CaseReport['steps'] = [
    { step: 'app.press #cart', status: 'passed', ms: 1, route: 'Shop.Cart' },
    { step: 'seed', status: 'passed', ms: 1 },
  ];
  const line = toRunCase(c, { report: { ...report('passed'), steps }, attempt: 1, startedAt: new Date(0) }, root);
  assert.deepEqual(
    line.steps.map((s) => s.route),
    ['Shop.Cart', undefined],
  );
  assert.ok(!('route' in line.steps[1]!));
});

test('evidenceDir keeps every id inside the run folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-run-'));
  const run = new RunFile(path.join(dir, 'run'), dir);
  for (const id of ['..', '.', '', '../../etc', '.hidden']) {
    for (const attempt of [1, 2]) assert.equal(path.dirname(run.evidenceDir(id, attempt)), path.join(dir, 'run'));
  }
});

test('the run file keeps the launch facts the run asked for', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-launch-'));
  const launch = { seed: '7', timeZone: 'Europe/Madrid', unsupported: ['timeZone' as const] };
  const run = new RunFile(dir, root, new Date(), launch);
  run.finish();
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')) as RunManifest;
  assert.deepEqual(manifest.launch, launch);
  assert.equal(manifest.schema, RUN_SCHEMA);
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-nolaunch-'));
  new RunFile(plain, root);
  assert.equal('launch' in (JSON.parse(fs.readFileSync(path.join(plain, 'run.json'), 'utf8')) as object), false);
});

test('the files git status lists keep their first letter, the first line included, and a rename names the new file', () => {
  assert.deepEqual(porcelainFiles(' M lynkeus.config.json\nM  src/app.tsx\nR  old.ts -> new.ts\n'), ['lynkeus.config.json', 'src/app.tsx', 'new.ts']);
  assert.deepEqual(porcelainFiles(''), []);
});
