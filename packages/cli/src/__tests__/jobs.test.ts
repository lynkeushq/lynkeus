import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { HelloEvent } from 'lynkeus-protocol';

import type { CaseReport } from '../cases/runner.js';
import { FRAME_MOVING, FRAME_NOT_APP, FRAME_UNCHANGED } from '../cases/runner.js';
import { bandShift, bandSuspects, caseResults, evidenceCommands, suspectFrames, unrunLines } from '../commands/evidence.js';
import {
  androidVariants,
  emulatorBinary,
  iosSchemes,
  pickAndroid,
  pickSimulator,
  platformsFor,
  relevantTail,
  runSetup,
  type SetupDeps,
  setupText,
} from '../commands/setup.js';
import { caseCommands, devGates, fastsimFacts, hostsAtOnce, hostsLoadNote, jobsThatFit, sleepWatch } from '../commands/cases.js';
import { foreignMetro, metroRootOn, needsMetro } from '../commands/headless.js';
import { jobNotifier } from '../mcp/server.js';
import { type Ctx, register } from '../registry.js';
import { execute } from '../runtime.js';
import { isExpo, podsStale, reactNative } from '../runtimes/react-native/index.js';

const tmp = (prefix: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const write = (root: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
};

const UDID = 'E92CC20A-0000-4000-8000-000000000001';
const simulators = (booted: boolean) =>
  JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [
        { udid: UDID, name: 'iPhone 17 Pro', state: booted ? 'Booted' : 'Shutdown', isAvailable: true },
        { udid: 'OTHER', name: 'iPhone 17', state: 'Shutdown', isAvailable: true },
      ],
    },
  });

type Fake = SetupDeps & { calls: string[]; streamed: string[][]; detached: string[][]; envs: (Record<string, string> | undefined)[] };

/** A machine that answers as told and keeps every command setup would have run. */
const fakeDeps = (o: {
  answer?: (argv: string[]) => { code: number; stdout: string } | undefined;
  metro?: () => boolean;
  build?: (log: string) => number;
  attach?: (platform: string, ms: number) => HelloEvent | undefined;
}): Fake => {
  const calls: string[] = [];
  const streamed: string[][] = [];
  const detached: string[][] = [];
  const envs: (Record<string, string> | undefined)[] = [];
  let clock = 0;
  return {
    // These tests drive a Mac's Simulator, also when CI runs them on Linux.
    mac: true,
    calls,
    streamed,
    detached,
    envs,
    exec: async (command, args) => {
      const argv = [command, ...args];
      calls.push(argv.join(' '));
      return o.answer?.(argv) ?? { code: 0, stdout: '' };
    },
    stream: async (command, args, s) => {
      streamed.push([command, ...args]);
      envs.push(s.env);
      s.line('› Compiling app');
      return o.build ? o.build(s.log) : 0;
    },
    detach: (command, args, d) => {
      detached.push([command, ...args]);
      envs.push(d.env);
      return 4242;
    },
    metroUp: async () => o.metro?.() ?? false,
    attach: async (platform, ms) => o.attach?.(platform, ms),
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  };
};

test("setup builds for the device platforms cases.targets names, else the app's; iOS only on a Mac", () => {
  assert.deepEqual(platformsFor({ declared: ['headless', 'ios'], app: ['ios', 'android'], mac: true }), ['ios']);
  assert.deepEqual(platformsFor({ declared: ['headless'], app: ['ios', 'android'], mac: true }), []);
  assert.deepEqual(platformsFor({ app: ['ios', 'android'], mac: false }), ['android']);
  assert.deepEqual(platformsFor({ declared: ['simulator'], app: ['android'], mac: true }), ['android']);
  assert.deepEqual(platformsFor({ asked: ['android', 'android'], app: ['ios'], mac: true }), ['android']);
  assert.match(String(platformsFor({ asked: ['web'], app: ['ios'], mac: true })), /ios or android, not web/);
  assert.match(String(platformsFor({ asked: ['ios'], app: ['ios'], mac: false })), /needs a Mac/);
});

test('the project builds with its own commands: Expo with --no-bundler and the AVD name, React Native with --no-packager and the serial', () => {
  const expo = tmp('lynkeus-expo-');
  write(expo, { 'package.json': JSON.stringify({ dependencies: { expo: '55.0.5', 'react-native': '0.83.2' } }) });
  const bare = tmp('lynkeus-bare-');
  write(bare, { 'package.json': JSON.stringify({ dependencies: { 'react-native': '0.83.2' } }) });
  const sim = { platform: 'ios' as const, id: UDID, name: 'iPhone 17 Pro', type: 'simulator' as const, only: true };
  const emu = { platform: 'android' as const, id: 'emulator-5554', name: 'pixel-api-35', avd: 'pixel-api-35', type: 'emulator' as const, only: false };
  const phone = { platform: 'android' as const, id: 'R58M', name: 'R58M', type: 'physical' as const, only: true };
  assert.deepEqual(reactNative.devBuild!(expo, sim), ['npx', 'expo', 'run:ios', '--device', UDID, '--no-bundler']);
  // Expo looks an emulator up by its AVD name: the serial fails with "Could not find device with name".
  assert.deepEqual(reactNative.devBuild!(expo, emu), ['npx', 'expo', 'run:android', '--device', 'pixel-api-35', '--no-bundler']);
  assert.deepEqual(reactNative.devBuild!(expo, phone), ['npx', 'expo', 'run:android', '--no-bundler']);
  assert.deepEqual(reactNative.devBuild!(bare, sim), ['npx', 'react-native', 'run-ios', '--udid', UDID, '--no-packager']);
  assert.deepEqual(reactNative.devBuild!(bare, emu), ['npx', 'react-native', 'run-android', '--deviceId', 'emulator-5554', '--no-packager']);
  assert.deepEqual(reactNative.bundler!(expo, { port: 8081, resetCache: true }), ['npx', 'expo', 'start', '--dev-client', '--port', '8081', '--clear']);
  assert.deepEqual(reactNative.bundler!(bare, { port: 8081, resetCache: false }), ['npx', 'react-native', 'start', '--port', '8081']);
});

test('a booted Simulator is taken as it is; one the project names is booted and said; none is booted that nobody named', async () => {
  const booted = fakeDeps({ answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined) });
  const picked = await pickSimulator(booted, undefined);
  assert.ok('device' in picked && picked.device.id === UDID && !picked.booted);
  assert.ok(!booted.calls.some((c) => c.includes(' boot ')));

  const named = fakeDeps({ answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(false) } : undefined) });
  const boot = await pickSimulator(named, 'iPhone 17 Pro');
  assert.ok('device' in boot);
  assert.equal(boot.booted, `xcrun simctl shutdown ${UDID}`);
  assert.ok(named.calls.includes(`xcrun simctl boot ${UDID}`));

  const none = fakeDeps({ answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(false) } : undefined) });
  const refused = await pickSimulator(none, undefined);
  assert.ok('failed' in refused && /no iOS Simulator is booted, and none is named to boot/.test(refused.failed));
  // The way to name one is true for a project with no lynkeus.config.json yet, and the Simulators here are named.
  assert.match(
    refused.failed,
    /--device "<name>"`\), or "device": "<name or udid>" in lynkeus\.config\.json \(create the file when there is none\); some here: iPhone 17 Pro, iPhone 17/,
  );
  assert.ok(!none.calls.some((c) => c.includes(' boot ')));
});

test('an emulator up is used; with none, only the AVD the project names is started, never wiped; with none named, the AVDs are listed', async () => {
  const logDir = tmp('lynkeus-setup-');
  const up = fakeDeps({
    answer: (a) =>
      a[1] === 'devices'
        ? { code: 0, stdout: 'List of devices attached\nemulator-5554\tdevice\n' }
        : a.includes('avd')
          ? { code: 0, stdout: 'pixel-api-35\nOK\n' }
          : undefined,
  });
  const picked = await pickAndroid(up, { logDir });
  assert.ok('device' in picked && picked.device.avd === 'pixel-api-35' && picked.device.id === 'emulator-5554' && !picked.booted);

  let started = false;
  const named = fakeDeps({
    answer: (a) => {
      if (a[0] === 'adb' && a[1] === 'devices') return { code: 0, stdout: `List of devices attached\n${started ? 'emulator-5556\tdevice\n' : ''}` };
      if (a.includes('-list-avds')) return { code: 0, stdout: 'pixel-api-35\nother\n' };
      if (a.includes('avd')) return { code: 0, stdout: 'pixel-api-35\nOK\n' };
      if (a.includes('sys.boot_completed')) return { code: 0, stdout: '1\n' };
      return undefined;
    },
  });
  const detach = named.detach;
  named.detach = (command, args, o) => {
    started = true;
    return detach(command, args, o);
  };
  const booted = await pickAndroid(named, { avd: 'pixel-api-35', logDir });
  assert.ok('device' in booted, JSON.stringify(booted));
  assert.equal(booted.booted, 'adb -s emulator-5556 emu kill');
  assert.deepEqual(named.detached[0]!.slice(1), ['-avd', 'pixel-api-35']);
  assert.ok(!named.detached.flat().some((a) => a.includes('wipe')));

  const nobody = fakeDeps({
    answer: (a) =>
      a[1] === 'devices'
        ? { code: 0, stdout: 'List of devices attached\n' }
        : a.includes('-list-avds')
          ? { code: 0, stdout: 'pixel-api-35\nother\n' }
          : undefined,
  });
  const refused = await pickAndroid(nobody, { logDir });
  assert.ok('failed' in refused && /names no AVD to start.*AVDs here: pixel-api-35, other/.test(refused.failed));
  assert.equal(nobody.detached.length, 0);
});

test("the emulator binary is the SDK's when ANDROID_HOME has it, else the PATH's", () => {
  assert.equal(
    emulatorBinary({ ANDROID_HOME: '/sdk' }, (f) => f === '/sdk/emulator/emulator'),
    '/sdk/emulator/emulator',
  );
  assert.equal(
    emulatorBinary({}, () => false),
    'emulator',
  );
});

/** An Expo app that init already set up, whose cases.targets name headless and iOS. */
const readyApp = () => {
  const root = tmp('lynkeus-ready-');
  write(root, {
    'package.json': JSON.stringify({ name: 'shop', dependencies: { expo: '55.0.5', 'react-native': '0.83.2', 'lynkeus-agent': '0.7.7' } }),
    'node_modules/lynkeus-agent/package.json': JSON.stringify({ name: 'lynkeus-agent', version: '0.7.7' }),
    'index.js': "import { auto } from 'lynkeus-agent/auto'\nauto({ token: process.env.EXPO_PUBLIC_LYNKEUS_TOKEN })\n",
    '.lynkeus/token': 'secret',
    '.env.local': 'EXPO_PUBLIC_LYNKEUS_TOKEN=secret\n',
    'app.json': JSON.stringify({ expo: { ios: { bundleIdentifier: 'com.shop' }, android: { package: 'com.shop' } } }),
  });
  return root;
};

const ctxFor = (root: string, said: string[]): Ctx => ({
  root,
  config: { cases: { targets: ['headless', 'ios'] } },
  attached: true,
  err: (line) => said.push(line),
  notify: (line) => said.push(line),
  graph: () => {
    throw new Error('no graph');
  },
  device: async () => {
    throw new Error('no app');
  },
  args: [],
  flags: {},
  passthrough: [],
});

const hello: HelloEvent = { event: 'hello', protocolVersion: 1, platform: 'ios', native: true, commands: [], agentVersion: '0.7.7', app: { name: 'Shop' } };

test("setup on a set-up app takes the booted Simulator, starts Metro, builds with the project's command and waits for the app", async () => {
  const root = readyApp();
  const said: string[] = [];
  let metro = false;
  let built = false;
  const deps = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : a.includes('get_app_container') ? { code: 1, stdout: '' } : undefined),
    metro: () => metro,
    attach: () => (built ? hello : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  const detach = deps.detach;
  deps.detach = (c, a, o) => {
    metro = true;
    return detach(c, a, o);
  };
  const result = await runSetup(ctxFor(root, said), {}, deps);
  assert.equal(result.ok, true, JSON.stringify(result.lines));
  assert.deepEqual(
    result.lines.map((l) => l.step),
    ['init', 'ios device', 'metro', 'ios build', 'ios app'],
  );
  assert.equal(result.lines[0]!.text, 'already set up');
  assert.deepEqual(deps.detached[0], ['npx', 'expo', 'start', '--dev-client', '--port', '8081']);
  assert.deepEqual(deps.streamed, [['npx', 'expo', 'run:ios', '--device', UDID, '--no-bundler']]);
  assert.match(result.lines[4]!.text, /attached: Shop \(agent 0\.7\.7\) on port 8123/);
  // Progress went to the caller while it ran.
  assert.ok(said.some((l) => l.startsWith('ios build: npx expo run:ios')));
  assert.ok(fs.existsSync(path.join(root, '.lynkeus', 'runs', 'setup', 'build-ios.json')));

  // Again: the app dials in already, so nothing is built or started.
  const again = fakeDeps({ answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined), metro: () => true, attach: () => hello });
  const second = await runSetup(ctxFor(root, []), {}, again);
  assert.equal(second.ok, true);
  assert.deepEqual(again.streamed, []);
  assert.deepEqual(again.detached, []);
  assert.match(second.lines.at(-1)!.text, /^already attached/);

  // Attached with Metro stopped: Metro is started and the app launched again, not called connected.
  let up = false;
  const stopped = fakeDeps({ answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined), metro: () => up, attach: () => hello });
  const started = stopped.detach;
  stopped.detach = (c, a, o) => {
    up = true;
    return started(c, a, o);
  };
  const third = await runSetup(ctxFor(root, []), {}, stopped);
  assert.equal(stopped.detached.length, 1);
  assert.ok(
    stopped.calls.some((c) => c.startsWith('xcrun simctl launch')),
    stopped.calls.join('; '),
  );
  assert.match(third.lines.at(-1)!.text, /^was attached while Metro was not running/);
});

test('setup refuses a Metro that serves another project (another worktree), and takes one that serves this app or the monorepo it is in', async () => {
  const root = fs.realpathSync(readyApp());
  const hello: HelloEvent = { event: 'hello', protocolVersion: 2, platform: 'ios', native: true, commands: [], app: { name: 'Shop' } };
  const machine = (served: string | undefined) => {
    const deps = fakeDeps({ answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined), metro: () => true, attach: () => hello });
    deps.metroRoot = async () => served;
    return deps;
  };
  const other = tmp('lynkeus-other-worktree-');
  const refused = await runSetup(ctxFor(root, []), {}, machine(other));
  assert.equal(refused.ok, false);
  const metro = refused.lines.find((l) => l.step === 'metro');
  assert.equal(metro?.ok, false);
  assert.match(
    metro?.text ?? '',
    /^port 8081 is held by a Metro serving .*lynkeus-other-worktree-.*, not this app \(.*\): .*Stop that Metro, or give this app a port of its own \(RCT_METRO_PORT=8082/,
  );
  for (const served of [root, path.dirname(root), undefined]) {
    const taken = await runSetup(ctxFor(root, []), {}, machine(served));
    assert.equal(taken.ok, true, JSON.stringify(taken.lines));
    assert.match(taken.lines.at(-1)!.text, /^already attached/);
  }
});

test("a new Expo development build's dev-menu onboarding sheet is marked seen after it attaches, and the app launched once more without it", async () => {
  const root = readyApp();
  let built = false;
  const marked: string[] = [];
  const deps = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : a.includes('get_app_container') ? { code: 1, stdout: '' } : undefined),
    metro: () => true,
    attach: () => (built ? hello : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  deps.devMenu = async (device) => {
    marked.push(device.id);
    return 'done';
  };
  const result = await runSetup(ctxFor(root, []), {}, deps);
  assert.equal(result.ok, true, JSON.stringify(result.lines));
  assert.deepEqual(marked, [UDID]);
  assert.equal(deps.calls.filter((c) => c.startsWith('xcrun simctl launch')).length, 1, deps.calls.join('\n'));
  assert.match(result.lines.at(-1)!.text, /dev-menu onboarding sheet marked seen and the app launched again without it/);
  // Already seen: no second launch.
  built = false;
  const seen = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : a.includes('get_app_container') ? { code: 1, stdout: '' } : undefined),
    metro: () => true,
    attach: () => (built ? hello : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  seen.devMenu = async () => 'already';
  const again = await runSetup(ctxFor(root, []), { rebuild: true }, seen);
  assert.equal(again.ok, true);
  assert.equal(seen.calls.filter((c) => c.startsWith('xcrun simctl launch')).length, 0);
});

test('setup opens a dev client itself on the Simulator it built for, when Expo’s open step fails, and does not build again', async () => {
  const root = readyApp();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: object };
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, 'expo-dev-client': '~55.0.0' } }));
  fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ expo: { ios: { bundleIdentifier: 'com.shop' } } }));
  let opened = false;
  let built = false;
  const answer = (a: string[]) => {
    if (a.includes('launch')) opened = true;
    // Not installed before the build: an installed one would be opened instead of built.
    if (a.includes('get_app_container') && !built) return { code: 1, stdout: '' };
    return a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined;
  };
  const deps = fakeDeps({
    answer,
    metro: () => true,
    attach: () => (opened ? hello : undefined),
    build: (log) => {
      built = true;
      fs.appendFileSync(log, '› Build Succeeded\nCommandError: No development build (com.shop) for this project is installed.\n');
      return 1;
    },
  });
  const result = await runSetup(ctxFor(root, []), {}, deps);
  assert.equal(result.ok, true, JSON.stringify(result.lines));
  assert.match(result.lines.find((l) => l.step === 'ios build')!.text, /built and installed, though Expo's own step to open it failed \(exit 1\)/);
  assert.deepEqual(
    deps.calls.filter((c) => c.startsWith('xcrun simctl launch')),
    [`xcrun simctl launch --terminate-running-process ${UDID} com.shop --initialUrl http://localhost:8081`],
  );
  // Installed and not attaching: said, not built again.
  const silent = fakeDeps({ answer, metro: () => true, attach: () => undefined });
  const again = await runSetup(ctxFor(root, []), {}, silent);
  assert.equal(again.ok, false);
  assert.deepEqual(silent.streamed, []);
  assert.match(
    again.lines.at(-1)!.text,
    /installed and its launch was asked for, but it did not attach on port \d+; no process of com\.shop runs on the device.*rebuild: true/,
  );
});

test('a dev client on Android is launched with Metro’s URL, not from its icon', async () => {
  const root = readyApp();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: object };
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, 'expo-dev-client': '~55.0.0' } }));
  fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ expo: { android: { package: 'com.shop' } } }));
  let built = false;
  const deps = fakeDeps({
    answer: (a) =>
      a.includes('devices')
        ? { code: 0, stdout: 'List of devices attached\nemulator-5554\tdevice\n' }
        : a.includes('resolve-activity')
          ? { code: 0, stdout: 'priority=0 preferredOrder=0\ncom.shop/.MainActivity\n' }
          : undefined,
    metro: () => true,
    attach: () => (built ? { ...hello, platform: 'android' } : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  deps.devMenu = async () => 'done';
  const ctx = ctxFor(root, []);
  ctx.config = { ...ctx.config, build: { android: { reverse: [3000] } }, apiUrl: 'http://localhost:4000/api' };
  const result = await runSetup(ctx, { platforms: ['android'] }, deps);
  assert.equal(result.ok, true, JSON.stringify(result.lines));
  // The app's own backend on this machine is at the emulator's localhost too, as Metro is.
  for (const port of [8081, 3000, 4000]) assert.ok(deps.calls.includes(`adb -s emulator-5554 reverse tcp:${port} tcp:${port}`), deps.calls.join('\n'));
  assert.ok(
    deps.calls.includes(
      "adb -s emulator-5554 shell am start -n com.shop/.MainActivity -a android.intent.action.VIEW -d 'exp+lynkeus://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081'",
    ),
    deps.calls.join('\n'),
  );
});

test('a failed build answers with its step, the log lines that say why and the log path', async () => {
  const root = readyApp();
  const deps = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined),
    metro: () => true,
    build: (log) => {
      fs.appendFileSync(
        log,
        "Compiling Foo\n\u001b[31m❌ error: no such module 'ExpoModulesCore'\u001b[0m\n** BUILD FAILED **\nThe following build commands failed:\n",
      );
      return 65;
    },
  });
  const result = await runSetup(ctxFor(root, []), {}, deps);
  assert.equal(result.ok, false);
  const last = result.lines.at(-1)!;
  assert.equal(last.step, 'ios build');
  assert.match(last.text, /exited 65/);
  assert.deepEqual(last.tail, ["❌ error: no such module 'ExpoModulesCore'", '** BUILD FAILED **', 'The following build commands failed:']);
  assert.equal(last.log, path.join('.lynkeus', 'runs', 'setup', 'build-ios.log'));
  const text = setupText({ lines: result.lines });
  assert.match(text, /✗ ios build: .*exited 65/);
  assert.match(text, /whole log: \.lynkeus\/runs\/setup\/build-ios\.log/);
  assert.ok(text.split('\n').length <= 15, text);
});

test('a scheme, configuration or variant the project names goes to each CLI under its own flag', () => {
  const expo = tmp('lynkeus-expo-');
  write(expo, { 'package.json': JSON.stringify({ dependencies: { expo: '55.0.5', 'react-native': '0.83.2' } }) });
  const bare = tmp('lynkeus-bare-');
  write(bare, { 'package.json': JSON.stringify({ dependencies: { 'react-native': '0.83.2' } }) });
  const sim = { platform: 'ios' as const, id: UDID, name: 'iPhone 17 Pro', type: 'simulator' as const, only: true };
  const emu = { platform: 'android' as const, id: 'emulator-5554', name: 'pixel', avd: 'pixel', type: 'emulator' as const, only: true };
  const ios = { scheme: 'AppDev', configuration: 'Debug' };
  assert.deepEqual(reactNative.devBuild!(expo, sim, ios), [
    'npx',
    'expo',
    'run:ios',
    '--device',
    UDID,
    '--scheme',
    'AppDev',
    '--configuration',
    'Debug',
    '--no-bundler',
  ]);
  assert.deepEqual(reactNative.devBuild!(expo, emu, { variant: 'devDebug' }), [
    'npx',
    'expo',
    'run:android',
    '--device',
    'pixel',
    '--variant',
    'devDebug',
    '--no-bundler',
  ]);
  assert.deepEqual(reactNative.devBuild!(bare, sim, ios), [
    'npx',
    'react-native',
    'run-ios',
    '--udid',
    UDID,
    '--scheme',
    'AppDev',
    '--mode',
    'Debug',
    '--no-packager',
  ]);
  assert.deepEqual(reactNative.devBuild!(bare, emu, { variant: 'devDebug', appId: 'com.shop.dev' }), [
    ...['npx', 'react-native', 'run-android', '--deviceId', 'emulator-5554'],
    ...['--mode', 'devDebug', '--appId', 'com.shop.dev', '--no-packager'],
  ]);
});

test('the schemes and flavors a project has are read from its native projects, and a failed Gradle build names its variants', () => {
  const root = tmp('lynkeus-flavors-');
  write(root, {
    'ios/App.xcodeproj/xcshareddata/xcschemes/AppProd.xcscheme': '',
    'ios/App.xcodeproj/xcshareddata/xcschemes/AppDev.xcscheme': '',
    'android/app/build.gradle': [
      'android {',
      '  flavorDimensions "env"',
      '  productFlavors {',
      '    dev {',
      '      dimension "env"',
      '      applicationIdSuffix ".dev"',
      '    }',
      '    prod { dimension "env" }',
      '  }',
      '  buildTypes { release { minifyEnabled true } }',
      '}',
    ].join('\n'),
  });
  assert.deepEqual(iosSchemes(root), ['AppDev', 'AppProd']);
  assert.deepEqual(androidVariants(root), ['devDebug', 'prodDebug']);
  const kts = tmp('lynkeus-kts-');
  write(kts, { 'android/app/build.gradle.kts': 'android {\n  productFlavors {\n    create("staging") { dimension = "env" }\n  }\n}\n' });
  assert.deepEqual(androidVariants(kts), ['stagingDebug']);
  const log = "Task 'installDebug' is ambiguous in project ':app'. Candidates are: 'installDevDebug', 'installProdDebug'.";
  assert.deepEqual(androidVariants(tmp('lynkeus-none-'), log), ['devDebug', 'prodDebug']);
});

test("a failed build of an app with several schemes says the config key that picks one, and the project's own script", async () => {
  const root = readyApp();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...manifest, scripts: { 'ios:dev': 'APP_ENV=dev expo run:ios --scheme AppDev' } }));
  write(root, {
    'ios/App.xcworkspace/xcshareddata/xcschemes/AppDev.xcscheme': '',
    'ios/App.xcworkspace/xcshareddata/xcschemes/AppQA.xcscheme': '',
  });
  const deps = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : a.includes('get_app_container') ? { code: 1, stdout: '' } : undefined),
    metro: () => true,
    build: (log) => {
      fs.appendFileSync(log, 'CommandError: Could not load the shared scheme for App. Your project configuration includes: <AppDev>, <AppQA>\n');
      return 1;
    },
  });
  const result = await runSetup(ctxFor(root, []), {}, deps);
  const last = result.lines.at(-1)!;
  assert.equal(last.step, 'ios build');
  assert.match(
    last.text,
    /the project has the schemes AppDev, AppQA: name one in lynkeus\.config\.json, "build": \{ "ios": \{ "scheme": "AppDev", "configuration": "Debug" \} \}/,
  );
  assert.match(last.text, /or the project's own command \(its scripts ios:dev build it\): "build": \{ "ios": \{ "command": "npm run ios:dev" \} \}/);
});

test("the project's build config: its scheme and env reach the build and Metro, its own command runs with the device it is for", async () => {
  const root = readyApp();
  let built = false;
  let metro = false;
  const ctx = ctxFor(root, []);
  ctx.config = { ...ctx.config, build: { ios: { scheme: 'AppDev', appId: 'com.shop.dev' }, env: { APP_ENV: 'dev' } } };
  const deps = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : a.includes('get_app_container') ? { code: 1, stdout: '' } : undefined),
    metro: () => metro,
    attach: () => (built ? hello : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  const detach = deps.detach;
  deps.detach = (c, a, o) => {
    metro = true;
    return detach(c, a, o);
  };
  const result = await runSetup(ctx, {}, deps);
  assert.equal(result.ok, true, JSON.stringify(result.lines));
  assert.deepEqual(deps.streamed, [['npx', 'expo', 'run:ios', '--device', UDID, '--scheme', 'AppDev', '--no-bundler']]);
  // Metro first, then the build: both with the project's env.
  assert.deepEqual(deps.envs, [{ APP_ENV: 'dev' }, { APP_ENV: 'dev' }]);

  const own = readyApp();
  built = false;
  const ownCtx = ctxFor(own, []);
  ownCtx.config = { ...ownCtx.config, build: { ios: { command: 'yarn ios:dev --udid "$LYNKEUS_DEVICE_ID"' } } };
  const ran = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : a.includes('get_app_container') ? { code: 1, stdout: '' } : undefined),
    metro: () => true,
    attach: () => (built ? hello : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  const second = await runSetup(ownCtx, {}, ran);
  assert.equal(second.ok, true, JSON.stringify(second.lines));
  assert.deepEqual(ran.streamed, [['sh', '-c', 'yarn ios:dev --udid "$LYNKEUS_DEVICE_ID"']]);
  assert.deepEqual(ran.envs, [{ LYNKEUS_DEVICE_ID: UDID }]);
});

test('an installed build setup did not make is opened first, and used when it attaches; one that does not is built', async () => {
  const root = readyApp();
  let launched = false;
  const deps = fakeDeps({
    answer: (a) => {
      if (a.includes('launch')) launched = true;
      return a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined;
    },
    metro: () => true,
    attach: () => (launched ? hello : undefined),
  });
  const result = await runSetup(ctxFor(root, []), {}, deps);
  assert.equal(result.ok, true, JSON.stringify(result.lines));
  assert.deepEqual(deps.streamed, []);
  assert.match(result.lines.at(-1)!.text, /the installed build of com\.shop \(not made by setup\) launched and attached/);

  let built = false;
  const silent = fakeDeps({
    answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined),
    metro: () => true,
    attach: () => (built ? hello : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  const again = await runSetup(ctxFor(readyApp(), []), {}, silent);
  assert.equal(again.ok, true, JSON.stringify(again.lines));
  assert.equal(silent.streamed.length, 1);
});

test('a log with no line that says why gives its last lines; status in the answer is its gaps and advice', () => {
  assert.deepEqual(relevantTail('a\nb\nc\n', 2), ['b', 'c']);
  const text = setupText({
    lines: [{ step: 'init', ok: true, text: 'already set up' }],
    status: '✓ agent\n✗ cases to run — `lynkeus case init`\n\nWhere cases can run:\n○ FastSim\n→ write cases on headless',
    statusFile: '.lynkeus/runs/setup/status.txt',
  });
  assert.equal(text, '✓ init: already set up\n✗ cases to run — `lynkeus case init`\n→ write cases on headless\nstatus in full: .lynkeus/runs/setup/status.txt');
});

test('a job tells an MCP client each line as progress that only grows', () => {
  const sent: { progress: number; message: string }[] = [];
  const notify = jobNotifier((p) => sent.push(p));
  notify('metro: starting');
  notify('ios build 12 s: › Compiling');
  assert.deepEqual(sent, [
    { progress: 1, message: 'metro: starting' },
    { progress: 2, message: 'ios build 12 s: › Compiling' },
  ]);
});

const report = (id: string, steps: CaseReport['steps'], extra: Partial<CaseReport> = {}): CaseReport => ({
  id,
  file: `${id}.md`,
  result: steps.some((s) => s.status === 'failed') ? 'failed' : 'passed',
  ms: 1,
  steps,
  ...extra,
});

test("evidence names an action whose frame equals the step before's, and frames taken with a system view in front", () => {
  const frames: Record<string, string> = { '/f/1.avif': 'a', '/f/2.avif': 'a', '/f/3.avif': 'b', '/f/4.avif': 'b' };
  const runs = [
    {
      label: 'ios',
      dir: '/f',
      reports: [
        report(
          'drawer',
          [
            { step: 'app.see "Home"', status: 'passed', ms: 1, screenshot: '/f/1.avif' },
            { step: 'app.press 390,450', status: 'passed', ms: 1, screenshot: '/f/2.avif' },
            { step: 'app.press #menu', status: 'passed', ms: 1, screenshot: '/f/3.avif' },
            { step: 'app.see "Menu"', status: 'passed', ms: 1, screenshot: '/f/4.avif' },
          ],
          {
            warnings: [
              `${FRAME_NOT_APP} at step 3 (app.press #menu): the app was inactive, so a system view or another app is in front`,
              `${FRAME_MOVING} at step 4 (app.see "Menu"): the host's screen still moved 1.5 s after the step, so the frame is of a moment`,
              `${FRAME_UNCHANGED} at step 3 (app.press #menu): the app's screen read as before the step 1000 ms after it`,
            ],
          },
        ),
      ],
    },
  ];
  const suspects = suspectFrames(runs, (f) => frames[f]);
  assert.equal(suspects.length, 4, suspects.join('\n'));
  assert.match(suspects[3]!, /^ios drawer: frame unchanged after an action at step 3/);
  assert.match(suspects[0]!, /^ios drawer step 2 \(app\.press 390,450\): same frame as the step before/);
  assert.match(suspects[1]!, /^ios drawer: frame not of the app at step 3/);
  assert.match(suspects[2]!, /^ios drawer: frame of a moving screen at step 4/);
});

test('evidence answers a line per case with its result on each target and where a failure was', () => {
  const ok = report('login', [{ step: 'app.press #go', status: 'passed', ms: 1 }]);
  const broke = report('login', [
    { step: 'app.press #go', status: 'passed', ms: 1 },
    { step: 'app.see "Welcome"', status: 'failed', ms: 1, error: 'not on screen: Welcome\nmore' },
  ]);
  assert.deepEqual(
    caseResults([
      { label: 'ios', dir: '', reports: [ok] },
      { label: 'android', dir: '', reports: [broke] },
    ]),
    ['login: ios ✅ · android ❌ — android step 2: not on screen: Welcome'],
  );
});

test('a run with more hosts at once than the machine has cores says so, with the jobs that fit', () => {
  assert.equal(hostsLoadNote(8, 1, 10), undefined);
  assert.equal(hostsLoadNote(10, 2, 10), undefined);
  assert.equal(
    hostsLoadNote(24, 2, 10),
    '⚠ 24 hosts at once on 10 cores: past about one host per core more jobs add no speed, only slower cases and more second attempts; keep the hosts of all targets at 10 or below, jobs 5 here, or run the targets one after the other',
  );
  assert.match(hostsLoadNote(12, 1, 10)!, /^⚠ 12 hosts at once on 10 cores: .*; keep jobs at 10 or below$/);
  // Filmed, each host also encodes its film: a quarter as many fit.
  assert.equal(hostsLoadNote(2, 1, 10, true), undefined);
  assert.equal(
    hostsLoadNote(8, 1, 10, true),
    '⚠ 8 filmed hosts at once on 10 cores: past a filmed host per four cores (each also encodes its film) more jobs add no speed, only slower cases and more second attempts; keep jobs at 2 or below',
  );
  assert.match(hostsLoadNote(4, 2, 10, true)!, /keep the hosts of all targets at 2 or below, jobs 1 here/);
});

test('the hosts of targets side by side are counted as each really starts them, and the jobs advised are the most that fit', () => {
  // ios and android with 95 cases each and headless with 2, at jobs 5: 12 hosts, not 15.
  assert.equal(hostsAtOnce(5, [95, 95, 2]), 12);
  // On 10 cores jobs 4 starts 10 hosts and ran in 160 s; the old advice, jobs 3 (10 / 3 targets), took 181 s.
  assert.equal(jobsThatFit([95, 95, 2], 10), 4);
  assert.match(fastsimFacts(10)[0]!, /on these 10 cores, `jobs` up to 10 on one target, 5 on two at once/);
  assert.match(fastsimFacts(10)[0]!, /; a filmed run \(evidence, --video\) up to 2$/);
  assert.equal(hostsLoadNote(hostsAtOnce(4, [95, 95, 2]), 3, 10, false, 4), undefined);
  assert.match(
    hostsLoadNote(hostsAtOnce(5, [95, 95, 2]), 3, 10, false, jobsThatFit([95, 95, 2], 10))!,
    /^⚠ 12 hosts at once on 10 cores: .*, jobs 4 here, or run the targets one after the other$/,
  );
  // Never more jobs than the largest target has cases, nor fewer than one.
  assert.equal(jobsThatFit([3, 3], 32), 3);
  assert.equal(jobsThatFit([50, 50, 50], 2), 1);
});

test('status names the variables the source reads beside __DEV__', () => {
  const root = tmp('lynkeus-gates-');
  write(root, {
    'app/sandbox.ts':
      "export const sandbox = __DEV__ || process.env.TEST_BUILD === '1';\nexport const menu = process.env.MENU || __DEV__;\nconst both = __DEV__ && process.env.NEVER;\n",
  });
  assert.deepEqual(devGates(root), [], 'no git repository');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  assert.deepEqual(devGates(root), ['TEST_BUILD=1', 'MENU=1']);
  assert.match(fastsimFacts(10, devGates(root))[1]!, /This app's source reads TEST_BUILD=1, MENU=1 beside `__DEV__`$/);
});

test("evidence's summary says the run stopped and how many cases it never ran, not only answer.txt", () => {
  const run = [
    '  ⚠ checkout is flaky on fastsim:android: 1 of its last 2 runs failed or needed a second chance',
    'fastsim:ios 131/133 passed · fastsim:android 64/65 passed, 68 not run',
    "a failure's screen and requests: run that target again alone, or with verbose",
    "⏹ stopped (the run's budget of 1500 s ran out): no step starts after it, and every host a target started is stopped",
    'not run: social-03 (fastsim:android), social-04 (fastsim:android); run them with `--left` (`left: true` over MCP), or give budget more seconds',
  ].join('\n');
  assert.deepEqual(unrunLines(run), [
    'fastsim:ios 131/133 passed · fastsim:android 64/65 passed, 68 not run',
    "⏹ stopped (the run's budget of 1500 s ran out): no step starts after it, and every host a target started is stopped",
    'not run: social-03 (fastsim:android), social-04 (fastsim:android); run them with `--left` (`left: true` over MCP), or give budget more seconds',
  ]);
  assert.deepEqual(unrunLines('fastsim:ios 133/133 passed'), []);
});

test('evidence and the count lines say a case passed on its second attempt, and why the first failed', async () => {
  const { onRetry } = await import('../cases/onTargets.js');
  const ok = report('send-money', [{ step: 'app.press #go', status: 'passed', ms: 1 }]);
  const again = { ...ok, retried: true, firstTry: 'the first try failed at step 1 app.press #go: not on screen: "#go"' };
  assert.deepEqual(
    caseResults([
      { label: 'ios', dir: '', reports: [again] },
      { label: 'android', dir: '', reports: [ok] },
    ]),
    ['send-money: ios ✅ (2nd attempt) · android ✅ — ios: the first try failed at step 1 app.press #go: not on screen: "#go"'],
  );
  assert.equal(onRetry([again, ok]), ' (1 on the 2nd attempt)');
  assert.equal(onRetry([ok]), '');
});

test('a devDependency with no native code asks setup for no new build', async () => {
  const { buildKey } = await import('../commands/setup.js');
  const root = tmp('lynkeus-buildkey-');
  write(root, {
    'package.json': JSON.stringify({ dependencies: { expo: '55' } }),
    'node_modules/jest/package.json': '{}',
    'node_modules/native-tool/ios/Tool.m': '',
  });
  const device = { platform: 'ios' as const, id: UDID, name: 'iPhone', type: 'simulator' as const, only: true };
  const before = buildKey(root, device);
  write(root, { 'package.json': JSON.stringify({ dependencies: { expo: '55' }, devDependencies: { jest: '29' } }) });
  assert.equal(buildKey(root, device), before);
  write(root, { 'package.json': JSON.stringify({ dependencies: { expo: '55' }, devDependencies: { 'native-tool': '1' } }) });
  assert.notEqual(buildKey(root, device), before);
});

test('setup installs a bare app’s CocoaPods before its iOS build when they are missing or lack the agent, with Bundler when there is a Gemfile', async () => {
  const root = tmp('lynkeus-bare-pods-');
  write(root, {
    'package.json': JSON.stringify({ name: 'reading', dependencies: { 'react-native': '0.88.1', 'lynkeus-agent': '0.7.7' } }),
    'node_modules/lynkeus-agent/package.json': JSON.stringify({ name: 'lynkeus-agent', version: '0.7.7' }),
    'node_modules/lynkeus-agent/Lynkeus.podspec': '',
    'index.js': "import { auto } from 'lynkeus-agent/auto'\nauto({ token: process.env.LYNKEUS_TOKEN })\n",
    '.lynkeus/token': 'secret',
    Gemfile: "gem 'cocoapods'\n",
    'ios/Podfile': "target 'Reading' do\nend\n",
    'babel.config.js': "module.exports = { presets: ['module:@react-native/babel-preset'], plugins: ['lynkeus-agent/babel'] };\n",
  });
  assert.equal(podsStale(root), 'ios/Pods is missing');
  // Installed before init added the agent: in step, and without it.
  const lock = 'PODS:\n  - boost (1.84.0)\n  - React-Core (0.88.1)\n';
  write(root, { 'ios/Podfile.lock': lock, 'ios/Pods/Manifest.lock': lock });
  assert.equal(podsStale(root), 'ios/Podfile.lock lacks Lynkeus');
  let built = false;
  // The repository before: a file the person was already editing; pod install rewrites the lockfile.
  const deps = fakeDeps({
    answer: (a) =>
      a[0] === 'git'
        ? { code: 0, stdout: ` M src/App.tsx\n${built ? ' M ios/Podfile.lock\n' : ''}` }
        : a.includes('list')
          ? { code: 0, stdout: simulators(true) }
          : a.includes('get_app_container')
            ? { code: 1, stdout: '' }
            : undefined,
    metro: () => true,
    attach: () => (built ? hello : undefined),
    build: () => {
      built = true;
      return 0;
    },
  });
  const result = await runSetup(ctxFor(root, []), {}, deps);
  assert.match(
    result.lines.find((l) => l.step === 'ios build')?.text ?? '',
    /; changed in the repository: ios\/Podfile\.lock \(git diff shows how; keep or revert it\)$/,
  );
  assert.deepEqual(deps.streamed, [
    ['bundle', 'install'],
    ['bundle', 'exec', 'pod', 'install'],
    ['npx', 'react-native', 'run-ios', '--udid', UDID, '--no-packager'],
  ]);
  assert.ok(
    result.lines.some((l) => l.step === 'ios prepare' && l.ok && /lacks Lynkeus: ran bundle install, then bundle exec pod install/.test(l.text)),
    JSON.stringify(result.lines),
  );
  const installed = `${lock}  - Lynkeus (0.7.7):\n    - React-Core\n`;
  write(root, { 'ios/Podfile.lock': installed, 'ios/Pods/Manifest.lock': installed });
  assert.equal(podsStale(root), undefined);
  // A failed install stops setup there and names what to run.
  write(root, { 'ios/Pods/Manifest.lock': lock });
  const failing = fakeDeps({ answer: (a) => (a.includes('list') ? { code: 0, stdout: simulators(true) } : undefined), metro: () => true, build: () => 1 });
  const refused = await runSetup(ctxFor(root, []), {}, failing);
  assert.equal(refused.ok, false);
  assert.match(refused.lines.at(-1)!.text, /out of step with ios\/Podfile\.lock, and `bundle install` in .* exited 1: run it there yourself, then setup again/);
});

test('frames of one case on two targets that differ by a band one draws are named; alike frames are not', async () => {
  // A list of rows, and the same list under a 12-row header.
  const list = Array.from({ length: 160 }, (_, i) => (i % 20 < 10 ? 240 : 90));
  const header = [...Array.from({ length: 12 }, () => 200), ...list.slice(0, 148)];
  assert.equal(bandShift(list, list), undefined);
  assert.equal(bandShift(list, header), 12);
  const profiles: Record<string, number[]> = { 'host/genres/03.png': list, 'emu/genres/03.png': header, 'host/genres/02.png': list, 'emu/genres/02.png': list };
  const report = (dir: string): CaseReport =>
    ({
      id: 'genres',
      file: 'genres.md',
      result: 'passed',
      ms: 10,
      steps: [
        { step: 'app.signedIn', status: 'passed', ms: 1 },
        { step: 'app.see #genres', status: 'passed', ms: 1, screenshot: `${dir}/genres/02.png` },
        { step: 'app.press #genre-fantasy', status: 'passed', ms: 1, screenshot: `${dir}/genres/03.png` },
      ],
    }) as CaseReport;
  const run = (label: string, dir: string) => ({ label, dir, reports: [report(dir)] });
  const said = await bandSuspects([run('fastsim:android', 'host'), run('android', 'emu')], async (f) => profiles[f]);
  assert.equal(said.length, 1);
  assert.match(
    said[0]!,
    /^genres step 3: the screen sits 8% lower on android than on fastsim:android, as if a band \(a navigation header, a bar\) is drawn on android and not on fastsim:android/,
  );
  // Across platforms only a band as tall as a header counts: 12 rows is not, 19 (the real header's) is.
  assert.deepEqual(await bandSuspects([run('fastsim:ios', 'host'), run('android', 'emu')], async (f) => profiles[f]), []);
  profiles['emu/genres/03.png'] = [...Array.from({ length: 19 }, () => 200), ...list.slice(0, 141)];
  assert.equal((await bandSuspects([run('fastsim:ios', 'host'), run('android', 'emu')], async (f) => profiles[f])).length, 1);
});

test('an app with Expo modules whose own scripts run React Native’s CLI builds and bundles with React Native’s, and installs pods with its own script', () => {
  const app = tmp('lynkeus-expo-modules-');
  write(app, {
    'package.json': JSON.stringify({
      dependencies: { expo: '55.0.23', 'react-native': '0.83.9' },
      scripts: { start: 'react-native start --host 127.0.0.1', ios: 'react-native run-ios', 'pod-install': 'cd ios && RCT_NEW_ARCH_ENABLED=1 pod install' },
    }),
    'app.json': JSON.stringify({ name: 'ChatApp', expo: { scheme: 'chatapp' } }),
    'ios/Podfile': '',
    Gemfile: '',
  });
  assert.equal(isExpo(app), false);
  const sim = { platform: 'ios' as const, id: UDID, name: 'iPhone 17 Pro', type: 'simulator' as const, only: true };
  assert.deepEqual(reactNative.devBuild!(app, sim), ['npx', 'react-native', 'run-ios', '--udid', UDID, '--no-packager']);
  assert.deepEqual(reactNative.bundler!(app, { port: 8081, resetCache: false }), ['npx', 'react-native', 'start', '--port', '8081']);
  assert.deepEqual(reactNative.beforeBuild!(app, sim), [{ argv: ['npm', 'run', 'pod-install'], cwd: app, why: 'ios/Pods is missing' }]);
  // An Expo app says so in its scripts, or says nothing either way.
  const expo = tmp('lynkeus-expo-app-');
  write(expo, {
    'package.json': JSON.stringify({ dependencies: { expo: '55.0.5', 'react-native': '0.83.2' }, scripts: { start: 'expo start', ios: 'expo run:ios' } }),
  });
  assert.equal(isExpo(expo), true);
  const silent = tmp('lynkeus-expo-silent-');
  write(silent, { 'package.json': JSON.stringify({ dependencies: { expo: '55.0.5', 'react-native': '0.83.2' } }) });
  assert.equal(isExpo(silent), true);
});

test('an action whose navigation lands after its frame is not called one that changed nothing', () => {
  const frames: Record<string, string> = { '/g/1.avif': 'list', '/g/2.avif': 'list', '/g/3.avif': 'channel', '/g/4.avif': 'channel', '/g/5.avif': 'channel' };
  const run = (steps: CaseReport['steps']) => [
    { label: 'ios', dir: '/g', reports: [{ id: 'open', file: 'open.md', result: 'passed', ms: 1, steps } as CaseReport] },
  ];
  // The press's frame still shows the list; the wait after it shows the channel: the press did change the screen.
  const later = suspectFrames(
    run([
      { step: 'app.see #inbox', status: 'passed', ms: 1, screenshot: '/g/1.avif' },
      { step: 'app.press #general', status: 'passed', ms: 1, screenshot: '/g/2.avif' },
      { step: 'app.wait #channel.screen', status: 'passed', ms: 1, screenshot: '/g/3.avif' },
    ]),
    (f) => frames[f],
  );
  assert.deepEqual(later, []);
  // A press after which nothing ever changed is still named.
  const nothing = suspectFrames(
    run([
      { step: 'app.see #channel', status: 'passed', ms: 1, screenshot: '/g/4.avif' },
      { step: 'app.press #nowhere', status: 'passed', ms: 1, screenshot: '/g/5.avif' },
    ]),
    (f) => frames[f],
  );
  assert.equal(nothing.length, 1);
});

test("the folder a Metro serves is read from its status page; Expo's, which does not say, is not called foreign", async () => {
  const say = (root?: string) =>
    http.createServer((_req, res) => {
      if (root) res.setHeader('X-React-Native-Project-Root', root);
      res.end('packager-status:running');
    });
  for (const root of ['/work/other', undefined]) {
    const server = say(root);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      assert.equal(await metroRootOn(port), root);
    } finally {
      server.close();
    }
  }
  assert.match(foreignMetro('/work/app', '/work/other', 8081) ?? '', /^port 8081 is held by a Metro serving \/work\/other, not this app \(\/work\/app\)/);
  assert.equal(foreignMetro('/work/repo/apps/shop', '/work/repo', 8081), undefined);
  assert.equal(foreignMetro('/work/app', undefined, 8081), undefined);
  // Only a device target loads the app from Metro: a project on FastSim or headless alone is never told about one.
  assert.equal(needsMetro(['fastsim:ios', 'fastsim:android']), false);
  assert.equal(needsMetro(['headless', 'fastsim:ios']), false);
  assert.equal(needsMetro(['fastsim:ios', 'ios']), true);
  assert.equal(needsMetro(undefined), true);
});

register(evidenceCommands);
register(caseCommands);

test('evidence takes jobs where cases can run side by side, and says why not on the attached app', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-evidence-jobs-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app' }));
  const base = { root, config: {}, err: () => undefined, graph: () => ({}) as never, device: () => Promise.reject(new Error('no app')) } as unknown as Ctx;
  const attached = await execute(['evidence', '--jobs', '4', '--out', path.join(root, 'out')], base);
  assert.equal(attached.code, 2);
  assert.match(attached.text ?? '', /jobs needs on \(a FastSim or headless target\) or host/);
  assert.equal((await execute(['evidence', '--jobs', '0', '--host', '--out', path.join(root, 'out')], base)).code, 2);
});

test('evidence names the targets that kept no frame of any step', async () => {
  const { noFrames } = await import('../commands/evidence.js');
  const run = (label: string, screenshot?: string) =>
    ({ label, dir: '/out', reports: [{ id: 'a', steps: [{ step: 'app.press #x', status: 'passed', screenshot }] }] }) as never;
  assert.deepEqual(noFrames([run('headless'), run('fastsim:ios', '/out/1.png')]), ['headless']);
  assert.deepEqual(noFrames([{ label: 'headless', dir: '/out', reports: [] }]), []);
});

test('evidence on a case file that does not exist leads with it and gives no frames verdict', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-evidence-missing-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app' }));
  const base = { root, config: {}, err: () => undefined, graph: () => ({}) as never, device: () => Promise.reject(new Error('no app')) } as unknown as Ctx;
  const r = await execute(['evidence', path.join(root, 'cases', 'gone.md'), '--out', path.join(root, 'out')], base);
  assert.equal(r.code, 1);
  assert.match(r.text ?? '', /^✗ evidence: no such case file: .*gone\.md/);
  assert.doesNotMatch(r.text ?? '', /none looks wrong/);
  assert.match(r.text ?? '', /no case ran/);
});

test('a run says the machine slept when its clock jumped, and nothing when it did not', () => {
  let now = 1_000_000;
  const awake = sleepWatch(5000, () => now);
  now += 6000;
  assert.equal(awake(), undefined);
  const slept = sleepWatch(5000, () => now);
  now += 600_000;
  assert.match(slept() ?? '', /this machine slept during the run \(595 s from \d\d:\d\d\)/);
});
