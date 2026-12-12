import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { appStamp, caseVersion, Flakes, infrastructureNote, whereOf } from '../flakes.js';
import type { CaseReport } from '../runner.js';

const report = (result: CaseReport['result'], retried = false, error = 'not on screen: Sent\nmore'): CaseReport & { retried?: boolean } => ({
  id: 'pay',
  file: 'pay.md',
  result,
  ms: 10,
  steps: result === 'failed' ? [{ step: 'app.see Sent', status: 'failed', ms: 3000, error }] : [],
  retried,
});

test('the ledger keeps each run and calls a case flaky when its runs disagree', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json');
  const first = new Flakes(file);
  first.note(report('passed'));
  first.note(report('passed'));
  assert.deepEqual(first.flaky(['pay']), []);
  first.save();

  const second = new Flakes(file);
  second.note(report('passed', true));
  second.note(report('failed'));
  assert.deepEqual(second.flaky(['pay']), ['⚠ pay is flaky: 2 of its last 4 runs failed or needed a second chance']);
  second.save();

  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(kept.pay.runs, 4);
  assert.equal(kept.pay.failed, 1);
  assert.equal(kept.pay.retried, 1);
  assert.equal(kept.pay.last.at(-1).error, 'not on screen: Sent');
});

test('a case that fails after an edit says when it last passed and which of its steps changed since', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json');
  const ledger = new Flakes(file);
  const steps = (...lines: string[]) => lines.map((step) => ({ step, status: 'passed' as const, ms: 1 }));
  ledger.note({ ...report('passed'), steps: steps('create_user as: u', 'app.login as: u', 'app.see text: Sent') }, new Date('2026-12-06T20:00:00Z'), 'aaaa');
  const now = ['create_user as: u, flags: beta', 'app.login as: u', 'app.press #send', 'app.see text: Sent'];
  assert.equal(ledger.changedSincePass('pay', 'aaaa', now), undefined);
  assert.equal(
    ledger.changedSincePass('pay', 'bbbb', now),
    'this case changed since it last passed here (2026-12-06 20:00 UTC, version aaaa → bbbb): step 1 was "create_user as: u", now "create_user as: u, flags: beta"; step 3 added: "app.press #send". If the edit is what broke it, the edit is where to look first',
  );
  // The failure of the new version starts its history again, and the last pass is still the one to compare with.
  ledger.note(report('failed'), new Date(), 'bbbb');
  assert.match(ledger.changedSincePass('pay', 'bbbb', now) ?? '', /^this case changed since it last passed here \(2026-12-06 20:00 UTC/);
  // Steps that read the same with another version: a macro they call changed.
  assert.match(ledger.changedSincePass('pay', 'cccc', ['create_user as: u', 'app.login as: u', 'app.see text: Sent']) ?? '', /a macro it calls changed/);
  // A case that never passed here has nothing to compare with.
  assert.equal(new Flakes(path.join(path.dirname(file), 'none.json')).changedSincePass('pay', 'bbbb', now), undefined);
});

test('a case starts its history again when what it runs changes', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json');
  const ledger = new Flakes(file);
  const before = caseVersion({ setup: [], steps: [{ verb: 'app.see', value: 'Sent' }], teardown: [] });
  const after = caseVersion({ setup: [], steps: [{ verb: 'app.see', value: 'Sent!' }], teardown: [] });
  assert.notEqual(before, after);
  ledger.note(report('failed'), new Date(), before);
  ledger.note(report('passed'), new Date(), before);
  assert.equal(ledger.flaky(['pay']).length, 1);
  ledger.note(report('passed'), new Date(), after);
  assert.deepEqual(ledger.flaky(['pay']), []);
  ledger.save();
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(kept.pay.runs, 1);
  assert.equal(kept.pay.version, after);
});

test('a run with no app attached, or a case that cannot run as written, is not counted as a flake', () => {
  const ledger = new Flakes(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json'));
  ledger.note(report('passed'));
  ledger.note(report('failed', false, 'No app attached on 127.0.0.1:8123 within 15000ms.'));
  ledger.note(report('failed', false, 'app.tap is not a step: Lynkeus has no command tap, and the project declares no macro for it'));
  ledger.note(report('failed', false, 'no command reset registered; registered: events, stores'));
  ledger.note(report('passed'));
  assert.deepEqual(ledger.flaky(['pay']), []);
  ledger.note(report('failed'));
  assert.deepEqual(ledger.flaky(['pay']), ['⚠ pay is flaky: 1 of its last 3 runs failed or needed a second chance']);
});

test('a failure of what the run stands on (the fixtures command, a host) is kept apart: not flaky, not a failure of the case, and said once', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json');
  const ledger = new Flakes(file);
  ledger.note(report('passed'));
  ledger.note(report('passed'));
  const died = 'create_user: the fixtures command ended (it ended twice without answering, so it is not started again in this run)';
  ledger.note(report('failed', false, died));
  ledger.note(report('failed', false, 'in app.signIn step 1/2 app.press "#go": the host on port 49064 exited (3)'));
  assert.deepEqual(ledger.flaky(['pay']), []);
  ledger.save();
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(kept.pay.failed, 0);
  assert.equal(kept.pay.last.at(-1).infrastructure, true);
  const reports = [
    { ...report('failed', false, died), id: 'withdraw' },
    { ...report('failed', false, died), id: 'profile' },
    { ...report('failed'), id: 'send' },
    { ...report('passed'), id: 'login' },
  ];
  assert.deepEqual(infrastructureNote(reports), [
    `⚠ 2 case(s) failed on what the run stands on, not on the app or the case: ${died.slice('create_user: '.length)}. Not counted as flaky; fix that and run them again: withdraw, profile`,
  ]);
  assert.deepEqual(infrastructureNote([{ ...report('failed'), id: 'send' }]), []);
});

test('a macro the case calls is part of what it runs: changing it in the config starts the history again', () => {
  const c = { setup: [], steps: [{ verb: 'app.login', value: {} }], teardown: [] };
  const one = caseVersion(c, { 'app.login': [{ 'app.press': '#a' }], 'app.other': [] });
  assert.equal(one, caseVersion(c, { 'app.login': [{ 'app.press': '#a' }], 'app.other': [{ 'app.press': '#z' }] }));
  assert.notEqual(one, caseVersion(c, { 'app.login': [{ 'app.press': '#b' }] }));
  // A macro another macro calls counts too.
  const nested = (inner: string) => caseVersion(c, { 'app.login': [{ 'app.reset': {} }], 'app.reset': [{ 'app.press': inner }] });
  assert.notEqual(nested('#a'), nested('#b'));
});

test('a failure that reproduces is a break, not a flake', () => {
  const ledger = new Flakes(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json'));
  ledger.note(report('passed'));
  // Failed on its second chance too.
  ledger.note(report('failed', true));
  ledger.note(report('passed'));
  assert.deepEqual(ledger.flaky(['pay']), []);
  // The same step failing the same way in two runs, then fixed.
  ledger.note(report('failed', false, 'not on screen: Total'));
  ledger.note(report('failed', false, 'not on screen: Total'));
  ledger.note(report('passed'));
  assert.deepEqual(ledger.flaky(['pay']), []);
  ledger.note(report('passed', true));
  assert.deepEqual(ledger.flaky(['pay']), ['⚠ pay is flaky: 1 of its last 4 runs failed or needed a second chance']);
});

test('runs on another target, or of another app source, are not compared', () => {
  const ledger = new Flakes(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json'));
  ledger.note(report('passed'), new Date(), 'v', { where: 'ios', app: 'a1' });
  ledger.note(report('failed'), new Date(), 'v', { where: 'android', app: 'a1' });
  ledger.note(report('passed'), new Date(), 'v', { where: 'host:ios', app: 'a1' });
  assert.deepEqual(ledger.flaky(['pay']), []);
  // The app changed and the case fails from then on: a break, not a flake.
  ledger.note(report('failed', false, 'not on screen: Welcome'), new Date(), 'v', { where: 'ios', app: 'a2' });
  assert.deepEqual(ledger.flaky(['pay']), []);
  ledger.note(report('passed'), new Date(), 'v', { where: 'ios', app: 'a2' });
  assert.deepEqual(ledger.flaky(['pay']), ['⚠ pay is flaky on ios: 1 of its last 2 runs failed or needed a second chance']);
});

test('a run whose driver could not take its port is not counted', () => {
  const ledger = new Flakes(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json'));
  ledger.note(report('passed'));
  ledger.note(report('failed', false, 'Port 8123 is already taken: another Lynkeus run is probably still driving the app there.'));
  assert.deepEqual(ledger.flaky(['pay']), []);
});

test('where names a phone by its platform, FastSim and hosts apart', () => {
  assert.equal(whereOf({ platform: 'ios', native: true, commands: [] }), 'ios');
  assert.equal(whereOf({ platform: 'android', native: true, commands: ['clock'] }), 'fastsim:android');
  assert.equal(whereOf({ platform: 'ios', native: false }), 'host:ios');
  assert.equal(whereOf(undefined), undefined);
});

test('the app stamp follows the working tree, not the excluded folders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-stamp-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  fs.mkdirSync(path.join(dir, 'cases'));
  fs.writeFileSync(path.join(dir, 'app.ts'), 'a\n');
  fs.writeFileSync(path.join(dir, 'cases', 'x.md'), 'x\n');
  git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'one');
  const first = appStamp(dir, ['cases']);
  assert.ok(first);
  fs.writeFileSync(path.join(dir, 'cases', 'x.md'), 'y\n');
  assert.equal(appStamp(dir, ['cases']), first);
  fs.writeFileSync(path.join(dir, 'app.ts'), 'b\n');
  assert.notEqual(appStamp(dir, ['cases']), first);
  assert.equal(appStamp(os.tmpdir()), undefined);
  // Only the case files are left out with a glob; a fixtures file beside them, or a config git does not track yet, counts.
  const now = appStamp(dir, ['cases/**/*.md'], ['lynkeus.config.json', 'cases/fixtures.mjs']);
  fs.writeFileSync(path.join(dir, 'cases', 'x.md'), 'z\n');
  assert.equal(appStamp(dir, ['cases/**/*.md'], ['lynkeus.config.json', 'cases/fixtures.mjs']), now);
  fs.writeFileSync(path.join(dir, 'lynkeus.config.json'), '{"cases":{"nativeMocks":{}}}');
  const configured = appStamp(dir, ['cases/**/*.md'], ['lynkeus.config.json', 'cases/fixtures.mjs']);
  assert.notEqual(configured, now);
  fs.writeFileSync(path.join(dir, 'cases', 'fixtures.mjs'), 'export {}\n');
  assert.notEqual(appStamp(dir, ['cases/**/*.md'], ['lynkeus.config.json', 'cases/fixtures.mjs']), configured);
});

test('a run given other launch facts is not compared with the case’s usual runs', () => {
  const ledger = new Flakes(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json'));
  ledger.note(report('passed'));
  ledger.note(report('passed'));
  // A locale checked once, failing on the English text the case reads.
  ledger.note(report('failed'), new Date(), undefined, { launch: 'locale=es-ES' });
  assert.deepEqual(ledger.flaky(['pay']), []);
});

test('a case that passed its last three runs is said to have been flaky, not to be, on that app source or a newer one', () => {
  const ledger = new Flakes(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json'));
  ledger.note(report('passed'), new Date(), 'v', { where: 'ios', app: 'a1' });
  ledger.note(report('failed'), new Date(), 'v', { where: 'ios', app: 'a1' });
  ledger.note(report('passed'), new Date(), 'v', { where: 'ios', app: 'a1' });
  assert.deepEqual(ledger.flaky(['pay']), ['⚠ pay is flaky on ios: 1 of its last 3 runs failed or needed a second chance']);
  ledger.note(report('passed'), new Date(), 'v', { where: 'ios', app: 'a1' });
  ledger.note(report('passed'), new Date(), 'v', { where: 'ios', app: 'a1' });
  assert.deepEqual(ledger.flaky(['pay']), ['ℹ pay was flaky on ios (1 of 5 kept runs failed or needed a second chance) and passed the last 3 in a row']);
  // A pass on a newer app source counts toward the run of passes too.
  const moved = new Flakes(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-flakes-')), 'flakes.json'));
  for (const r of ['passed', 'failed', 'passed'] as const) moved.note(report(r), new Date(), 'v', { where: 'ios', app: 'a1' });
  for (let i = 0; i < 3; i++) moved.note(report('passed'), new Date(), 'v', { where: 'ios', app: 'a2' });
  assert.match(moved.flaky(['pay'])[0] ?? '', /^ℹ pay was flaky on ios .* passed the last 4 in a row$/);
});
