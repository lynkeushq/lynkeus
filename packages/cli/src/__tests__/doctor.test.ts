import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { doctor } from '../commands/doctor.js';

test('doctor reads what the code does, not what its comments say', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-doctor-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo' }));
  fs.mkdirSync(path.join(root, 'qa'));
  fs.writeFileSync(
    path.join(root, 'qa/headless.tsx'),
    "// App-specific mocks go here:\n//   jest.mock('some-native-package', () => ({}))\njest.mock('react-native-real', () => ({}))\n",
  );
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(
    path.join(root, 'src/bridge.ts'),
    "import { NativeModules } from 'react-native'\n/* NativeModules.OldBridge was removed */\n// NativeModules.Commented\nconst url = 'http://example.com' // NativeModules.Trailing is kept\nexport const live = NativeModules.LiveBridge\n",
  );
  const out = doctor(root, 'qa/headless.tsx').join('\n');
  assert.match(out, /react-native-real/);
  assert.doesNotMatch(out, /some-native-package/);
  assert.match(out, /LiveBridge.*src\/bridge\.ts:5/);
  assert.doesNotMatch(out, /OldBridge|Commented/);
});

// Trial run 35: Mattermost's react-native-nitro-bg-timer-plus threw "Failed to install Nitro: [object Object]" as it
// was imported, doctor called it "answered empty", `--explain` knew nothing, and `--fix` wrote 0 stubs.
test('doctor tells a package built on Nitro, --fix mocks Nitro so its objects answer empty, and --explain knows the error', async () => {
  const { explainError } = await import('../knowledge/errors.js');
  const ts = (await import('typescript')).default;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-doctor-nitro-'));
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  write('package.json', JSON.stringify({ name: 'chat', dependencies: { 'react-native-nitro-modules': '0.31.0', 'nitro-timer': '1.0.0' } }));
  write('node_modules/react-native-nitro-modules/package.json', JSON.stringify({ name: 'react-native-nitro-modules' }));
  write('node_modules/react-native-nitro-modules/ios/x.mm', '');
  write('node_modules/nitro-timer/package.json', JSON.stringify({ name: 'nitro-timer', peerDependencies: { 'react-native-nitro-modules': '*' } }));
  write('node_modules/nitro-timer/ios/x.swift', '');
  write(
    'cases/headless.tsx',
    "import { installDefaultMocks } from 'lynkeus-headless/mocks'\ninstallDefaultMocks({})\nconst App = () => null\nexport { App }\n",
  );
  // A unit test's own native module is not the app's.
  write('app/utils/helpers.test.ts', "import { NativeModules } from 'react-native'\nNativeModules.RNUtils.getConstants()\n");

  const report = doctor(root, 'cases/headless.tsx').join('\n');
  assert.match(report, /⚠ nitro-timer\s+built on Nitro: throws "Failed to install Nitro" as it is imported/);
  assert.match(report, /nitro-timer is built on Nitro and stop/);
  assert.doesNotMatch(report, /RNUtils/);

  const fixed = doctor(root, 'cases/headless.tsx', { fix: true }).join('\n');
  assert.match(fixed, /--fix: wrote 1 stub\(s\) \(react-native-nitro-modules, for nitro-timer\) and 0 TODO\(s\)/);
  const entry = fs.readFileSync(path.join(root, 'cases/headless.tsx'), 'utf8');
  assert.ok(entry.indexOf("jest.mock('react-native-nitro-modules'") < entry.indexOf('const App = '), entry);
  // The stub is TypeScript the entry can hold, and its hybrid objects answer every method with undefined.
  const js = ts.transpileModule(entry.replace(/^import .*$/m, '').replace(/^installDefaultMocks.*$/m, ''), {
    fileName: 'headless.tsx',
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  assert.deepEqual(js.diagnostics ?? [], []);
  const factories = new Map<string, () => unknown>();
  new Function('jest', 'require', 'exports', js.outputText)({ mock: (name: string, f: () => unknown) => factories.set(name, f) }, () => ({ View: 'View' }), {});
  const nitro = factories.get('react-native-nitro-modules')!() as {
    NitroModules: { createHybridObject: (n: string) => Record<string, (...a: unknown[]) => unknown> };
  };
  const timer = nitro.NitroModules.createHybridObject('NitroBackgroundTimer');
  assert.equal(timer.setTimeout!(1, 100), undefined);
  assert.equal(timer.name as unknown, 'NitroBackgroundTimer');
  assert.match(doctor(root, 'cases/headless.tsx').join('\n'), /✓ nitro-timer\s+react-native-nitro-modules is mocked in the entry/);

  const [why] = explainError('Error: Failed to install Nitro: [object Object]', root);
  assert.match(why?.fix ?? '', /doctor --fix` mocks react-native-nitro-modules.*\(nitro-timer is built on it here\)/);
});
