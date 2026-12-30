import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { AgentServer } from 'lynkeus-client';
import type { RunCase, RunManifest } from 'lynkeus-protocol';

import { runTargetOf } from '../cases/flakes.js';
import { caseCommands } from '../commands/cases.js';
import { driveCommands } from '../commands/drive.js';
import { Device } from '../device/driver.js';
import { type Base, register } from '../registry.js';
import { execute } from '../runtime.js';
import { FakeApp, type Hello, VirtualClock } from './goldens/fakeApp.js';

register(caseCommands);
register(driveCommands);

const failedRun = async (hello: Partial<Hello>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-target-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' } }));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'home.md'), '---\nid: home\n---\nsteps:\n  - app.press: { target: "#missing", timeoutMs: 300 }\n');
  const app = new FakeApp(new VirtualClock(), { hello });
  const device = new Device({ id: 'fake', name: 'Fake', platform: 'ios', type: 'simulator', connected: true }, { server: app as unknown as AgentServer });
  const base: Base = {
    root,
    config: { port: 40_000 + Math.floor(Math.random() * 10_000) },
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => device,
  };
  const out = path.join(root, 'run');
  const outcome = await execute(['case', 'run', '--once', '--out', out], base);
  assert.equal(outcome.code, 1, outcome.text);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')) as RunManifest;
  const [line] = fs.readFileSync(path.join(out, 'cases.jsonl'), 'utf8').trim().split('\n');
  const report = fs.readFileSync(path.join(out, 'report.html'), 'utf8');
  return { out, manifest, step: (JSON.parse(line!) as RunCase).steps[0]!, report };
};

test('a run says the target it ran on, and a failed step keeps a picture of the screen though no frames were asked for', async () => {
  const run = await failedRun({ native: true, commands: ['reset', 'clock', 'screenshot'] });
  assert.equal(run.manifest.target, 'fastsim-ios');
  assert.ok(run.step.screenshot, JSON.stringify(run.step));
  assert.ok(fs.existsSync(path.join(run.out, run.step.screenshot)));
  assert.match(run.report, /Lynkeus FastSim, iOS/);
  assert.doesNotMatch(run.report, /on a simulator or device/);
});

test('on a host that draws no screen the failed step says why there is no picture', async () => {
  const run = await failedRun({ native: false, commands: ['reset'], app: { name: 'Shop', runtime: 'headless' } });
  assert.equal(run.manifest.target, 'headless');
  assert.equal(run.step.screenshot, undefined);
  assert.equal(run.step.noShot, 'the headless host draws no screen');
  assert.match(run.report, /no frame: the headless host draws no screen/);
});

test('the target is named from what attached', () => {
  assert.equal(runTargetOf({ platform: 'android', native: true, commands: [] }), 'android');
  assert.equal(runTargetOf({ platform: 'android', native: true, commands: ['clock'] }), 'fastsim-android');
  assert.equal(runTargetOf({ platform: 'ios', native: false }), 'headless');
  assert.equal(runTargetOf(undefined), undefined);
});

test('an attached device is told about a launch fact only when the run asked for it; one from the config is for hosts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-launch-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' } }));
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases', 'home.md'), '---\nid: home\n---\nsteps:\n  - app.see: { text: "nothing", absent: true, timeoutMs: 100 }\n');
  const app = new FakeApp(new VirtualClock(), { hello: { native: true, commands: ['reset'] } });
  const device = new Device({ id: 'fake', name: 'Fake', platform: 'ios', type: 'simulator', connected: true }, { server: app as unknown as AgentServer });
  const run = async (...flags: string[]) => {
    const said: string[] = [];
    const out = path.join(root, `run-${flags.length}`);
    const outcome = await execute(['case', 'run', '--once', '--out', out, ...flags], {
      root,
      config: { port: 40_000 + Math.floor(Math.random() * 10_000), launch: { locale: 'es-AR' } },
      attached: true,
      err: (line) => said.push(line),
      graph: () => {
        throw new Error('no graph');
      },
      device: async () => device,
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')) as RunManifest;
    return { said: [...said, outcome.text ?? ''].join('\n'), manifest };
  };
  const fromConfig = await run();
  assert.doesNotMatch(fromConfig.said, /not applied/);
  assert.deepEqual(fromConfig.manifest.launch?.unsupported, ['locale']);
  const asked = await run('--locale', 'de-DE');
  assert.match(asked.said, /launch: locale not applied/);
});

test("a case's own clock on an attached device is said not applied under the case; a bad one stops the run first", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-clock-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { 'react-native': '0.81.0' } }));
  fs.mkdirSync(path.join(root, 'cases'));
  const write = (time: string) =>
    fs.writeFileSync(
      path.join(root, 'cases', 'payout.md'),
      `---\nid: payout\nlaunch: { time: ${time} }\n---\nsteps:\n  - app.see: { text: "nothing", absent: true, timeoutMs: 100 }\n`,
    );
  const app = new FakeApp(new VirtualClock(), { hello: { native: true, commands: ['reset'] } });
  const device = new Device({ id: 'fake', name: 'Fake', platform: 'ios', type: 'simulator', connected: true }, { server: app as unknown as AgentServer });
  const run = async () => {
    const said: string[] = [];
    const outcome = await execute(['case', 'run', '--once'], {
      root,
      config: { port: 40_000 + Math.floor(Math.random() * 10_000) },
      attached: true,
      err: (line) => said.push(line),
      graph: () => {
        throw new Error('no graph');
      },
      device: async () => device,
    });
    return { said: [...said, outcome.text ?? ''].join('\n'), code: outcome.code };
  };
  write('"12:00"');
  const attached = await run();
  assert.match(
    attached.said,
    /⚠ launch\.time 12:00 not applied: the app was not started by this run \(a Simulator, emulator or phone keeps the device's own clock/,
  );
  write('"7pm"');
  const bad = await run();
  assert.equal(bad.code, 2);
  assert.match(bad.said, /cases\/payout\.md: launch\.time "7pm" is not a time of day/);
});
