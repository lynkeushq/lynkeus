import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { RunNativeValue } from 'lynkeus-protocol';

import { execFileSync } from 'node:child_process';

import {
  describeNativeValues,
  mergeNativeValues,
  nativeValuesEnv,
  ownNativeConstantsNote,
  ownVersionConstants,
  readsOf,
  shortNotice,
  versionGateNote,
} from '../nativeValues.js';
import { RunFile } from '../runfile.js';

const fastsim = (property: string, over: Partial<RunNativeValue> = {}): RunNativeValue => ({
  module: 'RNFoo',
  property,
  platform: 'ios',
  host: 'fastsim',
  readAs: 'function',
  called: false,
  ...over,
});

test('the host gets the constants and call results of nativeMocks, and none of the stand-in screens', () => {
  const env = nativeValuesEnv({
    'RNFoo.isTablet': { value: false },
    'RNFoo.density': { ios: 3, android: 2.75 },
    'RNFoo.gone': { absent: ['android'] },
    'SNSMobileSDKModule.launch': { result: { success: true } },
    'RNFoo.measure': { result: 3, sync: true },
    'RNFoo.getConstants': { result: { region: 'eu' } },
    'Sumsub.launch': { screen: { title: 'Sumsub', buttons: { Submit: {} } }, result: {} },
  });
  assert.deepEqual(JSON.parse(env ?? ''), {
    'RNFoo.isTablet': { value: false },
    'RNFoo.density': { ios: 3, android: 2.75 },
    'RNFoo.gone': { absent: ['android'] },
    'SNSMobileSDKModule.launch': { result: { success: true } },
    'RNFoo.measure': { result: 3, sync: true },
    // getConstants returns its object directly on every module.
    'RNFoo.getConstants': { result: { region: 'eu' }, sync: true },
    'RNFoo.region': { value: 'eu' },
  });
  assert.equal(nativeValuesEnv(undefined), undefined);
});

test('a restart entry goes to the host as a call, with its result when it has one; a wrong one is refused', () => {
  assert.deepEqual(
    JSON.parse(nativeValuesEnv({ 'AppUpdater.restart': { restart: true }, 'AppUpdater.reload': { restart: true, result: null, sync: true } }) ?? ''),
    {
      'AppUpdater.restart': { restart: true },
      'AppUpdater.reload': { result: null, sync: true, restart: true },
    },
  );
  assert.throws(() => nativeValuesEnv({ 'AppUpdater.restart': { restart: 'yes' } }), /nativeMocks AppUpdater\.restart: restart is true or false, not "yes"/);
  assert.throws(
    () => nativeValuesEnv({ AppUpdater: { restart: true } }),
    /restart marks a call, named Module\.method; write "AppUpdater\.restart": \{ "restart": true \}/,
  );
  assert.throws(() => nativeValuesEnv({ 'AppUpdater.restart': { restart: true, value: 1 } }), /value is not a call's/);
});

test('a getConstants entry gives each of its constants by name too, under the entries a constant has of its own', () => {
  const env = JSON.parse(
    nativeValuesEnv({
      'AppUpdater.getConstants': { result: { BUNDLE_VERSION: 211, CHANNEL: 'beta' }, sync: true },
      'AppUpdater.CHANNEL': { value: 'stable' },
      'AppFlags.getConstants': { value: { DARK: true } },
    }) ?? '',
  );
  assert.deepEqual(env, {
    'AppUpdater.getConstants': { result: { BUNDLE_VERSION: 211, CHANNEL: 'beta' }, sync: true },
    'AppUpdater.BUNDLE_VERSION': { value: 211 },
    'AppUpdater.CHANNEL': { value: 'stable' },
    // A value for getConstants goes as its answer: as a value, the method would no longer be a function.
    'AppFlags.getConstants': { result: { DARK: true }, sync: true },
    'AppFlags.DARK': { value: true },
  });
});

test('a getConstants entry that gives no object of constants is refused, with what to write instead', () => {
  assert.throws(
    () => nativeValuesEnv({ 'AppUpdater.getConstants': { result: 211, sync: true } }),
    /nativeMocks AppUpdater\.getConstants: getConstants\(\) answers an object of the module's constants, and this entry gives 211; write \{ "result": \{ "NAME": value, … \} \}, or one entry per constant \("AppUpdater\.NAME": \{ "value": … \}\)/,
  );
});

test('a call result is answered at once where the module’s spec declares no Promise, unless the entry says otherwise', () => {
  // An app module of a workspace package: isSplitScreen and getWindowDimensions return their value, clearCache a Promise.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-sync-'));
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  write('package.json', JSON.stringify({ name: 'chat', workspaces: ['libraries/@acme/*'] }));
  write('libraries/@acme/device-kit/package.json', JSON.stringify({ name: '@acme/device-kit', codegenConfig: { jsSrcsDir: 'src' } }));
  write(
    'libraries/@acme/device-kit/src/NativeDeviceKit.ts',
    "type WindowDimensions = Readonly<{width: Double; height: Double}>;\nexport interface Spec extends TurboModule {\n    readonly getConstants: () => Constants;\n    isSplitScreen(): Readonly<{isSplit: boolean; isTablet: boolean}>;\n    getWindowDimensions: () => WindowDimensions;\n    clearCache(name: string): Promise<boolean>;\n    lockOrientation: (orientation?: string) => void;\n}\nexport default TurboModuleRegistry.getEnforcing<Spec>('DeviceKit');\n",
  );
  const env = JSON.parse(
    nativeValuesEnv(
      {
        'DeviceKit.isSplitScreen': { result: { isSplit: false, isTablet: false } },
        'DeviceKit.getWindowDimensions': { result: { width: 402, height: 874 } },
        'DeviceKit.clearCache': { result: true },
        'DeviceKit.lockOrientation': { result: null, sync: false },
        'Unknown.thing': { result: 1 },
      },
      root,
    ) ?? '',
  );
  assert.deepEqual(env, {
    'DeviceKit.isSplitScreen': { result: { isSplit: false, isTablet: false }, sync: true },
    'DeviceKit.getWindowDimensions': { result: { width: 402, height: 874 }, sync: true },
    'DeviceKit.clearCache': { result: true },
    'DeviceKit.lockOrientation': { result: null },
    'Unknown.thing': { result: 1 },
  });
});

test('a value of null or false still counts as a constant', () => {
  assert.deepEqual(JSON.parse(nativeValuesEnv({ 'A.b': { value: null }, 'A.c': { ios: false } }) ?? ''), { 'A.b': { value: null }, 'A.c': { ios: false } });
});

test('what a host answers that is not a read is dropped', () => {
  assert.deepEqual(readsOf([fastsim('a'), { module: 'x' }, null, 'no']), [fastsim('a')]);
  assert.deepEqual(readsOf({ error: 'unknown command' }), []);
});

test('a property read in several cases is listed once, and called when any case called it', () => {
  const merged = mergeNativeValues([[fastsim('isTablet'), fastsim('hasNotch')], undefined, [fastsim('isTablet', { called: true })]]);
  assert.deepEqual(
    merged.map((r) => [r.property, r.called]),
    [
      ['hasNotch', false],
      ['isTablet', true],
    ],
  );
});

test('FastSim says what read as true and gives a snippet to paste, leaving out what the app called', () => {
  const lines = describeNativeValues([fastsim('isTablet'), fastsim('addCard', { called: true })]);
  const text = lines.join('\n');
  assert.match(
    text,
    /your app read RNFoo\.isTablet on ios, which Lynkeus FastSim does not know; it read as a function and was never called: a constant read as true/,
  );
  assert.doesNotMatch(text, /addCard/);
  assert.match(text, /"nativeMocks": \{\s+"RNFoo\.isTablet": \{\s+"value": null/);
});

test('headless says undefined, and a module it does not have gets no snippet line of its own', () => {
  const text = describeNativeValues([
    { module: 'RNFoo', property: 'isTablet', platform: 'android', host: 'headless', readAs: 'undefined' },
    { module: 'RNGone', platform: 'android', host: 'headless', readAs: 'undefined' },
  ]).join('\n');
  assert.match(text, /RNFoo\.isTablet on android, which headless does not know; it read as undefined/);
  assert.match(text, /the native module RNGone on android/);
  assert.doesNotMatch(text, /"RNGone/);
});

test('a FastSim read of a constant nativeMocks sets was made before the mock was in place, and says how to get it in place', () => {
  const lines = describeNativeValues([fastsim('appVersion'), fastsim('isTablet')], {
    nativeMocks: { 'RNFoo.appVersion': { value: '3.2.3' } },
  });
  assert.deepEqual(lines.slice(0, 2), ['nativeMocks not in place when the app read them on Lynkeus FastSim (1):', '  • RNFoo.appVersion']);
  assert.match(
    shortNotice(lines)[0]!,
    /^nativeMocks not in place when the app read them on Lynkeus FastSim \(1\): RNFoo\.appVersion \(the latest FastSim gets them as it starts/,
  );
  assert.match(lines[2]!, /a host lynkeus starts \(case run, fastsim start\) gets nativeMocks as it starts.*`lynkeus fastsim install --platform ios`/);
  assert.doesNotMatch(lines.join('\n'), /2026\.11\.27/);
  assert.match(lines.join('\n'), /RNFoo\.isTablet on ios/);
  assert.equal(lines.filter((l) => l.includes('RNFoo.appVersion')).length, 1);
});

test('a FastSim read of a call nativeMocks answers is how FastSim answers it, not a mock that came late', () => {
  const mocks = { 'RNFoo.getConfig': { result: { API_URL: 'http://localhost' }, sync: true }, 'RNFoo.load': { result: 1 } };
  assert.deepEqual(describeNativeValues([fastsim('getConfig', { called: true }), fastsim('load')], { nativeMocks: mocks }), []);
  const lines = describeNativeValues([fastsim('getConfig', { called: true }), fastsim('isTablet')], { nativeMocks: mocks });
  assert.doesNotMatch(lines.join('\n'), /not in place|getConfig/);
  assert.match(lines.join('\n'), /RNFoo\.isTablet on ios/);
});

test('nothing to say when every read was called or none was made', () => {
  assert.deepEqual(describeNativeValues([]), []);
  assert.deepEqual(describeNativeValues([fastsim('addCard', { called: true })]), []);
});

test('the run file keeps the list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-nv-'));
  const run = new RunFile(path.join(dir, 'run'), dir);
  run.finish({ platform: 'ios', nativeValues: [fastsim('isTablet')] });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'run', 'run.json'), 'utf8')) as { nativeValues?: RunNativeValue[] };
  assert.deepEqual(manifest.nativeValues, [fastsim('isTablet')]);
  const bare = new RunFile(path.join(dir, 'bare'), dir);
  bare.finish({ nativeValues: [] });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'bare', 'run.json'), 'utf8')).nativeValues, undefined);
});

test('what the headless fallback answered is told once, grouped by module, with where a better answer goes', () => {
  const headless = (over: Partial<RunNativeValue>): RunNativeValue => ({
    module: 'KeyboardController',
    platform: 'ios',
    host: 'headless',
    readAs: 'function',
    ...over,
  });
  const reads = mergeNativeValues([
    [
      headless({ readAs: 'empty', package: 'react-native-keyboard-controller' }),
      headless({ property: 'setInputMode', called: true }),
      headless({ property: 'isVisible', called: false }),
    ],
    [headless({ property: 'setInputMode', called: true }), { module: 'RNOther', property: 'x', platform: 'ios', host: 'headless', readAs: 'undefined' }],
  ]);
  const lines = describeNativeValues(reads, { entry: 'cases/headless.tsx' });
  const text = lines.join('\n');
  assert.match(text, /^answered empty by default \(1 native module with no mock/);
  assert.match(text, /• KeyboardController \(react-native-keyboard-controller\): called setInputMode; read, never called: isVisible/);
  assert.match(text, /a better answer goes in cases\/headless\.tsx, where the app keeps its own mocks:/);
  assert.match(text, /jest\.mock\('react-native-keyboard-controller', \(\) => \(\{/);
  assert.match(text, /"nativeMocks": \{ "KeyboardController\.setInputMode": \{ "result": <what it resolves> \} \}/);
  // Said once per run, and the fallback's reads are not listed again as unknown constants.
  assert.equal(lines.filter((l) => l.includes('KeyboardController (')).length, 1);
  assert.doesNotMatch(text, /KeyboardController\.isVisible on ios/);
  assert.match(text, /RNOther\.x on ios, which headless does not know/);
  // Few lines, for an agent that reads them after every run.
  assert.equal(
    lines.findIndex((l) => l.startsWith('native values')),
    5,
  );
});

test('a module the cases config declares absent is not listed as one the host does not know', () => {
  const read = (module: string, platform: 'ios' | 'android'): RunNativeValue => ({ module, platform, host: 'headless', readAs: 'undefined' });
  const reads = [read('EXDevLauncher', 'ios'), read('EXOther', 'ios'), read('EXAndroidOnly', 'ios')];
  const text = describeNativeValues(reads, { nativeMocks: { EXDevLauncher: { absent: true }, EXAndroidOnly: { absent: ['android'] } } }).join('\n');
  assert.doesNotMatch(text, /EXDevLauncher/);
  assert.match(text, /EXOther/);
  assert.match(text, /EXAndroidOnly/);
  assert.deepEqual(describeNativeValues([read('EXDevLauncher', 'ios')], { nativeMocks: { EXDevLauncher: { absent: true } } }), []);
});

test('a member read and never called that the spec declares a method is not a finding; a declared constant is', () => {
  const specs = new Map([
    [
      'RNFoo',
      new Map([
        ['setFocusTo', 'method' as const],
        ['isTablet', 'constant' as const],
      ]),
    ],
  ]);
  assert.deepEqual(describeNativeValues([fastsim('setFocusTo')], { specs }), []);
  const text = describeNativeValues([fastsim('setFocusTo'), fastsim('isTablet')], { specs }).join('\n');
  assert.doesNotMatch(text, /setFocusTo/);
  assert.match(text, /RNFoo\.isTablet on ios, which Lynkeus FastSim does not know; its spec declares it a constant, and it read as true/);
  assert.doesNotMatch(text, /for a constant only/);
});

test('a member no spec covers is told as a constant or a reference, and its snippet is for a constant only', () => {
  const text = describeNativeValues([fastsim('hasNotch')]).join('\n');
  assert.match(text, /it read as a function and was never called: a constant read as true, or a method the app only took a reference to/);
  assert.doesNotMatch(text, /a constant with a wrong value/);
  assert.match(text, /for a constant only: a method given a value stops being callable/);
  assert.match(text, /"RNFoo\.hasNotch": \{\s+"value": null/);
});

test('the constants FastSim guesses are named beside what the app config says, with the nativeMocks that give them', async () => {
  const { appFacts, describeGuessed } = await import('../nativeValues.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-guessed-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { 'expo-application': '~7.0.0' } }));
  fs.writeFileSync(
    path.join(root, 'app.json'),
    JSON.stringify({
      expo: { name: 'Shop', version: '0.0.1', ios: { bundleIdentifier: 'com.example.shop' }, android: { package: 'com.example.shop', versionCode: 3 } },
    }),
  );
  // A FastSim whose kit applies nativeMocks reads the identity from the app's config: nothing left to say here.
  const applies = { hostApplies: true };
  assert.deepEqual(describeGuessed(appFacts(root), {}, applies), []);
  // What the config does not give is still a placeholder there, until nativeMocks sets it.
  const bare = { dependencies: ['expo-application'], ids: { ios: 'com.example.shop', android: 'com.example.shop' } };
  const lines = describeGuessed(bare, {}, applies);
  assert.match(lines[0] ?? '', /^native values Lynkeus FastSim guessed \(3\): .*its config gives none of these/);
  assert.equal(lines[1], '  • ExpoApplication.applicationName reads "App"');
  assert.match(lines.join('\n'), /"ExpoApplication\.nativeBuildVersion": \{\n\s+"value": null/);
  assert.match(describeGuessed(bare, { 'ExpoApplication.applicationName': { value: 'Shop' } }, applies)[0] ?? '', /\(2\)/);
  assert.deepEqual(describeGuessed({ dependencies: [], ids: {} }), []);
  // FastSim as it is (no expo-native-mocks): every guessed value stays listed, a mock set for one said to have done nothing.
  const ignored = describeGuessed(appFacts(root), { 'ExpoApplication.applicationId': { value: 'com.example.shop' } });
  assert.equal(
    ignored[0],
    'native values Lynkeus FastSim guessed (4): the app reads expo-application, which this FastSim answers with placeholders, and it does not apply nativeMocks to Expo modules: the 1 set there had no effect',
  );
  assert.equal(ignored[1], '  • ExpoApplication.applicationId reads "com.example.app", though nativeMocks sets it');
  assert.match(ignored.at(-1) ?? '', /passes on a device or headless, not on this FastSim; .*applies nativeMocks to Expo modules/);
  assert.doesNotMatch(ignored.join('\n'), /"nativeMocks":/);
});

test('the in-app browser sign-in callback, keyed by the native class, reaches the host as a constant', () => {
  // FastSim draws no ASWebAuthenticationSession: the URL the provider would have sent the app back to comes from here.
  assert.deepEqual(
    JSON.parse(
      nativeValuesEnv({
        'ASWebAuthenticationSession.callbackURL': { value: 'myapp://auth?code=test-code' },
        'ASWebAuthenticationSession.prefersEphemeral': { ios: true },
      }) ?? '',
    ),
    {
      'ASWebAuthenticationSession.callbackURL': { value: 'myapp://auth?code=test-code' },
      'ASWebAuthenticationSession.prefersEphemeral': { ios: true },
    },
  );
});

test('a 417 or 426 after FastSim guessed version values names them, and the nativeMocks that set them', () => {
  const requests = [
    { status: 200, method: 'GET', url: 'http://localhost:3006/api/config' },
    { status: 417, method: 'POST', url: 'http://localhost:3006/api/session?x=1' },
  ];
  const note = versionGateNote(requests, {
    own: ['AppUpdater.BUNDLE_VERSION'],
    dependencies: ['react-native-device-info', 'react'],
    nativeMocks: { 'RNDeviceInfo.buildNumber': { value: '1' } },
    host: 'fastsim',
  });
  assert.match(note ?? '', /^417 POST \/api\/session refused the app as too old \(an "update required" gate\), and Lynkeus FastSim guessed/);
  assert.match(note ?? '', /AppUpdater\.BUNDLE_VERSION \(no value: the host does not know it\); RNDeviceInfo\.appVersion \(a stand-in's guess/);
  assert.doesNotMatch(note ?? '', /buildNumber/);
  assert.match(note ?? '', /"nativeMocks":\{"AppUpdater\.BUNDLE_VERSION":\{"value":/);
  // No gate, or every candidate already set: nothing to say.
  assert.equal(versionGateNote([requests[0]!], { own: ['AppUpdater.BUNDLE_VERSION'], host: 'fastsim' }), undefined);
  assert.equal(
    versionGateNote(requests, { own: ['AppUpdater.BUNDLE_VERSION'], nativeMocks: { 'AppUpdater.BUNDLE_VERSION': { value: 9 } }, host: 'fastsim' }),
    undefined,
  );
  assert.match(versionGateNote([{ ...requests[1]!, status: 426 }], { own: ['A.VERSION'], host: 'headless' }) ?? '', /or mock the module in the headless entry/);
});

test("the app's own native version constants are read from the files that name one native module", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-own-version-'));
  try {
    fs.mkdirSync(path.join(root, 'services'));
    fs.writeFileSync(
      path.join(root, 'services', 'updater.ts'),
      "import { NativeModules } from 'react-native'\nexport const { BUNDLE_VERSION } = NativeModules.AppUpdater\n",
    );
    fs.writeFileSync(path.join(root, 'services', 'two.ts'), 'NativeModules.A; NativeModules.B; const MIN_VERSION = 1\n');
    fs.writeFileSync(path.join(root, 'start.ts'), "import { BUNDLE_VERSION, API } from './services/updater'\nNativeModules.Wallet.start(BUNDLE_VERSION)\n");
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    assert.deepEqual(ownVersionConstants(root), ['AppUpdater.BUNDLE_VERSION']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a method in callback style is answered by result or by its exact arguments, and one nothing answered is named', () => {
  assert.deepEqual(JSON.parse(nativeValuesEnv({ 'Files.exists': { callback: [true] }, 'Files.stat': { result: { size: 1 } } }) ?? ''), {
    'Files.exists': { callback: [true] },
    'Files.stat': { result: { size: 1 } },
  });
  assert.throws(() => nativeValuesEnv({ 'Files.exists': { callback: true } }), /callback is the list of arguments the app's callback gets, not true/);
  assert.throws(() => nativeValuesEnv({ 'Files.exists': { callback: [true], sync: true } }), /callback does not go with sync/);
  const reads = mergeNativeValues([
    [fastsim('exists', { module: 'Files', called: true })],
    [fastsim('exists', { module: 'Files', called: true, callback: true })],
  ]);
  const lines = describeNativeValues(reads);
  assert.match(lines.join('\n'), /^callbacks nothing answered \(1\):\n {2}• Files\.exists\n/);
  assert.match(shortNotice(lines)[0]!, /^callbacks nothing answered \(1\): Files\.exists/);
  assert.deepEqual(describeNativeValues(reads, { nativeMocks: { 'Files.exists': { callback: [true] } } }), []);
});

test("a call to an app's own restart that FastSim answered with nothing says to mark it restart in nativeMocks", () => {
  const reads = [
    fastsim('restart', { module: 'AppUpdater', called: true }),
    fastsim('reloadApp', { module: 'ThemeModule', called: true }),
    fastsim('restartTimer', { module: 'Clock', called: true }),
  ];
  const lines = describeNativeValues(reads, {});
  const text = lines.join('\n');
  assert.match(text, /^restarts Lynkeus FastSim did not do \(2\):\n {2}• AppUpdater\.restart\n {2}• ThemeModule\.reloadApp/m);
  assert.match(text, /"AppUpdater\.restart": \{\n\s+"restart": true/);
  assert.doesNotMatch(text, /restarts[^\n]*\n( {2}• [^\n]*\n)* {2}• Clock/);
  assert.match(shortNotice(lines).join('\n'), /^restarts Lynkeus FastSim did not do \(2\): AppUpdater\.restart, ThemeModule\.reloadApp/m);
});

test('before a run, the own native constants nativeMocks does not set come with a placeholder entry, and none once set', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-own-note-'));
  try {
    fs.writeFileSync(path.join(root, 'updater.ts'), 'export const { BUNDLE_VERSION } = NativeModules.AppUpdater\n');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    const text = (ownNativeConstantsNote(root) ?? []).join('\n');
    assert.match(text, /⚠ AppUpdater\.BUNDLE_VERSION/);
    assert.match(text, /"AppUpdater\.BUNDLE_VERSION": \{\n\s+"value": "<what the device answers>"/);
    assert.equal(ownNativeConstantsNote(root, { 'AppUpdater.BUNDLE_VERSION': { value: '1' } }), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
