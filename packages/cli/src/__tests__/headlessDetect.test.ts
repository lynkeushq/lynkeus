import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { appEntryFiles, changedAppEntry, exactCase, findAppComponent, headlessEntryOf } from '../commands/appEntry.js';
import { detectApiEnv, moduleNameMappings, nativeMockShadows, setupMocks, transformPackages } from '../commands/appEnv.js';
import { doctor, satisfies } from '../commands/doctor.js';
import { hostTestFlag, jestCommand } from '../commands/headless.js';

const project = (files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-detect-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
};

test('the root component is the one the entry registers, named or default, in the case it has on disk', () => {
  const ignite = project({
    'package.json': JSON.stringify({ main: 'index.tsx' }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./app/*'] } } }),
    'index.tsx': 'import { registerRootComponent } from "expo"\nimport { App } from "@/app"\nregisterRootComponent(App)\n',
    'app/app.tsx': 'export function App() { return null }\n',
  });
  assert.deepEqual(findAppComponent(ignite, 'index.tsx'), { file: 'app/app.tsx', exportName: 'App', entry: 'index.tsx' });
  // macOS finds app/App.tsx for app/app.tsx; jest's resolver does not.
  assert.equal(exactCase(ignite, 'app/App.tsx'), undefined);

  const bare = project({
    'index.js': "import { AppRegistry } from 'react-native'\nimport Root, { other } from './src/Root'\nAppRegistry.registerComponent('demo', () => Root)\n",
    'src/Root.tsx': 'export default () => null\n',
  });
  assert.deepEqual(findAppComponent(bare), { file: 'src/Root.tsx', exportName: 'default', entry: 'index.js' });

  const renamed = project({
    'index.js': "import { AppRegistry } from 'react-native'\nimport { Shell as Main } from './src/shell'\nAppRegistry.registerComponent('demo', () => Main)\n",
    'src/shell.tsx': 'export const Shell = () => null\n',
  });
  assert.equal(findAppComponent(renamed)?.exportName, 'Shell');

  const noEntry = project({ 'App.tsx': 'export const App = () => null\n' });
  assert.deepEqual(findAppComponent(noEntry), { file: 'App.tsx', exportName: 'App' });
  assert.equal(findAppComponent(project({ 'index.js': "import 'expo-router/entry'\n" })), undefined);
});

test('the headless entry defaults to an existing one, else to lynkeus.headless.tsx at the app root', () => {
  assert.equal(headlessEntryOf(project({ 'qa/headless.tsx': '' }), {}), 'qa/headless.tsx');
  // A new entry goes beside lynkeus.config.json, out of the cases folder; one written there before stays where it is.
  assert.equal(headlessEntryOf(project({}), {}), 'lynkeus.headless.tsx');
  assert.equal(headlessEntryOf(project({}), { cases: { dir: 'e2e' } }), 'lynkeus.headless.tsx');
  assert.equal(headlessEntryOf(project({ 'e2e/headless.tsx': '' }), { cases: { dir: 'e2e' } }), 'e2e/headless.tsx');
  assert.equal(headlessEntryOf(project({ 'cases/headless.tsx': '' }), {}), 'cases/headless.tsx');
  assert.equal(headlessEntryOf(project({}), { entry: 'x/y.tsx' }), 'x/y.tsx');
});

test('the API env var is the one the app reads an address from, or none', () => {
  const root = project({
    'src/api.ts': 'const base = process.env.EXPO_PUBLIC_API_URL\nconst again = process.env.EXPO_PUBLIC_API_URL\nconst flag = process.env.EXPO_PUBLIC_FLAG\n',
    'node_modules/x/index.js': 'process.env.OTHER_URL',
  });
  assert.equal(detectApiEnv(root), 'EXPO_PUBLIC_API_URL');
  assert.equal(detectApiEnv(project({ 'app/a.ts': 'const url = "https://api.example.com"' })), undefined);
});

test('jest transpiles the dependencies that ship ES modules, Flow or JSX, and not the ones that ship CommonJS', () => {
  const root = project({
    'package.json': JSON.stringify({ dependencies: { 'esm-lib': '1', 'cjs-lib': '1' } }),
    'node_modules/esm-lib/package.json': JSON.stringify({ main: 'index.js', dependencies: { 'deep-jsx': '1' } }),
    'node_modules/esm-lib/index.js': 'export const a = 1\n',
    'node_modules/deep-jsx/package.json': JSON.stringify({ 'react-native': 'src/index.js' }),
    'node_modules/deep-jsx/src/index.js': 'const V = () => <View />\n',
    'node_modules/cjs-lib/package.json': JSON.stringify({ main: 'index.js' }),
    'node_modules/cjs-lib/index.js': 'module.exports = 1\n',
  });
  const packages = transformPackages(root);
  assert.ok(packages.includes('esm-lib') && packages.includes('deep-jsx'));
  assert.ok(!packages.includes('cjs-lib'));
});

test('the host takes back what the app’s jest setup mocks, unless the setup decides for headless itself', () => {
  const root = project({
    'test/setup.ts': "jest.mock('i18next', () => ({}))\njest.doMock('react-native', () => ({}))\njest.mock('../app/i18n/index.ts', () => ({}))\n",
    'test/headless-aware.ts': "if (!process.env.LYNKEUS_HEADLESS) jest.mock('store', () => ({}))\n",
  });
  assert.deepEqual(setupMocks(root, 'module.exports = { setupFiles: ["<rootDir>/test/setup.ts"] }'), [
    'i18next',
    'react-native',
    path.join(root, 'app/i18n/index.ts'),
  ]);
  assert.deepEqual(setupMocks(root, 'module.exports = { setupFilesAfterEnv: ["./test/headless-aware.ts"] }'), []);
});

test("the app's unit-test mocks that would answer for a module nativeMocks sets are named, with the real code the host runs instead", () => {
  const config = `module.exports = {
  moduleNameMapper: {
    // the updater reads native constants
    '(^|/)Updater$': '<rootDir>/__mocks__/Updater',
    '\\\\.svg$': '<rootDir>/test/fileStub.js',
  },
}`;
  assert.deepEqual(moduleNameMappings(config), [
    ['(^|/)Updater$', '<rootDir>/__mocks__/Updater'],
    ['\\.svg$', '<rootDir>/test/fileStub.js'],
  ]);
  const root = project({
    'jest.config.js': config,
    '__mocks__/Updater.ts': 'export const BUNDLE_VERSION = 1\n',
    '__mocks__/native-config.ts': "export default { ENV: 'dev' }\n",
    '__mocks__/left-alone.ts': 'export default {}\n',
    'node_modules/native-config/package.json': '{"name":"native-config"}',
    'node_modules/native-config/src/index.ts': "export const Config = TurboModuleRegistry.get('ConfigModule').getConfig().config\n",
    'node_modules/left-alone/package.json': '{"name":"left-alone"}',
    'node_modules/left-alone/index.js': 'module.exports = NativeModules.Other\n',
    'app/services/Updater.ts': "import { NativeModules } from 'react-native'\nexport const { BUNDLE_VERSION } = NativeModules.UpdaterModule.getConstants()\n",
  });
  const nativeMocks = { 'UpdaterModule.BUNDLE_VERSION': { value: 9999 }, 'ConfigModule.getConfig': { result: { config: { ENV: 'dev' } }, sync: true } };
  assert.deepEqual(nativeMockShadows(root, config, nativeMocks), [
    { module: 'ConfigModule', kind: 'package', name: 'native-config', mock: path.join('__mocks__', 'native-config.ts') },
    { module: 'UpdaterModule', kind: 'mapper', pattern: '(^|/)Updater$', mock: '__mocks__/Updater', real: 'app/services/Updater.ts' },
  ]);
  assert.deepEqual(nativeMockShadows(root, config, undefined), []);
  const said = doctor(root, 'lynkeus.headless.tsx', { nativeMocks }).join('\n');
  assert.match(said, /the host runs app\/services\/Updater\.ts instead/);
  assert.match(said, /__mocks__\/native-config\.ts stands in for native-config/);
});

test('the host file is outside every default testMatch, and matched by the flag the app’s config allows, whatever the port', () => {
  const plain = project({ 'jest.config.js': 'module.exports = { preset: "jest-expo" }' });
  assert.equal(hostTestFlag(plain), '--testMatch=**/.lynkeus/host/*.host.tsx');
  const regex = project({ 'jest.config.js': 'module.exports = { testRegex: "/__tests__/.*\\\\.test\\\\.tsx?$" }' });
  const pattern = new RegExp(hostTestFlag(regex).slice('--testRegex='.length));
  for (const file of ['headless.host.tsx', 'headless-8128.host.tsx']) assert.match(`/app/.lynkeus/host/${file}`, pattern);
  assert.doesNotMatch('/app/.lynkeus/host/old/headless.host.tsx', pattern);
  assert.doesNotMatch('headless.host.tsx', /\.(test|spec)\.[jt]sx?$/);
});

test('the host runs the app’s own jest bin with this node, and falls back to npx without one', () => {
  const withJest = project({
    'node_modules/jest/package.json': JSON.stringify({ name: 'jest', bin: './bin/jest.js', exports: { './package.json': './package.json' } }),
    'node_modules/jest/bin/jest.js': '',
  });
  assert.deepEqual(jestCommand(withJest), { command: process.execPath, args: [path.join(fs.realpathSync(withJest), 'node_modules/jest/bin/jest.js')] });
  assert.deepEqual(jestCommand(project({})), { command: 'npx', args: ['jest'] });
});

test('doctor answers each native dependency the way the host will, and checks the Testing Library range', () => {
  const root = project({
    'package.json': JSON.stringify({
      name: 'demo',
      dependencies: { 'with-mock': '1', 'with-setup': '1', bare: '1', 'pure-js': '1', 'react-native-mmkv': '1' },
    }),
    'node_modules/with-mock/package.json': JSON.stringify({ name: 'with-mock' }),
    'node_modules/with-mock/ios/x.m': '',
    'node_modules/with-mock/jest/index.js': 'module.exports = {}',
    'node_modules/with-setup/package.json': JSON.stringify({ name: 'with-setup' }),
    'node_modules/with-setup/android/x.kt': '',
    'node_modules/with-setup/jestSetup.js': '',
    'node_modules/bare/package.json': JSON.stringify({ name: 'bare' }),
    'node_modules/bare/bare.podspec': '',
    'node_modules/pure-js/package.json': JSON.stringify({ name: 'pure-js' }),
    'node_modules/react-native-mmkv/package.json': JSON.stringify({ name: 'react-native-mmkv' }),
    'node_modules/react-native-mmkv/ios/x.mm': '',
    'node_modules/@testing-library/react-native/package.json': JSON.stringify({ version: '11.5.0' }),
    'node_modules/lynkeus-headless/package.json': JSON.stringify({ peerDependencies: { '@testing-library/react-native': '>=12.0.0' } }),
  });
  const out = doctor(root, 'cases/headless.tsx').join('\n');
  assert.match(out, /✓ with-mock\s+its own jest mock/);
  assert.match(out, /✓ with-setup\s+its own jest setup/);
  assert.match(out, /✓ react-native-mmkv\s+Lynkeus default mock/);
  assert.match(out, /⚠ bare\s+no mock: what it asks its native side is answered empty by default/);
  assert.match(out, /jest\.mock\('bare', \(\) => \(\{/);
  assert.doesNotMatch(out, /pure-js/);
  assert.match(out, /@testing-library\/react-native 11\.5\.0 is outside what lynkeus-headless supports \(>=12\.0\.0\)/);
  assert.ok(satisfies('13.3.3', '>=12.0.0') && satisfies('14.1.0', '^14.0.1') && !satisfies('12.9.0', '>=13 || ^14.0.0'));
});

test('a changed entry or root component is found without knowing the framework layout', () => {
  const ignite = project({
    'package.json': JSON.stringify({ main: 'index.tsx' }),
    'index.tsx': 'import { registerRootComponent } from "expo"\nimport { App } from "./app/app"\nregisterRootComponent(App)\n',
    'app/app.tsx': 'export function App() { return null }\n',
    'app/screens/Home.tsx': 'export default () => null\n',
  });
  assert.deepEqual(appEntryFiles(ignite), ['index.tsx', 'app/app.tsx']);
  assert.equal(changedAppEntry(ignite, ['app/screens/Home.tsx', 'app/app.tsx']), 'app/app.tsx');
  assert.equal(changedAppEntry(ignite, ['mobile/index.tsx']), 'mobile/index.tsx');
  assert.equal(changedAppEntry(ignite, ['app/screens/Home.tsx']), undefined);
});

test('of several registrations, the root is the one under the app’s name, not an Android share extension registered first', () => {
  const app = project({
    'app.json': JSON.stringify({ name: 'ChatApp', displayName: 'ChatApp', expo: { scheme: 'chatapp' } }),
    'index.tsx': [
      "import {AppRegistry, Platform} from 'react-native';",
      "if (Platform.OS === 'android') {",
      "    const ShareExtension = require('./share_extension/index.tsx').default;",
      "    AppRegistry.registerComponent('ChatShare', () => ShareExtension);",
      '}',
      'export function App() {',
      "    return <ExpoRoot context={require.context('./app/routes')}/>;",
      '}',
      "AppRegistry.registerComponent('ChatApp', () => App);",
      '',
    ].join('\n'),
    'share_extension/index.tsx': 'export default () => null\n',
  });
  assert.deepEqual(findAppComponent(app), { file: 'index.tsx', exportName: 'App', entry: 'index.tsx' });
  // No app.json: the registration outside a platform branch.
  fs.rmSync(path.join(app, 'app.json'));
  assert.equal(findAppComponent(app)?.file, 'index.tsx');
});
