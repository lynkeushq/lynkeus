import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { Screen } from 'lynkeus-protocol';

import { headlessRecord, markHeadlessRendered } from '../cases/flakes.js';
import { freePorts } from '../cases/portClaim.js';
import { agentInstallCommand, headlessSpecs, importStyle, managerCommand, mountAgent, type PathProbe } from '../commands/init.js';
import { caseCommands } from '../commands/cases.js';
import { proposeCasesTargets } from '../commands/headless.js';
import { fastsimRefusal } from '../commands/fastsim.js';
import type { TargetName } from '../cases/onTargets.js';
import { appPlatforms, proposeTargets, runTargets, targetGap } from '../commands/runTargets.js';
import { ensureLynkeusIgnore, loadConfig, LYNKEUS_GITIGNORE } from '../config.js';
import { CLI_VERSION } from '../device/agentVersion.js';
import { appIdsOf, finishDevMenuOnboarding, onboardedPrefs, usesDevClient } from '../device/devMenu.js';
import type { DeviceInfo } from '../device/devices.js';
import { type Device, describeScreen, keepLogBoxOut, logboxDismissed, logboxNote, nativeCover } from '../device/driver.js';
import { register } from '../registry.js';
import { reactNative } from '../runtimes/react-native/index.js';
import { execute } from '../runtime.js';

const tmp = (prefix: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const write = (root: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
};

/** A pnpm 9 project as `pnpm install` leaves it, with no packageManager in package.json (Ignite's template). */
const pnpmApp = (extra: Record<string, string> = {}) => {
  const root = tmp('lynkeus-pnpm-');
  write(root, {
    'package.json': JSON.stringify({ name: 'shop', dependencies: { expo: '55.0.5' } }),
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'node_modules/.modules.yaml': 'hoistPattern:\n  - "*"\nlayoutVersion: 5\nnodeLinker: hoisted\npackageManager: pnpm@9.15.9\npendingBuilds: []\n',
    ...extra,
  });
  return root;
};

const probe = (pnpms: ReturnType<PathProbe['pnpms']>, corepack = true): PathProbe => ({ pnpms: () => pnpms, corepack: () => corepack });

test('a pnpm project is run with the pnpm that made its node_modules, not the latest corepack fetches', () => {
  const root = pnpmApp();
  // Only corepack's shim on PATH: it would download the latest pnpm, whose other major refuses this node_modules.
  assert.deepEqual(managerCommand(root, probe([{ file: '/node/bin/pnpm', corepack: true }])), ['corepack', 'pnpm@9.15.9']);
  assert.deepEqual(managerCommand(root, probe([{ file: '/node/bin/pnpm', corepack: true }], false)), ['npx', '--yes', 'pnpm@9.15.9']);
  // A pnpm of the same major on PATH (mise, Homebrew) is used as it is, even behind corepack's shim.
  assert.deepEqual(
    managerCommand(
      root,
      probe([
        { file: '/node/bin/pnpm', corepack: true },
        { file: '/mise/shims/pnpm', corepack: false, version: '9.12.0' },
      ]),
    ),
    ['/mise/shims/pnpm'],
  );
  assert.deepEqual(managerCommand(root, probe([{ file: '/opt/pnpm', corepack: false, version: '10.4.0' }])), ['corepack', 'pnpm@9.15.9']);
});

test('a project that names its package manager, or another manager, is left to it', () => {
  const declared = pnpmApp({ 'package.json': JSON.stringify({ name: 'shop', packageManager: 'pnpm@10.4.0' }) });
  assert.deepEqual(managerCommand(declared, probe([])), ['pnpm']);
  const npm = tmp('lynkeus-npm-');
  write(npm, { 'package.json': '{}', 'package-lock.json': '{}' });
  assert.deepEqual(managerCommand(npm, probe([])), ['npm']);
});

test('the agent is added at this CLI’s version with the project’s manager, not through Expo’s installer', () => {
  const command = agentInstallCommand(pnpmApp(), probe([{ file: '/node/bin/pnpm', corepack: true }]));
  assert.deepEqual(command, ['corepack', 'pnpm@9.15.9', 'add', `lynkeus-agent@${CLI_VERSION}`]);
  const npm = tmp('lynkeus-npm-');
  write(npm, { 'package.json': JSON.stringify({ dependencies: { expo: '55.0.5' } }), 'package-lock.json': '{}' });
  assert.deepEqual(agentInstallCommand(npm), ['npm', 'install', `lynkeus-agent@${CLI_VERSION}`]);
});

test('the headless packages are pinned: lynkeus-headless to the CLI, jest-expo to the SDK’s range', () => {
  const root = pnpmApp({ 'node_modules/expo/package.json': '{"name":"expo"}', 'node_modules/expo/bundledNativeModules.json': '{"jest-expo":"~55.0.9"}' });
  assert.deepEqual(headlessSpecs(root, ['jest', 'lynkeus-headless', 'jest-expo']), ['jest', `lynkeus-headless@${CLI_VERSION}`, 'jest-expo@~55.0.9']);
});

test('init does not mount the agent when installing it failed: the app would not build', () => {
  const root = tmp('lynkeus-failed-');
  const index = "import { AppRegistry } from 'react-native'\nAppRegistry.registerComponent('demo', () => () => null)\n";
  write(root, { 'package.json': JSON.stringify({ name: 'demo' }), 'package-lock.json': '{}', 'index.js': index });
  const bin = tmp('lynkeus-bin-');
  fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\necho "npm error code E404" >&2\necho "npm error 404 Not Found - lynkeus-agent" >&2\nexit 1\n', {
    mode: 0o755,
  });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try {
    const lines = reactNative.init(root, { install: true, headless: false });
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /could not install lynkeus-agent .*404 Not Found.*not mounted until it is installed/);
    assert.equal(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), index);
    assert.ok(!fs.existsSync(path.join(root, '.lynkeus', 'token')));
  } finally {
    process.env.PATH = saved;
  }
});

test('the mount follows the entry’s quotes and semicolons, after a multi-line import', () => {
  assert.deepEqual(importStyle('import "a"\nimport { b } from "b" // why\n'), { quote: '"', semi: false, tight: false });
  assert.deepEqual(importStyle("import a from 'a';\nimport 'b';\n"), { quote: "'", semi: true, tight: false });
  const root = tmp('lynkeus-quotes-');
  write(root, {
    'package.json': JSON.stringify({ name: 'shop', dependencies: { expo: '55.0.5' } }),
    'index.tsx': 'import "@expo/metro-runtime"\nimport {\n  registerRootComponent,\n} from "expo"\n\nregisterRootComponent(App)\n',
  });
  mountAgent(root);
  const text = fs.readFileSync(path.join(root, 'index.tsx'), 'utf8');
  assert.match(text, /^import \{ auto \} from "lynkeus-agent\/auto"$/m);
  assert.match(text, /^auto\(\{ token: process\.env\.EXPO_PUBLIC_LYNKEUS_TOKEN \}\)$/m);
  assert.ok(text.indexOf('} from "expo"') < text.indexOf('lynkeus-agent/auto'));
});

test('an Expo app whose .gitignore lacks .env*.local gets the line; one that has it is left alone', () => {
  const ignite = tmp('lynkeus-ignite-');
  write(ignite, {
    'package.json': JSON.stringify({ name: 'shop', dependencies: { expo: '55.0.5' } }),
    'index.js': "import 'expo'\n",
    '.gitignore': 'node_modules/\n.expo/*\n',
  });
  const notes = mountAgent(ignite);
  assert.ok(notes.includes('added .env*.local to .gitignore, so the token in .env.local stays out of git'));
  assert.match(fs.readFileSync(path.join(ignite, '.gitignore'), 'utf8'), /^node_modules\/\n\.expo\/\*\n\n# .*\n\.env\*\.local\n$/);
  const expo = tmp('lynkeus-expo-template-');
  write(expo, {
    'package.json': JSON.stringify({ name: 'shop', dependencies: { expo: '55.0.5' } }),
    'index.js': "import 'expo'\n",
    '.gitignore': '# local env files\n.env*.local\n',
  });
  assert.ok(mountAgent(expo).includes('.gitignore already keeps .env.local out of git'));
  assert.equal(fs.readFileSync(path.join(expo, '.gitignore'), 'utf8'), '# local env files\n.env*.local\n');
});

test('.lynkeus keeps out of git everything but what a team shares', () => {
  const root = tmp('lynkeus-ignore-');
  execFileSync('git', ['init', '-q'], { cwd: root });
  // A project set up before: its .gitignore kept only the token out.
  write(root, { '.lynkeus/.gitignore': 'token\n' });
  ensureLynkeusIgnore(root);
  assert.equal(fs.readFileSync(path.join(root, '.lynkeus/.gitignore'), 'utf8'), LYNKEUS_GITIGNORE);
  const files = [
    'token',
    'runs/2026-11-26/run.json',
    'fastsim-ios/app.js',
    'jest-cache/abc/x',
    'flakes.json',
    'graph.json',
    'screens/Home.json',
    'snapshots/home.tree.txt',
    'funnels/signup.json',
    'lint/home.json',
    'lint.json',
  ];
  write(root, Object.fromEntries(files.map((f) => [`.lynkeus/${f}`, '{}'])));
  const ignored = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3))
    .sort();
  assert.deepEqual(ignored, [
    '.lynkeus/.gitignore',
    '.lynkeus/funnels/signup.json',
    '.lynkeus/lint.json',
    '.lynkeus/lint/home.json',
    '.lynkeus/snapshots/home.tree.txt',
  ]);
  // One the project wrote itself keeps its lines, and the token out.
  write(root, { '.lynkeus/.gitignore': 'runs/\n' });
  ensureLynkeusIgnore(root);
  assert.equal(fs.readFileSync(path.join(root, '.lynkeus/.gitignore'), 'utf8'), 'runs/\ntoken\n');
});

test('hosts side by side get free driver ports, past the one an attached app dials', async () => {
  const dir = tmp('lynkeus-ports-');
  const busy = net.createServer();
  const taken = await new Promise<number>((resolve) => busy.listen(0, '127.0.0.1', () => resolve((busy.address() as net.AddressInfo).port)));
  try {
    fs.writeFileSync(path.join(dir, `lynkeus-port-${taken + 2}.pid`), '1');
    const ports = await freePorts(2, taken - 1, dir);
    assert.equal(ports.length, 2);
    assert.ok(!ports.includes(taken) && !ports.includes(taken + 2) && ports.every((p) => p > taken - 1));
  } finally {
    busy.close();
  }
});

const sim: DeviceInfo = { id: 'AAAA-1111', name: 'iPhone 17 Pro', platform: 'ios', type: 'simulator', connected: true };
const emulator: DeviceInfo = { id: 'emulator-5554', name: 'emulator-5554', platform: 'android', type: 'emulator', connected: true };
const headlessReady = { what: 'headless', ok: true };

test('status lists where cases run, reverses Android to the port, and marks what is missing without a ✓', () => {
  const none = runTargets({ port: 8123, simulators: [], android: [], headless: { what: 'h', ok: false, fix: 'init' }, fastsim: [] });
  assert.ok(none.checks.every((c) => !c.ok && c.optional));
  assert.match(none.checks.find((c) => c.what.startsWith('Lynkeus FastSim'))!.what, /not installed/);
  assert.match(
    none.advice,
    /^write cases on .*; a case is done when `case run --on targets` passes on the targets the project declared \(cases\.targets\); in CI: headless/,
  );
  const up = runTargets({
    attached: 'shop',
    port: 8200,
    simulators: [sim],
    android: [{ ...emulator, reversed: true }],
    headless: headlessReady,
    fastsim: [{ version: '0.9.0', variant: 'ios' }],
  });
  assert.deepEqual(
    up.checks.map((c) => `${c.ok ? '✓' : '○'} ${c.what}`),
    [
      '✓ iOS Simulator: iPhone 17 Pro (booted, AAAA-1111)',
      '✓ Android emulator: emulator-5554 (adb reverse tcp:8200 done)',
      '✓ headless, in Node with no simulator: ready',
      '✓ Lynkeus FastSim: 0.9.0, ios',
    ],
  );
  assert.equal(
    up.advice,
    'write cases on FastSim; a case is done when `case run --on targets` passes on the targets the project declared (cases.targets); in CI: FastSim hosts side by side (`case run --jobs <n> --host-command`, see its README)',
  );
});

test('status and case run --on ios tell the same Simulator facts: a failed simctl is not "none booted", one shut down since is named', async () => {
  const unknown = runTargets({
    port: 8123,
    simulators: [],
    simulatorsError: 'xcrun: error: unable to find utility "simctl"',
    android: [],
    headless: headlessReady,
    fastsim: [],
  });
  assert.equal(unknown.checks[0]!.what, 'iOS Simulator: not known (xcrun simctl failed: xcrun: error: unable to find utility "simctl")');
  const { noSimulatorBooted } = await import('../device/devices.js');
  assert.equal(noSimulatorBooted(undefined), 'no iOS Simulator is booted (xcrun simctl lists none)');
  assert.match(
    noSimulatorBooted({ at: new Date(2026, 11, 6, 15, 49, 2).getTime(), devices: [sim] }),
    /^no iOS Simulator is booted now \(xcrun simctl lists none\): iPhone 17 Pro \(AAAA-1111\) was booted when Lynkeus asked at 15:49:02, and has been shut down since$/,
  );
});

test('status shows the declared targets and whether each runs here, or proposes them from FastSim and the app', () => {
  const facts = {
    port: 8123,
    simulators: [sim],
    android: [],
    headless: { what: 'h', ok: false, fix: '`lynkeus headless init`' },
    fastsim: [{ version: '0.9.0', variant: 'darwin-arm64-ios' }],
  };
  const declared = runTargets({
    ...facts,
    targets: { declared: ['ios', 'fastsim:ios', 'fastsim:android', 'headless'], platforms: ['ios', 'android'], kits: ['ios'], bundles: ['ios'] },
  });
  assert.deepEqual(
    declared.declared.map((c) => `${c.ok ? '✓' : '○'} ${c.what}${c.fix ? ` — ${c.fix}` : ''}`),
    [
      '✓ ios: available here',
      '✓ fastsim:ios: available here',
      '○ fastsim:android: not available here — Lynkeus FastSim for android not installed (`lynkeus fastsim install --platform android`)',
      '○ headless: not available here — not set up (`lynkeus headless init`)',
    ],
  );
  assert.match(
    declared.advice,
    /a case is done when `case run --on targets` passes on the project's targets \(ios, fastsim:ios, fastsim:android, headless\); in CI: `lynkeus ci` runs the declared fastsim:ios, fastsim:android, headless \(ios need a device\)$/,
  );
  const proposing = runTargets({ ...facts, targets: { declared: undefined, platforms: ['ios', 'android'], kits: ['ios'], bundles: [] } });
  assert.equal(proposing.declared.length, 1);
  assert.match(
    proposing.declared[0]!.fix ?? '',
    /^propose \["fastsim:ios","fastsim:android"\] .* set "cases": \{ "targets": \["fastsim:ios","fastsim:android"\] \} in lynkeus\.config\.json$/,
  );
  assert.match(proposing.advice, /none are declared: ask the person which matter \(proposed: \["fastsim:ios","fastsim:android"\]\)/);
  const wrong = runTargets({
    ...facts,
    targets: { declared: 'cases.targets in lynkeus.config.json: web is not a target', platforms: ['ios'], kits: [], bundles: [] },
  });
  assert.equal(wrong.declared[0]!.ok, false);
  assert.equal(targetGap('ios', { ...facts, simulators: undefined }), 'not asked (--offline)');
  // No bundle yet is no gap: the first run makes it, and status says so.
  const unbundled = { ...facts, targets: { declared: ['fastsim:ios'] as TargetName[], platforms: ['ios' as const], kits: ['ios' as const], bundles: [] } };
  assert.equal(targetGap('fastsim:ios', unbundled), undefined);
  assert.equal(
    runTargets(unbundled).declared[0]?.what,
    'fastsim:ios: available here, and the first run makes its bundle in .lynkeus/fastsim-ios (about 1-2 min)',
  );
});

test('the proposed targets: FastSim for each of the app platforms when installed, else headless and the device platforms', () => {
  assert.deepEqual(proposeTargets({ fastsim: ['android'], platforms: ['ios', 'android'] }), ['fastsim:ios', 'fastsim:android']);
  assert.deepEqual(proposeTargets({ fastsim: [], platforms: ['android'] }), ['headless', 'android']);
  const root = tmp('lynkeus-platforms-');
  assert.deepEqual(appPlatforms(root), ['ios', 'android']);
  fs.mkdirSync(path.join(root, 'android'));
  assert.deepEqual(appPlatforms(root), ['android']);
});

test('init proposes cases.targets and writes them only when told, keeping the rest of the config; case init keeps them', async () => {
  const root = tmp('lynkeus-init-targets-');
  assert.equal(proposeCasesTargets(root, {}, []), undefined);
  write(root, { 'package.json': '{}', 'ios/Podfile': '', 'lynkeus.config.json': JSON.stringify({ port: 8200 }) });
  // Where a case must pass is the person's call, as status says: proposed, not written.
  const proposed = proposeCasesTargets(root, { port: 8200 }, []);
  assert.match(proposed ?? '', /^cases\.targets: none declared; proposed \["headless","ios"\] .*ask them, then write it \(`lynkeus init --targets proposed`/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'lynkeus.config.json'), 'utf8')), { port: 8200 });
  assert.match(proposeCasesTargets(root, { port: 8200 }, [], 'headless,watch') ?? '', /^cases\.targets: not written, watch is not a target/);
  const said = proposeCasesTargets(root, { port: 8200 }, [], 'proposed');
  assert.match(said ?? '', /^wrote "cases": \{ "targets": \["headless","ios"\] \} to lynkeus\.config\.json: .*, as proposed from/);
  const written = JSON.parse(fs.readFileSync(path.join(root, 'lynkeus.config.json'), 'utf8'));
  assert.deepEqual(written, { port: 8200, cases: { targets: ['headless', 'ios'] } });
  assert.equal(proposeCasesTargets(root, written, []), undefined);
  assert.match(proposeCasesTargets(root, written, [], 'ios') ?? '', /^wrote "cases": \{ "targets": \["ios"\] \}/);
  proposeCasesTargets(root, written, [], 'headless,ios');
  register([...caseCommands]);
  const caseInit = await execute(['case', 'init'], {
    root,
    config: loadConfig(root),
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => {
      throw new Error('no app');
    },
  });
  assert.match(caseInit.text ?? '', /added cases to lynkeus\.config\.json/);
  const after = JSON.parse(fs.readFileSync(path.join(root, 'lynkeus.config.json'), 'utf8'));
  assert.deepEqual(after.cases.targets, ['headless', 'ios']);
  assert.equal(after.cases.dir, 'cases');
});

test('case init names the configured folder in what it says, the reference it writes and the fixtures command', async () => {
  const root = tmp('lynkeus-case-init-dir-');
  write(root, { 'package.json': '{}', 'lynkeus.config.json': JSON.stringify({ cases: { dir: 'qa/e2e' } }) });
  const { text } = await execute(['case', 'init'], {
    root,
    config: loadConfig(root),
    attached: true,
    err: () => undefined,
    graph: () => {
      throw new Error('no graph');
    },
    device: async () => {
      throw new Error('no app');
    },
  });
  assert.match(text ?? '', /next: `lynkeus case run qa\/e2e\/example\.md --dry-run`/);
  assert.match(fs.readFileSync(path.join(root, 'qa/e2e/README.md'), 'utf8'), /`lynkeus case run qa\/e2e\/example\.md` runs one/);
  const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'lynkeus.config.json'), 'utf8'));
  assert.equal(cases.dir, 'qa/e2e');
  assert.equal(cases.fixtures.command, 'node qa/e2e/fixtures.mjs');
});

test('the dev menu is found by expo-dev-client, and the app’s ids from app.json, app.config or the native projects', () => {
  const root = tmp('lynkeus-devmenu-');
  write(root, { 'package.json': JSON.stringify({ dependencies: { 'expo-dev-client': '~55.0.11' } }) });
  assert.ok(usesDevClient(root));
  assert.deepEqual(appIdsOf(root), { ios: undefined, android: undefined });
  write(root, { 'app.json': JSON.stringify({ ios: { bundleIdentifier: 'com.shop' }, android: { package: 'com.shop.android' } }) });
  assert.deepEqual(appIdsOf(root), { ios: 'com.shop', android: 'com.shop.android' });
  assert.deepEqual(appIdsOf(root, 'com.configured'), { ios: 'com.configured', android: 'com.configured' });
  fs.rmSync(path.join(root, 'app.json'));
  write(root, { 'app.config.ts': "export default {\n  ios: {\n    bundleIdentifier: 'com.fromconfig',\n  },\n}\n" });
  write(root, { 'android/app/build.gradle': "android {\n    defaultConfig {\n        applicationId 'com.fromgradle'\n    }\n}\n" });
  assert.deepEqual(appIdsOf(root), { ios: 'com.fromconfig', android: 'com.fromgradle' });
  fs.rmSync(path.join(root, 'app.config.ts'));
  write(root, {
    'ios/Shop.xcodeproj/project.pbxproj': '\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "$(PRODUCT_NAME)";\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.frompbx;\n',
  });
  assert.equal(appIdsOf(root).ios, 'com.frompbx');
  assert.ok(!usesDevClient(tmp('lynkeus-nodevmenu-')));
});

test('the Android dev menu preferences get the onboarding finished and the button hidden, keeping the rest', () => {
  const xml = onboardedPrefs(
    '<?xml version=\'1.0\' encoding=\'utf-8\' standalone=\'yes\' ?>\n<map>\n    <boolean name="motionGestureEnabled" value="false" />\n    <boolean name="isOnboardingFinished" value="false" />\n</map>\n',
  );
  assert.match(xml, /<boolean name="motionGestureEnabled" value="false" \/>/);
  assert.match(xml, /<boolean name="isOnboardingFinished" value="true" \/>/);
  assert.match(xml, /<boolean name="showFab" value="false" \/>/);
  assert.equal(xml.match(/isOnboardingFinished/g)?.length, 1);
  assert.match(onboardedPrefs(''), /^<\?xml.*\n<map>\n {4}<boolean name="isOnboardingFinished" value="true" \/>/);
});

test('on a simulator the dev menu is marked onboarded through simctl, once; a phone is left alone', async () => {
  const bin = tmp('lynkeus-xcrun-');
  const log = path.join(bin, 'log');
  // get_app_container answers (the app is installed); the first read finds nothing set.
  fs.writeFileSync(
    path.join(bin, 'xcrun'),
    `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in\n  *"defaults read"*) [ -f "${bin}/set" ] && echo 1 && exit 0; exit 1 ;;\n  *"defaults write"*) touch "${bin}/set" ;;\nesac\n`,
    { mode: 0o755 },
  );
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try {
    assert.equal(await finishDevMenuOnboarding(sim, { ios: 'com.shop' }), 'done');
    assert.equal(await finishDevMenuOnboarding(sim, { ios: 'com.shop' }), 'already');
    assert.equal(await finishDevMenuOnboarding({ ...sim, type: 'physical' }, { ios: 'com.shop' }), undefined);
    assert.deepEqual(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).slice(0, 4), [
      'simctl get_app_container AAAA-1111 com.shop data',
      'simctl spawn AAAA-1111 defaults read com.shop EXDevMenuIsOnboardingFinished',
      'simctl spawn AAAA-1111 defaults write com.shop EXDevMenuIsOnboardingFinished -bool YES',
      'simctl spawn AAAA-1111 defaults write com.shop EXDevMenuShowFloatingActionButton -bool NO',
    ]);
  } finally {
    process.env.PATH = saved;
  }
});

const screenOf = (elements: Partial<Screen['elements'][number]>[], presenting?: Screen['presenting']): Screen =>
  ({
    route: 'Welcome',
    path: ['Welcome'],
    commit: 1,
    busy: false,
    costMs: 1,
    window: { w: 402, h: 874 },
    presenting,
    elements: elements.map((e, i) => ({ i, kind: 'button', enabled: true, frame: { x: 0, y: i * 50, w: 100, h: 40 }, ...e })),
  }) as Screen;

test('every control covered at once is named as a native view over the app, not just ~covered', () => {
  const covered = screenOf([
    { testId: 'next', covered: true },
    { kind: 'input', testId: 'email', covered: true },
    { kind: 'text', text: 'Welcome' },
  ]);
  assert.match(nativeCover(covered) ?? '', /^a native view outside React Native covers the app/);
  assert.match(describeScreen(covered).split('\n')[1] ?? '', /^! a native view outside React Native covers the app/);
  // One control a touch reaches, or the app's own modal on top: the app is not covered from outside.
  assert.equal(nativeCover(screenOf([{ testId: 'next', covered: true }, { testId: 'back' }])), undefined);
  assert.equal(nativeCover(screenOf([{ testId: 'next', covered: true }], { i: 0, modal: true })), undefined);
  assert.equal(nativeCover(screenOf([{ kind: 'text', text: 'only text' }])), undefined);
});

test("React Native's LogBox over the app is named with the error it shows and the config key that keeps it off", async () => {
  const frame = { x: 0, y: 0, w: 402, h: 874 };
  const inspector = {
    ...screenOf([{ testId: 'next', covered: true }]),
    system: { frame },
    logbox: { shown: 'inspector' as const, level: 'fatal' as const, message: "TypeError: Cannot read property 'name' of undefined\n  in Profile", logs: 2 },
  };
  const note = logboxNote(inspector) ?? '';
  assert.match(
    note,
    /^React Native's LogBox is up \(its full-screen inspector covers the app\) with an error: "TypeError: Cannot read property 'name' of undefined" \(2 logs\)/,
  );
  assert.match(note, /it is the app's own, worth reporting/);
  assert.match(note, /set "logbox": "dismiss" in lynkeus\.config\.json/);
  const lines = describeScreen(inspector).split('\n');
  assert.match(lines[0] ?? '', /\+logbox/);
  assert.match(lines[1] ?? '', /^! React Native's LogBox is up/);
  assert.match(
    logboxNote({ logbox: { shown: 'notification', level: 'warn', message: 'Each child in a list should have a unique "key" prop.', logs: 1 } }) ?? '',
    /notification bar covers the bottom of the app\) with a warning: "Each child/,
  );
  assert.equal(logboxNote(screenOf([{ testId: 'next' }])), undefined);

  const asked: unknown[] = [];
  const device = {
    server: { hello: { commands: ['logbox'] } },
    command: async (_name: string, params?: unknown) => {
      asked.push(params);
      return { dismissed: [{ level: 'error', message: 'Warning: Failed prop type\nstack' }] };
    },
  } as unknown as Device;
  assert.deepEqual(await logboxDismissed(device), ['LogBox showed an error: "Warning: Failed prop type" (closed by "logbox": "dismiss")']);
  assert.deepEqual(await logboxDismissed({ ...device, server: { hello: { commands: [] } } } as unknown as Device), []);
  assert.equal(asked.length, 1);
});

test('"logbox": "dismiss" is asked of the app on every connection that drives it, again at each hello after a relaunch', async () => {
  const { EventEmitter } = await import('node:events');
  const asked: unknown[] = [];
  let wanted = true;
  const server = Object.assign(new EventEmitter(), {
    connected: true,
    hello: { commands: ['logbox'] },
    call: async (name: string, params: unknown) => {
      asked.push([name, params]);
      return {};
    },
  });
  keepLogBoxOut({ server } as unknown as Device, () => wanted);
  assert.deepEqual(asked, [['logbox', { keepOut: true }]]);
  // A relaunch: a new process, whose agent forgot it.
  server.emit('hello', server.hello);
  assert.equal(asked.length, 2);
  // The config read as it is now: taken out, it is not asked any more.
  wanted = false;
  server.emit('hello', server.hello);
  assert.equal(asked.length, 2);
  // An agent without the command is not asked.
  wanted = true;
  server.hello = { commands: [] };
  server.emit('hello', server.hello);
  assert.equal(asked.length, 2);
});

test('a view the app did not draw is named for what Lynkeus can do with it', () => {
  const frame = { x: 0, y: 0, w: 402, h: 874 };
  const alert = {
    ...screenOf([
      { testId: 'delete', covered: true },
      { kind: 'button', text: 'Cancel', system: true },
    ]),
    system: { frame },
  };
  assert.match(nativeCover(alert) ?? '', /its buttons are pressed by their text/);
  const lines = describeScreen(alert).split('\n');
  assert.match(lines[0] ?? '', /\+system/);
  assert.ok(
    lines.some((l) => /^button "Cancel" ~system$/.test(l)),
    lines.join('\n'),
  );
  // Another process draws it (iOS's Save Password prompt): nothing to read, nothing a touch from the app reaches.
  const remote = { ...screenOf([{ testId: 'login', covered: true }, { testId: 'signup' }]), system: { frame } };
  assert.match(nativeCover(remote) ?? '', /drawn by another process.*relaunch the app/);
});

test('FastSim the organization cannot use, or the targets leave out, is not where status says to write cases', async () => {
  const facts = {
    port: 8123,
    simulators: [],
    android: [],
    headless: { what: 'h', ok: true },
    fastsim: [{ version: '2026.11.17', variant: 'darwin-arm64-ios' }],
  };
  const targets = { platforms: ['ios' as const], kits: ['ios' as const], bundles: [] };
  assert.match(runTargets({ ...facts, targets: { ...targets, declared: undefined } }).advice, /^write cases on FastSim/);
  assert.match(runTargets({ ...facts, targets: { ...targets, declared: ['headless', 'ios'] } }).advice, /^write cases on headless/);
  const refused = runTargets({ ...facts, fastsimRefused: 'not enabled for this organization', targets: { ...targets, declared: undefined } });
  assert.match(refused.advice, /^write cases on headless/);
  assert.doesNotMatch(refused.advice, /fastsim/i);
  assert.ok(refused.checks.some((c) => c.what === 'Lynkeus FastSim: installed, but it cannot start' && c.fix?.startsWith('not enabled for this organization')));

  const kit = tmp('lynkeus-kit-');
  write(kit, { 'share/licensed': 'darwin-arm64-ios\n' });
  const env = { XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, LYNKEUS_CLOUD_KEY: process.env.LYNKEUS_CLOUD_KEY, FASTSIM_GRANT: process.env.FASTSIM_GRANT };
  process.env.XDG_CACHE_HOME = tmp('lynkeus-cache-');
  process.env.LYNKEUS_CLOUD_KEY = 'lyn_test';
  delete process.env.FASTSIM_GRANT;
  try {
    const answering = (status: number, body: object) => ({
      cloud: 'http://localhost:9',
      fetchImpl: (async () => new Response(JSON.stringify(body), { status })) as typeof fetch,
    });
    assert.match(
      (await fastsimRefusal([kit], answering(403, { error: 'this organization has no Lynkeus FastSim entitlement' }))) ?? '',
      /no Lynkeus FastSim entitlement/,
    );
    assert.equal(await fastsimRefusal([kit], answering(500, {})), undefined);
    assert.equal(await fastsimRefusal([tmp('lynkeus-dev-kit-')], answering(403, {})), undefined);
    assert.equal(await fastsimRefusal([kit], answering(200, { grant: 'v1.x', expiresAt: new Date(Date.now() + 3_600_000).toISOString() })), undefined);
  } finally {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('a cover that goes once the screen lands is not called a native view', async () => {
  const { confirmedScreen } = await import('../commands/drive.js');
  const button = (covered: boolean) => ({
    route: 'Home',
    path: ['Home'],
    elements: [{ i: 0, kind: 'button', covered, enabled: true, depth: 0, frame: { x: 0, y: 0, w: 1, h: 1 } }],
  });
  let reads = 0;
  const device = { screen: async () => button(++reads < 3), idle: async () => ({ idle: true }), server: {} } as unknown as Device;
  assert.equal(nativeCover(await confirmedScreen(device)), undefined);
});

test('init proposes no FastSim target to an organization that cannot start it', async () => {
  const { proposeStartableTargets } = await import('../commands/headless.js');
  const kits = tmp('lynkeus-init-kits-');
  write(kits, {
    '2026.1.1.1/darwin-arm64-ios/.sha256': '0',
    '2026.1.1.1/darwin-arm64-ios/bin/fastsim-run': '',
    '2026.1.1.1/darwin-arm64-ios/share/platform': 'ios',
  });
  const root = tmp('lynkeus-init-refused-');
  write(root, { 'package.json': '{}', 'ios/Podfile': '' });
  const before = process.env.LYNKEUS_FASTSIM_DIR;
  process.env.LYNKEUS_FASTSIM_DIR = kits;
  try {
    assert.match((await proposeStartableTargets(root, {}, undefined, async () => 'not enabled for this organization')) ?? '', /proposed \["headless","ios"\]/);
    assert.match((await proposeStartableTargets(root, {}, undefined, async () => undefined)) ?? '', /proposed \["fastsim:ios"/);
  } finally {
    if (before === undefined) delete process.env.LYNKEUS_FASTSIM_DIR;
    else process.env.LYNKEUS_FASTSIM_DIR = before;
  }
});

test('a settled screen waits for a drawer to finish sliding in, with nothing covered', async () => {
  const { settledScreen } = await import('../commands/drive.js');
  const started = Date.now();
  const screen = () => {
    const x = Math.min(0, -200 + (Date.now() - started));
    return { route: 'Showroom', path: [], elements: [{ i: 0, kind: 'button', enabled: true, depth: 0, frame: { x, y: 0, w: 200, h: 40 } }] };
  };
  const device = { screen: async () => screen(), idle: async () => ({ idle: true }), waitFor: async () => undefined, server: {} } as unknown as Device;
  assert.equal((await settledScreen(device)).elements[0]!.frame.x, 0);
});

test('status calls headless ready only once a case passed on it, and recommends it for neither writing nor CI when none ever did', () => {
  const facts = {
    port: 8123,
    simulators: [sim],
    android: [],
    headless: headlessReady,
    fastsim: [],
    targets: { declared: undefined, platforms: ['ios' as const], kits: [], bundles: [] },
  };
  const failing = runTargets({ ...facts, headlessRecord: { passed: 0, failed: 9 } });
  const line = failing.checks.find((c) => c.what.startsWith('headless'))!;
  assert.equal(line.ok, false);
  assert.match(line.what, /set up, and no case has passed on it \(9 failed\): it may not render this app/);
  assert.match(failing.advice, /^write cases on a development build on iPhone 17 Pro;/);
  assert.match(failing.advice, /in CI: nothing yet: no case has passed on headless for this app/);
  // Failures while a case was being written, after the host drew the app's screen (`case here --host`): not called unable to render it.
  const drawn = runTargets({ ...facts, headlessRecord: { passed: 0, failed: 3, rendered: true } });
  assert.match(
    drawn.checks.find((c) => c.what.startsWith('headless'))!.what,
    /set up, and it drew this app's screen; no case has passed on it yet \(3 failed\)/,
  );
  assert.doesNotMatch(drawn.advice, /nothing yet/);
  assert.doesNotMatch(JSON.stringify(failing.declared), /headless/);
  const root = tmp('lynkeus-drawn-');
  assert.equal(headlessRecord(root).rendered, undefined);
  markHeadlessRendered(root, 'Home');
  assert.equal(headlessRecord(root).rendered, true);
  const fresh = runTargets({ ...facts, headlessRecord: { passed: 0, failed: 0 } });
  assert.match(fresh.checks.find((c) => c.what.startsWith('headless'))!.what, /set up, not yet seen running this app/);
  const proven = runTargets({ ...facts, headlessRecord: { passed: 3, failed: 1 } });
  assert.match(proven.checks.find((c) => c.what.startsWith('headless'))!.what, /ready, and cases passed on it/);
  assert.match(proven.advice, /^write cases on headless/);
});

test('init writes the mount as the entry spaces its braces, and puts what it touched through the project’s ESLint', () => {
  const root = tmp('lynkeus-lint-');
  write(root, {
    'package.json': JSON.stringify({ name: 'mm', dependencies: { 'react-native': '0.83.9' }, devDependencies: { eslint: '9.0.0' } }),
    'index.tsx':
      "import {AppRegistry, Platform} from 'react-native';\nimport {logInfo} from './app/utils/log';\n\nAppRegistry.registerComponent('ChatApp', () => App);\n",
    'babel.config.js': "module.exports = {\n    presets: ['module:@react-native/babel-preset'],\n};\n",
    'node_modules/.bin/eslint': `#!/bin/sh\necho "$@" > "${root}/eslint-args.txt"\n`,
  });
  fs.chmodSync(path.join(root, 'node_modules', '.bin', 'eslint'), 0o755);
  const notes = mountAgent(root);
  const text = fs.readFileSync(path.join(root, 'index.tsx'), 'utf8');
  assert.match(text, /^import \{auto\} from 'lynkeus-agent\/auto';$/m);
  assert.match(text, /^auto\(\{token: process\.env\.LYNKEUS_TOKEN\}\);$/m);
  assert.equal(fs.readFileSync(path.join(root, 'eslint-args.txt'), 'utf8').trim(), '--fix index.tsx babel.config.js');
  assert.ok(
    notes.some((n) => n === "formatted index.tsx, babel.config.js with the project's eslint --fix"),
    notes.join('\n'),
  );
});

test('status calls FastSim ready only once a case passed on it, and says why when the app did not start on its last host', async () => {
  const facts = {
    port: 8123,
    simulators: [],
    android: [],
    headless: { what: 'h', ok: false },
    fastsim: [{ version: '2026.11.29.5', variant: 'darwin-arm64-ios' }],
    targets: { declared: undefined, platforms: ['ios' as const], kits: ['ios' as const], bundles: [] },
  };
  const line = (r: ReturnType<typeof runTargets>) => r.checks.find((c) => c.what.startsWith('Lynkeus FastSim'))!;
  // Installed, the host started, the app threw at module init, and status said ✓.
  const died = runTargets({
    ...facts,
    fastsimRecord: { passed: 0, failed: 0 },
    fastsimDied: 'TypeError: undefined is not a function (at runOnUISync ← init ← get)',
  });
  assert.equal(line(died).ok, false);
  assert.match(line(died).what, /this app did not start on its last host: TypeError: undefined is not a function \(at runOnUISync/);
  assert.doesNotMatch(died.advice, /write cases on FastSim/);
  assert.doesNotMatch(died.advice, /proposed: \[[^\]]*fastsim/);
  const fresh = runTargets({ ...facts, fastsimRecord: { passed: 0, failed: 0 } });
  assert.equal(line(fresh).ok, false);
  assert.match(line(fresh).what, /installed, not yet seen running this app/);
  assert.match(fresh.advice, /^write cases on FastSim once one case passes there/);
  const failing = runTargets({ ...facts, fastsimRecord: { passed: 0, failed: 4 } });
  assert.match(line(failing).what, /no case has passed on it \(4 failed\)/);
  const proven = runTargets({ ...facts, fastsimRecord: { passed: 2, failed: 1 }, fastsimDied: 'an old one' });
  assert.equal(line(proven).ok, true);
  assert.match(line(proven).what, /, and cases passed on it$/);
  assert.match(proven.advice, /^write cases on FastSim;/);
});

test('the last FastSim host of a project is read for an app that never started, and a later host that started clears it', async () => {
  const { fastsimNeverStarted } = await import('../commands/cases.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-fastsim-died-'));
  const bundle = path.join(root, '.lynkeus', 'fastsim', 'ios');
  fs.mkdirSync(path.join(bundle, 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'host.args'), '--platform ios');
  const old = path.join(bundle, 'hosts', '8124.err');
  fs.writeFileSync(
    old,
    'E1130 DefaultOnJsErrorHandler.h:18] [onJsError called]: ProcessedError {\n  .message = "TypeError: undefined is not a function"\n  .stack = [\n    StackFrame { .methodName = "runOnUISync" }\n  ]\n  .isFatal 1\n}\n',
  );
  assert.match(fastsimNeverStarted(root) ?? '', /^TypeError: undefined is not a function \(at runOnUISync\)/);
  const later = path.join(bundle, 'hosts', '8125.err');
  fs.writeFileSync(later, '[stub] RNTurboLog\n');
  fs.utimesSync(old, Date.now() / 1000 - 60, Date.now() / 1000 - 60);
  assert.equal(fastsimNeverStarted(root), undefined);
});
